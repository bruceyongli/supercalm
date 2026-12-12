import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, lstat, symlink, readlink, realpath, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
const root = await realpath(await mkdtemp(join(tmpdir(),'local-project-')));
process.env.AIOS_DATA = root;
const { restoreLocalProject } = await import('../src/local_project_restore.js');
const { reconnectForResume } = await import('../src/storage_reconnect.js');
const { effectiveMountConfig, liveStorageStatus } = await import('../src/live_storage.js');
try {
  const parent = join(root,'user'), source = join(parent,'sample'), mount = join(root,'storage','volume'), target = join(mount,'bb1/projects/sample');
  const c = {version:1,id:'fixture',mount,statusFile:join(root,'status.json'),journalRoot:join(root,'journal'),mappings:[{source,target,active:true}],newRoots:[]};
  for(const path of [parent,mount,c.journalRoot,join(root,'tree')]) await mkdir(path,{recursive:true});
  const file = join(root,'config.json');
  await writeFile(join(root,'storage-settings.json'),JSON.stringify({version:1,defaultDevice:'local'}));
  assert.equal(effectiveMountConfig(c).mountPolicy,'manual');
  assert.equal(effectiveMountConfig({...c,retainDuringMigration:true}).mountPolicy,undefined);
  assert.equal(await reconnectForResume(effectiveMountConfig(c)),false);
  if(process.platform === 'darwin') {
    await writeFile(file,JSON.stringify(c));
    await writeFile(c.statusFile+'.reconnect','old automatic request');
    execFileSync(process.execPath,['bin/storage-mount-watch.mjs',file,'--once']);
    assert.equal(liveStorageStatus(effectiveMountConfig(c)).standby,true);
    assert.equal(liveStorageStatus(effectiveMountConfig(c)).error,null);
    await writeFile(file,JSON.stringify({...c,mountPolicy:'manual'})); await symlink(target,source);
    await writeFile(join(root,'tree','untracked.txt'),'uncommitted work');
    const tar = execFileSync('/usr/bin/tar',['-cf','-','-C',root,'tree']);
    const p = {storageId:c.id,archivePath:'/bb1/projects/sample',sha256:createHash('sha256').update(tar).digest('hex'),entries:2,bytes:16};
    const run = (proof,opts={})=>restoreLocalProject(source,proof,Readable.from([tar]),{file,parent,reserve:0,...opts});
    await assert.rejects(run({...p,archivePath:'/bb1/projects/other'}),/does not match/);
    await assert.rejects(run(p,{reserve:Number.MAX_SAFE_INTEGER}),/reserve/);
    await assert.rejects(run({...p,sha256:'0'.repeat(64)}),/checksum/);
    assert.equal(await readlink(source),target);
    const result = await run(p);
    assert((await lstat(source)).isDirectory()); assert.equal(await readFile(join(source,'untracked.txt'),'utf8'),'uncommitted work');
    assert.deepEqual(await run(p),result);
    const done = JSON.parse(await readFile(file,'utf8')); assert.equal(done.mappings.length,0); assert.equal(done.localProjectArchives[0].target,target);
  }
  console.log('local project restore: preferences, standby, reserve, checksum, identity, original retention, idempotency passed');
} finally {await rm(root,{recursive:true,force:true});}
