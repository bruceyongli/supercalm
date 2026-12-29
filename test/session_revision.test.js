import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.AIOS_DATA = await mkdtemp(join(tmpdir(), 'aios-session-revision-'));
const store = await import('../src/store.js');
const { projectSession, sessionStatusPayload } = await import('../src/session_projection.js');

const first = projectSession(store.createSession({
  id: 's_revision',
  project_id: null,
  parent_session_id: 's_parent',
  tool: 'codex',
  tmux: 'tmux-revision',
  status: 'starting',
}));
assert.equal(first.revision, 1);
assert.equal(first.desired_status, 'starting');
assert.equal(first.runtime_status, 'starting');
assert.ok(first.runtime_boot_id);
const second = projectSession(store.updateSession('s_revision', { status: 'working' }));
assert.equal(second.revision, 2);
assert.equal(second.desired_status, 'working');
assert.equal(second.runtime_status, 'running');
assert.equal(store.updateSession('s_revision', { summary: 'progress' }).revision, 3);
const event = sessionStatusPayload(second, { previousStatus: 'starting', source: 'test', ts: 42 });
assert.equal(event.revision, 2);
assert.equal(event.status, 'working');
assert.equal(event.previousStatus, 'starting');
assert.equal(event.ts, 42);
assert.equal(event.desired_status, 'working');
assert.equal(event.runtime_status, 'running');
assert.equal(event.parent_session_id, 's_parent', 'live SSE retains explicit ownership, not only full snapshots');

const beforeHeartbeatRevision = store.getSession('s_revision').revision;
assert.equal(store.touchSessionRuntime('s_revision', 'test-boot', 99), true);
assert.equal(store.getSession('s_revision').runtime_boot_id, 'test-boot');
assert.equal(store.getSession('s_revision').runtime_heartbeat_at, 99);
assert.equal(store.getSession('s_revision').revision, beforeHeartbeatRevision, 'heartbeats do not churn public revisions');

const unexpectedlyExited = store.updateSession('s_revision', {
  status: 'exited',
  status_reason: 'unexpected-exit',
});
assert.equal(unexpectedlyExited.status, 'exited');
assert.equal(unexpectedlyExited.desired_status, 'working', 'a process observation cannot erase running intent');
assert.equal(unexpectedlyExited.runtime_status, 'exited');
const deliberatelyStopped = store.updateSession('s_revision', {
  desired_status: 'exited',
  status_reason: 'operator-stop',
});
assert.equal(deliberatelyStopped.desired_status, 'exited');
assert.equal(deliberatelyStopped.status_reason, 'operator-stop');

// The worker can keep an idle terminal alive for hours without a public change.
const { mirrorExecutionSnapshot } = await import('../src/execution_state.js');
const { bus } = await import('../src/bus.js');
const node = { id: 'worker' };
const idle = { ...second, id: 's_parked', tmux: 'parked', parent_session_id: null,
  execution_node: node.id, execution_checkout: 1, status: 'waiting', desired_status: 'waiting', runtime_status: 'running',
  runtime_boot_id: 'worker-boot', runtime_heartbeat_at: 100, last_activity: 50, parked: 1, revision: 10 };
const mirror = patch => mirrorExecutionSnapshot(node, { protocol: 1, node: node.id, cursor: 0, sessions: [{ ...idle, ...patch }] });
assert.equal(mirror({}), 1);
const prior = store.getSession(idle.id);
const emitted = [];
for (const type of ['session-status', 'changed']) bus.on(type, () => emitted.push(type));
assert.equal(mirror({ runtime_heartbeat_at: 200, last_activity: 199, title: 'must not overwrite' }), 0);
for (const patch of [{ runtime_heartbeat_at: 150 }, { revision: 9 }, { status: 'working' }, { runtime_status: 'exited' },
  { execution_node: 'another' }, { execution_dormant: 1 }, { ended_at: 201 }, { runtime_heartbeat_at: '999' }]) {
  assert.equal(mirror({ runtime_heartbeat_at: 300, ...patch }), 0);
}
assert.deepEqual({ ...store.getSession(idle.id) }, { ...prior, runtime_heartbeat_at: 200 });
assert.deepEqual(emitted, [], 'heartbeats never bump activity, revisions or public events');

console.log('session_revision.test ok');
