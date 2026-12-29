// Worker half of the handoff protocol. All files are staged on its LOCAL SSD.
// Import is dormant until the controller has durably committed the owner.
import { continuationNativeEnv, sessionLogFile, sessionArtifactRoot } from './storage_continuation.js';
import { open, mkdir, mkdtemp, readFile, writeFile, rename, copyFile, lstat, realpath, rm, statfs } from 'node:fs/promises';
import { join, dirname, basename, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createHash, timingSafeEqual } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { DATA_DIR, VERSION, COMMIT_SHA } from './config.js';
import * as store from './store.js';
import { EXECUTION_NODE, migrationError } from './execution_identity.js';
import { validateArchive, assertLocalCheckout, gitEvidence, hashFile, assertNativeIdentity, gitBundle } from './execution_bundle.js';
import { verifyProfile } from './designer_profiles.js';
import { importExecutionState } from './execution_state.js';
import { writeManifest } from './launch_contract.js';
import { previousLocations } from './artifact_locations.js';
import { claudeSlug } from './claude_transcripts.js';
import { validateDependencyRebuildPolicy } from './execution_dependency_policy.js';
import { prepareDependencyWorkingArchive } from './execution_dependency_archive.js';
import { workerRoot, materializeLocalLaunch, assertExecutionSessionCheckout, homePath, commitId } from './execution_launch_home.js';
import { branchFor } from './worktrees.js';
import { executionGit, assertSelfContainedCommit } from './execution_git.js';
import { ensureDeviceAttachmentDir } from './session_attachments.js';

const exec = promisify(execFile);
export { workerRoot };
const parts = new Set(['git', 'tree', 'index', 'native', 'native-extra', 'artifacts', 'attachments', 'device-uploads', 'log']);
const artifactNumber = part => /^artifact-\d+$/.test(part) ? Number(part.slice(9)) : -1;
const validPart = (row, part) => parts.has(part) || !!row.spec.artifactArchives?.[artifactNumber(part)];
function importDir(op) {
  if (!/^x_[a-f0-9]{24}$/.test(op || '')) throw migrationError('Invalid handoff operation');
  return join(workerRoot(), 'imports', op);
}
export async function workerAuthorized(req) {
  if (EXECUTION_NODE === 'local') return false;
  const token = await readFile(join(workerRoot(), 'control-token'), 'utf8');
  const given = String(req.headers['x-aios-node-token'] || '');
  return /^[a-f0-9]{64}$/.test(given) && given.length === token.trim().length
    && timingSafeEqual(Buffer.from(given), Buffer.from(token.trim()));
}
async function record(op) { return JSON.parse(await readFile(join(importDir(op), 'record.json'), 'utf8')); }
async function save(op, row) {
  const file = join(importDir(op), 'record.json');
  await writeFile(file + '.tmp', JSON.stringify(row) + '\n', { mode: 0o600 });
  await rename(file + '.tmp', file);
}
async function assertGitBundleHeader(path, receipt = null) {
  let file;
  try {
    file = await open(path, 'r');
    const info = await file.stat(), header = Buffer.alloc(32);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if (!info.isFile() || bytesRead !== header.length || !/^# v[23] git bundle\n/.test(header.toString('utf8'))
        || receipt && info.size !== receipt.size) throw migrationError('Invalid Git bundle; source files are retained', 'execution-git-bundle-invalid');
  } catch (error) {
    if (error.code === 'ENOENT') throw migrationError('Invalid Git bundle; source files are retained', 'execution-git-bundle-invalid');
    throw error;
  } finally { await file?.close(); }
}
const preparing = new Set();
export async function prepareWorkerImport(op, spec) {
  if (preparing.has(op) || finalizations.has(op) || gitReuses.has(op) || [...receiving].some(key => key.startsWith(op + ':'))) {
    throw migrationError('Handoff is busy; retry preparation after the active transfer finishes');
  }
  preparing.add(op);
  try { return await prepareImport(op, spec); }
  finally { preparing.delete(op); }
}
async function prepareImport(op, spec) {
  if (!/^s_[a-zA-Z0-9_-]+$/.test(spec.session?.id || '') || !/^p_[a-zA-Z0-9_-]+$/.test(spec.project?.id || '')
    || !(spec.historyOnly === true && spec.kind === 'move' || ['claude', 'codex'].includes(spec.session?.tool)
      || spec.kind === 'launch' && spec.session?.tool === 'pi' && spec.session.autonomy === 'full' && !spec.native && !spec.historyOnly)
    || !['launch','move'].includes(spec.kind)) throw migrationError('Invalid session import');
  const profiles=spec.tables?.session_agent_profiles || [];
  if (spec.session.agent_profile || profiles.length) {
    if (profiles.length!==1 || profiles[0].session_id!==spec.session.id || profiles[0].id!==spec.session.agent_profile)
      throw migrationError('Invalid agent profile identity');
    verifyProfile(profiles[0],spec.session.tool);
  }
  if (spec.historyOnly && spec.native) throw migrationError('A historical import cannot discard a native conversation');
  if ((spec.localLaunch || spec.committedLaunch) && (spec.kind !== 'launch' || spec.historyOnly || spec.native || !commitId(spec.git?.head)
    || spec.session.project_id !== spec.project.id || spec.git.branch !== branchFor(spec.project,spec.session.id))) throw migrationError('Invalid committed launch identity');
  if (spec.dependencyRebuildPolicy) {
    if (spec.kind !== 'move' || spec.artifactCopyPolicy?.rebuildDependencies !== true) throw migrationError('Dependency rebuilding requires the explicit move policy');
    validateDependencyRebuildPolicy(spec.dependencyRebuildPolicy);
  }
  if (spec.artifactArchives && (!Array.isArray(spec.artifactArchives) || spec.artifactArchives.length > 1000 ||
    spec.artifactArchives.some(a => a.sessionId !== spec.session.id || !a.name || a.name.startsWith('.') || basename(a.name) !== a.name || /[\\\r\n\0]/.test(a.name)))) throw migrationError('Invalid archived artifact scope');
  const root = await realpath(workerRoot());
  if ((await lstat(root)).dev !== (await lstat(homedir())).dev) throw migrationError('Worker storage is not on its local SSD');
  const capacity = await statfs(root);
  if (capacity.bavail * capacity.bsize < 10 * 1024 ** 3) throw migrationError('The device has less than 10 GiB free', 'disk-space-critical', 507);
  const existing = await record(op).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  if (existing) {
    if (spec.localLaunch && !existing.spec.localLaunch) {
      const old = existing.spec;
      if (existing.phase !== 'receiving' || store.getSession(spec.session.id) || old.kind !== 'launch' ||
        old.session.id !== spec.session.id || old.session.tool !== spec.session.tool || old.session.agent_profile !== spec.session.agent_profile || old.project.id !== spec.project.id ||
        old.git?.head !== spec.git.head || old.git?.branch !== spec.git.branch || old.native) throw migrationError('Existing launch cannot change workspace');
      existing.spec = spec; await save(op,existing);
    }
    if (!!spec.localLaunch !== !!existing.spec.localLaunch || !!spec.committedLaunch !== !!existing.spec.committedLaunch) throw migrationError('Launch method conflict');
    const identity = value => JSON.stringify([value.session.id, value.project.id, value.session.tool, value.session.agent_profile, value.kind,
      value.native?.uuid || null, value.sourcePath || null, value.git?.head || null, value.git?.statusHash || null, !!value.historyOnly]);
    if (identity(existing.spec) !== identity(spec)) throw migrationError('Handoff identity conflict');
    if (!spec.localLaunch && ['receiving','unpacking'].includes(existing.phase) && existing.spec.git?.head && existing.parts.git) {
      try { await assertGitBundleHeader(join(importDir(op), 'git'), existing.parts.git); }
      catch (error) {
        if (error.code !== 'execution-git-bundle-invalid' || store.getSession(existing.spec.session.id)) throw error;
        // Older receivers could acknowledge an empty producer stream. Repair
        // only this exact, still-unimported operation; keep its checkout, native
        // identity, all other receipts and every original file untouched.
        existing.gitRepair = { previousPhase: existing.phase, at: Date.now(), reason: error.code };
        delete existing.parts.git; delete existing.gitSeedSession; delete existing.gitSeedReceipt;
        existing.phase = 'receiving'; await save(op, existing);
      }
    }
    if (existing.phase === 'receiving' && !existing.spec.migrationVersion && spec.migrationVersion === 1) {
      existing.spec = spec; await save(op, existing);
    }
    if (existing.phase === 'receiving' && !existing.spec.gitSeedSession && spec.gitSeedSession) {
      // This is only a reusable object source, never permission to change the
      // captured session/HEAD/index. reuseGit checks same-project ownership.
      existing.spec.gitSeedSession = spec.gitSeedSession; await save(op, existing);
    }
    if (spec.coldFiles && !existing.spec.coldFiles) {
      if (existing.phase !== 'receiving' || receiving.has(`${op}:tree`)) throw migrationError('Cannot change the copy policy during import');
      existing.spec.coldFiles = spec.coldFiles; existing.spec.workingStatusHash = spec.workingStatusHash;
      delete existing.parts.tree;
      await save(op, existing);
    } else if (JSON.stringify(existing.spec.coldFiles || null) !== JSON.stringify(spec.coldFiles || null)
      || (existing.spec.workingStatusHash || null) !== (spec.workingStatusHash || null)) throw migrationError('Cold storage plan identity conflict');
    if (spec.artifactCopyPolicy && (!existing.spec.artifactCopyPolicy || existing.spec.artifactCopyPolicy.version < spec.artifactCopyPolicy.version && [2,3].includes(spec.artifactCopyPolicy.version))) {
      if (existing.phase !== 'receiving' || [...receiving].some(key => key.startsWith(op + ':'))) throw migrationError('Cannot change the artifact copy policy during import');
      existing.spec.artifactCopyPolicy = spec.artifactCopyPolicy;
      for (const part of Object.keys(existing.parts)) if (part === 'artifacts' || spec.artifactCopyPolicy.version === 3 && (part === 'attachments' || /^artifact-\d+$/.test(part))) delete existing.parts[part];
      await save(op, existing);
    } else if (JSON.stringify(existing.spec.artifactCopyPolicy || null) !== JSON.stringify(spec.artifactCopyPolicy || null)) throw migrationError('Artifact copy policy conflict');
    if (spec.dependencyRebuildPolicy && !existing.spec.dependencyRebuildPolicy) {
      if (!['receiving','unpacking'].includes(existing.phase) || store.getSession(spec.session.id)) throw migrationError('Cannot change dependency rebuilding after import');
      // Add only the explicitly authorized, source-bound extraction policy.
      // The received tar, index, Git evidence and every part receipt stay intact.
      existing.spec.dependencyRebuildPolicy = spec.dependencyRebuildPolicy; await save(op, existing);
    } else if (JSON.stringify(existing.spec.dependencyRebuildPolicy || null) !== JSON.stringify(spec.dependencyRebuildPolicy || null)) throw migrationError('Dependency rebuild policy conflict');
    return { phase: existing.phase, cwd: existing.cwd, parts: existing.parts };
  }
  if (store.getSession(spec.session.id)) throw migrationError('Session already exists on the destination');
  const cwd = join(root, 'workspaces', spec.session.id);
  try { await lstat(cwd); throw migrationError('Destination checkout already exists; it has not been overwritten'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(importDir(op), { recursive: true, mode: 0o700 });
  const row = { phase: 'receiving', spec, cwd, parts: {}, createdAt: Date.now() };
  await save(op, row);
  return { phase: row.phase, cwd };
}
const receiving = new Set();
export async function receiveWorkerPart(op, part, request) {
  const key = `${op}:${part}`;
  if (preparing.has(op) || finalizations.has(op) || receiving.has(key)) throw migrationError('This handoff is busy or its part is still being received');
  receiving.add(key);
  let file;
  try {
    const row = await record(op);
    if (!validPart(row, part)) throw migrationError('Unknown handoff part');
    if (row.phase !== 'receiving') throw migrationError('Handoff no longer accepts files');
    const path = join(importDir(op), part);
    file = await open(path + '.partial', 'w', 0o600);
    const hash = createHash('sha256'); let size = 0, checked = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size - checked >= 64 * 1024 * 1024 || !checked) {
        const disk = await statfs(workerRoot()); checked = size;
        if (disk.bavail * disk.bsize < 10 * 1024 ** 3) throw migrationError('Device storage reserve reached; source files are unchanged', 'disk-space-critical', 507);
      }
      hash.update(chunk); await file.writeFile(chunk);
    }
    await file.sync(); await file.close(); file = null;
    if (part === 'git') await assertGitBundleHeader(path + '.partial', { size });
    await rename(path + '.partial', path);
    const receipt = { size, sha256: hash.digest('hex') };
    const latest = await record(op);
    latest.parts[part] = receipt;
    if (part === 'git') { delete latest.gitSeedSession; delete latest.gitSeedReceipt; }
    await save(op, latest);
    return receipt;
  } finally { await file?.close(); receiving.delete(key); }
}
// Later sessions in one project move can reuse already-received Git objects on
// the destination SSD. This is an independent bundle, never alternates/hardlinks.
const gitReuses = new Map();
export function reuseWorkerGit(op) {
  if (!gitReuses.has(op)) gitReuses.set(op, reuseGit(op).finally(() => gitReuses.delete(op)));
  return gitReuses.get(op);
}
async function reuseGit(op) {
  const key = `${op}:git`;
  if (preparing.has(op) || finalizations.has(op) || receiving.has(key)) throw migrationError('Handoff Git is busy');
  receiving.add(key);
  try { return await generateOrReuseGit(op); }
  finally { receiving.delete(key); }
}
async function generateOrReuseGit(op) {
  const row = await record(op), sid = row.spec.gitSeedSession;
  if (row.phase !== 'receiving' || !sid || !row.spec.git?.head) return { receipt: null };
  const seed = store.getSession(sid);
  if (!seed || seed.project_id !== row.spec.session.project_id || seed.execution_node !== EXECUTION_NODE || seed.execution_dormant || !seed.execution_checkout) return { receipt: null };
  const cwd = await assertExecutionSessionCheckout(seed);
  // A receiver receipt proves byte transport only, not successful completion of
  // the upstream producer. Only our completed local generator owns this marker;
  // even a plausible uploaded bundle must regenerate when the controller has
  // not acknowledged it. Legacy markers without a bound receipt also regenerate.
  if (row.gitSeedSession === sid && row.gitSeedReceipt && row.parts.git
      && row.gitSeedReceipt.size === row.parts.git.size && row.gitSeedReceipt.sha256 === row.parts.git.sha256) {
    try { await assertGitBundleHeader(join(importDir(op), 'git'), row.parts.git); return { receipt: row.parts.git }; }
    catch (error) { if (error.code !== 'execution-git-bundle-invalid') throw error; }
  }
  const index = row.parts.index ? join(importDir(op), 'index') : null;
  // A missing staged object means use the real source, not silently drop it.
  try {
    await exec('/usr/bin/git', ['-C', cwd, 'cat-file', '-e', row.spec.git.head], { timeout: 10000 });
    if (index) {
      const staged = (await exec('/usr/bin/git', ['-C', cwd, 'ls-files', '--stage', '-z'], { timeout: 30000, maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_INDEX_FILE: index, GIT_OPTIONAL_LOCKS: '0' } })).stdout;
      const known = new Set((await exec('/usr/bin/git', ['-C', cwd, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)'], { timeout: 30000, maxBuffer: 16 * 1024 * 1024 })).stdout.split('\n'));
      if (staged.split('\0').filter(Boolean).some(line => !known.has(line.split(' ')[1]))) return { receipt: null };
    }
  } catch { return { receipt: null }; }
  const descriptor = gitBundle(cwd, { head: row.spec.git.head, index: index || undefined });
  const path = join(importDir(op), 'git');
  const child = spawn(descriptor.command, descriptor.args, { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.resume();
  const done = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(migrationError('Local Git seed export failed; source retained'))); });
  try { await Promise.all([done, pipeline(child.stdout, createWriteStream(path + '.partial', { mode: 0o600 }))]); }
  catch (error) { child.kill('SIGTERM'); throw error; }
  await assertGitBundleHeader(path + '.partial');
  await rename(path + '.partial', path);
  const receipt = await hashFile(path);
  const latest = await record(op); latest.parts.git = receipt; latest.gitSeedSession = sid; latest.gitSeedReceipt = receipt; await save(op, latest);
  return { receipt };
}
async function unpack(op, part, destination, file = join(importDir(op), part)) {
  await validateArchive(file, { allowGit: part !== 'tree' });
  await mkdir(destination, { recursive: true, mode: 0o700 });
  await exec('/usr/bin/tar', ['-xf', file, '-C', destination, '--no-same-owner'], { timeout: 30 * 60_000, maxBuffer: 65536 });
}
async function copyIdentical(source, destination) {
  try { await copyFile(source, destination, 1); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const [a, b] = await Promise.all([hashFile(source), hashFile(destination)]);
    if (a.sha256 !== b.sha256 || a.size !== b.size) throw migrationError('Existing destination file differs; it was not overwritten');
  }
}
const finalizations = new Map();
export function finalizeWorkerImport(op, expected) {
  if (preparing.has(op)) throw migrationError('Handoff preparation is still running');
  if (!finalizations.has(op)) finalizations.set(op, finalizeImport(op, expected).finally(() => finalizations.delete(op)));
  return finalizations.get(op);
}
async function finalizeImport(op, expected) {
  if ([...receiving].some(key => key.startsWith(op + ':'))) throw migrationError('Transfer is still receiving files');
  let row = await record(op);
  const locations = { artifactTarget: sessionArtifactRoot(row.spec.session.id), attachmentTarget: join(row.cwd, '.aios/attachments', row.spec.session.id) };
  if (['imported','active'].includes(row.phase)) return { cwd: row.cwd, mapping: row.mapping, phase: row.phase, ...locations };
  if (!['receiving','unpacking','files-ready'].includes(row.phase)) throw migrationError('Incomplete handoff needs recovery; originals are retained');
  for (const [part, receipt] of Object.entries(expected.parts || {})) {
    if (!row.parts[part] || row.parts[part].size !== receipt.size || row.parts[part].sha256 !== receipt.sha256) throw migrationError('Transfer receipt mismatch');
  }
  const spec = row.spec;
  if (!spec.localLaunch && ((!spec.committedLaunch && !row.parts.tree) || spec.git?.head && !row.parts.git || spec.kind === 'move' && !spec.historyOnly && !row.parts.native)) throw migrationError('Handoff is missing required files');
  if ((spec.artifactArchives || []).some((a, i) => !row.parts[`artifact-${i}`])) throw migrationError('Handoff is missing archived artifacts');
  if (spec.git?.indexReceipt && (row.parts.index?.sha256 !== spec.git.indexReceipt.sha256 || row.parts.index.size !== spec.git.indexReceipt.size)) throw migrationError('The archived index differs from its source receipt');
  if (!spec.localLaunch && spec.git?.head) await assertGitBundleHeader(join(importDir(op), 'git'), row.parts.git);
  const cwd = row.cwd;
  const filesReady = row.phase === 'files-ready';
  let transcript = row.transcript || null;
  if (!filesReady && spec.localLaunch) {
    row.phase = 'unpacking'; await save(op,row);
    await materializeLocalLaunch(spec,cwd);
    row.phase = 'files-ready'; await save(op,row);
  }
  if (!filesReady && !spec.localLaunch) {
  row.phase = 'unpacking'; await save(op, row);
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const git = async args => exec('/usr/bin/git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', ...args], {
    timeout: 10 * 60_000, maxBuffer: 1024 * 1024, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' },
  });
  if (!spec.historyOnly || spec.git?.head) await git(['init', '-b', spec.git?.branch || 'main']);
  if (spec.git?.head) {
    // This is our dormant import directory, never a user's live checkout. Include
    // detached HEAD objects as well as refs before restoring the copied index.
    await git(['fetch', '--update-head-ok', '--no-write-fetch-head', join(importDir(op), 'git'), 'HEAD', '+refs/*:refs/*']);
    await git(['update-ref', 'HEAD', spec.git.head]);
    if (!spec.committedLaunch) await git(['read-tree', spec.git.head]);
  }
  if (spec.git?.origin) await git(['remote', 'add', 'origin', spec.git.origin]).catch(() => git(['remote', 'set-url', 'origin', spec.git.origin]));
  // Copy author identity only, never credential helpers, hooks or global config.
  for (const [key, value] of Object.entries(spec.git?.identity || {})) {
    if (['name','email'].includes(key) && typeof value === 'string' && value && value.length <= 512 && !/[\r\n\0]/.test(value)) {
      await git(['config', '--local', `user.${key}`, value]);
    }
  }
  if (spec.dependencyRebuildPolicy) {
    if (!row.parts.index || !spec.git?.head) throw migrationError('Dependency rebuilding requires the exact copied index and HEAD');
    const temporary = await mkdtemp(join(importDir(op), 'dependency-rebuild-'));
    try {
      const prepared = await prepareDependencyWorkingArchive({ archive: join(importDir(op), 'tree'),
        destination: join(temporary, 'tree'), repository: cwd, index: join(importDir(op), 'index'), head: spec.git.head,
        sourceRoot: spec.archive?.sourceRoot || spec.session.worktree_path || spec.sourcePath, policy: spec.dependencyRebuildPolicy });
      await unpack(op, 'tree', cwd, prepared.path);
      row.dependencyRebuild = { version: 1, policy: spec.dependencyRebuildPolicy, links: prepared.rebuilt,
        sourceReceipt: row.parts.tree, originalsRetained: true };
      await save(op, row);
    } finally { await rm(temporary, { recursive: true, force: true }); }
  } else if (spec.committedLaunch) {
    await assertSelfContainedCommit(cwd,spec.git.head);
    await executionGit(cwd,['read-tree','--reset','-u',spec.git.head],{capacityDir:cwd,label:'local checkout'});
  } else await unpack(op, 'tree', cwd);
  if (row.dependencyRebuild?.links.length) {
    await writeFile(join(cwd, '.git/info/exclude'), '\n/.aios/execution-rebuilt-dependencies/\n', { flag: 'a' });
  }
  if (await lstat(join(cwd, '.aios/execution-dependencies')).then(s => s.isDirectory(), e => { if (e.code === 'ENOENT') return false; throw e; })) {
    // This namespace was absent at source and is created only by the portable
    // exporter. Do not add dependency copies to the user's Git working changes.
    await writeFile(join(cwd, '.git/info/exclude'), '\n/.aios/execution-dependencies/\n', { flag: 'a' });
  }
  if (row.parts.index) await copyFile(join(importDir(op), 'index'), join(cwd, '.git/index'));
  if (!spec.historyOnly || spec.git?.head) await assertLocalCheckout(cwd);
  if (spec.git?.head && !spec.committedLaunch) {
    const observed = await gitEvidence(cwd);
    if (observed.head !== spec.git.head || spec.kind === 'move' && !spec.archive && observed.statusHash !== (spec.workingStatusHash || spec.git.statusHash)) {
      throw migrationError('The destination Git state differs; the source is still authoritative');
    }
  }
  if (row.parts.native) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(spec.native?.uuid || '')) throw migrationError('Exact native conversation ID is required');
    const date = String(spec.native.name || '').match(/^rollout-(\d{4})-(\d{2})-(\d{2})T/);
    if (spec.session.tool === 'codex' && (!date || !spec.native.name.endsWith(`-${spec.native.uuid}.jsonl`) || basename(spec.native.name) !== spec.native.name)) throw migrationError('Invalid Codex rollout identity');
    await assertNativeIdentity(join(importDir(op), 'native'), spec.session.tool, spec.native.uuid);
    const local = continuationNativeEnv(spec.session.id, spec.session.tool);
    const base = spec.session.tool === 'claude' ? join(local.CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects', claudeSlug(cwd))
      : join(local.CODEX_HOME || process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions', ...date.slice(1));
    await mkdir(base, { recursive: true, mode: 0o700 });
    transcript = join(base, spec.session.tool === 'claude' ? spec.native.uuid + '.jsonl' : spec.native.name);
    await copyIdentical(join(importDir(op), 'native'), transcript);
    if (row.parts['native-extra']) await unpack(op, 'native-extra', join(base, spec.native.uuid));
  }
  if (row.parts.artifacts) await unpack(op, 'artifacts', sessionArtifactRoot(spec.session.id));
  for (const [index, archive] of (spec.artifactArchives || []).entries()) {
    await unpack(op, `artifact-${index}`, join(sessionArtifactRoot(spec.session.id), archive.name));
  }
  if (row.parts.attachments) await unpack(op, 'attachments', join(cwd, '.aios/attachments', spec.session.id));
  if (row.parts['device-uploads']) await unpack(op, 'device-uploads', await ensureDeviceAttachmentDir(spec.session.id));
  if (row.parts.log) await copyIdentical(join(importDir(op), 'log'), sessionLogFile(spec.session.id));
  row.phase = 'files-ready'; row.transcript = transcript; await save(op, row);
  }
  const projectPath = store.getProject(spec.project.id)?.path || (spec.localLaunch ? homePath(spec.project.id) : cwd);
  const mapping = importExecutionState(spec, { cwd, projectPath, transcript: spec.session.tool === 'claude' ? transcript : null, operation: op, kind: spec.kind });
  // Native AIOS child sessions, when explicitly requested, remain isolated on this Mac.
  const { setHelpers } = await import('./project_helpers.js');
  setHelpers(spec.project.id, { isolation: true });
  await writeManifest(spec.session.id, { ...spec.manifest, tool: spec.session.tool, project_path: projectPath,
    cwd, worktree_path: cwd, branch: spec.git?.branch || null, autonomy: spec.session.autonomy,
    model: spec.session.model, effort: spec.session.effort, execution_operation: op,
    cold_files: spec.coldFiles || null,
    cold_artifacts: spec.artifactCopyPolicy || null,
    dependency_rebuild: row.dependencyRebuild || null,
    previous_locations: previousLocations(spec, cwd, sessionArtifactRoot(spec.session.id)) });
  row = { ...row, phase: 'imported', mapping, importedAt: Date.now() };
  await save(op, row);
  return { cwd, mapping, phase: 'imported', ...locations };
}
const activations = new Map();
export function activateWorkerImport(op) {
  if (!activations.has(op)) activations.set(op, activateImport(op).finally(() => activations.delete(op)));
  return activations.get(op);
}
async function activateImport(op) {
  const row = await record(op);
  if (!['imported','active'].includes(row.phase)) throw migrationError('Handoff is not ready');
  const sid = row.spec.session.id;
  store.db.prepare('UPDATE sessions SET execution_dormant=0,revision=revision+2 WHERE id=? AND execution_dormant=1').run(sid);
  // A move keeps the session paused. Only a fresh launch runs automatically.
  row.phase = 'active'; await save(op, row);
  if (row.spec.kind === 'launch' && store.getSession(sid)?.status_reason === 'execution-staged') {
    const { launchPreparedSession } = await import('./sessions.js');
    await launchPreparedSession(sid);
  }
  // Transfer containers are duplicates, not originals. Keep the small receipt/journal;
  // no full archive or dependency cache remains beside the final local working set.
  for (const part of Object.keys(row.parts)) if (validPart(row, part)) await rm(join(importDir(op), part), { force: true });
  return { session: store.getSession(sid), phase: 'active' };
}
export async function workerImportStatus(op) {
  const row = await record(op).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!row) return { phase: 'absent' };
  return { phase: row.phase, cwd: row.cwd, mapping: row.mapping || [], parts: row.parts,
    session: store.getSession(row.spec.session.id) || null };
}
