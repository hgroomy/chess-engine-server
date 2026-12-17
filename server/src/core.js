/*
 * chess-engine server core
 * ------------------------------------------------------------
 * Stockfish 19 (lite NNUE, WebAssembly, single-threaded) driver + difficulty ladder.
 * Runs in Deno (Supabase Edge Functions) and Node 18+ (tests / calibration).
 *
 * Stockfish.js is GPLv3 (https://github.com/nmrugg/stockfish.js,
 * https://github.com/official-stockfish/Stockfish). The engine files are downloaded at
 * runtime from public mirrors and verified against pinned SHA-256 hashes before use.
 */

const API_VERSION = '5.0.0';

const SF_VERSION = '19.0.2';
const SF_FILES = {
  js: { name: 'stockfish-19-lite-single.js', sha256: '2ecba87750dc4dbd47085c1975610980f0cedba87ebab2e47a91f43ba5c3404c' },
  wasm: { name: 'stockfish-19-lite-single.wasm', sha256: 'ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de' },
};
const SF_SOURCES = [
  `https://cdn.jsdelivr.net/npm/stockfish@${SF_VERSION}/bin/`,
  `https://github.com/nmrugg/stockfish.js/releases/download/v${SF_VERSION}/`,
  `https://unpkg.com/stockfish@${SF_VERSION}/bin/`,
];
// Environment sniffing inside the emscripten glue; forced to "plain JS host" so the
// glue never touches require()/fs/self when running inside Deno or Node.
const SF_GLUE_ENV = 'n=!!globalThis.window,o=!!globalThis.WorkerGlobalScope,a=globalThis.process?.versions?.node&&"renderer"!=globalThis.process?.type';

// CPU budget: Supabase Edge Functions allow 2 s of CPU per request.
const BUDGET = {
  maxMovetime: 1100,      // hard cap for one search (ms)
  maxRequestMs: 1100,     // total search time allowed in one request (ms)
  hashMB: 32,
};

const now = () => performance.now();

// ------------------------------------------------------------------------------------
// Loading
// ------------------------------------------------------------------------------------
async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function fetchVerified(file, sources, fetchImpl) {
  const errors = [];
  for (const base of sources) {
    try {
      const res = await fetchImpl(base + file.name, { redirect: 'follow' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const hash = await sha256Hex(bytes);
      if (hash !== file.sha256) throw new Error('checksum mismatch');
      return bytes;
    } catch (e) {
      errors.push(base + ': ' + (e && e.message ? e.message : e));
    }
  }
  throw new Error('Stockfish download failed (' + file.name + '): ' + errors.join(' | '));
}

function compileGlue(source) {
  const patched = source.replace(SF_GLUE_ENV, 'n=!1,o=!1,a=!1');
  if (patched === source) throw new Error('Stockfish glue patch failed (unexpected build)');
  const mod = { exports: {} };
  // Shadow host globals the glue probes, so it takes the CommonJS-export path.
  const run = new Function(
    'module', 'exports', 'global', 'process', 'require', 'define', 'onmessage',
    'window', 'document', 'self', '__filename', '__dirname', 'importScripts',
    patched,
  );
  run(mod, mod.exports);
  if (typeof mod.exports !== 'function') throw new Error('Stockfish glue did not export a factory');
  return mod.exports;
}

class Mutex {
  constructor() { this.tail = Promise.resolve(); }
  run(fn) {
    const r = this.tail.then(fn, fn);
    this.tail = r.then(() => {}, () => {});
    return r;
  }
}

function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(what + ' timeout')), ms); }),
  ]).finally(() => clearTimeout(t));
}

// ------------------------------------------------------------------------------------
// UCI driver
// ------------------------------------------------------------------------------------
function parseInfo(line) {
  const t = line.split(' ');
  const o = {};
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth': o.depth = +t[++i]; break;
      case 'seldepth': o.seldepth = +t[++i]; break;
      case 'multipv': o.multipv = +t[++i]; break;
      case 'score': {
        const typ = t[++i], val = +t[++i];
        if (typ === 'cp') o.cp = val; else if (typ === 'mate') o.mate = val;
        if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') o.bound = t[++i];
        break;
      }
      case 'nodes': o.nodes = +t[++i]; break;
      case 'nps': o.nps = +t[++i]; break;
      case 'hashfull': o.hashfull = +t[++i]; break;
      case 'time': o.time = +t[++i]; break;
      case 'tbhits': i++; break;
      case 'wdl': o.wdl = [+t[i + 1], +t[i + 2], +t[i + 3]]; i += 3; break;
      case 'pv': o.pv = t.slice(i + 1); i = t.length; break;
      case 'string': case 'currmove': case 'currmovenumber': return null;
      default: break;
    }
  }
  if (o.depth === undefined || (o.cp === undefined && o.mate === undefined)) return null;
  if (!o.multipv) o.multipv = 1;
  return o;
}

class Stockfish {
  static async create(opts = {}) {
    const t0 = now();
    const fetchImpl = opts.fetchImpl || ((u, i) => fetch(u, i));
    let jsBytes = opts.jsBytes, wasmBytes = opts.wasmBytes;
    if (!jsBytes || !wasmBytes) {
      [jsBytes, wasmBytes] = await Promise.all([
        fetchVerified(SF_FILES.js, opts.sources || SF_SOURCES, fetchImpl),
        fetchVerified(SF_FILES.wasm, opts.sources || SF_SOURCES, fetchImpl),
      ]);
    }
    const tFetched = now();
    const factory = compileGlue(new TextDecoder().decode(jsBytes));
    const sf = new Stockfish();
    sf.M = await factory({
      wasmBinary: wasmBytes,
      locateFile: (p) => p,
      listener: (line) => sf._line(line),
    });
    await sf._handshake(opts.hashMB || BUDGET.hashMB);
    sf.timings = { fetchMs: Math.round(tFetched - t0), initMs: Math.round(now() - tFetched) };
    return sf;
  }

  constructor() {
    this.M = null;
    this.listener = null;
    this.name = 'Stockfish';
    this.options = {};
    this.mutex = new Mutex();
    this.broken = false;
    this.searches = 0;
  }

  _line(line) {
    if (this.listener) this.listener(line);
  }

  _cmd(c) {
    return this.M.ccall('command', null, ['string'], [c], { async: /^go\b/.test(c) });
  }

  async _handshake(hashMB) {
    const ok = new Promise((res) => {
      this.listener = (l) => {
        if (l.startsWith('id name ')) this.name = l.slice(8).trim();
        if (l === 'uciok') res();
      };
    });
    this._cmd('uci');
    await withTimeout(ok, 4000, 'uci');
    this.setOption('Hash', hashMB);
    this.setOption('Threads', 1);
    await this.isReady();
  }

  async isReady() {
    const ok = new Promise((res) => { this.listener = (l) => { if (l === 'readyok') res(); }; });
    this._cmd('isready');
    await withTimeout(ok, 4000, 'isready');
    this.listener = null;
  }

  setOption(name, value) {
    const v = String(value);
    if (this.options[name] === v) return;
    this._cmd(`setoption name ${name} value ${v}`);
    this.options[name] = v;
  }

  clearHash() { this._cmd('setoption name Clear Hash'); }

  /**
   * Run one search. position: UCI position string ("startpos moves ..." / "fen ... moves ...").
   * Returns { bestmove, ponder, lines[], depth, nodes, nps, elapsedMs }.
   * Scores in lines are from the side-to-move's point of view (UCI convention).
   */
  search({ position, multiPV = 1, elo = 0, movetime = 0, depth = 0, nodes = 0, clearHash = false }) {
    return this.mutex.run(async () => {
      if (this.broken) throw new Error('engine unavailable');
      this.setOption('MultiPV', Math.max(1, Math.min(256, multiPV | 0)));
      if (elo > 0) {
        this.setOption('UCI_LimitStrength', 'true');
        this.setOption('UCI_Elo', Math.max(1320, Math.min(3190, elo | 0)));
      } else {
        this.setOption('UCI_LimitStrength', 'false');
      }
      if (clearHash) this.clearHash();
      this._cmd('position ' + position);

      const byPv = new Map();
      let bestmove = null, ponder = null, lastInfo = null;
      const done = new Promise((resolve) => {
        this.listener = (line) => {
          if (line.startsWith('info ')) {
            const inf = parseInfo(line);
            if (inf) {
              lastInfo = inf;
              if (!inf.bound || !byPv.has(inf.multipv)) byPv.set(inf.multipv, inf);
            }
          } else if (line.startsWith('bestmove')) {
            const p = line.split(/\s+/);
            bestmove = p[1] && p[1] !== '(none)' ? p[1] : null;
            ponder = p[3] || null;
            resolve();
          }
        };
      });

      let go = 'go';
      if (depth > 0) go += ' depth ' + (depth | 0);
      if (nodes > 0) go += ' nodes ' + (nodes | 0);
      const mt = movetime > 0 ? Math.min(movetime | 0, BUDGET.maxMovetime) : 0;
      if (mt > 0) go += ' movetime ' + mt;
      if (!(depth > 0) && !(nodes > 0) && !(mt > 0)) go += ' movetime 300';

      const t0 = now();
      const hardMs = (mt || BUDGET.maxMovetime) + 150;
      const stopTimer = setTimeout(() => { try { this._cmd('stop'); } catch (e) { /* ignore */ } }, hardMs);
      let pending;
      try {
        pending = this._cmd(go);
        await withTimeout(done, hardMs + 2500, 'search');
      } catch (e) {
        this.broken = true;
        throw e;
      } finally {
        clearTimeout(stopTimer);
        this.listener = null;
      }
      try { await pending; } catch (e) { /* search promise errors are reported via bestmove */ }
      this.searches++;

      const lines = [...byPv.values()].sort((a, b) => a.multipv - b.multipv);
      return {
        bestmove, ponder, lines,
        depth: lines.length ? lines[0].depth : 0,
        nodes: lastInfo ? lastInfo.nodes || 0 : 0,
        nps: lastInfo ? lastInfo.nps || 0 : 0,
        elapsedMs: Math.round(now() - t0),
      };
    });
  }
}

// ------------------------------------------------------------------------------------
// Positions (light validation; the PWA always sends legal positions)
// ------------------------------------------------------------------------------------
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const UCI_MOVE_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

function parseFenBoard(placement) {
  const rows = placement.split('/');
  if (rows.length !== 8) return null;
  const b = new Array(64).fill('');
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[r]) {
      if (ch >= '1' && ch <= '8') { f += ch.charCodeAt(0) - 48; continue; }
      if (!'pnbrqkPNBRQK'.includes(ch)) return null;
      if (f > 7) return null;
      b[(7 - r) * 8 + f] = ch; f++;
    }
    if (f !== 8) return null;
  }
  return b;
}

function squareAttacked(b, sq, byWhite) {
  const r = sq >> 3, f = sq & 7;
  const at = (rr, ff) => (rr >= 0 && rr < 8 && ff >= 0 && ff < 8 ? b[rr * 8 + ff] : null);
  const own = (ch) => ch && (byWhite ? ch === ch.toUpperCase() : ch === ch.toLowerCase());
  const is = (ch, t) => own(ch) && ch.toLowerCase() === t;
  const pr = byWhite ? r - 1 : r + 1;
  if (is(at(pr, f - 1), 'p') || is(at(pr, f + 1), 'p')) return true;
  for (const [dr, df] of [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]]) if (is(at(r + dr, f + df), 'n')) return true;
  for (let dr = -1; dr <= 1; dr++) for (let df = -1; df <= 1; df++) if ((dr || df) && is(at(r + dr, f + df), 'k')) return true;
  for (const [dr, df, kinds] of [[1, 0, 'rq'], [-1, 0, 'rq'], [0, 1, 'rq'], [0, -1, 'rq'], [1, 1, 'bq'], [1, -1, 'bq'], [-1, 1, 'bq'], [-1, -1, 'bq']]) {
    let rr = r + dr, ff = f + df;
    while (rr >= 0 && rr < 8 && ff >= 0 && ff < 8) {
      const ch = b[rr * 8 + ff];
      if (ch) { if (own(ch) && kinds.includes(ch.toLowerCase())) return true; break; }
      rr += dr; ff += df;
    }
  }
  return false;
}

/** Returns { fen } (normalized) or { error }. */
function normalizeFen(fen) {
  if (typeof fen !== 'string' || fen.length > 120) return { error: 'FEN 형식이 올바르지 않습니다.' };
  const p = fen.trim().split(/\s+/);
  if (p.length < 2 || p.length > 6) return { error: 'FEN 필드 수가 올바르지 않습니다.' };
  const b = parseFenBoard(p[0]);
  if (!b) return { error: 'FEN 기물 배치가 올바르지 않습니다.' };
  const side = p[1];
  if (side !== 'w' && side !== 'b') return { error: 'FEN 차례 표기가 올바르지 않습니다.' };
  let wk = -1, bk = -1, wn = 0, bn = 0, wp = 0, bp = 0;
  for (let s = 0; s < 64; s++) {
    const ch = b[s]; if (!ch) continue;
    const white = ch === ch.toUpperCase();
    if (white) wn++; else bn++;
    if (ch === 'K') { if (wk >= 0) return { error: '백 킹이 2개 이상입니다.' }; wk = s; }
    if (ch === 'k') { if (bk >= 0) return { error: '흑 킹이 2개 이상입니다.' }; bk = s; }
    if (ch === 'P' || ch === 'p') {
      if (s < 8 || s >= 56) return { error: '1·8랭크에 폰이 있습니다.' };
      if (white) wp++; else bp++;
    }
  }
  if (wk < 0 || bk < 0) return { error: '킹이 없습니다.' };
  if (wn > 16 || bn > 16 || wp > 8 || bp > 8) return { error: '기물 수가 너무 많습니다.' };
  // side not to move must not be in check
  if (side === 'w' ? squareAttacked(b, bk, true) : squareAttacked(b, wk, false)) return { error: '차례가 아닌 쪽 킹이 체크 상태입니다.' };
  // castling rights consistent with piece placement
  let cs = '';
  const c = p[2] || '-';
  if (!/^(-|[KQkq]{1,4})$/.test(c)) return { error: '캐슬링 표기가 올바르지 않습니다.' };
  if (c.includes('K') && b[4] === 'K' && b[7] === 'R') cs += 'K';
  if (c.includes('Q') && b[4] === 'K' && b[0] === 'R') cs += 'Q';
  if (c.includes('k') && b[60] === 'k' && b[63] === 'r') cs += 'k';
  if (c.includes('q') && b[60] === 'k' && b[56] === 'r') cs += 'q';
  let ep = p[3] || '-';
  if (!/^(-|[a-h][36])$/.test(ep) || (ep !== '-' && ep[1] !== (side === 'w' ? '6' : '3'))) ep = '-';
  const hm = /^\d{1,3}$/.test(p[4] || '') ? +p[4] : 0;
  const fm = /^\d{1,4}$/.test(p[5] || '') ? Math.max(1, +p[5]) : 1;
  return { fen: `${p[0]} ${side} ${cs || '-'} ${ep} ${hm} ${fm}`, side, board: b };
}

/**
 * Build a UCI position from a request. Accepts { fen } or { startFen?, moves[] }.
 * Returns { position, stm ('w'|'b'), ply (game ply estimate) } or { error }.
 */
function buildPosition(body) {
  const moves = Array.isArray(body.moves) ? body.moves : [];
  if (moves.length > 1200) return { error: '수순이 너무 깁니다.' };
  for (const m of moves) if (typeof m !== 'string' || !UCI_MOVE_RE.test(m)) return { error: '잘못된 수 표기: ' + String(m).slice(0, 12) };
  const base = typeof body.startFen === 'string' && body.startFen.trim() ? body.startFen
    : (typeof body.fen === 'string' && body.fen.trim() ? body.fen : START_FEN);
  const n = normalizeFen(base);
  if (n.error) return n;
  const fullmove = +n.fen.split(' ')[5];
  const startPly = (fullmove - 1) * 2 + (n.side === 'b' ? 1 : 0);
  const stm = (moves.length % 2 === 0) === (n.side === 'w') ? 'w' : 'b';
  const position = (n.fen === START_FEN ? 'startpos' : 'fen ' + n.fen) + (moves.length ? ' moves ' + moves.join(' ') : '');
  return { position, stm, ply: startPly + moves.length };
}

/** Append one UCI move to a "position" argument string. */
function positionAfter(position, uci) {
  return position + (position.includes(' moves ') ? ' ' : ' moves ') + uci;
}

/** Mate distance seen from the mover after the mover plays the first move of a line. */
function mateAfterMove(mateWhitePov, moverIsWhite) {
  if (mateWhitePov === null || mateWhitePov === undefined) return null;
  const mover = moverIsWhite ? mateWhitePov : -mateWhitePov;
  const next = mover > 0 ? mover - 1 : mover;      // the mating side is one move closer
  return moverIsWhite ? next : -next;
}

// ------------------------------------------------------------------------------------
// Difficulty ladder
// ------------------------------------------------------------------------------------
// kind 'human': shallow MultiPV-all search + temperature/blunder sampling (below Stockfish's UCI_Elo floor)
// kind 'elo'  : Stockfish UCI_LimitStrength + UCI_Elo (calibrated by the Stockfish team)
// kind 'full' : full strength
// Calibration (tools/calibrate.js, engine-vs-engine): L1 scores ~9% vs L2 (40 games),
// L2 ~12% vs L3 (54 games), L3 ~23% vs L4 (46 games) → steps of roughly +400 / +330 / +210 Elo.
const LEVELS = [
  { id: 1, key: 'beginner', label: '입문', elo: 400, kind: 'human', depth: 1, T: 210, maxLoss: 1000, blunder: 0.28, missMate: 0.45, desc: '체스를 막 배운 단계 · 기물을 자주 놓침' },
  { id: 2, key: 'novice', label: '초보', elo: 700, kind: 'human', depth: 2, T: 120, maxLoss: 650, blunder: 0.14, missMate: 0.2, desc: '규칙은 알지만 전술을 자주 놓침' },
  { id: 3, key: 'casual', label: '초급', elo: 1000, kind: 'human', depth: 3, T: 88, maxLoss: 475, blunder: 0.11, missMate: 0.11, desc: '간단한 전술은 보지만 실수가 남아 있음' },
  { id: 4, key: 'intermediate', label: '중급', elo: 1350, kind: 'elo', uciElo: 1350, movetime: 450, desc: '기본기가 갖춰진 동호인' },
  { id: 5, key: 'improver', label: '중상급', elo: 1600, kind: 'elo', uciElo: 1600, movetime: 500, desc: '전술과 계획을 함께 쓰는 동호인' },
  { id: 6, key: 'club', label: '클럽', elo: 1800, kind: 'elo', uciElo: 1800, movetime: 550, desc: '강한 클럽 플레이어' },
  { id: 7, key: 'advanced', label: '상급', elo: 2000, kind: 'elo', uciElo: 2000, movetime: 600, desc: '대회 상위권 아마추어' },
  { id: 8, key: 'expert', label: '전문가', elo: 2200, kind: 'elo', uciElo: 2200, movetime: 650, desc: '캔디데이트 마스터 수준' },
  { id: 9, key: 'master', label: '마스터', elo: 2400, kind: 'elo', uciElo: 2400, movetime: 750, desc: '인터내셔널 마스터 수준' },
  { id: 10, key: 'gm', label: '그랜드마스터', elo: 2700, kind: 'elo', uciElo: 2700, movetime: 850, desc: '프로 그랜드마스터 수준' },
  { id: 11, key: 'supergm', label: '슈퍼 GM', elo: 3000, kind: 'elo', uciElo: 3000, movetime: 950, desc: '세계 최정상급을 넘어서는 수준' },
  { id: 12, key: 'max', label: 'Stockfish 최강', elo: 3500, kind: 'full', movetime: 1050, desc: 'Stockfish 19 최대 강도 (추정 3400~3500+)' },
];

function getLevel(id) {
  const n = Number(id);
  return LEVELS.find((l) => l.id === n) || LEVELS[5];
}

const MATE_VALUE = 100000;
/** Side-to-move value of an info line (mate scores mapped to large numbers). */
function lineValue(l) {
  if (l.mate !== undefined) return l.mate > 0 ? MATE_VALUE - l.mate * 100 : (l.mate === 0 ? -MATE_VALUE : -MATE_VALUE - l.mate * 100);
  return l.cp;
}

function pickWeighted(items, weights, rnd) {
  let sum = 0;
  for (const w of weights) sum += w;
  let x = rnd() * sum;
  for (let i = 0; i < items.length; i++) { x -= weights[i]; if (x <= 0) return items[i]; }
  return items[items.length - 1];
}

/**
 * Human-like move choice from a MultiPV-all list.
 * lines: info objects (side-to-move scores). Returns the chosen line.
 */
function chooseHumanMove(lines, lv, rnd = Math.random) {
  const cand = lines.filter((l) => l.pv && l.pv.length);
  if (cand.length <= 1) return cand[0] || null;
  let pool = cand;
  // Beginners sometimes do not notice a mating move at all.
  const mating = pool.filter((l) => l.mate !== undefined && l.mate > 0);
  if (mating.length && mating.length < pool.length && rnd() < lv.missMate) pool = pool.filter((l) => !(l.mate !== undefined && l.mate > 0));
  const clamp = (v) => Math.max(-1500, Math.min(1500, v));
  const vals = pool.map((l) => clamp(lineValue(l)));
  const best = Math.max(...vals);
  const blunder = rnd() < lv.blunder;
  const T = blunder ? lv.T * 2.4 : lv.T;
  const maxLoss = blunder ? lv.maxLoss * 1.8 : lv.maxLoss;
  const items = [], weights = [];
  for (let i = 0; i < pool.length; i++) {
    const loss = best - vals[i];
    if (loss > maxLoss) continue;
    items.push(pool[i]);
    weights.push(Math.exp(-loss / T));
  }
  return items.length ? pickWeighted(items, weights, rnd) : pool[0];
}

/** Opening variety for full-strength play: choose among near-equal top moves early on. */
function chooseOpeningMove(lines, rnd = Math.random, windowCp = 18) {
  const cand = lines.filter((l) => l.pv && l.pv.length);
  if (!cand.length) return null;
  const best = lineValue(cand[0]);
  const ok = cand.filter((l) => best - lineValue(l) <= windowCp);
  return pickWeighted(ok, ok.map((l) => Math.exp(-(best - lineValue(l)) / 8)), rnd);
}

// ------------------------------------------------------------------------------------
// High level operations
// ------------------------------------------------------------------------------------
function toWhite(stm, l) {
  if (!l) return null;
  const s = stm === 'w' ? 1 : -1;
  return {
    multipv: l.multipv,
    depth: l.depth,
    seldepth: l.seldepth || 0,
    cp: l.cp !== undefined ? l.cp * s : null,
    mate: l.mate !== undefined ? l.mate * s : null,
    pv: l.pv || [],
  };
}

function clampInt(v, lo, hi, d) {
  const n = Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

/** Time allowed for an AI move given an optional clock (ms). */
function moveTimeFor(lv, clock, stm) {
  let t = lv.movetime || 300;
  if (clock && typeof clock === 'object') {
    const left = Number(stm === 'w' ? clock.wtime : clock.btime);
    const inc = Number(stm === 'w' ? clock.winc : clock.binc) || 0;
    if (Number.isFinite(left) && left > 0) t = Math.min(t, Math.max(60, left / 35 + inc * 0.7));
  }
  return Math.round(Math.min(t, BUDGET.maxMovetime));
}

/** Analyse a position: multiPV lines at full strength. */
async function analyze(sf, body) {
  const pos = buildPosition(body);
  if (pos.error) return { status: 400, error: pos.error };
  const multiPV = clampInt(body.multiPV, 1, 5, 1);
  const movetime = clampInt(body.movetime, 50, BUDGET.maxMovetime, 800);
  const depth = clampInt(body.depth, 0, 40, 0);
  const r = await sf.search({ position: pos.position, multiPV, movetime, depth });
  const lines = r.lines.map((l) => toWhite(pos.stm, l));
  return {
    status: 200,
    data: {
      action: 'analyze', bestMove: r.bestmove, ponder: r.ponder,
      eval: lines[0] ? { cp: lines[0].cp, mate: lines[0].mate, depth: lines[0].depth } : null,
      lines, depth: r.depth, nodes: r.nodes, nps: r.nps, searchMs: r.elapsedMs,
    },
  };
}

/**
 * Choose the AI move for a difficulty level.
 * With wantEval (default) the response also carries the coach data the PWA needs, so the
 * device never searches:
 *   eval       – full-strength evaluation of the position the AI faced (= after the user's move)
 *   evalAfter  – evaluation after the AI move (= before the user's next move)
 *   replyBest  – best answer for the user in that position, replyPv its main line
 */
async function playMove(sf, body, rnd = Math.random) {
  const pos = buildPosition(body);
  if (pos.error) return { status: 400, error: pos.error };
  const lv = getLevel(body.level);
  const wantEval = body.wantEval !== false;
  const out = { action: 'move', level: lv.id, levelLabel: lv.label, levelElo: lv.elo };
  const t0 = now();
  const moverIsWhite = pos.stm === 'w';
  let top = null;          // best line of the current position (White POV)
  let chosenLine = null;   // line that starts with the chosen move, if the search produced one

  if (lv.kind === 'human') {
    // shallow search over every legal move, on a clean hash so earlier deep searches do not leak in
    const hs = await sf.search({ position: pos.position, multiPV: 256, depth: lv.depth, clearHash: true });
    if (!hs.bestmove) return { status: 200, data: { ...out, bestMove: null, gameOver: true, lines: [] } };
    const pick = chooseHumanMove(hs.lines, lv, rnd) || hs.lines[0];
    out.bestMove = pick && pick.pv ? pick.pv[0] : hs.bestmove;
    if (wantEval) {
      const ev = await sf.search({ position: pos.position, multiPV: 1, movetime: clampInt(body.evalMovetime, 80, 400, 240) });
      top = toWhite(pos.stm, ev.lines[0]);
      out.engineBest = ev.bestmove;
      out.lines = top ? [top] : [];
      if (top && top.pv[0] === out.bestMove) chosenLine = top;
      out.nodes = ev.nodes; out.depth = ev.depth;
    } else {
      out.lines = [toWhite(pos.stm, pick)];
    }
  } else {
    const movetime = moveTimeFor(lv, body.clock, pos.stm);
    const opening = lv.kind === 'full' && pos.ply < 12 && body.variety !== false;
    const r = await sf.search({
      position: pos.position,
      multiPV: opening ? 3 : 1,
      elo: lv.kind === 'elo' ? lv.uciElo : 0,
      movetime,
    });
    if (!r.bestmove) return { status: 200, data: { ...out, bestMove: null, gameOver: true, lines: [] } };
    let chosen = r.bestmove;
    if (opening && r.lines.length > 1) {
      const pick = chooseOpeningMove(r.lines, rnd);
      if (pick && pick.pv && pick.pv[0]) chosen = pick.pv[0];
    }
    out.bestMove = chosen;
    out.lines = r.lines.map((l) => toWhite(pos.stm, l));
    top = out.lines[0] || null;
    // Limited-strength search reports the true top line but may play another move.
    out.engineBest = top && top.pv[0] ? top.pv[0] : null;
    chosenLine = out.lines.find((l) => l.pv[0] === chosen) || null;
    out.nodes = r.nodes; out.depth = r.depth; out.nps = r.nps;
  }

  if (wantEval && top) {
    out.eval = { cp: top.cp, mate: top.mate, depth: top.depth };
    if (chosenLine) {
      out.evalAfter = { cp: chosenLine.cp, mate: mateAfterMove(chosenLine.mate, moverIsWhite), depth: chosenLine.depth };
      out.replyBest = chosenLine.pv[1] || null;
      out.replyPv = chosenLine.pv.slice(1, 13);
    } else {
      // evaluate the position after the chosen move (short full-strength search)
      const after = await sf.search({ position: positionAfter(pos.position, out.bestMove), multiPV: 1, movetime: clampInt(body.afterMovetime, 80, 300, 200) });
      const l = toWhite(moverIsWhite ? 'b' : 'w', after.lines[0]);
      if (l) {
        out.evalAfter = { cp: l.cp, mate: l.mate, depth: l.depth };
        out.replyBest = after.bestmove;
        out.replyPv = l.pv.slice(0, 12);
      } else {
        out.evalAfter = null;
        out.replyBest = null;
      }
    }
  }
  out.searchMs = Math.round(now() - t0);
  return { status: 200, data: out };
}

/** Evaluate several positions (game review). */
async function evaluateBatch(sf, body) {
  const list = Array.isArray(body.positions) ? body.positions.slice(0, 8) : [];
  if (!list.length) return { status: 400, error: 'positions 배열이 필요합니다.' };
  const per = Math.max(60, Math.min(clampInt(body.movetime, 60, 600, 220), Math.floor(BUDGET.maxRequestMs / list.length)));
  const results = [];
  for (const item of list) {
    const pos = buildPosition(typeof item === 'string' ? { fen: item } : (item || {}));
    if (pos.error) { results.push({ error: pos.error }); continue; }
    const r = await sf.search({ position: pos.position, multiPV: clampInt(body.multiPV, 1, 2, 1), movetime: per });
    const lines = r.lines.map((l) => toWhite(pos.stm, l));
    results.push({
      bestMove: r.bestmove,
      eval: lines[0] ? { cp: lines[0].cp, mate: lines[0].mate, depth: lines[0].depth } : null,
      lines,
      gameOver: !r.bestmove,
    });
  }
  return { status: 200, data: { action: 'evaluate', results, movetime: per } };
}

const CORE = {
  API_VERSION, SF_VERSION, SF_FILES, SF_SOURCES, BUDGET, LEVELS, START_FEN,
  Stockfish, getLevel, normalizeFen, buildPosition, parseInfo,
  chooseHumanMove, chooseOpeningMove, lineValue, analyze, playMove, evaluateBatch, moveTimeFor, positionAfter, mateAfterMove,
};
