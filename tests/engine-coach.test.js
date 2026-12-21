// Coach data of the limited-strength levels (중급 … 슈퍼 GM). eval, engineBest, lines,
// evalAfter and replyBest must be full-strength results, never Stockfish's weakened pick.
// Regression: in a reported game the AI's pick 18.Bxh6? left the queen en prise to the
// 17...Nxc3 fork. The pick came back as the best line at 0.00, so every AI move looked best,
// the evaluation read 0.00 and the hint was 18...gxh6 instead of 18...Nxd1.
'use strict';
const fs = require('fs');
const path = require('path');
const CORE = require('../server/build/core.cjs');
const V = path.join(__dirname, '../tools/vendor/stockfish');

let passed = 0, failed = 0;
const ok = (cond, msg) => { if (cond) { passed++; console.log('  ✓ ' + msg); } else { failed++; console.log('  ✗ ' + msg); } };

// an info line as parseInfo returns it (side-to-move score)
const info = (multipv, depth, cp, pv, nodes) => ({ multipv, depth, cp, pv: pv.split(' '), nodes });
const tops = (infos) => infos.filter((l) => l.multipv === 1).map((l) => `${l.pv[0]}@${l.depth}`).join(' ');
// White-POV value of an eval/line, mate as a large number
const val = (e) => (e.mate != null ? (e.mate > 0 ? 10000 - e.mate : -10000 - e.mate) : e.cp);

(async () => {
  console.log('withoutPickReprint (patterns Stockfish 19 prints with UCI_LimitStrength)');
  const W = CORE.withoutPickReprint;
  {
    // stopped between iterations: the pick, not searched last, is reprinted at 0 one ply shallower
    const s = [info(1, 13, -319, 'd1d2 c3e4', 3e5), info(1, 14, -337, 'd1d2 c3e4', 4e5), info(1, 13, 0, 'f4h6 g7h6', 4e5)];
    const r = W(s, 'f4h6');
    ok(r.length === 2 && r[1].pv[0] === 'd1d2' && r[1].depth === 14, `a pick shown at 0 is set aside (${tops(r)})`);
  }
  {
    // stopped by movetime inside an iteration: the pick is printed deeper, with more nodes
    const s = [info(1, 13, -330, 'd1d2 c3e4', 3e5), info(1, 14, -320, 'd1d2 c3e4', 4e5), info(1, 15, -517, 'h2g4 c3d1', 5.2e5)];
    const r = W(s, 'h2g4');
    ok(r.length === 2 && r[1].pv[0] === 'd1d2', `a pick shown as a deeper line is set aside (${tops(r)})`);
  }
  {
    const s = [info(1, 14, -320, 'd1d2 c3e4', 4e5), info(1, 15, -313, 'd1d2 c3e4', 5e5)];
    ok(W(s, 'd1d2') === s, 'nothing is set aside when the move played is the top line');
    ok(W(s, 'd1c1') === s, 'nothing is set aside when the last line is not the move played (it is evaluated separately)');
    const one = [info(1, 15, -517, 'h2g4 c3d1', 5e5)];
    ok(W(one, 'h2g4') === one, 'a single line is kept');
    ok(W(s, null) === s, 'no bestmove (game over): lines kept');
  }
  {
    // MultiPV 4: the closing print is a whole block; the block before it is the true ranking
    const block = [info(1, 14, -328, 'd1d2 c3e4', 4e5), info(2, 14, -342, 'd1c1 b6b5', 4e5), info(3, 14, -511, 'h2g4 c3d1', 4e5), info(4, 14, -577, 'h2f3 c3d1', 4e5)];
    const reprint = [info(1, 14, 0, 'g2g4', 4.6e5), info(2, 15, -357, 'd1c1 b6b5', 4.6e5), info(3, 14, -511, 'h2g4 c3d1', 4.6e5), info(4, 14, -577, 'h2f3 c3d1', 4.6e5)];
    const r = W([...block, ...reprint], 'g2g4');
    ok(r.length === 4 && r[0].pv[0] === 'd1d2' && r.every((l) => l.nodes === 4e5), 'with MultiPV the whole closing block is set aside');
  }

  const sf = await CORE.Stockfish.create({
    jsBytes: fs.readFileSync(path.join(V, 'stockfish-19-lite-single.js')),
    wasmBytes: fs.readFileSync(path.join(V, 'stockfish-19-lite-single.wasm')),
  });

  // 10.e3 Ne4 11.Be2 Nd7 12.Nb5 c4 13.Qd1 a6 14.Nc3 Nxc3 15.bxc3 Nf6 16.Nh2 Ne4 17.h4 Nxc3
  const FEN = 'r2q1rk1/1b2bpp1/pp2p2p/3p4/2pP1B1P/P1n1P3/2P1BPPN/R2QK2R w KQ - 0 18';
  console.log('the reported game after 17...Nxc3 (fork of Qd1 and Be2), White = AI 중급');
  const truth = (await CORE.analyze(sf, { fen: FEN, multiPV: 4, movetime: 1000 })).data;
  const top = val(truth.eval);
  ok(top < -250 && ['d1d2', 'd1c1'].includes(truth.bestMove), `full strength: ${truth.bestMove} ${top}`);
  const nearTop = (m, tol) => { const l = truth.lines.find((x) => x.pv[0] === m); return !!l && top - val(l) <= tol; };

  const afterTruth = new Map();
  const truthAfter = async (move) => {
    if (!afterTruth.has(move)) afterTruth.set(move, (await CORE.analyze(sf, { fen: FEN, moves: [move], multiPV: 3, movetime: 900 })).data);
    return afterTruth.get(move);
  };
  const checkMove = async (d, label) => {
    ok(Math.abs(val(d.eval) - top) <= 150 && nearTop(d.engineBest, 80) && d.lines[0].pv[0] === d.engineBest,
      `${label}: eval ${val(d.eval)}, best ${d.engineBest} (not the move played unless it is the top line)`);
    const at = await truthAfter(d.bestMove);
    const reply = at.lines.find((l) => l.pv[0] === d.replyBest);
    ok(d.evalAfter && Math.abs(val(d.evalAfter) - val(at.eval)) <= 150 && reply && Math.abs(val(at.eval) - val(reply)) <= 100 && d.replyPv[0] === d.replyBest,
      `${label}: after ${d.bestMove} eval ${d.evalAfter && val(d.evalAfter)} (full strength ${val(at.eval)}), hint ${d.replyBest} ` +
      `(full strength ${at.lines.map((l) => l.pv[0] + ' ' + val(l)).join(', ')})`);
  };

  console.log('the reported move: the AI picks 18.Bxh6?, which is not among the full-strength lines');
  {
    // The limited-strength search is replaced by its outcome in the reported game: the pick
    // f4h6 and the full-strength lines that search() returns. Everything else is the real engine.
    const real = await CORE.analyze(sf, { fen: FEN, multiPV: 1, movetime: 450 });
    const t = real.data.lines[0];   // White to move: White's view is the side to move's view
    const line = { multipv: 1, depth: t.depth, cp: t.cp, pv: t.pv };
    const forced = {
      search: (opts) => (opts.elo > 0
        ? Promise.resolve({ bestmove: 'f4h6', ponder: 'g7h6', lines: [line], depth: t.depth, nodes: 1, nps: 1, elapsedMs: 450 })
        : sf.search(opts)),
    };
    const d = (await CORE.playMove(forced, { level: 4, fen: FEN })).data;
    ok(d.bestMove === 'f4h6' && d.engineBest === real.data.bestMove && val(d.eval) < -250, `the AI plays Bxh6; the coach's best move stays ${d.engineBest} (${val(d.eval)})`);
    ok(d.replyBest === 'c3d1' && d.replyPv[0] === 'c3d1', `the hint after Bxh6 is Nxd1, taking the queen (${d.replyPv.slice(0, 4).join(' ')})`);
    ok(d.evalAfter && val(d.evalAfter) < -450, `the evaluation after Bxh6 is lost for White (${val(d.evalAfter)}), not 0.00`);
  }

  let picks = 0;
  for (let i = 1; i <= 8; i++) {
    const d = (await CORE.playMove(sf, { level: 4, fen: FEN })).data;
    if (d.bestMove !== d.engineBest) picks++;
    await checkMove(d, `중급 #${i} ${d.bestMove}`);
  }
  console.log(`  (${picks} of 8 moves were weakened picks)`);

  console.log('every limited-strength level, and the levels around them');
  for (const lv of [5, 6, 7, 8, 9, 10, 11, 3, 12]) {
    const d = (await CORE.playMove(sf, { level: lv, fen: FEN })).data;
    await checkMove(d, `L${lv} ${CORE.getLevel(lv).label} ${d.bestMove}`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
