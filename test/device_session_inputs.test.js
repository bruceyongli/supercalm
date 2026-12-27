// Real controller HTTP routes, private DB and fake terminal. The old worktree
// and legacy upload root are dangling registered Spark links throughout.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, lstat, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
const root=await realpath(await mkdtemp(join(tmpdir(),'aios-device-inputs-')));
const probe=createServer(); await new Promise(r=>probe.listen(0,'127.0.0.1',r));
const port=probe.address().port; await new Promise(r=>probe.close(r));
const project=join(root,'project'), data=join(root,'local-data'), mount=join(root,'offline','spark','disk');
const pane=join(root,'pane.json'), calls=join(root,'keys'), fake=join(root,'tmux');
const sid='s_offline', old=join(project,'.aios','attachments'), wt=join(root,'old-worktree');
const state={model:'gpt-6.2-astra',effort:'high',draft:'',busy:true};
const setPane=s=>writeFile(pane,JSON.stringify(s));
const projectId='p_device_inputs';
let store;
try {
  await Promise.all([mkdir(join(project,'.aios'),{recursive:true}),mkdir(data)]);
  await symlink(join(mount,'uploads'),old); await symlink(join(mount,'tree'),wt);
  await symlink(join(mount,'logs'),join(data,'logs'));
  await writeFile(join(data,'live-storage.json'),JSON.stringify({version:1,id:'offline-fixture',mount,
    mappings:[{source:old,target:join(mount,'uploads')},{source:wt,target:join(mount,'tree')},
      {source:join(data,'logs'),target:join(mount,'logs'),active:true}]}));
  await setPane(state); await writeFile(calls,'');
  await writeFile(fake,`#!${process.execPath}
const fs=require('node:fs'), p=${JSON.stringify(pane)}, k=${JSON.stringify(calls)};
const s=JSON.parse(fs.readFileSync(p)), a=process.argv.slice(2);
if(a[0]==='list-sessions')console.log('fixture-codex');
const localLog=${JSON.stringify(join(data,'device-files','terminal',sid+'.log'))}, attached=fs.existsSync(k+'.pipe');
if(a[0]==='list-panes')console.log('fixture-codex|%42|'+Number(attached)+'|0|1|1');
if(a[0]==='display-message')console.log(a.at(-1)==='#{pane_pipe}'?Number(attached):a.at(-1).includes('|')?'%42|10|123|codex':'codex');
if(a[0]==='pipe-pane'&&a.at(-1).includes(localLog)){fs.appendFileSync(localLog,'live output after disconnect'); fs.writeFileSync(k+'.pipe','1');}
if(a[0]==='capture-pane')console.log((s.notice||'')+'\\n'+(s.busy?'• Working (esc to interrupt)\\n':'')+'\\n› '+(s.draft||'Ask Codex to do anything')+'\\n\\n  '+(s.label||s.model)+' '+s.effort+' · /project');
if(a[0]==='kill-session'||a[0]==='new-session'||a[0]==='send-keys'){
  fs.appendFileSync(k,JSON.stringify(a)+'\\n');
  if(a[0]==='send-keys'){
    if(a.includes('-l'))s.draft=a.at(-1);
    else if(a.at(-1)==='Enter'){const m=/^\\/model (gpt-[\\w.-]+) --reasoning=(\\w+)$/.exec(s.draft);if(m){if(s.reject===m[1])s.notice="■ Model '"+m[1]+"' is unavailable. Use /model to see available models.";else{s.model=m[1];s.effort=m[2];}s.draft='';}}
    fs.writeFileSync(p,JSON.stringify(s));
  }
}`,{mode:0o700});
  Object.assign(process.env,{AIOS_DATA:data,AIOS_WORKTREE_ROOT:join(root,'worktrees'),AIOS_TMUX:fake,AIOS_HOST:'127.0.0.1',AIOS_PORT:String(port)});
  for(const key of ['AIOS_CODEX_SESSIONS_DIR','AIOS_USAGE_CLAUDE_DIR','AIOS_USAGE_CODEX_DIR','AIOS_USAGE_AGY_FILE','AIOS_USAGE_AGY_CLI_LOG_DIR']) process.env[key]=join(root,'no-native-history',key);
  const {featureReady}=await import('../src/server.js'); await featureReady;
  store=await import('../src/store.js');
  store.createProject({id:projectId,name:'offline fixture',path:project});
  for(const id of [sid,'s_other']) store.createSession({id,tool:'codex',project_id:projectId,status:'working',tmux:id===sid?'fixture-codex':'absent',model:state.model,effort:state.effort});
  store.updateSession(sid,{worktree_path:wt,desired_status:'working',codex_uuid:'00000000-0000-4000-a000-000000000042'});
  const base='http://127.0.0.1:'+port+'/api/session/';
  const post=(url,v)=>fetch(base+sid+'/'+url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(v)});
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO1rCEYAAAAASUVORK5CYII=','base64');
  const upload=await post('upload',{name:'手机照片.png',type:'image/png',data_base64:png.toString('base64')});
  assert.equal(upload.status,201); const {attachment}=await upload.json();
  assert.ok(attachment.path.startsWith(join(data,'device-files','.aios','attachments',sid)+'/'));
  assert.equal(attachment.name,'手机照片.png');
  for(const url of ['attachment/'+encodeURIComponent(basename(attachment.path)),'file?raw=1&path='+encodeURIComponent(attachment.path)]){
    const response=await fetch(base+sid+'/'+url);
    assert.equal(response.status,200); assert.equal(response.headers.get('content-type'),'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
    assert.ok([403,404].includes((await fetch(base+'s_other/'+url)).status));
  }
  await assert.rejects(lstat(mount),{code:'ENOENT'});
  // The failed non-live change must not persist or acknowledge even on retry.
  const before=store.getSession(sid), newAutonomy=before.autonomy==='ask'?'auto':'ask';
  assert.equal((await post('settings',{autonomy:newAutonomy})).status,409,'busy Codex cannot be replaced');
  await setPane({...state,busy:false});
  for(let i=0;i<2;i++){ const res=await post('settings',{autonomy:newAutonomy}); assert.equal(res.status,503);
    assert.equal(store.getSession(sid).autonomy,before.autonomy); }
  await setPane(state);
  const queued=await post('settings',{effort:'medium'});
  assert.equal(queued.status,202,JSON.stringify(await queued.clone().json()));
  assert.equal((await queued.json()).applied,'queued'); assert.equal(store.getSession(sid).effort,'high');
  const keys=async()=>(await readFile(calls,'utf8')).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)).filter(a=>a[0]==='send-keys'||a[0]==='kill-session');
  assert.deepEqual(await keys(),[]);
  await setPane({...state,busy:false,draft:'unfinished operator input'}); await delay(2000);
  assert.deepEqual(await keys(),[],'a draft must never be cleared');
  await setPane({...state,busy:false});
  for(let i=0;i<100&&store.getSession(sid).effort!=='medium';i++) await delay(100);
  assert.equal(store.getSession(sid).effort,'medium');
  const row=await (await fetch(base+sid+'?surface=header')).json();
  assert.equal(row.native_settings,null);assert.equal(row.codex_uuid,before.codex_uuid);assert.equal(row.tmux,before.tmux);
  assert.deepEqual((await keys()).map(a=>a.at(-1)),['/model gpt-6.2-astra --reasoning=medium','Enter']);
  assert.equal(store.eventsFor(sid,100).filter(e=>e.type==='settings').length,1);
  assert.equal((await post('settings',{effort:'medium'})).status,200);
  assert.equal((await keys()).length,2,'an already confirmed selection must not type again');
  await setPane({...state,busy:false,effort:'medium',reject:'gpt-6.3-astra'});
  const selection={model:'gpt-6.3-astra',effort:'xhigh'};
  const rejected=await post('settings',selection); assert.equal(rejected.status,409);
  assert.equal((await rejected.json()).native_settings.state,'unavailable');
  const reopen=await post('settings',{...selection,reopenInstalled:true}); assert.equal(reopen.status,409);
  assert.match((await reopen.json()).error,/original working directory is offline/);
  assert.equal(store.getSession(sid).model,before.model); assert.equal(store.getSession(sid).codex_uuid,before.codex_uuid);
  assert.ok(!(await keys()).some(a=>a[0]==='kill-session'));
  const stream=await fetch(base+sid+'/stream');
  // SSE writes its retry header before the asynchronous safe pipe repair finishes.
  for(let i=0;i<100&&!await lstat(calls+'.pipe').then(()=>true,()=>false);i++) await delay(100);
  const log=await (await fetch(base+sid+'/log')).json();
  await stream.body.cancel();
  assert.equal(log.text,'live output after disconnect'); assert.equal(log.segment,'device');
  assert.equal((await (await fetch(base+sid+'/log?segment=original')).json()).bytes,0);
  await assert.rejects(lstat(mount),{code:'ENOENT'});
  assert.deepEqual(await readFile(attachment.path),png);
  // Device and continuation sessions force the provider bridge even for GPT.
  // Use the 0.180 status line and the original high -> medium change.
  await post('settings',{cancelPending:true});
  const proxy={...state,model:'gpt-6.3-astra',label:'GPT-6.3 Astra'};
  store.updateSession(sid,{codex_via_proxy:1,model:proxy.model,effort:'high'});
  await setPane(proxy);
  await writeFile(calls,'');
  assert.equal((await post('settings',{model:proxy.model,effort:'medium',autonomy:newAutonomy})).status,409);
  const deferred=await post('settings',{effort:'medium'});
  assert.equal(deferred.status,202);
  assert.equal((await deferred.json()).native_settings.reason,'working');
  assert.equal((await post('settings',{model:proxy.model,effort:'medium'})).status,202);
  assert.equal(store.getSession(sid).effort,'high');
  assert.deepEqual(await keys(),[]);
  await setPane({...proxy,busy:false,draft:'keep this draft'}); await delay(2000);
  assert.deepEqual(await keys(),[]);
  await setPane({...proxy,busy:false});
  for(let i=0;i<100&&store.getSession(sid).effort!=='medium';i++) await delay(100);
  const after=store.getSession(sid);
  assert.equal(after.effort,'medium'); assert.equal(after.model,proxy.model);
  assert.equal(after.codex_via_proxy,1); assert.equal(after.codex_uuid,before.codex_uuid); assert.equal(after.tmux,before.tmux);
  assert.deepEqual((await keys()).map(a=>a.at(-1)),['/model gpt-6.3-astra --reasoning=medium','Enter']);
  assert(!store.eventsFor(sid,100).some(e=>e.type==='resume'));
  store.updateSession(sid,{model:'gpt-5.5',fast_mode:0});
  await setPane({...state,model:'gpt-5.5'});
  assert.equal((await post('settings',{fastMode:true})).status,409);
  assert.equal(store.getSession(sid).fast_mode,0);
  assert.equal((await keys()).length,2,'busy fast mode must not send keys');
  console.log('PASS offline registered storage: upload 201, both image previews 200, owner checks, original session only, queued -> native receipt, failed relaunch not saved');
} finally {
  store?.db.close(); await rm(root,{recursive:true,force:true});
}
process.exit(0);
