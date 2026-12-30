// ChatGPT owns these conversations. The local index stores only explicit
// links, recency and replay guards, never message bodies, drafts or credentials.
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { withFileLease } from '../archive_lock.js';
import { issue, native, setup, directory, collectDownload, copiedChatLink } from './access.js';
import { projectFolder, uploadFile } from './project-folder.js';
import { chatId, chatUrl, decode, key } from './view.js';
import { chatHistory } from './chatgpt-cache.js';
import { watchDesktopWork } from './activity.js';

const savedSQL='SELECT 1 FROM connection WHERE id=1 UNION ALL SELECT 1 FROM links WHERE seen IS NOT NULL LIMIT 1';
const listSQL=`SELECT l.id,l.title,l.seen,l.state,l.project,m.handle,m.alias,m.parked
  FROM links l LEFT JOIN managed m ON l.id=m.id ORDER BY l.seen DESC,l.rowid DESC`;
const verified=link=>link.seen && link.handle;

// Listing the sidebar never operates ChatGPT. Read one committed SQLite
// snapshot even while the Mac is waking, scanning history or downloading.
function directorySnapshot(file) {
  if(!existsSync(file))return {registered:false,links:[]};
  const db=new DatabaseSync(file,{readOnly:true,timeout:100});
  try {
    db.exec('BEGIN');
    // Let desktopIndex migrate old or partially initialized databases
    // under the normal exclusive lease before exposing session handles.
    const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('links','managed','connection')").all();
    if(tables.length!==3)return null;
    const rows=db.prepare(listSQL).all();
    if(rows.some(l=>l.seen && !l.handle))return null;
    return {registered:!!db.prepare(savedSQL).get(),links:rows.filter(verified)};
  } finally {db.close();}
}

export function desktopIndex(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS links (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, seen INTEGER, state TEXT, identity TEXT, project TEXT
  );
  CREATE TABLE IF NOT EXISTS managed (
    id TEXT PRIMARY KEY, handle TEXT UNIQUE NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    alias TEXT, parked INTEGER NOT NULL DEFAULT 0, project_key TEXT
  );
  INSERT OR IGNORE INTO managed(id) SELECT id FROM links WHERE seen IS NOT NULL;
  CREATE TABLE IF NOT EXISTS receipts (nonce TEXT PRIMARY KEY, started INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS blank_chat (slot INTEGER PRIMARY KEY CHECK(slot=1), fingerprint TEXT, handle TEXT);
  CREATE TABLE IF NOT EXISTS connection (id INTEGER PRIMARY KEY CHECK(id=1), verified INTEGER NOT NULL);`);
  const register=db.prepare('INSERT OR REPLACE INTO connection VALUES(1,?)');
  const saved=db.prepare(savedSQL);
  const list=db.prepare(listSQL);
  const bindings=db.prepare('SELECT id,identity,project FROM links WHERE identity IS NOT NULL AND title=?');
  const bind=db.prepare('UPDATE links SET identity=?, project=? WHERE id=?');
  const remember=db.prepare('INSERT OR IGNORE INTO links(id,title) VALUES(?,?)');
  const update=db.prepare('UPDATE links SET title=?, seen=?, state=?, project=COALESCE(?,project) WHERE id=?');
  const unchanged=db.prepare('SELECT 1 FROM links WHERE id=? AND title=? AND state=? AND project IS ? AND seen IS NOT NULL');
  const manage=db.prepare('INSERT OR IGNORE INTO managed(id,project_key) VALUES(?,?)');
  const find=db.prepare('SELECT * FROM managed WHERE id=?');
  const rename=db.prepare('UPDATE managed SET alias=? WHERE id=?');
  const park=db.prepare('UPDATE managed SET parked=? WHERE id=?');
  const forget=db.prepare('DELETE FROM managed WHERE id=?');
  const promote=db.prepare('UPDATE managed SET id=? WHERE id=?');
  const remove=db.prepare('DELETE FROM links WHERE id=?');
  const reserve=db.prepare('INSERT OR IGNORE INTO receipts VALUES(?,?)');
  const expire=db.prepare('DELETE FROM receipts WHERE started<?');
  const currentBlank=db.prepare('SELECT handle FROM blank_chat WHERE slot=1 AND fingerprint=?');
  const saveBlank=db.prepare('INSERT OR REPLACE INTO blank_chat VALUES (1,?,?)');
  const dropBlank=db.prepare('DELETE FROM blank_chat WHERE handle=?');
  const clearBlank=db.prepare('DELETE FROM blank_chat WHERE slot=1');
  return {
    list:()=>list.all(),
    register:()=>register.run(Date.now()),
    registered:()=>!!saved.get(),
    link:(id,title)=>remember.run(id,title),
    seen(id,title,state,project,projectKey=null,observing=false) {
      // Polling an unchanged idle chat must not move it ahead of active work.
      if(observing && unchanged.get(id,title,state,project||null))return;
      manage.run(id,projectKey);
      update.run(title,Date.now(),state,project||null,id);
    },
    find:id=>find.get(id),
    rename:(id,title)=>rename.run(title || null,id),
    park:(id,value)=>park.run(value?1:0,id),
    remove(id) {forget.run(id);remove.run(id);dropBlank.run(id);},
    promote(draft,id) {
      // The private URL only exists after the first confirmed user turn.
      // Keep the same workspace link, pin, name and draft scope across that transition.
      db.exec('BEGIN IMMEDIATE');
      try {
        forget.run(id);
        promote.run(id,draft);
        remove.run(draft);
        clearBlank.run();
        db.exec('COMMIT');
      } catch(e) {db.exec('ROLLBACK');throw e;}
    },
    bind:(id,identity,project)=>bind.run(JSON.stringify(identity),project || null,id),
    bindings:title=>bindings.all(title).map(b=>({...b,identity:JSON.parse(b.identity)})),
    blank:fingerprint=>currentBlank.get(fingerprint)?.handle,
    beginBlank:(fingerprint,handle)=>saveBlank.run(fingerprint,handle),
    endBlank:()=>clearBlank.run(),
    claim(nonce) {
      if (typeof nonce!=='string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(nonce))
        throw issue('Provide a unique request ID.',400);
      expire.run(Date.now()-86400000);
      if (!reserve.run(nonce.toLowerCase(),Date.now()).changes)
        throw issue('Already attempted. Refresh and check ChatGPT before sending anything else.');
    },
  };
}
const unique = values => values.length===1 ? values[0] : null;
const invalid = () => issue('Choose a conversation or paste its https://chatgpt.com/c/… URL.',400);
const changed = () => issue('This conversation changed. Refresh to check it before continuing.');
const unconfirmed = () => issue('Delivery unconfirmed. Check the conversation and draft on the Mac before sending again.');
const writable = new Set(['open','new','reply','stop','options','configure','file','dismiss','older','latest','recheck']);
const actions = new Set([...writable,'health','setup','list','link','unlink','read','directory','register','import','rename','park','resume','upload']);
const metadata = ({id,title,project})=>({id,title,...(project?{project}:{})});
const configOf = v => Object.fromEntries(Object.entries(v.settings).filter(([,c])=>c).map(([k,c])=>[k,c.label]));
function revision(v) {
  return key([v.shot.pid,v.active,v.heading?.row.AXDOMIdentifier,v.project?.id,v.title,
    v.messages,v.files.map(f=>[f.id,f.downloadable]),configOf(v),v.value,v.status,!!v.send?.enabled,
    v.items.map(i=>[i.label,i.row.AXValue]),v.powerLevel,v.powerMax,!!v.bottom,v.older]);
}
const turnKey=v=>key([v.shot.pid,v.active,v.messages.filter(m=>m.role==='user')]);
function isBlank(v) {
  return !v.conflict && !v.active && !v.heading && v.composer?.enabled && !v.value && !v.send?.enabled &&
    !v.messages.length && !v.stop;
}
// Two consecutive empty chats in one project look identical in Accessibility.
// Bind an opaque handle to the last explicit New action, never to the project alone.
const blankFingerprint=v=>key([v.shot.pid,v.project?.id || 'home',v.title]);
const matches=(v,id)=>!!id && !v.conflict && (v.active===id ||
  (!v.active && !v.heading && id===v.blank && !v.messages.length));
const validChat = id => typeof id==='string' && (chatId(chatUrl(id))===id || /^draft-[a-f\d]{32}$/.test(id));

// On the unified Mac app the document URL stays app://-/index.html. Bind
// a private link receipt to this exact open title control and user turns.
// Returning to a different view (even a namesake) requires a fresh Open.
function identity(v) {
  return {pid:v.shot.pid,header:v.heading?.row.AXDOMIdentifier,
    turns:v.messages.filter(m=>m.role==='user').map(m=>key(m.text)).slice(-12)};
}
function sameView(a,b) {
  if (a.pid!==b.pid || !a.header || a.header!==b.header || !a.turns.length) return false;
  if (b.turns.some((_,start)=>a.turns.every((hash,i)=>b.turns[start+i]===hash))) return true;
  // Electron often keeps only three user turns. Require an exact one-turn
  // shift with distinct anchors and the same process and title control.
  const retained=a.turns.slice(1);
  return b.turns.length===a.turns.length && new Set(retained).size>=2 &&
    retained.every((hash,i)=>hash===b.turns[i]);
}
function appendedTurn(before,after,text) {
  const turns=v=>v.messages.filter(m=>m.role==='user').map(m=>m.text);
  const old=turns(before),now=turns(after);
  if(!now.length || now.at(-1).trim()!==text.trim())return false;
  if(!old.length)return now.length===1;
  // The old tail must now precede the submitted text. An unchanged
  // transcript with a previous identical message is not a receipt.
  const n=Math.min(old.length,now.length-1);
  return n>0 && key(old)!==key(now) && old.slice(-n).every((s,i)=>s===now[now.length-n-1+i]);
}
function sameHeader(v,next) {
  return !next.conflict && next.desktop && next.title===v.title && next.shot.pid===v.shot.pid &&
    !!v.heading?.row.AXDOMIdentifier && next.heading?.row.AXDOMIdentifier===v.heading.row.AXDOMIdentifier;
}
// A history scan can lose all its message anchors on a virtualized page.
// This only authorizes another link check on the same title control. It
// cannot open a sidebar item or stand in for URL verification.
const headerKey=(v,id)=>v.desktop && v.heading?.row.AXDOMIdentifier
  ?key([id,v.shot.pid,v.title,v.heading.row.AXDOMIdentifier]):null;
// Desktop virtualizes even a previously loaded thread. Its "Loading older
// messages" row can disappear while more turns are still above the viewport.
// An explicit history scan may scroll the verified chat's first heading.
const canProbeEarlier=(v,id)=>!!(v.active===id && headerKey(v,id) && v.first && !v.conflict);
function powerToggle(v) {
  if (!v.power || !v.fast || ![0,1,false,true].includes(v.fast.row.AXValue)) return null;
  return v.fast.row.AXValue?'Turn Fast off':'Turn Fast on';
}
export function desktopSessions({index, run=native, check=setup, download=collectDownload, copy=copiedChatLink, sleep=wait}) {
  async function inspect() {
    const shot=await run({op:'inspect'});
    if (!shot?.rows?.length || !shot.stamp) throw issue('ChatGPT did not expose a readable window.');
    const view=decode(shot);
    if (!view.active && view.desktop && view.heading && !view.conflict) {
      const found=unique(index.bindings(view.title).filter(b=>sameView(b.identity,identity(view))));
      if (found) {
        view.active=found.id;
        if(found.project)view.project={id:'project-'+key(found.project),title:found.project};
      }
    }
    if (!view.viewer && !view.composer && !view.stop && !view.chats.length && !view.active && !view.newChat)
      throw issue('The ChatGPT window is visible but the chat controls are unavailable. Open a chat and refresh.',503);
    if(view.active || view.heading || view.messages.length)index.endBlank();
    else view.blank=index.blank(blankFingerprint(view));
    return view;
  }
  async function until(test, failure, attempts=6) {
    for (let i=0;i<attempts;i++) {
      await sleep(i?350:180);
      const view=await inspect();
      if (test(view)) return view;
    }
    throw failure;
  }
  async function use(v,control,text,op="press") {
    if (!control || control.enabled===false) throw issue('ChatGPT did not expose an available control for this action.');
    const {pid,stamp}=v.shot;
    const result=await run({pid,stamp,index:control.index,...(text?{op:'type',text}:{op})});
    if (!result?.ok) throw issue('The action is unconfirmed. Check the Mac.');
  }
  const links=()=>index.list().filter(verified);
  function catalog(v,candidates=false) {
    // Sidebar titles are only needed while explicitly choosing an import.
    const known=links();
    return {links:known,active:known.some(l=>l.id===v.active)?v.active:undefined,
      blank:isBlank(v) && known.some(l=>l.id===v.blank)?v.blank:undefined,
      ...(candidates?{chats:v.chats.map(metadata),currentTitle:v.heading?.label || (v.active?v.title:undefined)}:{}),
      projects:v.projects.map(metadata),canStart:!!v.newChat || !!v.projects.length};
  }
  function snapshot(v,id,observing=false) {
    if (!matches(v,id)) throw changed();
    const title=v.title || index.list().find(s=>s.id===id)?.title || (v.active?'ChatGPT':'New chat');
    if (v.active) {
      index.seen(id,title,v.status,v.project?.title,null,observing);
      if (v.desktop && v.heading && identity(v).turns.length) index.bind(id,identity(v),v.project?.title);
    }
    return {links:links(),session:{id,title,url:v.active?chatUrl(id):null,project:v.project?.title,
      status:v.status,turn:turnKey(v),header:headerKey(v,id),observedAt:Date.now(),revision:revision(v),messages:v.messages,config:configOf(v),
      files:v.files.map(({id,name,message,downloadable,preview})=>({id,name,message,downloadable,preview})),
      older:v.older && !!v.first,canProbeEarlier:canProbeEarlier(v,id),latest:!!v.bottom,hasDraft:!!v.value || !!v.send?.enabled,
      canReply:!!v.composer?.enabled && !v.value && !v.send?.enabled && !v.stop && !v.items.length && !v.bottom && !v.viewer,
      canStop:!!v.stop?.enabled}};
  }
  async function verify(v,expected,closeMenu=false) {
    if (v.conflict || !v.desktop || !v.title || !v.heading || !identity(v).turns.length)
      throw issue('Open the requested conversation and wait for its messages to load.');
    const same=next=>sameHeader(v,next) && (sameView(identity(v),identity(next)) ||
      expected && !next.active && !next.value && !next.stop && identity(v).turns.some(t=>identity(next).turns.includes(t)));
    const titleMenu=view=>view.copy && view.items.some(n=>n.label==='Rename' || n.label==='Delete');
    // A pre-existing Copy link menu could belong to a different sidebar row.
    if (v.items.length && (!closeMenu || v.copy)) throw issue('Close the open ChatGPT menu first.');
    let menu=v,actual;
    // A freshly opened Electron thread can still be laying out messages.
    // Repeat a link check only if the tree was rejected before pressing, or
    // if Copy link left the clipboard untouched. Never retry a send.
    for(let attempt=0;attempt<3;attempt++) {
      try {
        if(!titleMenu(menu)) {
          if (menu.items.length && !closeMenu) throw issue('Close the open ChatGPT menu first.');
          await use(menu,menu.heading);
          await sleep(280);
          menu=await until(next=>same(next) && titleMenu(next),changed());
        }
        actual=chatId(await copy(()=>use(menu,menu.copy)));
        break;
      } catch(e) {
        if(!['changed','no-copy'].includes(e.reason) || attempt===2)throw e;
        await sleep(280);
        menu=await inspect();
        if(!same(menu)) throw changed();
      }
    }
    if (!actual || (expected && actual!==expected))
      throw issue('The open chat does not match the requested private link. Open that conversation on the Mac.');
    const next=await until(view=>same(view) && !view.items.length,changed());
    index.link(actual,next.title);
    index.seen(actual,next.title,next.status);
    index.bind(actual,identity(next),menu.projectInMenu);
    next.active=actual;
    if(menu.projectInMenu)next.project={id:'project-'+key(menu.projectInMenu),title:menu.projectInMenu};
    return next;
  }
  async function scroll(v,id,older,probe=false) {
    if (v.items.length || v.viewer || v.stop || v.value || v.send?.enabled) throw issue('Finish the current draft or action before scrolling.');
    const probing=older && !v.older && probe && canProbeEarlier(v,id);
    if (older && (!v.first || !v.older && !probing)) throw issue('No older messages are available.');
    if (!older && !v.bottom) return v;
    await use(v,older?v.first:v.bottom,null,older?'older':'press');
    // ChatGPT virtualizes the transcript. A previous page can contain fewer
    // turns, or no overlapping turns at all. Reverify the private URL when
    // replacing the old anchors instead of relying on the title alone.
    const windowKey=view=>key([view.messages,view.files.map(f=>[f.id,f.downloadable]),view.older,!!view.bottom]);
    const initial=windowKey(v);
    let last=initial,stable=0;
    const next=await until(view=>{
      if (!matches(view,id) && (view.active || !sameHeader(v,view))) throw changed();
      const now=windowKey(view);
      stable=now===last?stable+1:0;
      last=now;
      if (probing && stable>=4 && view.messages.length) return true;
      return view.messages.length && stable>=2 && (older?now!==initial:!view.bottom);
    },issue('The transcript did not move. Check ChatGPT and refresh.'),12);
    if(matches(next,id)) return next;
    const settled=await inspect();
    if(!sameHeader(v,settled) || settled.active && settled.active!==id) throw changed();
    return matches(settled,id)?settled:verify(settled,id);
  }
  async function dismiss(v,id) {
    if (!v.items.length) return v;
    if (!v.modelMenu && !v.power && !v.choices.length) throw issue('Close the unrelated menu on the Mac.');
    await use(v,v.items[0],null,'dismiss');
    await sleep(350);
    const next=await inspect();
    if (!matches(next,id)) throw changed();
    if (!next.items.length) return next;
    // Some Electron menus opened via AXPress ignore Escape. Use the same
    // private link check as Open to dismiss this menu without changing settings.
    if (next.desktop && next.heading && (next.choices.length || next.power || next.modelMenu)) return verify(next,id,true);
    throw issue('Close the ChatGPT menu on the Mac and refresh.');
  }
  async function openChat(v,id) {
    if(id==='current' && v.active && !v.conflict)return v;
    if (matches(v,id)) return v;
    const ref=id==='current' || /^row-/.test(id);
    const known=index.list().find(c=>c.id===id);
    let row=unique(v.chats.filter(c=>c.id===id));
    if (!row && known?.seen && known.title!==v.title) {
      const candidates=v.chats.filter(c=>c.title===known.title);
      row=unique(candidates) || (known.project && unique(candidates.filter(c=>c.project===known.project)));
    }
    if (row) {
      if (v.value || v.send?.enabled) throw issue('Finish the existing draft on the Mac first.');
      await use(v,row);
      let last;
      v=await until(next=>{
        if (matches(next,id)) return true;
        if (next.conflict || !next.desktop || !next.heading || next.title!==row.title || !next.messages.length) return false;
        const settled=last && sameHeader(last,next) && sameView(identity(last),identity(next));
        last=next;
        return settled;
      },changed());
      if (matches(v,id)) return v;
    } else if (ref && id!=='current') throw issue('Choose a unique sidebar chat or open the chat on the Mac.');
    return verify(v,ref?null:id);
  }
  async function newChat(v,project) {
    if (v.value || v.send?.enabled) throw issue('Finish the existing draft on the Mac before starting a chat.');
    if (project) {
      const row=unique(v.projects.filter(p=>p.id===project));
      if (!row) throw issue('Show this ChatGPT project in the sidebar and refresh.');
      await use(v,row);
      v=await until(next=>next.project?.id===project && !next.active,issue('Cannot confirm this ChatGPT project.'));
      if (isBlank(v)) return v;
    }
    await use(v,v.newChat);
    return until(next=>isBlank(next) && (next.project?.id || '')===(project || ''),
      issue('No empty composer was verified in the chosen project.'));
  }
  async function reply(v,id,text) {
    if (typeof text!=='string' || !text.trim() || text.includes('\0') || Buffer.byteLength(text)>64000)
      throw issue('Enter a message of up to 64 KB.',400);
    if (v.bottom) throw issue('Jump to latest before replying.');
    if (!snapshot(v,id).session.canReply) throw issue('Wait for ChatGPT to finish and clear any existing draft on the Mac.');
    await use(v,v.composer,text);
    const ready=await until(next=>matches(next,id) && turnKey(next)===turnKey(v) && key(configOf(next))===key(configOf(v)) &&
      (next.value===text || next.value===text+'\n') && next.send?.enabled && !next.stop && !next.items.length && !next.viewer,
      issue('Text or send control unconfirmed. Check the draft on the Mac. Send was not pressed.'));
    const starting=!v.active;
    const existing=starting && new Set(index.list().filter(l=>l.seen).map(l=>l.id));
    try {
      await use(ready,ready.send);
      const sent=await until(next=>{
        if(next.conflict || next.value || !appendedTurn(v,next,text))return false;
        if(starting)return next.active || next.desktop && next.heading;
        if(next.active)return next.active===id;
        // During this single send we also know the exact new text. A
        // two-turn window can retain just one previous anchor.
        if(!sameHeader(v,next))return false;
        next.active=id;
        next.project=v.project;
        return true;
      },unconfirmed(),12);
      if (starting && !sent.active) {
        const linked=await verify(sent);
        if(existing.has(linked.active))throw unconfirmed();
        index.promote(id,linked.active);
        return snapshot(linked,linked.active);
      }
      if (starting) {
        if(existing.has(sent.active))throw unconfirmed();
        index.link(sent.active,sent.title||'New chat');
        index.promote(id,sent.active);
      }
      return snapshot(sent,sent.active);
    } catch { throw unconfirmed(); }
  }
  return async function submit(body) {
    const {action,id}=body || {};
    if (!actions.has(action)) throw issue('Unknown desktop action.',400);
    if (action==='directory') return {registered:index.registered(),links:links()};
    if (action==='health' || action==='setup') {
      const registered=index.registered();
      const health=await check(action,{
        wake:action==='health' && registered && body.wake===true && !body.lockCheck,
        lockCheck:action==='health' && body.lockCheck===true,
      });
      return {health,registered,links:links()};
    }
    if (action==='register') {
      const v=await inspect();
      if (v.conflict || v.viewer || !v.composer && !v.stop)
        throw issue('Sign in to ChatGPT, open a chat in the main window and check again.');
      index.register();
      return {...catalog(v,body.candidates===true),registered:true};
    }
    if (action==='import') {
      const target=chatId(body.url);
      if (!target) throw invalid();
      index.claim(body.requestId);
      const v=await openChat(await inspect(),target);
      if (!matches(v,target)) throw changed();
      index.link(target,v.title || target);
      index.park(target,false);
      return snapshot(v,target);
    }
    if (action==='link') {
      const target=chatId(body.url);
      if (!target) throw invalid();
      const title=typeof body.title==='string'?body.title.trim().slice(0,200):'';
      index.link(target,title || target);
      return {links:index.list(),linked:target};
    }
    if (!['list','new'].includes(action) && !validChat(id) && !(action==='open' && typeof id==='string' && /^(?:current|row-[a-f0-9]{32})$/.test(id))) throw invalid();
    const managed=id && index.find(id);
    // A stale tab cannot reopen a removed conversation or act on a later re-import.
    if (body.handle!==undefined && (!managed || managed.handle!==body.handle || (action==='open' && managed.parked))) throw changed();
    if (['rename','park','resume'].includes(action)) {
      if (!managed || !body.handle) throw changed();
      index.claim(body.requestId);
      if (action==='rename') {
        if(typeof body.title!=='string' || body.title.length>160 || /[\x00-\x1f]/.test(body.title))
          throw issue('Choose a single-line name up to 160 characters.',400);
        index.rename(id,body.title.trim());
      } else index.park(id,action==='park');
      return {links:links()};
    }
    if (action==='unlink') {
      index.claim(body.requestId);
      // Older installations verified chats before there was a device record.
      if(index.registered())index.register();
      index.remove(id);
      return {links:links()};
    }
    if (!['list','new','open'].includes(action) && (!managed || managed.parked)) {
      if (action==='read') return {away:true,links:links()};
      throw changed();
    }
    if(action==='upload'){
      index.claim(body.requestId);
      return uploadFile(body,links());
    }
    if (writable.has(action)) index.claim(body.requestId);
    let v=await inspect();
    if (action==='list') return catalog(v,body.candidates===true);
    const reopen=action==='open' && id.startsWith('draft-');
    if (reopen && (!managed || !body.handle || managed.parked)) throw changed();
    if (action==='new' || reopen) {
      if (v.value || v.send?.enabled || v.stop || v.viewer || v.items.length)
        throw issue('Finish the existing draft or action on the Mac before starting a chat.');
      const blank=await newChat(v,reopen?managed.project_key:body.project);
      await sleep(350);
      v=await inspect();
      if(!isBlank(v) || blankFingerprint(v)!==blankFingerprint(blank)) throw changed();
      v.blank=reopen?id:'draft-'+key(body.requestId);
      index.beginBlank(blankFingerprint(v),v.blank);
      index.link(v.blank,'New chat');
      index.seen(v.blank,'New chat',v.status,v.project?.title,v.project?.id);
      return !reopen && body.text ? reply(v,v.blank,body.text) : snapshot(v,v.blank);
    }
    if (action==='open') {
      if(id==='current' && body.currentTitle && body.currentTitle!==(v.heading?.label || v.title))throw changed();
      v=await openChat(v,id);
      if (v.active) {
        index.link(v.active,v.title||v.active);
        index.park(v.active,false);
      }
      return snapshot(v,v.active || id);
    }
    if (action==='read') {
      if (!matches(v,id)) return {away:true,links:links()};
      const result=snapshot(v,id,true);
      if(body.ifRevision===result.session.revision && !body.historyPage) {
        const {id,observedAt,status,canReply,canStop,hasDraft,turn,header,older,canProbeEarlier,latest}=result.session;
        return {links:result.links,unchanged:{id,observedAt,status,canReply,canStop,hasDraft,turn,header,older,canProbeEarlier,latest}};
      }
      return result;
    }
    if(action==='recheck') {
      if(!body.header || body.header!==headerKey(v,id) || v.conflict || v.active && v.active!==id ||
        v.items.length || v.viewer || v.value || v.send?.enabled || v.stop || !index.list().some(c=>c.id===id && c.seen)) throw changed();
      return snapshot(matches(v,id)?v:await verify(v,id),id);
    }
    if (!matches(v,id) || (body.revision!==revision(v) && !(action==='stop' && body.turn===turnKey(v)))) throw changed();
    if (action==='older' || action==='latest') return snapshot(await scroll(v,id,action==='older',
      body.probe===true && !!body.header && body.header===headerKey(v,id)),id);
    if (action==='dismiss') {
      return snapshot(await dismiss(v,id),id);
    }
    if (action==='reply') return reply(v,id,body.text);
    if (action==='stop') {
      await use(v,v.stop);
      return snapshot(await until(next=>matches(next,id) && !next.stop,issue('Check whether ChatGPT has stopped.')),id);
    }
    if (action==='file') {
      if(v.items.length || v.viewer || v.stop) throw issue('Close the menu or wait for ChatGPT to finish.');
      const file=unique(v.files.filter(f=>f.id===body.file));
      if (!file?.downloadable) throw issue('This file has no verified download control.');
      if (!file.preview) return download(file.name,()=>use(v,file));
      const stem=s=>s.replace(/[^\p{L}\p{N}]+/gu,' ').trim();
      const matchesPreview=next=>next.title===v.title && next.shot.pid===v.shot.pid && next.viewer?.file &&
        stem(next.viewer.file)===stem(file.name.replace(/\.[^.]+$/,'')) && next.viewer.download && next.viewer.close;
      let preview;
      try {
        return await download(file.name,async()=>{
          await use(v,file);
          preview=await until(matchesPreview,issue('Check the image preview on the Mac.'));
          await use(preview,preview.viewer.download);
        });
      } finally {
        if (preview) {
          const current=await inspect().catch(()=>null);
          if(current && matchesPreview(current)) await use(current,current.viewer.close).catch(()=>{});
        }
      }
    }
    if (!['model','effort'].includes(body.setting) || !v.settings[body.setting] || v.stop) throw issue('Choose an available setting in an idle chat.');
    if (action==='options') {
      if (!v.items.length) await use(v,v.settings[body.setting]);
      v=await until(next=>matches(next,id) && next.items.length,issue('No settings menu was exposed. Check ChatGPT.'));
      if (body.setting==='model' && v.modelMenu) {
        await use(v,v.modelMenu);
        v=await until(next=>matches(next,id) && next.choices.length,changed());
      }
      const power=body.setting==='effort' && v.power && v.powerLevel;
      const options=power?[
        ...(v.powerLevel>1?['Less power']:[]),...(v.powerLevel<v.powerMax?['More power']:[]),
        ...(powerToggle(v)?[powerToggle(v)]:[])]
        :v.choices.filter(c=>c.setting===body.setting).map(c=>c.label);
      return {...snapshot(v,id),options,power:power?{level:v.powerLevel,max:v.powerMax}:null,fast:powerToggle(v)?!!v.fast.row.AXValue:null};
    }
    if (body.setting==='effort' && powerToggle(v) && body.value===powerToggle(v)) {
      const expected=!v.fast.row.AXValue;
      await use(v,v.fast);
      let adjusted=await until(next=>matches(next,id) && (!next.items.length ||
        powerToggle(next) && !!next.fast.row.AXValue===expected),issue('Check Fast in ChatGPT.'));
      if(!adjusted.items.length) {
        await use(adjusted,adjusted.settings.effort);
        adjusted=await until(next=>matches(next,id) && powerToggle(next) && !!next.fast.row.AXValue===expected,
          issue('Change unconfirmed. Check Fast in ChatGPT.'));
      }
      return snapshot(await dismiss(adjusted,id),id);
    }
    if (body.setting==='effort' && v.power && v.powerLevel && ['More power','Less power'].includes(body.value)) {
      const more=body.value==='More power';
      const level=v.powerLevel+(more?1:-1);
      if(level<1 || level>v.powerMax) throw changed();
      await use(v,v.power,null,more?'more':'less');
      const adjusted=await until(next=>matches(next,id) && next.powerLevel===level,issue('Check power in ChatGPT.'));
      return snapshot(await dismiss(adjusted,id),id);
    }
    const choice=unique(v.choices.filter(c=>c.setting===body.setting && c.label===body.value));
    if (!choice) throw issue('Reopen the settings menu and choose a visible option.');
    await use(v,choice);
    const next=await until(view=>matches(view,id) && !view.choices.length && !!view.settings[body.setting] &&
      (choice.label==='Default' || view.settings[body.setting].label.toLowerCase().includes(choice.label.toLowerCase().replace(/^gpt-/,''))),issue('Change unconfirmed. Check the current setting in ChatGPT.'));
    return snapshot(next,id);
  };
}

export const chatGPT=process.platform==='darwin'?watchDesktopWork(runChatGPT):runChatGPT;
async function runChatGPT(body) {
  const file=join(directory,'chatgpt.db');
  if(body?.action==='syncTimeline'){
    const allowed=()=>directorySnapshot(file)?.links.some(l=>l.id===body.id && l.handle===body.handle && !l.parked);
    if(!allowed())throw changed();
    const history=await chatHistory(body.id,body.previous).catch(()=>null);
    if(!allowed())throw changed();
    if(!history)throw issue('Local ChatGPT history unavailable.',503);
    return {history};
  }
  if(body?.action==='projectFiles' || body?.action==='projectFile')
    return projectFolder(body,directorySnapshot(file)?.links);
  if(body?.action==='directory'){
    const snapshot=directorySnapshot(file);
    if(snapshot)return snapshot;
  }
  const busy=issue('ChatGPT is handling another action. Refresh shortly.',429);
  const lease=()=>withFileLease(join(directory,'chatgpt.lock'),()=>busy,async()=>{
    const db=new DatabaseSync(file);
    try { return await desktopSessions({index:desktopIndex(db)})(body); }
    finally { db.close(); }
  });
  // A monitor can race a click. Only wait for a busy lease, before invoking
  // the helper. Never retry an action that reached ChatGPT.
  for (let i=0;;i++) {
    try { return await lease(); }
    catch (error) {
      if(error!==busy || i>=3)throw error;
      await wait(180*(i+1));
    }
  }
}
