// Real paired loopback servers and Git. No production queue, credentials or
// deployment. The sole passing enqueue uses a fixture repo and a test kick.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, realpath, writeFile, rm, symlink, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';

const dir = await realpath(await mkdtemp(join(tmpdir(), 'sc-release-')));
const worker = join(dir, 'worker'), repo = join(dir, 'controller-repo'), gateRoot = join(dir, 'gates');
const sid = 's_release_fixture', project = 'p_self', branch = 'supercalm/aios/' + sid, cwd = join(worker, 'workspaces', sid);
const token = randomBytes(32).toString('hex'), key = '/api/session/' + sid;
const git = (path, ...args) => execFileSync('/usr/bin/git', ['-C',path,'-c','core.hooksPath=/dev/null',...args], { encoding: 'utf8', stdio:['ignore','pipe','pipe'] }).trim();
async function port() {
  const s = createServer();
  await new Promise(ok => s.listen(0, '127.0.0.1', ok));
  const n = s.address().port;
  await new Promise(ok => s.close(ok));
  return n;
}
const cp = await port(), wp = await port();
const device = { id:'paired', host:'localhost', local:true, localPort:wp, remotePort:wp, callbackPort:cp, root:worker, token };
const baseUrl = n => 'http://127.0.0.1:' + n;
async function request(n, path, data, headers = {}) {
  const r = await fetch(baseUrl(n) + path, { method:data ? 'POST':'GET', signal:AbortSignal.timeout(15000),
    headers:{ 'content-type':'application/json', ...headers }, body:data ? JSON.stringify(data):undefined });
  return { status:r.status, ...await r.json() };
}
const auth = { 'x-aios-node-id':device.id, 'x-aios-node-token':token };
let child, local, remote, logs = '';
try {
  await mkdir(cwd,{recursive:true});
  await mkdir(repo);
  await mkdir(join(gateRoot,'_gate'),{recursive:true});
  git(cwd,'init','-b',branch);
  git(cwd,'config','user.name','Fixture'); git(cwd,'config','user.email','fixture@localhost');
  await writeFile(join(cwd,'source'),'base');
  git(cwd,'add','.');git(cwd,'commit','-m','base');
  const base = git(cwd,'rev-parse','HEAD');
  git(repo,'init','-b','main'); git(repo,'fetch',cwd,'HEAD');git(repo,'reset','--hard','FETCH_HEAD');
  await writeFile(join(cwd,'source'),'candidate');
  git(cwd,'commit','-am','session'); const sha = git(cwd,'rev-parse','HEAD');
  await writeFile(join(worker,'control-token'),token,{mode:0o600});
  const registry = join(dir,'nodes.json');
  await writeFile(registry,JSON.stringify({version:1,nodes:[device]}));
  Object.assign(process.env,{AIOS_HOST:'127.0.0.1', AIOS_PORT:String(cp), AIOS_DATA:join(dir,'data'),
    AIOS_ENV_FILE:join(dir,'no-env'), AIOS_EXECUTION_NODE:'local', AIOS_EXECUTION_NODES_FILE:registry,
    AIOS_TMUX:'/usr/bin/false', AIOS_RELEASE_MONITOR:'0', AIOS_AGY_BIN:'/usr/bin/false',
    AIOS_WORKTREE_ROOT:gateRoot, AIOS_DEPLOY_TICK_MS:'600000', AIOS_SUMMARY_PORT:'1'});
  for (const k of ['AIOS_NO_LISTEN','AIOS_AUTO_PUBLISH','AIOS_ISOLATION']) delete process.env[k];
  child = spawn(process.execPath,['src/server.js'],{stdio:['ignore','pipe','pipe'],env:{ ...process.env,
    HOME:worker,PATH:[dirname(process.execPath),'/usr/bin','/bin','/usr/sbin','/sbin'].join(':'),
    AIOS_EXECUTION_NODE:device.id, AIOS_EXECUTION_ROOT:worker, AIOS_PORT:String(wp),
    AIOS_DATA:join(worker,'data'), AIOS_WORKTREE_ROOT:join(worker,'worktrees'), AIOS_AUTO_PUBLISH:'0',
    AIOS_EXECUTION_MODEL_URL:baseUrl(cp)+'/api/execution/model',AIOS_EXECUTION_NODES_FILE:join(worker,'no-nodes') }});
  for(const stream of [child.stdout,child.stderr]) stream.on('data',b=>{logs=(logs+b).slice(-1600);});
  for(let i=0; i<250; i++){
    if(child.exitCode!=null || i===249) throw Error('worker not ready '+logs);
    try { if((await fetch(baseUrl(wp)+'/readyz')).ok) break; } catch {}
    await wait(80);
  }
  remote = new DatabaseSync(join(worker,'data/aios.db'));
  remote.exec('PRAGMA busy_timeout=4000');
  const at=Date.now();
  remote.prepare('INSERT INTO projects(id,name,path,created_at) VALUES(?,?,?,?)').run(project,'aios',cwd,at);
  remote.prepare("INSERT INTO sessions(id,project_id,tool,tmux,status,started_at,last_activity,execution_node,execution_checkout,worktree_path,branch) VALUES(?,?,?,?,'exited',?,?,?,1,?,?)")
    .run(sid,project,'codex','fixture',at,at,device.id,cwd,branch);
  const { featureReady } = await import('../src/server.js'); await featureReady;
  const { ROOT }=await import('../src/config.js');
  local=await import('../src/store.js');
  const { setHelpers }=await import('../src/project_helpers.js');
  const { requestSessionIntegration }=await import('../src/integration_request.js');
  const { checkUpstream, importCandidate, controllerHasCommit, localGate, readCandidate }=await import('../src/integration_source.js');
  // The worker may have been discovered at boot. Make the controller's
  // identity explicit in this isolated DB before it advertises the project.
  if (!local.getProject(project)) local.createProject({id:project,name:'aios',path:ROOT});
  else local.db.prepare('UPDATE projects SET path=?,execution_node=NULL WHERE id=?').run(ROOT,project);
  if (!local.getSession(sid)) local.createSession({id:sid,project_id:project,tool:'codex',tmux:'fixture',status:'exited'});
  local.updateSession(sid,{execution_node:device.id,execution_checkout:1,worktree_path:cwd,branch});
  const session=local.getSession(sid);
  setHelpers(project,{isolation:true,auto_publish:true});
  await request(wp,'/api/execution/state?controllerProject='+project,null,auth);
  for (const n of [wp,cp]) {
    const context=(await request(n,key+'/release-context')).context;
    assert.equal(context.workflow.route,'self_integration');
    assert.equal(context.workflow.blocker,null);
    const check=await request(n,context.workflow.check,{});
    assert.equal(check.candidateSha,sha,JSON.stringify(check));
    assert.equal(check.queued,false);assert.equal(check.localGate,true);
  }
  assert.equal((await request(cp,'/api/execution/self-release',{session:sid,project,action:'submit'})).status,403);
  assert.equal((await request(cp,'/api/execution/self-release',{session:sid,project:'p_foreign',action:'submit'},auth)).status,403);
  assert.equal((await request(wp,'/api/execution/integration-source',{session:sid})).status,403);
  assert.equal((await request(wp,'/api/execution/integration-source',{session:sid,project,branch:'bad'},auth)).status,409);
  setHelpers(project,{auto_publish:false});
  for(const n of [wp,cp]) assert.equal((await request(n,key+'/integrate',{})).code,'autopublish_off');
  assert.equal(local.db.prepare('SELECT count(*) n FROM integrations').get().n,0);
  setHelpers(project,{auto_publish:true});
  await writeFile(join(cwd,'unsaved'),'changes');
  assert.equal((await request(wp,key+'/integration-check',{})).code,'dirty_worktree');
  await rm(join(cwd,'unsaved'));
  const gate=await localGate(gateRoot);
  assert.equal(await controllerHasCommit(repo,sha),false);
  let kicks=0;
  const fixture={root:repo,getProject:id=>({id,path:repo}),kick:()=>{kicks++}};
  const result=await requestSessionIntegration(sid,fixture);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(kicks,1);
  assert.equal(await controllerHasCommit(repo,sha),true);
  assert.equal(git(repo,'rev-parse','HEAD'),base);
  assert.equal(git(repo,'rev-parse','FETCH_HEAD'),base);
  assert.deepEqual(await readdir(gate),[]);
  const receipt=await request(wp,key+'/integration-status?id='+result.integration.id);
  assert.equal(receipt.integration.source_sha,sha);
  assert.equal((await request(wp,key+'/integration-status?id=int_wrong')).status,404);
  assert.equal((await request(wp,key+'/integrate',{})).duplicate,true);
  assert.equal((await request(cp,key+'/integrate',{})).duplicate,true);
  assert.equal(local.db.prepare('SELECT count(*) n FROM integrations').get().n,1);
  assert.equal(remote.prepare('SELECT count(*) n FROM integrations').get().n,0);
  // A recovered local clone has no shared Git object directory either.
  await writeFile(join(cwd,'source'),'second');git(cwd,'commit','-am','second');
  const next = git(cwd,'rev-parse','HEAD');
  await assert.rejects(readCandidate(session,sha),{code:'candidate_changed'});
  await assert.rejects(importCandidate(repo,session,next,base,gate,async()=>Buffer.from('bad')),{code:'candidate_changed'});
  assert.deepEqual(await readdir(gate),[]);
  await importCandidate(repo,{...session,execution_node:null},next,base,gate);
  assert.equal(await controllerHasCommit(repo,next),true);
  assert.equal(git(repo,'rev-parse','HEAD'),base);
  // Probe failures before enqueue can recover, but an auth rejection
  // cannot trigger a retry loop. These stubs never contact the network.
  git(repo,'remote','add','origin','https://example.invalid/fixture.git');
  const pauses=[];
  let tries = 0;
  await checkUpstream(repo,async (cmd,args,opts)=>{
    assert.ok(args.includes('ls-remote'));
    assert.equal(opts.env.GIT_TERMINAL_PROMPT,'0');
    if(++tries<3) throw {stderr:'Failed to connect to remote'};
  }, async ms=>pauses.push(ms));
  assert.equal(tries,3);assert.deepEqual(pauses,[1000,2000]);
  await assert.rejects(checkUpstream(repo,async()=>{throw {stderr:'Authentication failed'};},
    ()=>assert.fail('Auth errors cannot retry')),{code:'upstream_unavailable'});
  await assert.rejects(checkUpstream(repo,async()=>{throw {stderr:'Connection reset by peer'};},
    async()=>{}),{code:'upstream_offline'});
  const missing = join(dir,'missing');
  assert.equal(await localGate(missing),join(missing,'_gate'));
  const offline=join(dir,'offline');await mkdir(offline);await symlink(join(dir,'unmounted'),join(offline,'_gate'));
  await assert.rejects(localGate(offline),{code:'gate_storage_unavailable'});
  console.log('execution_release.test ok — loopback, worker, exact import, duplicate receipt, grants and local scratch');
} finally {
  if(child && child.exitCode===null) {
    const closed=new Promise(resolve=>child.once('close',resolve));
    child.kill('SIGKILL'); await closed;
  }
  remote?.close();local?.db.close();
  await rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:100});
}
process.exit(0);
