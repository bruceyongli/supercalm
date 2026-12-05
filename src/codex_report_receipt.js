// Codex notify is a typed source, independent of the native rollout filesystem.
// Do not retain cwd, operator inputs, tool output or the rest of the notification.
import { questionMirror } from './codex_question.js';
const nativeId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const token = /^[\w.:-]{1,128}$/;
export function codexReportReceipt(event) {
  if (event?.event !== 'agent-turn-complete' || typeof event.session!=='string' || !/^s_[\w-]+$/.test(event.session)) return null;
  const { session, native_session_id:thread, turn_id:turn, last_assistant_message:body, sent_at:ts } = event;
  if (typeof thread!=='string' || !nativeId.test(thread) || !(typeof turn==='string' || Number.isSafeInteger(turn))
      || !token.test(String(turn)) || typeof body!=='string' || !body.trim() || Buffer.byteLength(body)>512*1024
      || !Number.isSafeInteger(ts) || ts<=0) return null;
  return {session,thread,turn:String(turn),body,ts};
}

export function projectReports(events, rows) {
  if (!rows.length) return events;
  const result=events.map(e=>({...e}));
  const norm=s=>String(s??'').replace(/\s+/g,' ').trim();
  const used=new Set();
  for (const row of rows) {
    const key=row.native_id+':'+row.turn_id;
    // Modern rollouts carry turn identity. Older ones have timestamp and full
    // text; never match through another operator input or by prefix alone.
    const equivalent = e => !used.has(e) && !e.indent && ['report','note'].includes(e.kind)
      && (!e.turnId || e.turnId===row.turn_id) && norm(e.body??e.text)===norm(row.body)
      && Math.abs(e.ts-row.ts)<90000 && !result.some(x=>x.kind==='you' && x.ts>Math.min(e.ts,row.ts) && x.ts<Math.max(e.ts,row.ts));
    const native=result.findLast(equivalent);
    if (native) {native.kind='report';native.turnId=row.turn_id;native.reportKey=key;used.add(native);continue;}
    // A turn can ask a question AND later give a real final answer. Skip only
    // the exact question/options mirror and never suppress the actual report.
    const asks=new Map();
    for(const e of result) if (!e.indent && e.kind==='ask' && e.askMode==='async' && e.turnId===row.turn_id) {
      if (!asks.has(e.askId)) asks.set(e.askId,[]);
      asks.get(e.askId).push({question:e.body??e.text,options:e.options||[]});
    }
    if ([...asks.values()].some(q=>norm(questionMirror(q))===norm(row.body))) continue;
    // A partial native report (or an earlier interim report) sharing a turn
    // ID is not the completed body. Extend only a proven prefix.
    const partial=result.findLast(e=>!used.has(e) && !e.indent && e.kind==='report' && e.turnId===row.turn_id
      && typeof e.body==='string' && e.body.trim() && row.body.startsWith(e.body));
    if (partial) {partial.body=row.body;partial.reportKey=key;used.add(partial);continue;}
    result.push({kind:'report',ts:row.ts,body:row.body,turnId:row.turn_id,reportKey:key});
  }
  return result.sort((a,b)=>(a.ts||0)-(b.ts||0));
}
