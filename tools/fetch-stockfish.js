#!/usr/bin/env node
/*
 * fetch-stockfish.js — download the Stockfish 19 lite (single-threaded) WASM build used by
 * the server into tools/vendor/stockfish/, verifying the same SHA-256 pins as the function.
 * Only needed for local tests and tools (the deployed function downloads it by itself).
 *
 *   node tools/fetch-stockfish.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VERSION = '19.0.2';
const FILES = [
  { name: 'stockfish-19-lite-single.js', sha256: '2ecba87750dc4dbd47085c1975610980f0cedba87ebab2e47a91f43ba5c3404c' },
  { name: 'stockfish-19-lite-single.wasm', sha256: 'ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de' },
];
const SOURCES = [
  `https://github.com/nmrugg/stockfish.js/releases/download/v${VERSION}/`,
  `https://cdn.jsdelivr.net/npm/stockfish@${VERSION}/bin/`,
  `https://unpkg.com/stockfish@${VERSION}/bin/`,
];
const dir = path.join(__dirname, 'vendor', 'stockfish');

(async () => {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of FILES) {
    const dest = path.join(dir, f.name);
    if (fs.existsSync(dest) && crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex') === f.sha256) {
      console.log('ok (cached)', f.name);
      continue;
    }
    let done = false;
    for (const base of SOURCES) {
      try {
        const res = await fetch(base + f.name, { redirect: 'follow' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const buf = Buffer.from(await res.arrayBuffer());
        const hash = crypto.createHash('sha256').update(buf).digest('hex');
        if (hash !== f.sha256) throw new Error('checksum mismatch');
        fs.writeFileSync(dest, buf);
        console.log('downloaded', f.name, buf.length, 'bytes from', base);
        done = true;
        break;
      } catch (e) {
        console.warn('  ', base + f.name, '→', e.message);
      }
    }
    if (!done) { console.error('could not download', f.name); process.exit(1); }
  }
  console.log('Stockfish', VERSION, 'is in', path.relative(process.cwd(), dir) || dir);
})();
