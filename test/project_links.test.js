import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'project-links-'));
process.env.AIOS_DATA = root;
const store = await import('../src/store.js');
const { organizedProjects, organizeProject, projectSessions } = await import('../src/project_links.js');
const { removeProject } = await import('../src/project_cleanup.js');
const { db } = store;
const preview = (source,mode,target) => organizeProject(source,{preview:true,mode,target});
function change(source,mode,target) {
  const {token} = preview(source,mode,target);
  return organizeProject(source,{mode,target,token}).projects;
}
try {
  for (const id of ['a','b','c','d','temp']) store.createProject({id,name:id,path:join(root,id),lifecycle:id==='temp'?'temporary':'persistent'});
  store.createSession({ id:'original', project_id:'a', tool:'codex', tmux:'fixture', status:'working' });
  store.createSession({ id:'helper', parent_session_id:'original', project_id:'a', tool:'claude', tmux:'helper', status:'waiting' });
  db.prepare("UPDATE sessions SET execution_node='bb3',worktree_path='/fixture/tree' WHERE id='helper'").run();
  const first = preview('a','merge','b');
  assert.equal(first.total,2);
  assert.equal(first.helpers,1);
  assert.equal(first.live,2);
  assert.equal(first.devices.length,2);
  assert.equal(organizedProjects().length,4);
  for (let i=0;i<121;i++) store.createSession({ id:'stopped'+i,project_id:'a',tool:'codex',tmux:'fixture'+i,status:'exited' });
  assert.throws(()=>organizeProject('a',{mode:'merge',target:'b',token:first.token}),/changed/);
  assert.throws(()=>organizeProject('a',{mode:'merge',target:'b'}),/preview/);
  assert.throws(()=>preview('a','merge','a'),/itself/);
  assert.throws(()=>preview('temp','nest','a'),/permanent/);
  assert.throws(()=>preview('a','nest','temp'),/destination/);
  const sessions = store.listSessions(), projects = store.listProjects();
  assert.equal(preview('a','merge','b').total,123);
  change('d','nest','a');
  change('a','nest','b');
  assert.throws(()=>preview('b','merge','d'),/descendant/);
  const merged = change('a','merge','b');
  assert(!merged.some(p=>p.id==='a'));
  assert.equal(merged.find(p=>p.id==='d').parent_id,'b');
  assert.equal(merged.find(p=>p.id==='b').merged_projects[0].id,'a');
  assert.equal(projectSessions('b').sessions.length,123);
  assert.equal(projectSessions('a'),null);
  assert.throws(()=>preview('c','nest','a'),/destination/);
  await assert.rejects(removeProject('b'),e=>e.code==='project-linked');
  await assert.rejects(removeProject('a'),e=>e.code==='project-linked');
  const chained = change('b','merge','c');
  assert.deepEqual(chained.find(p=>p.id==='c').merged_projects.map(p=>p.id),['a','b']);
  assert.equal(preview('b','undo').total,123);
  change('b','undo');
  const restored = change('a','undo');
  assert.equal(restored.find(p=>p.id==='a').parent_id,'b');
  assert.equal(restored.find(p=>p.id==='d').parent_id,'a');
  change('a','undo');
  change('d','undo');
  assert.deepEqual(store.listProjects(),projects);
  assert.deepEqual(store.listSessions(),sessions);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM project_links').get().n,0);
  store.createSession({id:'isolated',tool:'codex',tmux:'sidecar',parent_session_id:'helper',project_id:'temp',status:'exited'});
  assert.equal(preview('a','merge','b').helpers,2);
  assert.equal(projectSessions('a').sessions.length,124);
  console.log('Project links verified with 123 sessions, preserved execution records and reversible nested merges');
} finally {
  db.close();
  await rm(root,{recursive:true,force:true});
}
