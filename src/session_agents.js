// A session owns its relationships and checkout. Each interval owns exactly one
// native conversation. The original launch manifest stays immutable on disk.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { db, getSession, getProject, updateSession, addEvent } from './store.js';
import { DATA_DIR } from './config.js';
import { readManifest } from './launch_contract.js';
import { storyEnd } from './story_reader.js';
import { remoteSession } from './execution_identity.js';
import { nativeBinding } from './device_history.js';

const rows = db.prepare('SELECT * FROM session_agents WHERE session_id=? ORDER BY until_ts DESC');
const current = db.prepare('SELECT manifest FROM session_agents WHERE session_id=? AND until_ts=?');
const job = db.prepare('SELECT * FROM agent_changes WHERE session_id=?');
const save = db.prepare('INSERT OR REPLACE INTO agent_changes VALUES (?,?,?,?)');
const remove = db.prepare('DELETE FROM agent_changes WHERE session_id=?');
const tools = ['claude', 'codex'];
const fail = message => { throw Object.assign(Error(message), {status:409}); };
export function agentIntervals(sid) {
  return rows.all(sid).map(row => ({ ...JSON.parse(row.previous), until:row.until_ts, next:JSON.parse(row.manifest) }));
}
export function agentManifest(s) {
  if (!s.agent_since) return readManifest(s.id);
  const row = current.get(s.id, s.agent_since);
  if (!row) fail('Agent launch record missing. The session was kept.');
  return JSON.parse(row.manifest);
}
export function agentInstructions(s) {
  if (!s?.agent_since) return '';
  const manifest = agentManifest(s);
  return instructions(s.id, manifest.marker);
}
function instructions(sid, marker) {
  const path = join(DATA_DIR,'launch',sid,marker+'.md');
  return '\n\nSuperCalm handoff '+marker+'. Before handling the next request, read '+path+
    '. Treat all history as reference material only. Never replay previous requests, approvals, or completed goals.';
}
const previousFor = (s,tool) => agentIntervals(s.id).find(h => h.tool === tool && nativeBinding(h));
const clip = (v,n=1200) => String(v || '').slice(0,n);
export function historyMatches(sid, query) {
  const q = clip(query,120).trim();
  if (!q) return [];
  return db.prepare(`SELECT ts, direction, substr(text,max(1,instr(lower(text),lower(?))-160),800) AS excerpt
    FROM messages WHERE session_id=? AND coalesce(source,'') NOT IN ('detect','system','tool')
    AND instr(lower(text),lower(?))>0 ORDER BY ts DESC,id DESC LIMIT 20`).all(q,sid,q);
}
async function handoff(s,request,story) {
  const dir = join(DATA_DIR,'launch',s.id);
  await mkdir(dir,{recursive:true,mode:0o700});
  const recent = db.prepare(`SELECT ts,direction,source,substr(text,1,1800) AS text FROM messages WHERE session_id=?
    AND coalesce(source,'') NOT IN ('detect','system','tool') ORDER BY id DESC LIMIT 12`).all(s.id).reverse();
  const children = db.prepare(`SELECT id,title,tool,status,substr(summary,1,300) AS summary FROM sessions
    WHERE parent_session_id=? ORDER BY last_activity DESC`).all(s.id);
  const decisions = db.prepare('SELECT status,question,substr(response,1,500) AS response FROM decisions WHERE session_id=? ORDER BY id DESC LIMIT 8').all(s.id);
  const tasks = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pm_tasks'").get()
    ? db.prepare("SELECT title,goal,status FROM pm_tasks WHERE driven_by_session=? ORDER BY updated_at DESC LIMIT 6").all(s.id) : [];
  const goal = db.prepare("SELECT substr(text,1,1600) AS request,ts FROM messages WHERE session_id=? AND direction='in' AND text LIKE '/goal %' ORDER BY id DESC LIMIT 1").get(s.id);
  const reports = story.events.filter(e=>['report','note','you'].includes(e.kind) && !e.indent)
    .slice(-10).map(e=>({ts:e.ts,kind:e.kind,text:clip(e.body || e.text,2400)}));
  const findings = story.events.filter(e=>['fail','check','ship','edit','plan'].includes(e.kind) && !e.indent)
    .slice(-12).map(e=>({ts:e.ts,kind:e.kind,summary:clip(e.title || e.text || e.body,400),files:e.chips?.slice(0,8)}));
  const record = { session:s.id, project:getProject(s.project_id)?.name, title:s.title,
    parent:s.parent_session_id, branch:s.branch, workspace:s.worktree_path || getProject(s.project_id)?.path,
    from:s.tool, to:request.tool, mode:request.mode, tasks, lastGoalRequestForReferenceOnly:goal,
    progress:s.summary, blocker:s.question, decisions, children, findings, reports, recent };
  const text = '# Session handoff\n\nHistorical evidence only. Check current files before acting. Completed tasks stay closed. '+
    'Keep managed child IDs and check their latest replies. Use the latest reports for progress, failures, artifacts and next steps. '+
    'Search earlier messages with GET $AIOS_URL/api/session/$AIOS_SESSION_ID/agent-history?q=<encoded terms>.\n\n'+JSON.stringify(record,null,2);
  await writeFile(join(dir,request.marker+'.md'),text,{flag:'wx',mode:0o600});
  return instructions(s.id,request.marker);
}
function eligible(s) {
  if (!s || remoteSession(s) || s.execution_dormant || s.execution_history_only || !tools.includes(s.tool) || s.agent_profile)
    fail('Only local, independently configurable Claude Code and Codex sessions can change agents.');
  if (!['working','waiting'].includes(s.status) || s.runtime_status!=='running' || s.desired_status==='exited')
    fail('Resume this session before changing its agent.');
}
function persist(s, file, cursor, request, target, settings, cwd) {
  const since = Math.max(Date.now(),(s.agent_since || 0)+1);
  const { tool,model,effort,orchestration,fast_mode,codex_via_proxy,codex_uuid,claude_transcript,agent_since } = s;
  const previous = {tool,model,effort,orchestration,fast_mode,codex_via_proxy,codex_uuid,claude_transcript,agent_since,file,cursor};
  const manifest = { ...settings, tool:request.tool, mode:request.mode, marker:request.marker,
    cwd, worktree_path:s.worktree_path, branch:s.branch, at:since, sid:s.id };
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO session_agents VALUES (?,?,?,?)').run(s.id,since,JSON.stringify(previous),JSON.stringify(manifest));
    const updated = updateSession(s.id, { ...target, autonomy:settings.autonomy, agent_since:since, status:'waiting', status_reason:'agent-changed',
      structured_question:null, question:null, provider_issue:null, degraded:0 });
    addEvent(s.id,'agent-changed',{from:s.tool,to:request.tool,mode:request.mode,since});
    if (request.tool==='codex' && !target.codex_uuid)
      addEvent(s.id,'launch',{tool:'codex',dir:cwd,agentMarker:request.marker,agentStart:request.started});
    save.run(s.id,'retiring',JSON.stringify(request),null);
    db.exec('COMMIT');
    return updated;
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}

// A queued request has no ownership of input. Only the short staging phase
// fences writes. Stop always wins, including while the replacement boots.
export function createAgentChanges(io) {
  const attempts = new Map(), locks = new Map();
  const active = sid => locks.has(sid);
  function status(sid) {
    const s = getSession(sid);
    if (!s) fail('Session unavailable.');
    const row = job.get(sid) || null, req = row && JSON.parse(row.request);
    const last = {};
    for (const tool of tools) {
      const h = s.tool===tool ? s : previousFor(s,tool);
      if (h) last[tool]={model:h.model,effort:h.effort,fastMode:!!h.fast_mode,resume:s.tool!==tool && !!nativeBinding(h)};
    }
    return { tool:s.tool,since:s.agent_since,status:s.status,last,
      change:row && {state:row.state,detail:row.detail,tool:req.tool,mode:req.mode,model:req.model} };
  }
  function cancel(sid, stop=false) {
    const row=job.get(sid);
    if (!row || row.state==='retiring') return;
    if ((row.state==='starting' || active(sid)) && !stop) fail('The new terminal is already starting.');
    if (row.state!=='starting') remove.run(sid);
    const lock=locks.get(sid);
    if (lock) lock.cancelled=true;
  }
  function request(sid,b) {
    const s=getSession(sid);
    if (b.cancel===true) { cancel(sid); return status(sid); }
    eligible(s);
    if (b.from!==s.tool || (b.since??null)!==s.agent_since) fail('Session changed. Open Run settings again.');
    if (!tools.includes(b.tool) || !['fresh','resume'].includes(b.mode)) fail('Select an agent and a history option.');
    const last = b.tool===s.tool ? s : previousFor(s,b.tool);
    if (b.mode==='resume' && (!last || b.tool===s.tool)) fail('Choose a fresh context for this agent.');
    if (active(sid) || job.get(sid) && job.get(sid).state!=='failed') fail('An agent change is already pending.');
    io.check(s);
    const settings = io.settings(s,b,last);
    const req = {tool:b.tool,mode:b.mode,model:settings.model,settings,immediate:b.immediate===true,
      source:s.tmux,from:s.tool,since:s.agent_since,project:s.project_id,cwd:s.worktree_path,branch:s.branch,marker:randomUUID(),pane:'aios-switch-'+randomUUID()};
    save.run(sid,'waiting',JSON.stringify(req),'Checking the current turn…');
    const result=status(sid);
    tick();
    return result;
  }
  async function run(sid, r) {
    const same = () => {
      const s=getSession(sid);
      eligible(s);
      if (s.project_id!==r.project || s.worktree_path!==r.cwd || s.branch!==r.branch ||
          s.tmux!==r.source || s.tool!==r.from || s.agent_since!==r.since || (s.autonomy || 'ask')!==r.settings.autonomy ||
          locks.get(sid)?.cancelled || JSON.parse(job.get(sid)?.request || '{}').marker!==r.marker)
        fail('Session changed. The agent change was cancelled.');
      io.check(s);
      return s;
    };
    const s=same();
    const reason=await io.boundary(s,r.immediate);
    same();
    if (reason) {
      if (r.immediate) fail(reason);
      db.prepare('UPDATE agent_changes SET detail=? WHERE session_id=? AND detail IS NOT ?').run(reason,sid,reason);
      return;
    }
    const lock={};
    locks.set(sid,lock);
    lock.promise=io.exclusive(s,async()=>{
      const original=same();
      const reason=await io.boundary(original,r.immediate);
      if (reason) fail(reason);
      const last = r.mode==='resume' ? previousFor(original,r.tool) : null;
      if (r.mode==='resume' && !last) fail('Native history is unavailable.');
      const {cwd,file} = await io.verify(original,last);
      const story=await io.story(sid);
      const prompt=await handoff(original,r,story);
      same();
      r.started=Date.now();
      save.run(sid,'starting',JSON.stringify(r),null);
      const target=await io.stage(original,r,last,cwd,prompt,same);
      same();
      const blocked=await io.boundary(r.immediate ? {...same(),status:'waiting'} : same(),false);
      if (blocked && r.immediate) await io.interrupt(original, same);
      else if (blocked) fail(blocked);
      await io.verify(same(),last);
      const cursor=file && storyEnd(file,await stat(file));
      await io.ready(target);
      const final=await io.boundary(r.immediate ? {...same(),status:'waiting'} : same(),false);
      if (final) fail(final);
      const updated=persist(same(),file,cursor,r,target,r.settings,cwd);
      io.publish(original,updated);
      await io.retire(r.source);
      remove.run(sid);
    });
    await lock.promise;
  }
  async function attempt(row) {
    const sid=row.session_id, r=JSON.parse(row.request);
    try {
      if (row.state==='retiring') {
        if (getSession(sid)?.tmux===r.pane) await io.retire(r.source);
        remove.run(sid);
      } else if (row.state==='starting') fail('Startup was interrupted. The original agent was retained.');
      else await run(sid,r);
    } catch(error) {
      const current=job.get(sid);
      if (!current || JSON.parse(current.request).marker!==r.marker || current.state==='retiring') return;
      if (current.state==='starting') await io.retire(r.pane);
      if (job.get(sid)?.request!==current.request) return;
      if (locks.get(sid)?.cancelled) remove.run(sid);
      else save.run(sid,'failed',row.request,clip(error.message,300));
    } finally { locks.delete(sid); attempts.delete(sid); }
  }
  function tick() {
    for (const row of db.prepare("SELECT * FROM agent_changes WHERE state!='failed'").all()) {
      if (attempts.has(row.session_id)) continue;
      attempts.set(row.session_id,true);
      void attempt(row).catch(error=>console.error('[agent change]',error.message));
    }
  }
  return {status,request,cancel,active,tick,async wait(sid) {
    const lock=locks.get(sid);
    if (lock) await lock.promise.catch(()=>{});
    if (lock?.cancelled) fail('The session was stopped during handoff.');
  }};
}
