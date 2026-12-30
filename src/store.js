import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, statSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { DATA_DIR, LOG_DIR, DB_PATH, BOOT_ID } from './config.js';
import { worktreeDbVerdict } from './db_guard.js';
import { now } from './util.js';
import { applyMigrations } from './migrations.js';
import { CORE_MIGRATIONS } from './schema_migrations.js';
import { remoteSession } from './execution_identity.js';
import { liveStorageConfig } from './live_storage.js';
import { waitForStorageAlias } from './boot_storage_gate.js';
import { bindResumeStorage } from './storage_continuation.js';

// Multi-session safety guard: a server booted from a LINKED git worktree (a scratch/dev instance) must
// NOT open the canonical live database — two writers on one ~11GB WAL file is contention/corruption.
// Refuse ONLY when DB_PATH sits inside the main checkout's data/ (resolved from the worktree's `.git`
// pointer — see db_guard.js); scratch dirs anywhere (tmpdir tests, explicit AIOS_DATA) are fine. The
// live main service (`.git` is a directory) is unaffected. Fail-SAFE: detection errors warn.
try {
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url))); // src/store.js → src → repo root
  const gitMarker = join(repoRoot, '.git');
  if (existsSync(gitMarker) && statSync(gitMarker).isFile()) { // `.git` is a FILE only in a linked worktree
    const verdict = worktreeDbVerdict({ gitMarkerContent: readFileSync(gitMarker, 'utf8'), dbPath: DB_PATH, repoRoot });
    if (verdict.refuse) {
      console.error(`[aios] REFUSING TO BOOT: running from a linked git worktree (${repoRoot}) with DB_PATH=${DB_PATH} inside the canonical live data dir (${verdict.canonicalData}). Point AIOS_DATA at a scratch dir for a worktree instance.`);
      process.exit(1);
    }
  }
} catch (e) { console.error('[aios] worktree DB guard skipped:', e?.message || e); }

// SQLite and local continuations must remain available while a registered log volume is offline.
if (!liveStorageConfig()?.mappings.some(m => m.active && (LOG_DIR === m.source || LOG_DIR.startsWith(m.source + '/')))) {
  waitForStorageAlias(LOG_DIR);
  mkdirSync(LOG_DIR, { recursive: true });
}

export const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 4000;

  CREATE TABLE IF NOT EXISTS projects (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    path               TEXT NOT NULL,
    created_at         INTEGER NOT NULL,
    lifecycle          TEXT NOT NULL DEFAULT 'persistent',
    owner_session_id   TEXT,
    created_directory  INTEGER NOT NULL DEFAULT 0,
    auto_delete_folder INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id                TEXT PRIMARY KEY,
    project_id        TEXT,
    parent_session_id TEXT,
    tool              TEXT NOT NULL,
    tmux              TEXT NOT NULL,
    title             TEXT,
    status            TEXT NOT NULL DEFAULT 'starting',
    desired_status    TEXT,
    runtime_status    TEXT,
    runtime_boot_id   TEXT,
    runtime_heartbeat_at INTEGER,
    status_reason     TEXT,
    recovery_attempts INTEGER NOT NULL DEFAULT 0,
    question          TEXT,
    autonomy          TEXT,
    effort            TEXT,
    model             TEXT,
    fast_mode         INTEGER NOT NULL DEFAULT 0,
    orchestration     TEXT,
    summary           TEXT,
    category          TEXT,
    started_at        INTEGER NOT NULL,
    last_activity     INTEGER NOT NULL,
    ended_at          INTEGER,
    exit_code         INTEGER
  );

  CREATE TABLE IF NOT EXISTS events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    ts         INTEGER NOT NULL,
    type       TEXT NOT NULL,
    payload    TEXT
  );

  CREATE TABLE IF NOT EXISTS session_story_reports (
    id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, native_id TEXT NOT NULL,
    turn_id TEXT NOT NULL, ts INTEGER NOT NULL, body TEXT NOT NULL, origin TEXT NOT NULL DEFAULT 'notify',
    UNIQUE(session_id,native_id,turn_id)
  );
  CREATE INDEX IF NOT EXISTS idx_story_reports_page ON session_story_reports(session_id,native_id,ts);
  CREATE INDEX IF NOT EXISTS idx_story_reports_revision ON session_story_reports(session_id,native_id,id);

  CREATE TABLE IF NOT EXISTS messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    ts         INTEGER NOT NULL,
    direction  TEXT NOT NULL,          -- 'in' (you -> session) | 'out' (extracted question)
    source     TEXT,                   -- 'text' | 'voice' | 'auto' | 'detect'
    text       TEXT NOT NULL
  );

  -- Decision events: one row per agent "ask" (a -> waiting transition). Captures the FULL ask
  -- (terminal context), the model's category + one-line summary, and is later updated with YOUR
  -- response. Denormalized project/tool/model so it survives session/project deletion -> clean
  -- training data (situation -> human decision) + a fast history view.
  CREATE TABLE IF NOT EXISTS decisions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id      TEXT NOT NULL,
    project_id      TEXT,
    project         TEXT,
    tool            TEXT,
    model           TEXT,
    asked_at        INTEGER NOT NULL,
    category        TEXT,                  -- action | decision | review (model classification)
    summary         TEXT,                  -- the model's one-line summary
    question        TEXT,                  -- the short extracted question (detect.js)
    ask             TEXT,                  -- the FULL ask: stripped terminal context at waiting
    responded_at    INTEGER,
    response        TEXT,                  -- your reply (null until answered)
    response_source TEXT,                  -- text | voice | auto
    status          TEXT NOT NULL DEFAULT 'pending'  -- pending | answered | superseded
  );

  CREATE TABLE IF NOT EXISTS push_subs (
    endpoint   TEXT PRIMARY KEY,
    data       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_events_session    ON events(session_id, ts);
  CREATE INDEX IF NOT EXISTS idx_messages_session  ON messages(session_id, ts);
  CREATE INDEX IF NOT EXISTS idx_decisions_session ON decisions(session_id, asked_at);
  CREATE INDEX IF NOT EXISTS idx_decisions_asked   ON decisions(asked_at);
`);

export const appliedMigrations = applyMigrations(db, CORE_MIGRATIONS);
bindResumeStorage(db);

// ---- projects ---------------------------------------------------------------
const _insProject = db.prepare(`
  INSERT INTO projects
    (id,name,path,created_at,lifecycle,owner_session_id,created_directory,auto_delete_folder)
  VALUES (?,?,?,?,?,?,?,?)
`);
const _allProjects = db.prepare('SELECT * FROM projects ORDER BY name');
const _launchProjects = db.prepare("SELECT * FROM projects WHERE lifecycle = 'persistent' ORDER BY name");
const _getProject = db.prepare('SELECT * FROM projects WHERE id = ?');
const _projectByPath = db.prepare('SELECT * FROM projects WHERE path = ?');

export function createProject({
  id,
  name,
  path,
  lifecycle = 'persistent',
  owner_session_id = null,
  created_directory = false,
  auto_delete_folder = false,
}) {
  _insProject.run(
    id,
    name,
    path,
    now(),
    lifecycle === 'temporary' ? 'temporary' : 'persistent',
    owner_session_id || null,
    created_directory ? 1 : 0,
    auto_delete_folder ? 1 : 0
  );
  return _getProject.get(id);
}
export const listProjects = () => _allProjects.all();
export const listLaunchProjects = () => _launchProjects.all();
export const getProject = (id) => _getProject.get(id);
export const getProjectByPath = (p) => _projectByPath.get(p);
const _delProject = db.prepare('DELETE FROM projects WHERE id = ?');
const _setProjectLifecycle = db.prepare('UPDATE projects SET lifecycle = ? WHERE id = ?');
// Project cleanup follows durable intent, not a momentary missing process. An unexpectedly exited
// session still owns its temporary project until recovery succeeds or the operator explicitly stops it.
const _liveForProject = db.prepare(`
  SELECT COUNT(*) n FROM sessions
  WHERE project_id = ?
    AND (COALESCE(desired_status, status) IN ('starting','working','waiting')
      OR runtime_status IN ('starting','running','recovering','stopping'))
`);
export const deleteProject = (id) => _delProject.run(id);
export const setProjectLifecycle = (id, lifecycle) => _setProjectLifecycle.run(lifecycle, id);
export const liveSessionsForProject = (id) => _liveForProject.get(id).n;

// ---- sessions ---------------------------------------------------------------
const _insSession = db.prepare(
  `INSERT INTO sessions
    (id,project_id,parent_session_id,tool,tmux,title,status,desired_status,runtime_status,runtime_boot_id,runtime_heartbeat_at,status_reason,recovery_attempts,autonomy,effort,model,fast_mode,orchestration,started_at,last_activity,agent_profile)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
);
const _getSession = db.prepare('SELECT * FROM sessions WHERE id = ?');
const _getSessionByTmux = db.prepare('SELECT * FROM sessions WHERE tmux = ?');
const _allSessions = db.prepare('SELECT * FROM sessions ORDER BY last_activity DESC');
const _liveSessions = db.prepare(
  "SELECT * FROM sessions WHERE status IN ('starting','working','waiting') ORDER BY last_activity DESC"
);
const _expectedLiveSessions = db.prepare(
  "SELECT * FROM sessions WHERE COALESCE(desired_status, status) IN ('starting','working','waiting') ORDER BY last_activity DESC"
);

const ACTIVE_SESSION_STATUSES = new Set(['starting', 'working', 'waiting']);
function runtimeStatusFor(status) {
  if (status === 'starting') return 'starting';
  if (status === 'working' || status === 'waiting') return 'running';
  if (status === 'exited') return 'exited';
  return 'error';
}

export function createSession(s) {
  const t = now();
  const status = s.status ?? 'starting';
  const desiredStatus = s.desired_status ?? status;
  const runtimeStatus = s.runtime_status ?? runtimeStatusFor(status);
  _insSession.run(
    s.id, s.project_id ?? null, s.parent_session_id ?? null, s.tool, s.tmux, s.title ?? null,
    status, desiredStatus, runtimeStatus, s.runtime_boot_id ?? BOOT_ID,
    s.runtime_heartbeat_at ?? t, s.status_reason ?? 'launch', s.recovery_attempts ?? 0,
    s.autonomy ?? null, s.effort ?? null, s.model ?? null, s.fast_mode ? 1 : 0,
    s.orchestration ?? null, t, t, s.profile?.id ?? null
  );
  if (s.profile) db.prepare('INSERT INTO session_agent_profiles(session_id,id,version,source) VALUES (?,?,?,?)')
    .run(s.id,s.profile.id,s.profile.version,s.profile.source);
  return _getSession.get(s.id);
}
export const getSession = (id) => _getSession.get(id);
export const getSessionByTmux = (t) => _getSessionByTmux.get(t);
export const listSessions = () => _allSessions.all();
export const listLiveSessions = () => _liveSessions.all();
export const listExpectedLiveSessions = () => _expectedLiveSessions.all().filter(s => !remoteSession(s) && !s.execution_dormant);
export const listLocalSessions = () => _allSessions.all().filter(s => !remoteSession(s));

const SESSION_FIELDS = ['agent_since', 'execution_node', 'execution_revision', 'execution_checkout', 'execution_dormant', 'execution_transfer', 'execution_history_only', 'local_resume', 'project_id', 'parent_session_id', 'tool', 'tmux', 'title', 'status', 'desired_status', 'runtime_status', 'runtime_boot_id', 'runtime_heartbeat_at', 'status_reason', 'recovery_attempts', 'question', 'summary', 'category', 'stage', 'structured_question', 'provider_issue', 'autonomy', 'effort', 'model', 'fast_mode', 'orchestration', 'codex_via_proxy', 'codex_uuid', 'claude_transcript', 'worktree_path', 'branch', 'parked', 'degraded', 'last_activity', 'ended_at', 'exit_code'];
export function updateSession(id, patch) {
  const next = { ...patch };
  // One durable write path owns lifecycle semantics. UI actions, agent hooks, polling, and resumes all
  // already call updateSession; keeping the intent/runtime projection here prevents a new status writer
  // from silently bypassing restart recovery. Terminal observations deliberately do NOT overwrite
  // desired_status: an unexpected `exited` must retain the prior working/waiting intent.
  if (Object.hasOwn(next, 'status')) {
    if (next.status !== 'waiting' && !Object.hasOwn(next, 'provider_issue')) next.provider_issue = null;
    if (ACTIVE_SESSION_STATUSES.has(next.status) && !Object.hasOwn(next, 'desired_status')) {
      next.desired_status = next.status;
    }
    if (!Object.hasOwn(next, 'runtime_status')) next.runtime_status = runtimeStatusFor(next.status);
    if (!Object.hasOwn(next, 'status_reason')) next.status_reason = 'status-update';
    if (ACTIVE_SESSION_STATUSES.has(next.status)) {
      if (!Object.hasOwn(next, 'runtime_boot_id')) next.runtime_boot_id = BOOT_ID;
      if (!Object.hasOwn(next, 'runtime_heartbeat_at')) next.runtime_heartbeat_at = now();
    }
  }
  const keys = Object.keys(next).filter((k) => SESSION_FIELDS.includes(k));
  if (!keys.length) return getSession(id);
  const set = keys.map((k) => `${k} = ?`).join(', ');
  db.prepare(`UPDATE sessions SET ${set}, revision = revision + 1 WHERE id = ?`).run(...keys.map((k) => next[k]), id);
  return getSession(id);
}

const _touchSessionRuntime = db.prepare(
  "UPDATE sessions SET runtime_status = 'running', runtime_boot_id = ?, runtime_heartbeat_at = ? WHERE id = ? AND COALESCE(desired_status, status) IN ('starting','working','waiting')"
);
// Runtime heartbeats are deliberately not public session revisions: they prove process ownership for
// boot recovery without causing SSE/UI churn every few seconds.
export function touchSessionRuntime(id, bootId = BOOT_ID, timestamp = now()) {
  return (_touchSessionRuntime.run(bootId, timestamp, id).changes || 0) > 0;
}

// Transcripts other sessions have bound via hooks (claude_transcript). The story picker treats these
// as spoken-for so a session that hasn't bound yet can never render a sibling's conversation.
const _otherTranscripts = db.prepare(`SELECT claude_transcript FROM sessions WHERE claude_transcript IS NOT NULL AND id != ?
  UNION SELECT json_extract(previous,'$.claude_transcript') FROM session_agents WHERE json_extract(previous,'$.claude_transcript') IS NOT NULL`);
export const otherClaudeTranscripts = (sid) => _otherTranscripts.all(sid || '').map((r) => r.claude_transcript);

// ---- events -----------------------------------------------------------------
const _insEvent = db.prepare('INSERT INTO events (session_id,ts,type,payload) VALUES (?,?,?,?)');
const _eventsFor = db.prepare('SELECT * FROM events WHERE session_id = ? ORDER BY ts DESC LIMIT ?');
const _composerDraftHistoryFor = db.prepare(`
  SELECT id, ts, payload FROM (
    SELECT id, ts, payload FROM events
    WHERE session_id = ? AND type = 'composer-draft-archived'
    ORDER BY id DESC LIMIT ?
  ) ORDER BY id ASC
`);
export function addEvent(session_id, type, payload) {
  _insEvent.run(session_id, now(), type, payload != null ? JSON.stringify(payload) : null);
}
export const eventsFor = (id, limit = 100) => _eventsFor.all(id, limit);
export function composerDraftHistoryFor(id, limit = 50) {
  const rows = _composerDraftHistoryFor.all(id, limit);
  const out = [];
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payload || '{}');
      const text = String(payload.text || '').trim();
      if (text) out.push({ id: row.id, ts: row.ts, text });
    } catch { /* one malformed historical event must not break the session response */ }
  }
  return out;
}

// ---- attention governor helpers ---------------------------------------------
// Newest OPERATOR act per session (messages from text/voice sources) in ONE grouped query — buildState
// computes an engagement tier for every session each poll, so per-session queries would be O(n) hot-path.
const _lastTouchBySession = db.prepare(
  "SELECT session_id, MAX(ts) t FROM messages WHERE direction = 'in' AND source IN ('text','voice','text+attachments') GROUP BY session_id"
);
export function lastOperatorTouchBySession() {
  const out = new Map();
  try { for (const r of _lastTouchBySession.all()) out.set(r.session_id, Number(r.t) || 0); } catch {}
  return out;
}

// Ask garbage-collection: pending asks past the TTL become 'expired' (archived out of any queue math)
// instead of rotting as false workload (64 leaked rows, oldest 33 days, before this existed).
const _expireAsks = db.prepare("UPDATE decisions SET status = 'expired' WHERE status = 'pending' AND asked_at < ?");
export function expireStaleAsks(ttlMs) {
  try { return _expireAsks.run(Date.now() - ttlMs).changes || 0; } catch { return 0; }
}

// ---- messages ---------------------------------------------------------------
const _insMessage = db.prepare('INSERT INTO messages (session_id,ts,direction,source,text,client_message_id,delivery_state) VALUES (?,?,?,?,?,?,?)');
const _inputReceipt = db.prepare("SELECT id, ts, source, text, delivery_state FROM messages WHERE session_id = ? AND client_message_id = ? AND direction = 'in'");
const _messagesFor = db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY ts ASC LIMIT ?');
const _recentMessagesFor = db.prepare('SELECT * FROM (SELECT * FROM messages WHERE session_id = ? ORDER BY ts DESC, id DESC LIMIT ?) ORDER BY ts ASC, id ASC');
export function addMessage(session_id, direction, source, text, { clientMessageId = null, deliveryState = null } = {}) {
  const ts = now();
  const result = _insMessage.run(session_id, ts, direction, source ?? null, text, clientMessageId,
    ['sent', 'queued'].includes(deliveryState) ? deliveryState : null);
  return { id: Number(result.lastInsertRowid), ts };
}
export const inputReceipt = (sid, clientMessageId) => _inputReceipt.get(sid, clientMessageId);
export const messagesFor = (id, limit = 200) => _messagesFor.all(id, limit);
export const recentMessagesFor = (id, limit = 40) => _recentMessagesFor.all(id, limit);
// An indexed, bounded input-only window: report/terminal chatter must not crowd out accepted sends.
const _storyInputs = db.prepare(`SELECT * FROM messages WHERE session_id = ? AND direction = 'in' AND ts >= ?
  AND source IN ('text','text+attachments','voice','operator','operator-correction','phone','phone+attachments')
  ORDER BY ts DESC, id DESC LIMIT 200`);
export const storyInputsFor = (sid, since = 0) => _storyInputs.all(sid, since).reverse();
const _storyInputRevision = db.prepare("SELECT id FROM messages WHERE session_id = ? AND direction = 'in' ORDER BY ts DESC, id DESC LIMIT 1");
export const storyInputRevision = sid => _storyInputRevision.get(sid)?.id || 0;

// ---- decisions (ask -> response events; the training-grade history) -----------
const _insDecision = db.prepare(
  `INSERT INTO decisions (session_id,project_id,project,tool,model,asked_at,category,summary,question,ask,status)
   VALUES (?,?,?,?,?,?,?,?,?,?,'pending')`
);
const _supersedeDecisions = db.prepare("UPDATE decisions SET status='superseded' WHERE session_id = ? AND status = 'pending'");
const _answerDecision = db.prepare(
  `UPDATE decisions SET response = ?, response_source = ?, responded_at = ?, status = 'answered'
   WHERE id = (SELECT id FROM decisions WHERE session_id = ? AND status = 'pending' ORDER BY asked_at DESC LIMIT 1)`
);
const _decisionsFor = db.prepare('SELECT * FROM decisions WHERE session_id = ? ORDER BY asked_at ASC LIMIT ?');
// Record a new ask. Supersedes any still-open ask for the session so at most one is 'pending'.
export function createDecision(d) {
  _supersedeDecisions.run(d.session_id);
  const r = _insDecision.run(
    d.session_id, d.project_id ?? null, d.project ?? null, d.tool ?? null, d.model ?? null,
    d.asked_at ?? now(), d.category ?? null, d.summary ?? null, d.question ?? null, d.ask ?? null
  );
  return r.lastInsertRowid;
}
// Link a reply to the session's open ask. No-op (returns false) if none is pending — e.g. a
// message you sent proactively while the agent was working (that's still in the messages table).
export function answerPendingDecision(session_id, { response, response_source, ts } = {}) {
  const r = _answerDecision.run(response ?? null, response_source ?? null, ts ?? now(), session_id);
  return r.changes > 0;
}
export const decisionsFor = (id, limit = 100) => _decisionsFor.all(id, limit);

// ---- agent grants (per-session capability/consent + config/state for panel agents) ----
// One row per (session, agent). `enabled` drives the host scheduler; `caps` is the operator-granted
// capability set (default-deny — never auto-populated); config/state are the agent's own JSON blobs.
// Global-scope agents (e.g. the builder) use the sentinel session_id '@global'.
db.exec(`
  CREATE TABLE IF NOT EXISTS agent_grants (
    session_id  TEXT NOT NULL,
    agent_id    TEXT NOT NULL,
    enabled     INTEGER NOT NULL DEFAULT 0,
    caps_json   TEXT,
    config_json TEXT,
    state_json  TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (session_id, agent_id)
  );
  CREATE INDEX IF NOT EXISTS idx_agent_grants_enabled ON agent_grants(enabled);
`);

export const GLOBAL_AGENT_SCOPE = '@global';

const _getGrant = db.prepare('SELECT * FROM agent_grants WHERE session_id = ? AND agent_id = ?');
const _grantsForSession = db.prepare('SELECT * FROM agent_grants WHERE session_id = ?');
const _enabledGrants = db.prepare('SELECT * FROM agent_grants WHERE enabled = 1');
const _delGrant = db.prepare('DELETE FROM agent_grants WHERE session_id = ? AND agent_id = ?');
const _upsertGrant = db.prepare(`
  INSERT INTO agent_grants (session_id, agent_id, enabled, caps_json, config_json, state_json, created_at, updated_at)
  VALUES (?,?,?,?,?,?,?,?)
  ON CONFLICT(session_id, agent_id) DO UPDATE SET
    enabled=excluded.enabled, caps_json=excluded.caps_json,
    config_json=excluded.config_json, state_json=excluded.state_json, updated_at=excluded.updated_at
`);

function parseGrant(row) {
  if (!row) return null;
  const j = (s, d) => {
    try {
      return s ? JSON.parse(s) : d;
    } catch {
      return d;
    }
  };
  return {
    session_id: row.session_id,
    agent_id: row.agent_id,
    enabled: !!row.enabled,
    caps: j(row.caps_json, []),
    config: j(row.config_json, {}),
    state: j(row.state_json, {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export const getGrant = (session_id, agent_id) => parseGrant(_getGrant.get(session_id, agent_id));
export const listGrantsForSession = (session_id) => _grantsForSession.all(session_id).map(parseGrant);
export const listEnabledGrants = () => _enabledGrants.all().map(parseGrant);
export const deleteGrant = (session_id, agent_id) => _delGrant.run(session_id, agent_id);

// Merge-patch a grant. `caps` replaces wholesale (it's the granted set); `config`/`state` shallow-merge
// (so callers can patch one key). Returns the parsed, persisted grant.
export function upsertGrant(session_id, agent_id, patch = {}) {
  const cur = getGrant(session_id, agent_id) || { enabled: false, caps: [], config: {}, state: {} };
  const next = {
    enabled: patch.enabled != null ? !!patch.enabled : cur.enabled,
    caps: Array.isArray(patch.caps) ? patch.caps : cur.caps,
    config: patch.config != null ? { ...cur.config, ...patch.config } : cur.config,
    state: patch.state != null ? { ...cur.state, ...patch.state } : cur.state,
  };
  const t = now();
  const existing = _getGrant.get(session_id, agent_id);
  _upsertGrant.run(
    session_id,
    agent_id,
    next.enabled ? 1 : 0,
    JSON.stringify(next.caps),
    JSON.stringify(next.config),
    JSON.stringify(next.state),
    existing?.created_at || t,
    t
  );
  return getGrant(session_id, agent_id);
}

// ---- push subscriptions -----------------------------------------------------
const _insSub = db.prepare('INSERT OR REPLACE INTO push_subs (endpoint,data,created_at) VALUES (?,?,?)');
const _allSubs = db.prepare('SELECT data FROM push_subs');
const _delSub = db.prepare('DELETE FROM push_subs WHERE endpoint = ?');
export function addSub(sub) {
  _insSub.run(sub.endpoint, JSON.stringify(sub), now());
}
export const listSubs = () => _allSubs.all().map((r) => JSON.parse(r.data));
export const removeSub = (endpoint) => _delSub.run(endpoint);
