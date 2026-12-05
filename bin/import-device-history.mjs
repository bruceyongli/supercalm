#!/usr/bin/env node
// Import a complete decompressed native JSONL from stdin using its independently
// measured SHA-256. No session/database writes, switches, or archive deletion.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { open, link, unlink, statfs } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { DB_PATH } from '../src/config.js';
import { deviceDir,deviceSid } from '../src/device_files.js';
import { nativeBinding,exclusiveBinding } from '../src/device_history.js';
import { remoteSession } from '../src/execution_identity.js';
const [sid,uuid,expected]=process.argv.slice(2);
deviceSid(sid);
if(!/^[a-f0-9]{64}$/.test(expected||''))throw Error('Expected SHA-256 is required');
const db=new DatabaseSync(DB_PATH,{readOnly:true});
function owner() {
  const s=db.prepare('SELECT * FROM sessions WHERE id=?').get(sid);
  if(!s || remoteSession(s) || nativeBinding(s)!==uuid || !exclusiveBinding(db,s))throw Error('Unproven or shared native conversation identity');
  return s;
}
const s=owner(),dir=await deviceDir(['recovered-native',sid]),tmp=join(dir,'.'+randomUUID()+'.partial'),out=join(dir,uuid+'.jsonl');
let f;const hash=createHash('sha256');let bytes=0,checkAt=0;
try {
  f=await open(tmp,'wx',0o600);
  for await(const data of process.stdin){
    if(bytes>=checkAt){const fs=await statfs(dir);if(fs.bavail*fs.bsize < 15*1024**3+64*1024**2)throw Error('Preserving local disk headroom');checkAt=bytes+64*1024**2;}
    bytes+=data.length;hash.update(data);await f.writeFile(data);
  }
  if(!bytes||hash.digest('hex')!==expected)throw Error('Incomplete or changed source');
  const prefix=Buffer.alloc(Math.min(bytes,4*1024**2));await f.close();f=await open(tmp,'r+');
  const {bytesRead}=await f.read(prefix,0,prefix.length,0);
  const lines=prefix.toString('utf8',0,bytesRead).split('\n');if(bytesRead<bytes)lines.pop();
  let proven=false;
  for(const l of lines){if(!l.trim())continue;const row=JSON.parse(l);if(s.tool==='codex'){
    proven=row.type==='session_meta'&&row.payload?.id===uuid;break;
  }else if(row.sessionId && ['user','assistant'].includes(row.type)){proven=row.sessionId===uuid;break;}}
  if(!proven)throw Error('Native file contents do not establish the bound identity');
  await f.sync();await f.close();f=null;owner();
  try{await link(tmp,out);}catch(e){if(e.code!=='EEXIST')throw e;
    const {deviceHistory}=await import('../src/device_history.js');if(await deviceHistory(db,s)!==out)throw Error('Unsafe destination');
    const h=createHash('sha256');for await(const b of createReadStream(out))h.update(b);if(h.digest('hex')!==expected)throw Error('A different local copy already exists');
  }
  console.log(JSON.stringify({session:sid,bytes,sha256:expected}));
}finally{await f?.close();await unlink(tmp).catch(()=>{});db.close();}
