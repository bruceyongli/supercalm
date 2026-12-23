import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrapPins, createRollout, readRollout } from '../src/tool_rollout.js';
import { workerTools, runningTools, readVersion, validateTarget } from '../src/execution_tools.js';

const root = await realpath(await mkdtemp(join(tmpdir(),'tool-rollout-')));
try {
  const legacy = { id:'s_adopted',tool:'claude',tmux:'old-pane',execution_node:null,status:'waiting' };
  assert.deepEqual(await runningTools([legacy,{...legacy,execution_node:'remote-fixture'},
    {...legacy,execution_dormant:1},{...legacy,status:'exited'}],'/usr/bin/false'),
    [{id:'s_adopted',tool:'claude',version:null}], 'include legacy local sessions even when the version is unknown');
  const nodes=[{id:'alpha',online:true},{id:'beta',online:false},{id:'gamma',online:true}];
  const file=join(root,'queue.json'), calls=[];
  let active=0, peak=0, fail=true;
  const options={file,devices:()=>nodes,install:async(id,tool,version)=>{
    calls.push([id,tool,version]); peak=Math.max(++active,peak);
    await new Promise(resolve=>setTimeout(resolve,10)); active--;
    if (id==='alpha' && fail) throw Error('private detail');
    return {current:version};
  }};
  let queue=createRollout(options);
  for (const bad of ['latest','--force','0.1.0;echo','1.2.3-beta',{},null]) assert.throws(()=>validateTarget('codex',bad));
  for (const bad of ['__proto__','constructor','node','agy']) assert.throws(()=>queue.enqueue('*',bad,'1.0.0'));
  assert.throws(()=>queue.enqueue('absent','claude','1.0.0'));
  queue.enqueue('*','codex','0.180.0');
  await Promise.all([queue.tick(),queue.tick()]);
  assert.equal(peak,1);
  assert.deepEqual(queue.snapshot().jobs.map(j=>j.phase),['failed','offline','verified']);
  assert.ok(!JSON.stringify(queue.snapshot()).includes('private detail'));
  assert.deepEqual(bootstrapPins(readRollout(file).targets),{codex:'0.180.0'});
  queue=createRollout(options);
  fail=false; nodes[1].online=true;
  await queue.tick();
  assert.deepEqual(calls.at(-1),['beta','codex','0.180.0']);
  assert.equal(calls.length,3);
  queue.enqueue('alpha','codex','0.181.0');
  queue.enqueue('alpha','codex','0.181.0');
  await queue.tick();
  assert.equal(calls.length,4);
  assert.equal(queue.snapshot().targets.codex,'0.180.0','individual update leaves future device pin unchanged');

  const bin=join(root,'runtime/cli/node_modules/.bin'), filePath=join(bin,'codex');
  await mkdir(bin,{recursive:true});
  const node=join(root,'runtime/node');
  await writeFile(node,'fixture');
  const fake=async(path,v)=>writeFile(path,'#!/bin/sh\necho "codex-cli '+v+'"\n',{mode:0o755});
  const old=join(root,'runtime/previous');
  await fake(old,'0.9.0'); await symlink(old,filePath);
  const config={node,root,path:bin+':/usr/bin:/bin',install:async({dir,tool,version})=>{
    assert.equal(await readlink(filePath),old,'entry stays intact while npm is busy');
    const path=join(dir,'node_modules/.bin');
    await mkdir(path,{recursive:true});
    await fake(join(path,tool),version);
  }};
  const broken=workerTools({...config,probe:async(path,env)=>{
    if(path===filePath && await readlink(path)!==old) throw Error('post-switch failure');
    return readVersion(path,env);
  }});
  await assert.rejects(broken.update('codex','0.10.0'),{code:'tool-install'});
  assert.equal(await readlink(filePath),old);
  const w=workerTools(config);
  assert.deepEqual(await w.update('codex','0.10.0'),{from:'0.9.0',current:'0.10.0',changed:true});
  assert.equal(await readVersion(old,process.env),'0.9.0','original executable is still available');
  assert.equal((await w.update('codex','0.9.0')).changed,false,'no downgrade');
  assert.equal((await w.update('codex','0.10.0')).changed,false,'idempotent after restart');
  assert.equal(await w.current('codex'),'0.10.0');
  console.log('PASS: pinned upgrades, offline recovery, isolated failures, atomic switch and rollback');
} finally { await rm(root,{recursive:true,force:true}); }
