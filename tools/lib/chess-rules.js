// Copy of chess-engine-pwa/js/chess-rules.js — the referee for tools/calibrate.js and tools/make-puzzles.js.
/*
 * chess-rules.js — chess rules for the PWA (no search, no engine).
 * 0x88 board, legal move generation, SAN/UCI, FEN validation, repetition,
 * FIDE draw rules, PGN import/export. Works in browsers and Node (CommonJS).
 */
(function (root) {
  'use strict';

  const WHITE = 0, BLACK = 1;
  const PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6;
  const W_PAWN = 1, W_ROOK = 4, W_KING = 6, B_PAWN = 9, B_ROOK = 12, B_KING = 14;
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const PIECE_CHAR = { 1: 'P', 2: 'N', 3: 'B', 4: 'R', 5: 'Q', 6: 'K', 9: 'p', 10: 'n', 11: 'b', 12: 'r', 13: 'q', 14: 'k' };
  const CHAR_PIECE = { P: 1, N: 2, B: 3, R: 4, Q: 5, K: 6, p: 9, n: 10, b: 11, r: 12, q: 13, k: 14 };
  const SAN_PIECE = ['', '', 'N', 'B', 'R', 'Q', 'K'];
  const FILES = 'abcdefgh', RANKS = '12345678';
  const N_OFF = [-33, -31, -18, -14, 14, 18, 31, 33];
  const B_OFF = [-17, -15, 15, 17];
  const R_OFF = [-16, -1, 1, 16];
  const Q_OFF = [-17, -16, -15, -1, 1, 15, 16, 17];

  // move = from | to<<7 | captured<<14 | promo<<18 | ep<<21 | castle<<22
  const pack = (from, to, cap, promo, ep, castle) => from | (to << 7) | ((cap || 0) << 14) | ((promo || 0) << 18) | (ep ? 1 << 21 : 0) | (castle ? 1 << 22 : 0);
  const mFrom = (m) => m & 0x7f;
  const mTo = (m) => (m >>> 7) & 0x7f;
  const mCap = (m) => (m >>> 14) & 0xf;
  const mPromo = (m) => (m >>> 18) & 0x7;
  const mEP = (m) => (m >>> 21) & 1;
  const mCastle = (m) => (m >>> 22) & 1;

  const sqName = (sq) => FILES[sq & 7] + RANKS[sq >>> 4];
  function sqFromName(s) {
    if (!s || s.length < 2) return -1;
    const f = s.charCodeAt(0) - 97, r = s.charCodeAt(1) - 49;
    return f < 0 || f > 7 || r < 0 || r > 7 ? -1 : (r << 4) | f;
  }
  const isLight = (sq) => ((sq & 7) + (sq >>> 4)) % 2 === 1;
  function moveToUci(m) {
    if (!m) return '0000';
    const p = mPromo(m);
    return sqName(mFrom(m)) + sqName(mTo(m)) + (p ? ' nbrq'[p - 1] : '');
  }

  // ----------------------------------------------------------------------------------
  // FEN validation
  // ----------------------------------------------------------------------------------
  function validateFen(fen) {
    if (typeof fen !== 'string') return { ok: false, error: 'FEN이 비어 있습니다.' };
    const p = fen.trim().split(/\s+/);
    if (p.length < 2 || p.length > 6) return { ok: false, error: 'FEN 필드 수가 올바르지 않습니다 (최소: 배치 + 차례).' };
    const rows = p[0].split('/');
    if (rows.length !== 8) return { ok: false, error: '랭크가 8개가 아닙니다.' };
    const cnt = {};
    for (let r = 0; r < 8; r++) {
      let n = 0;
      for (const ch of rows[r]) {
        if (ch >= '1' && ch <= '8') n += +ch;
        else if (CHAR_PIECE[ch]) {
          n++;
          cnt[ch] = (cnt[ch] || 0) + 1;
          if ((ch === 'P' || ch === 'p') && (r === 0 || r === 7)) return { ok: false, error: '1·8랭크에는 폰이 있을 수 없습니다.' };
        } else return { ok: false, error: `잘못된 문자: ${ch}` };
      }
      if (n !== 8) return { ok: false, error: `${8 - r}랭크의 칸 수가 8이 아닙니다.` };
    }
    if (cnt.K !== 1 || cnt.k !== 1) return { ok: false, error: '각 편에 킹이 정확히 1개 있어야 합니다.' };
    const total = (s) => Object.keys(cnt).filter((c) => (s ? c === c.toUpperCase() : c === c.toLowerCase())).reduce((a, c) => a + cnt[c], 0);
    if (total(true) > 16 || total(false) > 16 || (cnt.P || 0) > 8 || (cnt.p || 0) > 8) return { ok: false, error: '기물 수가 너무 많습니다.' };
    if (p[1] !== 'w' && p[1] !== 'b') return { ok: false, error: '차례는 w 또는 b여야 합니다.' };
    if (p[2] && !/^(-|[KQkq]{1,4})$/.test(p[2])) return { ok: false, error: '캐슬링 표기가 올바르지 않습니다.' };
    if (p[3] && !/^(-|[a-h][36])$/.test(p[3])) return { ok: false, error: '앙파상 칸 표기가 올바르지 않습니다.' };
    if (p[4] && !/^\d+$/.test(p[4])) return { ok: false, error: '50수 카운터가 숫자가 아닙니다.' };
    if (p[5] && !/^\d+$/.test(p[5])) return { ok: false, error: '수 번호가 숫자가 아닙니다.' };
    const pos = new Position(null);
    pos._load(p.join(' '));
    if (pos.isAttacked(pos.kingSq[pos.side ^ 1], pos.side)) return { ok: false, error: '차례가 아닌 쪽의 킹이 체크당하고 있습니다.' };
    return { ok: true, fen: pos.fen() };
  }

  // ----------------------------------------------------------------------------------
  // Position
  // ----------------------------------------------------------------------------------
  class Position {
    constructor(fen) {
      this.sq = new Uint8Array(128);
      this.kingSq = [4, 116];
      this.side = WHITE;
      this.castle = 0;
      this.ep = -1;
      this.halfmove = 0;
      this.fullmove = 1;
      this.stack = [];
      this.keys = [];
      if (fen !== null) this.load(fen || START_FEN);
    }

    clone() {
      const c = new Position(null);
      c.sq.set(this.sq);
      c.kingSq = this.kingSq.slice();
      c.side = this.side; c.castle = this.castle; c.ep = this.ep;
      c.halfmove = this.halfmove; c.fullmove = this.fullmove;
      c.stack = this.stack.slice(); c.keys = this.keys.slice();
      return c;
    }

    load(fen) {
      const v = validateFen(fen);
      if (!v.ok) throw new Error(v.error);
      this._load(fen);
    }

    _load(fen) {
      const p = fen.trim().split(/\s+/);
      this.sq.fill(0);
      const rows = p[0].split('/');
      for (let r = 0; r < 8; r++) {
        let f = 0;
        for (const ch of rows[r]) {
          if (ch >= '1' && ch <= '8') { f += +ch; continue; }
          const pc = CHAR_PIECE[ch], s = ((7 - r) << 4) | f;
          this.sq[s] = pc;
          if (pc === W_KING) this.kingSq[WHITE] = s;
          if (pc === B_KING) this.kingSq[BLACK] = s;
          f++;
        }
      }
      this.side = p[1] === 'b' ? BLACK : WHITE;
      const cs = p[2] || '-';
      this.castle = 0;
      if (cs.includes('K') && this.sq[4] === W_KING && this.sq[7] === W_ROOK) this.castle |= 1;
      if (cs.includes('Q') && this.sq[4] === W_KING && this.sq[0] === W_ROOK) this.castle |= 2;
      if (cs.includes('k') && this.sq[116] === B_KING && this.sq[119] === B_ROOK) this.castle |= 4;
      if (cs.includes('q') && this.sq[116] === B_KING && this.sq[112] === B_ROOK) this.castle |= 8;
      this.ep = p[3] && p[3] !== '-' ? sqFromName(p[3]) : -1;
      if (this.ep !== -1 && (this.ep >>> 4) !== (this.side === WHITE ? 5 : 2)) this.ep = -1;
      this.halfmove = parseInt(p[4] || '0', 10) || 0;
      this.fullmove = Math.max(1, parseInt(p[5] || '1', 10) || 1);
      this.stack = [];
      this.keys = [this.key()];
    }

    /** FEN; the en-passant square is written only when an en-passant capture is legal. */
    fen() {
      return `${this.key()} ${this.halfmove} ${this.fullmove}`;
    }

    placement() {
      let s = '';
      for (let r = 7; r >= 0; r--) {
        let e = 0;
        for (let f = 0; f < 8; f++) {
          const pc = this.sq[(r << 4) | f];
          if (!pc) e++;
          else { if (e) { s += e; e = 0; } s += PIECE_CHAR[pc]; }
        }
        if (e) s += e;
        if (r) s += '/';
      }
      return s;
    }

    /** Repetition / book key: placement, side, castling, legal ep square. */
    key() {
      let c = '';
      if (this.castle & 1) c += 'K';
      if (this.castle & 2) c += 'Q';
      if (this.castle & 4) c += 'k';
      if (this.castle & 8) c += 'q';
      return `${this.placement()} ${this.side === WHITE ? 'w' : 'b'} ${c || '-'} ${this._legalEp() ? sqName(this.ep) : '-'}`;
    }

    _legalEp() {
      if (this.ep === -1) return false;
      const us = this.side, pawn = us === WHITE ? W_PAWN : B_PAWN;
      const from1 = us === WHITE ? this.ep - 17 : this.ep + 15, from2 = us === WHITE ? this.ep - 15 : this.ep + 17;
      for (const f of [from1, from2]) {
        if (f & 0x88 || this.sq[f] !== pawn) continue;
        const m = pack(f, this.ep, PAWN | ((us ^ 1) << 3), 0, 1, 0);
        if (this._make(m)) { this._unmake(); return true; }
      }
      return false;
    }

    pieceAt(name) { const s = sqFromName(name); return s < 0 ? 0 : this.sq[s]; }

    isAttacked(sq, by) {
      const b = this.sq;
      if (by === WHITE) {
        if (!((sq - 17) & 0x88) && b[sq - 17] === W_PAWN) return true;
        if (!((sq - 15) & 0x88) && b[sq - 15] === W_PAWN) return true;
      } else {
        if (!((sq + 17) & 0x88) && b[sq + 17] === B_PAWN) return true;
        if (!((sq + 15) & 0x88) && b[sq + 15] === B_PAWN) return true;
      }
      const sh = by << 3;
      for (let i = 0; i < 8; i++) { const t = sq + N_OFF[i]; if (!(t & 0x88) && b[t] === (KNIGHT | sh)) return true; }
      for (let i = 0; i < 8; i++) { const t = sq + Q_OFF[i]; if (!(t & 0x88) && b[t] === (KING | sh)) return true; }
      for (let i = 0; i < 4; i++) {
        let t = sq + B_OFF[i];
        while (!(t & 0x88)) { const p = b[t]; if (p) { if (p === (BISHOP | sh) || p === (QUEEN | sh)) return true; break; } t += B_OFF[i]; }
      }
      for (let i = 0; i < 4; i++) {
        let t = sq + R_OFF[i];
        while (!(t & 0x88)) { const p = b[t]; if (p) { if (p === (ROOK | sh) || p === (QUEEN | sh)) return true; break; } t += R_OFF[i]; }
      }
      return false;
    }

    inCheck() { return this.isAttacked(this.kingSq[this.side], this.side ^ 1); }

    _pseudo() {
      const out = [], b = this.sq, us = this.side, them = us ^ 1, sh = us << 3;
      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
        const s = (r << 4) | f, p = b[s];
        if (!p || (p & 8) !== sh) continue;
        const t = p & 7;
        if (t === PAWN) {
          const dir = us === WHITE ? 16 : -16, startRank = us === WHITE ? 1 : 6, preRank = us === WHITE ? 6 : 1;
          const one = s + dir;
          if (!b[one]) {
            if (r === preRank) for (let pp = QUEEN; pp >= KNIGHT; pp--) out.push(pack(s, one, 0, pp, 0, 0));
            else {
              out.push(pack(s, one, 0, 0, 0, 0));
              if (r === startRank && !b[s + 2 * dir]) out.push(pack(s, s + 2 * dir, 0, 0, 0, 0));
            }
          }
          for (const d of us === WHITE ? [15, 17] : [-15, -17]) {
            const c = s + d;
            if (c & 0x88) continue;
            const cp = b[c];
            if (cp && (cp & 8) !== sh) {
              if (r === preRank) for (let pp = QUEEN; pp >= KNIGHT; pp--) out.push(pack(s, c, cp, pp, 0, 0));
              else out.push(pack(s, c, cp, 0, 0, 0));
            } else if (c === this.ep) out.push(pack(s, c, PAWN | (them << 3), 0, 1, 0));
          }
        } else if (t === KNIGHT || t === KING) {
          const offs = t === KNIGHT ? N_OFF : Q_OFF;
          for (let i = 0; i < 8; i++) {
            const to = s + offs[i];
            if (to & 0x88) continue;
            const cp = b[to];
            if (!cp) out.push(pack(s, to, 0, 0, 0, 0));
            else if ((cp & 8) !== sh) out.push(pack(s, to, cp, 0, 0, 0));
          }
          if (t === KING) {
            if (us === WHITE && s === 4) {
              if ((this.castle & 1) && !b[5] && !b[6] && b[7] === W_ROOK && !this.isAttacked(4, BLACK) && !this.isAttacked(5, BLACK) && !this.isAttacked(6, BLACK)) out.push(pack(4, 6, 0, 0, 0, 1));
              if ((this.castle & 2) && !b[3] && !b[2] && !b[1] && b[0] === W_ROOK && !this.isAttacked(4, BLACK) && !this.isAttacked(3, BLACK) && !this.isAttacked(2, BLACK)) out.push(pack(4, 2, 0, 0, 0, 1));
            } else if (us === BLACK && s === 116) {
              if ((this.castle & 4) && !b[117] && !b[118] && b[119] === B_ROOK && !this.isAttacked(116, WHITE) && !this.isAttacked(117, WHITE) && !this.isAttacked(118, WHITE)) out.push(pack(116, 118, 0, 0, 0, 1));
              if ((this.castle & 8) && !b[115] && !b[114] && !b[113] && b[112] === B_ROOK && !this.isAttacked(116, WHITE) && !this.isAttacked(115, WHITE) && !this.isAttacked(114, WHITE)) out.push(pack(116, 114, 0, 0, 0, 1));
            }
          }
        } else {
          const offs = t === BISHOP ? B_OFF : t === ROOK ? R_OFF : Q_OFF;
          for (let i = 0; i < offs.length; i++) {
            let to = s + offs[i];
            while (!(to & 0x88)) {
              const cp = b[to];
              if (!cp) out.push(pack(s, to, 0, 0, 0, 0));
              else { if ((cp & 8) !== sh) out.push(pack(s, to, cp, 0, 0, 0)); break; }
              to += offs[i];
            }
          }
        }
      }
      return out;
    }

    _make(m) {
      const from = mFrom(m), to = mTo(m), cap = mCap(m), promo = mPromo(m);
      const b = this.sq, p = b[from], us = this.side;
      this.stack.push({ m, piece: p, castle: this.castle, ep: this.ep, halfmove: this.halfmove, fullmove: this.fullmove });
      b[from] = 0;
      if (mEP(m)) b[us === WHITE ? to - 16 : to + 16] = 0;
      b[to] = promo ? promo | (us << 3) : p;
      if ((p & 7) === KING) {
        this.kingSq[us] = to;
        if (mCastle(m)) {
          if (to === 6) { b[7] = 0; b[5] = W_ROOK; }
          else if (to === 2) { b[0] = 0; b[3] = W_ROOK; }
          else if (to === 118) { b[119] = 0; b[117] = B_ROOK; }
          else if (to === 114) { b[112] = 0; b[115] = B_ROOK; }
        }
      }
      if (from === 4 || to === 4) this.castle &= ~3;
      if (from === 7 || to === 7) this.castle &= ~1;
      if (from === 0 || to === 0) this.castle &= ~2;
      if (from === 116 || to === 116) this.castle &= ~12;
      if (from === 119 || to === 119) this.castle &= ~4;
      if (from === 112 || to === 112) this.castle &= ~8;
      this.ep = (p & 7) === PAWN && Math.abs(to - from) === 32 ? (from + to) >> 1 : -1;
      this.halfmove = (p & 7) === PAWN || cap ? 0 : this.halfmove + 1;
      if (us === BLACK) this.fullmove++;
      this.side = us ^ 1;
      if (this.isAttacked(this.kingSq[us], us ^ 1)) { this._unmake(); return false; }
      return true;
    }

    _unmake() {
      const h = this.stack.pop(), m = h.m, from = mFrom(m), to = mTo(m), b = this.sq;
      this.side ^= 1;
      const us = this.side;
      this.castle = h.castle; this.ep = h.ep; this.halfmove = h.halfmove; this.fullmove = h.fullmove;
      b[from] = h.piece;
      if (mEP(m)) { b[to] = 0; b[us === WHITE ? to - 16 : to + 16] = PAWN | ((us ^ 1) << 3); }
      else b[to] = mCap(m);
      if ((h.piece & 7) === KING) {
        this.kingSq[us] = from;
        if (mCastle(m)) {
          if (to === 6) { b[7] = W_ROOK; b[5] = 0; }
          else if (to === 2) { b[0] = W_ROOK; b[3] = 0; }
          else if (to === 118) { b[119] = B_ROOK; b[117] = 0; }
          else if (to === 114) { b[112] = B_ROOK; b[115] = 0; }
        }
      }
    }

    /** All legal moves (packed ints). */
    moves() {
      const out = [];
      for (const m of this._pseudo()) if (this._make(m)) { out.push(m); this._unmake(); }
      return out;
    }

    /** Play a legal move; returns false if illegal. */
    play(m) {
      if (!this._make(m)) return false;
      this.keys.push(this.key());
      return true;
    }

    undo() {
      if (!this.stack.length) return false;
      this._unmake();
      this.keys.pop();
      return true;
    }

    get ply() { return this.stack.length; }
    lastMove() { return this.stack.length ? this.stack[this.stack.length - 1].m : 0; }

    // ---- notation -----------------------------------------------------------------
    parseUci(str) {
      if (typeof str !== 'string' || str.length < 4) return 0;
      const from = sqFromName(str.slice(0, 2)), to = sqFromName(str.slice(2, 4));
      const pr = str[4] ? ' nbrq'.indexOf(str[4].toLowerCase()) + 1 : 0;
      for (const m of this.moves()) if (mFrom(m) === from && mTo(m) === to && mPromo(m) === (pr > 1 ? pr : 0)) return m;
      return 0;
    }

    san(m, legal) {
      const from = mFrom(m), to = mTo(m), p = this.sq[from], t = p & 7;
      let s;
      if (mCastle(m)) s = (to & 7) === 6 ? 'O-O' : 'O-O-O';
      else if (t === PAWN) {
        s = mCap(m) ? FILES[from & 7] + 'x' + sqName(to) : sqName(to);
        if (mPromo(m)) s += '=' + SAN_PIECE[mPromo(m)];
      } else {
        s = SAN_PIECE[t];
        let amb = false, sameFile = false, sameRank = false;
        for (const o of legal || this.moves()) {
          if (o === m || mTo(o) !== to || this.sq[mFrom(o)] !== p) continue;
          amb = true;
          if ((mFrom(o) & 7) === (from & 7)) sameFile = true;
          if ((mFrom(o) >>> 4) === (from >>> 4)) sameRank = true;
        }
        if (amb) s += !sameFile ? FILES[from & 7] : !sameRank ? RANKS[from >>> 4] : sqName(from);
        if (mCap(m)) s += 'x';
        s += sqName(to);
      }
      if (this._make(m)) {
        if (this.inCheck()) s += this.moves().length ? '+' : '#';
        this._unmake();
      }
      return s;
    }

    /** Parse SAN tolerant of missing/extra check marks, '0-0', 'e8Q', over-disambiguation. */
    parseSan(input) {
      if (typeof input !== 'string') return 0;
      let s = input.trim().replace(/[!?+#]+$/g, '').replace(/[+#]/g, '').replace(/^\d+\.+/, '');
      s = s.replace(/0-0-0/g, 'O-O-O').replace(/0-0/g, 'O-O').replace(/o-o-o/g, 'O-O-O').replace(/o-o/g, 'O-O');
      if (!s) return 0;
      const legal = this.moves();
      for (const m of legal) if (this.san(m, legal).replace(/[+#]/g, '') === s) return m;
      if (s === 'O-O' || s === 'O-O-O') return 0;
      const mt = /^([NBRQK])?([a-h])?([1-8])?x?-?([a-h][1-8])(?:=?\(?([NBRQnbrq])\)?)?(?:e\.?p\.?)?$/.exec(s);
      if (!mt) return 0;
      const pt = mt[1] ? ' PNBRQK'.indexOf(mt[1]) : PAWN;
      const ff = mt[2] ? mt[2].charCodeAt(0) - 97 : -1, fr = mt[3] ? +mt[3] - 1 : -1;
      const to = sqFromName(mt[4]);
      let pr = mt[5] ? ' PNBRQ'.indexOf(mt[5].toUpperCase()) : 0;
      if (!pr && pt === PAWN && ((to >>> 4) === 7 || (to >>> 4) === 0)) pr = QUEEN; // "e8" → e8=Q
      const hits = legal.filter((m) => mTo(m) === to && (this.sq[mFrom(m)] & 7) === pt &&
        (ff < 0 || (mFrom(m) & 7) === ff) && (fr < 0 || (mFrom(m) >>> 4) === fr) && mPromo(m) === pr);
      return hits.length === 1 ? hits[0] : 0;
    }

    /** Convert a UCI move list to SAN (stops at the first illegal move). */
    uciLineToSan(ucis, max) {
      const out = [], c = this.clone();
      for (const u of ucis.slice(0, max || ucis.length)) {
        const m = c.parseUci(u);
        if (!m) break;
        out.push(c.san(m));
        c.play(m);
      }
      return out;
    }

    // ---- game state -----------------------------------------------------------------
    repetitionCount() {
      const k = this.keys[this.keys.length - 1];
      let n = 0;
      const lim = Math.max(0, this.keys.length - 1 - this.halfmove);
      for (let i = this.keys.length - 1; i >= lim; i -= 2) if (this.keys[i] === k) n++;
      return n;
    }

    /** FIDE dead position: K v K, K+minor v K, bishops only on one colour. */
    insufficientMaterial() {
      let knights = 0, bishopsL = 0, bishopsD = 0;
      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
        const s = (r << 4) | f, p = this.sq[s];
        if (!p) continue;
        const t = p & 7;
        if (t === PAWN || t === ROOK || t === QUEEN) return false;
        if (t === KNIGHT) knights++;
        else if (t === BISHOP) { if (isLight(s)) bishopsL++; else bishopsD++; }
      }
      if (knights === 0 && (bishopsL === 0 || bishopsD === 0)) return true; // K v K, K+B(same colour bishops)
      if (knights === 1 && bishopsL + bishopsD === 0) return true;          // K+N v K
      return false;
    }

    /**
     * Game status. result: '1-0' | '0-1' | '1/2-1/2' | null.
     * reason: checkmate | stalemate | threefold | fifty | insufficient
     */
    status() {
      const legal = this.moves();
      if (!legal.length) {
        if (this.inCheck()) return { over: true, result: this.side === WHITE ? '0-1' : '1-0', reason: 'checkmate', winner: this.side ^ 1 };
        return { over: true, result: '1/2-1/2', reason: 'stalemate', winner: -1 };
      }
      if (this.insufficientMaterial()) return { over: true, result: '1/2-1/2', reason: 'insufficient', winner: -1 };
      if (this.repetitionCount() >= 3) return { over: true, result: '1/2-1/2', reason: 'threefold', winner: -1 };
      if (this.halfmove >= 100) return { over: true, result: '1/2-1/2', reason: 'fifty', winner: -1 };
      return { over: false, result: null, reason: null, winner: -1 };
    }
  }

  // ----------------------------------------------------------------------------------
  // PGN
  // ----------------------------------------------------------------------------------
  function pgnEscape(v) { return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"'); }

  function exportPgn({ headers = {}, startFen = START_FEN, sans = [], result = '*' }) {
    const h = Object.assign({ Event: 'Casual Game', Site: 'Chess Studio PWA', Date: '????.??.??', Round: '-', White: '?', Black: '?', Result: result }, headers);
    h.Result = result;
    const std = startFen.split(' ').slice(0, 4).join(' ') === START_FEN.split(' ').slice(0, 4).join(' ');
    if (!std) { h.SetUp = '1'; h.FEN = startFen; }
    const order = ['Event', 'Site', 'Date', 'Round', 'White', 'Black', 'Result'];
    const keys = order.concat(Object.keys(h).filter((k) => !order.includes(k)));
    let out = keys.filter((k) => h[k] !== undefined && h[k] !== null && h[k] !== '').map((k) => `[${k} "${pgnEscape(h[k])}"]`).join('\n') + '\n\n';
    const start = new Position(startFen);
    let num = start.fullmove, white = start.side === WHITE;
    const toks = [];
    sans.forEach((s, i) => {
      if (white) toks.push(`${num}. ${s}`);
      else if (i === 0) toks.push(`${num}... ${s}`);
      else toks.push(s);
      if (!white) num++;
      white = !white;
    });
    toks.push(result);
    let line = '';
    for (const t of toks) {
      if (line.length + t.length + 1 > 80) { out += line.trimEnd() + '\n'; line = ''; }
      line += t + ' ';
    }
    return out + line.trimEnd() + '\n';
  }

  /** Parse the first game of a PGN. Returns { headers, startFen, ucis, sans, result } or throws. */
  function parsePgn(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('PGN이 비어 있습니다.');
    const headers = {};
    const body = text.replace(/\r/g, '').replace(/^\s*\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm, (_, k, v) => { headers[k] = v.replace(/\\(.)/g, '$1'); return ''; });
    let mt = body.replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ');
    let prev;
    do { prev = mt; mt = mt.replace(/\([^()]*\)/g, ' '); } while (mt !== prev);
    mt = mt.replace(/\$\d+/g, ' ').replace(/\d+\.(\.\.)?/g, ' ').replace(/…/g, ' ');
    let result = headers.Result || '*';
    const startFen = headers.FEN || START_FEN;
    const pos = new Position(startFen);
    const ucis = [], sans = [];
    for (const tok of mt.split(/\s+/).filter(Boolean)) {
      if (/^(1-0|0-1|1\/2-1\/2|½-½|\*)$/.test(tok)) { result = tok === '½-½' ? '1/2-1/2' : tok; break; }
      const m = pos.parseSan(tok);
      if (!m) throw new Error(`${Math.floor(pos.ply / 2) + 1}번째 수 "${tok}"를 해석할 수 없습니다.`);
      sans.push(pos.san(m));
      ucis.push(moveToUci(m));
      pos.play(m);
    }
    return { headers, startFen: new Position(startFen).fen(), ucis, sans, result };
  }

  const api = {
    WHITE, BLACK, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, START_FEN, PIECE_CHAR, CHAR_PIECE,
    pack, mFrom, mTo, mCap, mPromo, mEP, mCastle, sqName, sqFromName, isLight, moveToUci,
    validateFen, Position, exportPgn, parsePgn,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ChessRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
