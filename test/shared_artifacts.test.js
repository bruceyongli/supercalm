import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { previousLocations } from '../src/artifact_locations.js';

const dir = await realpath(await mkdtemp(join(tmpdir(),'shared-output-')));
const port = createServer();
await new Promise(r=>port.listen(0,'127.0.0.1',r));
const address = port.address().port;
await new Promise(r=>port.close(r));
const base='http://127.0.0.1:'+address+'/aios/';
const data=join(dir,'data');
Object.assign(process.env,{AIOS_DATA:data,AIOS_PORT:String(address),AIOS_HOST:'127.0.0.1',
  AIOS_TMUX:'/usr/bin/false',AIOS_ENV_FILE:join(dir,'no-env'),AIOS_EXECUTION_NODES_FILE:join(dir,'none'),
  AIOS_LIVE_STORAGE_CONFIG:join(dir,'offline'), AIOS_WORKTREE_ROOT:join(dir,'trees'),
  AIOS_CODEX_SESSIONS_DIR:join(dir,'codex'), CLAUDE_CONFIG_DIR:join(dir,'claude')});
delete process.env.AIOS_EXECUTION_NODE;
delete process.env.AIOS_NO_LISTEN;
try {
  const {featureReady}=await import('../src/server.js');
  await featureReady;
  const store=await import('../src/store.js');
  const {writeManifest}=await import('../src/launch_contract.js');
  const {renderedFileMeta}=await import('../src/file_render.js');
  for (const id of ['p_a','p_b']) {
    const path=join(dir,id);
    await mkdir(path);
    store.createProject({id,name:id,path});
  }
  for (const id of ['s_from','s_owner','s_other','s_private']) {
    store.createSession({id,project_id:id==='s_other'?'p_b':'p_a',tool:'claude',status:'exited',tmux:id});
  }
  const owner='s_owner', current=join(data,'session-artifacts',owner);
  const first='/original/device/local-continuations/s_owner/artifacts';
  const second='/another/device/session-artifacts/s_owner';
  const cwd=join(dir,'now'), old=join(first,'demo/page.html'), actual=join(current,'demo/page.html');
  const locations=previousLocations({session:{id:owner,worktree_path:'/second/work'},project:{path:'/second/repo'},artifactsPath:second,
    manifest:{sid:owner,previous_locations:[
      {project:'/old',artifacts:first,target:'/etc',artifactTarget:'/etc'},
      {project:'/old',artifacts:first,target:'/tmp',artifactTarget:'/tmp'},
      {artifacts:'/fake/session-artifacts/s_other'},
    ]}},cwd,current);
  assert.equal(locations.length,2);
  assert.ok(locations.every(m=>m.target===cwd && m.artifactTarget===current));
  store.updateSession(owner,{execution_checkout:1,execution_transfer:'x_owned',worktree_path:cwd});
  await writeManifest(owner,{execution_operation:'x_owned',previous_locations:locations});
  await mkdir(join(current,'demo'),{recursive:true});
  await mkdir(cwd);
  await writeFile(join(cwd,'notes.md'),'project');
  await writeFile(actual,'<h1>Report</h1><script src="app.js"></script>');
  await writeFile(join(current,'demo/app.js'),'window.loaded = true');
  await writeFile(join(current,'private.md'),'secret');
  await writeFile(join(current,'unshared.md'),'unshared');
  await symlink(join(cwd,'notes.md'),join(current,'escape.md'));
  const oldToken=renderedFileMeta(owner,old).renderUrl;
  const file=(id,path,params='')=>fetch(base+'api/session/'+id+'/file?path='+encodeURIComponent(path)+params);
  const message=(id,text)=>store.addMessage(id,'out','reply',text);
  message(owner,old+'\n'+join(second,'unshared.md')+'\n'+join(second,'escape.md'));
  message('s_other',old);
  message('s_from',[`[Report](${old})`,join(current,'private.md'),join(second,'escape.md'),
    join(second,'unshared.md')+'.backup','/invented/session-artifacts/s_owner/demo/page.html'].join('\n'));
  assert.equal(await (await file(owner,'/old/notes.md','&raw=1')).text(),'project');
  assert.equal((await file(owner,actual)).status,200);
  assert.equal((await file(owner,join(second,'demo/page.html'))).status,200);
  const r=await file('s_from',old);
  assert.equal(r.status,200);
  const meta=await r.json();
  assert.match(meta.renderUrl,/session\/s_owner\/render/);
  assert.match(meta.downloadUrl,/session\/s_owner\/file/);
  for (const link of [meta.renderUrl,oldToken]) {
    assert.match(await (await fetch(base+link)).text(),/Report/);
    assert.equal(await (await fetch(base+link.replace('page.html','app.js'))).text(),'window.loaded = true');
  }
  assert.match(await (await file('s_from',old,'&open=1')).text(),/Report/);
  const raw=await file('s_from',old,'&raw=1&download=1');
  assert.match(raw.headers.get('content-disposition'),/^attachment/);
  assert.match(await raw.text(),/Report/);
  for (const [sid,path] of [['s_other',old],['s_private',old],['s_from',actual],['s_from',join(second,'unshared.md')],
    ['s_from',join(current,'private.md')],['s_from',join(second,'escape.md')],
    ['s_from','/invented/session-artifacts/s_owner/demo/page.html'],['s_from',first+'/x/../demo/page.html']]) {
    assert.equal((await file(sid,path)).status,403,sid+' '+path);
  }
  const transcript=join(dir,'session.jsonl');
  await writeFile(transcript,JSON.stringify({type:'assistant',message:{content:[{type:'text',text:`[Report](${actual})`}]}})+'\n');
  store.updateSession('s_from',{claude_transcript:transcript});
  assert.equal((await file('s_from',actual)).status,200);
  store.updateSession(owner,{project_id:'p_b'});
  assert.equal((await file('s_from',actual)).status,403);
  console.log('Shared artifact evidence, two moves, old render links, assets, downloads and denials passed');
} finally {await rm(dir,{recursive:true,force:true});}
process.exit(0);
