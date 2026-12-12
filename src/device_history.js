// A verified local COPY of a bound native transcript is historical evidence,
// never an instruction to launch a new CLI or to overwrite the live transcript.
import { lstat, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { deviceDir } from './device_files.js';
import { remoteSession } from './execution_identity.js';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function nativeBinding(s) {
  const id=s?.tool==='codex'?s.codex_uuid:s?.tool==='claude'&&s.claude_transcript?basename(s.claude_transcript,'.jsonl'):null;
  return typeof id==='string' && uuid.test(id)?id:null;
}
export function exclusiveBinding(db,s) {
  const id=nativeBinding(s);
  if(!id)return false;
  const codex = s.tool === 'codex';
  const column = codex ? 'codex_uuid' : 'claude_transcript';
  const match = codex ? '= ?' : 'LIKE ?';
  const value = codex ? id : '%/'+id+'.jsonl';
  return !db.prepare(`SELECT 1 FROM sessions WHERE id<>? AND tool=? AND
    (${column} ${match} OR json_extract(local_resume,'$.original.${column}') ${match}) LIMIT 1`)
    .get(s.id,s.tool,value,value);
}
export async function deviceHistory(db,s) {
  const id=nativeBinding(s);
  if(!id||remoteSession(s))return null;
  try {
    const dir=await deviceDir(['recovered-native',s.id],false);
    const path=join(dir,id+'.jsonl'),f=await lstat(path);
    return f.isFile() && f.size>0 && f.dev===(await stat(dir)).dev && exclusiveBinding(db,s)?path:null;
  } catch {return null;}
}
