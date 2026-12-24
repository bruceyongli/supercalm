// Operator-invoked storage cutover primitives. No database writes and no process termination.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { open, rename, symlink, lstat, readFile, writeFile, readlink, realpath, rm, mkdir, readdir, chmod } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { validateLiveStorage, assertLiveStorage } from './live_storage.js';
import { DATA_DIR } from './config.js';
import { assertTransferReceipt } from './storage_transfer_receipt.js';

const exec = promisify(execFile);
const lsof = process.platform === 'linux' ? '/usr/bin/lsof' : '/usr/sbin/lsof';
const worker = fileURLToPath(new URL('../scripts/storage-manifest.py', import.meta.url));
const inside = (p, root) => p === root || p.startsWith(root === sep ? sep : root + sep);
const snapshotRoot = join(DATA_DIR, 'storage-manifest-tools');
async function manifestSnapshot(hash = null) {
  if (hash && !/^[0-9a-f]{64}$/.test(hash)) throw Error('Invalid verification implementation identity');
  const code = await readFile(hash ? join(snapshotRoot, hash + '.py') : worker);
  const actual = createHash('sha256').update(code).digest('hex');
  if (hash && actual !== hash) throw Error('Verification implementation changed');
  await mkdir(snapshotRoot, { recursive: true, mode: 0o700 });
  const path = join(snapshotRoot, actual + '.py');
  try { await writeFile(path, code, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (createHash('sha256').update(await readFile(path)).digest('hex') !== actual) throw Error('Verification implementation changed');
  return { path, hash: actual };
}

export async function durableJson(file, value) {
  const temp = file + '.' + randomUUID() + '.tmp';
  const handle = await open(temp, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value, null, 2)); await handle.sync(); }
  finally { await handle.close(); }
  await rename(temp, file);
  const parent = await open(dirname(file), 'r');
  try { await parent.sync(); } finally { await parent.close(); }
}

export function parseOpenFiles(output, roots) {
  let pid, command, uid, descriptor, access, type;
  const found = [];
  for (const field0 of output.split('\0')) {
    const field = field0.replace(/^\n/, '');
    if (field[0] === 'p') { pid = Number(field.slice(1)); command = uid = descriptor = access = type = undefined; }
    else if (field[0] === 'c') command = field.slice(1);
    else if (field[0] === 'u') uid = /^\d+$/.test(field.slice(1)) ? Number(field.slice(1)) : undefined;
    else if (field[0] === 'f') { descriptor = field.slice(1); access = type = undefined; }
    else if (field[0] === 'a') access = field.slice(1);
    else if (field[0] === 't') type = field.slice(1);
    else if (field[0] === 'n') {
      const path = field.slice(1);
      if (roots.some(root => inside(path, root))) found.push({ pid, command, descriptor, path,
        ...(uid !== undefined ? { uid } : {}), ...(access !== undefined ? { access } : {}), ...(type !== undefined ? { type } : {}) });
    }
  }
  return found;
}

export async function openFiles(roots) {
  // One bounded global inventory, not lsof +D statting millions of members. Include cwd,
  // mmap/text and read-only descriptors too: any old inode can defeat a transparent relocation.
  const result = await exec(lsof, ['-nP', '+c0', '-F0pcufatn'], { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  if (result.stderr.trim()) throw Error('Open-file inventory was incomplete; originals retained');
  return parseOpenFiles(result.stdout, roots);
}

function storageInUse(owners) {
  return Object.assign(Error('Storage still has open handles; originals retained: '
    + [...new Set(owners.map(p => p.pid + ':' + p.command))].slice(0, 12).join(', ')), { code: 'storage-in-use', owners });
}

export async function assertUnused(roots, { inventory = openFiles } = {}) {
  const owners = await inventory(roots);
  if (owners.length) throw storageInUse(owners);
}

const spotlightExecutable = '/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/Metadata.framework/Versions/A/Support/mdworker_shared';
const smbMonitorExecutable = '/usr/libexec/mc_notifier';

export function parseStorageProcessIdentities(output) {
  const identities = new Map();
  for (const line of output.split('\n')) {
    // LC_ALL=C makes lstart a fixed English date. comm is the executable path, not argv.
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\/.*)$/);
    if (match) identities.set(Number(match[1]), { pid: Number(match[1]), uid: Number(match[2]), started: match[3], executable: match[4] });
  }
  return identities;
}

async function storageProcessIdentities() {
  const result = await exec('/bin/ps', ['-axo', 'pid=,uid=,lstart=,comm='],
    { env: { ...process.env, LC_ALL: 'C' }, timeout: 8000, maxBuffer: 8 * 1024 * 1024 });
  if (result.stderr.trim()) throw Error('Process identity inventory was incomplete; originals retained');
  return parseStorageProcessIdentities(result.stdout);
}

export function isReadOnlySpotlightOwner(owner, before, after, { platform = process.platform, uid = process.getuid?.() } = {}) {
  return platform === 'darwin' && Number.isSafeInteger(uid) && uid > 0
    && Number.isSafeInteger(owner.pid) && owner.pid > 1 && owner.uid === uid
    && owner.command === 'mdworker_shared' && /^\d+$/.test(owner.descriptor || '')
    && owner.access === 'r' && ['REG', 'DIR'].includes(owner.type)
    && before?.pid === owner.pid && after?.pid === owner.pid && before.uid === uid && after.uid === uid
    && before.executable === spotlightExecutable && after.executable === spotlightExecutable
    && typeof before.started === 'string' && before.started.length > 0 && before.started === after.started;
}

// Apple's SMB client spawns this system monitor without changing cwd. It updates
// network interfaces through /dev/nsmb*, not through that inherited directory.
// https://github.com/apple-oss-distributions/SMBClient/blob/main/mc_notifier/main.m
// https://github.com/apple-oss-distributions/SMBClient/blob/main/lib/smb/ctx.c
export function isSmbMonitorCwdOwner(owner, before, after, handles, {
  roots = [], trustedExecutable = false, platform = process.platform, uid = process.getuid?.(),
} = {}) {
  if (platform !== 'darwin' || !trustedExecutable || !Number.isSafeInteger(uid) || uid <= 0
      || !Number.isSafeInteger(owner.pid) || owner.pid <= 1 || owner.uid !== uid
      || owner.command !== 'mc_notifier' || owner.descriptor !== 'cwd' || owner.type !== 'DIR'
      || typeof owner.path !== 'string' || !roots.some(root => inside(owner.path, root))
      || before?.pid !== owner.pid || after?.pid !== owner.pid || before.uid !== uid || after.uid !== uid
      || before.executable !== smbMonitorExecutable || after.executable !== smbMonitorExecutable
      || typeof before.started !== 'string' || !before.started || before.started !== after.started
      || !Array.isArray(handles) || handles.some(handle => handle.pid !== owner.pid || handle.uid !== uid
        || handle.command !== 'mc_notifier')) return false;
  const cwd = handles.filter(handle => handle.descriptor === 'cwd');
  const numeric = handles.filter(handle => /^\d+$/.test(handle.descriptor || ''));
  return cwd.length === 1 && cwd[0].type === 'DIR' && cwd[0].path === owner.path
    && numeric.length === 1 && numeric[0].type === 'CHR' && numeric[0].access === 'u'
    && /^\/dev\/nsmb[0-9a-f]*$/.test(numeric[0].path)
    && handles.some(handle => handle.descriptor === 'txt' && handle.type === 'REG' && handle.path === smbMonitorExecutable)
    && handles.every(handle => handle.descriptor === 'cwd' || handle.descriptor === 'txt' || handle === numeric[0])
    && handles.filter(handle => roots.some(root => inside(handle.path, root)))
      .every(handle => handle.descriptor === 'cwd' && handle.path === owner.path);
}

async function trustedSmbMonitorExecutable() {
  const info = await lstat(smbMonitorExecutable);
  if (!info.isFile() || info.uid !== 0 || (info.mode & 0o022)
      || await realpath(smbMonitorExecutable) !== smbMonitorExecutable) return false;
  try {
    await exec('/usr/bin/codesign', ['--verify', '--strict', '-R=identifier "com.apple.mc_notifier" and anchor apple', smbMonitorExecutable],
      { timeout: 8000, maxBuffer: 256 * 1024 });
    return true;
  } catch { return false; }
}

async function smbMonitorHandles(pid) {
  const result = await exec(lsof, ['-nP', '+c0', '-a', '-p', String(pid), '-F0pcufatn'],
    { timeout: 8000, maxBuffer: 2 * 1024 * 1024 });
  if (result.stderr.trim()) throw Error('SMB monitor handle inventory was incomplete; originals retained');
  return parseOpenFiles(result.stdout, ['/']);
}

async function directoryIdentity(path) {
  const info = await lstat(path);
  if (!info.isDirectory() || await realpath(path) !== path) throw Error('Inherited SMB directory changed; originals retained');
  return { inode: info.ino, device: info.dev };
}

// ONLY the explicitly authorized transfer-only path may use this guard. The original inode
// remains retained: read-only indexers and the signed SMB monitor's incidental cwd can keep it.
// This is not a general cwd exception and never signals or restarts a system process.
// Default SHA cutover and every deletion/reclamation path continue to require zero handles.
export async function assertTransferCutoverQuiesced(roots, { inventory = openFiles, processInventory = storageProcessIdentities,
  monitorInventory = smbMonitorHandles, monitorExecutable = trustedSmbMonitorExecutable, inspectDirectory = directoryIdentity } = {}) {
  const before = await processInventory();
  const owners = await inventory(roots);
  const monitors = new Map();
  for (const owner of owners.filter(owner => owner.command === 'mc_notifier' && owner.descriptor === 'cwd')) {
    if (monitors.has(owner.pid)) continue;
    const first = await inspectDirectory(owner.path);
    const trustedExecutable = await monitorExecutable();
    const handles = await monitorInventory(owner.pid);
    const last = await inspectDirectory(owner.path);
    if (first.inode !== last.inode || first.device !== last.device) throw Error('Inherited SMB directory changed; originals retained');
    monitors.set(owner.pid, { handles, trustedExecutable, cwdIdentity: last });
  }
  const after = await processInventory();
  const isMonitor = owner => {
    const monitor = monitors.get(owner.pid);
    return monitor && isSmbMonitorCwdOwner(owner, before.get(owner.pid), after.get(owner.pid), monitor.handles,
      { roots, trustedExecutable: monitor.trustedExecutable });
  };
  const blocked = owners.filter(owner => !isReadOnlySpotlightOwner(owner, before.get(owner.pid), after.get(owner.pid)) && !isMonitor(owner));
  if (blocked.length) throw storageInUse(blocked);
  return owners.map(owner => ({ ...owner, ...after.get(owner.pid),
    ...(isMonitor(owner) ? { retainedOwnerKind: 'smb-monitor-cwd', cwdIdentity: monitors.get(owner.pid).cwdIdentity } : {}) }));
}

export async function storageManifest(root, { metadataOnly = false, ephemeralSockets = false, equivalentGroups = [], workerFile = worker } = {}) {
  const args = [workerFile, root];
  if (metadataOnly) args.push('--metadata-only');
  else {
    const cacheRoot = join(DATA_DIR, 'storage-hash-proofs');
    if (inside(cacheRoot, resolve(root))) throw Error('Verification proof cache must remain outside the source');
    await mkdir(cacheRoot, { recursive: true, mode: 0o700 });
    const cacheId = createHash('sha256').update(resolve(root)).digest('hex');
    args.push('--content-cache=' + join(cacheRoot, cacheId + '.json'));
  }
  if (ephemeralSockets) args.push('--ephemeral-sockets');
  for (const group of equivalentGroups) {
    if (!Number.isInteger(group.from) || !Number.isInteger(group.to) || group.from < 0 || group.to < 0) throw Error('Invalid group equivalence');
    args.push(`--equivalent-group=${group.from}:${group.to}`);
  }
  const { stdout } = await exec('python3', args, { timeout: 12 * 3600_000, maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export async function verifyStoragePair(source, target, options = {}) {
  // Long jobs must not mix verifier implementations if the checkout is updated while
  // a remote read is in flight. All three passes use one content-addressed local script.
  const implementation = await manifestSnapshot();
  const fixed = { ...options, workerFile: implementation.path };
  const local = await storageManifest(source, fixed);
  const remote = await storageManifest(target, fixed);
  const after = await storageManifest(source, { ...fixed, metadataOnly: true });
  if (local.digest !== remote.digest) throw Error('Persistent contents or native metadata differ; both copies retained');
  if (local.fingerprint !== after.fingerprint) throw Error('Source changed during verification; both copies retained');
  if (remote.ephemeralSockets.length) throw Error('Destination contains runtime sockets; inspect before cutover');
  return { ...local, targetFingerprint: remote.fingerprint, implementationHash: implementation.hash };
}

// A completed independent content verification can be reused at cutover only while
// BOTH inode/ctime/size/name/native-root fingerprints are unchanged. This allows long
// reads before the maintenance pause; any intervening write forces a fresh full check.
export async function reuseStorageVerification(source, target, evidence, options = {}) {
  if (!evidence?.digest || !evidence.fingerprint || !evidence.targetFingerprint || !evidence.implementationHash) return null;
  const implementation = await manifestSnapshot(evidence.implementationHash);
  const fixed = { ...options, metadataOnly: true, workerFile: implementation.path };
  const local = await storageManifest(source, fixed);
  if (local.fingerprint !== evidence.fingerprint) return null;
  const remote = await storageManifest(target, fixed);
  return remote.fingerprint === evidence.targetFingerprint ? evidence : null;
}

export async function switchStorageRoot({ source, target, configFile, journal, save,
  evidence, checkUnused, verifyMetadata = storageManifest, checkMounted = assertLiveStorage }) {
  const config = validateLiveStorage(JSON.parse(await readFile(configFile, 'utf8')));
  const mapping = config.mappings.find(m => m.source === source && m.target === target);
  const transferOnly = evidence?.algorithm === 'transfer-receipt';
  if (!mapping || !(transferOnly || evidence?.digest) || source === dirname(source) || !inside(target, config.mount)) throw Error('Invalid cutover identity');
  if (transferOnly) await assertTransferReceipt(config, journal, evidence);
  const checkOwners = checkUnused || (transferOnly ? assertTransferCutoverQuiesced : assertUnused);
  const options = { ephemeralSockets: mapping.ephemeralSockets === true, metadataOnly: true };
  if (evidence.implementationHash) options.workerFile = (await manifestSnapshot(evidence.implementationHash)).path;
  if (await realpath(source) !== source || await realpath(target) !== target) throw Error('Cutover roots must be physical directories');
  const original = await lstat(source);
  if (!original.isDirectory() || original.ino !== journal.sourceInode || original.dev !== journal.sourceDevice) throw Error('Source identity changed');
  const retainedReaders = await checkOwners([source, target]);
  if (!transferOnly && (await verifyMetadata(source, options)).fingerprint !== evidence.fingerprint) throw Error('Source changed after verification');
  const quarantine = join(dirname(source), '.aios-migrated-' + journal.id + '-' + randomUUID());
  if (await lstat(quarantine).catch(() => null)) throw Error('Quarantine already exists');
  // Durable intent precedes the rename. The app fails closed during the small alias gap.
  await save({ state: 'switching', quarantine, verification: evidence,
    ...(transferOnly ? { retainedReadOnlyIndexers: (retainedReaders || []).filter(owner => !owner.retainedOwnerKind),
      retainedSystemOwners: retainedReaders || [] } : {}) });
  mapping.active = true;
  await durableJson(configFile, config);
  try { await rename(source, quarantine); }
  catch (error) {
    mapping.active = false;
    await durableJson(configFile, config);
    await save({ state: transferOnly ? 'transfer-checked' : 'verified', quarantine: null });
    throw error;
  }
  try { await symlink(target, source); }
  catch (error) {
    if (!await lstat(source).catch(() => null)) {
      await rename(quarantine, source);
      mapping.active = false; await durableJson(configFile, config);
      await save({ state: transferOnly ? 'transfer-checked' : 'verified', quarantine: null });
    }
    throw error;
  }
  await save({ state: 'switched', switchedAt: Date.now() });
  await checkMounted(source, config);
  const finalReaders = await checkOwners([quarantine]);
  if (transferOnly) {
    for (const owner of finalReaders || []) {
      if (owner.retainedOwnerKind !== 'smb-monitor-cwd') continue;
      const previous = retainedReaders?.find(before => before.pid === owner.pid && before.started === owner.started
        && before.retainedOwnerKind === owner.retainedOwnerKind && inside(before.path, source));
      if (!previous || owner.path !== quarantine + previous.path.slice(source.length)
          || previous.cwdIdentity.inode !== owner.cwdIdentity.inode || previous.cwdIdentity.device !== owner.cwdIdentity.device) {
        throw Error('Retained SMB monitor directory identity changed; original retained');
      }
    }
    // No recursive reread and, crucially, no deletion based on a transfer receipt.
    // Preserve the exact original inode as a separately recorded recovery copy.
    const held = await lstat(quarantine);
    if (!held.isDirectory() || held.ino !== original.ino || held.dev !== original.dev
        || await readlink(source) !== target) throw Error('Cutover identity changed; original retained');
    await save({ state: 'complete', completedAt: Date.now(), reclaimedBytes: 0, sourceRetained: true,
      retainedOriginal: { path: quarantine, inode: held.ino, device: held.dev,
        reason: 'Operator skipped content verification; original retained for recovery' }, quarantine: null,
      retainedReadOnlyIndexers: (finalReaders || []).filter(owner => !owner.retainedOwnerKind),
      retainedSystemOwners: finalReaders || [] });
    return { source, target, contentVerified: false, sourceRetained: true, retainedOriginal: quarantine };
  }
  if ((await verifyMetadata(quarantine, options)).fingerprint !== evidence.fingerprint) {
    throw Error('An old writer changed the retained local copy; do not remove it');
  }
  // The exact unique quarantine inode only. This is a redundant verified copy, never a
  // project/session deletion. Runtime sockets are inventoried in the verification record.
  if (dirname(quarantine) !== dirname(source) || !quarantine.includes('.aios-migrated-' + journal.id + '-')) throw Error('Unsafe quarantine');
  const held = await lstat(quarantine);
  if (!held.isDirectory() || held.ino !== original.ino || held.dev !== original.dev
      || await readlink(source) !== target) throw Error('Cutover identity changed; local copy retained');
  await save({ state: 'reclaiming', reclamationPermissions: 'owner-rwx-directories-only' });
  // Archived build/test outputs sometimes have owner-read-only directories.
  // Only AFTER verification and the alias switch, make this exact redundant
  // quarantine traversable/removable. Never follow symlinks or change live files.
  let writableDirectories = 0;
  async function prepareDuplicate(directory) {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.dev !== original.dev) throw Error('Quarantine directory identity changed; retained');
    if ((info.mode & 0o700) !== 0o700) {
      if (info.uid !== process.getuid()) throw Error('Read-only quarantine directory has another owner; retained');
      await chmod(directory, (info.mode & 0o7777) | 0o700);
      writableDirectories++;
    }
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) await prepareDuplicate(join(directory, entry.name));
    }
  }
  await prepareDuplicate(quarantine);
  await checkOwners([quarantine]);
  const removable = await lstat(quarantine);
  if (removable.ino !== original.ino || removable.dev !== original.dev || await readlink(source) !== target) {
    throw Error('Reclamation identity changed; local duplicate retained');
  }
  await rm(quarantine, { recursive: true, force: false, maxRetries: 2 });
  await save({ state: 'complete', completedAt: Date.now(), reclaimedBytes: evidence.bytes, quarantine: null, writableDuplicateDirectories: writableDirectories });
  return { source, target, files: evidence.files, bytes: evidence.bytes, ephemeralSockets: evidence.ephemeralSockets.length };
}
