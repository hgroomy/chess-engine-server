// CPU budget of one engine worker (server/src/core.js CpuLedger) with the real engine:
// admission, shortening, partial review batches, refusals with a retry hint, and aborts.
// Supabase stops a worker at ~2 s of CPU shared by every request it serves, so the requests
// that arrive together must never be admitted past BUDGET.workerCpuMs.
'use strict';
const fs = require('fs');
const path = require('path');
const CORE = require('../server/build/core.cjs');
const V = path.join(__dirname, '../tools/vendor/stockfish');

let passed = 0, failed = 0;
const ok = (cond, msg) => { if (cond) { passed++; console.log('  ✓ ' + msg); } else { failed++; console.log('  ✗ ' + msg); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('ledger arithmetic');
  const L = new CORE.CpuLedger(1000);
  ok(L.free() === 1000, 'a fresh ledger has the whole limit free');
  const h1 = L.hold(600);
  ok(h1 && h1.ms === 600 && L.free() === 400, 'a hold takes what it asks for');
  ok(L.hold(500) === null, 'a hold that does not fit is refused');
  const h2 = L.hold(500, 300);
  ok(h2 && h2.ms === 400 && L.free() === 0, 'a hold with a minimum takes what is left');
  h1.spent = 250; h1.close();
  ok(L.usedMs === 250 && L.heldMs === 400 && L.free() === 350, 'closing a hold charges only what was spent');
  h1.close();
  ok(L.usedMs === 250 && L.heldMs === 400, 'closing twice changes nothing');
  h2.close(true);
  ok(L.usedMs === 650 && L.heldMs === 0, 'a hold whose work failed is charged in full');
  ok(L.retryAfterMs() >= 250 && L.retryAfterMs() <= 2500, 'the retry hint is bounded');
  ok(CORE.NO_LIMIT.hold(5000).ms === 5000 && CORE.NO_LIMIT.free() === Infinity, 'tools and tests run without a limit');
  ok(CORE.BUDGET.workerCpuMs <= 1750, `worker budget ${CORE.BUDGET.workerCpuMs} ms leaves room under the ~2000 ms platform limit`);

  const sf = await CORE.Stockfish.create({
    jsBytes: fs.readFileSync(path.join(V, 'stockfish-19-lite-single.js')),
    wasmBytes: fs.readFileSync(path.join(V, 'stockfish-19-lite-single.wasm')),
  });
  ok(sf.timings.cpuMs >= sf.timings.initMs, `start-up CPU is counted (${sf.timings.cpuMs} ms)`);

  console.log('one request per worker (the usual case on Supabase)');
  for (const lv of [1, 3, 8, 11, 12]) {
    const W = new CORE.CpuLedger();
    W.charge(sf.timings.cpuMs + CORE.BUDGET.requestCpuMs);
    const r = await CORE.playMove(sf, { level: lv, moves: ['e2e4', 'c7c5', 'g1f3', 'd7d6'] }, undefined, { ledger: W });
    ok(r.status === 200 && r.data.bestMove && !r.data.shortened && W.heldMs === 0 && W.usedMs < W.limitMs,
      `L${lv} move in full on a fresh worker (${r.data.searchMs} ms search, worker total ${Math.round(W.usedMs)} ms)`);
  }
  {
    const W = new CORE.CpuLedger();
    W.charge(sf.timings.cpuMs + CORE.BUDGET.requestCpuMs);
    const positions = Array.from({ length: 8 }, (_, i) => ({ moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6'].slice(0, i) }));
    const r = await CORE.evaluateBatch(sf, { positions, movetime: 170 }, { ledger: W });
    ok(r.status === 200 && !r.data.partial && r.data.results.every((x) => x.eval), `a full review batch fits (8 × ${r.data.movetime} ms, worker total ${Math.round(W.usedMs)} ms)`);
  }

  console.log('requests arriving together at one worker');
  {
    const W = new CORE.CpuLedger();
    W.charge(sf.timings.cpuMs);
    const positions = [[], ['e2e4'], ['e2e4', 'e7e5'], ['e2e4', 'e7e5', 'g1f3'], ['d2d4'], ['d2d4', 'd7d5']].map((m) => ({ moves: m }));
    const [a, b, c] = await Promise.all([
      CORE.analyze(sf, { moves: ['e2e4', 'e7e5'], multiPV: 3, movetime: 900 }, { ledger: W }),
      CORE.evaluateBatch(sf, { positions, movetime: 170 }, { ledger: W }),
      CORE.playMove(sf, { level: 12, moves: ['e2e4'] }, undefined, { ledger: W }),
    ]);
    ok(a.status === 200 && !a.data.shortened && a.data.lines.length === 3, `the first request is served in full (${a.data.searchMs} ms)`);
    const busy = b.data.results.filter((x) => x.busy).length, done = b.data.results.filter((x) => x.eval).length;
    ok(b.status === 200 && b.data.partial && busy >= 1 && done >= 1 && busy + done === 6, `the review batch gets what is left: ${done} analysed, ${busy} sent back`);
    ok(b.data.retryAfterMs >= 250, `the batch carries a retry hint (${b.data.retryAfterMs} ms)`);
    ok(c.status === 503 && c.busy && c.retryAfterMs >= 250 && /잠시 후/.test(c.error), `a full-strength move that does not fit is refused (retry in ${c.retryAfterMs} ms)`);
    ok(W.heldMs === 0 && W.usedMs <= W.limitMs, `the worker stayed within its budget: ${Math.round(W.usedMs)} / ${W.limitMs} ms`);
    ok(W.refused === 1, 'one request was answered busy');
  }

  console.log('shortening');
  {
    const W = new CORE.CpuLedger();
    W.charge(1000);
    const r = await CORE.analyze(sf, { moves: ['d2d4'], multiPV: 2, movetime: 900 }, { ledger: W });
    ok(r.status === 200 && r.data.shortened && r.data.searchMs < 800, `analysis is shortened to what is left (${r.data.searchMs} ms)`);
    ok(W.usedMs <= W.limitMs && W.heldMs === 0, `and the worker stays within budget (${Math.round(W.usedMs)} ms)`);
    const W2 = new CORE.CpuLedger();
    W2.charge(1200);
    const r2 = await CORE.analyze(sf, { moves: ['d2d4'], movetime: 900 }, { ledger: W2 });
    ok(r2.status === 503 && r2.busy, 'analysis that would fall below 60 % is refused instead');
  }
  {
    const W = new CORE.CpuLedger();
    W.charge(800);
    const r = await CORE.playMove(sf, { level: 11, moves: ['e2e4', 'e7e5', 'g1f3'] }, undefined, { ledger: W });
    ok(r.status === 200 && r.data.shortened && r.data.bestMove && r.data.eval, `a move is shortened, not refused, when 70 % fits (${r.data.searchMs} ms)`);
    ok(W.usedMs <= W.limitMs, `worker total ${Math.round(W.usedMs)} ms`);
  }
  {
    const W = new CORE.CpuLedger();
    W.charge(1450);
    const r = await CORE.playMove(sf, { level: 1, moves: ['e2e4'] }, undefined, { ledger: W });
    ok(r.status === 503 && r.busy, 'even a beginner move is refused when the worker is spent');
    const W2 = new CORE.CpuLedger();
    W2.charge(1330);
    const r2 = await CORE.playMove(sf, { level: 1, moves: ['e2e4'] }, undefined, { ledger: W2 });
    ok(r2.status === 200 && r2.data.bestMove && r2.data.shortened && W2.usedMs <= W2.limitMs, `a beginner move fits in ${Math.round(1700 - 1330)} ms (coach searches shortened)`);
  }

  console.log('client went away');
  {
    const W = new CORE.CpuLedger();
    const ctrl = new AbortController();
    const t0 = Date.now();
    setTimeout(() => ctrl.abort(), 150);
    let err = null;
    try { await CORE.analyze(sf, { moves: ['c2c4'], movetime: 1000 }, { ledger: W, signal: ctrl.signal }); } catch (e) { err = e; }
    const ms = Date.now() - t0;
    ok(err && err.aborted, 'an aborted analysis ends with an abort error');
    ok(ms < 600, `its search stopped early (${ms} ms of 1000)`);
    ok(W.heldMs === 0 && W.usedMs < 600, `only the time searched is charged (${Math.round(W.usedMs)} ms)`);

    const W2 = new CORE.CpuLedger();
    const ctrl2 = new AbortController();
    const first = CORE.analyze(sf, { moves: ['g1f3'], movetime: 500 }, { ledger: W2 });
    const second = CORE.analyze(sf, { moves: ['b1c3'], movetime: 900 }, { ledger: W2, signal: ctrl2.signal }).catch((e) => e);
    await sleep(100);
    ctrl2.abort();
    const [r1, r2] = await Promise.all([first, second]);
    ok(r1.status === 200 && r2 && r2.aborted, 'a queued request whose client left is skipped');
    ok(W2.heldMs === 0 && W2.usedMs < 600, `and costs nothing (${Math.round(W2.usedMs)} ms charged)`);
  }

  console.log('human-level scan time (held: 120 ms)');
  {
    let worst = 0;
    for (const fen of [
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      'r1bq1rk1/pp2bppp/2n1pn2/2pp4/2PP4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 0 8',
      'r2q1rk1/1b1nbppp/p2ppn2/1p6/3NPP2/1BN1B3/PPPQ2PP/2KR3R w - - 0 12',
      '2r2rk1/1bqnbppp/p2ppn2/1p6/3NP3/1BN1BP2/PPPQ2PP/2KRR3 w - - 4 15',
    ]) {
      for (const depth of [1, 2, 3]) {
        const r = await sf.search({ position: 'fen ' + fen, multiPV: 256, depth, clearHash: true });
        worst = Math.max(worst, r.elapsedMs);
      }
    }
    ok(worst < 120, `depth 1–3 all-move scans take at most ${worst} ms here`);
  }

  console.log(`\nengine-budget: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
