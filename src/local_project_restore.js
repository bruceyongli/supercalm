// Inverse of a project cutover: accept an independently verified offline export, never
// synthesize an empty checkout. The original archive remains intact and registered as cold.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, lstat, stat, statfs, readFile, readlink, rm, open } from 'node:fs/promises';
import { join, dirname, basename, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { liveStorageConfigFile, validateLiveStorage } from './live_storage.js';
import { withStorageConfigLock } from './storage_provision.js';
import { durableJson } from './storage_migration.js';

const exec = promisify(execFile), GiB = 1024 ** 3;
const missing = e => { if (e.code !== 'ENOENT') throw e; return null; };
const read = async p => JSON.parse(await readFile(p, 'utf8'));
const ident = s => s.dev + ':' + s.ino;
const free = async p => { const s = await statfs(p); return s.bavail * s.bsize; };
const flushDir = async p => { const f = await open(p, 'r'); try { await f.sync(); } finally { await f.close(); } };
const swap = async (a,b) => exec('/usr/bin/python3',['-c',
  'import os, sys, ctypes\nc=ctypes.CDLL(None,use_errno=True)\nif c.renamex_np(os.fsencode(sys.argv[1]),os.fsencode(sys.argv[2]),2): raise OSError(ctypes.get_errno(), "atomic directory exchange failed")',a,b]);

export async function restoreLocalProject(source, proof, stream, { file = liveStorageConfigFile(),
  parent = homedir(), reserve = 15 * GiB } = {}) {
  if (process.platform !== 'darwin' || !file || dirname(source) !== parent || resolve(source) !== source ||
      !/^[a-z\d][\w.-]*$/i.test(basename(source)) || ['aios','proxy'].includes(basename(source))) throw Error('Not a supported registered project root');
  const config = validateLiveStorage(await read(file));
  if (!proof || !/^[a-f0-9]{64}$/.test(proof.sha256) || proof.storageId !== config.id ||
      !Number.isSafeInteger(proof.entries) || proof.entries < 1 || !Number.isSafeInteger(proof.bytes) || proof.bytes < 0) throw Error('Missing original storage identity or inventory');
  if (await realpath(parent) !== parent || await realpath(config.journalRoot) !== config.journalRoot ||
      (await stat(parent)).dev !== (await stat(config.journalRoot)).dev) throw Error('The restore journal must be on the local project volume');
  const key = createHash('sha256').update(source).digest('hex');
  const receipt = join(config.journalRoot,'local-project-'+key+'.json');
  return withStorageConfigLock(config, async () => {
    const active = validateLiveStorage(await read(file)), entry = active.mappings.find(e => e.source === source);
    if (active.id !== config.id || active.mount !== config.mount || active.journalRoot !== config.journalRoot ||
        active.retainDuringMigration || active.mountPolicy !== 'manual' || active.newRoots?.length) throw Error('Select local storage and finish any active migration first');
    const old = await read(receipt).catch(missing);
    const record = active.localProjectArchives?.find(e => e.source === source);
    if (!entry && old && record?.sha256 === proof.sha256 && old.sha256 === proof.sha256 && old.identity === ident(await lstat(source))) return record;
    if (!entry?.active || !entry.target.includes('/projects/') || basename(entry.target) !== basename(source) ||
        proof.archivePath !== '/' + relative(active.mount,entry.target) ||
        active.mappings.some(e => e !== entry && (source.startsWith(e.source+'/') || e.source.startsWith(source+'/')))) throw Error('Export does not match a unique registered project');
    const offline = async () => {
      if ((await stat(active.mount)).dev !== (await stat(dirname(active.mount))).dev || await lstat(entry.target).catch(missing)) throw Error('Original storage is online or locally shadowed; quiesce it before restoring');
    };
    await offline();
    const alias = async p => (await lstat(p)).isSymbolicLink() && resolve(dirname(p),await readlink(p)) === entry.target;
    let j = old;
    if (j && (j.source !== source || j.target !== entry.target || j.storageId !== active.id || j.sha256 !== proof.sha256 ||
        dirname(j.stage) !== active.journalRoot || !basename(j.stage).startsWith('local-tree-'))) throw Error('Another restore receipt owns this path');
    if (!j) {
      if (!await alias(source)) throw Error('Original project alias changed');
      if (await free(parent) < reserve + proof.bytes + proof.entries * 4096) throw Error('Insufficient local disk reserve; project remains on archive');
      const stage = await mkdtemp(join(active.journalRoot,'local-tree-'));
      let recorded = false;
      try {
        const child = spawn('/usr/bin/tar',['-xpf','-','--no-same-owner','-C',stage],{stdio:['pipe','ignore','inherit']});
        const done = new Promise((ok,no) => { child.once('error',no); child.once('close',code => code === 0 ? ok() : no(Error('Incomplete project extraction'))); });
        const hash = createHash('sha256'); let received = 0, nextCheck = 0;
        const meter = new Transform({ transform(chunk, _enc, cb) {
          hash.update(chunk); received += chunk.length;
          if (received < nextCheck) return cb(null,chunk);
          nextCheck = received + 8 * 1024 ** 2;
          free(parent).then(n => n < reserve ? cb(Error('Local reserve reached')) : cb(null,chunk), cb);
        } });
        try { await Promise.all([pipeline(stream,meter,child.stdin),done]); }
        catch (e) { child.kill(); await done.catch(()=>{}); throw e; }
        if (hash.digest('hex') !== proof.sha256) throw Error('Original export checksum mismatch');
        const tree = join(stage,'tree'), st = await lstat(tree);
        if (!st.isDirectory() || await realpath(tree) !== tree || st.dev !== (await stat(parent)).dev) throw Error('Not a local project directory');
        j = { ...proof, source, target:entry.target, stage, identity:ident(st) };
        await durableJson(receipt,j); recorded = true;
      } finally { if (!recorded) await rm(stage,{recursive:true,force:true}); } // only unactivated, newly extracted staging data
    }
    // A crash before OR after the exchange is resumable without a second copy. Never
    // replace a user-created directory, and never unlink the old project or its alias.
    const tree = join(j.stage,'tree');
    await offline();
    if (await alias(source)) {
      const staged = await lstat(tree);
      if (!staged.isDirectory() || ident(staged) !== j.identity) throw Error('Prepared directory identity changed');
      await swap(source,tree);
    }
    if (ident(await lstat(source)) !== j.identity || !await alias(tree)) throw Error('Project exchange identity mismatch; inspection required');
    await flushDir(parent); await flushDir(j.stage);
    const archived = { ...entry, storageId:active.id, sha256:j.sha256, bytes:j.bytes, entries:j.entries, restoredAt:Date.now(), receipt };
    await durableJson(file,{...active,mappings:active.mappings.filter(e=>e!==entry),localProjectArchives:[...(active.localProjectArchives||[]),archived]});
    return archived;
  });
}
