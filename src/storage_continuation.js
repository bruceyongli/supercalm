import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, stat, realpath, writeFile, lstat, mkdtemp, rename, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR, LOG_DIR } from './config.js';
import { initializeExecutionNative } from './execution_native.js';
import { expectedStoragePath, liveStorageConfig } from './live_storage.js';
import { deviceDir, deviceSid, existingDeviceLog } from './device_files.js';

const exec = promisify(execFile);
const base = join(DATA_DIR, 'local-continuations');
let resumeStorage;
export function bindResumeStorage(db) {
  resumeStorage = db.prepare('SELECT local_resume FROM sessions WHERE id=? AND local_resume IS NOT NULL');
}
export const legacyContinuation = sid => /^s_local_[A-Za-z0-9_-]+$/.test(sid);
export const localRoot = sid => join(base, deviceSid(sid));
export function localResume(sid) {
  if (!sid || !resumeStorage) return null;
  const row = resumeStorage.get(sid);
  return row ? JSON.parse(row.local_resume) : null;
}
export const isContinuation = sid => legacyContinuation(sid) || !!localResume(sid)?.privateNative;
export function continuationRoot(sid) {
  if (legacyContinuation(sid) || localResume(sid)?.storage) return localRoot(sid);
  if (!resumeStorage && sid && sid === process.env.AIOS_SESSION_ID && process.env.AIOS_SESSION_STORAGE === join(localRoot(sid), 'scratch')) return localRoot(sid);
  return null;
}
export const sessionArtifactRoot = sid => continuationRoot(sid) ? join(base, sid, 'artifacts') : join(DATA_DIR, 'session-artifacts', sid);
export const originalSessionLog = sid => legacyContinuation(sid) ? join(base, sid, 'terminal.log') : join(LOG_DIR, sid + '.log');
export const sessionLogFile = sid => existingDeviceLog(sid) || originalSessionLog(sid);
export const continuationCodexSessions = sid => isContinuation(sid) ? join(localRoot(sid), 'native/codex/sessions') : undefined;
export function continuationNativeEnv(sid, tool, privateNative = isContinuation(sid)) {
  if (!privateNative) return {};
  const root = localRoot(sid);
  if (tool === 'claude') return { CLAUDE_CONFIG_DIR: join(root, 'native/claude') };
  if (tool === 'codex') return { CODEX_HOME: join(root, 'native/codex') };
  return {};
}

export async function prepareContinuationStorage(id) {
  const root = localRoot(id);
  const config = liveStorageConfig();
  if (expectedStoragePath(root, config) !== root) throw Error('The local continuation directory resolves to remote storage');
  // Verify one component at a time before creating any files beneath it.
  const data = await realpath(DATA_DIR), device = (await stat(data)).dev;
  for (const dir of [base, root, join(root, 'native'), join(root, 'native/codex'), join(root, 'native/claude'),
    join(root, 'artifacts'), join(root, 'scratch'), join(root, 'scratch/tmp')]) {
    await mkdir(dir, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
    if (!(await lstat(dir)).isDirectory() || (await stat(dir)).dev !== device) throw Error('Continuation storage must be a local directory');
  }
  await initializeExecutionNative(root);
  return device;
}
async function recoveredWorkspace(source, device) {
  const dir = await deviceDir(['recovered-workspaces', source.id], false).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!dir || !source.branch) return null;
  const cwd = join(dir, 'workspace');
  const info = await lstat(cwd).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (!info) return null;
  if (!info.isDirectory() || info.dev !== device || !(await lstat(join(cwd, '.git'))).isDirectory()) throw Error('Invalid recovered workspace');
  const verification = join(dir, 'verification');
  if (!(await lstat(verification)).isFile()) throw Error('Invalid workspace export receipt');
  const receipt = await readFile(verification, 'utf8');
  if (!/^EXPORTED \d+ \d+ [a-f0-9]{64} [a-f0-9]{64}\s*$/.test(receipt)) throw Error('Missing workspace export receipt');
  const branch = await exec('git', ['-C', cwd, 'branch', '--show-current'], { timeout: 3000 });
  if (branch.stdout.trim() !== source.branch) throw Error('The recovered workspace belongs to a different branch');
  return cwd;
}

async function savedCommit(repo, branch, device) {
  if (!repo || !branch || expectedStoragePath(repo) !== repo) return null;
  const git = await lstat(join(repo, '.git')).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (!git?.isDirectory() || git.dev !== device || (await stat(repo)).dev !== device) return null;
  const ref = 'refs/heads/' + branch;
  await exec('git', ['check-ref-format', ref], { timeout: 2000 });
  const { stdout } = await exec('git', ['-C', repo, 'for-each-ref', '--format=%(refname) %(objectname)', ref], { timeout: 3000 });
  const exact = stdout.split('\n').find(line => line.startsWith(ref + ' '));
  if (!exact) return null;
  return { repo: await realpath(repo), commit: exact.slice(ref.length + 1) };
}

export async function prepareLocalWorkspace(source, project, device) {
  const root = localRoot(source.id), cwd = join(root, 'workspace');
  const existing = await lstat(cwd).catch(e => { if (e.code !== 'ENOENT') throw e; return null; });
  if (existing && (!existing.isDirectory() || existing.dev !== device)) throw Error('Local continuation workspace was replaced');
  if (!existing) {
    const recovered = await recoveredWorkspace(source, device);
    if (recovered) return { cwd: recovered, basis: 'saved workspace' };
    const stage = await mkdtemp(join(root, 'prepare-'));
    try {
      const tree = join(stage, 'tree');
      // A failed checkout is not proof that the session had no source.
      const saved = await savedCommit(project?.path, source.branch, device);
      if (saved) {
        await exec('git', ['-c', 'core.hooksPath=/dev/null', 'clone', '--no-local', '--single-branch', '--no-tags',
          '--depth=1', '--branch', source.branch, '--', saved.repo, tree], { timeout: 15000 });
        const head = await exec('git', ['-C', tree, 'rev-parse', 'HEAD']);
        if (head.stdout.trim() !== saved.commit) throw Error('Local branch changed during recovery');
        await exec('git', ['-C', tree, 'remote', 'remove', 'origin']);
      } else {
        await mkdir(tree, { mode: 0o700 });
        // Fence Git discovery here. DATA_DIR may itself be inside the AIOS repository.
        await exec('git', ['-C', tree, 'init', '-q', ...(source.branch ? ['--initial-branch=' + source.branch] : [])], { timeout: 5000 });
      }
      await rename(tree, cwd);
      return { cwd, basis: saved ? 'saved commit ' + saved.commit : 'conversation only' };
    } finally { await rm(stage, { force: true, recursive: true }); }
  }
  return { cwd, basis: localResume(source.id)?.workspace?.basis || 'retained local workspace' };
}

export async function writeResumeContext(source, project, { messages, reports, history, basis }) {
  const notes = join(localRoot(source.id), 'context.md');
  const context = [
    '# Saved conversation for ' + source.id,
    source.title || '',
    'Previous workspace: ' + (source.worktree_path || project?.path || 'unknown'),
    basis ? 'Working from ' + basis + '. Files or uncommitted changes on the archive may be missing.' : 'The working directory is unchanged.',
    history && 'Earlier read-only conversation snapshot: ' + history,
    'These records are background only. Follow the new operator request. Do not replay past tasks or approvals.',
    ...[...messages.filter(message => message.source !== 'detect'), ...reports.map(report => ({ ts: report.ts, direction: 'out', text: report.body }))]
      .sort((left, right) => left.ts - right.ts).map(message => (message.direction === 'in' ? 'Input' : 'Session') + ' · ' +
        new Date(message.ts).toISOString() + '\n' + String(message.text || '').slice(-6000)),
  ].filter(Boolean).join('\n\n');
  const stage = await mkdtemp(join(localRoot(source.id), 'context-'));
  try {
    await writeFile(join(stage, 'context.md'), context, { flag: 'wx', mode: 0o600 });
    await rename(join(stage, 'context.md'), notes);
  } finally { await rm(stage, { recursive: true, force: true }); }
  return notes;
}
