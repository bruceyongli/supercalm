// No network, provider login, real CLI or persistent database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, realpath, writeFile, lstat, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';

const dir=await realpath(await mkdtemp(join(tmpdir(),'agent-setup-test-')));
Object.assign(process.env,{HOME:dir,AIOS_EXECUTION_NODE:'local',AIOS_DATA:join(dir,'data'),
  AIOS_ENV_FILE:join(dir,'none'),AIOS_TOOL_PATH:'/usr/bin:/bin'});
const db=new DatabaseSync(':memory:');
try {
  const {agentSetup}=await import('../src/agent_setup.js');
  const {designerProfiles,launchDesigners}=await import('../src/designer_profiles.js');
  const {connectCodingAgent}=await import('../src/agent_runtime.js');
  const {designers,designerFor}=await import('../web/design-identity.js');
  const {studioDesigns}=await import('../src/studio_designs.js');
  const {runDesigner,astraModel}=await import('../src/studio_designer.js');
  const {CONTROLLER_AGENT_BIN,SESSION_TOOL_PATH}=await import('../src/session_tools.js');
  const {TOOL_PATH}=await import('../src/config.js');
  assert.equal(TOOL_PATH,process.env.AIOS_TOOL_PATH);
  assert.equal(SESSION_TOOL_PATH,TOOL_PATH+':'+CONTROLLER_AGENT_BIN);
  const registry=designerProfiles(db,{load:async()=>'unreviewed profile'});
  for(const agent of designers)await assert.rejects(registry.add(agent.id),/Verification failed/);
  assert.deepEqual(launchDesigners(db),[]);
  const first=designers[0];
  db.prepare('INSERT INTO designer_profiles(id,version,source,model,addedAt) VALUES (?,?,?,?,?)').run(first.id,first.version,'changed','spark',Date.now());
  assert.throws(()=>registry.resolve(first.engine),/unavailable/);
  assert.throws(()=>registry.settings({action:'configure',id:first.id,model:'astra'}),/unavailable/);
  assert.throws(()=>registry.settings({action:'configure',id:first.id,model:'custom'}),/supported model/);
  assert.throws(()=>registry.settings({action:'remove',id:'__proto__'}),/catalog/);
  registry.settings({action:'remove',id:first.id});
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
  const setup=agentSetup({
    profiles,model:async({task})=>task==='find'?[{id:'opendesign',operation:'connect-canvas'}]:
      [{id:'codex',operation:'connect-cli',command:'not allowed'}],
    ensureDesign:async()=>calls.push('runtime'),
    device:id=>assert.equal(id,'mac'),
    authorize:async()=>calls.push('operator'),
    connectCode:async(device,id)=>{calls.push([device,id]);return {id,version:'1.0.0',installed:false};}
  });
  const find={action:'find',intent:'设计原型'};
  assert.deepEqual(await setup.submit(find),{ids:['opendesign'],planned:true});
  const fallback=agentSetup({profiles,model:async()=>{throw Error();}});
  assert.deepEqual(await fallback.submit(find),{ids:designers.map(a=>a.id),planned:false});
  assert.deepEqual((await fallback.submit({...find,intent:'请添加 Claude Design'})).ids,[first.id]);
  assert.deepEqual((await fallback.submit({...find,intent:'Pick a new tool'})).ids,[]);
  for(const ids of [[],['pi','pi'],['opendesign','pi'],['other'],['constructor'],[null]])
    await assert.rejects(setup.submit({action:'add',ids}),{status:400});
  assert.deepEqual(calls,[]);
  const selection=await setup.submit({action:'add',ids:['opendesign','impeccable']});
  assert.equal(selection.planned,false);
  assert.deepEqual(calls,['runtime','opendesign','impeccable']);
  assert.deepEqual(selection.results.map(r=>r.ok),[true,false]);
  assert.doesNotMatch(JSON.stringify(selection),/private path/);
  assert.deepEqual(selection.designers.map(a=>a.id),['opendesign']);
  const cli=await setup.submit({action:'add',device:'mac',ids:['pi']});
  assert.deepEqual(calls.slice(3),['operator',['mac','pi']]);
  assert.equal(cli.results[0].installed,false);
  const denied=agentSetup({profiles,device:()=>{},model:assert.fail,authorize(){throw Error('Denied');},connectCode:assert.fail});
  await assert.rejects(denied.submit({action:'add',device:'mac',ids:['pi']}),/Denied/);

  // An open request pins its profile, model, project and request ID. Retries
  // with the same content must never create a second version or a second turn.
  designers.forEach(d=>added.add(d.id));
  const projectId='p_profiles',brief='Weekly focus';
  const received=[];
  const service=studioDesigns({db,profiles,hermes:async()=>true,host:async()=>({level:'healthy'}),
    getProject:id=>({id,path:dir,lifecycle:'persistent',name:'Demo'}),
    generate:args=>runDesigner(args,{
      skillFor:assert.fail,
      turn:async(prompt,respond,signal,{skill,model})=>{
        received.push([skill.source,model]);
        return '<style>body{color:teal}</style><section data-screen="a"><button data-go="b">Day</button></section><section data-screen="b"><button data-go="a">Back</button></section><checks>Two screens</checks>';
      },
      inspect:async()=>({results:[{issues:[]}],sheet:'fixture'}),
    })});
  const requests=designers.map(d=>({projectId,id:randomUUID(),engine:d.engine+'-astra',action:'open',brief}));
  for(const [i,req] of requests.entries()){
    const {session}=service.submit(req);
    assert.equal(session.agentId,designers[i].id);
    assert.equal(session.role,'designer');
    assert.equal(service.submit(req).session.id,session.id);
    assert.throws(()=>service.submit({...req,engine:'spark'}),/another agent/);
    assert.throws(()=>service.submit({...req,brief:'different'}),/already used/);
  }
  await tick();
  for(const [i,req] of requests.entries()){
    const d=designers[i];
    service.submit(req);
    const item=await service.list(projectId,null,req.id);
    assert.equal(item.launchEngine,req.engine);
    assert.equal(item.design.skill,d.skill);
    assert.equal(item.design.model,astraModel);
    assert.equal(item.versions.length,1);
    assert.equal(item.session.agentLabel,d.label+' · '+astraModel);
  }
  assert.deepEqual(received,designers.flatMap(d=>Array(2).fill(['fixture for '+d.id,astraModel])));
  await assert.rejects(runDesigner({engine:'opendesign',profile:profiles.resolve('hermes')}),/reviewed profile/);
  const blank={...requests[1],id:randomUUID(),brief:''};
  assert.equal(service.submit(blank).session.agentId,'opendesign');
  assert.equal((await service.list(null,null,blank.id)).launchEngine,blank.engine);
  added.delete(first.id);
  assert.throws(()=>service.submit({...requests[0],id:randomUUID()}),/removed/);
  assert.throws(()=>service.submit({action:'revise',id:randomUUID(),projectId,engine:first.engine,target:requests[0].id,feedback:'Change the title'}),/removed/);
  assert.equal((await service.list(null,null,requests[0].id)).design.brief,brief);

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
  console.log('Agent catalog, profile validation, enrollment limits, CLI rollback and three-designer queue passed');
} finally {
  db.close();
  await rm(dir,{recursive:true,force:true});
}
