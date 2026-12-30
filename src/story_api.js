import { agentIntervals } from './session_agents.js';
// Story view API (design handoff, phase 1): GET /api/session/:id/story returns the session's log
// re-parsed as plain-language story events (src/story.js — the handoff's verified drop-in parser).
// Locates the session's exact NATIVE transcript (not the tmux pipe log or a same-project guess).
// Cached by file mtime — a 200MB rollout is
// only re-parsed when it actually grew. Parsing/large-file reads run in a bounded worker pool.
import { route, json, send } from './server.js';
import { getSession, getProject, db, recentMessagesFor, otherClaudeTranscripts, storyInputsFor, storyInputRevision } from './store.js';
import { reconcileStoryInputs } from './story_inputs.js';
import { findClaudeLog } from './claude_transcripts.js';
import { DATA_DIR } from './config.js';
import { piStoryFile, piStory } from './pi_adapter.js';
import { readStoryPage, readStoryImage, statStoryFile as stat } from './story_reader.js';
import { snapshot, resolveSessionFile } from './sessions.js';
import { renderedTypes } from './file_render.js';
import { reportForExport, sendReportZip } from './report_zip.js';
import { continuationCodexSessions, localResume } from './storage_continuation.js';
import { pickRolloutByUuid, codexRolloutFiles } from './codex_rollouts.js';
import { bindCodexLaunchTranscript } from './codex_transcript_binding.js';
import { spineFromMessages } from './story_spine.js';
import { fallbackReportWindow, storyReportRows, storyReportRevision } from './story_reports.js';
import { projectReports } from './codex_report_receipt.js';
import { deviceHistory } from './device_history.js';
import { stripAnsi } from './util.js';
import { terminalQuestionPrompt } from './detect_classify.js';
import { refreshCodexQuestions, overlayCodexQuestions, rememberStoryQuestions } from './codex_questions.js';
import { answerUpdate } from './codex_question.js';
import { claudeTerminalFrame, claudeBackgroundWork, claudeServiceFooter, getClaudeLifecycle } from './claude_lifecycle.js';
import { createStoryUpdates } from './story_updates.js';
import { bus } from './bus.js';
import { providerIssue } from './provider_status.js';
import { getLatestAttentionReport } from './attention_store.js';
import { createBoundedCache } from './bounded_cache.js';
import { nodeForSession, executionRequest } from './execution_routing.js';

// Pull the CLI's OWN live status line out of the pane tail so the story shows the real agent status
// instead of a generic "working…". Claude renders "✢ Roosting… (1m 57s · ↓ 6.8k tokens)"; codex renders
// "Working (10s · esc to interrupt) · 5 background terminals running". Returns {verb, detail, bg} or null.
function cleanDetail(d) {
  return String(d || '')
    .replace(/\besc(ape)?\s+to\s+interrupt\b/gi, '')
    .replace(/·\s*·/g, '·')
    .replace(/^[\s·|]+|[\s·|]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 60);
}
export function extractLiveStatus(snap, lifecycle = null) {
  const frame = claudeTerminalFrame(snap);
  const showCount = frame?.count > 0 && !claudeServiceFooter(claudeBackgroundWork(lifecycle), frame);
  if (frame?.retryIn) return { verb: 'Waiting for model', detail: 'Retry in ' + frame.retryIn,
    bg: showCount ? frame.background : null };
  // A finished reply can leave servers running. A count alone cannot prove the reply ended.
  if (frame?.done && !frame.processing && showCount) {
    return { verb: 'Background', detail: '', bg: frame.background.replace(/\s+still running$/i, ''), backgroundOnly: true };
  }
  const lines = stripAnsi(frame ? `${frame.processing ? frame.recent : ''}\n${frame.footer}` : String(snap || ''))
    .split('\n').map((l) => l.trim()).filter(Boolean).slice(-16);
  let verb = null, detail = null, bg = showCount ? frame.background : null;
  for (const l of lines.reverse()) {
    if (!verb) {
      // claude: a Capitalized gerund + a parenthetical carrying an elapsed timer and/or a token count
      let m = l.match(/([A-Z][a-z]{2,}…)\s*\(([^)]*(?:\d+\s*s|token)[^)]*)\)/);
      // codex/claude: "Working (10s · esc to interrupt)" and friends
      if (!m) m = l.match(/\b(Working|Thinking|Running|Generating|Reading|Editing|Applying|Planning|Compacting|Summarizing)\b[^(]{0,3}\((\s*\d+\s*s[^)]*)\)/i);
      if (m) { verb = /…$/.test(m[1]) ? m[1] : m[1] + '…'; detail = cleanDetail(m[2]); }
    }
    if (!bg) {
      const b = l.match(/(\d+)\s+background\s+terminals?\s+running/i);
      if (b) bg = `${b[1]} bg ${b[1] === '1' ? 'terminal' : 'terminals'}`;
    }
    if (verb && bg) break;
  }
  if (!verb && !bg) return null;
  return { verb: verb || 'Working…', detail: detail || '', bg };
}

// #132 guaranteed story: when no native CLI transcript can be located, reconstruct the story from AIOS's
// OWN captured data. The REAL message text lives in the `messages` table (recentMessagesFor), attributed by
// `source` via story_spine.messageToEvent — so the operator's actual words show (not char-count
// placeholders), detect terminal-snapshot noise is dropped, and agent/supervisor injections are labeled
// instead of masquerading as operator bubbles. Session lifecycle markers come from the events table.
const _lifecycleEvents = db.prepare(
  `SELECT ts, type FROM events WHERE session_id = ? AND type IN ('launch','resume','exit') ORDER BY ts ASC LIMIT 50`,
);
const _freshQueuedLaunch = db.prepare("SELECT 1 FROM events WHERE session_id = ? AND type = 'launch-queued' LIMIT 1");
const _messagesInWindow=db.prepare("SELECT * FROM (SELECT * FROM messages WHERE session_id=? AND ts>? AND ts<=? AND NOT(direction='out' AND source='detect') ORDER BY ts DESC,id DESC LIMIT 400) ORDER BY ts,id");
function fallbackStory(sid,window) {
  const life = _lifecycleEvents.all(sid).map((r) => ({
    ts: r.ts,
    kind: 'sys',
    text: r.type === 'launch' ? 'Session launched.' : r.type === 'resume' ? 'Session resumed.' : 'Session exited.',
  }));
  const msgs = window ? spineFromMessages(_messagesInWindow.all(sid,window.after,window.end)) : spineFromMessages(recentMessagesFor(sid, 400));
  const markers=window ? life.filter(e=>e.ts>window.after&&e.ts<=window.end) : life;
  const events = projectReports([...markers, ...msgs].sort((a, b) => (a.ts || 0) - (b.ts || 0)),window?.rows||[]);
  return events;
}

const cache = createBoundedCache(); // local RAM only; at most 16 MiB of parsed report payloads
const inFlight = new Map();
const rolloutPaths = new Map();
let rolloutInventory = null;
let inventoryAt = 0;
let inventoryFlight = null;
async function rolloutFiles(force = false) {
  if (!force && rolloutInventory && Date.now() - inventoryAt < 30_000) return rolloutInventory;
  if (!inventoryFlight) inventoryFlight = codexRolloutFiles().then(files => {
    rolloutInventory = files.sort().reverse(); inventoryAt = Date.now(); return rolloutInventory;
  }).finally(() => { inventoryFlight = null; });
  return inventoryFlight;
}

// Instant load: transcripts run to 80–200 MB, and reading+parsing the whole thing on every open is
// the slowness. Most users only need the recent conversation, so by default we read just the TAIL
// and keep the last few OPERATOR rounds (a round = one operator message → everything until the next;
// supervisor '[Supervisor] …' messages are shown but do NOT count as round boundaries). ?full=1
// reads the whole file; ?rounds=N tunes the window.
const DEFAULT_ROUNDS = 1; // instant first paint: one COMPLETED round (request → report; ?rounds=N for more)
// Round semantics + trimming live in story.js (pure, testable): a round = an operator request whose
// turn reached a completed report; in-flight requests ride along without counting.
// An exact native UUID wins regardless of cwd. Missing bindings can be recovered only with launch
// evidence (request, launch time, cwd and exclusive ownership), never a newest/largest-file guess.
async function findCodexLog(s) {
  // Legacy unbound rows lack the queued-launch contract. Do not repeatedly crawl native storage
  // for them, and never fill that evidence gap with a same-cwd conversation.
  if (!s?.agent_since && !s?.codex_uuid && (!s?.id || !_freshQueuedLaunch.get(s.id) && !localResume(s.id)?.since)) return null;
  const bound = s?.codex_uuid && rolloutPaths.get(s.codex_uuid);
  if (bound) {
    try { await stat(bound); return bound; } catch { rolloutPaths.delete(s.codex_uuid); }
  }
  const local = continuationCodexSessions(s.id);
  const inventory = local ? () => codexRolloutFiles(local) : rolloutFiles;
  let files = await inventory();
  // 1) captured UUID — authoritative, cwd-independent. The UUID is the full trailing filename component.
  if (s?.codex_uuid) {
    let hit = pickRolloutByUuid(files, s.codex_uuid);
    if (!hit) { files = await inventory(true); hit = pickRolloutByUuid(files, s.codex_uuid); }
    if (hit) { rolloutPaths.set(s.codex_uuid, hit); return hit; }
    return null; // an authoritative but missing UUID must never fall through to a sibling
  }
  if (s?.id) {
    let recovered = await bindCodexLaunchTranscript(s.id, { files });
    // A file can appear just after the previous Story request. Refresh the shared inventory at
    // most once per second for unresolved launches, rather than hiding it behind a 30s cache miss.
    if (!recovered && Date.now() - inventoryAt >= 1000) {
      recovered = await bindCodexLaunchTranscript(s.id, { files: await inventory(true) });
    }
    return recovered;
  }
  return null;
}

const nativeIdentity = s => `${s?.tool}|${s?.codex_uuid || ''}|${s?.claude_transcript || ''}`;

async function storySource(sid) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const s = getSession(sid);
    if (!s) return null;
    const project = s.project_id ? getProject(s.project_id) : null;
    const cwd = s.worktree_path || project?.path || null;
    if (s.tool === 'pi') {
      const file = await piStoryFile(DATA_DIR, sid, cwd).catch(() => null);
      return { s, cwd, file };
    }
    const primary = s.tool === 'codex'
      ? await findCodexLog(s)
      : await findClaudeLog(cwd, s, { claimed: otherClaudeTranscripts(sid), allowHeuristic: false, statFile: stat });
    // Read-only original-history copy. Never feed its stale questions back
    // into the live observer, or use a past transcript to change lifecycle.
    const file = primary || await deviceHistory(db,s);
    // Binding/recovery can finish during a filesystem read. Resolve again with the new identity.
    if (nativeIdentity(s) === nativeIdentity(getSession(sid))) return { s, file, recovered:!!file&&!primary };
  }
  const s = getSession(sid);
  return s ? { s, file: null } : null;
}

function ownStory(sid,options) {
  const s=getSession(sid), window=s && fallbackReportWindow(s,options);
  const events = fallbackStory(sid,window);
  return { sessionId: sid, events, meta: { file: null, source: 'fallback', binding:s?.tool==='codex'?s.codex_uuid:null, count: events.length,
    ...(window?{trimmed:!!window.cursor,cursor:window.cursor}:{}),
    note: events.length ? 'reconstructed from AIOS’s own message log (native CLI transcript not found)' : 'no messages recorded for this session yet' } };
}

function invalidPage() {
  return Object.assign(Error('Story source changed. Reload the recent conversation.'), { code: 'STORY_CURSOR_INVALID' });
}

function workspaceNote(basis) {
  if (basis === 'conversation only') return 'Original workspace files are unavailable.';
  if (basis?.startsWith('saved commit ')) return 'Using the saved commit. Uncommitted edits may be missing.';
  if (basis === 'saved workspace') return 'Using the saved workspace. More recent edits may be missing.';
  return '';
}

// The session outlives the CLI thread. At the start of a new thread, page back
// into the previous reports and verified snapshot under the same Story identity.
// The cursor selects a page, never a filesystem path or another conversation.
// A cursor only addresses a generation and a position inside its verified
// transcript. Its frozen end excludes later turns when the same UUID returns.
export async function storyFor(sid, options = {}) {
  const s=getSession(sid);
  if (!s?.agent_since || nodeForSession(s)) return localStory(sid,options);
  const intervals=agentIntervals(sid);
  if (intervals[0]?.until!==s.agent_since) throw invalidPage();
  const encode=(index,cursor)=>Buffer.from(JSON.stringify({source:'agents',sid,at:s.agent_since,index,cursor})).toString('base64url');
  let index=0, cursor=null;
  if (options.cursor) {
    let c;
    try { c=JSON.parse(Buffer.from(options.cursor,'base64url')); } catch {}
    if (c?.source!=='agents' || c.sid!==sid || c.at!==s.agent_since || !Number.isInteger(c.index) ||
        c.index<0 || c.index>intervals.length || c.cursor!=null && typeof c.cursor!=='string') throw invalidPage();
    index=c.index; cursor=c.cursor;
  }
  const events=[];
  let meta, next=null;
  for (;index<=intervals.length;index++) {
    const old=intervals[index-1], lower=intervals[index];
    const opts={...options,cursor};
    const result=old ? await localStory(sid,opts,old) : await currentStoryFor(sid,opts);
    if (!meta && !old) meta=result.meta;
    const page=result.events.filter(e=>!lower || e.ts>=lower.until);
    const earlier=result.meta.cursor && !options.full && (!lower || page.length===result.events.length);
    if (old) for (const [i,e] of page.entries()) if (e.kind==='ask') page[i]={...e,historical:true};
    events.unshift(...page);
    if (earlier) { next=encode(index,result.meta.cursor); break; }
    if (!lower) break;
    const label=tool=>tool==='codex'?'Codex':'Claude Code';
    const text=lower.tool===lower.next.tool ? label(lower.tool)+' · Context refreshed' :
      label(lower.tool)+' → '+label(lower.next.tool)+(lower.next.mode==='resume'?' · Resumed':' · Fresh context');
    events.unshift({kind:'sys',agentChange:true,ts:lower.until,text});
    cursor=null;
    if (!options.full && (old || page.some(e=>e.kind==='you'))) { next=encode(index+1,null); break; }
  }
  // Every page identifies the live feed, including pages read entirely from
  // an older file. A fallback-to-native change still replaces the browser feed.
  if (!meta) {
    const source=await storySource(sid);
    meta=source?.file ? {file:source.file,source:'transcript'} :
      {file:null,source:'fallback',binding:s.tool==='codex'?s.codex_uuid:null};
  }
  const current=getSession(sid);
  if (current?.agent_since!==s.agent_since) throw invalidPage();
  return {sessionId:sid,events,meta:{...meta,agentSince:s.agent_since,
    cursor:next,trimmed:!!next,count:events.length}};
}

async function archivedPage(sid,old,options) {
  const cutoff=old.agent_since || 0;
  if (!old.file || !old.cursor) return {events:fallbackStory(sid,{after:cutoff,end:old.until-1}),meta:{}};
  if (options.cursor) {
    let c,end;
    try {
      c=JSON.parse(Buffer.from(options.cursor,'base64url'));
      end=JSON.parse(Buffer.from(old.cursor,'base64url'));
    } catch { throw invalidPage(); }
    if (c.identity!==end.identity || c.offset>end.offset) throw invalidPage();
  }
  const result=await readStoryPage({file:old.file,rounds:options.rounds||DEFAULT_ROUNDS,
    cursor:options.cursor || old.cursor,full:!!options.full});
  const native=result.events.filter(e=>e.ts<old.until);
  const first=native.find(e=>e.ts)?.ts || cutoff;
  const last=options.cursor ? native.at(-1)?.ts || first : old.until-1;
  const inputs=storyInputsFor(sid,Math.max(cutoff,first-20000)).filter(i=>i.ts<=last);
  const projection=reconcileStoryInputs(native,inputs,{historical:true,receipts:result.meta.inputReceipts,windowStart:first});
  const events=projectReports(projection.events,storyReportRows({...old,id:sid},first,last,options.full?100:options.rounds||1));
  return {events,meta:{file:old.file,cursor:result.meta.cursor}};
}

async function localStory(sid, options = {}, old=null) {

  const session = getSession(sid);
  const read = opts => old ? archivedPage(sid,old,opts) : currentStoryFor(sid,opts);
  const saved = !old?.agent_since && session?.local_resume && !nodeForSession(session) && localResume(sid);
  if (!saved?.since) {
    const result = await read(options);
    const note = workspaceNote(saved?.workspace?.basis);
    if (!note || options.cursor || !result.events) return result;
    const events = [...result.events, { kind: 'sys', ts: saved.workspace.since, text: note }].sort((a, b) => a.ts - b.ts);
    return { ...result, events, meta: { ...result.meta, count: events.length } };
  }
  let prior;
  if (options.cursor) {
    try {
      const decoded = JSON.parse(Buffer.from(options.cursor, 'base64url'));
      if (decoded.source === 'prior-thread') prior = decoded;
    } catch {}
  }
  const result = await read(prior ? { ...options, cursor: null } : options);
  if (!result.meta || !prior && result.meta.cursor && !options.full) return result;
  const current = getSession(sid);
  if (!current || current.local_resume !== session.local_resume) throw invalidPage();
  const previous = { ...current, ...saved.original };
  const file = await deviceHistory(db, previous);
  const identity = JSON.stringify([sid, saved.since, nativeIdentity(current), result.meta.file, file]);
  if (prior && (prior.identity !== identity || !['native','reports'].includes(prior.page) ||
      prior.cursor != null && typeof prior.cursor !== 'string' || prior.page === 'native' && !file)) throw invalidPage();
  const page = (page, cursor) => Buffer.from(JSON.stringify({ source: 'prior-thread', identity, page, cursor })).toString('base64url');
  const snapshot = file && await readStoryPage({ file, rounds: options.rounds || DEFAULT_ROUNDS,
    full: !!options.full, cursor: prior?.page === 'native' ? prior.cursor : null });
  const cutoff = saved.since - 1;
  const historical = (snapshot?.events || []).filter(e => e.ts <= cutoff)
    .map(e => e.kind === 'ask' ? { ...e, historical: true } : e);
  const last = historical.reduce((max, event) => Math.max(max, event.ts || 0), -1);
  const window = prior?.page !== 'native' && fallbackReportWindow(previous, {
    rounds: options.rounds, full: options.full, cursor: prior?.cursor, afterTs: last, beforeTs: cutoff,
  });
  const records = prior?.page === 'native' ? [] : fallbackStory(sid, window || { after: last, end: cutoff });
  const events = [];
  let cursor = null;
  if (window?.cursor && !options.full) cursor = page('reports', window.cursor);
  else if (window && file && !options.full) cursor = page('native', null);
  else {
    events.push(...historical);
    if (snapshot?.meta.cursor && !options.full) cursor = page('native', snapshot.meta.cursor);
  }
  events.push(...records);
  if (!prior) {
    const text = ['Continued from saved conversation history.', workspaceNote(saved.workspace?.basis)].filter(Boolean).join(' ');
    events.push({ kind: 'sys', ts: saved.since, text });
    events.push(...result.events.filter(e => e.ts >= saved.since && !(e.kind === 'sys' && e.text === 'Session launched.')));
  }
  if (nativeIdentity(current) !== nativeIdentity(getSession(sid))) throw invalidPage();
  return { ...result, events, meta: { ...result.meta, count: events.length, trimmed: !!cursor, cursor } };
}

async function currentStoryFor(sid, options) {
  // A recovered file is immutable. Page newer device-local completions first,
  // then transition into its actual native rounds without hiding later replies.
  let bridge;
  if(options.cursor)try{const c=JSON.parse(Buffer.from(options.cursor,'base64url'));if(c?.source==='recovered-bridge')bridge=c;}catch{}
  let result;
  try { result = await nativeStoryFor(sid, bridge?{...options,cursor:null}:options); }
  catch (error) {
    // The volume can disappear between locating the exact transcript and
    // opening its bytes. An old page cursor must never cross that boundary.
    if (options.cursor || nodeForSession(sid) || !getSession(sid) ||
        !['ENOENT','ENOTDIR','ENOTCONN','ENXIO','ESTALE','EIO','ETIMEDOUT'].includes(error.code)) throw error;
    result=ownStory(sid,options);
  }
  if(bridge && (!result.meta?.recovered || bridge.sid!==sid || bridge.file!==result.meta.file ||
      (!bridge.native && typeof bridge.cursor!=='string')))
    throw Object.assign(Error('Story source changed. Reload the recent conversation.'),{code:'STORY_CURSOR_INVALID'});
  if(result.meta?.recovered){
    result={...result,events:result.events.map(e=>e.kind==='ask'&&!e.answered?{...e,historical:true}:e)};
    if(!options.full && (!options.cursor || bridge && !bridge.native)){
      const s=getSession(sid), last=Math.max(0,...result.events.map(e=>e.ts||0));
      const w=fallbackReportWindow(s,{rounds:options.rounds,afterTs:last,cursor:bridge?.cursor});
      if(w){const events=fallbackStory(sid,w);
        const cursor=Buffer.from(JSON.stringify({source:'recovered-bridge',sid,file:result.meta.file,...(w.cursor?{cursor:w.cursor}:{native:true})})).toString('base64url');
        return {sessionId:sid,events,meta:{source:'transcript',file:result.meta.file,recovered:true,count:events.length,trimmed:true,cursor}};
      }
    }
  }
  // Do not bake delivery receipts into the file-mtime cache: accepting an input can precede
  // any native transcript append. Remote execution applies this overlay on its owning device.
  if (!nodeForSession(sid) && ['claude', 'codex', 'pi'].includes(getSession(sid)?.tool) && result.meta?.source === 'transcript') {
    const first = Math.min(...result.events.filter(event => event.ts > 0).map(event => event.ts));
    const lower = result.meta.inputWindowStart ?? first;
    const since = Number.isFinite(lower) ? Math.max(0, lower - 20000) : 0;
    const inputs = reconcileStoryInputs(result.events, storyInputsFor(sid, Math.max(since, localResume(sid)?.since || 0)), {
      historical: !!options.cursor, receipts: result.meta.inputReceipts, windowStart: lower,
    });
    const {readInputIds} = inputs;
    const from=Number.isFinite(first)?first:0;
    const to=options.cursor?Math.max(0,...result.events.map(e=>e.ts||0)):Number.MAX_SAFE_INTEGER;
    const events=projectReports(inputs.events,storyReportRows(getSession(sid),from,to,options.full?100:Math.max(2,options.rounds||1)));
    const { inputReceipts, inputWindowStart, ...meta } = result.meta;
    return { ...result, events, meta: { ...meta, readInputIds, count: events.length } };
  }
  if (result.meta?.inputReceipts) {
    const { inputReceipts, inputWindowStart, ...meta } = result.meta;
    return { ...result, meta };
  }
  return result;
}

async function nativeStoryFor(sid, { rounds = DEFAULT_ROUNDS, full = false, cursor = null, timings = {} } = {}) {
  if (nodeForSession(sid)) {
    const query = new URLSearchParams({ rounds: String(rounds), ...(full ? { full: '1' } : {}), ...(cursor ? { cursor } : {}) });
    return executionRequest(sid, '/story?' + query);
  }
  let began = performance.now();
  const source = await storySource(sid);
  timings.source = performance.now() - began;
  if (!source) return { error: 'no such session' };
  const { file } = source;
  if (!file) return ownStory(sid,{rounds,full,cursor});
  if (source.s.tool === 'pi') {
    if (cursor) throw invalidPage();
    const result = await piStory(file, sid, source.cwd);
    const current = getSession(sid);
    if (current?.tool !== 'pi' || current.worktree_path !== source.s.worktree_path || current.project_id !== source.s.project_id) throw invalidPage();
    return result;
  }
  began = performance.now();
  const st = await stat(file);
  timings.stat = performance.now() - began;
  const key = `${sid}|${full ? 'full' : 'r' + rounds}|${cursor || ''}`;
  const hit = cache.get(key);
  if (nativeIdentity(source.s) !== nativeIdentity(getSession(sid))) return ownStory(sid);
  if (hit && hit.file === file && hit.mtimeMs === st.mtimeMs && hit.ctimeMs === st.ctimeMs && hit.size === st.size && hit.ino === st.ino && hit.dev === st.dev) return { sessionId: sid, events: hit.events,
    meta: { ...hit.meta, readMode: 'cached', ioBytes: 0, parsedRecords: 0 } };
  const flightKey = `${key}|${file}|${st.dev}|${st.ino}|${nativeIdentity(source.s)}`;
  began = performance.now();
  if (inFlight.has(flightKey)) {
    const result = await inFlight.get(flightKey);
    timings.read = performance.now() - began;
    return result;
  }
  const flight = readStoryPage({ file, rounds, full, cursor, sourceIdentity: `${st.dev}|${st.ino}` }).then(result => {
    timings.read = performance.now() - began;
    if (nativeIdentity(source.s) !== nativeIdentity(getSession(sid))) return ownStory(sid);
    const { events } = result;
    const meta = { ...result.meta, file, mtimeMs: st.mtimeMs, source: 'transcript', ...(source.recovered?{recovered:true}:{}) };
    cache.set(key, { file, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino, dev: st.dev, events, meta });
    return { sessionId: sid, events, meta };
  }).finally(() => { inFlight.delete(flightKey); });
  inFlight.set(flightKey, flight);
  return flight;
}

const storyUpdates = createStoryUpdates({ bus, statFile: stat, resolve: async sid => {
  const source = await storySource(sid);
  if (!source) return null;
  const { s, file } = source;
  return { file, state: [s.agent_since, s.status, s.question, s.summary, s.provider_issue, file ? null : s.revision, storyReportRevision(s),
    ['claude', 'codex', 'pi'].includes(s.tool) ? storyInputRevision(sid) : null] };
} });
// Bind downloads to one actual report. The browser cannot supply a file list
// or cause arbitrary client-authored Markdown to be evaluated as a grant.
route('GET', '/api/session/:id/report.zip', async (req, res, { id }, url) => {
  const session = getSession(id);
  const ts = url.searchParams.get('ts'), key = url.searchParams.get('key') || '';
  if (!session || !ts) return json(res, 404, { error: 'Report not found' });
  try {
    const story = await reportForExport(options=>storyFor(id,options), ts, key, ()=>res.destroyed);
    if (res.destroyed) return;
    if (!story) return json(res, 404, { error: 'Report not found. Refresh Story and retry.' });
    await sendReportZip(res, { session, story, host: req.headers.host, resolveFile: resolveSessionFile, types: renderedTypes });
  } catch (error) {
    if (res.headersSent) return res.destroy();
    return json(res, error.status || 500, { error: error.status === 413 ? error.message : 'Unable to export this report.' });
  }
});

route('GET', '/api/session/:id/story/image', async (req, res, { id: sid }, url) => {
  try {
    const source = await storySource(sid);
    if (!source) return json(res, 404, { error: 'Story image is no longer available.' });
    const ref = url.searchParams.get('ref');
    let image = source.file && await readStoryImage({ file: source.file, ref }).catch(error => {
      if (error.code !== 'STORY_IMAGE_MISSING') throw error;
    });
    if (!image && source.s.agent_since) {
      for (const h of agentIntervals(sid)) {
        if (!h.file || h.file===source.file) continue;
        image=await readStoryImage({file:h.file,ref}).catch(()=>null);
        if (image) break;
      }
    }
    if (!image) {
      const saved = localResume(sid);
      const file = saved?.since && await deviceHistory(db, { ...source.s, ...saved.original });
      if (!file) return json(res, 404, { error: 'Story image is no longer available.' });
      image = await readStoryImage({ file, ref });
    }
    send(res, 200, Buffer.from(image.data), { 'content-type': image.mime,
      'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
  } catch (error) {
    json(res, ['STORY_IMAGE_MISSING', 'ENOENT'].includes(error.code) ? 404 : 503,
      { error: 'Story image is unavailable. Reload the recent conversation.' });
  }
});
route('GET', '/api/session/:id/story/updates', (req, res, { id: sid }) => {
  if (!getSession(sid)) return json(res, 404, { error: 'no such session' });
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.flushHeaders?.();
  const done = storyUpdates.subscribe(sid, res);
  req.on('close', done);
  res.on('error', done);
});

// One bounded cursor page of excerpts for the Story margin. Use the same
// normalized input identities as the full page, without tools, media or steps.
function storyOutline(events) {
  const out = [];
  let turn;
  for (const e of events) {
    if (e.indent) continue;
    const text = String(e.body || e.text || e.title || '').slice(0, 420);
    if (e.kind === 'you' && !/^\s*\[supervisor\]/i.test(text)) {
      turn = { kind:e.kind, ts:e.ts, messageId:e.messageId, inputMessageId:e.inputMessageId, body:text };
      out.push(turn);
    } else if (turn && (e.kind === 'report' || e.kind === 'note' && !turn.reply) && text) {
      turn.reply = text;
    }
  }
  return out.slice(-40);
}

route('GET', '/api/session/:id/story', async (req, res, { id: sid }, url) => {
  try {
    const full = url?.searchParams?.get('full') === '1';
    const rounds = Math.max(1, Math.min(20, Number(url?.searchParams?.get('rounds')) || DEFAULT_ROUNDS));
    const cursor = url?.searchParams?.get('cursor') || null;
    const outline = url.searchParams.get('outline') === '1';
    if (outline && (!cursor || full)) return json(res, 400, { error:'A bounded history page is required.' });
    const timings = {};
    const r = await storyFor(sid, { rounds, full, cursor, timings });
    if (r.error) return json(res, 404, { error: r.error });
    if (outline) {
      const { source, file, binding, agentSince, cursor:next } = r.meta;
      const previews = storyOutline(r.events);
      return json(res, 200, { sessionId:r.sessionId, events:previews, meta:{ source, file, binding, agentSince, cursor:next } });
    }
    // Live session status (NOT baked into storyFor's cached meta — status changes far more often than
    // the transcript) so the story view can show a calming "working" animation while the agent runs.
    const s = getSession(sid);
    if (!cursor && s?.tool === 'codex' && !r.meta?.recovered) {
      if (r.meta?.source === 'transcript') rememberStoryQuestions(s, r.events);
      // The native Story already includes questions in this page; the background observer keeps
      // durable/out-of-page questions current and emits an invalidation when it finds a new one.
      // Never hold a complete report behind a SECOND read of the same remote transcript.
      void refreshCodexQuestions(s, { file: r.meta?.source === 'transcript' ? r.meta.file : null });
      r.events = overlayCodexQuestions(getSession(sid), r.events);
    }
    // Queued updates already have a durable receipt but no native turn yet.
    r.events = r.events.map(event => {
      if (event.kind !== 'you' || event.replyAnswers || !event.clientMessageId?.startsWith('question-update-')) return event;
      const update = answerUpdate(event.body ?? event.text);
      return update ? { ...event, replyAnswers: [update] } : event;
    });
    // Live CLI status line (only while working; one cheap capture-pane, off the cache since it changes
    // every second). Fail-open — a missing status just falls back to the generic working animation.
    const paneBegan = performance.now();
    let liveStatus = null;
    if (!cursor && s?.status === 'working') {
      try { liveStatus = extractLiveStatus(await snapshot(sid, 16), s.tool === 'claude' ? getClaudeLifecycle(sid) : null); } catch {}
    }
    // Native transcript parsers expose structured AskUserQuestion calls, but ordinary terminal gates
    // (including Claude's initial workspace-trust screen) never enter that transcript. Project the
    // durable waiting question into Story whenever no unanswered transcript ask already represents it.
    // This field is deliberately outside the cached story: it vanishes as soon as the reply resumes.
    let pendingQuestion = null;
    const hasTranscriptAsk = r.events.some((event) => event.kind === 'ask' && !event.answered && !event.closed && !event.historical);
    if (!cursor && s?.status === 'waiting' && s.tool !== 'pi' && !hasTranscriptAsk) {
      let terminal = null;
      try { terminal = terminalQuestionPrompt(await snapshot(sid, 32)); } catch {}
      // Waiting also means a completed report, an interruption or an idle composer. s.question
      // is a heuristic terminal summary, NOT evidence of an actionable question. Only a live
      // prompt (or the structured transcript asks above) may get answer controls in Story.
      if (terminal?.question) pendingQuestion = {
        ts: s.last_activity || Date.now(),
        body: terminal.question,
        options: terminal?.options?.map((option) => ({ label: option.label })) || [],
      };
    }
    // Terminal-only model failures may never appear in the native transcript. Always project fresh
    // durable state separately from paged/cached history. A report id binds Continue to THIS episode.
    const current = getSession(sid);
    const issue = !cursor && ['working', 'waiting'].includes(current?.status) ? providerIssue(current.provider_issue) : null;
    const liveIssue = issue ? { ...issue, reportId: getLatestAttentionReport(sid)?.id || null } : null;
    timings.pane = performance.now() - paneBegan;
    res.setHeader('server-timing', Object.entries(timings).map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`).join(', '));
    json(res, 200, { ok: true, ...r, status: current?.status || null, sessionRevision: current?.revision, liveStatus,
      pendingQuestion: liveIssue ? null : pendingQuestion, providerIssue: liveIssue });
  } catch (e) {
    json(res, e.code === 'STORY_CURSOR_INVALID' ? 409 : 500, { error: String(e.message || e).slice(0, 300), code: e.code });
  }
});
