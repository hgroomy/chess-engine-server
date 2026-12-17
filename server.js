import http from 'node:http';
import { Engine, Board, getDifficultyLevel } from './engine/engine-esm.js';

const PORT = Number(process.env.PORT || 10000);
const HOST = '0.0.0.0';
const API_KEY = process.env.ENGINE_API_KEY || '';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const MAX_BODY = 16 * 1024;
const MAX_TIME_MS = Math.max(500, Math.min(Number(process.env.MAX_TIME_MS || 8000), 8000));
const MAX_DEPTH = 20;
const HASH_MB = Math.max(4, Math.min(Number(process.env.HASH_MB || 8), 16));
let busy = false;
let requests = 0;
let errors = 0;
const startedAt = Date.now();

const headers = (extra = {}) => ({
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  ...extra
});
const send = (res, status, data) => res.writeHead(status, headers()).end(JSON.stringify(data));

function validFen(fen) {
  if (typeof fen !== 'string' || fen.length > 200) return false;
  const p = fen.trim().split(/\s+/);
  if (p.length !== 6) return false;
  const rows = p[0].split('/');
  if (rows.length !== 8) return false;
  for (const row of rows) {
    let n = 0;
    for (const c of row) {
      if (/^[1-8]$/.test(c)) n += Number(c);
      else if (/^[prnbqkPRNBQK]$/.test(c)) n++;
      else return false;
    }
    if (n !== 8) return false;
  }
  if (!/^[wb]$/.test(p[1])) return false;
  if (p[2] !== '-' && (!/^(?!.*(.).*\1)(?=[KQkq]*$)[KQkq]+$/.test(p[2]))) return false;
  if (!/^(?:-|[a-h][36])$/.test(p[3])) return false;
  if (!/^\d+$/.test(p[4]) || !/^\d+$/.test(p[5]) || Number(p[5]) < 1) return false;
  const board = p[0];
  if ((board.match(/K/g) || []).length !== 1 || (board.match(/k/g) || []).length !== 1) return false;
  return true;
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request body too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 }); }
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return res.writeHead(204, headers()).end();
  const path = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`).pathname;
  if (req.method === 'GET' && (path === '/' || path === '/health')) {
    return send(res, 200, { ok: true, service: 'chess-engine', version: '5.0-render', engine: 'ChessCore', uptimeSec: Math.floor((Date.now() - startedAt) / 1000), busy, requests, errors });
  }
  if (req.method !== 'POST' || path !== '/analyze') return send(res, 404, { error: 'Not found. Use POST /analyze.' });
  if (API_KEY) {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers.apikey;
    if (token !== API_KEY) return send(res, 401, { error: 'Unauthorized.' });
  }
  if (busy) return send(res, 429, { error: 'Engine is busy. Retry shortly.', retryAfterMs: 1500 });

  busy = true;
  requests++;
  try {
    const body = await readJson(req);
    const fen = typeof body.fen === 'string' ? body.fen.trim() : '';
    if (!validFen(fen)) return send(res, 400, { error: 'Invalid FEN. Expected six valid FEN fields and exactly one king per side.' });

    const level = Number.isInteger(Number(body.level)) && body.level !== undefined ? Number(body.level) : null;
    if (level !== null && (level < 1 || level > 7)) return send(res, 400, { error: 'level must be between 1 and 7.' });
    const depth = Math.max(1, Math.min(Number(body.depth) || 12, MAX_DEPTH));
    const timeMs = Math.max(100, Math.min(Number(body.timeMs) || 3000, MAX_TIME_MS));
    const multiPV = Math.max(1, Math.min(Number(body.multiPV) || 1, 3));
    const board = new Board();
    board.loadFEN(fen);
    if (Array.isArray(body.hashes)) {
      // Hash history is accepted only as bounded numeric pairs; invalid client history is ignored.
      const safe = body.hashes.slice(-256).filter(x => Array.isArray(x) && x.length === 2 && x.every(n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff));
      if (safe.length) board.hashHistory = safe;
    }
    const engine = new Engine(() => {});
    engine.board = board;
    engine.tt.resize(HASH_MB);
    const start = performance.now();
    const result = level !== null
      ? engine.goWithLevel(level, { depth: body.depth ? depth : undefined, timeMs: body.timeMs ? timeMs : undefined, multiPV: body.multiPV ? multiPV : undefined, useBook: body.useBook, allowBook: body.allowBook })
      : engine.go({ depth, timeMs, exactDepth: false, multiPV, useBook: body.useBook !== false, allowBook: !!body.allowBook });
    const elapsedMs = Math.round(performance.now() - start);
    const levelInfo = level !== null ? getDifficultyLevel(level) : null;
    return send(res, 200, {
      bestMove: result.bestMove,
      lines: result.lines || [],
      book: result.book || null,
      level: levelInfo ? levelInfo.id : null,
      engineVersion: '5.0-render',
      elapsedMs,
      nodes: engine.nodes,
      nps: elapsedMs > 0 ? Math.round(engine.nodes * 1000 / elapsedMs) : 0,
      hashfull: engine.tt.hashfull()
    });
  } catch (err) {
    errors++;
    return send(res, Number(err?.status) || 500, { error: err instanceof Error ? err.message : 'Engine execution failed' });
  } finally {
    busy = false;
  }
});

server.requestTimeout = 20000;
server.headersTimeout = 10000;
server.keepAliveTimeout = 5000;
server.listen(PORT, HOST, () => console.log(`Chess engine listening on ${HOST}:${PORT}; hash=${HASH_MB}MB; maxTime=${MAX_TIME_MS}ms`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
