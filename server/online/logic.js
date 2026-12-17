/*
 * online/logic.js — rules of online games (pure functions, no I/O).
 * Used by the chess-online Edge Function (Deno) and by the Node tests.
 * Needs ChessRules (pwa/js/chess-rules.js) to be loaded first.
 *
 * A room is { code, kind: 'friend'|'match', status: 'waiting'|'active'|'over', version,
 *             host, white, black (player ids), state, whiteSeen, blackSeen, createdAt }.
 * Functions that change a room return { status, state, score } (score: 1 / 0.5 / 0 from
 * White's side when a rated game ends, otherwise null) or { error, message }.
 */
(function (root) {
  'use strict';
  const R = root.ChessRules;
  if (!R) throw new Error('ChessRules must be loaded before online/logic.js');

  const TIME_CONTROLS = {
    '3+2': { base: 180000, inc: 2000, label: '3분 + 2초', pool: true },
    '5+3': { base: 300000, inc: 3000, label: '5분 + 3초', pool: true },
    '10+0': { base: 600000, inc: 0, label: '10분', pool: true },
    '15+10': { base: 900000, inc: 10000, label: '15분 + 10초', pool: true },
    '30+0': { base: 1800000, inc: 0, label: '30분', pool: true },
    none: { base: 0, inc: 0, label: '시간 제한 없음', pool: false },
  };
  const LAG_GRACE = 400;        // ms per move credited for network delay
  const FIRST_MOVE_MS = 30000;  // matchmaking games: each side's first move must come in time
  const AWAY_MS = 60000;        // opponent unseen this long → the other side may claim the win
  const MAX_DRAW_OFFERS = 3;
  const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

  const fail = (error, message, extra) => Object.assign({ error, message }, extra || {});
  const other = (c) => (c === 'w' ? 'b' : 'w');
  const clone = (o) => JSON.parse(JSON.stringify(o));

  function genCode(bytes) {
    let s = '';
    for (let i = 0; i < 6; i++) s += CODE_ALPHABET[bytes[i] % 32];
    return s;
  }

  function cleanCode(s) {
    const c = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return /^[A-Z0-9]{6}$/.test(c) ? c : null;
  }

  function cleanName(s, fallback) {
    const n = String(s || '').normalize('NFC').replace(/[\u0000-\u001f\u007f<>&"'`\\]/g, '').replace(/\s+/g, ' ').trim();
    return Array.from(n).slice(0, 12).join('') || fallback || '손님';
  }

  function newState(o) {
    const tc = TIME_CONTROLS[o.tcId] || TIME_CONTROLS.none;
    return {
      v: 1,
      tcId: TIME_CONTROLS[o.tcId] ? o.tcId : 'none',
      tc: tc.base ? { base: tc.base, inc: tc.inc } : null,
      startFen: R.START_FEN,
      moves: [],
      clock: tc.base ? { w: tc.base, b: tc.base, at: null } : null,
      result: null, reason: null,
      drawOffer: null, drawCount: { w: 0, b: 0 },
      rematch: null, rematchDeclined: null, next: null,
      names: o.names || { w: '', b: '' },
      ratings: o.ratings || { w: null, b: null },
      rated: !!o.rated,
      colorPref: o.colorPref || 'r',
      hostName: o.hostName || null, hostRating: o.hostRating || null,
      created: o.now, started: o.kind === 'match' ? o.now : null, ended: null, lastMoveAt: null,
      delta: null, newRatings: null,
    };
  }

  function sideToMove(st) {
    const first = st.startFen.split(' ')[1] === 'b' ? 'b' : 'w';
    return st.moves.length % 2 === 0 ? first : other(first);
  }

  function replay(st) {
    const pos = new R.Position(st.startFen);
    for (const u of st.moves) {
      const m = pos.parseUci(u);
      if (!m) throw new Error('corrupt move list at ' + u);
      pos.play(m);
    }
    return pos;
  }

  /** Time left for side at `now` (ms), or null for untimed games. */
  function remaining(st, side, now) {
    if (!st.clock) return null;
    const t = st.clock[side];
    if (!st.clock.at || sideToMove(st) !== side) return t;
    return t - Math.max(0, now - st.clock.at - LAG_GRACE);
  }

  /** Can `color` still give mate with the material it has (FIDE timeout rule, simplified)? */
  function canMate(pos, color) {
    let minors = 0, other = false;
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      const p = pos.sq[(r << 4) | f];
      if (!p || (p >= 9) !== (color === 'b')) continue;
      const t = p & 7;
      if (t === 1 || t === 4 || t === 5) other = true;
      else if (t === 2 || t === 3) minors++;
    }
    return other || minors >= 2;
  }

  function scoreOf(st, result) {
    if (!st.rated) return null;
    if (result === '1-0') return 1;
    if (result === '0-1') return 0;
    if (result === '1/2-1/2') return 0.5;
    return null;
  }

  /** End the game. result null = aborted / cancelled (no rating change). */
  function end(room, result, reason, now) {
    const st = clone(room.state);
    if (st.clock && st.clock.at) {
      const side = sideToMove(st);
      st.clock[side] = Math.max(0, remaining(st, side, now));
      st.clock.at = null;
    }
    st.result = result;
    st.reason = reason;
    st.ended = now;
    st.drawOffer = null;
    return { status: 'over', state: st, score: result ? scoreOf(st, result) : null };
  }

  /** Time of the next automatic event (flag fall or first-move abort), or null. */
  function deadline(room, now) {
    if (room.status !== 'active') return null;
    const st = room.state;
    let t = null;
    if (room.kind === 'match' && st.moves.length < 2) t = (st.lastMoveAt || st.started || room.createdAt || now) + FIRST_MOVE_MS;
    if (st.clock && st.clock.at) {
      const side = sideToMove(st);
      const flag = st.clock.at + st.clock[side] + LAG_GRACE;
      t = t === null ? flag : Math.min(t, flag);
    }
    return t;
  }

  /** Automatic endings due at `now` (flag fall, first-move abort), or null. */
  function settle(room, now) {
    if (room.status !== 'active') return null;
    const st = room.state;
    if (room.kind === 'match' && st.moves.length < 2) {
      const since = st.lastMoveAt || st.started || room.createdAt || now;
      if (now - since > FIRST_MOVE_MS) return end(room, null, 'aborted', now);
    }
    if (st.clock && st.clock.at) {
      const side = sideToMove(st);
      if (remaining(st, side, now) <= 0) {
        const winner = other(side);
        const drawn = !canMate(replay(st), winner);
        const r = end(room, drawn ? '1/2-1/2' : (winner === 'w' ? '1-0' : '0-1'), drawn ? 'timeout-draw' : 'timeout', now);
        r.state.clock[side] = 0;
        return r;
      }
    }
    return null;
  }

  function applyMove(room, color, uci, ply, now) {
    if (room.status !== 'active') return fail('not_active', '진행 중인 대국이 아닙니다.');
    if (!color) return fail('not_player', '이 대국의 참가자가 아닙니다.');
    const st = room.state;
    if (ply !== st.moves.length) return fail('stale', '판이 바뀌었습니다. 다시 불러옵니다.');
    if (sideToMove(st) !== color) return fail('not_your_turn', '상대 차례입니다.');
    if (typeof uci !== 'string' || !UCI_RE.test(uci)) return fail('bad_move', '수 형식이 올바르지 않습니다.');
    const pos = replay(st);
    const m = pos.parseUci(uci);
    if (!m) return fail('illegal', '둘 수 없는 수입니다.');
    const next = clone(st);
    if (next.clock) {
      if (next.clock.at) {
        const left = remaining(st, color, now);
        if (left <= 0) return settle(room, now) || fail('timeout', '시간이 초과되었습니다.');
        next.clock[color] = left + (next.tc ? next.tc.inc : 0);
      }
      next.clock.at = st.moves.length + 1 >= 2 ? now : null;
    }
    pos.play(m);
    next.moves.push(R.moveToUci(m));
    next.lastMoveAt = now;
    if (next.drawOffer && next.drawOffer !== color) next.drawOffer = null;
    const s = pos.status();
    if (s.over) return end({ ...room, state: next }, s.result, s.reason, now);
    return { status: 'active', state: next, score: null };
  }

  function resign(room, color, now) {
    if (room.status !== 'active') return fail('not_active', '진행 중인 대국이 아닙니다.');
    if (!color) return fail('not_player', '이 대국의 참가자가 아닙니다.');
    if (room.state.moves.length < 2) return end(room, null, 'aborted', now);
    return end(room, color === 'w' ? '0-1' : '1-0', 'resign', now);
  }

  function abort(room, color, now) {
    if (room.status !== 'active') return fail('not_active', '진행 중인 대국이 아닙니다.');
    if (!color) return fail('not_player', '이 대국의 참가자가 아닙니다.');
    if (room.state.moves.length >= 2) return fail('too_late', '양쪽이 이미 수를 두어 취소할 수 없습니다. 기권을 이용하세요.');
    return end(room, null, 'aborted', now);
  }

  function draw(room, color, op, now) {
    if (room.status !== 'active') return fail('not_active', '진행 중인 대국이 아닙니다.');
    if (!color) return fail('not_player', '이 대국의 참가자가 아닙니다.');
    const st = room.state;
    const theirs = st.drawOffer === other(color);
    if (op === 'accept' || (op === 'offer' && theirs)) {
      if (!theirs) return fail('no_offer', '받은 무승부 제안이 없습니다.');
      return end(room, '1/2-1/2', 'agreement', now);
    }
    if (op === 'decline') {
      if (!theirs) return fail('no_offer', '받은 무승부 제안이 없습니다.');
      const next = clone(st);
      next.drawOffer = null;
      return { status: 'active', state: next, score: null };
    }
    if (op === 'offer') {
      if (st.drawOffer === color) return fail('already', '이미 무승부를 제안했습니다.');
      if (st.moves.length < 2) return fail('too_early', '양쪽이 한 수씩 둔 뒤에 제안할 수 있습니다.');
      if ((st.drawCount[color] || 0) >= MAX_DRAW_OFFERS) return fail('too_many', `무승부 제안은 한 대국에 ${MAX_DRAW_OFFERS}번까지입니다.`);
      const next = clone(st);
      next.drawOffer = color;
      next.drawCount[color] = (next.drawCount[color] || 0) + 1;
      return { status: 'active', state: next, score: null };
    }
    return fail('bad_op', '알 수 없는 요청입니다.');
  }

  /** Claim the win when the opponent has been away for AWAY_MS. */
  function claim(room, color, now) {
    if (room.status !== 'active') return fail('not_active', '진행 중인 대국이 아닙니다.');
    if (!color) return fail('not_player', '이 대국의 참가자가 아닙니다.');
    const seen = color === 'w' ? room.blackSeen : room.whiteSeen;
    const away = now - (seen || room.state.started || now);
    if (away < AWAY_MS) return fail('not_away', `상대가 ${Math.ceil((AWAY_MS - away) / 1000)}초 더 응답이 없으면 승리를 선언할 수 있습니다.`, { waitMs: AWAY_MS - away });
    if (room.state.moves.length < 2) return end(room, null, 'aborted', now);
    return end(room, color === 'w' ? '1-0' : '0-1', 'abandon', now);
  }

  /** Seat a friend in a waiting room. */
  function seat(room, joiner, now, coin) {
    if (room.status !== 'waiting') return fail('not_waiting', '이미 시작된 방입니다.');
    if (joiner.id === room.host) return fail('host', '방을 만든 사람입니다.');
    const st = clone(room.state);
    const pref = st.colorPref === 'w' || st.colorPref === 'b' ? st.colorPref : (coin < 0.5 ? 'w' : 'b');
    const hostColor = pref, joinColor = other(pref);
    st.names = { [hostColor]: st.hostName || '방장', [joinColor]: joiner.name };
    st.ratings = { [hostColor]: st.hostRating, [joinColor]: joiner.rating };
    st.started = now;
    return {
      status: 'active', state: st, score: null,
      white: hostColor === 'w' ? room.host : joiner.id,
      black: hostColor === 'b' ? room.host : joiner.id,
    };
  }

  function cancel(room, pid, now) {
    if (room.status !== 'waiting') return fail('not_waiting', '이미 시작된 방입니다.');
    if (room.host !== pid) return fail('not_host', '방을 만든 사람만 닫을 수 있습니다.');
    const st = clone(room.state);
    st.reason = 'cancelled';
    st.ended = now;
    return { status: 'over', state: st, score: null };
  }

  /** State for a rematch room: colours swapped, same time control. */
  function rematchState(room, now) {
    const st = room.state;
    const rt = st.newRatings || st.ratings || {};
    return newState({
      tcId: st.tcId, kind: room.kind, rated: st.rated, now,
      names: { w: st.names.b, b: st.names.w },
      ratings: { w: rt.b === undefined ? null : rt.b, b: rt.w === undefined ? null : rt.w },
      colorPref: 'r',
    });
  }

  function rematchOffer(room, color, code) {
    if (room.status !== 'over') return fail('not_over', '대국이 끝난 뒤에 재대결을 신청할 수 있습니다.');
    if (!color) return fail('not_player', '이 대국의 참가자가 아닙니다.');
    if (!room.white || !room.black) return fail('no_opponent', '상대가 없는 방입니다.');
    const st = room.state;
    if (st.next) return { noop: true };
    if (st.rematch && st.rematch.by === color) return { noop: true };
    if (st.rematch) return { accept: true };
    const next = clone(st);
    next.rematch = { by: color, code };
    next.rematchDeclined = null;
    return { status: 'over', state: next, score: null };
  }

  function rematchDecline(room, color) {
    const st = room.state;
    if (room.status !== 'over' || !color || !st.rematch || st.rematch.by === color) return fail('no_offer', '받은 재대결 신청이 없습니다.');
    const next = clone(st);
    next.rematch = null;
    next.rematchDeclined = color;
    return { status: 'over', state: next, score: null };
  }

  function linkNext(room) {
    const st = room.state;
    if (st.next || !st.rematch) return { noop: true };
    const next = clone(st);
    next.next = st.rematch.code;
    return { status: 'over', state: next, score: null };
  }

  /** What clients see. Player ids never leave the server. */
  function view(room, color, now, extra) {
    const st = room.state;
    const v = {
      code: room.code, kind: room.kind, status: room.status, version: room.version,
      me: color || null, host: !!(extra && extra.isHost),
      tcId: st.tcId, tc: st.tc, startFen: st.startFen, moves: st.moves.slice(),
      clock: st.clock ? { w: st.clock.w, b: st.clock.b, at: st.clock.at } : null,
      result: st.result, reason: st.reason,
      drawOffer: st.drawOffer, drawCount: st.drawCount,
      rematch: st.rematch ? { by: st.rematch.by } : null, rematchDeclined: st.rematchDeclined || null, next: st.next || null,
      names: st.names, ratings: st.ratings, rated: !!st.rated, delta: st.delta || null, newRatings: st.newRatings || null,
      colorPref: st.colorPref, hostName: st.hostName,
      seen: { w: room.whiteSeen || null, b: room.blackSeen || null },
      seated: { w: !!room.white, b: !!room.black },
      created: st.created, started: st.started, ended: st.ended, lastMoveAt: st.lastMoveAt,
      deadline: deadline(room, now),
      abortAt: room.status === 'active' && room.kind === 'match' && st.moves.length < 2 ? (st.lastMoveAt || st.started || now) + FIRST_MOVE_MS : null,
      lag: LAG_GRACE, awayMs: AWAY_MS, now,
    };
    if (extra && extra.spectator) v.spectator = true;
    return v;
  }

  const api = {
    TIME_CONTROLS, LAG_GRACE, FIRST_MOVE_MS, AWAY_MS, MAX_DRAW_OFFERS, CODE_ALPHABET,
    genCode, cleanCode, cleanName, newState, sideToMove, replay, remaining, canMate, deadline, settle,
    applyMove, resign, abort, draw, claim, seat, cancel, rematchState, rematchOffer, rematchDecline, linkNext, view, end,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ChessOnline = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
