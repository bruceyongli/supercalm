import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { previousLocations } from '../src/artifact_locations.js';
import { zipDirectory } from '../web/zip-directory.js';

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
  const {reportForExport}=await import('../src/report_zip.js');
  const pages=[];
  const report={kind:'report',ts:1,reportKey:'saved',body:'Correct report'};
  const resolvePage=async options=>{
    assert(!options.full);
    pages.push(options.cursor);
    return {events:[options.cursor?report:{...report,reportKey:'different'}],meta:{cursor:'older'}};
  };
  assert.equal(await reportForExport(resolvePage,'1','saved'),report.body);
  assert.deepEqual(pages,[null,'older']);
  assert.equal(await reportForExport(resolvePage,'2','saved'),null);
  assert.equal(await reportForExport(async()=>({events:[report,report]}),'1','saved'),null);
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
  // The only mention is an encoded file URL from the previous device.
  // Include its referenced script once and keep external URLs as links.
  const linked = join(first, 'demo', '图 + 100%20.html');
  const local = base + 'api/session/' + owner + '/file?path=' + encodeURIComponent(linked);
  const external = local.replace(new URL(base).host, 'elsewhere.invalid');
  await writeFile(join(current, 'demo', '图 + 100%20.html'), '<h1>Linked</h1><script src="app.js"></script>');
  assert.equal((await file(owner, linked)).status, 403);
  message(owner, '[External](' + external + '&raw=1) [Other](' + local.replace('/s_owner/', '/s_other/') + '&raw=1)');
  assert.equal((await file(owner, linked)).status, 403);
  message(owner, '[View](' + local + '&raw=1) [Download](' + local + '&raw=1&download=1) [Hosted](' + external + ')');
  const events = (await (await fetch(base+'api/session/'+owner+'/story')).json()).events;
  const item = events.find(e=>e.kind==='report' && (e.body || e.text)?.includes('[View]'));
  assert.ok(item);
  const exported = await fetch(base+'api/session/'+owner+'/report.zip?ts='+item.ts+'&key='+encodeURIComponent(item.reportKey || ''));
  assert.equal(exported.status, 200);
  const archive = await exported.arrayBuffer();
  const entries = zipDirectory(new DataView(archive), 0, 10).entries;
  assert.deepEqual(entries.map(e=>e.name), ['files/1/图 + 100%20.html','files/1/app.js','index.html']);
  const index = entries.at(-1), offset = index.offset + 30 + index.name.length;
  const offline = Buffer.from(archive, offset, index.size).toString();
  assert.ok(offline.includes('href="files/1/' + encodeURIComponent('图 + 100%20.html') + '"'));
  assert.ok(offline.includes('href="' + external + '"'));
  assert.ok(!offline.includes(local));
  assert.match(await (await file(owner,linked,'&open=1')).text(), /Linked/);
  message(owner,old+'\n'+join(second,'unshared.md')+'\n'+join(second,'escape.md'));
  message('s_other',old);
  message('s_from',[`[Report](${old})`,join(current,'private.md'),join(second,'escape.md'),
    join(second,'unshared.md')+'.backup','/invented/session-artifacts/s_owner/demo/page.html'].join('\n'));
  for(let i=0;i<505;i++)message('s_from','Newer message');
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
  // Older handoffs used lists and content receipts instead of literal file writes.
  message(owner,join(first,'demo/{one.json,two.json}')+'.');
  for (const name of ['one.json','two.json','three.json']) {
    const path=join(first,'demo',name);
    await writeFile(join(current,'demo',name),'{}');
    message('s_from',path);
    assert.equal((await file('s_from',path)).status,name==='three.json'?403:200);
  }
  const uuid='12345678-1234-1234-1234-123456789abc';
  const digest=createHash('sha256').update('{"ok":true}').digest('hex');
  await mkdir(process.env.AIOS_CODEX_SESSIONS_DIR);
  const receipt=join(process.env.AIOS_CODEX_SESSIONS_DIR,'rollout-sample-'+uuid+'.jsonl');
  const writeReceipt=exit_code=>writeFile(receipt,JSON.stringify({type:'event_msg',payload:{type:'item_completed',
    item:{type:'CommandExecution',status:'completed',exit_code,aggregated_output:JSON.stringify({result_sha256:digest})}}})+'\n');
  store.updateSession(owner,{codex_uuid:uuid});
  const path=join(first,'demo/result.json');
  const output=join(current,'demo/result.json');
  await writeFile(output,'{"ok":true}');
  message('s_from',path);
  await writeReceipt(0);
  assert.equal((await file('s_from',path)).status,403);
  message('s_other',path+' SHA'+digest);
  assert.equal((await file('s_from',path)).status,403);
  store.addMessage('s_from','in','reply',path+' SHA'+digest);
  await writeReceipt(1);
  assert.equal((await file('s_from',path)).status,403);
  await writeReceipt(0);
  assert.equal((await file('s_from',path)).status,200);
  await writeFile(output,'{"ok":false}');
  assert.equal((await file('s_from',path)).status,403);
  store.updateSession(owner,{project_id:'p_b'});
  assert.equal((await file('s_from',actual)).status,403);
  console.log('Shared artifact evidence, two moves, old render links, assets, downloads and denials passed');
} finally {await rm(dir,{recursive:true,force:true});}
process.exit(0);
