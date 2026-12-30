import { ensureColumn } from './migrations.js';

// Core schema changes live here rather than being hidden in feature-module import side effects. Each
// migration is idempotent against pre-ledger production databases: it inspects the actual schema before
// altering it, then records the successful transaction in schema_migrations.
export const CORE_MIGRATIONS = [
  {
    id: '0001_sessions_complete_shape',
    description: 'Bring the sessions table to the complete durable lifecycle shape',
    up(db) {
      const columns = [
        ['autonomy', 'TEXT'],
        ['effort', 'TEXT'],
        ['model', 'TEXT'],
        ['fast_mode', 'INTEGER NOT NULL DEFAULT 0'],
        ['orchestration', 'TEXT'],
        ['summary', 'TEXT'],
        ['category', 'TEXT'],
        ['stage', 'TEXT'],
        ['codex_via_proxy', 'INTEGER NOT NULL DEFAULT 0'],
        ['codex_uuid', 'TEXT'],
        ['claude_transcript', 'TEXT'],
        ['worktree_path', 'TEXT'],
        ['branch', 'TEXT'],
        ['parked', 'INTEGER NOT NULL DEFAULT 0'],
        ['degraded', 'INTEGER NOT NULL DEFAULT 0'],
        ['revision', 'INTEGER NOT NULL DEFAULT 1'],
      ];
      for (const [name, definition] of columns) ensureColumn(db, 'sessions', name, definition);
    },
  },
  {
    id: '0002_message_read_state',
    description: 'Add cross-device message read state and its bounded home-query indexes',
    up(db) {
      ensureColumn(db, 'messages', 'read_at', 'INTEGER');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_messages_in_session_ts
          ON messages(session_id, ts) WHERE direction = 'in';
        CREATE INDEX IF NOT EXISTS idx_messages_unread_out_session_ts
          ON messages(session_id, ts) WHERE direction = 'out' AND read_at IS NULL;
      `);
    },
  },
  {
    id: '0003_attention_dismissals',
    description: 'Persist report-episode dismissals so the attention queue is shared across devices',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS attention_dismissals (
          session_id    TEXT PRIMARY KEY,
          report_id     INTEGER NOT NULL,
          report_hash   TEXT NOT NULL DEFAULT '',
          report_text   TEXT NOT NULL DEFAULT '',
          dismissed_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_attention_dismissals_time
          ON attention_dismissals(dismissed_at DESC);

        -- Preserve the operator's existing handled state during the cutover. A latest report is
        -- considered handled when it was already read, or when it is an exact restart-generated copy
        -- of an older read report. Changed report text is deliberately not backfilled: it is new work.
        INSERT OR IGNORE INTO attention_dismissals
          (session_id, report_id, report_hash, report_text, dismissed_at)
        WITH ranked AS (
          SELECT m.*,
                 ROW_NUMBER() OVER (PARTITION BY m.session_id ORDER BY m.id DESC) AS rn
          FROM messages m
          WHERE m.direction = 'out'
        ),
        candidates AS (
          SELECT latest.session_id,
                 latest.id AS report_id,
                 latest.text AS report_text,
                 COALESCE(
                   latest.read_at,
                   (SELECT MAX(prior.read_at)
                    FROM messages prior
                    WHERE prior.session_id = latest.session_id
                      AND prior.direction = 'out'
                      AND prior.id < latest.id
                      AND prior.text = latest.text
                      AND prior.read_at IS NOT NULL)
                 ) AS dismissed_at
          FROM ranked latest
          JOIN sessions s ON s.id = latest.session_id
          WHERE latest.rn = 1
            AND s.status = 'waiting'
            AND COALESCE(s.category, 'review') != 'working'
        )
        SELECT session_id, report_id, '', report_text, dismissed_at
        FROM candidates
        WHERE dismissed_at IS NOT NULL;

        -- A restart duplicate may itself still be unread. The recovered dismissal boundary owns all
        -- reports through that point, matching the normal explicit-dismiss API.
        UPDATE messages
        SET read_at = (
          SELECT d.dismissed_at
          FROM attention_dismissals d
          WHERE d.session_id = messages.session_id
        )
        WHERE direction = 'out'
          AND read_at IS NULL
          AND EXISTS (
            SELECT 1
            FROM attention_dismissals d
            WHERE d.session_id = messages.session_id
              AND messages.id <= d.report_id
          );
      `);
    },
  },
  {
    id: '0004_project_lifecycle',
    description: 'Track persistent versus session-owned temporary projects and child-session ownership',
    up(db) {
      ensureColumn(db, 'projects', 'lifecycle', "TEXT NOT NULL DEFAULT 'persistent'");
      ensureColumn(db, 'projects', 'owner_session_id', 'TEXT');
      ensureColumn(db, 'projects', 'created_directory', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'projects', 'auto_delete_folder', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'sessions', 'parent_session_id', 'TEXT');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_projects_lifecycle
          ON projects(lifecycle, created_at);
        CREATE INDEX IF NOT EXISTS idx_sessions_parent
          ON sessions(parent_session_id, started_at);
      `);
    },
  },
  {
    id: '0005_session_runtime_recovery',
    description: 'Persist intended session state and runtime ownership for restart recovery',
    up(db) {
      ensureColumn(db, 'sessions', 'desired_status', 'TEXT');
      ensureColumn(db, 'sessions', 'runtime_status', 'TEXT');
      ensureColumn(db, 'sessions', 'runtime_boot_id', 'TEXT');
      ensureColumn(db, 'sessions', 'runtime_heartbeat_at', 'INTEGER');
      ensureColumn(db, 'sessions', 'status_reason', 'TEXT');
      ensureColumn(db, 'sessions', 'recovery_attempts', 'INTEGER NOT NULL DEFAULT 0');
      const sessionColumns = new Set(db.prepare('PRAGMA table_info(sessions)').all().map((row) => row.name));
      const attentionColumns = ['question', 'summary', 'category'].filter((name) => sessionColumns.has(name));
      const wasWaiting = attentionColumns.length
        ? attentionColumns.map((name) => `${name} IS NOT NULL`).join(' OR ')
        : '0';

      // Before this migration `status` carried both operator intent and process observation. Preserve
      // the exact visible state as the initial intent; boot reconciliation will claim live rows and
      // can then distinguish a missing process from an explicit stop recorded after the cutover.
      db.exec(`
        UPDATE sessions
        SET desired_status = COALESCE(desired_status, CASE
              -- Recover rows the pre-migration startup code already flattened to exited during a
              -- host/service restart. That path kept the waiting fields and wrote this exact durable
              -- exit reason; explicit Stop/Kill wrote different lifecycle events and stay exited.
              WHEN status = 'exited'
                AND COALESCE((
                  SELECT payload FROM events e
                  WHERE e.session_id = sessions.id AND e.type = 'exit'
                  ORDER BY e.id DESC LIMIT 1
                ), '') LIKE '%tmux gone on restart%'
              THEN CASE WHEN ${wasWaiting} THEN 'waiting' ELSE 'working' END
              ELSE status
            END),
            runtime_status = COALESCE(runtime_status, CASE
              WHEN status = 'starting' THEN 'starting'
              WHEN status IN ('working', 'waiting') THEN 'running'
              WHEN status = 'exited' THEN 'exited'
              ELSE 'error'
            END),
            runtime_heartbeat_at = COALESCE(runtime_heartbeat_at, last_activity),
            status_reason = COALESCE(status_reason, 'migration')
        WHERE desired_status IS NULL
           OR runtime_status IS NULL
           OR runtime_heartbeat_at IS NULL
           OR status_reason IS NULL;

        CREATE INDEX IF NOT EXISTS idx_sessions_desired_runtime
          ON sessions(desired_status, runtime_status, last_activity DESC);
      `);
    },
  },
  {
    id: '0006_hot_ui_query_indexes',
    description: 'Keep operator recency and composer recovery queries off large historical payload pages',
    up(db) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_messages_operator_touch
          ON messages(session_id, ts, source) WHERE direction = 'in';
        CREATE INDEX IF NOT EXISTS idx_events_composer_history
          ON events(session_id, id) WHERE type = 'composer-draft-archived';
      `);
    },
  },
  {
    id: '0007_operator_input_receipts',
    description: 'Remember accepted composer send identities so request retries cannot deliver twice',
    up(db) {
      ensureColumn(db, 'messages', 'client_message_id', 'TEXT');
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_receipt
        ON messages(session_id, client_message_id) WHERE client_message_id IS NOT NULL`);
    },
  },
  {
    id: '0008_structured_async_questions',
    description: 'Persist native asynchronous questions separately from process working state',
    up(db) { ensureColumn(db, 'sessions', 'structured_question', 'TEXT'); },
  },
  {
    id: '0009_session_provider_issue',
    description: 'Distinguish provider capacity blockers from operator questions without ending the CLI',
    up(db) { ensureColumn(db, 'sessions', 'provider_issue', 'TEXT'); },
  },
  {
    id: '0010_execution_devices',
    description: 'Fence session execution ownership separately from storage and liveness',
    up(db) {
      ensureColumn(db, 'sessions', 'execution_node', 'TEXT');
      ensureColumn(db, 'sessions', 'execution_revision', 'INTEGER');
      ensureColumn(db, 'sessions', 'execution_checkout', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'sessions', 'execution_dormant', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'sessions', 'execution_transfer', 'TEXT');
      ensureColumn(db, 'projects', 'execution_node', 'TEXT');
      db.exec(`
        CREATE TABLE IF NOT EXISTS execution_sync (
          node TEXT PRIMARY KEY, cursor INTEGER NOT NULL DEFAULT 0, checked_at INTEGER,
          online INTEGER NOT NULL DEFAULT 0, error TEXT, health TEXT
        );
        CREATE TABLE IF NOT EXISTS execution_message_map (
          node TEXT NOT NULL, remote_id INTEGER NOT NULL, local_id INTEGER NOT NULL,
          PRIMARY KEY(node, remote_id)
        );
        CREATE TABLE IF NOT EXISTS execution_operations (
          id TEXT PRIMARY KEY, session_id TEXT NOT NULL, node TEXT NOT NULL, kind TEXT NOT NULL,
          phase TEXT NOT NULL, detail TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_execution_operations_session ON execution_operations(session_id);
      `);
    },
  },
  {
    id: '0011_execution_history',
    description: 'Distinguish migrated historical records from resumable native conversations',
    up(db) { ensureColumn(db, 'sessions', 'execution_history_only', 'INTEGER NOT NULL DEFAULT 0'); },
  },
  {
    id: '0012_input_delivery_state',
    description: 'Keep accepted native queue receipts visible after browser refresh',
    up(db) { ensureColumn(db, 'messages', 'delivery_state', 'TEXT'); },
  },
  {
    id: '0013_project_launch_node',
    description: 'Place new sessions locally without moving historical sessions or release authority',
    up(db) { ensureColumn(db, 'projects', 'launch_node', 'TEXT'); },
  },
  {
    id: '0014_session_local_resume',
    description: 'Retain the original workspace and conversation when resuming on local storage',
    up(db) { ensureColumn(db, 'sessions', 'local_resume', 'TEXT'); },
  },
  {
    id: '0015_project_links',
    description: 'Keep reversible project organization separate from execution ownership',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS project_links (
          revision INTEGER PRIMARY KEY AUTOINCREMENT,
          source TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
          target TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
          mode TEXT NOT NULL CHECK(mode IN ('merge','nest')),
          CHECK(source <> target)
        );
        CREATE INDEX IF NOT EXISTS project_links_source ON project_links(source, revision);
      `);
    },
  },
  {
    id: '0016_session_agent_profiles',
    description: 'Bind a reviewed instruction snapshot to an ordinary session',
    up(db) {
      ensureColumn(db, 'sessions', 'agent_profile', 'TEXT');
      db.exec(`CREATE TABLE IF NOT EXISTS session_agent_profiles (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        id TEXT NOT NULL, version TEXT NOT NULL, source TEXT NOT NULL
      )`);
    },
  },
  {
    id: '0017_host_migration_reviews',
    description: 'Keep project handoff evidence separate from production acceptance',
    up(db) {
      db.exec(`CREATE TABLE IF NOT EXISTS host_migration_reviews (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        device TEXT NOT NULL, scope TEXT NOT NULL, checked_at INTEGER NOT NULL,
        evidence TEXT NOT NULL, PRIMARY KEY(project_id, device, scope)
      )`);
    },
  },
  {
    id: '0018_session_agents',
    description: 'Keep the session identity across native agent changes',
    up(db) {
      ensureColumn(db, 'sessions', 'agent_since', 'INTEGER');
      db.exec(`CREATE TABLE IF NOT EXISTS session_agents (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        until_ts INTEGER NOT NULL, previous TEXT NOT NULL, manifest TEXT NOT NULL,
        PRIMARY KEY(session_id, until_ts)
      );
      CREATE TABLE IF NOT EXISTS agent_changes (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        state TEXT NOT NULL, request TEXT NOT NULL, detail TEXT
      )`);
    },
  },
];
