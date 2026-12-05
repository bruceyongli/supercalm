// Detached from the CLI by its tiny shell entry point. No API keys, rollout reads, model calls or prompts.
import { unlink } from 'node:fs/promises';
import { reportOutbox, spoolReport } from '../src/codex_report_outbox.js';
async function notify() {
  const session=process.env.AIOS_SESSION_ID, url=process.env.AIOS_URL;
  if (!url || !/^s_[\w-]+$/.test(session)) return;
  const chunks=[]; let bytes=0;
  for await(const c of process.stdin){bytes+=c.length;if(bytes>4*1024*1024) return;chunks.push(c);}
  const n=JSON.parse(Buffer.concat(chunks).toString()), event=n.type||n.event;
  if (typeof event!=='string'||!event) return;
  const b={session,event,sent_at:Date.now(), native_session_id:n['thread-id'],turn_id:n['turn-id'],
    ...(event==='agent-turn-complete'?{last_assistant_message:n['last-assistant-message']}: {})};
  const path=await spoolReport(reportOutbox(url),b).catch(()=>null);
  const res=await fetch(url.replace(/\/$/,'')+'/api/hook/codex',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(b),signal:AbortSignal.timeout(3500)});
  if (res.ok && path && ['saved','duplicate','wrong-thread','wrong-owner'].includes((await res.json()).report)) await unlink(path).catch(()=>{});
}
await notify().catch(()=>{}); // the durable outbox survives a service outage; never block the next CLI turn
