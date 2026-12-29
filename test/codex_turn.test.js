import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

const root = await mkdtemp(join(tmpdir(), 'codex-turn-'));
const home = join(root, 'codex');
const data = join(root, 'data');
const sid = 's_turn';
const thread = '11111111-2222-3333-4444-555555555555';
const probe = createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
Object.assign(process.env, {
  AIOS_DATA: data, AIOS_WORKTREE_ROOT: join(root, 'worktrees'), AIOS_TMUX: '/usr/bin/false',
  AIOS_ENV_FILE: join(root, 'absent.env'), AIOS_EXECUTION_NODES_FILE: join(root, 'absent-nodes.json'),
  AIOS_HOST: '127.0.0.1', AIOS_PORT: String(port), AIOS_SUMMARY_PORT: '1',
  CODEX_HOME: home, AIOS_CODEX_SESSIONS_DIR: join(home, 'sessions'),
  CLAUDE_CONFIG_DIR: join(root, 'claude'), AIOS_LIVE_STORAGE_CONFIG: join(data, 'live-storage.json'),
});
delete process.env.AIOS_EXECUTION_NODE;
delete process.env.AIOS_NO_LISTEN;

let store, db;
try {
  await mkdir(home);
  const { featureReady } = await import('../src/server.js');
  await featureReady;
  store = await import('../src/store.js');
  store.createProject({ id: 'p_turn', name: 'Turn scope', path: root });
  const create = (id, tool) => store.createSession({ id, tool, project_id: 'p_turn', tmux: id, status: 'exited' });
  create(sid, 'codex');
  create('s_other', 'claude');
  const get = (id = sid) => fetch(`http://127.0.0.1:${port}/api/session/${id}/codex-turn?thread=foreign&home=/`,
    { signal: AbortSignal.timeout(5000) });
  assert.equal((await get('s_missing')).status, 404);
  assert.equal((await get('s_other')).status, 409);
  assert.equal((await get()).status, 409);
  store.updateSession(sid, { codex_uuid: thread });
  assert.equal((await get()).status, 503);
  const name = 'thread_history_1.sqlite';
  db = new DatabaseSync(join(home, name));
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE thread_turns(thread_id TEXT, turn_id TEXT, status TEXT, started_at INTEGER,
      completed_at INTEGER, rollout_ordinal INTEGER, error_json TEXT)`);
  const query = async () => {
    const res = await get();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return res.json();
  };
  assert.equal((await query()).turn, null);
  db.prepare("INSERT INTO thread_turns VALUES (?, 'old', 'completed', 10, 20, 1, 'private')").run(thread);
  assert.deepEqual(await query(), { session_id: sid, project_id: 'p_turn', execution_node: 'local', thread,
    turn: { turn_id: 'old', root_turn_id: null, status: 'completed', started_at: 10, completed_at: 20, rollout_ordinal: 1 } });
  db.exec('ALTER TABLE thread_turns ADD COLUMN root_turn_id TEXT');
  const add = db.prepare("INSERT INTO thread_turns VALUES (?, ?, 'inProgress', ?, NULL, ?, 'private', ?)");
  add.run(thread, 'tie', 30, 3, null);
  add.run(thread, 'root', 30, 4, 'root');
  add.run(thread, 'child', 31, 5, 'root');
  add.run('foreign', 'foreign', 32, 6, 'foreign');
  assert.equal((await query()).turn.turn_id, 'root');
  db.exec("UPDATE thread_turns SET status='completed', completed_at=40 WHERE turn_id='root'");
  assert.equal((await query()).turn.completed_at, 40);
  // An unavailable private continuation or device cannot fall back to the old local row.
  store.updateSession(sid, { local_resume: JSON.stringify({ privateNative: true }) });
  assert.equal((await get()).status, 503);
  const native = join(data, 'local-continuations', sid, 'native', 'codex');
  await mkdir(native, { recursive: true });
  await symlink(join(home, name), join(native, name));
  assert.equal((await get()).status, 503);
  store.updateSession(sid, { local_resume: null, execution_node: 'bb3' });
  assert.equal((await get()).status, 503);
  store.updateSession(sid, { execution_node: 'local', execution_dormant: 1 });
  assert.equal((await get()).status, 409);
  store.updateSession(sid, { execution_dormant: 0, execution_history_only: 1 });
  assert.equal((await get()).status, 409);
  store.updateSession(sid, { execution_history_only: 0 });
  create('s_ambiguous', 'codex');
  store.updateSession('s_ambiguous', { codex_uuid: thread });
  assert.equal((await get()).status, 409);
  console.log('codex_turn.test ok');
} finally {
  db?.close();
  store?.db.close();
  await rm(root, { recursive: true, force: true });
}
process.exit(0);
