import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { appliedMigrationIds, applyMigrations } from '../src/migrations.js';
import { CORE_MIGRATIONS } from '../src/schema_migrations.js';

const db = new DatabaseSync(':memory:');
db.exec(`
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    tool TEXT NOT NULL,
    tmux TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    last_activity INTEGER NOT NULL
  );
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    direction TEXT NOT NULL,
    source TEXT,
    text TEXT NOT NULL
  );
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    payload TEXT
  );
`);
db.prepare("INSERT INTO sessions (id,tool,tmux,status,started_at,last_activity) VALUES ('s_live','codex','live-pane','working',1,2)").run();
db.prepare("INSERT INTO sessions (id,tool,tmux,status,started_at,last_activity) VALUES ('s_stopped','codex','old-pane','exited',1,3)").run();
db.prepare("INSERT INTO sessions (id,tool,tmux,status,started_at,last_activity) VALUES ('s_rebooted','codex','lost-pane','exited',1,4)").run();
db.prepare("INSERT INTO events (session_id,ts,type,payload) VALUES ('s_rebooted',4,'exit','{\"code\":null,\"reason\":\"tmux gone on restart\"}')").run();

const first = applyMigrations(db, CORE_MIGRATIONS, { now: () => 1234 });
assert.deepEqual(first, ['0001_sessions_complete_shape', '0002_message_read_state', '0003_attention_dismissals', '0004_project_lifecycle', '0005_session_runtime_recovery', '0006_hot_ui_query_indexes', '0007_operator_input_receipts', '0008_structured_async_questions', '0009_session_provider_issue', '0010_execution_devices', '0011_execution_history', '0012_input_delivery_state','0013_project_launch_node','0014_session_local_resume','0015_project_links','0016_session_agent_profiles','0017_host_migration_reviews','0018_session_agents']);
assert.equal(db.prepare("SELECT agent_profile FROM sessions WHERE id='s_live'").get().agent_profile,null);
assert.equal(db.prepare('SELECT COUNT(*) n FROM session_agent_profiles').get().n,0);
assert(db.prepare('PRAGMA table_info(projects)').all().some(c=>c.name==='launch_node'));
assert(db.prepare('PRAGMA table_info(sessions)').all().some(c => c.name === 'execution_history_only'));
assert(db.prepare('PRAGMA table_info(sessions)').all().some(c => c.name === 'execution_node'));
assert(appliedMigrationIds(db).has('0001_sessions_complete_shape'));
assert.equal(db.prepare("SELECT applied_at FROM schema_migrations WHERE id='0001_sessions_complete_shape'").get().applied_at, 1234);
const sessionColumns = new Set(db.prepare('PRAGMA table_info(sessions)').all().map((row) => row.name));
assert(sessionColumns.has('revision'));
assert(sessionColumns.has('structured_question'));
assert(sessionColumns.has('provider_issue'));
assert(sessionColumns.has('worktree_path'));
assert(sessionColumns.has('parent_session_id'));
assert(sessionColumns.has('desired_status'));
assert(sessionColumns.has('runtime_status'));
assert(sessionColumns.has('runtime_boot_id'));
assert(sessionColumns.has('runtime_heartbeat_at'));
assert(sessionColumns.has('status_reason'));
assert(sessionColumns.has('recovery_attempts'));
assert.deepEqual(
  { ...db.prepare("SELECT desired_status, runtime_status, runtime_heartbeat_at FROM sessions WHERE id='s_live'").get() },
  { desired_status: 'working', runtime_status: 'running', runtime_heartbeat_at: 2 },
  'migration preserves a live session as recoverable intent',
);
assert.deepEqual(
  { ...db.prepare("SELECT desired_status, runtime_status FROM sessions WHERE id='s_stopped'").get() },
  { desired_status: 'exited', runtime_status: 'exited' },
  'migration preserves a deliberate historical stop as stopped',
);
assert.equal(
  db.prepare("SELECT desired_status FROM sessions WHERE id='s_rebooted'").get().desired_status,
  'working',
  'migration recovers sessions the old startup code flattened after a reboot',
);
const projectColumns = new Set(db.prepare('PRAGMA table_info(projects)').all().map((row) => row.name));
assert(projectColumns.has('lifecycle'));
assert(projectColumns.has('auto_delete_folder'));
const messageColumns = new Set(db.prepare('PRAGMA table_info(messages)').all().map((row) => row.name));
assert(messageColumns.has('read_at'));
assert(messageColumns.has('client_message_id'));
assert(messageColumns.has('delivery_state'));
const receiptMessage = db.prepare("INSERT INTO messages (session_id,ts,direction,source,text,client_message_id) VALUES (?,1,'in','text','same words',?)");
receiptMessage.run('s_live', 'send-first');
assert.throws(() => receiptMessage.run('s_live', 'send-first'), /UNIQUE constraint/, 'one receipt per session and send identity');
receiptMessage.run('s_live', 'send-second');
receiptMessage.run('s_stopped', 'send-first');
receiptMessage.run('s_live', null);
receiptMessage.run('s_live', null);
assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n, 5, 'new sends, different sessions, and legacy unkeyed messages remain independent');
assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='attention_dismissals'").get().n, 1);
assert.deepEqual(applyMigrations(db, CORE_MIGRATIONS), [], 'recorded migrations are not re-run');

// Cutover recovers an older handled report even when the service restart already inserted an exact
// unread copy. Changed report text must remain new attention.
{
  const legacy = new DatabaseSync(':memory:');
  legacy.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, tool TEXT NOT NULL, tmux TEXT NOT NULL, status TEXT NOT NULL,
      started_at INTEGER NOT NULL, last_activity INTEGER NOT NULL
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, ts INTEGER NOT NULL,
      direction TEXT NOT NULL, source TEXT, text TEXT NOT NULL
    );
  `);
  applyMigrations(legacy, CORE_MIGRATIONS.slice(0, 2));
  legacy.prepare("INSERT INTO sessions (id,tool,tmux,status,category,started_at,last_activity) VALUES ('s_old','codex','tmx','waiting','review',1,1)").run();
  legacy.prepare("INSERT INTO messages (session_id,ts,direction,source,text,read_at) VALUES ('s_old',1,'out','detect','same report',10)").run();
  legacy.prepare("INSERT INTO messages (session_id,ts,direction,source,text) VALUES ('s_old',2,'out','detect','same report')").run();
  assert.deepEqual(applyMigrations(legacy, CORE_MIGRATIONS.slice(2, 3)), ['0003_attention_dismissals']);
  const recovered = legacy.prepare("SELECT * FROM attention_dismissals WHERE session_id='s_old'").get();
  assert.equal(recovered.report_id, 2);
  assert.equal(recovered.dismissed_at, 10);
  assert.equal(legacy.prepare('SELECT read_at FROM messages WHERE id=2').get().read_at, 10);
}

await assert.rejects(
  async () => applyMigrations(db, [{
    id: '9999_failure_is_atomic',
    description: 'intentional failure',
    up(conn) {
      conn.exec('CREATE TABLE should_rollback (id INTEGER)');
      throw new Error('stop');
    },
  }]),
  /schema migration 9999_failure_is_atomic failed/,
);
assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='should_rollback'").get().n, 0);
assert(!appliedMigrationIds(db).has('9999_failure_is_atomic'));

console.log('schema_migrations.test ok');
