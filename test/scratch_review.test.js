import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, lstat, realpath, open, symlink, rename, rm, link } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

const base = await realpath(await mkdtemp(join(tmpdir(), 'review-')));
process.env.AIOS_DATA = join(base, 'data.noindex');
const { createScratchReview, scratchReview } = await import('../src/scratch_review.js');
const store = await import('../src/store.js');
const { prepareSessionStorage } = await import('../src/session_storage.js');
const id = 's_review';
const exists = file => lstat(file).then(() => true, e => { if (e.code !== 'ENOENT') throw e; return false; });
const wait = async review => {
  for (let i=0; i<500; i++) {
    const s = review.state(id);
    if (s.state === 'failed') throw Error(s.error);
    if (!['scanning','cleaning'].includes(s.state)) return s;
    await delay(30);
  }
  throw Error('Timed out');
};
let held;
try {
  store.createSession({ id, project_id: null, tool: 'codex', tmux: 'review', status: 'working' });
  const { tmp, artifacts } = await prepareSessionStorage(id);
  const put = async (path, name) => {
    const full = join(path,name);
    await mkdir(join(full,'..'), {recursive:true});
    await writeFile(full, 'QA');
    return full;
  };
  const profile = async name => {
    const path = join(tmp,name);
    for (const file of ['Local State','Last Version','Default/Preferences','Default/IndexedDB/state','Default/Cache/data','Default/Code Cache/js/chunk']) await put(path,file);
    return path;
  };
  const one = await profile('accept/a/profile'), two = await profile('accept/b/profile');
  const busy = await profile('open.chrome'), changed = await profile('changed.chrome');
  const redirect = await profile('swap/profile');
  const evidence = await put(artifacts,'test-results/video.webm');
  held = await open(join(busy,'Default/IndexedDB/state'));
  await profile('jobs/j_owned/profile');
  await profile('keep/profile'); await put(tmp,'keep/.aios-keep');
  await profile('repo/profile'); await put(tmp,'repo/.git/HEAD');
  const linked = await profile('linked');
  await symlink(artifacts, join(linked,'link'));
  const shared = await profile('hard');
  await link(evidence, join(shared,'other'));
  await symlink(artifacts, join(tmp,'outside'));
  const output = await put(tmp,'release/dist/main.js');
  const recording = await put(tmp,'qa/test-results/video.webm');
  const cache = await put(tmp,'qa/.next/cache/file');
  const keepVideo = await put(tmp,'video.webm');
  await delay(1500); // Allow short-lived OS file indexers to close the newly written fixtures.
  scratchReview.scan(id);
  const fresh = await wait(scratchReview);
  assert.equal(fresh.handles, true);
  assert(fresh.rows.length >= 7);
  assert(fresh.rows.every(r => r.reason), 'production retention protects recent items');
  const review = createScratchReview({age:0});
  assert.equal(review.scan(id).state,'scanning');
  const plan = await wait(review);

  const row = name => plan.rows.find(r => r.path === name);
  assert.equal(row('open.chrome').reason,'busy');
  assert.equal(row('hard').reason,'protected');
  assert.equal(row('linked').reason,'protected');
  assert(!row('keep/profile') && !row('jobs/j_owned/profile') && !row('repo/profile'));
  assert(row('accept/a/profile').cache > 0);
  const selection = plan.rows.filter(r => !r.reason).map(r => ({ index:r.index,mode:r.path==='accept/a/profile'?'cache':r.kind }));
  const request = {selection, plan:plan.id, confirm:true, includeState:true};
  const clean = patch => review.cleanup(id,{...request,...patch});
  assert.throws(()=>clean({confirm:false}));
  assert.throws(()=>clean({includeState:false}));
  assert.throws(()=>clean({plan:'expired'}));
  assert.throws(()=>clean({selection:[{index:row('open.chrome').index,mode:'profile'}]}));
  assert.throws(()=>clean({selection:[{index:-1,mode:'profile',path:artifacts}]}));
  assert.throws(()=>clean({selection:[...selection,...selection]}));
  await writeFile(join(changed,'Default/IndexedDB/state'), 'changed!');
  await rename(join(tmp,'swap'),join(tmp,'moved'));
  await symlink(join(tmp,'moved'),join(tmp,'swap'));
  assert.equal(clean({}).state,'cleaning');
  const receipt = await wait(review);
  assert.equal(receipt.removed,4,JSON.stringify(receipt));
  assert.equal(receipt.skipped.length,2);
  assert(await exists(join(one,'Default/IndexedDB/state')));
  for(const path of [two,join(one,'Default/Cache'),join(one,'Default/Code Cache'),cache,recording]) assert(!await exists(path),path);
  for(const path of [busy,changed,redirect,evidence,output,keepVideo,shared,linked]) assert(await exists(path),path);
  await put(tmp,'qa/.next/cache/file');
  assert.deepEqual(clean({}),receipt);
  assert(await exists(cache));
  assert.equal(store.getSession(id).status,'working');
  const scheduled = createScratchReview({autoAge:0, sample:async () => ({level:'healthy'})});
  const next = await profile('later/profile');
  await assert.rejects(scheduled.setPolicy(id, {enabled:true}));
  assert.equal(scheduled.state(id).auto.enabled,false);
  await scheduled.setPolicy(id,{enabled:true,confirm:true});
  await scheduled.sweep();
  assert(await exists(join(next,'Default/Cache')), 'working sessions skipped');
  store.updateSession(id,{status:'waiting'});
  await delay(1200);
  await scheduled.sweep();
  assert(await exists(join(next,'Default/IndexedDB/state')));
  assert(await exists(cache), 'no automatic build cleanup');
  assert(!await exists(join(next,'Default/Cache')));
  assert(scheduled.state(id).auto.last.removed>0);
  await scheduled.setPolicy(id,{enabled:false});
  assert.equal(scheduled.state(id).auto.enabled,false);
  const temp = await profile('quick/profile');
  const testVideo = await put(tmp,'qa/test-results/video.webm');
  // An unrelated failed job must not block clearing a sibling cache or
  // allow the quick operation to touch the job's retained profile.
  const jobId = 'j_00000000-0000-0000-0000-000000000001';
  const jobPath = join(tmp,'jobs',jobId);
  await rename(join(tmp,'jobs/j_owned'), jobPath);
  const records = join(process.env.AIOS_DATA,'scratch-jobs');
  await mkdir(records,{recursive:true});
  await writeFile(join(records,jobId+'.json'), JSON.stringify({id:jobId,sessionId:id,path:jobPath,exitCode:1,expiresAt:Date.now()+86400000}));
  const quick = createScratchReview({age:0});
  await delay(1800);
  assert.throws(() => quick.quick(id, {confirm:false}));
  // A read-only scan with a forged flag must never remove files.
  quick.scan(id,{confirm:true,quick:true});
  const freshQuick = await wait(quick);
  assert.equal(freshQuick.rows.find(r=>r.path==='quick/profile').reason,'');
  assert(await exists(cache));
  const clear = () => quick.quick(id,{confirm:true,includeState:true,selection:[{mode:'profile'}]});
  const { withDiskSlot } = await import('../src/disk_storage.js');
  await withDiskSlot(() => withDiskSlot(async () => {
    const started = clear();
    assert.equal(started.state,'cleaning');
    assert.equal(started.quick,true);
    assert.equal(clear().id,started.id);
  }));
  const result = await wait(quick);
  assert.equal(result.quick,true);
  assert(result.removed > 0);
  for (const path of [testVideo,join(temp,'Default/IndexedDB/state'),join(busy,'Default/Cache'),evidence,
    join(jobPath,'profile/Default/Cache'),join(tmp,'keep/profile/Default/Cache')]) assert(await exists(path),path);
  assert(!await exists(join(temp,'Default/Cache')));
  assert(!await exists(cache));
  await put(tmp,'qa/.next/cache/file');
  assert.equal(clear().state,'scanning');
  assert.equal((await wait(quick)).state,'done');
  assert(!await exists(cache));
  console.log('PASS live scratch review, isolation, consent, changed and busy data, cache-only mode, receipt replay');
} finally {
  await held?.close();
  store.db.close();
  await rm(base,{recursive:true,force:true});
}
