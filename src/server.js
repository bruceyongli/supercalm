import http from 'node:http';
import { repeatedWrite } from './direct_peer.js';
import { compressHttpBody } from './http_compression.js';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { PORT, HOST, WEB_DIR, DATA_DIR, VERSION, releaseChannel, COMMIT_SHA, BOOT_ID, DEFAULT_AUTONOMY, AUTONOMY_LEVELS } from './config.js';
import { designModels } from './design_settings.js';
import { launchDesigners } from './designer_profiles.js';
import { TOOLS, TOOL_IDS } from './session_tools.js';
import { effortsForModel, defaultEffortForModel, toolEffortVocabulary } from './model_efforts.js';
import { bus } from './bus.js';
import * as store from './store.js';
import { now, id } from './util.js';
import { projectSession } from './session_projection.js';
import { flags, setFlags, flagLocks, FLAG_KEYS, FLAG_DEFS } from './flags.js';
import { confinedPath } from './static_path.js';
import { tierOf, queueTier, QUEUE_TIER_ORDER } from './agents/supervisor/engagement.js';
import { bootPayload, createBootState, loadSequentially, trafficAllowed } from './startup.js';
import { prepareProjectDirectory } from './project_init.js';
import { removeProject } from './project_cleanup.js';
import { organizedProjects, organizeProject, projectSessions, mergedProjectNames } from './project_links.js';
import { createWebAssets } from './web_assets.js';
import { executionDeviceList } from './execution_routing.js';
import { sessionLinkBase } from './session_link_base.js';

// A request failure is caught at the request boundary below. An error that escapes that boundary means
// process invariants are unknown; continuing can corrupt lifecycle state. Exit and let the service
// supervisor restart from the durable SQLite/tmux reconciliation path.
let server = null;
let fatalInProgress = false;
function fatal(kind, error) {
  if (fatalInProgress) return;
  fatalInProgress = true;
  console.error(`[aios] fatal ${kind}:`, error?.stack || error);
  process.exitCode = 1;
  const stop = () => process.exit(1);
  if (server?.listening) server.close(stop);
  else queueMicrotask(stop);
  setTimeout(stop, 2000).unref?.();
}
process.on('unhandledRejection', (e) => fatal('unhandledRejection', e));
process.on('uncaughtException', (e) => fatal('uncaughtException', e));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { console.error('[aios] received', sig); process.exit(0); });
process.on('SIGHUP', () => console.error('[aios] received SIGHUP (ignored)'));

// ---------------------------------------------------------------------------
// tiny helpers
// ---------------------------------------------------------------------------
// Compress sizeable text responses when the client accepts it. Matters a lot on relayed
// tailnet links (DERP): /api/state is ~67KB raw vs ~8KB gzipped, xterm.js 283KB vs ~70KB.
// res.req is the native back-reference, so json()'s signature stays (res, code, obj).
const GZIP_MIN = 1024;
function acceptsGzip(res) {
  return /\bgzip\b/.test(res.req?.headers?.['accept-encoding'] || '');
}
export function send(res, code, body, headers = {}) {
  res.writeHead(code, headers);
  res.end(body);
}
function sendCompressed(res, code, body, headers) {
  if (typeof body === 'string') body = Buffer.from(body);
  if (body.length < GZIP_MIN || !acceptsGzip(res)) return send(res, code, body, headers);
  compressHttpBody(body).then(zipped => zipped
    ? send(res, code, zipped, { ...headers, 'content-encoding': 'gzip', vary: 'accept-encoding' })
    : send(res, code, body, { ...headers, vary: 'accept-encoding' }));
}
export function json(res, code, obj) {
  sendCompressed(res, code, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8',
    'cache-control': res.getHeader('cache-control') || 'no-store' });
}
export function readBody(req, limit = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
export async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

// ---------------------------------------------------------------------------
// router
// ---------------------------------------------------------------------------
const routes = [];
let executionRouter = null;
export function setExecutionRouter(handler) { executionRouter = handler; }
export function route(method, path, handler) {
  const keys = [];
  const rx = new RegExp(
    '^' +
      path.replace(/:[A-Za-z0-9_]+/g, (m) => {
        keys.push(m.slice(1));
        return '([^/]+)';
      }) +
      '/?$'
  );
  routes.push({ method, path, rx, keys, handler });
}

const FEATURE_MODULES = [
  './sessions.js',
  './detect.js',
  './spark.js',
  './direct_api.js',
  './push.js',
  './hooks.js',
  './mcp.js',
  './project_graph.js',
  './lessons.js',
  './playbook_api.js',
  './doctrine_api.js',
  './update_check.js',
  './agents/supervisor/project_memory.js',
  './pm_api.js',
  './models_api.js',
  './phone_api.js',
  './snippets.js',
  './tts.js',
  './voice.js',
  './voice_preview.js',
  './voice_report_api.js',
  './records.js',
  './story_api.js',
  './inspector_api.js',
  './authapi.js',
  './usage.js',
  './model_proxy.js',
  './model_scan.js',
  './tool_updates.js',
  './product_health.js',
  './storage_settings_routes.js',
  './integrations.js',
  './publisher.js',
  './deploy_breaker.js',
  './deploy_orchestrator.js',
  './deploy_api.js',
  './release_monitor.js',
  './capability_api.js',
  './slo_api.js',
  './agents/host.js',
  './execution_nodes.js',
  './studio_api.js',
];
export const bootState = createBootState();

// ---------------------------------------------------------------------------
// SSE: dashboard live updates
// ---------------------------------------------------------------------------
const sseClients = new Set();
const perfState = {
  activeRequests: 0,
  totalRequests: 0,
  slowRequests: 0,
  maxRequestMs: 0,
  eventLoopLagMs: 0,
  routes: new Map(),
};
function recordRoutePerformance(routeName, elapsed, status) {
  const key = routeName || 'unmatched';
  const current = perfState.routes.get(key) || { route: key, requests: 0, errors: 0, slow: 0, totalMs: 0, maxMs: 0 };
  current.requests++;
  current.totalMs += elapsed;
  current.maxMs = Math.max(current.maxMs, elapsed);
  if (elapsed >= 1000) current.slow++;
  if (status >= 500) current.errors++;
  perfState.routes.set(key, current);
}
let expectedLoopTick = performance.now() + 1000;
const loopTimer = setInterval(() => {
  const t = performance.now();
  perfState.eventLoopLagMs = Math.max(0, Math.round((t - expectedLoopTick) * 10) / 10);
  expectedLoopTick = t + 1000;
}, 1000);
loopTimer.unref?.();
function sse(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  });
  res.write('retry: 2000\n\n');
  const client = { res };
  sseClients.add(client);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
  const done = () => {
    clearInterval(ping);
    sseClients.delete(client);
  };
  req.on('close', done);
  res.on('error', done); // abrupt client disconnect -> async EPIPE/ECONNRESET; swallow it
}
function broadcast(type, data = {}) {
  const line = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of sseClients) {
    try {
      c.res.write(line);
    } catch {
      sseClients.delete(c);
    }
  }
}
bus.on('changed', () => broadcast('changed'));
bus.on('event', (e) => broadcast('event', e));
bus.on('session-status', (e) => broadcast('session-status', e));
bus.on('designer-status', (e) => broadcast('designer-status', e));

// ---------------------------------------------------------------------------
// state snapshot
// ---------------------------------------------------------------------------
let _touchCache = { at: 0, map: new Map() };
function launchTools() {
  return TOOL_IDS.map((id) => ({
    id,
    label: TOOLS[id].label,
    color: TOOLS[id].color,
    model: TOOLS[id].model,
    modelLabel: TOOLS[id].modelLabel,
    models: (TOOLS[id].models || []).map(model => ({ ...model, efforts: effortsForModel(id, model.id), defaultEffort: defaultEffortForModel(id, model.id) })),
    efforts: toolEffortVocabulary(id),
    defaultEffort: TOOLS[id].defaultEffort,
    fastMode: !!TOOLS[id].fastMode,
    orchestrations: TOOLS[id].orchestrations || [],
    defaultOrchestration: TOOLS[id].defaultOrchestration ?? null,
  }));
}
export function buildState() {
  const projects = store.listProjects();
  const sessions = store.listSessions();
  const byId = new Map(projects.map((p) => [p.id, p]));
  // Engagement tier per session (attention governor): newest operator touch (message or launch),
  // grouped query cached ~10s — buildState runs per poll tick.
  if (Date.now() - _touchCache.at > 10_000) _touchCache = { at: Date.now(), map: store.lastOperatorTouchBySession() };
  const touch = _touchCache.map;
  const decorate = (s) => {
    const tier = tierOf({ lastTouch: Math.max(touch.get(s.id) || 0, Number(s.started_at) || 0) });
    return {
      ...projectSession(s, { project: s.project_id ? byId.get(s.project_id) || null : null }),
      tier,
    };
  };
  const all = sessions.map(decorate);
  // the "needs you" queue: waiting AND not LLM-judged as still-working. Tiered by engagement
  // (blocking > fresh > stale) so an abandoned session's asks can't crowd out live work.
  const queue = all
    .filter((s) => s.status === 'waiting' && s.category !== 'working' && !s.parked && !s.degraded) // parked = byte-still 6h+ (A3); degraded = retryable API wall, needs time not you (A8)
    .map((s) => ({ ...s, queueTier: queueTier({ tier: s.tier, category: s.category }) }))
    .sort((a, b) => (QUEUE_TIER_ORDER[a.queueTier] ?? 1) - (QUEUE_TIER_ORDER[b.queueTier] ?? 1));
  return {
    ok: true,
    time: now(),
    version: VERSION,
    commit: COMMIT_SHA,
    tools: launchTools().filter(tool => tool.id !== 'pi'), // the legacy dashboard lacks explicit Pi consent
    defaults: { autonomy: DEFAULT_AUTONOMY },
    autonomyLevels: AUTONOMY_LEVELS,
    flags: flags(),
    projects,
    mergedProjectNames: mergedProjectNames(),
    executionDevices: executionDeviceList(),
    sessions: all,
    queue,
    counts: {
      waiting: queue.filter((s) => s.queueTier !== 'stale' && s.provider_issue?.phase !== 'blocked').length,
      blocked: all.filter((s) => s.status === 'waiting' && s.provider_issue?.phase === 'blocked').length,
      stale: queue.filter((s) => s.queueTier === 'stale').length,
      working: all.filter((s) => s.status === 'working').length,
      live: all.filter((s) => ['starting', 'working', 'waiting'].includes(s.status)).length,
    },
  };
}

// ---------------------------------------------------------------------------
// core routes (more are registered by feature modules)
// ---------------------------------------------------------------------------
route('GET', '/healthz', (req, res) => json(res, 200, bootPayload(bootState, {
  ok: true,
  service: 'aios',
  version: VERSION,
  commit: COMMIT_SHA,
  boot: BOOT_ID,
  time: now(),
})));
route('GET', '/readyz', (req, res) => json(res, bootState.ready ? 200 : 503, bootPayload(bootState, {
  ok: !!bootState.ready,
  service: 'aios',
  version: VERSION,
  commit: COMMIT_SHA,
  boot: BOOT_ID,
  time: now(),
})));
route('GET', '/api/performance', (req, res) => json(res, 200, {
  ok: true,
  activeRequests: Math.max(0, perfState.activeRequests - 1),
  totalRequests: perfState.totalRequests,
  slowRequests: perfState.slowRequests,
  maxRequestMs: perfState.maxRequestMs,
  eventLoopLagMs: perfState.eventLoopLagMs,
  // Do not report this inspection request as work that was already active before the snapshot.
  routes: [...perfState.routes.values()]
    .map((row) => ({
      ...row,
      averageMs: row.requests ? Math.round((row.totalMs / row.requests) * 10) / 10 : 0,
      totalMs: Math.round(row.totalMs),
      maxMs: Math.round(row.maxMs),
    }))
    .sort((a, b) => b.totalMs - a.totalMs || a.route.localeCompare(b.route)),
  sseClients: sseClients.size,
  time: now(),
}));
route('GET', '/api/state', (req, res) => json(res, 200, buildState()));
route('GET', '/api/session-link-base', async (req, res) => json(res, 200, {base:await sessionLinkBase(PORT)}));
// The launcher needs projects + model choices, not the complete session/queue snapshot. Keeping this
// projection small lets the shell prefetch it without putting /api/state on the click path.
route('GET', '/api/launch-options', (req, res) => json(res, 200, {
  ok: true,
  executionDevices: executionDeviceList(),
  projects: organizedProjects(),
  tools: launchTools(),
  designers: launchDesigners(store.db), designModels: designModels(),
  defaults: { autonomy: DEFAULT_AUTONOMY },
  autonomyLevels: AUTONOMY_LEVELS,
}));
// Release version (single source: package.json, read at boot). no-store so the new-version toast
// (web/version-badge.js) always sees the live value rather than a heuristically-cached response.
route('GET', '/api/version', (req, res) => { res.setHeader('cache-control', 'no-store'); json(res, 200, { version: VERSION, channel: releaseChannel(), commit: COMMIT_SHA }); });

// Feature-flag kill-switches (launch-path features default OFF). GET reports effective flags + which
// are env-locked; POST persists a patch to data/feature_flags.json (env overrides still win on read).
route('GET', '/api/flags', (req, res) => json(res, 200, { ok: true, flags: flags(), locks: flagLocks(), defs: FLAG_DEFS }));
route('POST', '/api/flags', async (req, res) => {
  const b = await readJson(req).catch(() => ({}));
  const patch = {};
  for (const k of FLAG_KEYS) if (k in b) patch[k] = b[k] === true || b[k] === 1 || b[k] === '1';
  json(res, 200, { ok: true, flags: setFlags(patch), locks: flagLocks() });
});
route('GET', '/api/events', (req, res) => sse(req, res));

route('GET', '/api/projects', (req, res) => json(res, 200, store.listProjects()));
route('GET', '/api/projects/:id/sessions', (req, res, { id: pid }) => {
  const result = projectSessions(pid);
  json(res, result ? 200 : 404, result || { error: 'Project no longer listed. Reopen its project menu.' });
});
route('POST', '/api/projects/:id/organize', async (req, res, { id: pid }) => {
  try {
    const body = await readJson(req);
    const result = organizeProject(pid, body);
    if (result.ok) {
      broadcast('project-organization');
      bus.emit('changed');
    }
    json(res, 200, result);
  } catch (error) {
    json(res, error.status || 400, { error: error.message });
  }
});
route('POST', '/api/projects', async (req, res) => {
  const b = await readJson(req);
  const name = String(b.name || '').trim();
  if (!name || !String(b.path || '').trim()) return json(res, 400, { error: 'name and path are required' });
  let prepared;
  try {
    prepared = await prepareProjectDirectory(b.path);
  } catch (error) {
    return json(res, 400, { error: String(error.message || error), code: error.code || 'project-create-failed' });
  }
  const path = prepared.path;
  const existing = store.getProjectByPath(path);
  if (existing) return json(res, 200, { ...existing, ...prepared });
  const p = store.createProject({ id: id('p'), name, path, created_directory: prepared.createdDirectory });
  bus.emit('changed');
  json(res, 201, { ...p, ...prepared });
});
route('DELETE', '/api/projects/:id', async (req, res, { id: pid }) => {
  const b = await readJson(req).catch(() => ({}));
  try {
    const result = await removeProject(pid, {
      deleteFolder: b.delete_folder === true,
      confirmPath: b.confirm_path || '',
    });
    bus.emit('changed');
    json(res, 200, result);
  } catch (error) {
    json(res, Number(error.status) || 400, { error: String(error.message || error), code: error.code || 'project-delete-failed' });
  }
});

// ---------------------------------------------------------------------------
// static files
// ---------------------------------------------------------------------------
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
};
const webAssets = createWebAssets({ webDir: WEB_DIR, cacheDir: join(DATA_DIR, 'web-assets') });
async function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p.startsWith('/assets/')) {
    const asset = await webAssets.get(p);
    if (!asset) return send(res, 404, 'This application build is no longer available. Reload the app.', { 'cache-control': 'no-store' });
    return sendCompressed(res, 200, asset.body, { ...asset.headers, 'content-type': TYPES[asset.ext] || 'application/octet-stream' });
  }
  // The single-shell SPA is the sole implementation for every desktop app route. Historical *.html
  // bookmarks map to the same shell; router.js accepts those aliases and canonicalizes the URL in place.
  // desktop.html remains the deliberately separate classic dashboard selected by ?classic=1.
  if (p === '/') {
    p = url.searchParams.get('classic') === '1' ? '/index.html' : '/app.html';
  }
  if (p === '/studio' || /^\/(?:session|records|decisions|usage|health|settings|projects)(?:\.html)?$/.test(p)) p = '/app.html';
  if (p === '/app') p = '/app.html';
  // Standalone pages NOT part of the SPA shell:
  if (p === '/auth') p = '/auth.html';
  if (p === '/phone') p = '/phone.html';
  if (p === '/onboarding') p = '/onboarding.html';
  if (p === '/desktop') p = '/desktop.html'; // pre-redesign dashboard, direct access
  // Design-review artifacts (side-by-side PNGs) — served read-only from the gitignored data dir so the
  // visual-parity grid is openable at a tailnet URL (/aios/review) without committing binaries to the repo.
  if (p === '/review' || p === '/review/') {
    let files = [];
    try { files = (await readdir(join(DATA_DIR, 'design-review'))).filter((f) => f.endsWith('.png')); } catch {}
    files.sort((a, b) => (a.startsWith('SIDE') ? 0 : 1) - (b.startsWith('SIDE') ? 0 : 1) || a.localeCompare(b));
    const html = `<!doctype html><meta charset="utf-8"><title>Design review</title><body style="background:#0a0e14;color:#e9eef5;font-family:system-ui,sans-serif;margin:0;padding:24px">`
      + `<h1 style="font-size:20px">Design review — side-by-side (v${VERSION})</h1>`
      + `<p style="color:#8a95a5;font-size:13px">Design (prototype renders) vs live production, per surface. Usage is a documented superset — flagged, not signed off.</p>`
      + files.map((f) => `<h3 style="font-size:14px;color:#79b8ff;margin:22px 0 6px">${f}</h3><img src="review/${encodeURIComponent(f)}" style="max-width:100%;border:1px solid #232c38;border-radius:8px;display:block">`).join('')
      + `</body>`;
    return send(res, 200, html, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  }
  if (p.startsWith('/review/')) {
    const rf = confinedPath(join(DATA_DIR, 'design-review'), p.slice('/review'.length) || '/');
    if (!rf) return send(res, 403, 'forbidden');
    try {
      return send(res, 200, await readFile(rf), { 'content-type': TYPES[extname(rf)] || 'application/octet-stream', 'cache-control': 'no-store' });
    } catch { return send(res, 404, 'not found'); }
  }
  const file = confinedPath(WEB_DIR, p);
  if (!file) return send(res, 403, 'forbidden');
  try {
    let data = await readFile(file);
    const ext = extname(file);
    if (ext === '.html') {
      try { data = Buffer.from(await webAssets.html(data.toString('utf8'))); }
      catch (error) { console.warn('[aios] asset cache unavailable:', error.code || error.message); }
    }
    // App code (html/js/css/manifest, excluding vendored libs) must revalidate so a
    // deploy reaches phones on the next reload — without this, no cache headers were
    // sent and Safari heuristically cached stale JS (e.g. an old voicemode.js). Vendored
    // libs + icons/fonts are immutable enough to cache for a day.
    const appCode = p.startsWith('/vendor/omni/') || !p.startsWith('/vendor/') && /\.(html|mjs|js|css|webmanifest)$/.test(file);
    // App code: no-store so a deploy always reaches the client on the next load. (no-cache only
    // means "revalidate", which iOS Safari / a Home-Screen PWA don't reliably honor on a soft
    // refresh → stale JS.) Omni's paired release package is also no-store;
    // unrelated vendored libs + icons stay cacheable.
    const textLike = /\.(html|mjs|js|css|webmanifest|svg|json|map)$/.test(file);
    (textLike ? sendCompressed : send)(res, 200, data, {
      'content-type': TYPES[ext] || 'application/octet-stream',
      'cache-control': appCode ? 'no-store' : 'max-age=86400',
    });
  } catch {
    send(res, 404, 'not found');
  }
}

// ---------------------------------------------------------------------------
// dispatch
// ---------------------------------------------------------------------------
server = http.createServer(async (req, res) => {
  const requestStarted = performance.now();
  let requestRoute = `${req.method} static`;
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  // Supercalm is reachable directly on :8793 AND under a /aios path on 443 (Tailscale Serve
  // --set-path=/aios). Strip the optional /aios prefix so routing + static serving are
  // identical either way. (The frontend uses <base href="/aios/"> + relative URLs, so even
  // direct :8793 requests arrive prefixed — and a 443 path-proxy already strips it once.)
  url.pathname = url.pathname.replace(/^\/aios(?=\/|$)/, '') || '/';
  if (!trafficAllowed(url.pathname, bootState)) {
    res.setHeader('retry-after', '1');
    return json(res, 503, bootPayload(bootState, {
      ok: false,
      error: bootState.phase === 'failed' ? 'service startup failed' : 'service starting',
    }));
  }
  // Permanent EventSource connections are transport, not request work. Excluding both shared events
  // and per-session terminal bytes keeps active/slow/max latency useful instead of measuring how long
  // a browser tab happened to stay open. Bounded SSE responses are also omitted from latency at settle.
  const persistentStream = url.pathname === '/api/events' || url.pathname.startsWith('/api/live-preview/')
    || /^\/api\/session\/[^/]+\/(?:stream|story\/updates)$/.test(url.pathname);
  if (!persistentStream) {
    perfState.activeRequests++;
    perfState.totalRequests++;
    let requestSettled = false;
    const settleRequest = (finished) => {
      if (requestSettled) return;
      requestSettled = true;
      const elapsed = performance.now() - requestStarted;
      perfState.activeRequests = Math.max(0, perfState.activeRequests - 1);
      const streamingResponse = String(res.getHeader('content-type') || '').toLowerCase().includes('text/event-stream');
      if (streamingResponse) return;
      recordRoutePerformance(requestRoute, elapsed, Number(res.statusCode) || 0);
      perfState.maxRequestMs = Math.max(perfState.maxRequestMs, Math.round(elapsed));
      if (elapsed >= 1000) perfState.slowRequests++;
      if (elapsed >= 1000) console.warn(`[aios] slow request ${req.method} ${url.pathname} ${finished ? res.statusCode : 'aborted'} ${Math.round(elapsed)}ms`);
    };
    res.once('finish', () => settleRequest(true));
    res.once('close', () => settleRequest(false));
  }
  try {
    if (repeatedWrite(req)) return json(res, 409, { error: 'Previous write outcome unknown. Check the receipt.' });
    if (executionRouter && await executionRouter(req, res, url)) return;
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.rx);
      if (!m) continue;
      requestRoute = `${r.method} ${r.path}`;
      const params = {};
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      return await r.handler(req, res, params, url);
    }
    if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res, url);
    requestRoute = `${req.method} unmatched`;
    return json(res, 404, { error: 'not found' });
  } catch (err) {
    console.error('[aios] handler error', req.method, url.pathname, err);
    if (!res.headersSent) json(res, err?.code === 'session-health-unavailable' ? 503 : 500, { error: String(err?.message || err) });
    else res.end();
  }
});

// Feature modules still register routes through this module, but they now load in one declared order.
// The listener is intentionally allowed to expose /healthz while this runs; every other route is gated
// above until featureReady resolves. A failed import therefore cannot leave a partial app reporting ready.
export const featureReady = loadSequentially(FEATURE_MODULES, { state: bootState });
featureReady.catch((e) => {
  console.error(`[aios] startup failed in ${bootState.failed?.module || 'unknown feature'}:`, e?.stack || e);
  if (!process.env.AIOS_NO_LISTEN) {
    process.exitCode = 1;
    server.close(() => process.exit(1));
    setTimeout(() => process.exit(1), 2000).unref?.();
  }
});

// Tailscale Serve pools keep-alive connections to this backend. Node's default
// keepAliveTimeout (5s) FINs those idle pooled connections constantly; Serve's side
// lingers half-closed (CLOSE_WAIT piling up inside tailscaled, observed 100+), which
// can starve tailscaled of fds — symptom: established SSE streams keep updating but
// NEW page loads through the tailnet hang. Outlive Serve's idle pool (90s) instead.
server.keepAliveTimeout = 120_000;
server.headersTimeout = 125_000; // must exceed keepAliveTimeout
// SSH-authenticated worker imports have their own transfer deadline and disk reserve.
if (process.env.AIOS_EXECUTION_NODE) server.requestTimeout = 0;

server.on('error', (e) => {
  console.error('[aios] server error:', e.message);
  if (e.code === 'EADDRINUSE') process.exit(1); // fatal: let the supervisor restart
});
// AIOS_NO_LISTEN lets a unit test import a module whose transitive imports reach server.js (e.g.
// detect.js → sessions.js → server.js) WITHOUT binding the port — otherwise the import races the live
// service for 8793 and the test process dies on EADDRINUSE. Production never sets it.
if (!process.env.AIOS_NO_LISTEN) {
  server.listen(PORT, HOST, () => {
    console.log(`[aios] listening on http://${HOST}:${PORT}`);
  });
}
