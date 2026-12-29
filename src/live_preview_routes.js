// Keep the viewer outside /api/session/:id/* so automatic worker forwarding
// cannot skip operator verification. Only the publisher instructions use it.
import { join } from 'node:path';
import { ROOT } from './config.js';
import { getSession } from './store.js';
import { isManagedStoragePath } from './live_storage.js';
import { sessionStoragePaths } from './session_storage.js';
import { EXECUTION_NODE, remoteSession } from './execution_identity.js';
import { assertExecutionAvailable, nodeForSession } from './execution_routing.js';
import { proxyNodeRequest } from './execution_transport.js';
import { authorizePreviewViewer } from './execution_pair_authority.js';
import { streamLivePreview } from './live_preview.js';

function currentOwner(sid) {
  const s = getSession(sid);
  if (!s || s.ended_at != null || s.execution_dormant || s.desired_status === 'exited'
      || s.runtime_status !== 'running' || !['working','waiting'].includes(s.status)) return null;
  assertExecutionAvailable(sid);
  return s;
}

export function registerLivePreview({ route, json, workerAuthorized }) {
  const sidPattern = /^s_[\w-]+$/;
  const unavailable = res => json(res, 404, { error: 'Live preview unavailable' });
  route('GET', '/api/session/:id/live-preview', (_req, res, { id }) => {
    const session = sidPattern.test(id) && getSession(id);
    if (!session || remoteSession(session)) return unavailable(res);
    json(res, 200, {
      module: join(ROOT, 'src', 'live_preview.js'),
      usage: 'Import shareLivePreview from this module in your browser script on this device. ' +
        'After checking the dedicated loopback app tab and its event stream, use ' +
        'const view = await shareLivePreview({page, minutes:30}); print view.href and view.expiresAt, then await view.closed. ' +
        'For Chrome DevTools pass {send} instead of {page}, bound to one tab. ' +
        'Keep the process alive. Call await view.close() before closing the browser. ' +
        'Operator only, read-only, up to 120 minutes. Never include secrets in the link.',
    });
  });

  let checking = 0;
  route('POST', '/api/live-preview/:sid/:id', async (req, res, { sid, id }) => {
    if (!sidPattern.test(sid) || !/^[a-f0-9]{12}$/.test(id)) return unavailable(res);
    const controller = EXECUTION_NODE === 'local';
    try {
      if (controller) {
        if (checking >= 4) return json(res, 429, { error: 'Try again in a moment' });
        checking++;
        try { await authorizePreviewViewer(req); } finally { checking--; }
      } else if (!await workerAuthorized(req)) throw Error('Worker authentication required');
    } catch { return json(res, 403, { error: 'Operator access required' }); }
    if (res.destroyed) return;
    try {
      const owner = currentOwner(sid);
      if (!owner || !controller && remoteSession(owner)) return unavailable(res);
      const active = () => {
        try { const now = currentOwner(sid); return !!now && now.execution_node === owner.execution_node; }
        catch { return false; }
      };
      if (remoteSession(owner)) {
        const timer = setInterval(() => { if (!active()) res.destroy(); }, 2000);
        try { await proxyNodeRequest(nodeForSession(owner), req, res, '/api/live-preview/' + sid + '/' + id); }
        finally { clearInterval(timer); }
        return;
      }
      req.resume();
      const { tmp } = sessionStoragePaths(sid);
      if (!await isManagedStoragePath(tmp)) return unavailable(res);
      await streamLivePreview(res, tmp, id, active);
    } catch {
      if (res.destroyed) return;
      if (res.headersSent) return res.end();
      unavailable(res);
    }
  });
}
