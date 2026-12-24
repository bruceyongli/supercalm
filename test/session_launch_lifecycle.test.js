import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = mkdtempSync(join(tmpdir(), 'aios-launch-lifecycle-'));
const data = join(root, 'data');
const projectPath = join(root, 'project');
const rolloutPath = join(root, 'rollouts');
mkdirSync(projectPath, { recursive: true });
mkdirSync(rolloutPath, { recursive: true });
const mock = join(root, 'tmux-mock.mjs');
const stateFile = join(root, 'tmux-state.json');
const modeFile = join(root, 'tmux-mode');
const logFile = join(root, 'tmux-log');
const raceFile = join(root, 'tmux-race-started');
const raceDoneFile = join(root, 'tmux-race-done');
const repaintFile = join(root, 'tmux-repaint-target');
writeFileSync(stateFile, '[]');
writeFileSync(modeFile, 'ok');
writeFileSync(logFile, '');
writeFileSync(mock, `#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, appendFileSync, renameSync } from 'node:fs';
const args = process.argv.slice(2);
const stateFile = process.env.MOCK_TMUX_STATE;
const modeFile = process.env.MOCK_TMUX_MODE;
const logFile = process.env.MOCK_TMUX_LOG;
const raceFile = process.env.MOCK_TMUX_RACE;
const raceDoneFile = process.env.MOCK_TMUX_RACE_DONE;
const read = () => JSON.parse(readFileSync(stateFile, 'utf8'));
// The test and other mock tmux processes poll this file during reconnect.
const write = (v) => {
  const next = stateFile + '.' + process.pid;
  writeFileSync(next, JSON.stringify([...new Set(v)]));
  renameSync(next, stateFile);
};
const val = (flag) => args[args.indexOf(flag) + 1];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
appendFileSync(logFile, JSON.stringify(args) + '\\n');
if (args[0] === 'list-sessions') {
  if (readFileSync(modeFile, 'utf8').trim() === 'relaunch-race' && !existsSync(raceFile)) {
    const name = read().find(n => n.startsWith('aios-'));
    const observed = read().filter(n => n !== name);
    writeFileSync(raceFile, 'started');
    while (read().includes(name)) await delay(10);
    while (!read().some(n => n.startsWith('aios-') && n !== name)) await delay(10);
    await delay(500);
    writeFileSync(raceDoneFile, 'done');
    process.stdout.write(observed.join('\\n')); process.exit(0);
  }
  process.stdout.write(read().join('\\n')); process.exit(0);
}
if (args[0] === 'new-session') {
  const name = val('-s');
  if (readFileSync(modeFile, 'utf8').trim() === 'relaunch-race' && existsSync(raceFile)) await delay(500);
  if (name) write([...read(), name]);
  process.exit(0);
}
if (args[0] === 'kill-session') { const name = val('-t'); write(read().filter((x) => x !== name)); process.exit(0); }
if (args[0] === 'has-session') {
  const name = val('-t');
  const mode = readFileSync(modeFile, 'utf8').trim();
  // Arm exactly one poll before resume starts. It observes the intentional no-pane gap, but withholds
  // that false result until the replacement is live — the production race that used to emit exit after resume.
  if (mode === 'relaunch-race' && !existsSync(raceFile)) {
    writeFileSync(raceFile, 'started');
    while (read().includes(name)) await delay(10);
    while (!read().some((candidate) => candidate.startsWith('aios-') && candidate !== name)) await delay(10);
    await delay(500);
    writeFileSync(raceDoneFile, 'done');
    process.exit(1);
  }
  process.exit(read().includes(name) ? 0 : 1);
}
if (args[0] === 'pipe-pane') {
  const mode = readFileSync(modeFile, 'utf8').trim();
  if (mode === 'slow-pipe') await new Promise((r) => setTimeout(r, 350));
  if (mode === 'fail-pipe') process.exit(7);
}
if (args[0] === 'display-message') process.stdout.write('codex');
if (args[0] === 'capture-pane' && existsSync(process.env.MOCK_TMUX_REPAINT)
    && val('-t') === readFileSync(process.env.MOCK_TMUX_REPAINT, 'utf8')) {
  process.stdout.write('Loading restored conversation… ' + Date.now() + '\\nMeet the latest model\\n› Explain this codebase');
}
process.exit(0);
`);
chmodSync(mock, 0o755);

process.env.AIOS_DATA = data;
process.env.AIOS_NO_LISTEN = '1';
process.env.AIOS_TMUX = mock;
process.env.AIOS_SUBMIT_DELAY = '0';
process.env.AIOS_CODEX_SESSIONS_DIR = rolloutPath;
process.env.MOCK_TMUX_STATE = stateFile;
process.env.MOCK_TMUX_MODE = modeFile;
process.env.MOCK_TMUX_LOG = logFile;
process.env.MOCK_TMUX_RACE = raceFile;
process.env.MOCK_TMUX_RACE_DONE = raceDoneFile;
process.env.MOCK_TMUX_REPAINT = repaintFile;

const store = await import('../src/store.js');
const { BOOT_ID } = await import('../src/config.js');
const { queueLaunch, killSession, discover, resume, resumeForOperator, noteReply } = await import('../src/sessions.js');
const { createAttentionReport, dismissAttention, getAttentionDismissal } = await import('../src/attention_store.js');
const project = store.createProject({ id: 'p_launch', name: 'Launch lifecycle', path: projectPath });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// These transitions launch several real Node mock-tmux processes. A busy host
// running the full release suite can spend more than 2.5s scheduling them; the
// assertions below test lifecycle ordering, not that incidental wall-clock speed.
async function waitFor(fn, label, timeout = 10000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const value = fn();
    if (value) return value;
    await delay(20);
  }
  throw new Error('timeout waiting for ' + label);
}
const calls = () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
const names = () => JSON.parse(readFileSync(stateFile, 'utf8'));
await waitFor(() => calls().some((args) => args[0] === 'list-sessions'), 'initial discovery');
// The mock records list-sessions before execFile's callback resumes discover(). Let that one boot
// reconciliation fully return before creating an in-process queued launch (otherwise the test itself
// looks exactly like a service restart between durable reservation and background completion).
await delay(250);

// A failure after new-session must leave neither a live pane nor a pending placeholder in durable state.
writeFileSync(modeFile, 'fail-pipe');
const failedStart = queueLaunch({ project, tool: 'codex', task: 'fail after tmux creation' });
assert.ok(!failedStart.tmux.startsWith('pending-'), 'real tmux identity is persisted synchronously');
const failed = await waitFor(() => store.getSession(failedStart.id)?.status === 'error' && store.getSession(failedStart.id), 'failed launch cleanup');
assert.match(failed.summary, /Launch failed/);
assert.ok(!names().includes(failed.tmux), 'post-create failure kills the real pane');
assert.ok(calls().some((args) => args[0] === 'kill-session' && args.includes(failed.tmux)), 'cleanup targeted the persisted name');

// Kill while pipe setup is still in flight. The route helper cancels the ticket and targets the same
// durable name; completion observes cancellation and cannot resurrect Working.
writeFileSync(modeFile, 'slow-pipe');
const pending = queueLaunch({ project, tool: 'codex', task: 'kill during launch' });
await waitFor(() => names().includes(pending.tmux), 'partially-created pane');
await killSession(pending.id);
await delay(500);
assert.equal(store.getSession(pending.id).status, 'exited');
assert.equal(store.getSession(pending.id).desired_status, 'exited', 'explicit kill is durable and cannot reboot-recover');
assert.ok(!names().includes(pending.tmux), 'kill-during-launch leaves no pane behind');

// A service restart has no background launch continuation. If the durable Starting pane exists,
// discovery retires it and records an actionable error instead of registering it forever.
writeFileSync(modeFile, 'ok');
store.createSession({ id: 's_restart_launch', project_id: project.id, tool: 'codex', tmux: 'aios-restart-partial', status: 'starting' });
writeFileSync(stateFile, JSON.stringify([...names(), 'aios-restart-partial']));
await discover();
assert.equal(store.getSession('s_restart_launch').status, 'error');
assert.equal(store.getSession('s_restart_launch').desired_status, 'error');
assert.ok(!names().includes('aios-restart-partial'), 'restart recovery kills a partially-created pane');

// A host reboot loses tmux but not SQLite. Missing working/waiting panes must relaunch their exact
// conversations and restore the durable visible state; an explicit exited session must stay stopped.
store.createSession({ id: 's_reboot_working', project_id: project.id, tool: 'codex', tmux: 'gone-working', status: 'working' });
store.createSession({ id: 's_reboot_waiting', project_id: project.id, tool: 'codex', tmux: 'gone-waiting', status: 'waiting' });
const prebootActivity = Date.now() - 30 * 86400_000;
store.updateSession('s_reboot_working', { last_activity: prebootActivity });
store.updateSession('s_reboot_waiting', { last_activity: prebootActivity });
store.updateSession('s_reboot_waiting', { question: 'Choose the deployment target', summary: 'Deployment target needed', category: 'decision' });
store.createSession({ id: 's_explicit_stop', project_id: project.id, tool: 'codex', tmux: 'gone-stopped', status: 'exited', desired_status: 'exited', status_reason: 'operator-stop' });
await discover();
const rebootWorking = store.getSession('s_reboot_working');
const rebootWaiting = store.getSession('s_reboot_waiting');
assert.equal(rebootWorking.status, 'working');
assert.equal(rebootWorking.desired_status, 'working');
assert.equal(rebootWorking.runtime_status, 'running');
assert.equal(rebootWorking.runtime_boot_id, BOOT_ID);
assert.ok(names().includes(rebootWorking.tmux), 'working session gets a replacement pane');
assert.equal(rebootWaiting.status, 'waiting', 'Needs You state survives process recovery');
assert.equal(rebootWaiting.desired_status, 'waiting');
assert.equal(rebootWaiting.runtime_status, 'running');
assert.equal(rebootWaiting.question, 'Choose the deployment target');
assert.equal(rebootWaiting.last_activity, prebootActivity, 'restoring an idle pane is not new work');
assert.equal(rebootWorking.last_activity, prebootActivity, 'resume itself is not work even for a working pane');
assert.equal(JSON.parse(store.eventsFor('s_reboot_waiting', 10).find(e => e.type === 'boot-recovery-start').payload).previous_last_activity,
  prebootActivity, 'checkpoint retains the exact pre-reboot activity');
assert.ok(names().includes(rebootWaiting.tmux), 'waiting session is ready to accept the eventual reply');
assert.equal(store.getSession('s_explicit_stop').status, 'exited');
assert.ok(!names().includes('gone-stopped'), 'explicitly stopped session is not restarted');
assert.equal(store.eventsFor('s_reboot_working', 10)[0]?.type, 'boot-recovery-complete');

// Repaint several startup frames beyond the original first-snapshot special case. Neither the age,
// report count nor a cross-device dismissal may move; a real reply must release the guard immediately.
const report = createAttentionReport(rebootWaiting.id, 'Deployment target needed').message;
dismissAttention(rebootWaiting.id, report.id);
writeFileSync(repaintFile, rebootWaiting.tmux);
const captures = () => calls().filter(args => args[0] === 'capture-pane' && args.includes(rebootWaiting.tmux)).length;
const initialCaptures = captures();
await waitFor(() => captures() >= initialCaptures + 4, 'multiple startup repaint polls', 20000);
await delay(200);
assert.equal(store.getSession(rebootWaiting.id).status, 'waiting');
assert.equal(store.getSession(rebootWaiting.id).last_activity, prebootActivity);
assert.equal(getAttentionDismissal(rebootWaiting.id).report_id, report.id);
assert.equal(store.messagesFor(rebootWaiting.id).filter(m => m.direction === 'out').length, 1);
noteReply(rebootWaiting.id);
assert.equal(store.getSession(rebootWaiting.id).status, 'working');
assert.ok(store.getSession(rebootWaiting.id).last_activity > prebootActivity);
rmSync(repaintFile);

// A failed recovery remains durably recoverable, but records its bounded attempt. A later boot pass
// can retry and resets the budget only after the replacement pane is actually established.
writeFileSync(modeFile, 'fail-pipe');
store.createSession({ id: 's_reboot_retry', project_id: project.id, tool: 'codex', tmux: 'gone-retry', status: 'working' });
await discover();
const firstRecoveryFailure = store.getSession('s_reboot_retry');
assert.equal(firstRecoveryFailure.status, 'error');
assert.equal(firstRecoveryFailure.desired_status, 'working');
assert.equal(firstRecoveryFailure.runtime_status, 'error');
assert.equal(firstRecoveryFailure.recovery_attempts, 1);
writeFileSync(modeFile, 'ok');
await discover();
assert.equal(store.getSession('s_reboot_retry').status, 'working');
assert.equal(store.getSession('s_reboot_retry').recovery_attempts, 0);
await killSession('s_reboot_working');
await killSession('s_reboot_waiting');
await killSession('s_reboot_retry');

// A settings/model relaunch intentionally kills and recreates the pane. Reproduce a poll that sees that
// gap but returns only after resume has published the replacement: its stale result must not retire it.
writeFileSync(modeFile, 'ok');
const switching = queueLaunch({ project, tool: 'codex', task: 'survive a model relaunch race' });
await waitFor(() => store.getSession(switching.id)?.status === 'working', 'switching session launch');
rmSync(raceFile, { force: true });
rmSync(raceDoneFile, { force: true });
writeFileSync(modeFile, 'relaunch-race');
await waitFor(() => existsSync(raceFile), 'poll race arm');
await resume(switching.id, { force: true });
assert.ok(store.getSession(switching.id).last_activity > switching.last_activity, 'explicit model/settings resume remains real activity');
await waitFor(() => existsSync(raceDoneFile), 'stale poll completion');
await delay(100);
assert.equal(store.getSession(switching.id).status, 'working', 'stale pre-relaunch poll cannot mark replacement exited');
assert.ok(names().includes(store.getSession(switching.id).tmux), 'replacement pane remains alive');
const latestLifecycle = store.eventsFor(switching.id, 10).filter((event) => event.type === 'resume' || event.type === 'exit');
assert.equal(latestLifecycle[0]?.type, 'resume', 'no exit event may follow the successful resume');

writeFileSync(modeFile, 'ok');
const remoteWorktree = join(root, 'offline-worktree');
const mount = join(root, 'mounts', 'remote-volume');
const target = join(mount, 'worktree'), statusFile = join(data, 'mount-status.json');
const cfg = join(data, 'live-storage.json');
symlinkSync(target, remoteWorktree);
const original = store.createSession({ id: 's_legacy', title: 'Original conversation', tool: 'codex',
  tmux: 'gone-legacy', project_id: project.id, status: 'exited' });
store.updateSession(original.id, { codex_uuid: '11111111-2222-4333-8444-555555555555', worktree_path: remoteWorktree });
store.addMessage(original.id, 'in', 'text', 'A locally saved message');
writeFileSync(cfg, JSON.stringify({ version: 1, id: 'fixture', mount, statusFile, mappings: [{ source: remoteWorktree, target, active: true }] }));
const check = setInterval(() => {
  if (existsSync(statusFile + '.reconnect')) writeFileSync(statusFile, JSON.stringify({ id: 'fixture', checkedAt: Date.now(), available: false }));
}, 50);
await assert.rejects(resume(original.id), error => error.code === 'storage-unavailable');
const previous = store.getSession(original.id);
const delayed = store.createSession({ id: 's_delayed_storage', tool: 'codex', tmux: 'gone-delayed',
  project_id: project.id, status: 'waiting', desired_status: 'waiting' });
store.updateSession(delayed.id, { worktree_path: remoteWorktree });
await discover();
assert.equal(store.getSession(delayed.id).recovery_attempts, 0, 'waiting for storage preserves the boot recovery budget');
assert.equal(store.getSession(delayed.id).desired_status, 'waiting');
const [first, second] = await Promise.all([resumeForOperator(original.id), resumeForOperator(original.id)]);
assert.equal(first.id, original.id);
assert.equal(first.tmux, second.tmux);
assert.equal(first.parent_session_id, null);
assert.equal(first.project_id, project.id);
assert.ok(!store.getSession('s_local_legacy'));
assert.ok(!store.getProject('p_local_legacy'));
assert.equal(first.status, 'working');
assert.equal(first.codex_uuid, null);
assert.equal(JSON.parse(first.local_resume).original.codex_uuid, previous.codex_uuid);
assert.equal(JSON.parse(first.local_resume).original.worktree_path, remoteWorktree);
assert.equal(readlinkSync(remoteWorktree), target);
assert.equal(existsSync(target), false);
assert.equal(store.messagesFor(original.id).length, 1);
const notes = join(data, 'local-continuations', first.id, 'context.md');
assert.match(readFileSync(notes, 'utf8'), /A locally saved message/);
const launchScript = readFileSync(join(data, 'launch', first.id + '.sh'), 'utf8');
assert.ok(launchScript.includes('CODEX_HOME=') && launchScript.includes('AIOS_NO_DEPLOY=1'));
assert.ok(!launchScript.includes(previous.codex_uuid));
assert.ok(launchScript.includes(notes));
assert.doesNotMatch(launchScript, /--last|A locally saved message/);
assert.equal((await resumeForOperator(original.id)).tmux, first.tmux);
clearInterval(check);

await killSession(original.id);
writeFileSync(join(first.worktree_path, 'local-change'), 'retained');
rmSync(cfg);
store.updateSession(delayed.id, { worktree_path: null });
const later = await resumeForOperator(original.id);
assert.equal(later.id, original.id);
assert.equal(later.worktree_path, first.worktree_path);
assert.equal(readFileSync(join(later.worktree_path, 'local-change'), 'utf8'), 'retained');
assert.ok(existsSync(notes));
await waitFor(() => names().includes(store.getSession(delayed.id).tmux), 'automatic recovery after storage reconnects', 30000);
assert.equal(store.getSession(delayed.id).desired_status, 'waiting');

console.log('session_launch_lifecycle.test ok');
process.exit(0);
