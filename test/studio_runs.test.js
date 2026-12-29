// No server, CLI, provider, worker, or production database. A disposable Git repository
// exercises the real worktree helper, including mutable HEAD after the initial base read.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { designers, designerFor } from '../web/design-identity.js';

const scratch = await mkdtemp(join(tmpdir(), 'studio-runs-'));
const repo = join(scratch, 'repo');
process.env.AIOS_DATA = join(scratch, 'data');
process.env.AIOS_ENV_FILE = join(scratch, 'absent');
process.env.AIOS_EXECUTION_NODE = 'local';
process.env.AIOS_WORKTREE_ROOT = join(scratch, 'worktrees');
const { studioRuns, resolveRunBase, getRunBase } = await import('../src/studio_runs.js');
const { studioDesigns } = await import('../src/studio_designs.js');
const { db: appDb, addEvent } = await import('../src/store.js');
const { isolatedWorktreeForLaunch } = await import('../src/worktrees.js');
const db = new DatabaseSync(':memory:');
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' }).trim();
try {
  await mkdir(repo);
  git(repo, 'init', '-q', '-b', 'main');
  const project = { id: 'p_lab', name: 'Lab', lifecycle: 'persistent', path: repo };
  await assert.rejects(resolveRunBase(project, 'local'), /Commit the project/);
  await writeFile(join(repo, 'input.txt'), 'one');
  git(repo, 'add', 'input.txt'); git(repo, 'commit', '-qm', 'initial');
  const base = git(repo, 'rev-parse', 'HEAD');
  const source = { id: randomUUID(), task: 'Compare the two approaches.', projectId: project.id, tools: ['codex', 'claude'], device: 'local' };
  const dispatched = [], sessions = new Map();
  const deps = {
    db, getProject: id => id === project.id ? project : null, getSession: id => sessions.get(id),
    devices: () => [{ id: 'local', online: true }], baseFor: resolveRunBase,
    dispatch: async (device, args) => {
      const { studio, tool, project: row } = args;
      dispatched.push(args);
      if (dispatched.length === 1) {
        await writeFile(join(repo, 'input.txt'), 'two');
        git(repo, 'commit', '-qam', 'advance base branch');
      }
      const wt = await isolatedWorktreeForLaunch({ repoPath: repo, project: row, sid: studio.sid, baseBranch: studio.base });
      assert.equal(device, 'local');
      assert.equal(git(wt.path, 'rev-parse', 'HEAD'), studio.base);
      const session = { id: studio.sid, tool, project_id: row.id, ...wt };
      sessions.set(session.id, session);
      return session;
    },
  };
  const runs = studioRuns(deps);
  const [first, second] = await Promise.all([runs.createRun(source), runs.createRun(source)]);
  const run = runs.listRuns()[0];
  assert.equal(first.id, second.id);
  assert.equal(run.base, base);
  assert.equal(dispatched.length, 2);
  assert.equal(sessions.size, 2);
  assert.equal(new Set([...sessions.values()].map(s => s.path)).size, 2);
  assert.equal(new Set([...sessions.values()].map(s => s.branch)).size, 2);
  assert(dispatched.every(args => args.studio.base === base && !args.parentSessionId && args.autonomy === 'ask' && args.task === source.task));
  for (const lane of run.lanes) {
    assert.equal(lane.error, null);
    assert.equal(runs.getRunBase(lane.sessionId), base);
  }
  assert.notEqual(git(repo, 'rev-parse', 'HEAD'), run.base);
  assert.deepEqual(await studioRuns(deps).createRun(source), run, 'server restart/replayed click does not clone sessions');
  assert.equal(dispatched.length, 2);
  await assert.rejects(runs.createRun({ ...source, task: 'Different' }), { code: 'studio-run-conflict' });
  for (const patch of [{ tools: ['pi','claude'] }, { tools: ['codex','codex'] }, { tools: ['codex'] }, { tools: ['agy','codex'] }, { device: 'unknown' }, { projectId: 'p_missing' }, { task: '  ' }]) {
    await assert.rejects(runs.createRun({ ...source, id: randomUUID(), ...patch }), { status: 400 });
  }
  await assert.rejects(studioRuns({ ...deps, baseFor: async () => 'HEAD' }).createRun({ ...source, id: randomUUID() }));
  assert.equal(dispatched.length, 2);
  assert.equal(runs.listRuns().length, 1);

  const invoked = [];
  const failure = studioRuns({ ...deps, dispatch: async (device, args) => {
    invoked.push(args);
    const session = { id: args.studio.sid, tool: args.tool, project_id: args.project.id };
    if (args.tool === 'claude') throw new Error('private worker detail');
    sessions.set(session.id, session);
    if (args.tool === 'pi') throw new Error('Lost response');
    return session;
  } });
  const request = { ...source, id: randomUUID(), tools: ['codex', 'claude', 'pi'], piFull: true };
  const partial = await failure.createRun(request);
  assert.equal(partial.lanes[0].error, null);
  assert(!partial.lanes[1].sessionId && partial.lanes[1].error);
  assert(partial.lanes[2].sessionId && partial.lanes[2].error);
  assert.equal(invoked[2].autonomy, 'full');
  assert(!JSON.stringify(partial).includes('private worker detail'));
  assert.deepEqual(await failure.createRun(request), partial);
  assert.equal(invoked.length, 3, 'lost response must never enqueue fresh work');
  assert.equal(failure.recoverTask(request.id).task, request.task);
  assert.throws(() => runs.recoverTask(first.id), /no recoverable/);
  assert.equal(invoked.length, 3, 'recovering text must never launch a session');

  // Real canvas reservations and design queue, with only generation stubbed.
  // A design-only batch must not require a checkout, CLI, or even an online worker.
  const added = new Set(designers.map(d=>d.id)), turns=[];
  const profiles={added:()=>designers.filter(d=>added.has(d.id)), resolve(engine) {
    const d=designerFor(engine);
    if(!d || !added.has(d.id)) throw Error('Designer removed');
    return {name:d.skill,version:d.version};
  }};
  const canvases = studioDesigns({db,getProject:deps.getProject,profiles,host:async()=>({level:'healthy'}),
    generate:async({engine,brief,profile,modelKey,effort,context,projectContext})=>{
      turns.push([engine,brief,modelKey,effort,context,projectContext?.name]);
      return {engine,skill:profile.name,model:'Fixture',html:'',css:'',checks:''};
    }});
  const offline = studioRuns({...deps,devices:()=>assert.fail(),baseFor:()=>assert.fail(),checkTools:()=>assert.fail(),dispatch:()=>assert.fail()});
  const visual={id:randomUUID(),projectId:project.id,tools:designers.map(d=>d.id),designModel:'astra',designEffort:'high',context:'Include an overview',task:'Design an activity chart.'};
  for(const patch of [{tools:['opendesign']},{tools:['opendesign','opendesign']},{tools:['opendesign','spark']},
    {designModel:'unknown'},{task:'x'.repeat(3001)}]) {
    await assert.rejects(offline.createRun({...visual,...patch},canvases),{status:400});
  }
  added.delete('impeccable');
  await assert.rejects(offline.createRun(visual,canvases),/removed/);
  assert.equal(db.prepare('SELECT count(*) n FROM designer_threads').get().n,0,'no partial batch for missing agents');
  added.add('impeccable');
  const batch=await offline.createRun(visual,canvases);
  assert.equal(batch.base,'');
  assert(batch.lanes.every(l=>l.designEffort==='high'));
  assert(!JSON.stringify(batch).includes(visual.context));
  assert.deepEqual(batch.lanes.map(l=>l.agentId),visual.tools);
  assert.equal(new Set(batch.lanes.map(l=>l.sessionId)).size,3);
  assert(batch.lanes.every(l=>l.tool==='designer' && l.sessionId.startsWith('d_') && l.designModel==='astra' && !l.error));
  assert.equal(offline.getRunBase(batch.lanes[0].sessionId),null);
  await new Promise(resolve=>setImmediate(resolve));
  const read=offline.listRuns(canvases).find(r=>r.id===batch.id);
  assert(read.lanes.every(l=>l.summary==='Draft v1'));
  assert.deepEqual(await studioRuns(deps).createRun(visual,canvases),read);
  assert.deepEqual(turns,designers.map(d=>[d.engine,visual.task,'astra','high',visual.context,project.name]));
  await assert.rejects(offline.createRun({...visual,designModel:'spark'},canvases),{code:'studio-run-conflict'});
  const checks=[];
  const mixed=studioRuns({...deps,checkTools:(device,tools)=>checks.push(tools)});
  const {TOOLS}=await import('../src/session_tools.js');
  const selection={codex:{model:TOOLS.codex.model,effort:'low'},impeccable:{model:'spark',effort:null}};
  const combined={...source,id:randomUUID(),tools:['codex','impeccable'],agentSettings:selection};
  for(const agentSettings of [null,{}, {...selection,pi:selection.codex},
    {...selection,codex:{...selection.codex,autonomy:'full'}},
    {...selection,codex:{...selection.codex,model:'unknown'}},
    {...selection,codex:{...selection.codex,effort:'invalid'}},
    {...selection,impeccable:{model:'spark',effort:'high'}}]){
    await assert.rejects(mixed.createRun({...combined,agentSettings},canvases),{status:400});
  }
  assert.equal(dispatched.length,2);
  assert.deepEqual(checks,[]);
  const merged=await mixed.createRun(combined,canvases);
  assert.equal(merged.base,git(repo,'rev-parse','HEAD'));
  assert.deepEqual(checks,[['codex']]);
  assert.equal(merged.lanes[0].tool,'codex');
  assert.equal(merged.lanes[1].agentId,'impeccable');
  assert(merged.lanes.every(l=>l.sessionId && !l.error),JSON.stringify(merged));
  assert.equal(mixed.getRunBase(merged.lanes[0].sessionId),merged.base);
  assert.equal(mixed.getRunBase(merged.lanes[1].sessionId),null);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(turns.at(-1),['impeccable',source.task,'spark',null,'',project.name]);
  assert.equal(dispatched.length,3,'only the coding participant starts a CLI');
  assert.equal(dispatched.at(-1).model,selection.codex.model);
  assert.equal(dispatched.at(-1).effort,'low');
  assert.equal(dispatched.at(-1).autonomy,'ask');
  await assert.rejects(mixed.createRun({...combined,agentSettings:{...selection,codex:{...selection.codex,effort:'high'}}},canvases),{code:'studio-run-conflict'});
  const custom=await offline.createRun({id:randomUUID(),projectId:project.id,task:visual.task,tools:['impeccable','opendesign'],
    agentSettings:{impeccable:selection.impeccable,opendesign:{model:'astra',effort:'xhigh'}}},canvases);
  assert.deepEqual(custom.lanes.map(l=>[l.designModel,l.designEffort]),[['spark',null],['astra','xhigh']]);

  const remote = { ...project, path: '/not-on-controller', launch_node: 'device' };
  await assert.rejects(resolveRunBase(remote, 'other'), /registered launch device/);
  await assert.rejects(resolveRunBase({ ...project, execution_node: 'device' }, 'device'), /registered launch repository/);
  await assert.rejects(resolveRunBase(remote, 'device', '', { home: async () => ({ projectId: 'p_wrong', head: base }) }), /verify/);
  assert.equal(await resolveRunBase(remote, 'device', 'release/main', { home: async (id, path) => {
    assert.equal(id, 'device');
    assert.equal(path, '/api/execution/launch-home/p_lab?branch=release%2Fmain');
    return { projectId: project.id, head: base };
  }}), base);
  assert.equal(await resolveRunBase(project, 'device'), git(repo, 'rev-parse', 'HEAD'));
  git(repo, 'branch', 'release', base);
  await assert.rejects(resolveRunBase(project, 'device', 'release'), /match the declared/);
  assert.equal(await resolveRunBase(project, 'local', 'release'), base);
  addEvent('s_worker', 'studio-base', { base });
  assert.equal(getRunBase('s_worker'), base);
  assert.equal(getRunBase('s_other'), null);
  console.log('studio_runs: isolated Git forks, remote identity, launch permissions, replay, partial failures and worker base passed');
} finally {
  db.close(); appDb.close();
  await rm(scratch, { recursive: true, force: true });
}
