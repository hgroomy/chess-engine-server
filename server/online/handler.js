// ------------------------------------------------------------------------------------
// chess-online HTTP handler — Supabase Edge Function (Deno)
// Talks to Postgres only through PostgREST RPC (public.chess_* functions) with the
// project's secret key. Clients use one POST endpoint; updates arrive by long-polling.
// ------------------------------------------------------------------------------------
const L = globalThis.ChessOnline;
const ONLINE_VERSION = '1.0.0';
const LONG_POLL_MS = 20000;
const MATCH_POLL_MS = 18000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

const env = (k) => { try { return Deno.env.get(k) || ''; } catch (e) { return ''; } };
const BASE = env('SUPABASE_URL').replace(/\/+$/, '');
function pickKey() {
  try {
    const keys = JSON.parse(env('SUPABASE_SECRET_KEYS') || '{}');
    if (keys && typeof keys.default === 'string' && keys.default) return keys.default;
  } catch (e) { /* fall through */ }
  return env('SUPABASE_SERVICE_ROLE_KEY');
}
const KEY = pickKey();

class Fail extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra || null;
  }
}

function json(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

function randomBytes(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}
const newCode = () => L.genCode(randomBytes(6));

async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- PostgREST RPC
async function rpc(fn, args) {
  if (!BASE || !KEY) throw new Fail(503, 'config', '서버 설정(SUPABASE_URL 또는 키)이 없습니다.');
  const headers = { apikey: KEY, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (!KEY.startsWith('sb_')) headers.Authorization = 'Bearer ' + KEY;
  let res;
  try {
    res = await fetch(`${BASE}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args), signal: AbortSignal.timeout(8000) });
  } catch (e) {
    throw new Fail(503, 'db_unreachable', '데이터베이스에 연결하지 못했습니다.');
  }
  const text = await res.text();
  if (!res.ok) {
    console.error('rpc', fn, res.status, text.slice(0, 300));
    throw new Fail(res.status === 404 ? 503 : 500, 'db_error', res.status === 404 ? '온라인 대국용 DB 함수가 없습니다. 마이그레이션을 적용해 주세요.' : '데이터베이스 오류가 발생했습니다.');
  }
  return text ? JSON.parse(text) : null;
}

// ---------------------------------------------------------------- in-isolate wakeups
const waiters = new Map();
function subscribe(code) {
  let resolve;
  const p = new Promise((r) => { resolve = r; });
  let set = waiters.get(code);
  if (!set) waiters.set(code, (set = new Set()));
  set.add(resolve);
  return { p, off() { set.delete(resolve); if (!set.size && waiters.get(code) === set) waiters.delete(code); } };
}
function notify(code) {
  const set = waiters.get(code);
  if (!set) return;
  waiters.delete(code);
  for (const f of set) f();
}

// ---------------------------------------------------------------- rate limit (best effort, per isolate)
// Generous on purpose: a whole school or café can share one IP address, and one player
// makes only a few requests a minute (long-polls and moves).
const RATE_PER_MIN = 900;
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > RATE_PER_MIN;
}

// ---------------------------------------------------------------- identity & rooms
async function identity(body, required) {
  const pid = typeof body.pid === 'string' ? body.pid.toLowerCase() : '';
  const secret = typeof body.secret === 'string' ? body.secret : '';
  if (!pid && !secret && !required) return { pid: null, hash: null };
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(pid) || !/^[0-9a-f]{32,128}$/.test(secret)) {
    throw new Fail(400, 'bad_identity', '기기 식별 정보가 올바르지 않습니다.');
  }
  return { pid, hash: await sha256Hex(secret) };
}

function codeOf(body) {
  const code = L.cleanCode(body.code);
  if (!code) throw new Fail(400, 'bad_code', '방 코드는 6자리 영문·숫자입니다.');
  return code;
}

async function hello(ids, name) {
  const r = await rpc('chess_hello', { p_id: ids.pid, p_hash: ids.hash, p_name: name || null });
  if (r && r.error === 'auth') throw new Fail(403, 'auth', '이 기기의 온라인 계정 정보가 맞지 않습니다.');
  return r.player;
}

async function load(code, ids) {
  const r = await rpc('chess_room_get', { p_code: code, p_id: ids.pid, p_hash: ids.hash });
  if (!r || r.error === 'not_found') throw new Fail(404, 'not_found', '방을 찾을 수 없습니다. 코드를 확인해 주세요.');
  if (r.error === 'auth') throw new Fail(403, 'auth', '이 기기의 온라인 계정 정보가 맞지 않습니다.');
  return { room: r.room, me: r.me };
}

const colorOf = (room, pid) => (pid && room.white === pid ? 'w' : pid && room.black === pid ? 'b' : null);

async function save(room, patch) {
  const r = await rpc('chess_room_put', {
    p_code: room.code, p_version: room.version, p_status: patch.status, p_state: patch.state,
    p_white: patch.white || null, p_black: patch.black || null,
    p_score: patch.score === undefined ? null : patch.score,
  });
  if (!r || r.error === 'conflict') return null;
  notify(room.code);
  return r.room;
}

/** Apply automatic endings (flag fall, first-move abort) and store them. */
async function settled(code, ids, loaded) {
  let cur = loaded;
  for (let i = 0; i < 4; i++) {
    const auto = L.settle(cur.room, Date.now());
    if (!auto) return cur;
    const saved = await save(cur.room, auto);
    if (saved) return { room: saved, me: cur.me };
    cur = await load(code, ids);
  }
  return cur;
}

/** Load → settle → fn(room, color, now, me) → optimistic save, retried on conflicts. */
async function mutate(code, ids, fn) {
  for (let i = 0; i < 5; i++) {
    const cur = await settled(code, ids, await load(code, ids));
    const color = colorOf(cur.room, ids.pid);
    const res = fn(cur.room, color, Date.now(), cur.me);
    if (res.error) return { room: cur.room, color, error: res };
    if (res.noop || res.accept) return { room: cur.room, color, res };
    const saved = await save(cur.room, res);
    if (saved) return { room: saved, color: colorOf(saved, ids.pid), res };
  }
  throw new Fail(409, 'busy', '요청이 겹쳤습니다. 다시 시도해 주세요.');
}

function out(room, ids, extra) {
  const color = colorOf(room, ids.pid);
  return L.view(room, color, Date.now(), {
    isHost: !!ids.pid && room.host === ids.pid,
    spectator: !color && room.status !== 'waiting',
    ...(extra || {}),
  });
}

function reply(m, ids) {
  if (m.error) {
    return json(409, { ok: false, code: m.error.error, error: m.error.message, waitMs: m.error.waitMs, room: out(m.room, ids) });
  }
  return json(200, { ok: true, room: out(m.room, ids) });
}

// ---------------------------------------------------------------- actions
async function actCreate(body, ids) {
  const me = await hello(ids, body.name ? L.cleanName(body.name) : null);
  const tcId = L.TIME_CONTROLS[body.tc] ? body.tc : 'none';
  const colorPref = ['w', 'b', 'r'].includes(body.color) ? body.color : 'r';
  for (let i = 0; i < 6; i++) {
    const state = L.newState({ tcId, kind: 'friend', colorPref, hostName: me.name, hostRating: me.rating, now: Date.now() });
    const r = await rpc('chess_room_create', {
      p_code: newCode(), p_kind: 'friend', p_host: ids.pid, p_hash: ids.hash,
      p_white: null, p_black: null, p_status: 'waiting', p_state: state,
    });
    if (r && r.error === 'auth') throw new Fail(403, 'auth', '이 기기의 온라인 계정 정보가 맞지 않습니다.');
    if (r && r.room) return json(200, { ok: true, room: out(r.room, ids), me });
  }
  throw new Fail(503, 'code_exhausted', '방 코드를 만들지 못했습니다. 다시 시도해 주세요.');
}

async function actJoin(body, ids) {
  const code = codeOf(body);
  const me = await hello(ids, body.name ? L.cleanName(body.name) : null);
  const m = await mutate(code, ids, (room, color, now) => {
    if (color || room.status !== 'waiting' || room.host === ids.pid) return { noop: true };
    return L.seat(room, { id: ids.pid, name: me.name, rating: me.rating }, now, Math.random());
  });
  return json(200, { ok: true, room: out(m.room, ids), me });
}

async function actGet(body, ids) {
  const code = codeOf(body);
  const cur = await settled(code, ids, await load(code, ids));
  return json(200, { ok: true, room: out(cur.room, ids) });
}

async function actWait(body, ids, req) {
  const code = codeOf(body);
  const since = Number.isInteger(body.since) ? body.since : -1;
  const limit = Math.max(1000, Math.min(LONG_POLL_MS, Number(body.timeoutMs) || LONG_POLL_MS));
  const t0 = Date.now();
  let cur = await settled(code, ids, await load(code, ids));
  if (cur.room.version > since) return json(200, { ok: true, changed: true, room: out(cur.room, ids) });
  let dl = L.deadline(cur.room, Date.now());
  for (;;) {
    const now = Date.now();
    const left = t0 + limit - now;
    if (left <= 0 || (req && req.signal && req.signal.aborted)) break;
    let nap = Math.min(cur.room.status === 'active' ? 350 : 900, left);
    if (dl !== null) nap = Math.min(nap, Math.max(0, dl - now + 5));
    const sub = subscribe(code);
    await Promise.race([sleep(nap), sub.p]);
    sub.off();
    if (dl !== null && Date.now() >= dl) {
      cur = await settled(code, ids, await load(code, ids));
      if (cur.room.version > since) return json(200, { ok: true, changed: true, room: out(cur.room, ids) });
      dl = L.deadline(cur.room, Date.now());
      continue;
    }
    const pk = await rpc('chess_room_peek', { p_code: code });
    if (!pk) throw new Fail(404, 'not_found', '방이 사라졌습니다.');
    if (pk.version > since) {
      cur = await settled(code, ids, await load(code, ids));
      return json(200, { ok: true, changed: true, room: out(cur.room, ids) });
    }
  }
  cur = await load(code, ids); // refresh presence for both sides
  return json(200, { ok: true, changed: cur.room.version > since, room: out(cur.room, ids) });
}

async function actMove(body, ids) {
  const code = codeOf(body);
  const uci = typeof body.uci === 'string' ? body.uci.toLowerCase() : '';
  const ply = Number.isInteger(body.ply) ? body.ply : -1;
  return reply(await mutate(code, ids, (room, color, now) => L.applyMove(room, color, uci, ply, now)), ids);
}

async function actSimple(body, ids, fn) {
  const code = codeOf(body);
  return reply(await mutate(code, ids, fn), ids);
}

async function actRematch(body, ids) {
  const code = codeOf(body);
  const op = body.op === 'decline' ? 'decline' : 'offer';
  if (op === 'decline') return reply(await mutate(code, ids, (room, color) => L.rematchDecline(room, color)), ids);
  const m = await mutate(code, ids, (room, color) => L.rematchOffer(room, color, newCode()));
  if (m.error || !m.res || !m.res.accept) return reply(m, ids);
  // The other side asked first: create the new room (idempotent by code), then link it.
  const room = m.room;
  const state = L.rematchState(room, Date.now());
  const r = await rpc('chess_room_create', {
    p_code: room.state.rematch.code, p_kind: room.kind, p_host: ids.pid, p_hash: ids.hash,
    p_white: room.black, p_black: room.white, p_status: 'active', p_state: state,
  });
  if (r && r.error === 'auth') throw new Fail(403, 'auth', '이 기기의 온라인 계정 정보가 맞지 않습니다.');
  return reply(await mutate(code, ids, (rm) => L.linkNext(rm)), ids);
}

async function actMatch(body, ids, req) {
  const tcId = body.tc;
  if (!L.TIME_CONTROLS[tcId] || !L.TIME_CONTROLS[tcId].pool) throw new Fail(400, 'bad_tc', '매칭할 수 없는 시간 설정입니다.');
  const me = await hello(ids, body.name ? L.cleanName(body.name) : null);
  const t0 = Date.now();
  const limit = Math.max(1000, Math.min(MATCH_POLL_MS, Number(body.timeoutMs) || MATCH_POLL_MS));
  for (let i = 0; ; i++) {
    const state = L.newState({ tcId, kind: 'match', rated: true, now: Date.now() });
    const r = await rpc('chess_match', { p_id: ids.pid, p_hash: ids.hash, p_tc: tcId, p_code: newCode(), p_state: state, p_join: i === 0 });
    if (r && r.error === 'auth') throw new Fail(403, 'auth', '이 기기의 온라인 계정 정보가 맞지 않습니다.');
    if (r.status === 'matched') return json(200, { ok: true, status: 'matched', room: out(r.room, ids), me });
    if (r.status === 'gone') return json(200, { ok: true, status: 'left', me });
    if (Date.now() - t0 + 1200 > limit || (req && req.signal && req.signal.aborted)) {
      return json(200, { ok: true, status: 'waiting', waiting: r.waiting, since: r.since, me, now: Date.now() });
    }
    await sleep(1200);
    if (req && req.signal && req.signal.aborted) return json(200, { ok: true, status: 'waiting', waiting: r.waiting, me });
  }
}

async function actCancelMatch(body, ids) {
  const r = await rpc('chess_queue_leave', { p_id: ids.pid, p_hash: ids.hash });
  if (r && r.error === 'auth') throw new Fail(403, 'auth', '이 기기의 온라인 계정 정보가 맞지 않습니다.');
  if (r.status === 'matched') return json(200, { ok: true, status: 'matched', room: out(r.room, ids) });
  return json(200, { ok: true, status: 'left' });
}

async function actMine(body, ids) {
  const r = await rpc('chess_my_rooms', { p_id: ids.pid, p_hash: ids.hash });
  if (r && r.error === 'auth') throw new Fail(403, 'auth', '이 기기의 온라인 계정 정보가 맞지 않습니다.');
  const now = Date.now();
  const rooms = (r.rooms || []).map((room) => {
    const auto = L.settle(room, now);
    const shown = auto ? { ...room, status: auto.status, state: auto.state } : room;
    return out(shown, ids);
  });
  return json(200, { ok: true, rooms });
}

async function actHello(body, ids) {
  const me = await hello(ids, body.name ? L.cleanName(body.name) : null);
  return json(200, { ok: true, me, now: Date.now() });
}

const ACTIONS = {
  hello: actHello,
  create: actCreate,
  join: actJoin,
  get: actGet,
  wait: actWait,
  move: actMove,
  resign: (b, ids) => actSimple(b, ids, (room, color, now) => L.resign(room, color, now)),
  abort: (b, ids) => actSimple(b, ids, (room, color, now) => L.abort(room, color, now)),
  draw: (b, ids) => actSimple(b, ids, (room, color, now) => L.draw(room, color, b.op, now)),
  claim: (b, ids) => actSimple(b, ids, (room, color, now) => L.claim(room, color, now)),
  cancel: (b, ids) => actSimple(b, ids, (room, color, now) => L.cancel(room, ids.pid, now)),
  rematch: actRematch,
  match: actMatch,
  cancel_match: actCancelMatch,
  mine: actMine,
};
const PUBLIC_ACTIONS = new Set(['get', 'wait']);

async function handle(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const info = { ok: true, service: 'chess-online', version: ONLINE_VERSION, now: Date.now(), configured: !!(BASE && KEY) };
    if (url.searchParams.has('db')) {
      try { await rpc('chess_room_peek', { p_code: 'AAAAAA' }); info.db = true; } catch (e) { info.db = false; info.dbError = e.message; }
    }
    try { info.region = Deno.env.get('SB_REGION') || null; } catch (e) { /* ignore */ }
    return json(200, info);
  }
  if (req.method !== 'POST') return json(405, { ok: false, error: 'GET 또는 POST만 지원합니다.' });
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
  if (limited(ip)) return json(429, { ok: false, code: 'rate_limit', error: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' });
  let body;
  try {
    const text = await req.text();
    if (text.length > 8000) return json(413, { ok: false, error: '요청이 너무 큽니다.' });
    body = JSON.parse(text || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('bad body');
  } catch (e) {
    return json(400, { ok: false, code: 'bad_json', error: 'JSON 본문이 올바르지 않습니다.' });
  }
  const fn = ACTIONS[body.action];
  if (!fn) return json(400, { ok: false, code: 'bad_action', error: '알 수 없는 action입니다.' });
  try {
    const ids = await identity(body, !PUBLIC_ACTIONS.has(body.action));
    return await fn(body, ids, req);
  } catch (e) {
    if (e instanceof Fail) return json(e.status, { ok: false, code: e.code, error: e.message });
    console.error('chess-online', body.action, e && e.stack ? e.stack : e);
    return json(500, { ok: false, code: 'internal', error: '서버 오류가 발생했습니다.' });
  }
}

Deno.serve(handle);
