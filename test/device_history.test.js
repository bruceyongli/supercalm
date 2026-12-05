import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, unlink, rm, symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=await mkdtemp(join(tmpdir(),'aios-history-'));
Object.assign(process.env,{AIOS_DATA:join(root,'data'),AIOS_NO_LISTEN:'1',AIOS_TMUX:'/usr/bin/false',AIOS_CODEX_SESSIONS_DIR:join(root,'rollouts')});
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const sid='s_histrecover',hash=s=>createHash('sha256').update(s).digest('hex');
function imp(s,id,txt,sha=hash(txt)){
  return spawnSync(process.execPath,['bin/import-device-history.mjs',s,id,sha],{input:txt,encoding:'utf8'}).status;
}
try {
  const store=await import('../src/store.js'),{deviceHistory}=await import('../src/device_history.js');
  const {storyFor}=await import('../src/story_api.js');
  store.createProject({id:'p_hist',name:'History fixture',path:root});
  const add=(id,tool,props)=>{store.createSession({id,tool,tmux:id,status:'waiting',project_id:'p_hist'});store.updateSession(id,props);};
  add(sid,'codex',{codex_uuid:a});
  const body=(uuid,text)=>[JSON.stringify({type:'session_meta',payload:{id:uuid}}),JSON.stringify({type:'event_msg',timestamp:new Date().toISOString(),payload:{type:'agent_message',phase:'final_answer',message:text}})].join('\n')+'\n';
  const txt=body(a,'Verified past reply');
  assert.notEqual(imp(sid,a,txt,'0'.repeat(64)),0);assert.notEqual(imp(sid,a,body(b,'not ours')),0);
  assert.equal(await deviceHistory(store.db,store.getSession(sid)),null);
  assert.equal(imp(sid,a,txt),0);assert.equal(imp(sid,a,txt),0);
  assert.notEqual(imp(sid,a,body(a,'different bytes')),0);
  const previous=await storyFor(sid);assert.equal(previous.meta.recovered,true);assert.ok(previous.events.some(e=>e.body==='Verified past reply'));
  const {captureStoryReport}=await import('../src/story_reports.js');
  for(const msg of ['First after outage','Second after outage','Latest after outage']){
    await new Promise(resolve=>setTimeout(resolve,3));
    assert.equal(captureStoryReport({event:'agent-turn-complete',session:sid,native_session_id:a,turn_id:msg.split(' ')[0],
      last_assistant_message:msg,sent_at:Date.now()}),'saved');
  }
  let recent=await storyFor(sid);
  for(const msg of ['Latest after outage','Second after outage','First after outage']){
    assert.deepEqual(recent.events.filter(e=>e.kind==='report').map(e=>e.body),[msg]);
    recent=await storyFor(sid,{cursor:recent.meta.cursor});
  }
  assert.ok(recent.events.some(e=>e.body==='Verified past reply'));
  assert.ok(!recent.events.some(e=>e.body==='Latest after outage'));
  const live=join(process.env.AIOS_CODEX_SESSIONS_DIR,'rollout-2026-07-21T00-00-00-'+a+'.jsonl');
  await mkdir(process.env.AIOS_CODEX_SESSIONS_DIR,{recursive:true});await writeFile(live,body(a,'New native answer'));
  const back=await storyFor(sid);assert.equal(back.meta.file,live);assert.ok(!back.meta.recovered);
  add('s_shared','codex',{codex_uuid:a});assert.equal(await deviceHistory(store.db,store.getSession(sid)),null);assert.notEqual(imp(sid,a,txt),0);
  add('s_cl_hist','claude',{claude_transcript:'/absent/project/'+b+'.jsonl'});
  const claude=JSON.stringify({sessionId:b,type:'assistant',message:{content:[{type:'text',text:'Hello'}]}})+'\n';
  assert.equal(imp('s_cl_hist',b,claude),0);
  const f=await deviceHistory(store.db,store.getSession('s_cl_hist'));assert.ok(f);
  await unlink(f);await symlink(live,f);assert.equal(await deviceHistory(store.db,store.getSession('s_cl_hist')),null);
  console.log('PASS verified imports, corrupt/misbound/shared rejection, original returns, symlink isolation');
}finally{await rm(root,{recursive:true,force:true});}
process.exit(0);
