// Tests for server/online/logic.js (online game rules) — run: node tests/online-logic.test.js
'use strict';
const path = require('path');
const fs = require('fs');
const rulesPath = [path.join(__dirname, '../pwa/js/chess-rules.js'), path.join(__dirname, '../tools/lib/chess-rules.js')].find((p) => fs.existsSync(p));
require(rulesPath);
const L = require('../server/online/logic.js');

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) pass++; else { fail++; console.log('FAIL:', msg); } }

const T0 = 1_700_000_000_000;
function room(over) {
  return Object.assign({ code: 'ABCDEF', kind: 'friend', status: 'active', version: 1, host: 'h', white: 'pw', black: 'pb', whiteSeen: T0, blackSeen: T0, createdAt: T0 }, over);
}
function play(r, color, uci, now) {
  const res = L.applyMove(r, color, uci, r.state.moves.length, now);
  if (res.error) return res;
  return { ...r, status: res.status, state: res.state, version: r.version + 1, _score: res.score };
}

// ---------- codes & names ----------
{
  const c = L.genCode([0, 31, 32, 255, 100, 7]);
  ok(/^[A-Z2-9]{6}$/.test(c) && c[0] === 'A' && c[1] === '9' && c[2] === 'A', 'genCode alphabet mapping ' + c);
  ok(L.cleanCode(' k7q-2xm ') === 'K7Q2XM', 'cleanCode normalizes');
  ok(L.cleanCode('abc') === null && L.cleanCode('ABCDEFG') === null, 'cleanCode rejects bad length');
  ok(L.cleanName('  <b>철수</b>  ') === 'b철수/b', 'cleanName strips markup chars');
  ok(L.cleanName('', '손님1') === '손님1', 'cleanName fallback');
  ok(Array.from(L.cleanName('가나다라마바사아자차카타파하')).length === 12, 'cleanName max 12 chars');
}

// ---------- new state ----------
{
  const st = L.newState({ tcId: '3+2', kind: 'match', rated: true, now: T0 });
  ok(st.tc.base === 180000 && st.tc.inc === 2000 && st.clock.w === 180000 && st.clock.at === null, 'timed state');
  ok(st.started === T0 && st.rated === true, 'match starts immediately');
  const st2 = L.newState({ tcId: 'bogus', kind: 'friend', now: T0 });
  ok(st2.tcId === 'none' && st2.clock === null && st2.started === null, 'unknown tc → untimed');
}

// ---------- moves, turn order, legality ----------
{
  let r = room({ state: L.newState({ tcId: 'none', kind: 'friend', now: T0 }) });
  ok(L.applyMove(r, 'b', 'e7e5', 0, T0).error === 'not_your_turn', 'black cannot move first');
  ok(L.applyMove(r, null, 'e2e4', 0, T0).error === 'not_player', 'spectator cannot move');
  ok(L.applyMove(r, 'w', 'e2e5', 0, T0).error === 'illegal', 'illegal move rejected');
  ok(L.applyMove(r, 'w', 'e2e4', 3, T0).error === 'stale', 'stale ply rejected');
  ok(L.applyMove(r, 'w', 'E2E4; drop', 0, T0).error === 'bad_move', 'bad format rejected');
  r = play(r, 'w', 'e2e4', T0 + 1000);
  ok(r.state.moves.join() === 'e2e4' && r.status === 'active', 'white moved');
  ok(L.applyMove(r, 'w', 'd2d4', 1, T0).error === 'not_your_turn', 'white cannot move twice');
  // fool's mate
  r = room({ state: L.newState({ tcId: 'none', kind: 'friend', now: T0 }) });
  for (const [c, u] of [['w', 'f2f3'], ['b', 'e7e5'], ['w', 'g2g4'], ['b', 'd8h4']]) r = play(r, c, u, T0);
  ok(r.status === 'over' && r.state.result === '0-1' && r.state.reason === 'checkmate', 'checkmate ends the game');
  ok(L.applyMove(r, 'w', 'a2a3', 4, T0).error === 'not_active', 'no moves after the end');
  // promotion is normalized
  const pr = room({ state: Object.assign(L.newState({ tcId: 'none', kind: 'friend', now: T0 }), { startFen: '8/P7/8/8/8/8/8/k6K w - - 0 1' }) });
  const p2 = play(pr, 'w', 'a7a8q', T0);
  ok(p2.state.moves[0] === 'a7a8q', 'promotion move stored');
  const p3 = room({ state: Object.assign(L.newState({ tcId: 'none', kind: 'friend', now: T0 }), { startFen: '8/P7/8/8/8/8/8/k6K w - - 0 1' }) });
  ok(L.applyMove(p3, 'w', 'a7a8', 0, T0).error === 'illegal', 'promotion without piece rejected');
}

// ---------- clocks ----------
{
  let r = room({ kind: 'match', state: L.newState({ tcId: '3+2', kind: 'match', rated: true, now: T0 }) });
  r = play(r, 'w', 'e2e4', T0 + 5000);
  ok(r.state.clock.w === 180000 && r.state.clock.at === null, 'no time used before both first moves');
  r = play(r, 'b', 'e7e5', T0 + 9000);
  ok(r.state.clock.b === 180000 && r.state.clock.at === T0 + 9000, 'clock starts after black first move');
  r = play(r, 'w', 'g1f3', T0 + 19000); // 10 s used, 0.4 s grace, +2 s increment
  ok(r.state.clock.w === 180000 - 9600 + 2000, 'white time deducted with grace and increment: ' + r.state.clock.w);
  ok(L.remaining(r.state, 'b', T0 + 19000 + 10400) === 180000 - 10000, 'remaining for side to move');
  ok(L.remaining(r.state, 'w', T0 + 99999) === r.state.clock.w, 'remaining for waiting side is frozen');
  const dl = L.deadline(r, T0 + 19000);
  ok(dl === T0 + 19000 + 180000 + 400, 'deadline = flag time');
  // flag fall
  ok(L.settle(r, dl - 1) === null, 'no flag before deadline');
  const s = L.settle(r, dl + 1);
  ok(s && s.status === 'over' && s.state.result === '1-0' && s.state.reason === 'timeout' && s.state.clock.b === 0 && s.score === 1, 'black flags, rated score 1');
  // move after flag is refused and ends the game
  const late = L.applyMove(r, 'b', 'b8c6', 3, dl + 50);
  ok(late.status === 'over' && late.state.reason === 'timeout', 'late move turns into timeout');
  // timeout vs bare king = draw
  let kr = room({ kind: 'friend', state: Object.assign(L.newState({ tcId: '3+2', kind: 'friend', now: T0 }), { startFen: '7k/8/8/8/8/8/P7/K6N w - - 0 1' }) });
  kr = play(kr, 'w', 'h1g3', T0);
  kr = play(kr, 'b', 'h8g8', T0);
  const ks = L.settle(kr, T0 + 200000);
  ok(ks && ks.state.result === '1/2-1/2' && ks.state.reason === 'timeout-draw', 'flag vs lone knight is a draw (white flagged, black has only king)');
  const st = L.end(r, '0-1', 'resign', T0 + 30000);
  ok(st.state.clock.at === null && st.state.clock.b < 180000, 'end freezes the running clock');
}

// ---------- first-move abort (matchmaking) ----------
{
  const r = room({ kind: 'match', state: L.newState({ tcId: '5+3', kind: 'match', rated: true, now: T0 }) });
  ok(L.deadline(r, T0) === T0 + L.FIRST_MOVE_MS, 'abort deadline for the first move');
  ok(L.settle(r, T0 + L.FIRST_MOVE_MS - 1) === null, 'no abort before 30 s');
  const s = L.settle(r, T0 + L.FIRST_MOVE_MS + 1);
  ok(s && s.status === 'over' && s.state.result === null && s.state.reason === 'aborted' && s.score === null, 'aborted with no rating change');
  const f = room({ kind: 'friend', state: L.newState({ tcId: '5+3', kind: 'friend', now: T0 }) });
  ok(L.settle(f, T0 + 3600000) === null, 'friend rooms never auto-abort');
}

// ---------- resign / abort / draw / claim ----------
{
  let r = room({ state: L.newState({ tcId: 'none', kind: 'friend', now: T0 }) });
  ok(L.resign(r, 'w', T0).state.reason === 'aborted', 'resign before two moves aborts');
  r = play(play(r, 'w', 'e2e4', T0), 'b', 'e7e5', T0);
  ok(L.abort(r, 'w', T0).error === 'too_late', 'cannot abort after both moved');
  const rs = L.resign(r, 'b', T0);
  ok(rs.state.result === '1-0' && rs.state.reason === 'resign' && rs.score === null, 'black resigns (unrated)');
  // draw offer flow
  let d = L.draw(r, 'w', 'offer', T0);
  ok(d.state.drawOffer === 'w' && d.state.drawCount.w === 1, 'white offers');
  let r2 = { ...r, state: d.state };
  ok(L.draw(r2, 'w', 'offer', T0).error === 'already', 'cannot offer twice');
  ok(L.draw(r2, 'w', 'accept', T0).error === 'no_offer', 'cannot accept own offer');
  const acc = L.draw(r2, 'b', 'accept', T0);
  ok(acc.status === 'over' && acc.state.result === '1/2-1/2' && acc.state.reason === 'agreement', 'black accepts draw');
  const both = L.draw(r2, 'b', 'offer', T0);
  ok(both.status === 'over' && both.state.reason === 'agreement', 'counter-offer = accept');
  const dec = L.draw(r2, 'b', 'decline', T0);
  ok(dec.state.drawOffer === null, 'decline clears offer');
  const mv = L.applyMove(r2, 'w', 'g1f3', 2, T0);
  ok(mv.state.drawOffer === 'w', 'own move keeps own offer');
  const r3 = { ...r2, state: mv.state };
  const mv2 = L.applyMove(r3, 'b', 'b8c6', 3, T0);
  ok(mv2.state.drawOffer === null, 'opponent moving declines the offer');
  let spam = r;
  for (let i = 0; i < 3; i++) { const o = L.draw(spam, 'w', 'offer', T0); spam = { ...spam, state: Object.assign(o.state, { drawOffer: null }) }; }
  ok(L.draw(spam, 'w', 'offer', T0).error === 'too_many', 'draw offers are limited');
  // claim when the opponent is away
  const away = { ...r, blackSeen: T0 - 10000 };
  ok(L.claim(away, 'w', T0).error === 'not_away', 'cannot claim early');
  const cl = L.claim(away, 'w', T0 + L.AWAY_MS);
  ok(cl.state.result === '1-0' && cl.state.reason === 'abandon', 'claim win after opponent left');
  ok(L.claim({ ...r, whiteSeen: T0 - 100000, blackSeen: T0 }, 'w', T0).error === 'not_away', 'claim checks the opponent, not yourself');
}

// ---------- rated score ----------
{
  let r = room({ kind: 'match', state: L.newState({ tcId: '10+0', kind: 'match', rated: true, now: T0 }) });
  for (const [c, u] of [['w', 'f2f3'], ['b', 'e7e5'], ['w', 'g2g4'], ['b', 'd8h4']]) r = play(r, c, u, T0 + 1000);
  ok(r._score === 0, 'rated checkmate by black → score 0 for white');
  const d = room({ kind: 'match', state: L.newState({ tcId: '10+0', kind: 'match', rated: true, now: T0 }) });
  ok(L.end(d, '1/2-1/2', 'agreement', T0).score === 0.5, 'rated draw → 0.5');
}

// ---------- seating & cancel ----------
{
  const w = room({ status: 'waiting', white: null, black: null, host: 'H', state: L.newState({ tcId: '5+3', kind: 'friend', colorPref: 'b', hostName: '방장', hostRating: 1300, now: T0 }) });
  ok(L.seat(w, { id: 'H', name: 'x', rating: 1 }, T0, 0.1).error === 'host', 'host cannot join own room');
  const s = L.seat(w, { id: 'J', name: '친구', rating: 1250 }, T0, 0.1);
  ok(s.white === 'J' && s.black === 'H' && s.state.names.b === '방장' && s.state.names.w === '친구' && s.state.ratings.b === 1300, 'colour preference honoured');
  ok(s.status === 'active' && s.state.started === T0, 'room becomes active');
  const rnd = room({ status: 'waiting', white: null, black: null, host: 'H', state: L.newState({ tcId: 'none', kind: 'friend', colorPref: 'r', hostName: 'A', now: T0 }) });
  ok(L.seat(rnd, { id: 'J', name: 'B' }, T0, 0.2).white === 'H' && L.seat(rnd, { id: 'J', name: 'B' }, T0, 0.8).white === 'J', 'random colour uses coin');
  ok(L.cancel(w, 'J', T0).error === 'not_host', 'only host cancels');
  ok(L.cancel(w, 'H', T0).state.reason === 'cancelled', 'host cancels waiting room');
}

// ---------- rematch ----------
{
  const st = L.newState({ tcId: '3+2', kind: 'match', rated: true, now: T0, names: { w: 'A', b: 'B' }, ratings: { w: 1200, b: 1300 } });
  const over = room({ kind: 'match', status: 'over', state: Object.assign(st, { result: '1-0', reason: 'resign', newRatings: { w: 1216, b: 1284 } }) });
  ok(L.rematchOffer({ ...over, status: 'active' }, 'w', 'NEWONE').error === 'not_over', 'rematch only after the game');
  const o = L.rematchOffer(over, 'w', 'NEWONE');
  ok(o.state.rematch.by === 'w' && o.state.rematch.code === 'NEWONE', 'offer stores code');
  const r2 = { ...over, state: o.state };
  ok(L.rematchOffer(r2, 'w', 'XXXXXX').noop, 'repeat offer is a no-op');
  ok(L.rematchOffer(r2, 'b', 'XXXXXX').accept, 'other side offering = accept');
  ok(L.rematchDecline(r2, 'w').error === 'no_offer', 'cannot decline own offer');
  ok(L.rematchDecline(r2, 'b').state.rematchDeclined === 'b', 'decline recorded');
  const ns = L.rematchState(r2, T0 + 5);
  ok(ns.names.w === 'B' && ns.names.b === 'A' && ns.ratings.w === 1284 && ns.ratings.b === 1216 && ns.rated && ns.tcId === '3+2', 'rematch swaps colours with new ratings');
  const ln = L.linkNext(r2);
  ok(ln.state.next === 'NEWONE', 'link next room');
  ok(L.linkNext({ ...r2, state: ln.state }).noop, 'link is idempotent');
}

// ---------- view ----------
{
  const r = room({ state: L.newState({ tcId: '3+2', kind: 'friend', now: T0, names: { w: 'A', b: 'B' } }) });
  const v = L.view(r, 'w', T0, { isHost: true });
  ok(v.me === 'w' && v.host === true && !('white' in v) && !('black' in v) && JSON.stringify(v).indexOf('pw') < 0, 'view hides player ids');
  ok(v.moves !== r.state.moves && v.clock.w === 180000 && v.lag === L.LAG_GRACE, 'view copies data');
}

console.log(`online logic tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
