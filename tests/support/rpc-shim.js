#!/usr/bin/env node
// Local stand-in for PostgREST's RPC endpoint (tests only).
//   POST /rest/v1/rpc/<fn>  body: {"p_arg": value, ...}
// runs `select public.<fn>(p_arg => $1::type, ...)` as service_role in its own
// transaction and returns the result as JSON — the same contract the chess-online
// Edge Function relies on in Supabase. Requires the `pg` package (PG_MODULE=path).
//   DATABASE_URL=postgres://... SHIM_KEY=... SHIM_PORT=54321 node tests/support/rpc-shim.js
'use strict';
const http = require('http');
const { Pool } = require(process.env.PG_MODULE || 'pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 16 });
const KEY = process.env.SHIM_KEY || 'sb_secret_local';
const PORT = Number(process.env.SHIM_PORT) || 54321;
const sigs = new Map();
let calls = 0;

async function signature(fn) {
  if (sigs.has(fn)) return sigs.get(fn);
  const r = await pool.query(
    `select p.proargnames as names, array(select format_type(t, null) from unnest(p.proargtypes) t) as types
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = $1`, [fn]);
  const sig = r.rows.length === 1 ? { names: r.rows[0].names || [], types: r.rows[0].types } : null;
  sigs.set(fn, sig);
  return sig;
}

http.createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  if (req.method === 'GET' && req.url === '/stats') return send(200, { calls });
  const m = /^\/rest\/v1\/rpc\/([a-z_][a-z0-9_]*)$/.exec(req.url.split('?')[0]);
  if (req.method !== 'POST' || !m) return send(404, { code: 'PGRST000', message: 'not found' });
  if (req.headers.apikey !== KEY) return send(401, { message: 'Invalid API key' });
  if (req.headers.authorization && KEY.startsWith('sb_')) return send(401, { message: 'secret key must not be sent as a bearer token' });
  let raw = '';
  for await (const c of req) raw += c;
  let args;
  try { args = JSON.parse(raw || '{}'); } catch (e) { return send(400, { code: 'PGRST102', message: 'Empty or invalid json' }); }
  const sig = await signature(m[1]).catch(() => null);
  const keys = Object.keys(args).sort();
  if (!sig || keys.join() !== [...sig.names].sort().join()) {
    return send(404, { code: 'PGRST202', message: `Could not find the function public.${m[1]}(${keys.join(', ')}) in the schema cache` });
  }
  calls++;
  const params = sig.names.map((n, i) => {
    const v = args[n];
    if (v === null || v === undefined) return null;
    return sig.types[i] === 'jsonb' || sig.types[i] === 'json' ? JSON.stringify(v) : String(v);
  });
  const call = sig.names.map((n, i) => `${n} => $${i + 1}::${sig.types[i]}`).join(', ');
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('set local role service_role');
    const r = await client.query(`select public.${m[1]}(${call}) as result`, params);
    await client.query('commit');
    send(200, JSON.stringify(r.rows[0].result === undefined ? null : r.rows[0].result));
  } catch (e) {
    await client.query('rollback').catch(() => {});
    send(400, { code: e.code, message: e.message, details: e.detail || null, hint: e.hint || null });
  } finally {
    client.release();
  }
}).listen(PORT, '127.0.0.1', () => console.log('rpc shim listening on', PORT));
