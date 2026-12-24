// No server, CLI, provider, worker, or production database. A disposable Git repository
// exercises the real worktree helper, including mutable HEAD after the initial base read.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const scratch = await mkdtemp(join(tmpdir(), 'studio-runs-'));
const repo = join(scratch, 'repo');
process.env.AIOS_DATA = join(scratch, 'data');
process.env.AIOS_ENV_FILE = join(scratch, 'absent');
process.env.AIOS_EXECUTION_NODE = 'local';
process.env.AIOS_WORKTREE_ROOT = join(scratch, 'worktrees');
const { studioRuns, resolveRunBase, getRunBase } = await import('../src/studio_runs.js');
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
      assert.equal(git(wt.path, 'rev-parse', 'HEAD'), base);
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
