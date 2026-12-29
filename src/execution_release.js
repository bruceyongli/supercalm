// SuperCalm publishes itself only on its controller. Device-local AIOS_URL
// callers use the same controller admission as browser and Supervisor callers.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT } from './config.js';
import * as store from './store.js';
import { getHelpers } from './project_helpers.js';
import { EXECUTION_NODE, migrationError } from './execution_identity.js';
import { executionNodes } from './execution_transport.js';
import { assertExecutionAvailable } from './execution_routing.js';
import { integrationReadiness, requestSessionIntegration } from './integration_request.js';
import { workerCandidate } from './integration_source.js';
import { releaseWorkflow } from './release_contract.js';

const paths = new Map([
  ['GET release-context', 'context'], ['POST integrate', 'submit'],
  ['POST integration-check', 'check'], ['GET integration-status', 'status'],
]);
const denied = () => migrationError('This device does not own the requested controller session.', 'release_binding', 403);
const ownProject = () => store.getProjectByPath(ROOT)?.id;

// Sent only on the existing authenticated state poll. This is a routing hint,
// never a release grant. The controller checks ownership on every callback.
let advertisedProject;
export const controllerProjectId = () => EXECUTION_NODE === 'local' ? ownProject() : advertisedProject;
export function rememberControllerProject(id) {
  if (EXECUTION_NODE !== 'local' && id !== null) advertisedProject = id;
}

export function selfReleaseWorkflow(id) {
  const ready = integrationReadiness(id);
  return releaseWorkflow({ self_deploy: true, session_id: id, release_blocker: ready.ok ? null : ready.code });
}

// Only surface the failure category and next action. Test output and control
// credentials stay on the controller.
export function nextReleaseAction(row) {
  if (!row) return 'No integration has been submitted for this session.';
  if (row.stage === 'GREEN') return 'Verified. Check the requested behavior on the served build.';
  if (row.stage === 'SUPERSEDED') return 'Check the newer served release. Do not redeploy this candidate.';
  if (row.stage === 'HELD' || row.stage === 'ROLLED_BACK' || ['protected_path','destructive_change','breaker_open'].includes(row.failure_code))
    return 'Preserve this safety decision. Check the audit trail and request only the specific review required.';
  if (row.stage === 'REJECTED')
    return 'Diagnose the recorded failure, fix it, rerun tests and submit a corrected commit. No new routine authorization is needed.';
  return 'The controller is processing this candidate. Monitor this receipt without resubmitting.';
}

async function controllerAction(session, action, integrationId) {
  const id = session.id;
  if (action === 'context') {
    // A worker has no use for the controller's local environment or paths.
    return { ok: true, context: { session_id: id, project_id: session.project_id, self_deploy: true,
      auto_release: false, workflow: selfReleaseWorkflow(id) } };
  }
  if (action === 'status') {
    const row = store.db.prepare('SELECT id,stage,failure_code,source_sha,candidate_sha,updated_at FROM integrations ' +
      'WHERE session_id=? AND project_id=? AND (? IS NULL OR id=?) ORDER BY created_at DESC LIMIT 1')
      .get(id, session.project_id, integrationId, integrationId);
    if (!row && integrationId) throw migrationError('No such integration for this session.', 'unknown_integration', 404);
    return { ok: true, integration: row || null, guidance: nextReleaseAction(row) };
  }
  if (!['check', 'submit'].includes(action)) throw denied();
  assertExecutionAvailable(id);
  return requestSessionIntegration(id, { checkOnly: action === 'check' });
}

async function callback(session, action, integrationId) {
  // Reuse the paired reverse tunnel. Do not take a host, route or token
  // from an incoming request or follow a redirect carrying node credentials.
  const gateway = process.env.AIOS_EXECUTION_MODEL_URL;
  if (!/^http:\/\/127\.0\.0\.1:\d+\/api\/execution\/model$/.test(gateway || '')) {
    throw migrationError('Controller callback is unavailable.', 'controller_offline', 503);
  }
  const token = (await readFile(join(process.env.AIOS_EXECUTION_ROOT, 'control-token'), 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw denied();
  const res = await fetch(new URL('/api/execution/self-release', gateway), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(action === 'submit' ? 180000 : 55000),
    headers: { 'content-type': 'application/json', 'x-aios-node-id': EXECUTION_NODE, 'x-aios-node-token': token },
    body: JSON.stringify({ session: session.id, project: session.project_id, action, integrationId }),
  }).catch(() => { throw migrationError('Controller disconnected. Read integration-status before retrying.', 'controller_offline', 503); });
  const result = await res.json();
  if (!res.ok) throw migrationError(result.error, result.code, res.status);
  return result;
}

function reply(json, res, result) {
  json(res, !result.ok ? result.status || 400 : result.duplicate === false ? 201 : 200, result);
}
function failure(json, res, error) {
  json(res, error.status || 503, { ok: false, code: error.code || 'release_unavailable',
    error: error.status ? error.message : 'Controller integration is unavailable. Check the receipt before retrying.' });
}

export function registerExecutionRelease({ route, json, readJson, workerAuthorized }) {
  route('POST', '/api/execution/integration-source', async (req, res) => {
    try {
      if (!await workerAuthorized(req)) throw denied();
      const body = await readJson(req);
      const source = await workerCandidate(store.getSession(body.session), body);
      if (!Buffer.isBuffer(source)) return json(res, 200, source);
      res.writeHead(200, { 'content-type': 'application/x-git-bundle', 'content-length': source.length, 'cache-control': 'no-store' });
      res.end(source);
    } catch (error) { failure(json, res, error); }
  });
  route('POST', '/api/execution/self-release', async (req, res) => {
    try {
      const node = executionNodes().find(n => n.id === req.headers['x-aios-node-id']);
      if (EXECUTION_NODE !== 'local' || !node || req.headers['x-aios-node-token'] !== node.token) throw denied();
      const body = await readJson(req);
      const session = store.getSession(body.session);
      if (!session || session.execution_node !== node.id || session.project_id !== body.project ||
          !body.project || body.project !== ownProject()) throw denied();
      reply(json, res, await controllerAction(session, body.action, body.integrationId || null));
    } catch (error) { failure(json, res, error); }
  });
}

// Return undefined for normal routing. A false result skips the worker proxy
// and lets the existing controller endpoint handle the request.
export async function routeSelfRelease(req, res, url, id, suffix, json) {
  const action = paths.get(req.method + ' ' + suffix);
  if (!action) return;
  const s = store.getSession(id);
  if (!s?.project_id) return;
  const controller = EXECUTION_NODE === 'local';
  const project = controllerProjectId();
  if (s.project_id !== project && (controller || project !== undefined || !getHelpers(s.project_id).auto_publish)) return;
  if (controller && ['context','submit'].includes(action)) return false;
  try {
    const integrationId = url.searchParams.get('id');
    if (!controller && s.execution_node !== EXECUTION_NODE) throw denied();
    const result = controller ? await controllerAction(s, action, integrationId) : await callback(s, action, integrationId);
    reply(json, res, result);
  } catch (error) { failure(json, res, error); }
  return true;
}
