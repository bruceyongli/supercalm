// Shared controller/worker entry points. Session routes are proxied by execution_nodes to the
// session's current owner. No request accepts a filesystem path, command line or Git revision.
import { route, readBody, json } from './server.js';
import { getProject, getSession } from './store.js';
import { EXECUTION_NODE, migrationError, remoteSession } from './execution_identity.js';
import { executionDeviceList, assertExecutionAvailable } from './execution_routing.js';
import { workerAuthorized } from './execution_worker.js';
import { assertStorageSessionAvailable, assertStorageLaunchAvailable } from './storage_maintenance.js';
import { helperEnabled } from './project_helpers.js';
import { deviceInventory, localInventory } from './studio_capabilities.js';
import { createRun, listRuns, getRunBase, recoverTask } from './studio_runs.js';
import { sessionChanges } from './studio_changes.js';

const invalid = message => migrationError(message, 'studio-request', 400);
const handle = fn => async (req, res, params, url) => {
  try {
    if (EXECUTION_NODE !== 'local' && !await workerAuthorized(req)) throw migrationError('Controller authentication required.', 'execution-auth', 403);
    json(res, 200, await fn(req, params, url));
  } catch (error) {
    const publicCodes = ['studio-request','review-unavailable','invalid-studio-run','studio-run-conflict','agent-unavailable','execution-auth','execution-device-offline'];
    const known = publicCodes.includes(error.code);
    json(res, error.status || 503, { code: known ? error.code : 'studio-unavailable',
      error: known ? error.message : 'Cannot verify the project or device. Check its connection, repository and storage, then retry.' });
  }
};
if (EXECUTION_NODE !== 'local') route('GET', '/api/execution/studio-inventory', handle(localInventory));
if (EXECUTION_NODE === 'local') {
  route('GET', '/api/studio/capabilities', handle(async (_req, _params, url) => {
    const device = url.searchParams.get('device');
    const target = executionDeviceList().find(d => d.id === device);
    if (!target?.online || target.launchable === false) throw invalid('Choose a connected execution device.');
    const project = getProject(url.searchParams.get('project') || '');
    if (project?.lifecycle !== 'persistent') throw invalid('Choose a registered project.');
    const data = await deviceInventory(device);
    const pinned = project.launch_node || (project.execution_node !== EXECUTION_NODE && project.execution_node) || null;
    const mismatch = !!pinned && device !== pinned;
    const parallel = !mismatch && (!project.execution_node || project.execution_node === EXECUTION_NODE || !!project.launch_node);
    return { ...data, projectId: project.id, wiki: helperEnabled(project.id, 'wiki'), pinned, parallel,
      agents: data.agents.map(agent => ({ ...agent, supported: !mismatch && (target.local || ['codex','claude','pi'].includes(agent.id)) })) };
  }));
  route('GET', '/api/studio/runs', handle(() => ({ runs: listRuns() })));
  route('GET', '/api/studio/runs/:id/draft', handle((_req, { id }) => recoverTask(id)));
  route('POST', '/api/studio/runs', handle(async req => {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '') || req.headers['x-aios-studio'] !== '1' ||
        ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) throw invalid('Start a run from Agent Studio.');
    let request;
    try { request = JSON.parse((await readBody(req, 100000)).toString('utf8')); } catch { throw invalid('Check the task and selected agents.'); }
    assertStorageLaunchAvailable();
    return { run: await createRun(request) };
  }));
}
route('GET', '/api/session/:id/changes', handle(async (_req, { id }) => {
  assertExecutionAvailable(id); assertStorageSessionAvailable(id);
  const session = getSession(id);
  if (!session || remoteSession(session)) throw invalid('No local checkout for this session.');
  if (!session.project_id) throw invalid('Register a Git project to review changes.');
  const project = getProject(session.project_id);
  const result = await sessionChanges({ session, project, base: getRunBase(id) });
  assertExecutionAvailable(id); assertStorageSessionAvailable(id);
  const current = getSession(id);
  if (!current || remoteSession(current) || current.execution_dormant || current.project_id !== session.project_id || current.worktree_path !== session.worktree_path || current.branch !== session.branch) throw invalid('The workspace changed. Reload the session.');
  return result;
}));
