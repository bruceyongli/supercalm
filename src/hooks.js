import { continuationNativeEnv, localResume } from './storage_continuation.js';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { route, json, readJson } from './server.js';
import { setHookState } from './detect.js';
import { noteAgentStatus, repairMissingAttentionReport } from './sessions.js';
import * as store from './store.js';
import { rememberClaudeHook, normalizeClaudeHook } from './claude_lifecycle.js';
import { claudeSettingsPath } from './hookcfg.js';
import { flagOn } from './flags.js';
import { claudeResumeId } from './claude_transcripts.js';
import { providerIssueFromError } from './provider_status.js';
import { storageMaintenanceFor } from './storage_maintenance.js';
import { remoteSession } from './execution_identity.js';
import { captureStoryReport } from './story_reports.js';
import { drainReports, reportOutbox } from './codex_report_outbox.js';
import { SELF_URL } from './config.js';

// Only paths inside claude's own project store are bindable — the value is later stat/read by the
// story view, so a forged hook POST must not be able to point it at an arbitrary file.
const CLAUDE_PROJECTS_ROOT = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects') + '/';

// Tools POST lifecycle events here so Supercalm knows precisely when a session is
// working vs waiting. The session id arrives as the AIOS_SESSION_ID we injected
// at launch (passed through by the hook command / notify script).
//
//   claude:  typed lifecycle adapter (foreground completion != background completion)
//   codex:   agent-turn-complete         -> waiting ;  (others)         -> working

const WAITING_EVENT = /notification|stop|turn[-_. ]?complete|approval|idle|needs?[-_. ]?input/i;
const WORKING_EVENT = /prompt|submit|start|pre[-_. ]?tool|exec|begin|active|running/i;
const _waitingSessions = store.db.prepare("SELECT id FROM sessions WHERE status = 'waiting'");
const _latestHook = store.db.prepare("SELECT ts, payload FROM events WHERE session_id = ? AND type = 'hook' ORDER BY id DESC LIMIT 1");
const _latestInput = store.db.prepare("SELECT id, ts FROM messages WHERE session_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1");
const _latestOutput = store.db.prepare("SELECT id FROM messages WHERE session_id = ? AND direction = 'out' ORDER BY id DESC LIMIT 1");

// Older completion hooks persisted status='waiting' without creating the durable report that powers
// Needs You. Repair only the exact stranded shape on boot: latest hook says waiting, it is not older
// than the latest operator input, and there is no report after that input. Reviewed/dismissed reports
// already have a newer output row and remain untouched.
export function repairMissedHookAttention() {
  const repaired = [];
  for (const { id } of _waitingSessions.all()) {
    if (remoteSession(store.getSession(id))) continue;
    if (storageMaintenanceFor(id)) continue;
    const hook = _latestHook.get(id);
    if (!hook) continue;
    let event = '', payload = {};
    try { payload = JSON.parse(hook.payload || '{}'); event = String(payload.event || ''); } catch {}
    if (!WAITING_EVENT.test(event)) continue;
    if (payload.tool === 'claude' && rememberClaudeHook(id, { ...payload, sent_at: payload.sent_at || hook.ts }).status !== 'waiting') continue;
    const input = _latestInput.get(id);
    const output = _latestOutput.get(id);
    if (input && Number(hook.ts) < Number(input.ts)) continue;
    if (output && Number(output.id) > Number(input?.id || 0)) continue;
    const result = repairMissingAttentionReport(id, { extra: { event, recovered: true } });
    if (result.repaired) repaired.push(id);
  }
  return repaired;
}

function handle(tool, b, res) {
  const sid = b.session || b.session_id || b['session-id'];
  if (remoteSession(store.getSession(sid))) return json(res, 200, { ok: true, ignored: 'different-execution-device' });
  let report;
  if (tool==='codex' && b.native_session_id) {
    const s=store.getSession(sid);
    if (s?.codex_uuid && s.codex_uuid!==b.native_session_id) return json(res,200,{ok:true,report:'wrong-thread'});
    report=captureStoryReport(b);
    // A delayed completion or duplicate is Story evidence, not a reason to
    // interrupt another turn or put a dismissed item back in Needs You.
    if (report==='wrong-thread' || report==='wrong-owner' || report==='unbound' || report==='duplicate' || (report==='saved' && _latestInput.get(sid)?.ts>b.sent_at)) return json(res,200,{ok:true,report});
  }
  if (sid && storageMaintenanceFor(sid)) {
    // Keep late lifecycle evidence, without treating a maintenance pause as completion.
    store.addEvent(sid, 'storage-maintenance-hook', { tool, event: String(b.event || b.type || b.hook_event_name || '') });
    return json(res, 200, { ok: true, report, ignored: 'storage-maintenance' });
  }
  const event = String(b.event || b.type || b.hook_event_name || '').trim();
  if (sid && event) {
    const s = store.getSession(sid);
    if (s && s.status !== 'exited') {
      if (store.db.prepare("SELECT 1 FROM agent_changes WHERE session_id=? AND state='starting'").get(sid))
        return json(res, 200, { ok: true, ignored: 'agent-transition' });
      if (s.tool !== tool) { json(res, 200, { ok: true, ignored: 'wrong-tool' }); return; }
      const payload = tool === 'claude' ? { ...normalizeClaudeHook({ ...b, event }), tool } : null;
      const bound = tool === 'claude' ? claudeResumeId(s.claude_transcript) : null;
      const localHome = continuationNativeEnv(sid, tool).CLAUDE_CONFIG_DIR;
      const projectsRoot = localHome ? join(localHome, 'projects') + '/' : CLAUDE_PROJECTS_ROOT;
      const tp = String(b.transcript || b.transcript_path || '');
      if (localHome && localResume(sid)?.since && (!tp.startsWith(projectsRoot) || tp.includes('..') ||
          !claudeResumeId(tp) || payload.native_session_id && payload.native_session_id !== claudeResumeId(tp))) {
        return json(res, 200, { ok: true, ignored: 'wrong-native-session' });
      }
      if (bound && payload.native_session_id && payload.native_session_id !== bound
          && !(event === 'SessionStart' && payload.source === 'clear')) {
        json(res, 200, { ok: true, ignored: 'wrong-native-session' }); return;
      }
      const r = payload ? rememberClaudeHook(sid, payload) : null;
      // Delayed asynchronous hooks must not rebind a newly resumed session to its older transcript.
      if (r?.ignored) { json(res, 200, { ok: true, ignored: 'older-lifecycle-event' }); return; }
      // Bind the exact transcript identity: claude pipes transcript_path in every hook payload, and the
      // story view targets THIS file instead of guessing by cwd+size (which bled the biggest transcript
      // into every concurrent same-cwd session's story). Self-heals on every event (resume may move it).
      if (tool === 'claude' && tp && tp !== s.claude_transcript && tp.length < 512
          && tp.endsWith('.jsonl') && tp.startsWith(projectsRoot) && !tp.includes('..')) {
        store.updateSession(sid, { claude_transcript: tp });
        store.addEvent(sid, 'transcript-bind', { path: tp });
      }
      if (tool === 'claude') {
        store.addEvent(sid, 'hook', payload);
        if (r.status && !(r.activity === false && s.status === 'waiting')) {
          setHookState(sid, r.status, r.question, { attention: !!r.attention, error: payload.error, authNeeded: !!r.authNeeded });
          if (event === 'StopFailure') store.updateSession(sid, { degraded: r.degraded ? 1 : 0 });
          else if (event === 'UserPromptSubmit' || event === 'Stop') store.updateSession(sid, { degraded: 0 });
          noteAgentStatus(sid, r.status, r.question, { source: 'hook', activityBump: r.activity !== false,
            completion: event === 'Stop' ? payload.last_assistant_message : null,
            forceAttention: (event === 'Stop' && !!payload.last_assistant_message) || event === 'StopFailure' || !!r.attention,
            promptId: r.state.attention_id || payload.tool_use_id || payload.elicitation_id,
            providerIssue: event === 'StopFailure' ? providerIssueFromError(`${payload.error} ${payload.error_details}`) : null,
            extra: { tool, event, notification_type: payload.notification_type } });
        }
      } else if (WAITING_EVENT.test(event)) {
        const question = b.message || b.question || null;
        setHookState(sid, 'waiting', question);
        store.addEvent(sid, 'hook', { tool, event });
        // Only a live, accepted receipt belongs to this turn. Replays and older inputs returned above.
        noteAgentStatus(sid, 'waiting', question, { source: 'hook', extra: { tool, event },
          completion: report === 'saved' ? b.last_assistant_message : null });
      } else if (WORKING_EVENT.test(event)) {
        setHookState(sid, 'working', null);
        store.addEvent(sid, 'hook', { tool, event });
        noteAgentStatus(sid, 'working', null, { source: 'hook', extra: { tool, event } });
      }
    }
  }
  json(res, 200, { ok: true, report });
}

let drainFlight=null;
function recoverStoryReplies() {
  drainFlight ||= drainReports(reportOutbox(SELF_URL),captureStoryReport)
    .catch(()=>{}).finally(()=>{drainFlight=null;});
}
// Importing the server in a maintenance command or a no-listen test must
// never consume the live device's outbox using another database.
if (!process.env.AIOS_NO_LISTEN) {
  setImmediate(recoverStoryReplies);
  setInterval(recoverStoryReplies,15000).unref();
}

// Restore the latest background snapshot before polling resumes. Informational events retain that
// snapshot, and a newer empty snapshot replaces it. Scope by native transcript identity on resume.
const latestClaudeBackground = store.db.prepare(`SELECT ts, payload FROM events WHERE session_id = ? AND type = 'hook'
  AND json_valid(payload) AND json_type(payload, '$.background_tasks') = 'array' ORDER BY id DESC LIMIT 1`);
const recentClaudeHooks = store.db.prepare("SELECT ts, payload FROM events WHERE session_id=? AND type='hook' ORDER BY id DESC LIMIT 32");
for (const s of store.db.prepare("SELECT id, claude_transcript, agent_since FROM sessions WHERE tool='claude' AND status != 'exited'").all()) {
  const saved = latestClaudeBackground.get(s.id);
  for (const row of [...(saved ? [saved] : []), ...recentClaudeHooks.all(s.id).reverse()]) {
    try {
      const b = JSON.parse(row.payload);
      if (row.ts < s.agent_since || b.tool !== 'claude' || (s.claude_transcript && b.native_session_id && !s.claude_transcript.endsWith(`/${b.native_session_id}.jsonl`))) continue;
      rememberClaudeHook(s.id, { ...b, sent_at: b.sent_at || row.ts });
    } catch {}
  }
}

// Refresh only Supercalm-owned settings on boot. Newly launched/resumed panes load these subscriptions;
// existing panes also benefit immediately from the updated hook script and native-footer fallback.
// Do not interrupt a coding session merely to force a settings reload.
if (flagOn('claudeHooks')) {
  try {
    claudeSettingsPath();
    if (flagOn('gitGuardrails')) claudeSettingsPath({ guardrails: true });
  } catch (e) { console.error('[aios] lifecycle settings refresh skipped:', e.message); }
}

for (const tool of ['claude', 'codex', 'agy']) {
  route('POST', `/api/hook/${tool}`, async (req, res) => {
    const b = await readJson(req).catch(() => ({}));
    handle(tool, b, res);
  });
}

const repaired = repairMissedHookAttention();
if (repaired.length) console.log(`[aios] recovered ${repaired.length} missed hook attention report(s)`);

console.log('[aios] hook endpoints ready (/api/hook/{claude,codex,agy})');
