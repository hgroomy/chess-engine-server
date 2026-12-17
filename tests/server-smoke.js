// Smoke test for server/build/core.cjs in Node using local Stockfish files.
'use strict';
const fs = require('fs');
const path = require('path');
const CORE = require('../server/build/core.cjs');
const V = path.join(__dirname, '../tools/vendor/stockfish');

(async () => {
  const t0 = performance.now();
  const sf = await CORE.Stockfish.create({
    jsBytes: fs.readFileSync(path.join(V, 'stockfish-19-lite-single.js')),
    wasmBytes: fs.readFileSync(path.join(V, 'stockfish-19-lite-single.wasm')),
  });
  console.log('loaded', sf.name, Math.round(performance.now() - t0) + 'ms', sf.timings);

  let r = await CORE.analyze(sf, { moves: ['e2e4', 'e7e5', 'g1f3'], multiPV: 3, movetime: 800 });
  console.log('analyze', r.status, r.data.bestMove, JSON.stringify(r.data.eval), r.data.lines.map(l => l.pv[0] + ':' + l.cp).join(' '), r.data.searchMs + 'ms', 'nps', r.data.nps);

  // mate in 1 for white (scholar)
  r = await CORE.analyze(sf, { fen: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 2 4', movetime: 300 });
  console.log('mate-in-1', r.data.bestMove, JSON.stringify(r.data.eval));

  for (const lv of CORE.LEVELS) {
    const res = await CORE.playMove(sf, { level: lv.id, moves: ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3'] });
    const d = res.data;
    console.log(`L${lv.id} ${lv.label.padEnd(8)} move=${d.bestMove} eval=${JSON.stringify(d.eval)} after=${JSON.stringify(d.evalAfter)} best=${d.engineBest} reply=${d.replyBest} ${d.searchMs}ms`);
  }

  r = await CORE.evaluateBatch(sf, { positions: [{ moves: [] }, { moves: ['e2e4'] }, { moves: ['e2e4', 'e7e5'] }, { fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1' }], movetime: 200 });
  console.log('batch', r.data.movetime, r.data.results.map(x => x.error || (x.bestMove + ' ' + JSON.stringify(x.eval) + (x.gameOver ? ' over' : ''))).join(' | '));

  // invalid inputs
  for (const bad of [{ fen: '8/8/8/8/8/8/8/8 w - - 0 1' }, { fen: 'k6R/8/8/8/8/8/8/K7 w - - 0 1' }, { moves: ['e2e4', 'zz'] }]) {
    const x = await CORE.analyze(sf, bad);
    console.log('invalid ->', x.status, x.error);
  }
  // stalemate / checkmate positions
  let s = await CORE.playMove(sf, { level: 12, fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1' });
  console.log('stalemate move', JSON.stringify(s.data));
  s = await CORE.playMove(sf, { level: 1, fen: 'R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1' });
  console.log('mated move', JSON.stringify(s.data));
  process.exit(0);
})().catch(e => { console.error('FAILED', e); process.exit(1); });
