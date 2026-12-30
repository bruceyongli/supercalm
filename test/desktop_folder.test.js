import assert from 'node:assert/strict';
import { realpath, mkdtemp, mkdir, writeFile, symlink, link, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectFolder, uploadFile } from '../src/desktop/project-folder.js';
import { desktopArchive } from '../src/desktop/archive.js';
import { registerDesktop } from '../src/desktop/routes.js';

// macOS may expose the test runner's TMPDIR through a symlink.
const dir=await realpath(await mkdtemp(join(tmpdir(),'project-index-')));
const base=join(dir,'ChatGPT'),root=join(base,'morph');
const device='mac',id=randomUUID(),handle='a'.repeat(32),project='morph';
const body={device,id,handle,project,action:'projectFiles'};
const links=[{id,handle,project,title:'Conversation',seen:1}];
const request=(input={})=>projectFolder({...body,...input},links,base);
const store=desktopArchive(':memory:');
try {
  await assert.rejects(request(),e=>e.status===404);
  await mkdir(root,{recursive:true});
  assert.equal((await request()).projectIndex.files.length,0);
  const alias=join(dir,'alias');
  await symlink(base,alias);
  await assert.rejects(projectFolder(body,links,alias),/regular project folder/);
  await mkdir(join(root,'nested'));
  await writeFile(join(root,'nested','notes.md'),'nested');
  await writeFile(join(root,'notes.md'),'root');
  await writeFile(join(root,'.env'),'hidden');
  await writeFile(join(dir,'outside'),'private');
  await symlink(join(dir,'outside'),join(root,'shortcut'));
  await symlink(dir,join(root,'cycle'));
  await link(join(dir,'outside'),join(root,'hardlink'));
  const {projectIndex}=await request();
  assert.deepEqual(projectIndex.files.map(f=>f.path),['notes.md','nested/notes.md']);
  assert(!JSON.stringify(projectIndex).includes(dir));
  const entry=projectIndex.files[1],action='projectFile';
  assert.equal((await request({action,entry})).bytes.toString(),'nested');
  for(const path of ['../outside','/etc/hosts','.env','shortcut','cycle/outside','hardlink'])
    await assert.rejects(request({action,entry:{...entry,path}}));
  await assert.rejects(request({handle:'wrong'}),e=>e.status===403);
  await assert.rejects(request({id:randomUUID()}),e=>e.status===403);
  await assert.rejects(request({project:'unrelated'}),e=>e.status===403);
  await assert.rejects(projectFolder({...body,project:'../'},[{...links[0],project:'../'}],base));
  store.record({device,action:'read'},{links,session:{id,project,revision:'a',config:{},messages:[],files:[]}});
  assert.equal(store.project(body),null);
  let handler,forwarded=0;
  registerDesktop({node:'local',archive:store,authorize:async()=>{},route:(m,p,fn)=>handler=fn,
    readBody:async req=>Buffer.from(JSON.stringify(req)),resolveDevice:()=>({id:device}),
    json:(res,code,result)=>{res.code=code;res.value=result;},
    forward:async(n,p,{body:b})=>{
      forwarded++;
      if(b.action==='upload')return Response.json({device,...await uploadFile(b,links,base,dir)});
      if(b.action==='projectFile'){
        assert.equal(b.entry.path,entry.path);
        throw Error('avoid download');
      }
      return Response.json({device,...await request(b)});
    }});
  async function call(fields){
    const res={};
    await handler({...body,...fields},res);
    return res;
  }
  assert.equal((await call({})).value.projectIndex.files.length,2);
  assert.equal((await call({savedOnly:true})).value.projectIndex.files.length,2);
  assert.equal((await call({action,file:'unknown'})).code,409);
  assert.equal((await call({project:'other'})).code,403);
  assert.equal(forwarded,1);
  const many=Array.from({length:200},(_,i)=>({...entry,path:'pages/'+i+'.txt'}));
  store.project(body,{...projectIndex,files:[...many,{...entry,path:'nested/node_modules/lib/code.js'}]});
  const page=(await call({savedOnly:true,page:3})).value.projectIndex;
  assert.equal(page.total,201);assert.equal(page.matches,200);assert.equal(page.pages,4);
  assert.equal(page.files.length,50);assert.equal(page.files[0].path,'pages/150.txt');
  assert.equal((await call({savedOnly:true,query:'code.js'})).value.projectIndex.files.length,0);
  assert.equal((await call({savedOnly:true,query:'Code.js',dependencies:true})).value.projectIndex.files.length,1);
  assert.equal(forwarded,1);
  store.project(body,projectIndex);
  const second={...links[0],id:randomUUID(),handle:'b'.repeat(32)};
  store.record({device,action:'read'},{links:[second],session:{id:second.id,project,revision:'b',messages:[],files:[]}});
  const peer={...body,id:second.id,handle:second.handle};
  assert.equal(store.project(peer).files.length,2);
  const file={action:'upload',name:'notes.md',data:Buffer.from('new content').toString('base64')};
  assert.equal((await call({...file,name:'../notes.md'})).code,400);
  assert.equal((await call({...file,handle:'wrong'})).code,403);
  await symlink(dir,join(root,'Supercalm uploads'));
  await assert.rejects(uploadFile({...body,...file},links,base,dir),/regular project folder/);
  await rm(join(root,'Supercalm uploads'));
  const {path}=(await call({...file,project:'elsewhere'})).value.upload;
  assert(path.startsWith(join(root,'Supercalm uploads')+'/file-'));
  assert.equal(await readFile(path,'utf8'),'new content');
  const local=await uploadFile({...body,...file},[{...links[0],project:null}],base,dir);
  assert(local.upload.path.startsWith(join(dir,'Supercalm uploads')+'/file-'));
  assert.notEqual((await call(file)).value.upload.path,path);
  const messages=[{role:'user',text:'Read this\nFiles on this Mac:\n'+path},{role:'assistant',text:path}];
  store.record({...body,action:'read'},{links,session:{id,project,revision:'u',messages,files:[]}});
  const restored=store.directory(device,handle).savedSession.files;
  assert.equal(restored.length,1);
  assert(restored[0].local && restored[0].saved && restored[0].message===0);
  assert.equal(Buffer.concat([...store.file(body,restored[0].slot).bytes]).toString(),'new content');
  assert.equal(store.file(peer,restored[0].slot),undefined);
  await writeFile(join(root,'nested','notes.md'),'changed');
  await assert.rejects(request({action,entry}),/changed/);
  assert.equal(await readFile(join(root,'notes.md'),'utf8'),'root');
  store.record({...body,action:'unlink'},{links:[second]});
  assert.throws(()=>store.project(body));
  assert.equal(store.project(peer).files.length,2);
  store.record({...peer,action:'unlink'},{links:[]});
  store.record({device,action:'read'},{links:[{...second,handle:'c'.repeat(32)}],
    session:{id:second.id,project,revision:'b',messages:[],files:[]}});
  assert.equal(store.project({...peer,handle:'c'.repeat(32)}),null);
  console.log('Project folders · empty, nested, sibling links, offline list, ownership, stale reads and last unlink passed');
} finally {store.close();await rm(dir,{recursive:true,force:true});}
