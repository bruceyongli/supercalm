// Reads use a verified project index. Writes only create fresh upload folders.
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { issue, directory } from './access.js';
import { key } from './view.js';

const safe=name=>typeof name==='string' && /^[^. /\\:\x00-\x1f][^/\\:\x00-\x1f]*$/u.test(name) &&
  !/[ ]$/.test(name) && Buffer.byteLength(name)<=255;
const limit=128*1024**2;
const changed=()=>issue('Project file changed. Refresh the folder before downloading.');
const owned=s=>s.uid===process.getuid() && !s.isSymbolicLink();
async function checkFolder(path) {
  const s=await lstat(path);
  if(!s.isDirectory() || !owned(s) || await realpath(path)!==path)throw issue('Use a regular project folder on this Mac.');
}
export function uploadBytes({name,data}) {
  if(!safe(name) || /[\u2028\u2029\u202a-\u202e]/u.test(name) || typeof data!=='string' ||
      !data.length || data.length>13981016)throw issue('Choose a regular file up to 10 MB.',400);
  const bytes=Buffer.from(data,'base64');
  if(bytes.length>10*1024**2 || bytes.toString('base64')!==data)throw issue('Invalid attachment.',400);
  return bytes;
}

// Only the execution Mac chooses the destination. Never follow a caller path,
// replace a project file, or write a project supplied by the browser.
export async function uploadFile(body,links,base=join(homedir(),'Documents','ChatGPT'),local=directory) {
  const link=links?.find(l=>l.id===body.id && l.handle===body.handle && l.handle && l.seen && !l.parked);
  if(!link)throw issue('Reconnect this conversation before attaching files.',403);
  const bytes=uploadBytes(body);
  let root=local;
  try {
    if(safe(link.project)){
      const project=join(base,link.project.normalize('NFC'));
      try {await checkFolder(project);root=project;}
      catch(e){if(e.code!=='ENOENT')throw e;}
    }
    await checkFolder(root);
    const uploads=join(root,'Supercalm uploads');
    await mkdir(uploads,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    await checkFolder(uploads);
    const folder=await mkdtemp(join(uploads,'file-'));
    await checkFolder(folder);
    const path=join(folder,body.name);
    await writeFile(path,bytes,{flag:'wx',mode:0o600});
    return {upload:{path,name:body.name,size:bytes.length}};
  } catch(e) {
    if(e.code==='desktop-chatgpt')throw e;
    throw issue('Cannot save this attachment. Check folder access and free space on the Mac.');
  }
}
function entry(project,path,s) {
  if(!owned(s) || !s.isFile() || s.nlink!==1)return;
  return {path,size:s.size,modified:s.mtimeMs,downloadable:s.size>0 && s.size<=limit,
    token:key([project,path,s.dev,s.ino,s.size,s.ctimeMs,s.mtimeMs])};
}
async function indexFolder(root,project) {
  const files=[];
  let visited=0,partial=false,bytes=0;
  async function walk(folder,relative,depth) {
    if(depth>32){partial=true;return;}
    await checkFolder(folder);
    const dir=await opendir(folder);
    for await(const row of dir){
      if(++visited>100000 || bytes>24*1024**2){partial=true;return;}
      if(!safe(row.name) || row.isSymbolicLink())continue;
      const path=join(folder,row.name), rel=join(relative,row.name);
      if(Buffer.byteLength(rel)>1024){partial=true;continue;}
      try {
        if(row.isDirectory())await walk(path,rel,depth+1);
        else if(row.isFile()){
          const item=entry(project,rel,await lstat(path));
          if(item){files.push(item);bytes+=Buffer.byteLength(rel)+160;}
        }
      } catch {partial=true;}
    }
  }
  await walk(root,'',0);
  const order=new Intl.Collator(undefined,{numeric:true});
  files.sort((a,b)=>Number(a.path.includes('/'))-Number(b.path.includes('/')) || order.compare(a.path,b.path));
  return {projectIndex:{project,files,partial,checkedAt:Date.now()}};
}
async function download(root,project,item) {
  if(typeof item?.path!=='string' || !item.path.split('/').every(safe))throw changed();
  const path=join(root,item.path);
  if(await realpath(path)!==path)throw changed();
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=await fd.stat();
    const match=entry(project,item.path,stat);
    if(!match?.downloadable || match.token!==item.token || await realpath(path)!==path)throw changed();
    const bytes=Buffer.alloc(stat.size);
    let offset=0;
    while(offset<bytes.length){
      const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead)throw changed();
      offset+=bytesRead;
    }
    if(entry(project,item.path,await fd.stat())?.token!==item.token)throw changed();
    return {name:item.path.split('/').at(-1),bytes};
  } finally {await fd.close();}
}
export async function projectFolder(body,links,base=join(homedir(),'Documents','ChatGPT')) {
  const link=links?.find(l=>l.id===body.id && l.handle===body.handle && l.handle && l.seen);
  const project=link?.project;
  if(!safe(project) || project!==body.project)throw issue('Check the linked ChatGPT project.',403);
  const root=join(base,project.normalize('NFC'));
  try {
    if(body.action==='projectFiles')return await indexFolder(root,project);
    if(body.action!=='projectFile')throw changed();
    await checkFolder(root);
    return await download(root,project,body.entry);
  } catch(e) {
    if(e.code==='desktop-chatgpt')throw e;
    if(['EACCES','EPERM'].includes(e.code))throw issue('Allow Documents access on the selected Mac in Privacy & Security → Files and Folders.',403);
    if(e.code==='ENOENT')throw issue('Folder or file not found. Check Documents/ChatGPT on the selected Mac.',404);
    throw issue('Cannot read this project folder. Check the Mac and try again.');
  }
}
