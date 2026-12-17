(function(global) {
  'use strict';

  const WHITE = 0, BLACK = 1, EMPTY = 0;
  const PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6;
  const W_PAWN = 1, W_KNIGHT = 2, W_BISHOP = 3, W_ROOK = 4, W_QUEEN = 5, W_KING = 6;
  const B_PAWN = 9, B_KNIGHT = 10, B_BISHOP = 11, B_ROOK = 12, B_QUEEN = 13, B_KING = 14;

  const PIECE_CHAR = { 1:'P', 2:'N', 3:'B', 4:'R', 5:'Q', 6:'K', 9:'p', 10:'n', 11:'b', 12:'r', 13:'q', 14:'k' };
  const CHAR_PIECE = { 'P':1, 'N':2, 'B':3, 'R':4, 'Q':5, 'K':6, 'p':9, 'n':10, 'b':11, 'r':12, 'q':13, 'k':14 };
  const PIECE_VAL = [0, 100, 320, 330, 500, 900, 20000];
  const PHASE_INC = [0, 0, 1, 1, 2, 4, 0];
  const MATE_SCORE = 30000, INF = 32000;

  function packMove(from, to, cap, promo, ep, castle) {
    return (from) | (to << 7) | ((cap || 0) << 14) | ((promo || 0) << 18) | (ep ? (1 << 21) : 0) | (castle ? (1 << 22) : 0);
  }
  const mFrom = m => m & 0x7f;
  const mTo = m => (m >>> 7) & 0x7f;
  const mCap = m => (m >>> 14) & 0xf;
  const mPromo = m => (m >>> 18) & 0x7;
  const mEP = m => (m >>> 21) & 1;
  const mCastle = m => (m >>> 22) & 1;

  const N_OFFSETS = [-33, -31, -18, -14, 14, 18, 31, 33];
  const B_OFFSETS = [-17, -15, 15, 17];
  const R_OFFSETS = [-16, -1, 1, 16];
  const Q_OFFSETS = [-17, -16, -15, -1, 1, 15, 16, 17];
  const FILES = 'abcdefgh', RANKS = '12345678';

  const sqToAlg = sq => FILES[sq & 7] + RANKS[sq >>> 4];
  function algToSq(alg) {
    if (!alg || alg.length < 2) return -1;
    const f = alg.charCodeAt(0) - 97, r = alg.charCodeAt(1) - 49;
    return (f < 0 || f > 7 || r < 0 || r > 7) ? -1 : ((r << 4) | f);
  }
  function moveToUCI(m) {
    if (!m) return '0000';
    let s = sqToAlg(mFrom(m)) + sqToAlg(mTo(m));
    const p = mPromo(m);
    if (p) s += ['','','n','b','r','q'][p];
    return s;
  }

  // Deterministic Zobrist keys
  function mulberry32(a) {
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    };
  }
  const rng = mulberry32(0xA1B2C3D4);
  const Z_PIECE_HI = new Uint32Array(16 * 128), Z_PIECE_LO = new Uint32Array(16 * 128);
  for (let i = 0; i < 16 * 128; i++) { Z_PIECE_HI[i] = rng(); Z_PIECE_LO[i] = rng(); }
  const Z_SIDE_HI = rng(), Z_SIDE_LO = rng();
  const Z_CASTLE_HI = new Uint32Array(16), Z_CASTLE_LO = new Uint32Array(16);
  for (let i = 0; i < 16; i++) { Z_CASTLE_HI[i] = rng(); Z_CASTLE_LO[i] = rng(); }
  const Z_EP_HI = new Uint32Array(16), Z_EP_LO = new Uint32Array(16);
  for (let i = 0; i < 16; i++) { Z_EP_HI[i] = rng(); Z_EP_LO[i] = rng(); }

  // PeSTO Tapered Tables
  const MG_VALUE = [0, 82, 337, 365, 477, 1025, 0];
  const EG_VALUE = [0, 94, 281, 297, 512, 936, 0];
  const MG_PAWN = [0,0,0,0,0,0,0,0, 98,134,61,95,68,126,34,-11, -6,7,26,31,65,56,25,-20, -14,13,6,21,23,12,17,-23, -27,-2,-5,12,17,6,10,-25, -26,-4,-4,-10,3,3,33,-12, -35,-1,-20,-23,-15,24,38,-22, 0,0,0,0,0,0,0,0];
  const EG_PAWN = [0,0,0,0,0,0,0,0, 178,173,158,134,147,132,165,187, 94,100,85,67,56,53,82,84, 32,24,13,5,-2,4,17,17, 13,9,-3,-7,-7,-8,3,-1, 4,7,-6,1,0,-5,-1,-8, 13,8,8,10,13,0,2,-7, 0,0,0,0,0,0,0,0];
  const MG_KNIGHT = [-167,-89,-34,-49,61,-97,-15,-107, -73,-41,72,36,23,62,7,-17, -47,60,37,65,84,129,73,44, -9,17,19,53,37,69,18,22, -13,4,16,13,28,19,21,-8, -23,-9,12,10,19,17,25,-16, -29,-53,-12,-3,-1,18,-14,-19, -105,-21,-58,-33,-17,-28,-19,-23];
  const EG_KNIGHT = [-58,-38,-13,-28,-31,-27,-63,-99, -25,-8,-25,-2,-9,-25,-24,-52, -24,-20,10,9,-1,-9,-19,-41, -17,3,22,22,22,11,8,-18, -18,-6,16,25,16,17,4,-18, -23,-3,-1,15,10,-3,-20,-22, -42,-20,-10,-5,-2,-20,-23,-44, -29,-51,-23,-15,-22,-18,-50,-64];
  const MG_BISHOP = [-29,4,-82,-37,-25,-42,7,-8, -26,16,-18,-13,30,59,18,-47, -16,37,43,40,35,50,37,-2, -4,5,19,50,37,37,7,-2, -6,13,13,26,34,12,10,4, 0,15,15,15,14,27,18,10, 4,15,16,0,7,21,33,1, -33,-3,-14,-21,-13,-12,-39,-21];
  const EG_BISHOP = [-14,-21,-11,-8,-7,-9,-17,-24, -8,-4,7,-12,-3,-13,-4,-14, 2,-8,0,-1,-2,6,0,4, -3,9,12,9,14,10,3,2, -6,3,13,19,7,10,-3,-9, -12,-3,8,10,13,3,-7,-15, -14,-18,-7,-1,4,-9,-15,-27, -23,-9,-23,-5,-9,-16,-5,-17];
  const MG_ROOK = [32,42,32,51,63,9,31,43, 27,32,58,62,80,67,26,44, -5,19,26,36,17,45,61,16, -24,-11,7,26,24,35,-8,-20, -36,-26,-12,-1,9,-7,6,-23, -45,-25,-16,-17,3,0,-5,-33, -44,-16,-20,-9,-1,11,-6,-71, -19,-13,1,17,16,7,-37,-26];
  const EG_ROOK = [13,10,18,15,12,12,8,5, 11,13,13,11,-3,3,8,3, 7,7,7,5,4,-3,-5,-3, 4,3,13,1,2,1,-1,2, 3,5,8,4,-5,-6,-8,-11, -4,0,-5,-1,-7,-12,-8,-16, -6,-6,0,2,-9,-9,-11,-3, -9,2,3,-1,-5,-13,4,-20];
  const MG_QUEEN = [-28,0,29,12,59,44,43,45, -24,-39,-5,1,-16,57,28,54, -13,-17,7,8,29,56,47,57, -27,-27,-16,-16,-1,17,-2,1, -9,-26,-9,-10,-2,-4,3,-3, -14,2,-11,-2,-5,2,14,5, -35,-8,11,2,8,15,-3,1, -1,-18,-9,10,-15,-25,-31,-50];
  const EG_QUEEN = [-9,22,22,27,27,19,10,20, -17,20,32,41,58,25,30,0, -20,6,9,49,47,35,19,9, 3,22,24,45,57,40,57,36, -18,28,19,47,31,34,39,23, -16,-27,15,6,9,17,10,5, -22,-23,-30,-16,-16,-23,-36,-32, -33,-28,-22,-43,-5,-32,-20,-41];
  const MG_KING = [-65,23,16,-15,-56,-34,2,13, 29,-1,-20,-7,-8,-4,-38,-29, -9,24,2,-16,-20,6,22,-22, -17,-20,-12,-27,-30,-25,-14,-36, -49,-1,-27,-39,-46,-44,-33,-51, -14,-14,-22,-46,-44,-30,-15,-27, 1,7,-8,-64,-43,-16,9,8, -15,36,12,-54,8,-28,24,14];
  const EG_KING = [-74,-35,-18,-18,-11,15,4,-17, -12,17,14,17,17,38,23,11, 10,17,23,15,20,45,44,13, -8,22,24,27,26,33,26,3, -18,-4,21,24,27,23,9,-11, -19,-3,11,21,23,16,7,-9, -27,-11,4,13,14,4,-5,-17, -53,-34,-21,-11,-28,-14,-24,-43];

  const MG_TABLES = [null, MG_PAWN, MG_KNIGHT, MG_BISHOP, MG_ROOK, MG_QUEEN, MG_KING];
  const EG_TABLES = [null, EG_PAWN, EG_KNIGHT, EG_BISHOP, EG_ROOK, EG_QUEEN, EG_KING];
  const PST_MG = new Int16Array(16 * 128), PST_EG = new Int16Array(16 * 128);
  for (let pt = 1; pt <= 6; pt++) {
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      const sq = (r << 4) | f, wi = ((7 - r) << 3) | f, bi = (r << 3) | f;
      PST_MG[(pt << 7) | sq] = MG_VALUE[pt] + MG_TABLES[pt][wi];
      PST_EG[(pt << 7) | sq] = EG_VALUE[pt] + EG_TABLES[pt][wi];
      PST_MG[((pt | 8) << 7) | sq] = -(MG_VALUE[pt] + MG_TABLES[pt][bi]);
      PST_EG[((pt | 8) << 7) | sq] = -(EG_VALUE[pt] + EG_TABLES[pt][bi]);
    }
  }

  // Logarithmic LMR lookup table
  const LMR_TABLE = Array.from({ length: 64 }, (_, d) => {
    const row = new Int8Array(64);
    for (let m = 0; m < 64; m++) {
      row[m] = (d >= 2 && m >= 2) ? Math.max(1, Math.floor(0.75 + Math.log(d) * Math.log(m) / 2.2)) : 0;
    }
    return row;
  });

  // Expanded GM Opening Book
  const OPENING_BOOK = {
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq': [['e2e4','킹스 폰 오프닝'],['d2d4','퀸즈 폰 오프닝'],['c2c4','잉글리시 오프닝'],['g1f3','레티 오프닝']],
    'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq': [['c7c5','시실리안 디펜스'],['e7e5','오픈 게임'],['e7e6','프렌치 디펜스'],['c7c6','카로칸 디펜스']],
    'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq': [['g8f6','인디안 디펜스'],['d7d5','클로즈드 게임']],
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq': [['g1f3','킹스 나이트']],
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq': [['b8c6','나이트 디펜스'],['g8f6','페트로프 디펜스']],
    'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq': [['f1b5','루이 로페즈'],['f1c4','이탈리안 게임'],['d2d4','스카치 게임']],
    'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq': [['a7a6','루이 로페즈: 모르피'],['g8f6','루이 로페즈: 베를린']],
    'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq': [['f8c5','지우코 피아노'],['g8f6','투 나이츠 디펜스']],
    'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq': [['g1f3','오픈 시실리안'],['b1c3','클로즈드 시실리안']],
    'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq': [['d7d6','시실리안 나지도프/드래곤'],['b8c6','시실리안 스베시니코프'],['e7e6','시실리안 타이마노프']],
    'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq': [['c2c4','퀸즈 갬빗'],['c1f4','런던 시스템']],
    'rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq': [['e7e6','퀸즈 갬빗 거절(QGD)'],['c7c6','슬라브 디펜스'],['d5c4','퀸즈 갬빗 수락(QGA)']],
    'rnbqkb1r/pppppppp/5n2/8/3P4/8/PPP1PPPP/RNBQKBNR w KQkq': [['c2c4','인디안 메인라인'],['g1f3','런던/콜레']],
    'rnbqkb1r/pppppppp/5n2/8/2PP4/8/PP2PPPP/RNBQKBNR b KQkq': [['g7g6','킹스 인디안 / 그륀펠트'],['e7e6','님조 / QID']],
    'rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq': [['d2d4','카로칸 메인라인']],
    'rnbqkbnr/pppp1ppp/4p3/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq': [['d2d4','프렌치 메인라인']],
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq': [['d2d4','스카치/센터']]
  };

  function classifyMove(lossCp) {
    if (lossCp <= 10) return { key: 'best', label: '최선', color: '#0c7a5b' };
    if (lossCp <= 35) return { key: 'good', label: '좋음', color: '#4c8230' };
    if (lossCp <= 85) return { key: 'inacc', label: '부정확', color: '#b7791f' };
    if (lossCp <= 190) return { key: 'mistake', label: '실수', color: '#c05621' };
    return { key: 'blunder', label: '블런더', color: '#b91c1c' };
  }

  class Board {
    constructor() {
      this.sq = new Uint8Array(128);
      this.side = WHITE;
      this.castle = 0;
      this.ep = -1;
      this.halfmove = 0;
      this.fullmove = 1;
      this.kingSq = [0, 0];
      this.hashHi = 0;
      this.hashLo = 0;
      this.history = [];
      this.hashHistory = [];
      this.loadFEN('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    }

    loadFEN(fen) {
      this.sq.fill(0);
      const parts = fen.trim().split(/\s+/);
      const rows = (parts[0] || '').split('/');
      for (let r = 0; r < 8; r++) {
        let f = 0;
        const row = rows[r] || '';
        for (let i = 0; i < row.length; i++) {
          const ch = row[i];
          if (ch >= '1' && ch <= '8') f += parseInt(ch, 10);
          else {
            const p = CHAR_PIECE[ch];
            if (p) {
              const sq = ((7 - r) << 4) | f;
              this.sq[sq] = p;
              if (p === W_KING) this.kingSq[WHITE] = sq;
              if (p === B_KING) this.kingSq[BLACK] = sq;
              f++;
            }
          }
        }
      }
      this.side = parts[1] === 'b' ? BLACK : WHITE;
      this.castle = 0;
      const cs = parts[2] || '-';
      if (cs.includes('K')) this.castle |= 1;
      if (cs.includes('Q')) this.castle |= 2;
      if (cs.includes('k')) this.castle |= 4;
      if (cs.includes('q')) this.castle |= 8;
      this.ep = (parts[3] && parts[3] !== '-') ? algToSq(parts[3]) : -1;
      this.halfmove = parseInt(parts[4] || '0', 10) || 0;
      this.fullmove = parseInt(parts[5] || '1', 10) || 1;
      this.history = [];
      this.recomputeHash();
      this.hashHistory = [[this.hashHi, this.hashLo]];
    }

    getFEN(shortKey) {
      let s = '';
      for (let r = 7; r >= 0; r--) {
        let e = 0;
        for (let f = 0; f < 8; f++) {
          const p = this.sq[(r << 4) | f];
          if (!p) e++; else { if (e) { s += e; e = 0; } s += PIECE_CHAR[p]; }
        }
        if (e) s += e;
        if (r > 0) s += '/';
      }
      s += this.side === WHITE ? ' w ' : ' b ';
      let c = '';
      if (this.castle & 1) c += 'K';
      if (this.castle & 2) c += 'Q';
      if (this.castle & 4) c += 'k';
      if (this.castle & 8) c += 'q';
      s += c || '-';
      if (shortKey) return s;
      return `${s} ${this.ep !== -1 ? sqToAlg(this.ep) : '-'} ${this.halfmove} ${this.fullmove}`;
    }

    recomputeHash() {
      let hi = 0, lo = 0;
      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
        const sq = (r << 4) | f, p = this.sq[sq];
        if (p) { const i = (p << 7) | sq; hi ^= Z_PIECE_HI[i]; lo ^= Z_PIECE_LO[i]; }
      }
      if (this.side === BLACK) { hi ^= Z_SIDE_HI; lo ^= Z_SIDE_LO; }
      hi ^= Z_CASTLE_HI[this.castle]; lo ^= Z_CASTLE_LO[this.castle];
      if (this.ep !== -1) { const ef = this.ep & 7; hi ^= Z_EP_HI[ef]; lo ^= Z_EP_LO[ef]; }
      this.hashHi = hi >>> 0; this.hashLo = lo >>> 0;
    }

    isSquareAttacked(sq, byColor) {
      const b = this.sq;
      if (byColor === WHITE) {
        if (!((sq - 17) & 0x88) && b[sq - 17] === W_PAWN) return true;
        if (!((sq - 15) & 0x88) && b[sq - 15] === W_PAWN) return true;
      } else {
        if (!((sq + 17) & 0x88) && b[sq + 17] === B_PAWN) return true;
        if (!((sq + 15) & 0x88) && b[sq + 15] === B_PAWN) return true;
      }
      const kn = KNIGHT | (byColor << 3);
      for (let i = 0; i < 8; i++) { const t = sq + N_OFFSETS[i]; if (!(t & 0x88) && b[t] === kn) return true; }
      const kg = KING | (byColor << 3);
      for (let i = 0; i < 8; i++) { const t = sq + Q_OFFSETS[i]; if (!(t & 0x88) && b[t] === kg) return true; }
      const bi = BISHOP | (byColor << 3), qu = QUEEN | (byColor << 3), rk = ROOK | (byColor << 3);
      for (let i = 0; i < 4; i++) {
        let t = sq + B_OFFSETS[i];
        while (!(t & 0x88)) { const p = b[t]; if (p) { if (p === bi || p === qu) return true; break; } t += B_OFFSETS[i]; }
      }
      for (let i = 0; i < 4; i++) {
        let t = sq + R_OFFSETS[i];
        while (!(t & 0x88)) { const p = b[t]; if (p) { if (p === rk || p === qu) return true; break; } t += R_OFFSETS[i]; }
      }
      return false;
    }

    inCheck(c) { return this.isSquareAttacked(this.kingSq[c === undefined ? this.side : c], (c === undefined ? this.side : c) ^ 1); }

    makeMove(m) {
      const from = mFrom(m), to = mTo(m), cap = mCap(m), promo = mPromo(m), ep = mEP(m), cas = mCastle(m);
      const p = this.sq[from], us = this.side, them = us ^ 1;
      this.history.push({ m, piece: p, castle: this.castle, ep: this.ep, halfmove: this.halfmove, fullmove: this.fullmove, hashHi: this.hashHi, hashLo: this.hashLo });
      let hi = this.hashHi, lo = this.hashLo;
      if (this.ep !== -1) { const ef = this.ep & 7; hi ^= Z_EP_HI[ef]; lo ^= Z_EP_LO[ef]; }
      hi ^= Z_CASTLE_HI[this.castle]; lo ^= Z_CASTLE_LO[this.castle];
      const fi = (p << 7) | from; hi ^= Z_PIECE_HI[fi]; lo ^= Z_PIECE_LO[fi];
      this.sq[from] = EMPTY;
      if (ep) {
        const cs = us === WHITE ? to - 16 : to + 16, cp = this.sq[cs], ci = (cp << 7) | cs;
        hi ^= Z_PIECE_HI[ci]; lo ^= Z_PIECE_LO[ci]; this.sq[cs] = EMPTY;
      } else if (cap) { const ci = (cap << 7) | to; hi ^= Z_PIECE_HI[ci]; lo ^= Z_PIECE_LO[ci]; }
      const placed = promo ? (promo | (us << 3)) : p;
      this.sq[to] = placed;
      const ti = (placed << 7) | to; hi ^= Z_PIECE_HI[ti]; lo ^= Z_PIECE_LO[ti];
      if ((p & 7) === KING) {
        this.kingSq[us] = to;
        if (cas) {
          const mv = (rf, rt, rp) => { hi ^= Z_PIECE_HI[(rp<<7)|rf] ^ Z_PIECE_HI[(rp<<7)|rt]; lo ^= Z_PIECE_LO[(rp<<7)|rf] ^ Z_PIECE_LO[(rp<<7)|rt]; this.sq[rf] = EMPTY; this.sq[rt] = rp; };
          if (to === 6) mv(7, 5, W_ROOK);
          else if (to === 2) mv(0, 3, W_ROOK);
          else if (to === 118) mv(119, 117, B_ROOK);
          else if (to === 114) mv(112, 115, B_ROOK);
        }
      }
      if (from === 4 || to === 4) this.castle &= ~3;
      if (from === 7 || to === 7) this.castle &= ~1;
      if (from === 0 || to === 0) this.castle &= ~2;
      if (from === 116 || to === 116) this.castle &= ~12;
      if (from === 119 || to === 119) this.castle &= ~4;
      if (from === 112 || to === 112) this.castle &= ~8;
      this.ep = -1;
      if ((p & 7) === PAWN && Math.abs(to - from) === 32) { this.ep = (from + to) >>> 1; const ef = this.ep & 7; hi ^= Z_EP_HI[ef]; lo ^= Z_EP_LO[ef]; }
      hi ^= Z_CASTLE_HI[this.castle]; lo ^= Z_CASTLE_LO[this.castle];
      if ((p & 7) === PAWN || cap || ep) this.halfmove = 0; else this.halfmove++;
      if (us === BLACK) this.fullmove++;
      this.side = them; hi ^= Z_SIDE_HI; lo ^= Z_SIDE_LO;
      this.hashHi = hi >>> 0; this.hashLo = lo >>> 0;
      this.hashHistory.push([this.hashHi, this.hashLo]);
      if (this.isSquareAttacked(this.kingSq[us], them)) { this.unmakeMove(); return false; }
      return true;
    }

    unmakeMove() {
      const h = this.history.pop(); this.hashHistory.pop();
      const m = h.m, from = mFrom(m), to = mTo(m), cap = mCap(m), ep = mEP(m), cas = mCastle(m);
      const them = this.side, us = them ^ 1;
      this.side = us; this.castle = h.castle; this.ep = h.ep; this.halfmove = h.halfmove; this.fullmove = h.fullmove;
      this.hashHi = h.hashHi; this.hashLo = h.hashLo;
      const p = h.piece;
      this.sq[from] = p;
      this.sq[to] = ep ? EMPTY : cap;
      if (ep) this.sq[us === WHITE ? to - 16 : to + 16] = PAWN | (them << 3);
      if ((p & 7) === KING) {
        this.kingSq[us] = from;
        if (cas) {
          if (to === 6) { this.sq[7] = W_ROOK; this.sq[5] = EMPTY; }
          else if (to === 2) { this.sq[0] = W_ROOK; this.sq[3] = EMPTY; }
          else if (to === 118) { this.sq[119] = B_ROOK; this.sq[117] = EMPTY; }
          else if (to === 114) { this.sq[112] = B_ROOK; this.sq[115] = EMPTY; }
        }
      }
    }

    makeNullMove() {
      this.history.push({ m: 0, castle: this.castle, ep: this.ep, halfmove: this.halfmove, fullmove: this.fullmove, hashHi: this.hashHi, hashLo: this.hashLo });
      if (this.ep !== -1) { const ef = this.ep & 7; this.hashHi = (this.hashHi ^ Z_EP_HI[ef]) >>> 0; this.hashLo = (this.hashLo ^ Z_EP_LO[ef]) >>> 0; }
      this.ep = -1; this.side ^= 1;
      this.hashHi = (this.hashHi ^ Z_SIDE_HI) >>> 0; this.hashLo = (this.hashLo ^ Z_SIDE_LO) >>> 0;
      this.hashHistory.push([this.hashHi, this.hashLo]);
    }
    unmakeNullMove() {
      const h = this.history.pop(); this.hashHistory.pop();
      this.side ^= 1; this.ep = h.ep; this.castle = h.castle; this.halfmove = h.halfmove; this.fullmove = h.fullmove;
      this.hashHi = h.hashHi; this.hashLo = h.hashLo;
    }

    hasNonPawnMaterial(color) {
      const sh = color << 3;
      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
        const p = this.sq[(r << 4) | f];
        if (p && (p & 8) === sh) { const t = p & 7; if (t >= KNIGHT && t <= QUEEN) return true; }
      }
      return false;
    }

    isRepetition() {
      const n = this.hashHistory.length, lim = Math.max(0, n - 1 - this.halfmove);
      for (let i = n - 3; i >= lim; i -= 2) if (this.hashHistory[i][0] === this.hashHi && this.hashHistory[i][1] === this.hashLo) return true;
      return false;
    }

    isInsufficientMaterial() {
      let wm = 0, bm = 0;
      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
        const p = this.sq[(r << 4) | f]; if (!p) continue;
        const t = p & 7;
        if (t === PAWN || t === ROOK || t === QUEEN) return false;
        if (t === KNIGHT || t === BISHOP) { if (p & 8) bm++; else wm++; }
      }
      return wm <= 1 && bm <= 1;
    }

    genMoves(capsOnly) {
      const moves = [], b = this.sq, us = this.side, them = us ^ 1, sh = us << 3;
      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
        const sq = (r << 4) | f, p = b[sq];
        if (!p || (p & 8) !== sh) continue;
        const t = p & 7;
        if (t === PAWN) {
          const dir = us === WHITE ? 16 : -16, sr = us === WHITE ? 1 : 6, pr = us === WHITE ? 6 : 1, isP = r === pr;
          const t1 = sq + dir;
          if (!b[t1]) {
            if (isP) { for (let pp = 5; pp >= 2; pp--) moves.push(packMove(sq, t1, 0, pp, 0, 0)); }
            else if (!capsOnly) {
              moves.push(packMove(sq, t1, 0, 0, 0, 0));
              if (r === sr && !b[sq + dir * 2]) moves.push(packMove(sq, sq + dir * 2, 0, 0, 0, 0));
            }
          }
          const co = us === WHITE ? [15, 17] : [-15, -17];
          for (let i = 0; i < 2; i++) {
            const ct = sq + co[i]; if (ct & 0x88) continue;
            const cp = b[ct];
            if (cp && (cp & 8) !== sh) {
              if (isP) { for (let pp = 5; pp >= 2; pp--) moves.push(packMove(sq, ct, cp, pp, 0, 0)); }
              else moves.push(packMove(sq, ct, cp, 0, 0, 0));
            } else if (ct === this.ep) moves.push(packMove(sq, ct, PAWN | (them << 3), 0, 1, 0));
          }
        } else if (t === KNIGHT) {
          for (let i = 0; i < 8; i++) {
            const to = sq + N_OFFSETS[i]; if (to & 0x88) continue;
            const cp = b[to];
            if (!cp) { if (!capsOnly) moves.push(packMove(sq, to, 0, 0, 0, 0)); }
            else if ((cp & 8) !== sh) moves.push(packMove(sq, to, cp, 0, 0, 0));
          }
        } else if (t === BISHOP || t === ROOK || t === QUEEN) {
          const offs = t === BISHOP ? B_OFFSETS : (t === ROOK ? R_OFFSETS : Q_OFFSETS);
          for (let i = 0; i < offs.length; i++) {
            let to = sq + offs[i];
            while (!(to & 0x88)) {
              const cp = b[to];
              if (!cp) { if (!capsOnly) moves.push(packMove(sq, to, 0, 0, 0, 0)); }
              else { if ((cp & 8) !== sh) moves.push(packMove(sq, to, cp, 0, 0, 0)); break; }
              to += offs[i];
            }
          }
        } else if (t === KING) {
          for (let i = 0; i < 8; i++) {
            const to = sq + Q_OFFSETS[i]; if (to & 0x88) continue;
            const cp = b[to];
            if (!cp) { if (!capsOnly) moves.push(packMove(sq, to, 0, 0, 0, 0)); }
            else if ((cp & 8) !== sh) moves.push(packMove(sq, to, cp, 0, 0, 0));
          }
          if (!capsOnly) {
            if (us === WHITE && sq === 4) {
              if ((this.castle & 1) && !b[5] && !b[6] && b[7] === W_ROOK && !this.isSquareAttacked(4, BLACK) && !this.isSquareAttacked(5, BLACK) && !this.isSquareAttacked(6, BLACK)) moves.push(packMove(4, 6, 0, 0, 0, 1));
              if ((this.castle & 2) && !b[3] && !b[2] && !b[1] && b[0] === W_ROOK && !this.isSquareAttacked(4, BLACK) && !this.isSquareAttacked(3, BLACK) && !this.isSquareAttacked(2, BLACK)) moves.push(packMove(4, 2, 0, 0, 0, 1));
            } else if (us === BLACK && sq === 116) {
              if ((this.castle & 4) && !b[117] && !b[118] && b[119] === B_ROOK && !this.isSquareAttacked(116, WHITE) && !this.isSquareAttacked(117, WHITE) && !this.isSquareAttacked(118, WHITE)) moves.push(packMove(116, 118, 0, 0, 0, 1));
              if ((this.castle & 8) && !b[115] && !b[114] && !b[113] && b[112] === B_ROOK && !this.isSquareAttacked(116, WHITE) && !this.isSquareAttacked(115, WHITE) && !this.isSquareAttacked(114, WHITE)) moves.push(packMove(116, 114, 0, 0, 0, 1));
            }
          }
        }
      }
      return moves;
    }

    genLegalMoves() {
      const p = this.genMoves(false), out = [];
      for (let i = 0; i < p.length; i++) if (this.makeMove(p[i])) { out.push(p[i]); this.unmakeMove(); }
      return out;
    }

    moveToSAN(m) {
      const from = mFrom(m), to = mTo(m), cap = mCap(m), promo = mPromo(m), cas = mCastle(m), ep = mEP(m);
      const p = this.sq[from], t = p & 7;
      let san = '';
      if (cas) san = (to & 7) === 6 ? 'O-O' : 'O-O-O';
      else if (t === PAWN) {
        san = (cap || ep) ? (FILES[from & 7] + 'x' + sqToAlg(to)) : sqToAlg(to);
        if (promo) san += '=' + ['','','N','B','R','Q'][promo];
      } else {
        san = ['','','N','B','R','Q','K'][t];
        const leg = this.genLegalMoves();
        let same = false, sf = false, sr = false;
        for (let i = 0; i < leg.length; i++) {
          const om = leg[i]; if (om === m) continue;
          if (mTo(om) === to && this.sq[mFrom(om)] === p) {
            same = true;
            if ((mFrom(om) & 7) === (from & 7)) sf = true;
            if ((mFrom(om) >>> 4) === (from >>> 4)) sr = true;
          }
        }
        if (same) san += !sf ? FILES[from & 7] : (!sr ? RANKS[from >>> 4] : sqToAlg(from));
        if (cap) san += 'x';
        san += sqToAlg(to);
      }
      if (this.makeMove(m)) {
        if (this.inCheck()) san += this.genLegalMoves().length === 0 ? '#' : '+';
        this.unmakeMove();
      }
      return san;
    }

    evaluate() {
      const b = this.sq;
      let mg = 0, eg = 0, phase = 0, wb = 0, bb = 0;
      const wp = [0,0,0,0,0,0,0,0], bp = [0,0,0,0,0,0,0,0];
      const wMax = [-1,-1,-1,-1,-1,-1,-1,-1], bMin = [8,8,8,8,8,8,8,8];
      const rooks = [], knights = [];

      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
        const sq = (r << 4) | f, p = b[sq]; if (!p) continue;
        const t = p & 7, idx = (p << 7) | sq;
        mg += PST_MG[idx]; eg += PST_EG[idx]; phase += PHASE_INC[t];
        if (p === W_BISHOP) wb++; else if (p === B_BISHOP) bb++;
        else if (p === W_PAWN) { wp[f]++; if (r > wMax[f]) wMax[f] = r; }
        else if (p === B_PAWN) { bp[f]++; if (r < bMin[f]) bMin[f] = r; }
        else if (t === ROOK) rooks.push([r, f, p & 8 ? BLACK : WHITE]);
        else if (t === KNIGHT) knights.push([r, f, p & 8 ? BLACK : WHITE, sq]);
      }

      if (wb >= 2) { mg += 34; eg += 54; }
      if (bb >= 2) { mg -= 34; eg -= 54; }

      const pMG = [0,5,10,20,38,68,125,0], pEG = [0,10,20,36,64,110,185,0];
      for (let f = 0; f < 8; f++) {
        if (wp[f] > 1) { mg -= 12 * (wp[f] - 1); eg -= 18 * (wp[f] - 1); }
        if (bp[f] > 1) { mg += 12 * (bp[f] - 1); eg += 18 * (bp[f] - 1); }
        const l = f > 0 ? f - 1 : -1, ri = f < 7 ? f + 1 : -1;
        if (wp[f]) {
          if ((l < 0 || !wp[l]) && (ri < 0 || !wp[ri])) { mg -= 14; eg -= 18; }
          const wr = wMax[f];
          if (bMin[f] >= wr && (l < 0 || bMin[l] >= wr) && (ri < 0 || bMin[ri] >= wr)) { mg += pMG[wr]; eg += pEG[wr]; }
        }
        if (bp[f]) {
          if ((l < 0 || !bp[l]) && (ri < 0 || !bp[ri])) { mg += 14; eg += 18; }
          const br = bMin[f];
          if (wMax[f] <= br && (l < 0 || wMax[l] <= br) && (ri < 0 || wMax[ri] <= br)) { mg -= pMG[7 - br]; eg -= pEG[7 - br]; }
        }
      }

      // Rook on open/semi-open file + 7th rank
      for (let i = 0; i < rooks.length; i++) {
        const [r, f, c] = rooks[i];
        if (c === WHITE) {
          if (!wp[f]) { mg += !bp[f] ? 26 : 13; eg += !bp[f] ? 15 : 8; }
          if (r === 6) { mg += 28; eg += 20; }
        } else {
          if (!bp[f]) { mg -= !wp[f] ? 26 : 13; eg -= !wp[f] ? 15 : 8; }
          if (r === 1) { mg -= 28; eg -= 20; }
        }
      }

      // Knight outpost bonus
      for (let i = 0; i < knights.length; i++) {
        const [r, f, c, sq] = knights[i];
        const l = f > 0 ? f - 1 : -1, ri = f < 7 ? f + 1 : -1;
        if (c === WHITE && r >= 3 && r <= 5) {
          const enemyCanKick = (l >= 0 && bMin[l] > r) || (ri >= 0 && bMin[ri] > r);
          const supported = (!(sq - 17 & 0x88) && b[sq - 17] === W_PAWN) || (!(sq - 15 & 0x88) && b[sq - 15] === W_PAWN);
          if (!enemyCanKick && supported) { mg += 22; eg += 12; }
        } else if (c === BLACK && r >= 2 && r <= 4) {
          const enemyCanKick = (l >= 0 && wMax[l] < r) || (ri >= 0 && wMax[ri] < r);
          const supported = (!(sq + 17 & 0x88) && b[sq + 17] === B_PAWN) || (!(sq + 15 & 0x88) && b[sq + 15] === B_PAWN);
          if (!enemyCanKick && supported) { mg -= 22; eg -= 12; }
        }
      }

      // King pawn shield (middlegame)
      const wk = this.kingSq[WHITE], wkf = wk & 7, wkr = wk >>> 4;
      if (wkr === 0) {
        for (let df = -1; df <= 1; df++) {
          const nf = wkf + df;
          if (nf >= 0 && nf < 8) {
            if (b[16 | nf] === W_PAWN) mg += 12;
            else if (b[32 | nf] === W_PAWN) mg += 6;
          }
        }
      }
      const bk = this.kingSq[BLACK], bkf = bk & 7, bkr = bk >>> 4;
      if (bkr === 7) {
        for (let df = -1; df <= 1; df++) {
          const nf = bkf + df;
          if (nf >= 0 && nf < 8) {
            if (b[96 | nf] === B_PAWN) mg -= 12;
            else if (b[80 | nf] === B_PAWN) mg -= 6;
          }
        }
      }

      if (phase > 24) phase = 24;
      const sc = ((mg * phase + eg * (24 - phase)) / 24) | 0;
      return (this.side === WHITE ? sc : -sc) + 12;
    }
  }

  class TT {
    constructor(mb) { this.resize(mb || 32); }
    resize(mb) {
      const target = Math.max(65536, (mb * 1024 * 1024 / 16) | 0);
      let sz = 1; while ((sz << 1) <= target) sz <<= 1;
      this.size = sz; this.mask = sz - 1;
      this.keyHi = new Uint32Array(sz); this.keyLo = new Uint32Array(sz);
      this.score = new Int16Array(sz); this.depth = new Int8Array(sz);
      this.flag = new Uint8Array(sz); this.move = new Int32Array(sz);
      this.used = 0;
    }
    clear() { this.flag.fill(0); this.used = 0; }
    probe(hi, lo) { const i = lo & this.mask; return (this.flag[i] && this.keyHi[i] === hi && this.keyLo[i] === lo) ? i : -1; }
    store(hi, lo, depth, score, flag, move, ply) {
      const i = lo & this.mask;
      if (!this.flag[i]) this.used++;
      else if (this.depth[i] > depth + 1 && this.keyLo[i] === lo && flag !== 1) return;
      let s = score;
      if (s > MATE_SCORE - 128) s += ply; else if (s < -MATE_SCORE + 128) s -= ply;
      this.keyHi[i] = hi; this.keyLo[i] = lo; this.depth[i] = depth; this.score[i] = s; this.flag[i] = flag; this.move[i] = move;
    }
    getScore(i, ply) {
      let s = this.score[i];
      if (s > MATE_SCORE - 128) s -= ply; else if (s < -MATE_SCORE + 128) s += ply;
      return s;
    }
    hashfull() { return Math.min(1000, Math.round(this.used * 1000 / this.size)); }
  }

  class Engine {
    constructor(postInfo) {
      this.board = new Board();
      this.tt = new TT(32);
      this.killers = new Int32Array(128 * 2);
      this.history = new Int32Array(2 * 128 * 128);
      this.countermove = new Int32Array(128 * 128);
      this.nodes = 0; this.seldepth = 0; this.stopFlag = false;
      this.endTime = 0; this.startTime = 0; this.ignoreTime = false;
      this.postInfo = postInfo || (() => {});
    }

    scoreMove(m, ttMove, ply, prevMove) {
      if (m === ttMove) return 10000000;
      const cap = mCap(m), promo = mPromo(m);
      if (cap) return 1000000 + (cap & 7) * 100 - (this.board.sq[mFrom(m)] & 7);
      if (promo) return 900000 + promo * 100;
      if (ply < 128) {
        if (m === this.killers[ply * 2]) return 800000;
        if (m === this.killers[ply * 2 + 1]) return 790000;
      }
      if (prevMove) {
        const cm = this.countermove[(mFrom(prevMove) << 7) | mTo(prevMove)];
        if (m === cm) return 780000;
      }
      return this.history[(this.board.side << 14) | (mFrom(m) << 7) | mTo(m)];
    }

    qsearch(alpha, beta, ply) {
      if (ply > this.seldepth) this.seldepth = ply;
      if ((++this.nodes & 4095) === 0 && !this.ignoreTime && performance.now() >= this.endTime) { this.stopFlag = true; return 0; }
      if (ply >= 100) return this.board.evaluate();
      const inChk = this.board.inCheck();
      const stand = inChk ? -INF : this.board.evaluate();
      if (!inChk) { if (stand >= beta) return beta; if (stand > alpha) alpha = stand; }
      const moves = this.board.genMoves(!inChk);
      const scores = new Int32Array(moves.length);
      for (let i = 0; i < moves.length; i++) scores[i] = this.scoreMove(moves[i], 0, ply, 0);
      let legal = 0;
      for (let i = 0; i < moves.length; i++) {
        let bi = i; for (let j = i + 1; j < moves.length; j++) if (scores[j] > scores[bi]) bi = j;
        const m = moves[bi]; moves[bi] = moves[i]; scores[bi] = scores[i];
        if (!inChk && !mPromo(m) && stand + PIECE_VAL[mCap(m) & 7] + 200 <= alpha) continue;
        if (!this.board.makeMove(m)) continue;
        legal++;
        const s = -this.qsearch(-beta, -alpha, ply + 1);
        this.board.unmakeMove();
        if (this.stopFlag) return 0;
        if (s >= beta) return beta;
        if (s > alpha) alpha = s;
      }
      if (inChk && legal === 0) return -MATE_SCORE + ply;
      return alpha;
    }

    search(depth, alpha, beta, ply, allowNull, prevMove) {
      if (ply > this.seldepth) this.seldepth = ply;
      if ((++this.nodes & 4095) === 0 && !this.ignoreTime && performance.now() >= this.endTime) { this.stopFlag = true; return 0; }
      if (ply > 0 && (this.board.halfmove >= 100 || this.board.isRepetition() || this.board.isInsufficientMaterial())) return 0;
      const inChk = this.board.inCheck();
      if (inChk && ply < 48) depth++;
      if (depth <= 0) return this.qsearch(alpha, beta, ply);

      const pv = (beta - alpha) > 1;
      const hi = this.board.hashHi, lo = this.board.hashLo;
      const ttIdx = this.tt.probe(hi, lo);
      let ttMove = 0;
      if (ttIdx !== -1) {
        ttMove = this.tt.move[ttIdx];
        if (!pv && this.tt.depth[ttIdx] >= depth) {
          const ts = this.tt.getScore(ttIdx, ply), fl = this.tt.flag[ttIdx];
          if (fl === 1 || (fl === 2 && ts >= beta) || (fl === 3 && ts <= alpha)) return ts;
        }
      }

      const staticEval = inChk ? -INF : this.board.evaluate();

      // Reverse Futility Pruning (RFP)
      if (!pv && !inChk && depth <= 6 && Math.abs(beta) < MATE_SCORE - 200) {
        if (staticEval - 80 * depth >= beta) return staticEval;
      }

      // Null-Move Pruning (NMP)
      if (allowNull && !inChk && !pv && depth >= 3 && staticEval >= beta && this.board.hasNonPawnMaterial(this.board.side)) {
        const R = 3 + Math.floor(depth / 6);
        this.board.makeNullMove();
        const ns = -this.search(depth - 1 - R, -beta, -beta + 1, ply + 1, false, 0);
        this.board.unmakeNullMove();
        if (this.stopFlag) return 0;
        if (ns >= beta && ns < MATE_SCORE - 200) return beta;
      }

      // Internal Iterative Reduction (IIR)
      if (depth >= 4 && !ttMove && !inChk) depth--;

      const moves = this.board.genMoves(false);
      const scores = new Int32Array(moves.length);
      for (let i = 0; i < moves.length; i++) scores[i] = this.scoreMove(moves[i], ttMove, ply, prevMove);

      const origAlpha = alpha;
      let bestMove = 0, bestScore = -INF, legal = 0;
      const canPrune = !pv && !inChk && depth <= 3 && Math.abs(alpha) < MATE_SCORE - 200;
      const lmpLim = depth === 1 ? 6 : (depth === 2 ? 12 : 20);
      const futMargin = depth * 115 + 60;

      for (let i = 0; i < moves.length; i++) {
        let bi = i; for (let j = i + 1; j < moves.length; j++) if (scores[j] > scores[bi]) bi = j;
        const m = moves[bi]; moves[bi] = moves[i]; scores[bi] = scores[i];
        const quiet = !mCap(m) && !mPromo(m);
        if (!this.board.makeMove(m)) continue;
        legal++;
        const givesChk = this.board.inCheck();

        if (canPrune && quiet && !givesChk && legal > 1 && (legal > lmpLim || (staticEval + futMargin <= alpha && m !== ttMove))) {
          this.board.unmakeMove(); continue;
        }

        let s;
        if (legal === 1) s = -this.search(depth - 1, -beta, -alpha, ply + 1, true, m);
        else {
          let R = 0;
          if (depth >= 3 && legal >= 3 && quiet && !inChk && !givesChk) {
            R = LMR_TABLE[Math.min(depth, 63)][Math.min(legal, 63)];
            if (!pv) R++;
            if (ply < 128 && (m === this.killers[ply * 2] || m === this.killers[ply * 2 + 1])) R--;
            if (R < 0) R = 0;
            if (R >= depth - 1) R = depth - 2;
          }
          s = -this.search(depth - 1 - R, -alpha - 1, -alpha, ply + 1, true, m);
          if (s > alpha && R > 0) s = -this.search(depth - 1, -alpha - 1, -alpha, ply + 1, true, m);
          if (s > alpha && s < beta) s = -this.search(depth - 1, -beta, -alpha, ply + 1, true, m);
        }
        this.board.unmakeMove();
        if (this.stopFlag) return 0;

        if (s > bestScore) { bestScore = s; bestMove = m; }
        if (s > alpha) {
          alpha = s;
          if (alpha >= beta) {
            if (quiet && ply < 128) {
              if (this.killers[ply * 2] !== m) { this.killers[ply * 2 + 1] = this.killers[ply * 2]; this.killers[ply * 2] = m; }
              if (prevMove) this.countermove[(mFrom(prevMove) << 7) | mTo(prevMove)] = m;
              const hiIdx = (this.board.side << 14) | (mFrom(m) << 7) | mTo(m);
              this.history[hiIdx] = Math.min(500000, this.history[hiIdx] + depth * depth);
            }
            break;
          }
        }
      }

      if (legal === 0) return inChk ? (-MATE_SCORE + ply) : 0;
      const fl = bestScore <= origAlpha ? 3 : (bestScore >= beta ? 2 : 1);
      this.tt.store(hi, lo, depth, bestScore, fl, bestMove, ply);
      return bestScore;
    }

    extractPV(firstMove, maxLen) {
      const pvMoves = [], pvSAN = [], pvUCI = [], seen = new Set();
      let cur = firstMove;
      while (cur && pvMoves.length < maxLen) {
        const key = this.board.hashHi + ':' + this.board.hashLo;
        if (seen.has(key)) break;
        seen.add(key);
        if (!this.board.genLegalMoves().includes(cur)) break;
        pvSAN.push(this.board.moveToSAN(cur));
        pvUCI.push(moveToUCI(cur));
        if (!this.board.makeMove(cur)) break;
        pvMoves.push(cur);
        const idx = this.tt.probe(this.board.hashHi, this.board.hashLo);
        cur = idx !== -1 ? this.tt.move[idx] : 0;
      }
      for (let i = 0; i < pvMoves.length; i++) this.board.unmakeMove();
      return { uci: pvUCI, san: pvSAN };
    }

    go(opts) {
      const maxDepth = opts.depth || 12;
      const maxTimeMs = opts.timeMs || 3000;
      const multiPV = Math.max(1, Math.min(3, opts.multiPV || 1));
      const useBook = opts.useBook !== false;
      this.ignoreTime = !!opts.exactDepth;
      this.stopFlag = false; this.nodes = 0; this.seldepth = 0;
      this.startTime = performance.now(); this.endTime = this.startTime + maxTimeMs;
      this.killers.fill(0);
      for (let i = 0; i < this.history.length; i++) this.history[i] = (this.history[i] * 3) >> 2;

      const rootMoves = this.board.genLegalMoves();
      if (!rootMoves.length) return { bestMove: null, lines: [] };

      if (useBook && opts.allowBook) {
        const book = OPENING_BOOK[this.board.getFEN(true)];
        if (book && book.length) {
          const pick = book[Math.floor(Math.random() * book.length)];
          const mv = rootMoves.find(m => moveToUCI(m) === pick[0]);
          if (mv) {
            const line = { multipv: 1, depth: 0, seldepth: 0, score: 15, mate: null, uci: [pick[0]], san: [this.board.moveToSAN(mv)], book: pick[1] };
            this.postInfo({ depth: 0, seldepth: 0, nodes: 0, nps: 0, timeMs: 1, hashfull: this.tt.hashfull(), lines: [line] });
            return { bestMove: pick[0], lines: [line], book: pick[1] };
          }
        }
      }

      const k = Math.min(multiPV, rootMoves.length);
      let lastBest = moveToUCI(rootMoves[0]), lastLines = [], prevScore = 0;

      for (let d = 1; d <= maxDepth; d++) {
        const excluded = new Set(), iterLines = [];
        for (let pv = 1; pv <= k; pv++) {
          let bestM = 0, bestS = -INF;
          const ttIdx = this.tt.probe(this.board.hashHi, this.board.hashLo);
          const ttMove = (pv === 1 && ttIdx !== -1) ? this.tt.move[ttIdx] : 0;
          const scored = rootMoves.filter(m => !excluded.has(m)).map(m => [m, this.scoreMove(m, ttMove, 0, 0)]).sort((a, b) => b[1] - a[1]);

          let alpha = -INF, beta = INF, delta = 35;
          if (pv === 1 && k === 1 && d >= 5 && Math.abs(prevScore) < MATE_SCORE - 200) {
            alpha = Math.max(-INF, prevScore - delta); beta = Math.min(INF, prevScore + delta);
          }

          while (true) {
            bestM = 0; bestS = -INF;
            let a = alpha;
            for (let i = 0; i < scored.length; i++) {
              const m = scored[i][0];
              this.board.makeMove(m);
              let s = i === 0 ? -this.search(d - 1, -beta, -a, 1, true, m) : -this.search(d - 1, -a - 1, -a, 1, true, m);
              if (i > 0 && s > a && s < beta) s = -this.search(d - 1, -beta, -a, 1, true, m);
              this.board.unmakeMove();
              if (this.stopFlag) break;
              if (s > bestS) { bestS = s; bestM = m; }
              if (s > a) a = s;
            }
            if (this.stopFlag) break;
            if (pv === 1 && k === 1 && d >= 5 && bestS <= alpha && alpha > -INF) { alpha = Math.max(-INF, alpha - delta); delta *= 2; }
            else if (pv === 1 && k === 1 && d >= 5 && bestS >= beta && beta < INF) { beta = Math.min(INF, beta + delta); delta *= 2; }
            else break;
          }

          if (this.stopFlag || !bestM) break;
          excluded.add(bestM);
          if (pv === 1) { prevScore = bestS; this.tt.store(this.board.hashHi, this.board.hashLo, d, bestS, 1, bestM, 0); }
          const pvData = this.extractPV(bestM, 12);
          let mate = null;
          if (Math.abs(bestS) > MATE_SCORE - 128) mate = (bestS > 0 ? 1 : -1) * Math.ceil((MATE_SCORE - Math.abs(bestS)) / 2);
          const ws = this.board.side === WHITE ? 1 : -1;
          iterLines.push({ multipv: pv, depth: d, seldepth: this.seldepth, score: bestS * ws, mate: mate !== null ? mate * ws : null, uci: pvData.uci, san: pvData.san });
        }

        if (this.stopFlag && !iterLines.length) break;
        if (iterLines.length) {
          lastLines = iterLines; lastBest = iterLines[0].uci[0] || lastBest;
          const elapsed = Math.max(1, performance.now() - this.startTime);
          this.postInfo({ depth: d, seldepth: this.seldepth, nodes: this.nodes, nps: Math.round(this.nodes * 1000 / elapsed), timeMs: Math.round(elapsed), hashfull: this.tt.hashfull(), lines: lastLines });
          if (k === 1 && lastLines[0].mate !== null && Math.abs(lastLines[0].mate) <= Math.ceil(d / 2)) break;
        }
        if (this.ignoreTime && d >= maxDepth) this.ignoreTime = false;
        if (this.stopFlag || (!this.ignoreTime && performance.now() >= this.endTime)) break;
      }
      return { bestMove: lastBest, lines: lastLines };
    }
  }


  const DIFFICULTY_LEVELS = [
    { id: 1, key: 'beginner',     label: '입문',      elo: '~600',   depth: 1,  timeMs: 350,  multiPV: 4, blunderChance: 0.35, noiseCp: 140, useBook: false, minDelayMs: 650,  desc: '처음 시작하는 분께 · 가끔 실수' },
    { id: 2, key: 'casual',       label: '초급',      elo: '~950',   depth: 2,  timeMs: 550,  multiPV: 3, blunderChance: 0.18, noiseCp: 85,  useBook: false, minDelayMs: 800,  desc: '기본 행마와 전술을 익히는 단계' },
    { id: 3, key: 'intermediate', label: '중급',      elo: '~1300',  depth: 4,  timeMs: 950,  multiPV: 2, blunderChance: 0.05, noiseCp: 45,  useBook: true,  minDelayMs: 950,  desc: '기물 손실을 줄이는 안정적 플레이' },
    { id: 4, key: 'club',         label: '클럽',      elo: '~1650',  depth: 7,  timeMs: 1800, multiPV: 1, blunderChance: 0.0,  noiseCp: 15,  useBook: true,  minDelayMs: 1100, desc: '강한 동호인 수준의 전술과 포지션' },
    { id: 5, key: 'advanced',     label: '상급',      elo: '~1950',  depth: 10, timeMs: 3200, multiPV: 1, blunderChance: 0.0,  noiseCp: 0,   useBook: true,  minDelayMs: 1250, desc: '깊은 계산과 엔드게임 이해' },
    { id: 6, key: 'master',       label: '마스터',    elo: '~2200',  depth: 13, timeMs: 5000, multiPV: 1, blunderChance: 0.0,  noiseCp: 0,   useBook: true,  minDelayMs: 1400, desc: '강력한 PVS·LMR 정밀 탐색' },
    { id: 7, key: 'pro',          label: '프로/최강', elo: 'Max',    depth: 18, timeMs: 8000, multiPV: 1, blunderChance: 0.0,  noiseCp: 0,   useBook: true,  minDelayMs: 1600, desc: '엔진 최대 강도 (서버 실행 권장)' }
  ];

  function getDifficultyLevel(id) {
    const n = Number(id);
    return DIFFICULTY_LEVELS.find(l => l.id === n) || DIFFICULTY_LEVELS[3];
  }

  Engine.prototype.goWithLevel = function(levelId, opts = {}) {
    const lv = getDifficultyLevel(levelId);
    const res = this.go({
      depth: opts.depth ?? lv.depth,
      timeMs: opts.timeMs ?? lv.timeMs,
      exactDepth: !!opts.exactDepth,
      multiPV: opts.multiPV ?? lv.multiPV,
      useBook: opts.useBook !== undefined ? opts.useBook : lv.useBook,
      allowBook: opts.allowBook !== undefined ? opts.allowBook : lv.useBook
    });
    if (res.book || !res.lines || res.lines.length <= 1) {
      return { ...res, level: lv.id };
    }
    // Lower tiers intentionally pick from candidate lines or occasionally blunder
    if (lv.blunderChance > 0 && Math.random() < lv.blunderChance) {
      const idx = Math.min(res.lines.length - 1, 1 + Math.floor(Math.random() * (res.lines.length - 1)));
      const pick = res.lines[idx];
      if (pick && pick.uci && pick.uci[0]) {
        return { bestMove: pick.uci[0], lines: res.lines, book: null, level: lv.id };
      }
    }
    if (lv.noiseCp > 0) {
      const scored = res.lines
        .filter(ln => ln.uci && ln.uci[0])
        .map(ln => {
          const jitter = (Math.random() * 2 - 1) * lv.noiseCp;
          const adj = this.board.side === WHITE ? (ln.score + jitter) : (-ln.score + jitter);
          return { ln, adj };
        })
        .sort((a, b) => b.adj - a.adj);
      if (scored[0]) {
        return { bestMove: scored[0].ln.uci[0], lines: res.lines, book: null, level: lv.id };
      }
    }
    return { ...res, level: lv.id };
  };

  global.ChessCore = {
    DIFFICULTY_LEVELS, getDifficultyLevel,
    WHITE, BLACK, EMPTY, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING,
    PIECE_CHAR, CHAR_PIECE, PIECE_VAL, OPENING_BOOK, classifyMove,
    packMove, mFrom, mTo, mCap, mPromo, mEP, mCastle, sqToAlg, algToSq, moveToUCI, Board, Engine
  };
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : window));
