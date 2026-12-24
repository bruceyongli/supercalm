// Read-only Git review. Call with the server's session, project and (optional) persisted launch SHA,
// never a client-supplied path or ref. The execution router sends this request to the checkout owner.
import { spawn } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { executionGit } from './execution_git.js';
import { remoteSession } from './execution_identity.js';
import { assertExecutionSessionCheckout, commitId, workerRoot } from './execution_launch_home.js';
import { assertLiveStorage, expectedStoragePath } from './live_storage.js';
import { worktreeExists } from './worktrees.js';

const MAX_FILES = 100, MAX_PATCHES = 48, MAX_PATCH = 64 * 1024, TOTAL = 320 * 1024, TIMEOUT = 9000;
const diffFlags = ['--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--ignore-submodules=all'];
const fail = (message, status = 409) => Object.assign(new Error(message), { code: 'review-unavailable', status });
const timeout = () => fail('Review timed out. Try again when the checkout is available.', 503);
const sensitive = /(?:^|\/)(?:\.env(?:[.-].*)?|\.dev\.vars|\.git(?:-credentials)?|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.pypirc|\.docker|\.kube|[^/]*(?:credentials?|secrets?|private[-_]?keys?|passwords?|keychain)[^/]*|auth\.json|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|[^/]*\.(?:p12|pfx|key|pem|jks|keystore|sqlite|db))(?:\/|$)/i;
const token = /(?:(?:api[-_]?key|secret|token|password|passwd|authorization|cookie|private[-_]?key|signing[-_]?key|bearer)\b[\s"'`:=]+|(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA|ASIA|AIza|GOCSPX-|eyJ)[\w.-]{12,}|:\/\/[^/\s]+@|[A-Za-z0-9+/]{64,}={0,2})/i;
const unsafeName = value => /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffd]/.test(value) || token.test(value);

// Do not inherit Git redirection, user config, credentials, external diff helpers or fetch transports.
// executionGit owns the output bound, stderr suppression and process-group deadline.
function gitReader(deadline) {
  const flags = ['--literal-pathspecs', '--no-replace-objects', '-c', 'core.quotePath=false', '-c', 'core.attributesFile=/dev/null'];
  const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };
  return async (cwd, args, maxBytes = 16384) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw timeout();
    return executionGit(cwd, [...flags, ...args], { timeout: remaining, maxBytes, label: 'review',
      spawnProcess: (cmd, argv, options) => spawn(cmd, argv, { ...options, env }) });
  };
}

async function checkedDirectory(location) {
  if (!location || !isAbsolute(location) || resolve(location) === '/' || /[\r\n\0]/.test(location)) throw fail('No registered checkout.');
  await assertLiveStorage(location);
  const root = await realpath(location);
  // macOS exposes /tmp and /var as platform aliases, not user-provided directory redirects.
  const expected = expectedStoragePath(location);
  if (root !== expected && !(process.platform === 'darwin' && /^\/(tmp|var)\//.test(expected) && root === '/private' + expected)) {
    throw fail('The checkout path no longer matches its registered location.');
  }
  if (!(await lstat(root)).isDirectory()) throw fail('The checkout directory is unavailable.');
  return root;
}

async function checkout(session, project, run, deadline) {
  if (!session?.id || !project?.id || session.project_id !== project.id || remoteSession(session) || session.execution_dormant ||
      session.execution_history_only || session.status === 'starting' || project.lifecycle === 'deleting') throw fail('No active checkout for this session.');
  if (!session.worktree_path && (session.execution_checkout || session.branch)) throw fail('Session checkout unavailable. The project was not substituted.');
  const root = await checkedDirectory(session.worktree_path || project.path);
  const marker = await lstat(join(root, '.git'));
  if (!marker.isFile() && !marker.isDirectory()) throw fail('Invalid Git checkout marker.');
  if (session.execution_checkout) {
    if (session.execution_transfer && session.worktree_path !== join(workerRoot(), 'workspaces', session.id)) throw fail('Unexpected device checkout.');
    await assertExecutionSessionCheckout(session);
  } else if (marker.isFile()) {
    // Match both pointers of the linked worktree to the registered project, not a sibling's checkout.
    const repo = await checkedDirectory(project.path);
    if (!session.worktree_path || !session.branch || root === repo || !await worktreeExists(repo, root, {
      timeoutMs: Math.max(1, deadline - Date.now()),
      runGit: async (cwd, args, opts) => ({ text: (await run(cwd, args, opts?.maxBuffer)).trimEnd() }),
    })) throw fail('Unverified session worktree.');
  } else if (session.worktree_path && root !== await checkedDirectory(project.path)) {
    throw fail('The session checkout does not belong to this project.');
  }
  return root;
}

async function optional(git, args) {
  try { return (await git(args)).trim(); }
  catch (error) { if (error.exitCode === 1) return ''; throw error; }
}

async function baseline(git, branch, head, launch) {
  if (launch != null && launch !== '') {
    if (!commitId(launch) || await optional(git, ['rev-parse', '--verify', '--quiet', `${launch}^{commit}`]) !== launch) {
      throw fail('The original launch commit is unavailable. No other revision was substituted.');
    }
    return { base: launch, scope: 'Launch commit to working tree' };
  }
  if (branch && !['main', 'master'].includes(branch)) {
    const configured = await optional(git, ['config', '--local', '--get', `branch.${branch}.aios-base`]);
    const origin = await optional(git, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
    const refs = [origin, 'refs/heads/main', 'refs/heads/master', 'refs/remotes/origin/main', 'refs/remotes/origin/master'];
    if (configured && /^[\w][\w./-]*$/.test(configured) && !configured.includes('..')) {
      refs.unshift(commitId(configured) || configured.startsWith('refs/') ? configured : `refs/heads/${configured}`);
    }
    for (const ref of refs) {
      if (!ref || ref === `refs/heads/${branch}` || ref === `refs/remotes/origin/${branch}`) continue;
      const tip = await optional(git, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
      if (!commitId(tip)) continue;
      const base = await optional(git, ['merge-base', head, tip]);
      if (commitId(base)) return { base, scope: 'Branch merge base to working tree' };
    }
  }
  return { base: head, scope: 'HEAD to working tree' };
}

function redact(patch, warn) {
  if (/-----BEGIN [^\n]*PRIVATE KEY|-----END [^\n]*PRIVATE KEY/i.test(patch)) {
    warn.add('Private key material hidden.'); return '';
  }
  return patch.split('\n').map(line => {
    if (!token.test(line)) return line;
    warn.add('Potential credentials redacted.');
    const header = line.match(/^@@ -[\d,]+ \+[\d,]+ @@/);
    return header ? header[0] : `${line[0]}[redacted]`;
  }).join('\n');
}

async function review({ session, project, base: launch }, deadline) {
  const run = gitReader(deadline);
  const root = await checkout(session, project, run, deadline);
  const git = (args, limit) => run(root, args, limit);
  const identity = async () => {
    const [top, head] = (await git(['rev-parse', '--show-toplevel', 'HEAD'])).trimEnd().split('\n');
    const branch = await optional(git, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    if (top !== root || !commitId(head) || session.branch && branch !== session.branch) throw fail('The checked-out branch or repository changed.');
    return { head, branch };
  };
  const { head, branch } = await identity();
  // A clean/process filter can run even in an otherwise read-only worktree comparison.
  if (await optional(git, ['config', '--name-only', '--get-regexp', '^filter\\..*\\.(process|clean)$'])) {
    throw fail('This checkout configures external Git filters. Review directly in the terminal.');
  }
  const { base, scope } = await baseline(git, branch, head, launch);
  const files = [], warn = new Set();
  if (!session.worktree_path) warn.add('Shared checkout: changes may include work from other sessions.');
  const changes = (await git(['diff', ...diffFlags, '--raw', '-z', base, '--'], 1024 * 1024)).split('\0');
  const others = (await git(['ls-files', '--others', '--exclude-standard', '-z', '--'], 512 * 1024)).split('\0');
  let truncated = false, remaining = TOTAL, previews = 0;
  function add(path, status) {
    if (files.length >= MAX_FILES) { truncated = true; return null; }
    if (path.length > 512 || unsafeName(path) || sensitive.test(path) || isAbsolute(path) || path.split('/').some(p => !p || p === '.' || p === '..')) {
      warn.add('Sensitive or unsafe paths hidden.'); return null;
    }
    const row = { path, status, additions: 0, deletions: 0, patch: '', binary: false, truncated: false };
    files.push(row); return row;
  }
  for (let i = 0; i < changes.length - 1; i += 2) {
    const [, before, after, status] = changes[i].match(/^:(\d+) (\d+) [a-f0-9]+ [a-f0-9]+ ([A-Z])$/) || [];
    if (!status || !changes[i + 1]) throw fail('Incomplete Git change list.');
    const row = add(changes[i + 1], status);
    if (!row) continue;
    if (status === 'U' || [before, after].some(mode => !['000000', '100644', '100755'].includes(mode))) {
      warn.add('Links and unresolved entries are listed without content.'); continue;
    }
    if (++previews > MAX_PATCHES || remaining < 1024) { truncated = row.truncated = true; continue; }
    // Ask Git for this exact tracked entry only. Never open a repository path as an ordinary file.
    try {
      const data = await git(['diff', ...diffFlags, '--numstat', '--patch', '-z', '--unified=3', base, '--', row.path], Math.min(remaining, MAX_PATCH));
      const split = data.indexOf('\0\0');
      const stat = data.slice(0, split).split('\t');
      if (split < 0 || stat.length !== 3 || stat[2] !== row.path) throw fail('Files changed during review. Refresh before commenting.');
      row.binary = stat[0] === '-';
      if (!row.binary) {
        row.additions = Number(stat[0]); row.deletions = Number(stat[1]);
        row.patch = redact(data.slice(split + 2), warn);
        remaining -= Buffer.byteLength(row.patch);
      }
    } catch (error) {
      if (error.code !== 'execution-git-output') throw error;
      truncated = row.truncated = true;
    }
  }
  for (const path of others) if (path) add(path, '?');
  if (others.length > 1) warn.add('Untracked files are listed by name only.');
  if (truncated) warn.add('Some previews or files exceeded the review limit.');
  const current = await identity();
  if (head !== current.head || branch !== current.branch) throw fail('The revision changed during review. Refresh to try again.');
  return { sessionId: session.id, head, base, branch: unsafeName(branch) ? '[hidden]' : branch, scope, files, truncated, warnings: [...warn] };
}

let busy = 0;
export async function sessionChanges(input) {
  if (busy >= 3) throw fail('Other reviews are loading. Try again shortly.', 429);
  busy++;
  let timer;
  // A stalled storage operation keeps its concurrency slot until the kernel actually returns.
  const pending = review(input, Date.now() + TIMEOUT).finally(() => { busy--; });
  try {
    return await Promise.race([pending, new Promise((_, reject) => { timer = setTimeout(() => reject(timeout()), TIMEOUT); })]);
  } catch (error) {
    if (error.code === 'review-unavailable' || error.code === 'storage-unavailable') throw error;
    throw fail('Could not verify the session checkout or read its changes. Check the repository and retry.', 503);
  } finally { clearTimeout(timer); }
}
