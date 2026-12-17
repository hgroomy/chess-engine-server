#!/usr/bin/env node
// Level calibration: plays engine-vs-engine matches between two difficulty levels.
// Usage: node tools/calibrate.js --a=3 --b=4 --games=20 [--offset=0] [--out=result.json]
// Each side gets its own Stockfish instance; ChessRules is the referee (threefold, 50-move,
// insufficient material). Prints the score of level A and the implied Elo difference.
'use strict';
const fs = require('fs');
const path = require('path');
const CORE = require('../server/build/core.cjs');
const R = require('./lib/chess-rules.js');

const V = path.join(__dirname, 'vendor/stockfish');
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v === undefined ? '1' : v];
}));
const A = Number(args.a), B = Number(args.b);
const GAMES = Number(args.games || 10), OFFSET = Number(args.offset || 0);
const MAX_PLY = 400;
// Optional parameter overrides for trying new level settings: --pa='{"depth":3,"T":80}'
for (const [key, id] of [['pa', A], ['pb', B]]) {
  if (!args[key]) continue;
  const lv = CORE.LEVELS.find((l) => l.id === id);
  Object.assign(lv, JSON.parse(args[key]));
  process.stderr.write(`override L${id}: ${JSON.stringify(lv)}\n`);
}

function create() {
  return CORE.Stockfish.create({
    jsBytes: fs.readFileSync(path.join(V, 'stockfish-19-lite-single.js')),
    wasmBytes: fs.readFileSync(path.join(V, 'stockfish-19-lite-single.wasm')),
    hashMB: 16,
  });
}

function eloDiff(score) {
  const s = Math.min(0.999, Math.max(0.001, score));
  return Math.round(-400 * Math.log10(1 / s - 1));
}

(async () => {
  const sfA = await create(), sfB = await create();
  const res = { a: A, b: B, w: 0, d: 0, l: 0, reasons: {}, plies: [] };
  const t0 = Date.now();
  for (let g = 0; g < GAMES; g++) {
    const aWhite = (g + OFFSET) % 2 === 0;
    const pos = new R.Position(R.START_FEN);
    const ucis = [];
    let st = pos.status();
    while (!st.over && pos.ply < MAX_PLY) {
      const useA = (pos.side === R.WHITE) === aWhite;
      const r = await CORE.playMove(useA ? sfA : sfB, { level: useA ? A : B, moves: ucis, wantEval: false });
      const uci = r.data && r.data.bestMove;
      const m = uci ? pos.parseUci(uci) : 0;
      if (!m) throw new Error(`illegal/missing move ${uci} in ${pos.fen()}`);
      pos.play(m);
      ucis.push(uci);
      st = pos.status();
    }
    const reason = st.over ? st.reason : 'maxply';
    res.reasons[reason] = (res.reasons[reason] || 0) + 1;
    res.plies.push(pos.ply);
    if (!st.over || st.winner < 0) res.d++;
    else if ((st.winner === R.WHITE) === aWhite) res.w++;
    else res.l++;
    process.stderr.write(`L${A} vs L${B} game ${g + 1}/${GAMES}: ${st.over ? st.result : '1/2 (maxply)'} ${reason} plies=${pos.ply} A=${aWhite ? 'white' : 'black'}\n`);
  }
  const n = res.w + res.d + res.l;
  res.score = (res.w + res.d / 2) / n;
  res.elo = eloDiff(res.score);
  res.seconds = Math.round((Date.now() - t0) / 1000);
  const line = JSON.stringify(res);
  if (args.out) fs.writeFileSync(args.out, line + '\n');
  console.log(line);
  process.exit(0);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
