import { stat, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import * as store from './store.js';
import { assertLiveStorage, expectedStoragePath, liveStorageConfig } from './live_storage.js';
import { assertStorageLaunchAvailable } from './storage_maintenance.js';
import { reconnectForResume } from './storage_reconnect.js';
import { assertDiskHeadroom } from './disk_pressure.js';
import { sessionStoragePaths } from './session_storage.js';
import { openDeviceLog } from './device_files.js';
import { deviceHistory, exclusiveBinding } from './device_history.js';
import { assertNativeIdentity } from './execution_bundle.js';
import { codexRolloutFiles, pickRolloutByUuid } from './codex_rollouts.js';
import { bindCodexLaunchTranscript } from './codex_transcript_binding.js';
import { findClaudeLog } from './claude_transcripts.js';
import { storyReportRows } from './story_reports.js';
import { continuationCodexSessions, isContinuation, localResume, prepareContinuationStorage,
  prepareLocalWorkspace, sessionLogFile, writeResumeContext } from './storage_continuation.js';

export function resumeDependencies(session, project) {
  const paths = sessionStoragePaths(session.id);
  const native = session.tool === 'codex'
    ? continuationCodexSessions(session.id) || process.env.AIOS_CODEX_SESSIONS_DIR || join(homedir(), '.codex/sessions')
    : session.tool === 'claude' ? session.claude_transcript ||
      (!isContinuation(session.id) && join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')) : null;
  return {
    storage: [paths.root, paths.artifacts],
    log: [sessionLogFile(session.id)],
    workspace: [session.worktree_path || project?.path].filter(Boolean),
    repository: [session.worktree_path && !session.execution_checkout && !localResume(session.id)?.workspace && project?.path].filter(Boolean),
    native: [native].filter(Boolean),
  };
}

async function offlineDependencies(session, project) {
  const config = liveStorageConfig();
  if (!config) return {};
  const groups = resumeDependencies(session, project);
  const paths = Object.values(groups).flat();
  for (const path of paths) expectedStoragePath(path, config);
  try { await assertLiveStorage(paths, config); return {}; }
  catch (error) { if (error.code !== 'storage-unavailable') throw error; }
  if (await reconnectForResume(config).catch(() => false)) {
    try { await assertLiveStorage(paths, config); return {}; }
    catch (error) { if (error.code !== 'storage-unavailable') throw error; }
  }
  return Object.fromEntries(Object.entries(groups).map(([group, entries]) =>
    [group, entries.some(path => expectedStoragePath(path, config).startsWith(config.mount + '/'))]));
}

async function hasNativeConversation(session) {
  if (session.execution_history_only) return false;
  if (session.tool === 'codex') {
    const files = await codexRolloutFiles(continuationCodexSessions(session.id));
    if (!session.codex_uuid) {
      await bindCodexLaunchTranscript(session.id, { files });
      session.codex_uuid = store.getSession(session.id)?.codex_uuid;
    }
    const file = pickRolloutByUuid(files, session.codex_uuid);
    if (!file) return false;
    if (!exclusiveBinding(store.db, session)) throw Error('The Codex conversation has conflicting owners.');
    await assertNativeIdentity(file, session.tool, session.codex_uuid);
  } else if (session.tool === 'claude') {
    if (!await findClaudeLog(null, session, { allowHeuristic: false })) return false;
    if (!exclusiveBinding(store.db, session)) throw Error('The Claude conversation has conflicting owners.');
  }
  return true;
}

export async function prepareOperatorResume(session, project, checkCurrent) {
  const sid = session.id;
  const previous = localResume(sid);
  const offline = await offlineDependencies(session, project);
  checkCurrent();
  const needsProject = !session.execution_checkout && !previous?.workspace;
  const missingWorkspace = needsProject && (!project?.path || !offline.workspace && !offline.repository &&
    !await stat(project.path).then(info => info.isDirectory(), error => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    }));
  const imported = session.execution_history_only && session.worktree_path && session.execution_transfer &&
    !session.execution_checkout && !offline.workspace;
  const standalone = !imported && (offline.repository || missingWorkspace) && !offline.workspace && session.worktree_path &&
    await lstat(join(session.worktree_path, '.git')).then(info => info.isDirectory(), e => {
      if (e.code !== 'ENOENT') throw e;
      return false;
    });
  const relocate = !!(offline.workspace || offline.repository || missingWorkspace || session.execution_history_only && !session.execution_checkout);
  const fresh = !!offline.native || session.tool === 'agy' && relocate || !await hasNativeConversation(session);
  checkCurrent();
  if (!relocate && !fresh && !offline.storage && !offline.log) return null;
  assertStorageLaunchAvailable();
  assertDiskHeadroom();
  if (offline.log) await openDeviceLog(sid);
  if (!relocate && !fresh && !offline.storage) return null;
  const device = await prepareContinuationStorage(sid);
  const workspace = imported ? { cwd: session.worktree_path, basis: 'imported files' }
    : standalone ? { cwd: session.worktree_path, basis: 'existing checkout' }
    : relocate ? await prepareLocalWorkspace(session, project, device) : previous?.workspace;
  if (workspace && store.db.prepare('SELECT 1 FROM sessions WHERE id<>? AND worktree_path=?').get(sid, workspace.cwd)) {
    throw Error('The local workspace already belongs to another session.');
  }
  if (relocate) workspace.since = Date.now();
  const original = previous?.original || {
    project_id: session.project_id, tool: session.tool, worktree_path: session.worktree_path, branch: session.branch,
    codex_via_proxy: session.codex_via_proxy, execution_checkout: session.execution_checkout,
  };
  if (!previous?.since) {
    original.codex_uuid = session.codex_uuid || original.codex_uuid || null;
    original.claude_transcript = session.claude_transcript || original.claude_transcript || null;
  }
  const saved = {
    original,
    workspace, storage: !!(offline.storage || previous?.storage),
    privateNative: !!(fresh || isContinuation(sid)),
    since: previous?.since || (fresh ? Date.now() : null),
  };
  if (fresh || relocate) {
    const prior = { ...session, ...original };
    const reports = storyReportRows(prior, 0, Date.now(), 8);
    if (session.codex_uuid && session.codex_uuid !== original.codex_uuid) reports.push(...storyReportRows(session, 0, Date.now(), 8));
    await writeResumeContext(prior, project, {
      messages: store.recentMessagesFor(sid, 60),
      reports, history: await deviceHistory(store.db, prior),
      basis: workspace?.basis,
    });
  }
  checkCurrent();
  return { saved, fresh, relocate };
}
