// The controller coordinates one existing handoff at a time. Inspection never
// touches tmux, starts an agent, or enters the mutating stopped-session guard.
import { createHash } from 'node:crypto';
import { stat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { migrationError } from './execution_identity.js';

const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const GiB = 1024 ** 3;
const stopped = s => ['exited','error'].includes(s.status) && s.desired_status === 'exited'
  && s.runtime_status === 'exited' && !s.execution_dormant;
const changed = () => migrationError('The project or its sessions changed. Check again before continuing.');
const active = phase => phase && !['complete','failed','cancelled'].includes(phase);
const identity = s => [s.id, s.parent_session_id, s.tool, s.execution_node, s.worktree_path,
  s.execution_transfer, s.execution_history_only, s.codex_uuid, s.claude_transcript];

// Return only device-local observations, never transcripts, credentials or file paths.
export async function inspectWorkerProject(store, node, id, verifyNative) {
  const project = store.getProject(id);
  const local = async path => path && await stat(path).then(s => s.isDirectory(), () => false);
  const sessions = [];
  for (const s of store.db.prepare('SELECT * FROM sessions WHERE project_id=? ORDER BY id').all(id)) {
    const checkout = !!(s.worktree_path && await local(s.worktree_path)
      && await stat(join(s.worktree_path,'.git')).then(f => f.isDirectory() || f.isFile(), () => false));
    const native = s.execution_history_only || !['codex','claude'].includes(s.tool)
      ? null : await verifyNative(s).then(()=>true,()=>false);
    sessions.push({ id:s.id, native, identity:digest(identity(s)), checkout, dormant:!!s.execution_dormant });
  }
  return { node, project:id, ready:!!(project?.execution_node === node && await local(project.path)), sessions };
}

function inventory(store, id) {
  const project = store.getProject(id);
  if (!project) throw migrationError('Project not found','project-missing',404);
  const sessions = store.db.prepare(`SELECT s.*,o.id AS op,o.phase,o.node AS target,o.kind,o.error AS failure,
      CASE WHEN o.phase='failed' THEN json_extract(o.detail,'$.preserveHistory') END AS preserve
    FROM sessions s LEFT JOIN execution_operations o ON o.id=(
      SELECT id FROM execution_operations WHERE session_id=s.id ORDER BY created_at DESC,rowid DESC LIMIT 1
    ) WHERE s.project_id=? ORDER BY s.id`).all(id);
  return { project, sessions };
}

export function hostMigrations({ store, devices, probe, source, move, place }) {
  const jobs = new Map();
  const read = (id, selected) => {
    const { project:p, sessions } = inventory(store,id);
    const job = jobs.get(id);
    const targets = devices().filter(d=>!d.local).map(d=>({
      id:d.id, label:d.label, online:d.online, free:d.health?.disk?.available_bytes ?? null,
    }));
    const owner = p.execution_node || 'local';
    const launch = p.launch_node || (owner !== 'local' ? owner : null);
    const device = selected || job?.device || launch || sessions.find(s=>s.target && s.phase !== 'cancelled')?.target
      || sessions.find(s=>s.execution_node && s.execution_node !== 'local')?.execution_node
      || targets.find(d=>d.online)?.id || targets[0]?.id || '';
    const target = targets.find(d=>d.id === device);
    const blockers = [];
    if (p.lifecycle !== 'persistent') blockers.push('Only permanent projects can change hosts.');
    if (!sessions.length) blockers.push('No sessions to move. Choose a device under Directory for new work.');
    if (!target) blockers.push('Pair an execution device in Settings first.');
    else if (!target.online) blockers.push('Device offline. Reconnect it before checking the project.');
    if (owner !== 'local' && owner !== device || p.launch_node && p.launch_node !== device)
      blockers.push('This project already has another execution or launch host. A separate device-to-device handoff is required.');
    const rows = sessions.map(s=>{
      const here = !!device && s.execution_node === device;
      const retry = s.phase === 'failed' && s.kind === 'move' && s.target === device && !s.preserve && !here;
      let issue;
      if (active(s.phase)) issue = 'Transfer in progress';
      else if (s.execution_dormant) issue = 'Staged copy needs recovery';
      else if (s.execution_node && s.execution_node !== 'local' && !here) issue = 'Owned by another worker';
      else if (s.phase === 'failed' && !retry) issue = 'Resolve the previous transfer on its original device';
      else if (!here && !stopped(s)) issue = 'Stop this session when its work is safe';
      else if (!here && !['codex','claude'].includes(s.tool)) issue = 'Native resume unsupported. Review history preservation separately';
      else if (!here && s.tool === 'codex' && !s.codex_uuid) issue = 'Missing Codex conversation ID';
      return { id:s.id, title:s.title || s.id, parent:s.parent_session_id, tool:s.tool, state:s.status,
        stamp:digest([identity(s),here ? null : s.revision,s.op,s.phase]),
        host:s.execution_node || 'local', here, history:!!s.execution_history_only, issue, retry,
        phase:s.phase, operation:s.op, failure:s.failure };
    });
    const remaining = rows.filter(s=>!s.here);
    if (remaining.length && target?.free != null && target.free < 10*GiB) blockers.push('The receiver needs at least 10 GiB free plus room for the transfer.');
    const external = store.db.prepare(`SELECT count(*) AS n FROM sessions c JOIN sessions p ON p.id=c.parent_session_id
      WHERE p.project_id=? AND c.project_id IS NOT ?`).get(id,id).n;
    if (external) blockers.push(`${external} linked helpers belong to other projects. Review their ownership separately.`);
    const binding = digest([id,p.path,device,p.lifecycle,p.launch_node,owner]);
    const scope = digest([id,p.path,device,sessions.map(identity)]);
    const token = digest([binding,external,rows.map(s=>s.stamp)]);
    const review = store.db.prepare('SELECT checked_at,evidence FROM host_migration_reviews WHERE project_id=? AND device=? AND scope=?')
      .get(id,device,scope);
    const busy = !!job?.running || sessions.some(s=>active(s.phase));
    return { id, owner, launch, targets, device, rows, blockers, token, binding, scope, review, busy,
      job:job?.device===device ? job : null, pending:remaining.length, placed:owner===device && !remaining.length };
  };

  async function inspect(id, device) {
    const plan = read(id,device);
    if (plan.busy || plan.blockers.length) return plan;
    const { project, sessions } = inventory(store,id);
    const report = await probe(plan.device,id,project.launch_node === plan.device);
    if (report.node !== plan.device || report.project !== id) throw migrationError('Wrong execution device or project.');
    if (project.launch_node === plan.device && !report.launchHead) plan.blockers.push('Cannot verify the registered launch repository. Check its local Git history.');
    if (plan.pending && !(report.free >= 10 * GiB)) plan.blockers.push('Cannot confirm 10 GiB free on the destination.');
    if (!plan.pending && !report.ready) plan.blockers.push('The project directory on the destination is unavailable.');
    if (plan.pending) {
      const root = await realpath(project.path).catch(()=>null);
      const proxy = await realpath(join(homedir(),'proxy')).catch(()=>join(homedir(),'proxy'));
      if (!root || root === proxy || root.startsWith(proxy+'/')) plan.blockers.push('The project directory is unavailable or protected.');
    }
    const dest = new Map(report.sessions.map(row=>[row.id,row]));
    const tools = new Set();
    for (const [i,s] of sessions.entries()) {
      const row = plan.rows[i], observed = dest.get(s.id);
      dest.delete(s.id);
      if (!row.history && ['codex','claude'].includes(s.tool)) tools.add(s.tool);
      if (row.issue) continue;
      if (row.here) {
        if (!observed || observed.dormant || observed.identity !== digest(identity(s))) row.issue = 'Session identity or parent differs on the device';
        else if (!row.history && !observed.checkout) row.issue = 'Checkout unavailable on the device';
        else if (['codex','claude'].includes(s.tool) && !row.history && observed.native !== true) row.issue = 'Check the original native conversation on the device';
      } else if (observed && !(row.retry && observed.dormant)) row.issue = 'Conflicting destination session';
      else if (!plan.blockers.length) {
        try { await source(s,project); }
        catch (error) { row.issue = error.code?.startsWith('execution-') ? error.message : 'Check the original workspace and native transcript'; }
      }
    }
    if (dest.size) plan.blockers.push('Extra sessions on the device. Wait for synchronization and check again.');
    for (const tool of tools) if (!report.tools?.[tool]) plan.blockers.push(`Cannot verify the ${tool} CLI on this device.`);
    const current = read(id,plan.device);
    if (plan.token !== current.token || current.busy || current.blockers.length) throw changed();
    plan.checked = { at:Date.now(), free:report.free, tools:report.tools, launchHead:report.launchHead };
    return plan;
  }

  async function drain(plan, job, rebuild) {
    const { id, device } = plan;
    try {
      let expected = plan.token;
      for (const row of plan.rows.filter(s=>!s.here)) {
        if (job.pause) break;
        const now = read(id,device);
        if (now.token !== expected || now.blockers.length || now.rows.some(s=>s.issue)) throw changed();
        // move reserves the operation synchronously before yielding. All actual
        // transport, source rechecks, leases and activation use the normal runner.
        const result = await move(row,device,rebuild);
        if (result.phase !== 'complete') throw migrationError(result.error || 'Transfer stopped. Review this session.');
        const next = read(id,device);
        if (next.binding !== now.binding || !next.rows.find(s=>s.id===row.id)?.here
            || next.rows.length !== now.rows.length || next.rows.some((s,i)=>s.id !== now.rows[i].id ||
              s.id !== row.id && s.stamp !== now.rows[i].stamp))
          throw changed();
        expected = next.token;
      }
    } catch (e) { job.error = e.message; }
    finally { job.running = false; }
  }

  async function act(id, body) {
    if (!body || !body.device || typeof body.device !== 'string') throw migrationError('Choose a device.');
    const { action, device } = body;
    const job = jobs.get(id);
    if (action === 'pause' && job?.running && job.device === device) {
      job.pause = true;
      return read(id,device);
    }
    const plan = await inspect(id,device);
    const current = read(id,device);
    if (!plan.checked || plan.token !== body.token || current.token !== body.token || current.busy || current.blockers.length) throw changed();
    if (plan.blockers.length || plan.rows.some(s=>s.issue)) throw migrationError('Resolve the listed issues and check again.');
    if (action === 'move' && plan.pending && body.prepared === true) {
      const run = { device, running:true };
      jobs.set(id,run);
      void drain(plan,run,body.rebuild === true);
    } else if (action === 'verify' && !plan.pending && [body.data,body.runtime,body.workflow,body.rollback].every(v=>v===true)
        && typeof body.evidence === 'string' && body.evidence.trim() && body.evidence.length<=1000) {
      store.db.exec('BEGIN IMMEDIATE');
      try {
        if (!plan.placed) place(id,device);
        store.db.prepare('INSERT OR REPLACE INTO host_migration_reviews VALUES(?,?,?,?,?)')
          .run(id,device,plan.scope,Date.now(),body.evidence.trim());
        store.db.exec('COMMIT');
      } catch (error) { store.db.exec('ROLLBACK'); throw error; }
      jobs.delete(id);
    } else throw migrationError('Review the handoff checklist before continuing.');
    return read(id,device);
  }
  return { read, inspect, act };
}
