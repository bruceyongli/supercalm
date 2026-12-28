// Actual local server, throwaway SQLite/Git/worktrees. Only mock CLI executables and a fake tmux.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = await realpath(await mkdtemp(join(tmpdir(), 'studio-api-')));
const port = createServer(); await new Promise(r => port.listen(0,'127.0.0.1',r));
const n = port.address().port; await new Promise(r => port.close(r));
const repo = join(dir,'repo'), tools = join(dir,'tools');
Object.assign(process.env, { HOME:dir, AIOS_HOST:'127.0.0.1', AIOS_PORT:String(n), AIOS_EXECUTION_NODE:'local', AIOS_EXECUTION_NODES_FILE:join(dir,'no-devices'), AIOS_ENV_FILE:join(dir,'none'),
  AIOS_DATA:join(dir,'data'), AIOS_TMUX:join(dir,'tmux'), AIOS_TOOL_PATH:tools, AIOS_AUTO_PUBLISH:'0', AIOS_RELEASE_MONITOR:'0', AIOS_WORKTREE_ROOT:join(dir,'branches'), AIOS_DISK_RESERVE_BYTES:'1', AIOS_SUMMARY_PORT:'1' });
delete process.env.AIOS_NO_LISTEN;
const request = async (endpoint, body, guarded=true) => {
  const result = await fetch(`http://127.0.0.1:${n}/aios/api/${endpoint}`, body ? {method:'POST', headers:{'content-type':'application/json',...(guarded ? {'x-aios-studio':'1'} : {})},body:JSON.stringify(body)} : {});
  return { status:result.status, data:await result.json() };
};
const git = (cwd, ...args) => execFileSync('git',['-C',cwd,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','core.hooksPath=/dev/null',...args],{encoding:'utf8'}).trim();
let db;
try {
  await mkdir(repo); await mkdir(tools);
  await writeFile(join(dir,'tmux'), '#!/bin/sh\ncase "$1" in new-session|pipe-pane|set-option|send-keys) exit 0;; esac\nexit 1\n', {mode:0o700});
  const flags = '--session --session-dir --session-id --model --thinking --no-extensions --no-mcp --offline --no-approve --append-system-prompt';
  for (const tool of ['codex','claude','pi']) await writeFile(join(tools,tool),`#!/bin/sh\ncase "$*" in *--version) echo 1.11.0;; *--help) echo '${flags}' ;; *) exit 1;; esac\n`,{mode:0o700});
  git(repo,'init','-q','-b','main'); await writeFile(join(repo,'sample.js'),'before\n'); git(repo,'add','sample.js'); git(repo,'commit','-qm','base');
  const base=git(repo,'rev-parse','HEAD');
  const {featureReady}=await import('../src/server.js'); await featureReady;
  const store=await import('../src/store.js'); db=store.db;
  const {TOOLS}=await import('../src/session_tools.js');
  const {TOOLS:builtins}=await import('../src/config.js');
  for(const resume of [true,false]) {
    const argv=TOOLS.codex.argv('Example',{studio:true,resume,resumeId:'fixture',autonomy:'ask'});
    const normal={resume,resumeId:'fixture',autonomy:'ask'};
    assert.deepEqual(TOOLS.codex.argv('Example',normal),builtins.codex.argv('Example',normal));
    assert.equal(argv.at(-1),'Example');
    assert(argv.includes('approval_policy=on-request') && argv.includes('sandbox_mode=workspace-write'));
  }
  const projectId='p_studio'; store.createProject({id:projectId,name:'Studio',path:repo});
  const caps=await request(`studio/capabilities?project=${projectId}&device=local`);
  assert.equal(caps.status,200); assert.equal(caps.data.projectId,projectId);
  assert.deepEqual(caps.data.agents.filter(a=>a.state==='installed').map(a=>a.id).sort(),['claude','codex','pi']);
  assert.equal((await request('studio/capabilities?device=unregistered&project=p_studio')).status,400);
  const designs = await request('studio/designs?project=' + projectId);
  assert.equal(designs.status,200);
  assert.deepEqual(designs.data.versions,[]);
  assert.deepEqual(designs.data.engines.map(e=>e.id),['spark']);
  const catalog=(await request('studio/agents')).data;
  assert.deepEqual(catalog.designers,[]);
  assert.deepEqual(catalog.catalog.filter(a=>a.role==='designer').map(a=>a.label),['Hermes claude-design','OpenDesign','Impeccable']);
  assert.deepEqual((await request('launch-options')).data.designers,[]);
  assert.equal((await request('studio/agents',{action:'add',ids:['impeccable']},false)).status,400);
  assert.equal((await request('studio/agents',{action:'add',ids:['not-allowed']})).status,400);
  assert.equal((await request('studio/agents',{action:'add',ids:['pi'],device:'local'})).status,403);
  assert.equal((await request('studio/agents',{action:'configure',id:'opendesign',model:'astra'})).status,409);
  assert.equal((await request('studio/designs',{action:'open',projectId,id:randomUUID(),engine:'hermes'})).status,409);
  assert.equal((await request('studio/designs',{action:'open',projectId,id:randomUUID()})).status,400);
  assert.equal((await request('studio/designs?project=p_missing')).status,400);
  assert.equal((await request('studio/designs',{id:randomUUID(),projectId,action:'create',engine:'spark',brief:'Sample'},false)).status,400);
  assert.equal((await request('studio/designs',{id:randomUUID(),projectId,action:'approve'})).status,404);
  const thread=randomUUID();
  const opening={action:'open',id:thread,projectId,engine:'spark'};
  assert.equal((await request('studio/designs',opening,false)).status,400);
  const opened=await request('studio/designs',opening);
  assert.equal(opened.data.session.id,'d_'+thread);
  assert.deepEqual((await request('studio/designs',opening)).data.session,opened.data.session);
  assert.equal((await request('studio/designs?thread='+thread)).data.design,null);
  assert.equal((await request('studio/designs?thread='+thread+'&project=wrong')).status,404);
  const home=(await request('phone/home')).data;
  assert.equal(home.sessions.length,0);assert.equal(home.designerSessions[0].id,'d_'+thread);
  assert.equal((await request('projects/'+projectId+'/sessions')).data.sessions[0].id,'d_'+thread);
  assert.equal(store.listSessions().length,0);
  const task='Check the event-stream restart.';
  const req={id:randomUUID(),device:'local',projectId,tools:['claude','codex','pi'],task};
  assert.equal((await request('studio/runs',req)).status,400);
  req.piFull=true;
  assert.equal((await request('studio/runs',req,false)).status,400);
  assert.equal((await request('session',{project_id:projectId,task,tool:'pi',autonomy:'auto'})).status,400);
  assert.equal(store.listSessions().length,0);
  const first=await request('studio/runs',req);
  assert.equal(first.status,200,JSON.stringify(first.data));
  const run=first.data.run; assert.equal(run.base,base);
  assert.equal(run.lanes.length,3); assert(run.lanes.every(l=>l.sessionId && !l.error),JSON.stringify(run));
  assert.deepEqual((await request('studio/runs',req)).data.run.lanes.map(l=>l.sessionId),run.lanes.map(l=>l.sessionId));
  assert.equal((await request('studio/runs',{...req,task:'Another task'})).status,409);
  assert.equal(store.listSessions().length,3);
  assert.equal((await request('studio/runs')).data.runs[0].task,undefined,'run listing never returns raw task');
  for(let i=0;i<150 && store.listSessions().some(s=>s.status==='starting');i++) await new Promise(r=>setTimeout(r,100));
  const rows=store.listSessions();
  assert.equal(new Set(rows.map(s=>s.worktree_path)).size,3);
  for(const s of rows) {
    assert.notEqual(s.status,'error',s.summary); assert.notEqual(s.status,'starting');
    assert.equal(s.autonomy,s.tool==='pi'?'full':'ask');
    assert.equal(store.messagesFor(s.id).filter(m=>m.source==='task').length,1);
    assert.equal(git(s.worktree_path,'rev-parse','HEAD'),base);
    assert.equal(git(s.worktree_path,'branch','--show-current'),s.branch);
    await writeFile(join(s.worktree_path,'sample.js'),`after ${s.tool}\n`);
    const diff=await request(`session/${s.id}/changes`);
    assert.equal(diff.status,200,JSON.stringify(diff.data));
    assert.equal(diff.data.base,base); assert.equal(diff.data.sessionId,s.id);
    assert.equal(diff.data.scope,'Launch commit to working tree');
    assert(diff.data.files[0].patch.includes(`+after ${s.tool}`));
  }
  assert.equal(git(repo,'status','--porcelain'),'');
  // Exercise the real launch route with the same disposable store and stub CLIs.
  const {studioDesigns}=await import('../src/studio_designs.js');
  const fixture=studioDesigns({db,getProject:store.getProject,host:async()=>({level:'healthy'}),
    generate:async()=>({css:'',html:'',checks:'No overflow'})});
  const designId=randomUUID();
  fixture.submit({projectId,id:designId,action:'create',engine:'spark',brief:'Review the attached design'});
  await new Promise(resolve=>setImmediate(resolve));
  const handoff={project_id:projectId,studioProject:projectId,studioDesign:designId,tool:'codex',task,autonomy:'ask',device:'local'};
  assert.equal((await request('session',handoff)).status,409);
  assert.equal((await request('studio/designs',{action:'approve',projectId,id:designId})).status,200);
  assert.equal((await request('session',handoff,false)).status,400);
  assert.equal(store.listSessions().length,3);
  const hand=await request('session',handoff);
  assert.equal(hand.status,202,JSON.stringify(hand.data)); assert.equal(hand.data.designLinked,true);
  assert.equal((await request('studio/design-session?session='+hand.data.id)).data.design.id,designId);
  assert.equal((await request('studio/designs?project='+projectId+'&id='+designId)).data.design.sessions[0].id,hand.data.id);
  assert.equal((await request('studio/design-session?session='+rows[0].id)).data.design,null);
  for(let i=0;i<150 && store.getSession(hand.data.id).status==='starting';i++) await new Promise(r=>setTimeout(r,100));
  assert.equal(store.getSession(hand.data.id).autonomy,'ask');
  const flowId=randomUUID();
  const newWorkflow={action:'create',id:flowId,projectId,title:'Review design delivery',designId,steps:[
    {kind:'agent',tool:'codex',name:'Build',needs:['approval'],task:'Build the approved version.'},
    {kind:'agent',tool:'claude',name:'Verify',needs:['n0'],task:'Check the result.'}
  ]};
  assert.equal((await request('studio/workflows',newWorkflow,false)).status,400);
  assert.equal((await request('studio/workflows',newWorkflow)).data.flow.steps[2].state,'ready');
  const fromFlow={...handoff,studioFlow:{id:flowId,step:'n0',rev:1}};
  assert.equal((await request('session',{...fromFlow,studioDesign:null})).status,409);
  assert.equal((await request('session',{...fromFlow,tool:'claude',studioFlow:{...fromFlow.studioFlow,step:'n1'}})).status,409);
  const built=await request('session',fromFlow);
  assert.equal(built.status,202);assert.equal(built.data.workflowLinked,true);assert.equal(built.data.designLinked,true);
  assert.equal((await request('session',fromFlow)).status,409);
  assert.equal((await request('studio/design-session?session='+built.data.id)).data.flow.id,flowId);
  const mapped=await request('studio/workflows?project='+projectId+'&id='+flowId);
  assert.equal(mapped.data.flow.steps[2].sid,built.data.id);
  assert.equal(mapped.data.flow.steps[3].state,'locked');
  assert.equal(store.listSessions().length,5);
  for(let i=0;i<150 && store.getSession(built.data.id).status==='starting';i++) await new Promise(r=>setTimeout(r,100));
  console.log('studio_api: 3 isolated checkouts, one base, explicit permissions, scoped diff, replay and no real agents passed');
} finally { db?.close(); await rm(dir,{force:true,recursive:true}); }
process.exit(0);
