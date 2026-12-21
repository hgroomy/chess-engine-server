// HTTP checks for the chess-engine function (local Deno server or the deployed function).
//   node tests/engine-http.test.js --url=http://127.0.0.1:8011/ [--limited]
// --limited: the server runs with ENGINE_WORKER_CPU_MS=1700 in one long-lived process, so a
// burst of requests must be cut to fit (partial batch, busy) instead of passing the limit.
// Against Supabase every burst lands on fresh workers: only "no 546, only 200/503" is checked.
'use strict';
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = a.match(/^--([^=]+)=?(.*)$/); return m ? [m[1], m[2] || true] : [a, true]; }));
const URL_ = args.url || 'http://127.0.0.1:8011/';
const LIMITED = !!args.limited;
const { API_VERSION } = require('../server/build/core.cjs');   // the deployed function must match the source

let passed = 0, failed = 0;
const ok = (cond, msg) => { if (cond) { passed++; console.log('  ✓ ' + msg); } else { failed++; console.log('  ✗ ' + msg); } };

async function post(body, headers = { 'Content-Type': 'text/plain;charset=UTF-8' }) {
  const t0 = Date.now();
  const res = await fetch(URL_, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { /* not JSON */ }
  return { status: res.status, data, headers: res.headers, ms: Date.now() - t0 };
}

(async () => {
  console.log('info');
  let res = await fetch(URL_ + (URL_.includes('?') ? '&' : '?') + 'warm=1');
  const info = await res.json();
  ok(res.status === 200 && info.ok && info.version === API_VERSION, `GET ?warm=1 → ${info.service} ${info.version}`);
  ok(info.engineReady === true && info.timings && info.timings.cpuMs > 0, `engine loads (start-up CPU ${info.timings && info.timings.cpuMs} ms)`);
  ok(info.cpu && 'usedMs' in info.cpu && 'freeMs' in info.cpu, `info reports the worker CPU ledger (${JSON.stringify(info.cpu)})`);
  ok(info.budget && info.budget.workerCpuMs === 1700, 'budget published');

  console.log('simple request (no preflight)');
  let r = await post({ action: 'analyze', moves: ['e2e4'], movetime: 300 });
  ok(r.status === 200 && r.data.ok && r.data.bestMove, `text/plain POST is parsed as JSON (${r.data && r.data.bestMove}, ${r.ms} ms)`);
  ok(r.headers.get('access-control-allow-origin') === '*', 'CORS header present');
  r = await post({ action: 'analyze', moves: ['e2e4'], movetime: 200 }, { 'Content-Type': 'application/json' });
  ok(r.status === 200 && r.data.ok, 'application/json still accepted');

  if (LIMITED) {
    console.log('burst on one worker (limit 1700 ms)');
    const before = (await (await fetch(URL_)).json()).cpu;
    const positions = [[], ['e2e4'], ['e2e4', 'e7e5'], ['e2e4', 'e7e5', 'g1f3'], ['d2d4'], ['d2d4', 'd7d5']].map((m) => ({ moves: m }));
    const [a, b, c] = await Promise.all([
      post({ action: 'analyze', moves: ['e2e4', 'e7e5'], multiPV: 3, movetime: 900 }),
      post({ action: 'evaluate', positions, movetime: 170 }),
      post({ action: 'move', level: 12, moves: ['e2e4'] }),
    ]);
    const statuses = [a.status, b.status, c.status];
    ok(statuses.every((s) => s === 200 || s === 503), `answers: ${statuses.join(', ')}`);
    const refused = [a, b, c].filter((x) => x.status === 503);
    ok(refused.length >= 1, `${refused.length} request(s) refused with a retry hint`);
    for (const x of refused) {
      ok(x.data && x.data.busy && x.data.retryAfterMs >= 250 && Number(x.headers.get('retry-after')) >= 1 && x.headers.get('access-control-allow-origin') === '*',
        `503 busy: retryAfterMs ${x.data && x.data.retryAfterMs}, Retry-After ${x.headers.get('retry-after')}`);
    }
    const after = (await (await fetch(URL_)).json()).cpu;
    // Search time is wall time: requests handled during a search's event-loop yields are
    // counted twice, so the ledger may read a little over its limit while real CPU is below.
    ok(after.usedMs <= after.limitMs + 60 && after.heldMs === 0, `worker CPU ${before.usedMs} → ${after.usedMs} of ${after.limitMs} ms`);
    ok(after.refused - before.refused === refused.length, `the ledger counted ${after.refused - before.refused} refusal(s)`);
  } else {
    console.log('burst (each request should get its own worker or be cut to fit)');
    const positions = [[], ['e2e4'], ['e2e4', 'e7e5'], ['e2e4', 'e7e5', 'g1f3'], ['d2d4'], ['d2d4', 'd7d5']].map((m) => ({ moves: m }));
    const all = await Promise.all([
      post({ action: 'analyze', moves: ['e2e4', 'e7e5'], multiPV: 3, movetime: 900 }),
      post({ action: 'evaluate', positions, movetime: 170 }),
      post({ action: 'evaluate', positions: positions.slice().reverse(), movetime: 170 }),
      post({ action: 'move', level: 12, moves: ['e2e4'] }),
    ]);
    const statuses = all.map((x) => x.status);
    ok(statuses.every((s) => s === 200 || s === 503), `answers: ${statuses.join(', ')} (no 546)`);
    const partial = all.filter((x) => x.data && x.data.partial).length, busy = all.filter((x) => x.status === 503).length;
    console.log(`    partial batches: ${partial}, refused: ${busy}, times: ${all.map((x) => x.ms).join(' / ')} ms`);
  }

  console.log(`\nengine-http: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
