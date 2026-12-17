// Integration test for the chess-online Edge Function over HTTP.
//   node tests/online-server.test.js [--url=http://127.0.0.1:8100/]
// Needs the function running against a database with the chess_* schema
// (locally: Postgres + tests/support/rpc-shim.js + tests/support/serve.ts).
'use strict';
const crypto = require('crypto');

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const URL_ = (args.url || process.env.ONLINE_URL || 'http://127.0.0.1:8100/');

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) pass++; else { fail++; console.log('FAIL:', msg); } }

function device(name) {
  return { pid: crypto.randomUUID(), secret: crypto.randomBytes(24).toString('hex'), name };
}
async function call(dev, action, extra = {}) {
  const body = { action, ...extra };
  if (dev) Object.assign(body, { pid: dev.pid, secret: dev.secret, name: dev.name });
  // text/plain keeps browser requests "simple" (no CORS preflight); the server must accept it.
  const res = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(body) });
  const data = await res.json();
  data._status = res.status;
  return data;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const t0 = Date.now();
  // ---------- info ----------
  const infoUrl = new URL(URL_); // the endpoint may already carry ?forceFunctionRegion=...
  infoUrl.searchParams.set('db', '1');
  let res = await fetch(infoUrl);
  let info = await res.json();
  ok(res.ok && info.service === 'chess-online' && info.configured && info.db === true, 'GET info with db check ' + JSON.stringify(info));
  res = await fetch(URL_, { method: 'OPTIONS' });
  ok(res.status === 204 && res.headers.get('access-control-allow-origin') === '*', 'CORS preflight');

  const A = device('앨리스'), B = device('밥'), C = device('관전자');
  let r = await call(A, 'hello');
  ok(r.ok && r.me.name === '앨리스' && r.me.rating === 1200, 'hello registers A');
  r = await call({ ...A, secret: crypto.randomBytes(24).toString('hex') }, 'hello');
  ok(r._status === 403 && r.code === 'auth', 'wrong secret refused');
  r = await call(null, 'hello');
  ok(r._status === 400, 'identity required for hello');
  r = await call(A, 'nope');
  ok(r._status === 400 && r.code === 'bad_action', 'unknown action');

  // ---------- friend room ----------
  r = await call(A, 'create', { tc: '3+2', color: 'w' });
  ok(r.ok && /^[A-Z2-9]{6}$/.test(r.room.code) && r.room.status === 'waiting' && r.room.host === true && r.room.me === null, 'A creates a room ' + (r.room && r.room.code));
  const code = r.room.code;
  r = await call(A, 'join', { code });
  ok(r.ok && r.room.status === 'waiting' && r.room.host, 'host re-opening own room keeps waiting');
  r = await call(B, 'join', { code: code.toLowerCase().split('').join(' ') });
  ok(r.ok && r.room.status === 'active' && r.room.me === 'b' && r.room.names.w === '앨리스' && r.room.names.b === '밥', 'B joins as black (code normalized)');
  r = await call(C, 'join', { code });
  ok(r.ok && r.room.me === null && r.room.spectator === true, 'third device becomes spectator');
  r = await call(null, 'get', { code });
  ok(r.ok && r.room.me === null && r.room.status === 'active', 'anonymous get works');
  ok(JSON.stringify(r).indexOf(A.pid) < 0 && JSON.stringify(r).indexOf(B.pid) < 0, 'player ids never sent to clients');
  r = await call(A, 'get', { code: 'ZZZZZZ' });
  ok(r._status === 404, 'unknown room 404');

  // ---------- moves ----------
  r = await call(B, 'move', { code, ply: 0, uci: 'e7e5' });
  ok(r._status === 409 && r.code === 'not_your_turn' && r.room.moves.length === 0, 'black cannot move first');
  r = await call(A, 'move', { code, ply: 0, uci: 'e2e5' });
  ok(r._status === 409 && r.code === 'illegal', 'illegal move refused');
  r = await call(C, 'move', { code, ply: 0, uci: 'e2e4' });
  ok(r._status === 409 && r.code === 'not_player', 'spectator cannot move');
  r = await call(A, 'move', { code, ply: 0, uci: 'e2e4' });
  ok(r.ok && r.room.moves.join() === 'e2e4' && r.room.clock.at === null, 'A plays e4 (clock not started yet)');
  let v = r.room.version;

  // long-poll: B waits, A's move should wake it quickly
  const waitP = call(B, 'wait', { code, since: v });
  await sleep(300);
  r = await call(B, 'move', { code, ply: 1, uci: 'e7e5' });
  ok(r.ok && r.room.clock.at, 'B plays e5, clock starts');
  v = r.room.version;
  const w1 = await waitP;
  ok(w1.ok && w1.changed && w1.room.version >= v, 'pending wait returns after a move');
  let waitDone = 0;
  const tw = Date.now();
  const waitA = call(A, 'wait', { code, since: v }).then((x) => { waitDone = Date.now(); return x; });
  await sleep(250);
  r = await call(B, 'move', { code, ply: 2, uci: 'g8f6' });
  ok(r._status === 409 && r.code === 'not_your_turn', 'B cannot move twice');
  r = await call(A, 'move', { code, ply: 2, uci: 'g1f3' });
  const moveDone = Date.now();
  const wa = await waitA;
  // Both replies travel the same network path, so the gap between them is the server's own
  // wake-up delay (in-isolate notify, or the 350 ms version poll from another isolate).
  const wake = waitDone - moveDone;
  ok(wa.ok && wa.changed && wa.room.moves.length === 3, 'A long-poll sees its own move');
  // usually tens of ms (same isolate); a cold or different isolate can take a second or two
  ok(wake < 2500, 'long-poll wakes ' + wake + ' ms after the move is stored');
  r = await call(B, 'wait', { code, since: r.room.version, timeoutMs: 1200 });
  ok(r.ok && r.changed === false && Date.now() - tw > 1000, 'wait times out without changes');
  ok(r.room.seen.w && r.room.seen.b, 'presence timestamps for both sides');

  // simultaneous duplicate submissions: exactly one wins
  const [d1, d2] = await Promise.all([call(B, 'move', { code, ply: 3, uci: 'b8c6' }), call(B, 'move', { code, ply: 3, uci: 'g8f6' })]);
  ok([d1, d2].filter((x) => x.ok).length === 1 && [d1, d2].filter((x) => x.code === 'stale').length === 1, 'concurrent moves: one accepted, one stale');

  // ---------- draw offers ----------
  r = await call(A, 'draw', { code, op: 'offer' });
  ok(r.ok && r.room.drawOffer === 'w', 'A offers a draw');
  r = await call(B, 'draw', { code, op: 'decline' });
  ok(r.ok && r.room.drawOffer === null, 'B declines');
  r = await call(A, 'draw', { code, op: 'offer' });
  r = await call(B, 'draw', { code, op: 'accept' });
  ok(r.ok && r.room.status === 'over' && r.room.result === '1/2-1/2' && r.room.reason === 'agreement', 'B accepts → draw');
  r = await call(A, 'move', { code, ply: 4, uci: 'f1c4' });
  ok(r._status === 409 && r.code === 'not_active', 'no moves after the end');

  // ---------- rematch ----------
  r = await call(A, 'rematch', { code, op: 'offer' });
  ok(r.ok && r.room.rematch && r.room.rematch.by === 'w' && !r.room.next, 'A asks for a rematch');
  r = await call(B, 'rematch', { code, op: 'offer' });
  ok(r.ok && r.room.next && r.room.next !== code, 'B accepts → next room ' + r.room.next);
  const code2 = r.room.next;
  r = await call(A, 'get', { code: code2 });
  ok(r.ok && r.room.status === 'active' && r.room.me === 'b' && r.room.names.w === '밥' && r.room.tcId === '3+2', 'rematch swaps colours');
  r = await call(B, 'rematch', { code, op: 'offer' });
  ok(r.ok && r.room.next === code2, 'repeat rematch is idempotent');
  await call(B, 'move', { code: code2, ply: 0, uci: 'd2d4' });
  await call(A, 'move', { code: code2, ply: 1, uci: 'd7d5' });
  r = await call(A, 'resign', { code: code2 });
  ok(r.ok && r.room.result === '1-0' && r.room.reason === 'resign', 'A resigns rematch');
  r = await call(A, 'hello');
  ok(r.me.games === 0 && r.me.rating === 1200, 'friend games are unrated');

  // ---------- cancel & mine ----------
  r = await call(A, 'create', { tc: 'none', color: 'r' });
  const code3 = r.room.code;
  r = await call(A, 'mine');
  ok(r.ok && r.rooms.some((x) => x.code === code3 && x.status === 'waiting'), 'mine lists waiting room');
  r = await call(device('새 기기'), 'mine'); // the lobby asks before (or while) the first hello registers the device
  ok(r.ok && Array.isArray(r.rooms) && r.rooms.length === 0, 'mine on a brand-new device: empty list, not an error');
  r = await call({ ...A, secret: crypto.randomBytes(24).toString('hex') }, 'mine');
  ok(r._status === 403 && r.code === 'auth', 'mine with a wrong secret refused');
  r = await call(B, 'cancel', { code: code3 });
  ok(r._status === 409 && r.code === 'not_host', 'only the host can close');
  r = await call(A, 'cancel', { code: code3 });
  ok(r.ok && r.room.status === 'over' && r.room.reason === 'cancelled', 'host closes the room');
  r = await call(A, 'create', { tc: '10+0', color: 'b' });
  const code4 = r.room.code;
  r = await call(A, 'create', { tc: '10+0', color: 'b' });
  r = await call(A, 'get', { code: code4 });
  ok(r._status === 404, 'creating a new room replaces the old waiting room');

  // ---------- matchmaking ----------
  const D = device('대국자1'), E = device('대국자2');
  r = await call(D, 'match', { tc: '1+0' });
  ok(r._status === 400 && r.code === 'bad_tc', 'bullet is not offered');
  r = await call(D, 'match', { tc: '5+3', timeoutMs: 1500 });
  ok(r.ok && r.status === 'waiting' && r.waiting === 0, 'D waits alone');
  r = await call(D, 'cancel_match');
  ok(r.ok && r.status === 'left', 'D leaves the queue');
  const tq = Date.now();
  const [m1, m2] = await Promise.all([call(D, 'match', { tc: '3+2' }), (async () => { await sleep(400); return call(E, 'match', { tc: '3+2' }); })()]);
  const mt = Date.now() - tq;
  ok(m1.ok && m2.ok && m1.status === 'matched' && m2.status === 'matched', 'D and E matched in ' + mt + 'ms');
  ok(m1.room.code === m2.room.code && m1.room.me !== m2.room.me && m1.room.rated && m1.room.kind === 'match', 'same rated room, opposite colours');
  ok(mt < 4500, 'matching is quick');
  const mc = m1.room.code;
  const white = m1.room.me === 'w' ? D : E, black = m1.room.me === 'w' ? E : D;
  ok(m1.room.abortAt && m1.room.abortAt > Date.now(), 'first-move abort deadline is shown');
  for (const [dev, ply, uci] of [[white, 0, 'f2f3'], [black, 1, 'e7e5'], [white, 2, 'g2g4'], [black, 3, 'd8h4']]) {
    r = await call(dev, 'move', { code: mc, ply, uci });
  }
  ok(r.ok && r.room.status === 'over' && r.room.result === '0-1' && r.room.reason === 'checkmate', 'rated game ends by mate');
  ok(r.room.delta && r.room.delta.b === 20 && r.room.delta.w === -20 && r.room.newRatings.b === 1220, 'rating change recorded ' + JSON.stringify(r.room.delta));
  const pb = await call(black, 'hello'), pw = await call(white, 'hello');
  ok(pb.me.rating === 1220 && pb.me.wins === 1 && pb.me.games === 1 && pw.me.rating === 1180 && pw.me.losses === 1, 'profiles updated');
  r = await call(black, 'rematch', { code: mc, op: 'offer' });
  r = await call(white, 'rematch', { code: mc, op: 'decline' });
  ok(r.ok && r.room.rematch === null && r.room.rematchDeclined, 'rematch declined');

  // ---------- cancel while a search is still running on the server ----------
  const F = device('취소러'), G = device('확인용');
  const pending = call(F, 'match', { tc: '10+0' });
  await sleep(700);
  r = await call(F, 'cancel_match');
  ok(r.ok && r.status === 'left', 'F cancels during a running search');
  const pf = await pending;
  ok(pf.ok && pf.status === 'left', 'running search stops after the cancel: ' + pf.status);
  r = await call(G, 'match', { tc: '10+0', timeoutMs: 2500 });
  ok(r.ok && r.status === 'waiting' && r.waiting === 0, 'cancelled player is not matched');
  await call(G, 'cancel_match');

  // ---------- spectators cannot act, bad input ----------
  r = await call(C, 'resign', { code: mc });
  ok(r._status === 409, 'spectator cannot resign');
  r = await call(A, 'move', { code: 'AB', ply: 0, uci: 'e2e4' });
  ok(r._status === 400 && r.code === 'bad_code', 'bad code rejected');
  res = await fetch(URL_, { method: 'POST', body: 'x'.repeat(9000) });
  ok(res.status === 413, 'oversized body rejected');
  res = await fetch(URL_, { method: 'POST', body: '{bad json' });
  ok(res.status === 400, 'bad json rejected');

  console.log(`online server tests: ${pass} passed, ${fail} failed (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
