// One request reserves independent sessions. Only coding lanes share a Git base.
// A retry reads the original reservations and never starts replacement work.
import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import * as store from './store.js';
import { id as newId } from './util.js';
import { EXECUTION_NODE, migrationError } from './execution_identity.js';
import { executionDeviceList } from './execution_routing.js';
import { executionNode, nodeRequest } from './execution_transport.js';
import { committedLaunchGit } from './execution_bundle.js';
import { executionGit } from './execution_git.js';
import { commitId } from './execution_launch_home.js';
import { defaultBranch } from './worktrees.js';
import { assertLiveStorage } from './live_storage.js';
import { TOOLS } from './session_tools.js';
import { validToolChoice } from './agent_defaults.js';
import { designSettings } from './design_settings.js';
import { designers, designerById, designerFor } from '../web/design-identity.js';

const invalid = message => migrationError(message, 'invalid-studio-run', 400);
export const parallelCodingTools = ['codex','claude','pi'];
function validate(body) {
  const { id, projectId, device, tools, task, piFull, designModel, designEffort, context, includeProject, agentSettings } = body || {};
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw invalid('A unique run ID is required.');
  if (typeof projectId !== 'string' || !/^p_[\w-]+$/.test(projectId)) throw invalid('Choose a project.');
  if (!Array.isArray(tools) || tools.length < 2 || tools.length > parallelCodingTools.length + designers.length ||
      tools.length !== new Set(tools).size || tools.some(t => !parallelCodingTools.includes(t) && !designerById(t))) {
    throw invalid('Choose at least two different supported agents.');
  }
  const code = tools.some(t => parallelCodingTools.includes(t));
  const design = tools.some(designerById);
  if (code && (typeof device !== 'string' || !device)) throw invalid('Choose a device for coding agents.');
  if (typeof task !== 'string' || !task.trim() || task.length > 16000 || task.includes('\0')) throw invalid('Enter a task of up to 16,000 characters.');
  if (code && /^\s*[-!/@]/.test(task)) throw invalid('Start with a task description, not a command or CLI flag.');
  if (design && task.length > 3000) throw invalid('Limit the design brief to 3,000 characters.');
  // Older clients submit one design model. New requests bind every choice
  // to the selected agent and keep permissions out of the model payload.
  if (agentSettings !== undefined) {
    if (!agentSettings || typeof agentSettings !== 'object' || Array.isArray(agentSettings) ||
        Object.keys(agentSettings).length !== tools.length || designModel !== undefined || designEffort !== undefined ||
        tools.some(id => {
          const setting = agentSettings[id];
          return !setting || typeof setting.model !== 'string' || setting.model.length > 200 ||
            !(setting.effort === null || typeof setting.effort === 'string') ||
            Object.keys(setting).some(key => !['model','effort'].includes(key));
        })) throw invalid('Choose model and effort for each selected agent.');
  } else if (design && typeof designModel!=='string') throw invalid('Choose a shared design model.');
  if (tools.includes('pi') && piFull !== true) throw invalid('Pi requires explicit full-tool approval for this run.');
  return { id: id.toLowerCase(), projectId, device:code ? device : EXECUTION_NODE, tools:[...tools], task, piFull:tools.includes('pi'),
    ...(design && {designModel,designEffort,context,includeProject}),
    ...(agentSettings && {agentSettings:Object.fromEntries(tools.map(id=>{
      const {model,effort}=agentSettings[id];
      return [id,{model,effort}];
    }))}) };
}

export async function resolveRunBase(project, device, branch, {
  home = (id, path) => nodeRequest(executionNode(id), path), snapshot = committedLaunchGit,
  git = executionGit, defaultRef = defaultBranch, checkStorage = assertLiveStorage,
} = {}) {
  if (project.launch_node) {
    if (device !== project.launch_node || device === EXECUTION_NODE) throw invalid('Select the registered launch device.');
    const query = branch ? '?' + new URLSearchParams({ branch }) : '';
    const result = await home(device, `/api/execution/launch-home/${project.id}${query}`);
    if (result.projectId !== project.id || !commitId(result.head)) throw invalid('Cannot verify the registered launch commit.');
    return result.head;
  }
  if (project.execution_node && project.execution_node !== EXECUTION_NODE) {
    throw invalid('This remote project needs a registered launch repository before it can run in parallel.');
  }
  await checkStorage(project.path);
  const root = await realpath(project.path);
  const { head } = await snapshot(root);
  if (!commitId(head)) throw invalid('Commit the project before starting a parallel run.');
  // Local worktrees use the normal declared release branch or project default. A controller-to-
  // worker snapshot is HEAD-only: never ship an unrelated checkout instead of the declared branch.
  if (!branch && device !== EXECUTION_NODE) return head;
  const ref = branch || await defaultRef(root);
  const base = (await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}^{commit}`], { timeout: 10000 })).trim();
  if (!commitId(base) || (device !== EXECUTION_NODE && head !== base)) throw invalid('The project HEAD does not match the declared launch branch.');
  return base;
}

function sameProject(a, b) {
  return b && ['id', 'path', 'lifecycle', 'execution_node', 'launch_node'].every(key => a[key] === b[key]);
}

// Dependency seam for isolated tests. Never hold a SQLite lock during network or checkout I/O.
export function studioRuns({ db, getProject, getSession, devices, baseFor, dispatch, checkTools }) {
  db.exec(`CREATE TABLE IF NOT EXISTS studio_runs (
    id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, projectId TEXT NOT NULL, project TEXT NOT NULL,
    device TEXT NOT NULL, base TEXT NOT NULL, createdAt INTEGER NOT NULL, title TEXT NOT NULL, task TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS studio_lanes (
    run TEXT NOT NULL REFERENCES studio_runs(id), position INTEGER NOT NULL, tool TEXT NOT NULL,
    sid TEXT NOT NULL UNIQUE, error TEXT, PRIMARY KEY(run,position), UNIQUE(run,tool)
  );
  CREATE INDEX IF NOT EXISTS studio_recent ON studio_runs(createdAt DESC);`);
  const find = db.prepare('SELECT id,projectId,project,device,base,createdAt,title,fingerprint FROM studio_runs WHERE id=?');
  const pending = db.prepare('SELECT task FROM studio_runs WHERE id=? AND EXISTS (SELECT 1 FROM studio_lanes WHERE run=? AND error IS NOT NULL)');
  const lanes = db.prepare('SELECT tool,sid,error FROM studio_lanes WHERE run=? ORDER BY position');
  const insert = db.prepare('INSERT INTO studio_runs VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING');
  const addLane = db.prepare('INSERT INTO studio_lanes VALUES (?,?,?,?,?)');
  const finish = db.prepare('UPDATE studio_lanes SET error=? WHERE run=? AND sid=?');
  const sessionBase = db.prepare('SELECT base FROM studio_runs r JOIN studio_lanes l ON l.run=r.id WHERE l.sid=?');
  const recent = db.prepare('SELECT id,projectId,project,device,base,createdAt,title FROM studio_runs ORDER BY createdAt DESC, rowid DESC LIMIT 60');
  function view({ fingerprint, task, ...run }, canvases) {
    run.lanes = lanes.all(run.id).map(({tool, sid, error}) => {
      if (sid.startsWith('d_')) {
        const s = canvases?.runSession(sid,run.projectId);
        const owned = s && s.id === sid && designerFor(s.launchEngine)?.id === tool;
        return { tool:'designer', agentId:tool, sessionId:owned ? sid : null,
          error:error || (!owned ? 'Canvas unavailable. Check the original project.' : null),
          ...(owned && { status:s.status, summary:s.summary, category:s.category, revision:s.revision,
            designModel:s.launchModel || (s.launchEngine.endsWith('-astra') ? 'astra' : 'spark'),designEffort:s.launchEffort }) };
      }
      const s = getSession(sid);
      const owned = s && s.project_id === run.projectId && s.tool === tool;
      return { tool, sessionId: owned ? sid : null, error: error || (!owned ? 'Session unavailable. Check the session list before starting another run.' : null),
        ...(owned ? { status: s.status, branch: s.branch || null, device: s.execution_node || run.device, model: s.model || '', summary: String(s.summary || '').slice(0, 360), provider_issue: s.provider_issue || null, revision: s.revision } : {}) };
    });
    return run;
  }
  async function createRun(body, canvases) {
    const request = validate(body);
    const { id, projectId, device, task, tools } = request;
    const hash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const replay = row => {
      if (row.fingerprint !== hash) throw migrationError('This run ID already belongs to a different request.', 'studio-run-conflict');
      return view(row,canvases);
    };
    const existing = find.get(id);
    if (existing) return replay(existing);
    const project = getProject(projectId);
    if (project?.lifecycle !== 'persistent') throw invalid('Select a registered permanent project.');
    const code = tools.filter(t => parallelCodingTools.includes(t));
    const engines = new Map(tools.filter(designerById).map(id => [id, designerById(id).engine]));
    const settings = new Map();
    // Validate the entire batch before reserving or starting any participant.
    // A replay above keeps working even after a provider leaves the catalog.
    for (const id of tools) {
      const choice = request.agentSettings?.[id];
      if (engines.has(id)) {
        settings.set(id, designSettings({engine:engines.get(id),context:request.context,includeProject:request.includeProject,
          ...(choice || {model:request.designModel,effort:request.designEffort})}));
      } else if (choice) {
        if (!validToolChoice(id,choice)) throw invalid('Check the model and effort for '+TOOLS[id].label+'.');
        settings.set(id,choice);
      }
    }
    let base = '';
    if (code.length) {
      const target = devices().find(d => d.id === device);
      if (!target?.online || target.launchable === false) throw invalid('Choose an available execution device.');
      if (checkTools) await checkTools(device, code);
      base = await baseFor(project, device);
      if (!commitId(base)) throw invalid('Cannot verify the shared commit.');
      const concurrent = find.get(id);
      if (concurrent) return replay(concurrent);
    }
    if (!sameProject(project, getProject(projectId))) throw invalid('Launch source changed. Check the project again.');
    if (engines.size) {
      if (!canvases) throw invalid('Design sessions require the controller.');
      canvases.checkBatch([...engines.values()]);
    }
    db.exec('BEGIN IMMEDIATE');
    let claim;
    try {
      claim = insert.run(id, hash, projectId, project.name, device, base, Date.now(), task.trim().split('\n')[0].slice(0, 100), task).changes;
      if (claim) tools.forEach((tool, i) => addLane.run(id, i, tool, engines.has(tool) ? 'd_'+randomUUID() : newId('s'), 'Launch not yet confirmed. Refresh before starting another run.'));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    if (!claim) return replay(find.get(id));
    await Promise.all(lanes.all(id).map(async ({tool, sid}) => {
      let error = null;
      try {
        if (!sameProject(project, getProject(projectId))) throw invalid('Launch source changed.');
        const session = engines.has(tool)
          ? canvases.submit({ action:'open', id:sid.slice(2), projectId, brief:task, ...settings.get(tool) }).session
          : await dispatch(device, { project, tool, task, ...settings.get(tool), autonomy: tool === 'pi' ? 'full' : 'ask', studio: { sid, base } });
        if (session?.id !== sid) throw invalid('Session identity mismatch.');
      } catch {
        // An exception after reservation is not proof of non-delivery. Keep the original link if
        // present, never log or expose a raw transport error, and never auto-retry a launch.
        error = engines.has(tool) ? 'Could not confirm the canvas. Check the design sessions.' :
          getSession(sid) ? 'Launch uncertain. Inspect the original session.' : 'Could not confirm launch. Check the device and project.';
      }
      finish.run(error, id, sid);
    }));
    // Keep a recovery copy only for incomplete reservations. Never auto-start a missing or
    // ambiguous lane after a restart. An operator can recover the original task as a draft.
    db.prepare('UPDATE studio_runs SET task=\'\' WHERE id=? AND NOT EXISTS (SELECT 1 FROM studio_lanes WHERE run=? AND error IS NOT NULL)').run(id, id);
    return view(find.get(id),canvases);
  }
  function recoverTask(id) {
    const row = find.get(id);
    const task = row && pending.get(id, id)?.task;
    if (!task || getProject(row.projectId)?.lifecycle !== 'persistent') throw invalid('There is no recoverable launch draft.');
    return { id, projectId: row.projectId, task };
  }
  return { createRun, recoverTask, listRuns: canvases => recent.all().map(row=>view(row,canvases)),
    getRunBase: sid => sid?.startsWith('d_') ? null : sessionBase.get(sid)?.base || null };
}

const runs = studioRuns({
  db: store.db, getProject: store.getProject, getSession: store.getSession, devices: executionDeviceList,
  async checkTools(device, tools) {
    const { requireTools } = await import('./studio_capabilities.js');
    return requireTools(device, tools);
  },
  async baseFor(project, device) {
    const { deployContract } = await import('./release_monitor.js');
    return resolveRunBase(project, device, deployContract(project.id)?.source_branch);
  },
  async dispatch(device, args) {
    const { launchSettings, queueLaunch } = await import('./sessions.js');
    const launch = { ...args, ...launchSettings(args, args.tool) };
    if (device === EXECUTION_NODE) return queueLaunch(launch);
    const { queueExecutionLaunch } = await import('./execution_nodes.js');
    return queueExecutionLaunch(device, launch);
  },
});
export const { createRun, listRuns, recoverTask } = runs;
// Session-scoped review requests run on the owning worker, not necessarily on the controller.
export function getRunBase(sid) {
  const base = runs.getRunBase(sid);
  if (base) return base;
  const row = store.db.prepare("SELECT payload FROM events WHERE session_id=? AND type='studio-base' ORDER BY ts LIMIT 1").get(sid);
  if (!row) return null;
  const stored = JSON.parse(row.payload)?.base;
  return commitId(stored) ? stored : null;
}
