// Review legacy, unscoped QA output separately from stopped-session disposal.
// No client path, file age or cleanup rule is accepted. Plans live only on the
// owning executor, and a restart or handoff requires a new inspection.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { DATA_DIR, ROOT } from './config.js';
import { getSession, listProjects, listSessions, addEvent } from './store.js';
import { remoteSession, EXECUTION_NODE } from './execution_identity.js';
import { assertExecutionAvailable } from './execution_routing.js';
import { assertStorageSessionAvailable } from './storage_maintenance.js';
import { expectedStoragePath, storageMigrationProtected } from './live_storage.js';
import { sessionStoragePaths } from './session_storage.js';
import { withSessionCleanup } from './session_cleanup_lock.js';
import { currentDiskCapacity } from './disk_pressure.js';
import { sessionHasProtectedJobs } from './scratch_jobs.js';
import { localBuildStorageRoot } from './local_build_jobs.js';
import { sampleHostResources } from './resource_usage.js';
import { storageInventory, isInside, canScanStorage, withDiskSlot } from './disk_storage.js';

function refuse(message) { throw Object.assign(Error(message), { status: 409 }); }

function inspect(request) {
  return new Promise((accept, reject) => {
    const worker = execFile('python3', ['-IB', join(ROOT, 'scripts', 'session-scratch.py')],
      { timeout: 10 * 60_000, maxBuffer: 8 * 1024 ** 2, killSignal: 'SIGKILL' }, (error, output) => {
        if (error) return reject(Error(request.items
          ? 'Cleanup interrupted. Some items may have been removed. Scan again to check.'
          : 'Scan incomplete. Check local storage and the scan limits, then retry.'));
        try { accept(JSON.parse(output)); } catch (err) { reject(err); }
      });
    worker.stdin.on('error', () => {}); // execFile reports a missing or failed worker.
    worker.stdin.end(JSON.stringify(request));
  });
}

function owner(id) {
  const s = getSession(id);
  if (!s || remoteSession(s) || s.execution_dormant) refuse('Session unavailable on this device.');
  assertExecutionAvailable(id);
  assertStorageSessionAvailable(id);
  if (!canScanStorage()) refuse('Storage review paused during a device transfer.');
  return s;
}

async function scope(id) {
  const s = owner(id);
  const root = sessionStoragePaths(id).tmp;
  if (storageMigrationProtected(root) || expectedStoragePath(root) !== root
      || isInside(root, join(homedir(), 'proxy'))) refuse('Only local, unmigrated session scratch can be reviewed.');
  const info = await lstat(root).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (!info) refuse('No local temporary directory on this device.');
  if (!info.isDirectory() || (await realpath(root)) !== root || info.dev !== (await lstat(DATA_DIR)).dev)
    refuse('Redirected or nonlocal temporary storage is protected.');
  const paths = [...listProjects().map(p => p.path), ...listSessions().map(row => row.worktree_path), ROOT];
  if (paths.some(p => p && isInside(resolve(p), root))) refuse('Scratch contains a project or worktree.');
  const builds = localBuildStorageRoot();
  if (isInside(builds, root) || isInside(root, builds)) refuse('Local builds have their own retention policy.');
  if ((await sampleHostResources()).level === 'critical') refuse('Scan deferred during critical host load.');
  return { root, identity: [info.dev, info.ino], owner: [s.execution_node, s.project_id, s.started_at] };
}

// Local-only consent, keyed to the exact owner and scratch inode. The controller
// never enables this for an entire fleet, and a replacement root cannot inherit it.
const policyPath = join(DATA_DIR, 'scratch-cache-policy.json');
function policies() {
  try { return new Map(JSON.parse(readFileSync(policyPath, 'utf8'))); }
  catch (e) { if (e.code === 'ENOENT') return new Map(); throw e; }
}
function savePolicy(id, policy) {
  const all = policies();
  if (policy) all.set(id, policy); else all.delete(id);
  const tmp = policyPath + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify([...all]), { flag:'wx', mode:0o600 });
  renameSync(tmp, policyPath);
}

export function createScratchReview({ age = 86400, autoAge = 3 * 86400, sample = sampleHostResources } = {}) {
  const plans = new Map();
  let busy = false;
  const ttl = 20 * 60_000;
  function state(id) {
    const p = plans.get(id);
    const policy = policies().get(id);
    const auto = { enabled:!!policy, last:policy?.last || null };
    if (!p || p.expires < Date.now()) return { state: 'idle', auto };
    const { scope, stamps, ...external } = p;
    if (p.state === 'cleaning' || p.state === 'scanning') return { id:p.id, state:p.state, quick:p.quick, auto };
    return { ...external, auto };
  }
  function launch(plan, phase, work) {
    if (busy) refuse('Another scratch review is running on this device. Try again shortly.');
    busy = true;
    plan.state = phase;
    plan.expires = Infinity;
    plans.set(plan.session, plan);
    withDiskSlot(work).then(result => Object.assign(plan, result),
      error => Object.assign(plan, { state: 'failed', error: error.message }))
      .finally(() => { plan.expires = Date.now() + ttl; busy = false; });
    return { state: phase, id: plan.id, quick:plan.quick };
  }
  // Quick cleanup is one explicit, server-owned operation. Closing a tab or
  // switching sessions cannot interrupt it or change its target. Scan remains
  // read-only even if a client posts the quick request body to /scan.
  function quick(id, body) {
    if (body?.confirm !== true) refuse('Explicit cache cleanup confirmation is required.');
    owner(id);
    const p = plans.get(id);
    if (p && p.state === 'ready' && p.expires > Date.now()) {
      // Publish the operation type even while waiting for a disk slot so
      // duplicate clicks join this job instead of reporting a review conflict.
      const plan = { ...p, quick:true };
      return launch(plan, 'cleaning', () => clearCaches(id, plan, plan));
    }
    return startScan(id, true);
  }
  async function clearCaches(id, plan, result) {
    if (!result.handles) refuse('Could not verify open files. Nothing was removed.');
    const items = [];
    for (const [index, row] of result.rows.entries()) {
      if (row.reason) continue;
      const mode = row.kind === 'profile' && row.cache > 0 ? 'cache' : row.kind === 'build' ? 'build' : null;
      if (mode) items.push({ ...row, mode, stamp: row.stamp || plan.stamps[index] });
    }
    if (!items.length) {
      delete plan.rows; delete plan.stamps;
      return { state:'done', estimated:0, removed:0, available:currentDiskCapacity().available_bytes, skipped:[], errors:result.errors };
    }
    plan.state = 'cleaning';
    return { ...await remove(id, plan, items), errors:result.errors };
  }
  function startScan(id, quick) {
    owner(id);
    if (busy && ['scanning','cleaning'].includes(plans.get(id)?.state)) {
      if (quick && !plans.get(id).quick) refuse('Wait for the current review to finish.');
      return state(id);
    }
    if (busy) refuse('Another scratch review is running on this device.');
    plans.delete(id);
    for (const [k, p] of plans) if (p.expires < Date.now()) plans.delete(k);
    if (plans.size >= 8) plans.delete(plans.keys().next().value);
    const plan = { id: randomUUID(), session: id, device: EXECUTION_NODE, quick };
    return launch(plan, 'scanning', async () => {
      plan.scope = await scope(id);
      const result = await inspect({ ...plan.scope, age });
      owner(id);
      if (quick) return clearCaches(id, plan, result);
      // Keep the fingerprint server-side. Clients can only select indexes.
      result.rows.sort((a,b) => b.bytes - a.bytes);
      const rows = result.rows.map(({ stamp, ...row }, index) => ({ ...row, index }));
      plan.stamps = result.rows.map(r => r.stamp);
      return { ...result, rows, state: 'ready', checked_at: Date.now(),
        available: currentDiskCapacity().available_bytes };
    });
  }
  function cleanup(id, body) {
    owner(id);
    const p = plans.get(id);
    if (!p || !p.id || p.id !== body.plan || p.expires < Date.now()) refuse('Scan expired. Review a fresh scan.');
    if (body.confirm !== true) refuse('Explicit cleanup confirmation is required.');
    if (p.state === 'done' || p.state === 'cleaning') return state(id);
    if (p.state !== 'ready' || !Array.isArray(body.selection) || !body.selection.length
        || body.selection.length > p.rows.length) refuse('Review your selection.');
    const seen = new Set();
    const items = body.selection.map(({ index, mode }) => {
      const row = p.rows[index];
      if (!Number.isInteger(index) || !row || seen.has(index) || row.reason
          || !(mode === 'cache' && row.cache || mode === row.kind)) refuse('Invalid or protected item.');
      seen.add(index);
      return { ...row, stamp: p.stamps[index], mode };
    });
    if (items.some(i => i.mode === 'profile') && body.includeState !== true)
      refuse('Acknowledge loss of test browser data.');
    return launch(p, 'cleaning', () => remove(id, p, items));
  }
  function remove(id, p, items, policy = null) {
    return withSessionCleanup(id, async () => {
      const current = await scope(id);
      if (JSON.stringify(current) !== JSON.stringify(p.scope)) refuse('Session storage changed. Scan again.');
      // A retained job in tmp/jobs never owns a sibling cache. The scanner
      // also excludes this subtree and rechecks every open handle and stamp.
      if (items.some(item => isInside(resolve(current.root, item.path), join(current.root, 'jobs'))))
        refuse('Managed jobs have their own retention policy.');
      if (policy && await sessionHasProtectedJobs(id)) refuse('Automatic cleanup deferred.');
      owner(id);
      if (policy && ((await sample()).level !== 'healthy' || owner(id).status !== 'waiting'
          || policies().get(id)?.token !== policy.token)) refuse('Automatic cleanup deferred.');
      const before = currentDiskCapacity().available_bytes;
      addEvent(id, 'scratch-review-started', { plan: p.id, count: items.length, automatic: !!policy });
      const { results } = await inspect({ ...current, age: policy ? autoAge : age, items });
      const after = currentDiskCapacity().available_bytes;
      const removed = items.filter((_, i) => results[i] === 'removed');
      const receipt = { state: 'done', removed: removed.length, available: after,
        estimated: removed.reduce((sum, r) => sum + (r.mode === 'cache' ? r.cache : r.bytes), 0),
        net: Number.isFinite(before) && Number.isFinite(after) ? after - before : null,
        skipped: items.flatMap((r,i) => results[i] === 'removed' ? [] : [{ path: r.path, reason: results[i] }]) };
      storageInventory.invalidate();
      addEvent(id, 'scratch-review-complete', { ...receipt, plan: p.id, skipped: receipt.skipped.length });
      delete p.rows; delete p.stamps;
      return receipt;
    });
  }
  async function setPolicy(id, body) {
    owner(id);
    if (body.enabled === true && body.confirm === true) {
      const target = await scope(id);
      savePolicy(id, { token: randomUUID(), target, next: 0 });
    } else if (body.enabled === false) savePolicy(id, null);
    else refuse('Enable browser cache maintenance explicitly.');
    addEvent(id, 'scratch-cache-policy', { enabled: body.enabled });
    return state(id).auto;
  }
  async function sweep() {
    if (busy) return;
    const now = Date.now();
    const candidate = [...policies()].filter(([id,p]) => p.next <= now
      && getSession(id)?.status === 'waiting' && !(plans.get(id)?.expires > now))
      .sort((a,b) => a[1].next - b[1].next)[0];
    if (!candidate) return;
    const [id, policy] = candidate;
    busy = true;
    try {
      if ((await sample()).level !== 'healthy') return;
      if (policies().get(id)?.token !== policy.token) return;
      policy.next = now + 6 * 3600_000;
      savePolicy(id, policy);
      const target = await scope(id);
      if (JSON.stringify(target) !== JSON.stringify(policy.target)) {
        if (policies().get(id)?.token === policy.token) savePolicy(id, null);
        return;
      }
      if (await sessionHasProtectedJobs(id)) return;
      const receipt = await withDiskSlot(async () => {
        const { rows, handles, errors } = await inspect({ ...target, age: autoAge });
        if (!handles || errors) refuse('Incomplete automatic inventory.');
        const items = rows.filter(r => r.kind === 'profile' && !r.reason && r.cache > 0)
          .slice(0,100).map(r => ({ ...r, mode:'cache' }));
        if (!items.length) return { estimated:0, removed:0 };
        return remove(id, { id: randomUUID(), scope:target }, items, policy);
      });
      if (policies().get(id)?.token === policy.token) {
        policy.last = { at:Date.now(), estimated:receipt.estimated, removed:receipt.removed };
        savePolicy(id, policy);
      }
    } finally { busy = false; }
  }
  return { scan: id => startScan(id, false), quick, state, cleanup, setPolicy, sweep };
}

export const scratchReview = createScratchReview();
