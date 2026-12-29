// Keep the viewer outside /api/session/:id/* so automatic worker forwarding
// cannot skip operator verification. Only the publisher instructions use it.
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { ROOT } from './config.js';
import { getSession } from './store.js';
import { isManagedStoragePath } from './live_storage.js';
import { sessionStoragePaths } from './session_storage.js';
import { EXECUTION_NODE, remoteSession } from './execution_identity.js';
import { assertExecutionAvailable, nodeForSession } from './execution_routing.js';
import { proxyNodeRequest } from './execution_transport.js';
import { authorizePreviewViewer } from './execution_pair_authority.js';
import { streamLivePreview } from './live_preview.js';
import { appPath, serveLiveApp } from './live_app.js';

function currentOwner(sid) {
  const s = getSession(sid);
  if (!s || s.ended_at != null || s.execution_dormant || s.desired_status === 'exited'
      || s.runtime_status !== 'running' || !['working','waiting'].includes(s.status)) return null;
  assertExecutionAvailable(sid);
  return s;
}

function viewerIdentity(req) {
  return JSON.stringify([req.socket.remoteAddress, req.headers.host, req.headers['tailscale-user-login'],
    req.headers['x-forwarded-for'], req.headers['x-forwarded-host'], req.headers['x-forwarded-proto']]);
}

function sandbox(res, source) {
  // Delivered on every document, including nested frames and direct navigation.
  // The app has an opaque origin and cannot read the controller's cookies or API.
  res.setHeader('content-security-policy', [
    "sandbox allow-scripts", "default-src 'none'", "form-action 'none'", 'base-uri ' + source,
    "script-src 'unsafe-inline' blob: " + source, "style-src 'unsafe-inline' " + source,
    'connect-src ' + source, 'frame-src blob: ' + source, 'font-src data: ' + source,
    'img-src data: blob: ' + source, 'media-src data: blob: ' + source,
  ].join('; '));
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('access-control-allow-origin', 'null');
  res.setHeader('cache-control', 'private, no-store');
}

export function registerLivePreview({ route, json, workerAuthorized, viewerAuthority }) {
  const sidPattern = /^s_[\w-]+$/;
  const unavailable = res => json(res, 404, { error: 'Live preview unavailable' });
  route('GET', '/api/session/:id/live-preview', (_req, res, { id }) => {
    const session = sidPattern.test(id) && getSession(id);
    if (!session || remoteSession(session)) return unavailable(res);
    json(res, 200, {
      module: join(ROOT, 'src', 'live_preview.js'),
      cli: join(ROOT, 'bin', 'share-app.mjs'),
      usage: 'For interactive apps run node <cli> http://127.0.0.1:PORT/path or import shareLiveApp({url, minutes:120}). ' +
        'Share only a dedicated app. Its GET routes, assets and event streams are available to the operator. ' +
        'For a view-only image stream use shareLivePreview({page}) or {send} for a dedicated browser tab. ' +
        'Print view.href and view.expiresAt, keep the app and publisher alive until view.closed. Call view.close() to stop. ' +
        'Never put credentials in the link.',
    });
  });

  let checking = 0;
  // A fresh, random resource scope is bound to one authenticated viewer's
  // open control stream. It is never part of the link shared in Story.
  const scopes = new Map();
  const handle = async (req, res, { sid, id, scope }, url) => {
    if (!sidPattern.test(sid) || !/^[a-f0-9]{12}$/.test(id)) return unavailable(res);
    const controller = EXECUTION_NODE === 'local';
    const root = '/api/live-preview/' + sid + '/' + id;
    const asset = req.method === 'GET';
    let path, mount, grant;
    try {
      if (asset) {
        const base = root + '/app/' + scope;
        if (!/^[a-f0-9]{48}$/.test(scope) || !url.pathname.startsWith(base + '/')) return unavailable(res);
        mount = '/aios' + base + '/';
        path = appPath(url.pathname.slice(base.length) + url.search);
      }
      if (!controller) {
        if (!await workerAuthorized(req)) throw Error('Worker authentication required');
      } else if (asset) {
        grant = scopes.get(scope);
        if (!grant || grant.root !== root || grant.peer !== viewerIdentity(req) || req.headers['tailscale-funnel-request']
            || req.headers['x-aios-node-token'] || grant.signal.aborted) throw Error('Expired viewer');
        sandbox(res, grant.origin + mount);
      } else {
        if (checking >= 4) return json(res, 429, { error: 'Try again in a moment' });
        checking++;
        try { await authorizePreviewViewer(req, viewerAuthority); } finally { checking--; }
      }
    } catch { return json(res, 403, { error: 'Operator access required' }); }
    if (res.destroyed) return;
    let timer;
    try {
      const owner = currentOwner(sid);
      if (!owner || !controller && remoteSession(owner) || grant && grant.node !== owner.execution_node) return unavailable(res);
      const active = () => {
        try { const now = currentOwner(sid); return !!now && now.execution_node === owner.execution_node; }
        catch { return false; }
      };
      if (controller && !asset) {
        const key = randomBytes(24).toString('hex'), life = new AbortController();
        scopes.set(key, {root, node:owner.execution_node, signal:life.signal, peer:viewerIdentity(req), origin:req.headers.origin});
        res.setHeader('x-aios-preview-scope', key);
        res.once('close', () => { scopes.delete(key); life.abort(); });
      } else if (grant) {
        const close = () => res.destroy();
        grant.signal.addEventListener('abort', close, { once:true });
        res.once('close', () => grant.signal.removeEventListener('abort', close));
      }
      timer = setInterval(() => { if (!active()) res.destroy(); }, 2000);
      if (remoteSession(owner)) {
        await proxyNodeRequest(nodeForSession(owner), req, res, asset ? url.pathname + url.search : root);
        return;
      }
      req.resume();
      const { tmp } = sessionStoragePaths(sid);
      if (!await isManagedStoragePath(tmp)) return unavailable(res);
      const gzip = /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
      if (await serveLiveApp(res, tmp, id, {path, mount, gzip, active})) return;
      await streamLivePreview(res, tmp, id, active);
    } catch {
      if (res.destroyed) return;
      if (res.headersSent) return asset ? res.destroy() : res.end();
      unavailable(res);
    } finally { clearInterval(timer); }
  };
  route('GET', '/api/live-preview/:sid/:id/app/:scope/.*', handle);
  route('POST', '/api/live-preview/:sid/:id', handle);
}
