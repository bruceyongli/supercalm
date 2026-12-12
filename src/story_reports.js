import { db, getSession } from './store.js';
import { remoteSession } from './execution_identity.js';
import { bus } from './bus.js';
import { codexReportReceipt } from './codex_report_receipt.js';

// Separate from attention/messages: receiving or repairing a report never
// changes session activity, dismissal state, user inputs, or the native UUID.
const add=db.prepare('INSERT INTO session_story_reports(session_id,native_id,turn_id,ts,body,origin) VALUES(?,?,?,?,?,?) ON CONFLICT(session_id,native_id,turn_id) DO NOTHING');
const oldHook=db.prepare("SELECT ts FROM events WHERE session_id=? AND id=? AND type='hook' AND json_extract(payload,'$.tool')='codex' AND json_extract(payload,'$.event')='agent-turn-complete'");
const latest=db.prepare('SELECT id FROM session_story_reports WHERE session_id=? AND native_id=? ORDER BY id DESC LIMIT 1');
const page=db.prepare('SELECT id,native_id,turn_id,ts,body FROM session_story_reports WHERE session_id=? AND native_id=? AND ts BETWEEN ? AND ? ORDER BY ts DESC,id DESC LIMIT ?');
const older=db.prepare('SELECT id,ts FROM session_story_reports WHERE session_id=? AND native_id=? AND ts>? AND (ts,id)<=(?,?) ORDER BY ts DESC,id DESC LIMIT ?');
const selected=db.prepare('SELECT id,native_id,turn_id,ts,body FROM session_story_reports WHERE id=? AND session_id=? AND native_id=?');
export function captureStoryReport(event,{localReplay=false}={}) {
  const r=codexReportReceipt(event);
  if (!r) return 'invalid';
  const s=getSession(r.session);
  if (!s || remoteSession(s) || s.tool!=='codex') return 'wrong-owner';
  if (!s.codex_uuid) return 'unbound';
  if (s.codex_uuid!==r.thread) return 'wrong-thread';
  let origin='notify';
  if (event.recovery_hook_id!=null) {
    if (!localReplay || !Number.isSafeInteger(event.recovery_hook_id) || oldHook.get(r.session,event.recovery_hook_id)?.ts!==r.ts) return 'invalid';
    origin='verified-recovery';
  }
  if (!add.run(r.session,r.thread,r.turn,Math.min(Date.now(),r.ts),r.body,origin).changes) return 'duplicate';
  bus.emit('event',{type:'story-report',session:r.session});
  return 'saved';
}
export function storyReportRevision(s) {
  return s?.tool==='codex' && s.codex_uuid ? latest.get(s.id,s.codex_uuid)?.id??0 : 0;
}
export function storyReportRows(s, from=0, to=Number.MAX_SAFE_INTEGER, limit=100) {
  return s?.tool==='codex' && s.codex_uuid ? page.all(s.id,s.codex_uuid,from,to,limit).reverse() : [];
}
// Only load bodies for the requested completed rounds. Tie-break equal
// millisecond timestamps by ID; a cursor cannot be reused for another thread.
export function fallbackReportWindow(s,{rounds=1,full=false,cursor=null,afterTs=-1,beforeTs=Number.MAX_SAFE_INTEGER}={}) {
  let end=beforeTs,id=Number.MAX_SAFE_INTEGER;
  if (cursor) {
    let v;try{v=JSON.parse(Buffer.from(cursor,'base64url'));}catch{}
    if (v?.source!=='codex-reports' || v.sid!==s.id || v.thread!==s.codex_uuid || !Number.isSafeInteger(v.ts)||v.ts>beforeTs||!Number.isSafeInteger(v.id))
      throw Object.assign(Error('Story source changed. Reload the recent conversation.'),{code:'STORY_CURSOR_INVALID'});
    end=v.ts; id=v.id;
  }
  if (s.tool!=='codex'||!s.codex_uuid) return null;
  const n=full?100:Math.max(1,Math.min(20,rounds));
  const markers=older.all(s.id,s.codex_uuid,afterTs,end,id,n+1);
  if (!markers.length) return null;
  const extra=markers[n];
  const rows=markers.slice(0,n).reverse().map(r=>selected.get(r.id,s.id,s.codex_uuid));
  return {rows,after:extra?.ts??afterTs,end,cursor:extra?Buffer.from(JSON.stringify({source:'codex-reports',sid:s.id,thread:s.codex_uuid,...extra})).toString('base64url'):null};
}
