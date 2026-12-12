#!/usr/bin/env node
// Input: a trusted read-only project export on stdin, with its independently obtained
// uncompressed tar SHA-256, entry count and regular bytes. Never extracts into a live checkout.
import { restoreLocalProject } from '../src/local_project_restore.js';
const [source,storageId,archivePath,sha256,count,size] = process.argv.slice(2);
if (!size || !count) throw Error('Usage: restore-local-project.mjs SOURCE VOLUME_ID ARCHIVE_PATH TAR_SHA256 ENTRY_COUNT BYTES < trusted-project.tar');
console.log(JSON.stringify(await restoreLocalProject(source,{storageId,archivePath,sha256,entries:Number(count),bytes:Number(size)},process.stdin)));
