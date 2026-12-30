import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostMigrations, inspectWorkerProject } from '../src/host_migration.js';

const root = await mkdtemp(join(tmpdir(),'host-handoff-'));
process.env.AIOS_DATA = join(root,'data');
const store = await import('../src/store.js');
const { db } = store;
try {
  const id='p_one', device='test', moves=[];
  await mkdir(join(root,'.git'));
  store.createProject({id,name:'Project',path:root});
  const add = (sid,parent) => {
    store.createSession({id:sid,project_id:id,parent_session_id:parent,tool:'codex',tmux:sid,status:'exited'});
    store.updateSession(sid,{worktree_path:root,codex_uuid:sid});
  };
  add('s_a'); add('s_b','s_a');
  let online=true, free=40*1024**3, tool='1.2.3', fail=true, tamper=false, during;
  const setup = () => hostMigrations({
    store, devices:()=>[{id:device,online,health:{disk:{available_bytes:free}}}],
    async source(s){ assert.equal(s.status,'exited'); },
    async probe() {
      const report = await inspectWorkerProject(store,device,id,async()=>{});
      report.sessions = report.sessions.filter(row=>store.getSession(row.id).execution_node===device);
      if (tamper) report.sessions[0].identity = 'wrong';
      return {...report,ready:true,tools:{codex:tool},free};
    },
    async move(row) {
      moves.push(row.id);
      if (during) await during();
      if (fail) {
        fail=false;
        db.prepare('INSERT INTO execution_operations VALUES(?,?,?,?,?,?,?,?,?)')
          .run('op',row.id,device,'move','failed','{}','retry me',1,1);
        return {phase:'failed',error:'retry me'};
      }
      if (row.id==='s_a') {
        assert(row.retry && row.operation==='op');
        db.prepare("UPDATE execution_operations SET phase='complete' WHERE id=?").run('op');
      }
      store.updateSession(row.id,{execution_node:device});
      return {phase:'complete'};
    },
    place:()=>db.prepare('UPDATE projects SET execution_node=? WHERE id=?').run(device,id),
  });
  const flow = setup();
  const read = () => flow.read(id,device);
  const act = (action,extra={}) => flow.act(id,{device,token:read().token,action,...extra});
  const start = () => act('move',{prepared:true});
  const settle = async () => {
    for (let i=0;read().busy && i<25;i++) await new Promise(resolve=>setImmediate(resolve));
    assert(!read().busy);
  };
  const first = read();
  assert.equal(first.rows.length,2);
  assert.equal(first.rows[1].parent,'s_a');
  online=false; await assert.rejects(start);
  online=true; free=9*1024**3; await assert.rejects(start);
  free=40*1024**3; tool=null; await assert.rejects(start);
  tool='1.2.3'; store.updateSession('s_b',{status:'waiting'});
  await assert.rejects(start);
  store.updateSession('s_b',{status:'exited',desired_status:'exited',runtime_status:'exited'});
  await assert.rejects(()=>act('move',{prepared:true,token:first.token}));
  await assert.rejects(()=>act('move'));
  assert.deepEqual(moves,[]);
  await start(); await settle();
  assert.equal(read().job.error,'retry me');
  assert.deepEqual(moves,['s_a']);
  let release;
  during=()=>new Promise(resolve=>{release=resolve;});
  await start();
  await assert.rejects(start);
  await act('pause'); release(); await settle();
  assert.deepEqual(moves,['s_a','s_a']);
  assert.equal(read().pending,1);
  during=null;
  await start(); await settle();
  assert.deepEqual(moves,['s_a','s_a','s_b']);
  assert.equal(read().placed,false);
  const review={data:true,runtime:true,workflow:true,rollback:true,evidence:'Verified offline'};
  tamper=true; await assert.rejects(()=>act('verify',review)); tamper=false;
  await assert.rejects(()=>act('verify',{...review,rollback:false}));
  const result=await act('verify',review);
  assert(result.placed);
  assert.equal(setup().read(id,device).review.evidence,review.evidence);
  add('s_c');
  assert.equal(read().review,undefined);
  store.updateSession('s_c',{execution_node:'other'});
  await assert.rejects(start);
  console.log('host_migration.test ok');
} finally {
  db.close();
  await rm(root,{recursive:true,force:true});
}
