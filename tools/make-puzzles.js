#!/usr/bin/env node
// Builds the PWA's js/puzzles.js (default: ../chess-engine-pwa/js/puzzles.js) from the specs below and verifies every puzzle with Stockfish:
//  * mate puzzles: each user move must be the engine's move and keep a forced mate of the
//    stated length; a non-final user move must be unique (no second mate of equal length);
//    the final user move may be any checkmate (the app accepts every mating move).
//  * tactic puzzles: the user move must be best by a clear margin (>= 150 cp).
// Usage: node tools/make-puzzles.js [--check] [--out=path/to/puzzles.js]   (--check verifies without writing)
'use strict';
const fs = require('fs');
const path = require('path');
const CORE = require('../server/build/core.cjs');
const R = require('./lib/chess-rules.js');
const V = path.join(__dirname, 'vendor/stockfish');

const SPECS = [
  // ---- mate in 1
  { id: 'm1-backrank', cat: 'mate1', title: '백랭크 메이트', hint: '흑 킹은 자기 폰에 갇혀 있습니다. 8랭크를 노리세요.', fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', sol: ['Rd8#'] },
  { id: 'm1-scholar', cat: 'mate1', title: '스콜라 메이트', hint: 'f7은 킹만 지키고 있는 약점입니다.', line: 'e4 e5 Bc4 Nc6 Qh5 Nf6', sol: ['Qxf7#'] },
  { id: 'm1-fool', cat: 'mate1', title: '바보의 메이트 (흑 차례)', hint: '백 킹 앞의 대각선이 활짝 열려 있습니다.', line: 'f3 e5 g4', sol: ['Qh4#'] },
  { id: 'm1-smothered', cat: 'mate1', title: '스머더드 메이트', hint: '자기 기물에 둘러싸인 킹은 나이트에 약합니다.', fen: '6rk/6pp/8/6N1/8/8/8/6K1 w - - 0 1', sol: ['Nf7#'] },
  { id: 'm1-arabian', cat: 'mate1', title: '아라비안 메이트', hint: '룩과 나이트가 코너의 킹을 함께 잡습니다.', fen: '7k/1R6/5N2/8/8/8/8/7K w - - 0 1', sol: ['Rh7#'] },
  { id: 'm1-anastasia', cat: 'mate1', title: '아나스타시아 메이트', hint: '나이트가 g6·g8을 막고 있습니다. h파일을 이용하세요.', fen: '8/4N1pk/8/8/8/8/8/K3R3 w - - 0 1', sol: ['Rh1#'] },
  { id: 'm1-queen-king', cat: 'mate1', title: '퀸과 킹의 협공', hint: '킹이 퀸을 지원하거나, 퀸이 마지막 랭크를 막을 수 있습니다.', fen: '7k/8/6K1/8/8/8/8/1Q6 w - - 0 1', sol: ['Qb8#'] },
  { id: 'm1-legal', cat: 'mate1', title: '레갈 메이트', hint: '퀸을 내주고 나이트 두 개와 비숍으로 마무리합니다.', line: 'e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6 Nxe5 Bxd1 Bxf7+ Ke7', sol: ['Nd5#'] },
  // ---- mate in 2
  { id: 'm2-backrank', cat: 'mate2', title: '백랭크 굴복시키기', hint: '수비하는 룩을 끌어내세요.', fen: '3r2k1/5ppp/8/8/4Q3/8/5PPP/4R1K1 w - - 0 1', sol: ['Qe8+', 'Rxe8', 'Rxe8#'] },
  { id: 'm2-philidor', cat: 'mate2', title: '필리도르의 유산', hint: '퀸을 희생해 킹을 자기 룩으로 가두세요.', fen: '4r2k/6pp/7N/3Q4/8/8/8/6K1 w - - 0 1', sol: ['Qg8+', 'Rxg8', 'Nf7#'] },
  { id: 'm2-anastasia', cat: 'mate2', title: '아나스타시아의 희생', hint: 'h7 폰을 퀸으로 제거하면 h파일이 열립니다.', fen: '5r1k/4N1pp/8/7Q/8/4R3/8/6K1 w - - 0 1', sol: ['Qxh7+', 'Kxh7', 'Rh3#'] },
  { id: 'm2-opera', cat: 'mate2', title: '오페라 게임 (모피, 1858)', hint: '퀸을 b8에 던지세요!', line: 'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7', sol: ['Qb8+', 'Nxb8', 'Rd8#'] },
  { id: 'm2-legal', cat: 'mate2', title: '레갈의 함정', hint: '체크로 킹을 끌어낸 뒤 나이트로 마무리합니다.', line: 'e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6 Nxe5 Bxd1', sol: ['Bxf7+', 'Ke7', 'Nd5#'] },
  { id: 't-englund', cat: 'tactic', title: '잉글룬드 갬빗의 함정 (흑 차례)', hint: '수비하는 비숍을 없애면 c1이 비게 됩니다.', line: 'd4 e5 dxe5 Nc6 Nf3 Qe7 Bf4 Qb4+ Bd2 Qxb2 Bc3 Bb4 Qd2', sol: ['Bxc3', 'Qxc3', 'Qc1#'] },
  // ---- mate in 3
  { id: 'm3-smothered', cat: 'mate3', title: '스머더드 메이트 연습', hint: '더블 체크 → 퀸 희생 → 나이트 메이트.', fen: '5rk1/5Npp/8/8/2Q5/8/8/6K1 w - - 0 1', sol: ['Nh6+', 'Kh8', 'Qg8+', 'Rxg8', 'Nf7#'] },
  // ---- tactics (win material)
  { id: 't-fork', cat: 'tactic', title: '나이트 포크', hint: '체크하면서 동시에 룩을 공격할 칸이 있습니다.', fen: 'r3k3/pp3ppp/8/1N6/8/8/PPP2PPP/4K3 w - - 0 1', sol: ['Nc7+', null, 'Nxa8'] },
  { id: 't-pin', cat: 'tactic', title: '핀으로 퀸 잡기', hint: '퀸과 킹이 같은 파일에 있습니다.', fen: '4k3/pp3ppp/8/4q3/8/2N5/PP3PPP/R4K2 w - - 0 1', sol: ['Re1'] },
  { id: 't-skewer', cat: 'tactic', title: '스큐어 (꼬치)', hint: '킹에게 체크를 걸면 뒤의 퀸이 드러납니다.', fen: '7R/8/3k4/8/8/8/3q4/7K w - - 0 1', sol: ['Rd8+', null, 'Rxd2'] },
  { id: 't-discovered', cat: 'tactic', title: '디스커버드 어택', hint: '비숍이 체크로 비켜서면 룩이 퀸을 노립니다.', fen: '3q2k1/5ppp/8/8/8/3B4/5PPP/3R2K1 w - - 0 1', sol: ['Bxh7+', null, 'Rxd8'] },
  { id: 't-pawnfork', cat: 'tactic', title: '폰 포크', hint: '가장 값싼 기물로 두 기물을 동시에 공격하세요.', fen: 'r4rk1/ppp1qppp/2n1b3/8/3PP3/8/1PP1BPP1/RN1Q1RK1 w - - 0 1', sol: ['d5'] },
];

const CAT = { mate1: { goal: 'mate', n: 1 }, mate2: { goal: 'mate', n: 2 }, mate3: { goal: 'mate', n: 3 }, tactic: { goal: 'win' } };

function create() {
  return CORE.Stockfish.create({
    jsBytes: fs.readFileSync(path.join(V, 'stockfish-19-lite-single.js')),
    wasmBytes: fs.readFileSync(path.join(V, 'stockfish-19-lite-single.wasm')),
    hashMB: 64,
  });
}

const val = (l) => CORE.lineValue(l);

(async () => {
  const sf = await create();
  const out = [];
  let problems = 0;
  for (const spec of SPECS) {
    const errs = [];
    let fen = spec.fen;
    if (spec.line) {
      const p = new R.Position(R.START_FEN);
      for (const s of spec.line.split(' ')) {
        const m = p.parseSan(s);
        if (!m) { errs.push('line: bad SAN ' + s); break; }
        p.play(m);
      }
      fen = p.fen();
    }
    const v = R.validateFen(fen);
    if (!v.ok) errs.push('fen: ' + v.error);
    const pos = new R.Position(fen);
    const cat = CAT[spec.cat];
    const ucis = [], sans = [];
    const userSteps = Math.ceil(spec.sol.length / 2);
    for (let i = 0; i < spec.sol.length && !errs.length; i++) {
      const isUser = i % 2 === 0;
      let san = spec.sol[i];
      const position = 'fen ' + fen + (ucis.length ? ' moves ' + ucis.join(' ') : '');
      if (isUser) {
        const remaining = userSteps - i / 2;
        const r = await sf.search({ position, multiPV: 3, depth: 22, movetime: 0 });
        const top = r.lines[0];
        const m = pos.parseSan(san);
        if (!m) { errs.push(`step ${i}: illegal ${san}`); break; }
        const uci = R.moveToUci(m);
        const finalMate = cat.goal === 'mate' && remaining === 1;
        if (cat.goal === 'mate') {
          if (finalMate) {
            const c = pos.clone(); c.play(m);
            if (c.status().reason !== 'checkmate') errs.push(`step ${i}: ${san} is not mate`);
          } else {
            if (!top || top.pv[0] !== uci || top.mate !== remaining) errs.push(`step ${i}: engine ${top && top.pv[0]} mate ${top && top.mate}, want ${uci} mate ${remaining}`);
            const second = r.lines[1];
            if (second && second.mate !== undefined && second.mate > 0 && second.mate <= remaining) errs.push(`step ${i}: not unique (${second.pv[0]} mate ${second.mate})`);
          }
        } else {
          if (!top || top.pv[0] !== uci) errs.push(`step ${i}: engine prefers ${top && top.pv[0]} (${top && (top.cp ?? 'M' + top.mate)})`);
          const second = r.lines[1];
          if (top && second && val(top) - val(second) < 150) errs.push(`step ${i}: margin only ${val(top) - val(second)}cp vs ${second.pv[0]}`);
        }
        sans.push(pos.san(m)); ucis.push(uci); pos.play(m);
      } else {
        // opponent reply: given SAN or the engine's best defence (null)
        const r = await sf.search({ position, multiPV: 1, depth: 18 });
        let m;
        if (san) m = pos.parseSan(san);
        else { m = pos.parseUci(r.bestmove); san = m ? pos.san(m) : null; }
        if (!m) { errs.push(`step ${i}: bad reply ${san}`); break; }
        const uci = R.moveToUci(m);
        if (r.bestmove && r.bestmove !== uci) {
          // acceptable only if it does not change the outcome length (checked by the next user step)
          process.stderr.write(`  note ${spec.id} step ${i}: reply ${uci}, engine prefers ${r.bestmove}\n`);
        }
        sans.push(pos.san(m)); ucis.push(uci); pos.play(m);
      }
    }
    if (cat.goal === 'win' && !errs.length) {
      const r = await sf.search({ position: 'fen ' + fen + ' moves ' + ucis.join(' '), multiPV: 1, depth: 16 });
      const mover = new R.Position(fen).side;
      const sideNow = pos.side;
      const v2 = val(r.lines[0]) * (sideNow === mover ? 1 : -1);
      if (v2 < 250) errs.push(`final eval only ${v2}cp for the solver`);
    }
    const ok = !errs.length;
    if (!ok) problems++;
    console.log(`${ok ? 'OK ' : 'BAD'} ${spec.id.padEnd(16)} ${sans.join(' ')}${ok ? '' : '  ← ' + errs.join('; ')}`);
    out.push({
      id: spec.id, cat: spec.cat, title: spec.title, hint: spec.hint, fen, solution: ucis, sans,
      goal: cat.goal, mateIn: cat.n || null, side: new R.Position(fen).side === R.WHITE ? 'w' : 'b',
    });
  }
  if (problems) { console.error(`${problems} puzzle(s) failed verification`); process.exit(1); }
  if (!process.argv.includes('--check')) {
    const outArg = process.argv.find((a) => a.startsWith('--out='));
    const file = outArg ? path.resolve(outArg.slice(6)) : path.join(__dirname, '../../chess-engine-pwa/js/puzzles.js');
    const body = `/* puzzles.js — generated by tools/make-puzzles.js (each puzzle verified with Stockfish 19). */\n` +
      `(function (root) {\n  'use strict';\n  const PUZZLES = ${JSON.stringify(out, null, 1).replace(/\n/g, '\n  ')};\n` +
      `  const CATEGORIES = [\n    { id: 'mate1', label: '1수 메이트' },\n    { id: 'mate2', label: '2수 메이트' },\n    { id: 'mate3', label: '3수 메이트' },\n    { id: 'tactic', label: '전술 (기물 이득)' },\n  ];\n` +
      `  const api = { PUZZLES, CATEGORIES };\n  if (typeof module === 'object' && module.exports) module.exports = api;\n  root.CHESS_PUZZLES = api;\n})(typeof globalThis !== 'undefined' ? globalThis : this);\n`;
    fs.writeFileSync(file, body);
    console.log('wrote', path.relative(process.cwd(), file), out.length, 'puzzles');
  }
  process.exit(0);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
