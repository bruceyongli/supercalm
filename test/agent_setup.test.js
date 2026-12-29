// No network, provider login, real CLI or persistent database.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, realpath, writeFile, lstat, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir=await realpath(await mkdtemp(join(tmpdir(),'agent-setup-test-')));
Object.assign(process.env,{HOME:dir,AIOS_EXECUTION_NODE:'local',AIOS_DATA:join(dir,'data'),
  AIOS_ENV_FILE:join(dir,'none'),AIOS_TOOL_PATH:'/usr/bin:/bin'});
const db=new DatabaseSync(':memory:');
try {
  const {agentSetup}=await import('../src/agent_setup.js');
  const {designerProfiles,launchDesigners}=await import('../src/designer_profiles.js');
  const {connectCodingAgent}=await import('../src/agent_runtime.js');
  const {designers,designerFor}=await import('../web/agent-identity.js');
  const {CONTROLLER_AGENT_BIN,SESSION_TOOL_PATH}=await import('../src/session_tools.js');
  const {TOOL_PATH}=await import('../src/config.js');
  assert.equal(TOOL_PATH,process.env.AIOS_TOOL_PATH);
  assert.equal(SESSION_TOOL_PATH,TOOL_PATH+':'+CONTROLLER_AGENT_BIN);
  const registry=designerProfiles(db,{load:async()=>'unreviewed profile'});
  for(const agent of designers)await assert.rejects(registry.add(agent.id),/Verification failed/);
  assert.deepEqual(launchDesigners(db),[]);
  const first=designers[0];
  db.prepare('INSERT INTO designer_profiles(id,version,source,model,addedAt) VALUES (?,?,?,?,?)').run(first.id,first.version,'changed','spark',Date.now());
  assert.throws(()=>registry.resolve(first.id),/missing or has changed/);
  assert.throws(()=>registry.remove('__proto__'),/catalog/);
  registry.remove(first.id);
  assert.deepEqual(launchDesigners(db),[]);

  const added=new Set(),calls=[];
  const profiles={
    added:()=>designers.filter(a=>added.has(a.id)),
    add:async id=>{
      calls.push(id);
      if(id==='impeccable')throw Error('private path');
      added.add(id);
    },
    resolve:engine=>{
      const entry=designerFor(engine);
      if(!added.has(entry.id))throw Error('removed');
      return {name:entry.skill,version:entry.version,source:'fixture for '+entry.id};
    },
  };
  const listed=new Set();
  const setup=agentSetup({
    profiles,defaults:{tools:profiles.added,listRuntime:(id,visible)=>visible?listed.add(id):listed.delete(id)},model:async({task})=>task==='find'?[{id:'opendesign',operation:'connect-cli'}]:
      [{id:'codex',operation:'connect-cli',command:'not allowed'}],
    device:id=>assert.equal(id,'mac'),
    authorize:async()=>calls.push('operator'),
    connectCode:async(device,id)=>{calls.push([device,id]);return {id,version:'1.0.0',installed:false};}
  });
  const find={action:'find',intent:'设计原型'};
  assert.equal(setup.snapshot().catalog.find(a=>a.role==='general').id,'chatgpt-desktop');
  assert.deepEqual((await setup.submit({...find,intent:'ChatGPT Desktop'})).ids,['chatgpt-desktop']);
  assert.deepEqual((await setup.submit({...find,intent:'通用工作助手'})).ids,['chatgpt-desktop']);
  await assert.rejects(setup.submit({action:'add',ids:['chatgpt-desktop'],device:'mac'}),{status:400});
  await assert.rejects(setup.submit({action:'remove',id:'chatgpt-desktop'}),{status:400});
  assert.deepEqual(await setup.submit(find),{ids:['opendesign'],planned:true});
  const fallback=agentSetup({profiles,model:async()=>{throw Error();}});
  assert.deepEqual(await fallback.submit(find),{ids:designers.map(a=>a.id),planned:false});
  assert.deepEqual((await fallback.submit({...find,intent:'请添加 Claude Design'})).ids,[first.id]);
  assert.deepEqual((await fallback.submit({...find,intent:'Pick a new tool'})).ids,[]);
  for(const ids of [[],['pi','pi'],['opendesign','pi'],['other'],['constructor'],[null]])
    await assert.rejects(setup.submit({action:'add',ids}),{status:400});
  assert.deepEqual(calls,[]);
  const selection=await setup.submit({action:'add',device:'mac',ids:['opendesign','impeccable']});
  assert.equal(selection.planned,false);
  assert.deepEqual(calls,['operator',['mac','codex'],'opendesign','impeccable']);
  assert.deepEqual(selection.results.map(r=>r.ok),[true,false]);
  assert.doesNotMatch(JSON.stringify(selection),/private path/);
  assert.deepEqual(selection.tools.map(a=>a.id),['opendesign']);
  const cli=await setup.submit({action:'add',device:'mac',ids:['pi']});
  assert.deepEqual(calls.slice(4),['operator',['mac','pi']]);
  assert.equal(cli.results[0].installed,false);
  assert(listed.has('pi'));
  await setup.submit({action:'remove',id:'pi'});
  assert(!listed.has('pi'));
  await assert.rejects(setup.submit({action:'remove',id:'constructor'}),{status:400});
  await setup.submit({action:'add',device:'mac',ids:['pi']});
  assert(listed.has('pi'));
  const denied=agentSetup({profiles,device:()=>{},model:assert.fail,authorize(){throw Error('Denied');},connectCode:assert.fail});
  await assert.rejects(denied.submit({action:'add',device:'mac',ids:['pi']}),/Denied/);

  await assert.rejects(denied.submit({action:'add',device:'mac',ids:['opendesign']}),/Denied/);
  assert(designers.every(d=>d.runtime==='codex' && d.workspace==='canvas'));
  // Only a verified, previously absent executable may be linked. A failed
  // post-install probe must remove the new link and its candidate directory.
  let installed=0;
  const install=async({agent,dir:release,env})=>{
    assert(release.startsWith(dir+'/'));
    assert.equal(env.AIOS_SESSION_ID,undefined);
    assert.notEqual(env.HOME,dir);
    installed++;
    const bin=join(release,'node_modules/.bin');
    await mkdir(bin,{recursive:true});
    await writeFile(join(bin,agent.id),'#!/bin/sh\necho '+agent.version+'\n',{mode:0o700});
  };
  const missing=async()=>({state:'missing'});
  await assert.rejects(connectCodingAgent('shell',{install,probe:missing}),/supported/);
  await assert.rejects(connectCodingAgent('codex',{install,probe:missing}),/verify Codex/);
  await assert.rejects(lstat(join(CONTROLLER_AGENT_BIN,'codex')),{code:'ENOENT'});
  assert.deepEqual(await readdir(join(dir,'data/agent-tools/releases/codex')),[]);
  assert.equal((await connectCodingAgent('codex',{install})).installed,true);
  assert.equal((await connectCodingAgent('codex',{install})).installed,false);
  await assert.rejects(connectCodingAgent('codex',{install,probe:missing}),/existing CLI/);
  assert.equal(installed,2);
  console.log('Agent catalog, profile validation, enrollment limits, CLI rollback and shared CLI setup passed');
} finally {
  db.close();
  await rm(dir,{recursive:true,force:true});
}
