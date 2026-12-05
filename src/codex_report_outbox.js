import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdir, lstat, writeFile, link, unlink, readFile, opendir, rename } from 'node:fs/promises';
import { codexReportReceipt } from './codex_report_receipt.js';

// Legacy live CLIs inherit AIOS_URL, not necessarily AIOS_DATA. Partition this
// device-local spool by service URL so a worker never drains its controller's queue.
export function reportOutbox(url) {
  return process.env.AIOS_STORY_OUTBOX || join(homedir(),'.local/share/aios/story-outbox',
    createHash('sha256').update(new URL(url).origin).digest('hex').slice(0,24));
}
const receiptName=r=>createHash('sha256').update(JSON.stringify([r.session,r.thread,r.turn])).digest('hex')+'.json';
export async function spoolReport(dir,event,{recoveryHookId}={}) {
  const r=codexReportReceipt(event);
  if (!r) return null;
  await mkdir(dir,{recursive:true,mode:0o700});
  if (!(await lstat(dir)).isDirectory()) throw Error('Story outbox must be a directory');
  const target=join(dir,receiptName(r)), temp=target+'.'+randomUUID()+'.tmp';
  try {
    await writeFile(temp,JSON.stringify({session:r.session,event:'agent-turn-complete',native_session_id:r.thread,
      turn_id:r.turn,last_assistant_message:r.body,sent_at:r.ts,...(recoveryHookId?{recovery_hook_id:recoveryHookId}:{})}),{flag:'wx',mode:0o600});
    try {await link(temp,target);} catch(e){if(e.code!=='EEXIST') throw e;}
  } finally {await unlink(temp).catch(()=>{});}
  return target;
}
export async function drainReports(dir,accept,{grace=10000}={}) {
  let entries;
  try {if (!(await lstat(dir)).isDirectory()) return; entries=await opendir(dir);}
  catch(e){if(e.code==='ENOENT') return;throw e;}
  for await (const entry of entries) {
    if (!entry.isFile() || !/^[a-f\d]{64}\.json$/.test(entry.name)) continue;
    const path=join(dir,entry.name);
    try {
      const st=await lstat(path);
      if (!st.isFile() || Date.now()-st.mtimeMs<grace || st.size>3*1024*1024) continue;
      const event=JSON.parse(await readFile(path,'utf8')), r=codexReportReceipt(event);
      const outcome=r && receiptName(r)===entry.name ? accept(event,{localReplay:true}) : 'invalid';
      if (outcome==='saved'||outcome==='duplicate') await unlink(path);
      else if(outcome!=='unbound') await rename(path,path+'.unmatched');
    } catch { /* a simultaneous acknowledgment can remove it; leave uncommitted bytes for retry */ }
  }
}
