// Session checkouts may be linked worktrees, recovered clones or executor-local
// repositories. Only the controller's canonical repository can run the gate.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, realpath, stat, writeFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { gitOut } from './git.js';
import { worktreeRoot } from './worktrees.js';
import { migrationError, remoteSession } from './execution_identity.js';
import { executionNode, nodeResponse } from './execution_transport.js';
import { executionGit } from './execution_git.js';
import { assertExecutionSessionCheckout, commitId, workerRoot } from './execution_launch_home.js';

const exec = promisify(execFile);
const maxBundle = 64 * 1024 * 1024;
const fail = (code, message, status = 409) => { throw migrationError(message, code, status); };
const git = (cwd, args, options) => gitOut(cwd, ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false', ...args], options);

// Release scratch has no business data. Missing local folders can be recreated.
// Never follow an old storage alias or create a shadow inside an unmounted volume.
export async function localGate(root = worktreeRoot(), { create = true } = {}) {
  const dir = join(root, '_gate');
  const device = (await stat(homedir())).dev;
  try {
    if (create) await mkdir(root, { recursive: true, mode: 0o700 });
    for (const path of [root, dir]) {
      if (path === dir && create) {
        await mkdir(path, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
      }
      const st = await lstat(path);
      if (!st.isDirectory() || st.dev !== device || await realpath(path) !== resolve(path)) throw Error();
      await access(path, constants.W_OK | constants.X_OK);
    }
    return dir;
  } catch {
    fail('gate_storage_unavailable', 'Controller check directory must be writable on the local SSD. Repair storage before submitting. No release was queued.', 503);
  }
}

export async function cleanCandidate(session, expected, run = git) {
  const cwd = session.worktree_path;
  const head = await run(cwd, ['rev-parse', 'HEAD']);
  if (head.error) fail('git_head_failed', 'could not verify the session worktree HEAD');
  const sha = head.text.trim();
  if (!sha) fail('no_candidate', 'could not resolve the session worktree HEAD');
  if (expected && expected !== sha) fail('candidate_changed', 'Candidate changed after verification. Check the new HEAD before submitting.');
  const branch = await run(cwd, ['branch', '--show-current']);
  if (branch.error) fail('git_branch_failed', 'could not verify the session worktree branch');
  if (branch.text.trim() !== session.branch) fail('branch_mismatch', 'Worktree is not on the registered session branch.');
  const dirty = await run(cwd, ['status', '--porcelain']);
  if (dirty.error) fail('git_status_failed', 'could not verify that the candidate worktree is clean');
  if (dirty.text.trim()) fail('dirty_worktree', 'candidate worktree is dirty — commit the verified work before integration');
  return sha;
}

// Probe the controller's existing HTTPS upstream before consuming the queue.
// Transient failures retry only this read. Do not open a login flow or change
// the host's proxy, credentials, refs or deployment settings.
export async function checkUpstream(repo, probe = exec, pause = wait) {
  if (!/^https:\/\//i.test((await git(repo, ['remote','get-url','origin'])).text)) return;
  for (let attempt = 0; ; attempt++) {
    try {
      await probe('/usr/bin/git', ['-C', repo, '-c', 'credential.interactive=false', 'ls-remote', '--quiet', 'origin', 'HEAD'], {
        env: { ...process.env, GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'never', GIT_ASKPASS:'/usr/bin/false' },
        timeout: 10000, maxBuffer: 65536, killSignal:'SIGKILL',
      });
      return;
    } catch (error) {
      const detail = String(error.stderr || '');
      const transient = error.killed || /could not (connect|resolve)|failed to connect|connection (?:reset|refused|timed out)|SSL_ERROR_SYSCALL|unexpected EOF|operation timed out|error: 50[234]/i.test(detail);
      if (!transient) fail('upstream_unavailable', 'Controller Git remote refused the read. Check the configured remote and authentication. No release was queued.', 503);
      if (attempt >= 2) fail('upstream_offline', 'Controller Git network unavailable after three reads. Wait for connectivity, then resubmit the verified commit without new approval.', 503);
      await pause(1000 * (attempt + 1));
    }
  }
}

// A worker exports only its own, registered session HEAD. No client paths,
// remote URLs, arbitrary refs or refspecs are accepted.
export async function workerCandidate(session, request) {
  if (!session || remoteSession(session) || !session.execution_checkout || session.execution_history_only || session.execution_dormant ||
      !/^s_[\w-]+$/.test(session.id) || session.project_id !== request.project || !session.branch || session.branch !== request.branch ||
      session.worktree_path !== join(workerRoot(), 'workspaces', session.id) ||
      await assertExecutionSessionCheckout(session) !== session.worktree_path) {
    fail('candidate_binding', 'The execution checkout is not bound to this project and session.');
  }
  const sha = await cleanCandidate(session, request.expected);
  if (!commitId(sha)) fail('no_candidate', 'Invalid session HEAD.');
  if (!request.bundle) return { session: session.id, project: session.project_id, branch: session.branch, sha };
  if (request.expected !== sha || !commitId(request.base)) fail('candidate_changed', 'A verified candidate and controller base are required.');
  const cwd = session.worktree_path;
  const args = ['bundle', 'create', '-', 'HEAD'];
  if (!(await git(cwd, ['merge-base', '--is-ancestor', request.base, sha])).error) args.push('^' + request.base);
  const chunks = [];
  let bytes = 0;
  await executionGit(cwd, ['--no-replace-objects', ...args], {
    timeout: 60000, label: 'session commit transfer', onData(chunk) {
      if ((bytes += chunk.length) > maxBundle) fail('candidate_too_large', 'Session Git transfer exceeds the controller limit.', 413);
      chunks.push(chunk);
    },
  });
  await cleanCandidate(session, sha);
  return Buffer.concat(chunks);
}

// Only read-only, identity-bound worker requests may be replayed on a
// transient disconnect. The enqueue and publication steps are never retried here.
export async function readCandidate(session, expected, extra = {}, request = nodeResponse) {
  const node = executionNode(session.execution_node);
  const body = { session: session.id, project: session.project_id, branch: session.branch, expected, ...extra };
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await request(node, '/api/execution/integration-source', {
        method: 'POST', body, timeout: extra.bundle ? 90000 : 15000,
      });
      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        fail(error.code || 'candidate_unavailable', error.error || 'Worker checkout unavailable.', res.status);
      }
      if (extra.bundle) {
        const size = Number(res.headers.get('content-length'));
        if (!(size > 0 && size <= maxBundle) || res.headers.get('content-type') !== 'application/x-git-bundle') {
          await res.body?.cancel();
          fail('candidate_transfer', 'Unexpected worker Git response.');
        }
        return Buffer.from(await res.arrayBuffer());
      }
      const meta = await res.json();
      if (meta.session !== session.id || meta.project !== session.project_id || meta.branch !== session.branch ||
          !commitId(meta.sha) || expected && meta.sha !== expected) fail('candidate_binding', 'Worker candidate does not match the verified session.');
      return meta.sha;
    } catch (error) {
      if (attempt >= 2 || !(error.code === 'execution-device-offline' || error.cause?.code === 'UND_ERR_SOCKET')) throw error;
      await wait(500 * (attempt + 1));
    }
  }
}

export async function controllerHasCommit(repo, sha) {
  return commitId(sha) && (await git(repo, ['cat-file', '-t', sha])).text === 'commit';
}

// Import objects only. No branch, index, working file, origin, tag or FETCH_HEAD
// is changed. New objects must have common history with the canonical base.
export async function importCandidate(repo, session, sha, base, gate, read = readCandidate) {
  if (!commitId(sha) || !commitId(base)) fail('candidate_binding', 'Invalid Git commit identity.');
  let temporary;
  try {
    if (!await controllerHasCommit(repo, sha)) {
      let from = session.worktree_path, ref = sha;
      if (remoteSession(session)) {
        const data = await read(session, sha, { bundle: true, base });
        temporary = await mkdtemp(join(gate, '.transfer-'));
        from = join(temporary, 'source.bundle');
        await writeFile(from, data, { flag: 'wx', mode: 0o600 });
        const heads = await git(repo, ['bundle', 'list-heads', from]);
        if (heads.error || heads.text !== sha + ' HEAD') fail('candidate_changed', 'Worker bundle did not contain exactly the verified HEAD.');
        ref = 'HEAD';
      } else {
        const top = await git(from, ['rev-parse', '--show-toplevel']);
        if (top.error || !from.startsWith('/') || await realpath(from) !== await realpath(top.text)) {
          fail('candidate_binding', 'The local session directory is not a Git checkout root.');
        }
      }
      const imported = await git(repo, ['-c', 'fetch.fsckObjects=true', '-c', 'protocol.allow=never', '-c', 'protocol.file.allow=always',
        'fetch', '--no-tags', '--no-recurse-submodules', '--no-auto-maintenance', '--no-write-fetch-head', '--', from, ref], { timeout: 90000 });
      if (imported.error || !await controllerHasCommit(repo, sha)) fail('candidate_transfer', 'The verified commit could not be imported. No release was queued.', 503);
    }
    if ((await git(repo, ['merge-base', base, sha])).error) fail('candidate_history', 'Candidate does not share controller Git history.');
  } finally {
    if (temporary) await rm(temporary, { recursive: true, force: true });
  }
}
