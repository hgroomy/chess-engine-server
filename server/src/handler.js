// ------------------------------------------------------------------------------------
// HTTP handler — Supabase Edge Function (Deno)
// ------------------------------------------------------------------------------------
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

let enginePromise = null;
let engineError = null;

/**
 * CPU limit of this worker. Supabase's hosted runtime (SB_REGION / SB_EXECUTION_ID are set
 * there) stops a worker at ~2 s of CPU; a plain Deno server has no such limit.
 * ENGINE_WORKER_CPU_MS overrides it (0 = no limit).
 */
function workerCpuLimit() {
  const env = (k) => { try { return Deno.env.get(k); } catch (e) { return undefined; } };
  const set = env('ENGINE_WORKER_CPU_MS');
  if (set !== undefined && set !== '') { const n = Number(set); return n > 0 ? n : Infinity; }
  return env('SB_REGION') || env('SB_EXECUTION_ID') ? CORE.BUDGET.workerCpuMs : Infinity;
}
// One worker = one isolate = one ledger: requests served together share the CPU limit.
const LEDGER = new CORE.CpuLedger(workerCpuLimit());

function getEngine() {
  if (!enginePromise) {
    enginePromise = CORE.Stockfish.create().then(
      (sf) => { engineError = null; LEDGER.charge(sf.timings.cpuMs); return sf; },
      (e) => { engineError = String((e && e.message) || e); enginePromise = null; throw e; },
    );
  }
  return enginePromise;
}

function json(status, obj, extraHeaders) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(extraHeaders || {}) },
  });
}

/** 503 with a retry hint: this worker has no CPU left for the request (a retry gets a fresh one). */
function busy(r) {
  return json(503, { ok: false, busy: true, error: r.error, retryAfterMs: r.retryAfterMs },
    { 'Retry-After': String(Math.max(1, Math.ceil(r.retryAfterMs / 1000))) });
}

const errText = (e) => String((e && e.message) || e).slice(0, 300);

/** Old PWA v3 request shape: { fen, hashes, level, depth, timeMs, multiPV, useBook, allowBook } */
function isLegacy(body) {
  return !body.action && typeof body.fen === 'string' && (body.timeMs !== undefined || body.hashes !== undefined || body.allowBook !== undefined);
}

function legacyLines(lines) {
  return (lines || []).map((l) => ({
    multipv: l.multipv, depth: l.depth, seldepth: l.seldepth,
    score: l.mate !== null ? (l.mate > 0 ? 29000 : -29000) : l.cp, mate: l.mate,
    uci: l.pv, san: [],
  }));
}

async function handle(req) {
  const t0 = performance.now();
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });

  if (req.method === 'GET') {
    const url = new URL(req.url);
    const info = {
      ok: true,
      service: 'chess-engine',
      version: CORE.API_VERSION,
      engine: 'Stockfish ' + CORE.SF_VERSION + ' lite (WASM, server)',
      levels: CORE.LEVELS.map((l) => ({ id: l.id, key: l.key, label: l.label, elo: l.elo, desc: l.desc, kind: l.kind })),
      budget: CORE.BUDGET,
    };
    if (url.searchParams.has('warm')) {
      try {
        const sf = await getEngine();
        info.engineReady = true;
        info.engineName = sf.name;
        info.timings = sf.timings;
        info.searches = sf.searches;
      } catch (e) {
        info.engineReady = false;
        info.engineError = errText(e);
      }
    } else {
      info.engineReady = !!enginePromise && !engineError;
    }
    info.cpu = LEDGER.snapshot();
    info.elapsedMs = Math.round(performance.now() - t0);
    return json(200, info);
  }

  if (req.method !== 'POST') return json(405, { ok: false, error: 'GET 또는 POST만 지원합니다.' });
  LEDGER.charge(CORE.BUDGET.requestCpuMs);

  let body;
  try {
    const text = await req.text();
    if (text.length > 100000) return json(413, { ok: false, error: '요청이 너무 큽니다.' });
    body = text ? JSON.parse(text) : {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('bad body');
  } catch (e) {
    return json(400, { ok: false, error: 'JSON 본문이 올바르지 않습니다.' });
  }

  const legacy = isLegacy(body);
  if (legacy) {
    body = {
      action: body.level ? 'move' : 'analyze',
      fen: body.fen, level: body.level,
      movetime: body.timeMs, multiPV: body.multiPV,
    };
  }
  const action = body.action || (body.level ? 'move' : 'analyze');
  if (!['move', 'analyze', 'evaluate'].includes(action)) return json(400, { ok: false, error: '알 수 없는 action: ' + String(action).slice(0, 20) });

  let sf;
  try {
    sf = await getEngine();
  } catch (e) {
    return json(503, { ok: false, error: '엔진을 불러오지 못했습니다: ' + errText(e) });
  }

  // The request's signal fires when the client goes away: its search stops early.
  const env = { ledger: LEDGER, signal: req.signal || null };
  try {
    let r;
    if (action === 'move') r = await CORE.playMove(sf, body, undefined, env);
    else if (action === 'analyze') r = await CORE.analyze(sf, body, env);
    else r = await CORE.evaluateBatch(sf, body, env);
    if (r.busy) return busy(r);
    if (r.error) return json(r.status || 400, { ok: false, error: r.error });
    const elapsedMs = Math.round(performance.now() - t0);
    if (legacy) {
      return json(200, {
        bestMove: r.data.bestMove, lines: legacyLines(r.data.lines), book: null,
        level: r.data.level || null, engineVersion: 'stockfish-' + CORE.SF_VERSION + '-server', elapsedMs,
      });
    }
    return json(200, { ok: true, ...r.data, engine: sf.name, version: CORE.API_VERSION, elapsedMs });
  } catch (e) {
    if (e && e.aborted) return json(499, { ok: false, error: '요청이 취소되었습니다.' });
    if (sf.broken) enginePromise = null;
    return json(500, { ok: false, error: '엔진 실행 오류: ' + errText(e) });
  }
}

Deno.serve(handle);
