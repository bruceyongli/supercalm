// Optional read-only enrichment for a single already verified ChatGPT link.
// The desktop app can evict pages or change formats at any time.
import { DatabaseSync } from 'node:sqlite';
import { open, readdir, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompress } from 'node:zlib';
import { promisify } from 'node:util';

const decompress=promisify(brotliDecompress);
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const start=Buffer.from('305c72a71b6dfbfc','hex'),end=Buffer.from('d8410d97456ffaf4','hex');
const timestamp=s=>typeof s==='number' && s>0 && s<Date.now()/1000+86400?Math.round(s*1000):0;

function visible(m) {
  const role=m?.author?.role, meta=m?.metadata;
  if(!uuid.test(m?.id) || !timestamp(m.create_time) || !meta || meta.is_visually_hidden_from_conversation ||
    m.author.name!=null || m.recipient!=='all' || m.status!=='finished_successfully' ||
    !Array.isArray(m.content?.parts))return;
  let kind;
  if(role==='user' && m.channel==null && ['text','multimodal_text'].includes(m.content.content_type))kind='user';
  if(role==='assistant' && m.content.content_type==='text' && meta.can_save===true){
    if(m.channel==='final')kind='reply';
    if(m.channel==='commentary' && meta.open_thread_summary===true && meta.is_thinking_preamble_message===true)kind='progress';
  }
  if(!kind)return;
  let text=m.content.parts.filter(s=>typeof s==='string').join('\n').trim();
  if(!text || text.length>200000)return;
  if(kind==='progress' && text.startsWith('::')){
    const title=/^::browser-complete\{title="([^"]+)"\}$/.exec(text)?.[1];
    if(!title)return;
    text=title;kind='browser';
  }
  return {key:m.id,at:timestamp(m.create_time),kind,text};
}

// Chromium simple cache v5. Read only the fixed header and request key until
// the exact origin, conversation ID and messages route have matched. Never
// follow URLs or return response headers, raw metadata, tool or system records.
async function page(path,id,budget){
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    if(!stat.isFile() || stat.size<64 || stat.size>4000000)return;
    const header=Buffer.alloc(24);
    if((await file.read(header)).bytesRead!==24 || !header.subarray(0,8).equals(start) || header.readUInt32LE(8)!==5)return;
    const length=header.readUInt32LE(12);
    if(!length || length>8192)return;
    const key=Buffer.alloc(length);
    if((await file.read(key)).bytesRead!==length)return;
    const url=key.toString().split(' ').at(-1).split('?')[0];
    const target='https://chatgpt.com/backend-api/conversations/'+id;
    if(url!==target && url!==target+'/messages')return;
    if((budget.bytes-=stat.size)<0)return;
    const raw=Buffer.alloc(stat.size-24-length);
    if((await file.read(raw)).bytesRead!==raw.length)return;
    const size=raw.indexOf(end);
    if(size<=0)return;
    const body=raw.subarray(0,size);
    const data=JSON.parse(body[0]===123?body:await decompress(body,{maxOutputLength:8000000}));
    if((url===target || data.conversation_id!=null) && data.conversation_id!==id)return;
    if(!Array.isArray(data.messages) || !data.page_info || data.is_temporary_chat || data.is_do_not_remember)return;
    return data.messages.map(visible).filter(Boolean);
  }finally{await file.close();}
}

export async function chatHistory(id,previous,home=homedir()){
  if(!uuid.test(id))return;
  const path=join(home,'.codex/sqlite/codex.db');
  if(await realpath(path)!==path)return;
  const db=new DatabaseSync(path,{readOnly:true,timeout:100});
  let rows;
  try{
    db.exec('PRAGMA trusted_schema=OFF');
    rows=db.prepare(`SELECT display_title,source_created_at,source_updated_at,project_id
      FROM local_thread_catalog WHERE thread_id=? AND source_kind='chatgpt'
      AND missing_candidate=0 LIMIT 2`).all(id);
  }finally{db.close();}
  if(rows.length!==1)return;
  const row=rows[0],created=timestamp(row.source_created_at),updated=timestamp(row.source_updated_at);
  if(!created || !updated)return;
  if(previous===updated)return {unchanged:true};
  const catalog={title:row.display_title.slice(0,400),created,updated,project:row.project_id?.slice(0,200)};
  const dir=join(home,'Library/Caches/Codex/Default/Cache/Cache_Data');
  const events=new Map(),budget={bytes:32000000};
  let pages=0,remaining=4000000;
  if(await realpath(dir).catch(()=>null)===dir){
    const files=(await readdir(dir)).filter(f=>/^[a-f0-9]{16}_0$/.test(f)).slice(0,5000);
    for(const file of files){
      const items=await page(join(dir,file),id,budget).catch(()=>null);
      if(!items)continue;
      pages++;
      for(const item of items){
        if(events.has(item.key) || !item.at || item.at<created-60000)continue;
        if((remaining-=Buffer.byteLength(item.text))<0 || events.size>=5000)break;
        events.set(item.key,item);
      }
      if(remaining<0 || budget.bytes<=0 || events.size>=5000)break;
    }
  }
  return {catalog,pages,events:[...events.values()]};
}
