// Installed notify command -> device outbox -> real HTTP handler -> local SQLite
// -> exact-session Story SSE and final body, with the native rollout offline.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { projectReports } from '../src/codex_report_receipt.js';
import { setTimeout as wait } from 'node:timers/promises';
const root=await mkdtemp(join(tmpdir(),'aios-story-receipt-')), rollouts=join(root,'native'), outbox=join(root,'outbox');
const probe=createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));
const port=probe.address().port;await new Promise(r=>probe.close(r));
const base='http://127.0.0.1:'+port,sid='s_report_test',uuid='11111111-2222-4333-8444-555555555555',other='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const script=fileURLToPath(new URL('../scripts/aios-codex-notify.sh',import.meta.url));
const run=promisify(execFile);
const poll=async fn=>{for(let n=0;n<150;n++){const v=await fn();if(v)return v;await wait(40);}throw Error('condition timed out');};
Object.assign(process.env,{AIOS_DATA:join(root,'data'),AIOS_CODEX_SESSIONS_DIR:rollouts,AIOS_STORY_OUTBOX:outbox,
  AIOS_HOST:'127.0.0.1',AIOS_PORT:String(port),AIOS_SELF_URL:base,AIOS_TMUX:'/usr/bin/true',AIOS_SESSION_ID:sid,AIOS_URL:base});
for(const k of ['AIOS_USAGE_CODEX_DIR','AIOS_USAGE_CLAUDE_DIR','AIOS_USAGE_AGY_FILE','AIOS_USAGE_AGY_CLI_LOG_DIR']) process.env[k]=join(root,'absent',k);
const notify=(id,text,thread=uuid,lostCwd=false)=>{
  const payload=JSON.stringify({type:'agent-turn-complete','thread-id':thread,'turn-id':id,
    'last-assistant-message':text,'input-messages':['private input NOT for this spool'],cwd:'/not-the-source'});
  return lostCwd ? run('/bin/bash',['-c','cd "$1" && rmdir "$1" && exec "$2" "$3"','fixture',join(root,'gone'),script,payload],{cwd:root,timeout:4000})
    : run(script,[payload],{cwd:root,timeout:4000});
};
let abort,readLoop,store,browser;
try {
  // No service yet: the native command returns and keeps only the typed final reply.
  await mkdir(join(root,'gone'));await notify('offline','Earlier verified reply.',uuid,true);
  const ask={kind:'ask',ts:10,askId:'question',askMode:'async',turnId:'turn',body:'Ready?',options:[{label:'Yes'}]};
  const row={ts:20,native_id:uuid,turn_id:'turn',body:'Ready?\n- Yes'};
  assert.equal(projectReports([ask],[row]).length,1);
  assert.equal(projectReports([ask],[{...row,body:'The task is now done.'}]).at(-1).kind,'report');
  const name=await poll(async()=>(await readdir(outbox).catch(()=>[])).find(n=>n.endsWith('.json')));
  const staged=await readFile(join(outbox,name),'utf8'); assert.ok(!staged.includes('private input')&&!staged.includes('not-the-source'));
  store=await import('../src/store.js');
  store.createProject({id:'p_story_replies',name:'Fixture',path:root});
  for(const [id,native] of [[sid,uuid],['s_report_sibling',other]]){
    store.createSession({id,project_id:'p_story_replies',tool:'codex',tmux:'fixture-'+id,status:'waiting'});
    store.updateSession(id,{codex_uuid:native,desired_status:'waiting'});
  }
  const {featureReady}=await import('../src/server.js');await featureReady;
  const {captureStoryReport}=await import('../src/story_reports.js');
  const {drainReports}=await import('../src/codex_report_outbox.js');
  const get=(id=sid)=>fetch(base+'/api/session/'+id+'/story').then(r=>r.json());
  const beforeRecovery=store.getSession(sid);
  await drainReports(outbox,captureStoryReport,{grace:0});
  const replayed=await get(); assert.equal(replayed.meta.source,'fallback');
  assert.equal(replayed.events.find(e=>e.kind==='report').body,'Earlier verified reply.');
  assert.equal(store.getSession(sid).last_activity,beforeRecovery.last_activity);
  store.addMessage(sid,'in','text','What happened?');
  const text='First line: the file is back.\n\n'+('中文设置、原文件保留。\n'.repeat(410))+'\n**End of the real report.**';
  let notifications=0;
  abort=new AbortController();const sse=await fetch(base+'/api/session/'+sid+'/story/updates',{signal:abort.signal});
  readLoop=(async()=>{const reader=sse.body.getReader();const dec=new TextDecoder();let buf='';
    while(true){const r=await reader.read();if(r.done)break;buf+=dec.decode(r.value,{stream:true});let i;while((i=buf.indexOf('\n\n'))>=0){if(buf.slice(0,i).includes('event: update'))notifications++;buf=buf.slice(i+2);}}
  })().catch(()=>{});
  await poll(()=>notifications>=2);
  if(process.env.AIOS_VERIFY_STORY_REPORT_BROWSER==='1'){
    const {chromium}=await import('playwright');browser=await chromium.launch({headless:true});
    const page=await browser.newPage();
    await page.goto(base+'/aios/session?id='+sid);
    await page.locator('button[data-mode="story"]').first().click();
    await page.getByText('Earlier verified reply.',{exact:true}).first().waitFor();
    await page.evaluate(()=>window.storyDocument=Date.now());
  }
  const checkpoint=notifications;
  await notify('turn-2',text);
  const received=await poll(async()=>{const v=await get();return v.events.some(e=>e.kind==='report'&&e.body===text)&&v;});
  await poll(()=>notifications>checkpoint);
  if(browser){const page=browser.contexts()[0].pages()[0];await page.getByText('End of the real report.',{exact:true}).first().waitFor();
    assert.ok(await page.evaluate(()=>window.storyDocument),'reply appeared in the open view without a reload');}
  assert.equal(received.events.filter(e=>e.body===text).length,1);
  await notify('turn-2',text);await notify('sibling-turn','Other thread must not appear.',other);
  await wait(350);
  assert.equal((await get()).events.filter(e=>e.body===text).length,1);
  assert.ok(!(await get()).events.some(e=>e.body==='Other thread must not appear.'));
  assert.ok(!(await get('s_report_sibling')).events.some(e=>e.body===text));
  const stored=store.db.prepare('SELECT ts FROM session_story_reports WHERE turn_id=?').get('turn-2');
  assert.ok(received.meta.trimmed && received.meta.cursor,'earlier reports stay pageable without loading their bodies into the latest round');
  const earlier=await (await fetch(base+'/api/session/'+sid+'/story?cursor='+encodeURIComponent(received.meta.cursor))).json();
  assert.deepEqual(earlier.events.filter(e=>e.kind==='report').map(e=>e.body),['Earlier verified reply.']);
  assert.equal((await fetch(base+'/api/session/s_report_sibling/story?cursor='+encodeURIComponent(received.meta.cursor))).status,409);
  const latestInput=store.addMessage(sid,'in','text','Next turn is already working.');
  store.updateSession(sid,{status:'working',desired_status:'working'});
  const retained=store.getSession(sid);
  const old={session:sid,event:'agent-turn-complete',turn_id:'delayed',native_session_id:uuid,last_assistant_message:'Delayed, not new attention.',sent_at:latestInput.ts-10000};
  const delayed=await fetch(base+'/api/hook/codex',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(old)});
  assert.equal((await delayed.json()).report,'saved');
  assert.equal(store.getSession(sid).status,'working');assert.equal(store.getSession(sid).last_activity,retained.last_activity);
  assert.equal(captureStoryReport({...old,turn_id:'invented',recovery_hook_id:999999999},{localReplay:true}),'invalid');
  await mkdir(rollouts,{recursive:true});
  const rows=[{type:'session_meta',payload:{id:uuid}},{type:'event_msg',payload:{type:'task_started',turn_id:'turn-2'}},
    {type:'event_msg',payload:{type:'user_message',message:'What happened?'}},{type:'event_msg',payload:{type:'task_complete',turn_id:'turn-2',last_agent_message:text}}];
  await writeFile(join(rollouts,'rollout-2026-07-22T01-00-00-'+uuid+'.jsonl'),rows.map((r,i)=>JSON.stringify({...r,timestamp:new Date(stored.ts-3000+i*1000).toISOString()})).join('\n')+'\n');
  const restored=await get();assert.equal(restored.meta.source,'transcript');
  assert.equal(restored.events.filter(e=>e.kind==='report'&&e.turnId==='turn-2').length,1);
  assert.equal(restored.events.find(e=>e.turnId==='turn-2'&&e.kind==='report').reportKey,received.events.find(e=>e.body===text).reportKey);
  console.log('PASS real notify -> durable final -> Story SSE + HTTP: exact '+Buffer.byteLength(text)+' bytes, no sibling/duplicate, offline replay and restored rollout'+(browser?', open browser without reload':''));
} catch(e){console.error(e);process.exitCode=1;}
finally {abort?.abort();await readLoop;await browser?.close();await rm(root,{recursive:true,force:true});}
process.exit(process.exitCode||0);
