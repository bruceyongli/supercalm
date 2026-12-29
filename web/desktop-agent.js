// One Mac and one explicitly selected chat at a time. Reading a session never
// switches the app. A separate Open action is required to bring it back.
import { api, escapeHtml as esc } from './common.js';
import { navigate } from './navigation.js';
import { history as collectHistory, historyPageLimit } from './desktop-history.js';

import {desktopRequest,rememberDevices,takeDesktopDraft} from './desktop-client.js';
import {openDesktopSetup} from './desktop-setup.js';
const option=(value,label)=>`<option value="${esc(value)}">${esc(label)}</option>`;
const states={ready:'Ready',working:'Generating',unknown:'Status unavailable'};
const time=value=>new Date(value).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'});
// In-memory only. Studio tabs remount this view, but should not discard a
// private reply. No chat text is put in the URL or persisted in the browser.
const drafts=new Map();

export function mountDesktop(host,header,params,signal) {
  host.innerHTML=`<section class="studio st-ui sc-desktop">${header}
    <div class="dc-bar">
      <h2><span class="dc-mark" aria-hidden="true"><svg width="21" height="21" viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M12 17v3m-5 0h10"/></svg></span>ChatGPT</h2>
      <label>Mac <select data-mac aria-label="Mac"></select></label>
      <span data-health role="status">Checking devices…</span>
      <button data-setup>Connect ChatGPT</button>
      <button data-toggle-chats aria-expanded="false" aria-controls="dc-chats">Chats</button>
      <button data-import-session>Import<span class="dc-long">&nbsp;session</span></button>
      <button class="st-primary" data-create-session>New<span class="dc-long">&nbsp;session</span></button>
    </div>
    <div class="dc-notice" data-notice role="alert" hidden><span></span> <button data-reopen hidden>Open on Mac</button></div>
    <div class="dc-grid">
      <aside class="dc-rail" id="dc-chats" aria-label="ChatGPT conversations">
        <label>ChatGPT project<select data-project-list aria-label="ChatGPT project"></select></label>
        <button data-new-chat disabled>＋ New chat</button>
        <form data-link><label>Private conversation link<input required type="url" aria-label="Conversation URL" placeholder="https://chatgpt.com/c/…" autocomplete="off"></label>
          <button type="submit">Import</button></form>
        <small class="dc-note">Verifying a chat copies its private link. Sending replaces the Mac clipboard and clears the pasted text.</small>
        <button data-current data-open="current" hidden></button>
        <div data-saved></div>
        <div data-visible></div>
      </aside>
      <section class="dc-empty" data-empty>
        <h2>Open a ChatGPT conversation</h2>
        <p>Choose a chat from this Mac or paste its link. ChatGPT stays in control of your history.</p>
      </section>
      <section data-chat class="dc-room" hidden>
        <header><div><h2 data-title></h2><div class="dc-meta"><span data-state role="status"></span><span data-count></span><span data-seen></span><a data-source target="_blank" rel="noreferrer">View on web ↗</a></div></div>
          <button data-unlink title="Remove this link from Supercalm. Your ChatGPT history stays intact.">Unlink</button>
        </header>
        <div class="dc-settings" data-settings></div>
        <div class="dc-options" data-options hidden></div>
        <div class="dc-messages" role="log" aria-label="Conversation" data-turns tabindex="0"></div>
        <details class="dc-downloads" data-downloads hidden><summary></summary><div class="dc-files" data-files></div></details>
        <form data-composer><textarea rows="3" maxlength="16000" aria-label="Reply to ChatGPT" placeholder="Reply in ChatGPT…"></textarea>
          <div class="dc-controls"><small data-hint></small><button type="button" data-stop hidden>Stop generating</button><button type="submit" class="st-primary" data-send disabled>Send</button></div>
        </form>
      </section>
    </div>
    <dialog class="dc-history" aria-label="ChatGPT history">
      <header><h2>History and files</h2><button data-close-history>Close</button></header>
      <small>Scanning scrolls ChatGPT on this Mac and may copy its private link. Results stay in this tab.</small>
      <div class="dc-search">
        <button data-scan>Scan history</button>
        <input type="search" data-query aria-label="Find messages and files" placeholder="Find messages and files">
        <label><input type="checkbox" data-only-files> Files only</label>
      </div>
      <p data-summary role="status"></p><div data-results></div>
    </dialog>
  </section>`;
  const root=host.firstElementChild;
  const q=s=>root.querySelector(s);
  const device=q('[data-mac]'), project=q('[data-project-list]'), input=q('textarea'), link=q('[data-link] input');
  const send=q('[data-send]'), stop=q('[data-stop]'), rail=q('[data-saved]'), notice=q('[data-notice]');
  const turns=q('[data-turns]'), options=q('[data-options]');
  const dialog=q('.dc-history'), scan=q('[data-scan]'), summary=q('[data-summary]'), results=q('[data-results]');
  let catalog,scanning=false,cancelled=false;
  const alive=()=>!signal.aborted && root.isConnected;
  let selected=params.chat || '', current, busy=false, timer, away=false, connected=false, available={}, menu, stale=false;
  let pendingDraft=takeDesktopDraft(params.device,selected);
  let previous='', lastDevice='', requestEpoch=0,waitingForUnlock=false;
  const draftKey=()=>device.value+'|'+selected;
  const toggle=q('[data-toggle-chats]');
  const expand=on=>{
    toggle.setAttribute('aria-expanded',String(on));
    root.classList.toggle('dc-expanded',on);
  };
  toggle.onclick=()=>expand(toggle.getAttribute('aria-expanded')!=='true');
  let chosenProject;
  project.onchange=()=>{chosenProject=project.value;controls();};
  for(const tab of root.querySelectorAll('[data-tab-studio]')){
    const name=tab.dataset.tabStudio;
    tab.setAttribute('aria-pressed',String(name==='desktop'));
    if(name!=='desktop')tab.onclick=()=>navigate('studio?tab='+name);
  }
  function tell(text='') {
    notice.hidden=!text;
    q('[data-notice] span').textContent=text;
    const reopen=q('[data-reopen]');
    reopen.hidden=!away || !connected || !available.links?.some(l=>l.id===selected);
    if(reopen.hidden)delete reopen.dataset.open;
    else reopen.dataset.open=selected;
  }
  function controls() {
    const locked=busy || away || stale || !connected;
    send.disabled=locked || !current?.canReply || !input.value.trim() || !!menu;
    stop.hidden=!current?.canStop || away;
    stop.disabled=locked;
    input.disabled=!current || away || !connected;
    q('[data-new-chat]').disabled=busy || !connected || !available.canStart || !!menu || project.value==='missing';
    q('[data-setup]').disabled=q('[data-import-session]').disabled=q('[data-create-session]').disabled=busy;
    q('[data-refresh]').disabled=busy;
    device.disabled=busy;
    q('[data-link] button').disabled=busy || !connected;
    q('[data-unlink]').disabled=busy;
    for (const b of root.querySelectorAll('[data-setting],[data-choice],[data-file],[data-older],[data-latest],[data-dismiss],[data-history]'))
      b.disabled=locked || !!current?.canStop || (!!menu && !options.contains(b));
    for (const b of root.querySelectorAll('[data-open]')) b.disabled=busy || !connected;
    q('[data-hint]').textContent=away?'ChatGPT switched chats. Reopen this conversation to continue.':
      stale?'Refresh to check the latest state.':current?.hasDraft?'A draft is already open on the Mac.':
      current?.canStop?'ChatGPT is responding…':current?.latest?'Jump to latest to reply.':
      current?.canReply?'⌘ Enter to send':'Waiting for an available composer.';
    if (away || stale) q('[data-state]').textContent=away?'Not open on Mac':'Last known state';
  }
  function select(id) {
    if (selected!==id || lastDevice!==device.value) {
      lastDevice=device.value;
      selected=id;
      chosenProject=undefined;
      root.classList.remove('dc-in-chat');
      expand(false);
      input.value=drafts.get(draftKey()) || '';
      current=null;
      catalog=null;
      results.replaceChildren();
      q('[data-query]').value='';
      previous='';
      q('[data-downloads]').open=false;
      menu=null;
      options.hidden=true;
      q('[data-chat]').hidden=true;
      q('[data-empty]').hidden=false;
    }
    const url=new URL(location.href);
    url.searchParams.set('device',device.value);
    if(id && !id.startsWith('draft-'))url.searchParams.set('chat',id);
    else url.searchParams.delete('chat');
    history.replaceState(history.state,'',url);
  }
  function list(result) {
    const {links:saved,active,chats,canStart,currentTitle}=result;
    if(saved)available.links=saved;
    if(chats) Object.assign(available,{chats,projects:result.projects,canStart,currentTitle});
    if(chats || active!==undefined)available.active=active;
    const links=available.links || [];
    const other=(available.chats || []).filter(c=>!links.some(l=>l.id===c.id));
    q('[data-current]').hidden=!available.currentTitle || !!available.active;
    q('[data-current]').textContent='Link open chat · '+(available.currentTitle || '');
    const row=c=>`<button data-open="${esc(c.id)}" aria-pressed="${selected===c.id}" title="${esc(c.title || c.id)}"><span>${esc(c.title || c.id)}${c.project?` · ${esc(c.project)}`:''}</span>${available.active===c.id?'<small>On Mac</small>':''}</button>`;
    rail.innerHTML=`<h3>Linked chats</h3>`+(links.map(row).join('') || '<small>No linked chats on this device.</small>');
    q('[data-visible]').innerHTML=other.length?'<h3>In ChatGPT</h3>'+other.map(row).join(''):'';
    const projects=available.projects || [];
    const matches=projects.filter(p=>p.title===current?.project);
    const target=chosenProject ?? (!current?.project?'':matches.length===1?matches[0].id:null);
    const missing=target!=='' && !projects.some(p=>p.id===target);
    const values=(missing?'<option disabled value="missing">Choose a project</option>':'')+
      option('','Outside a project')+projects.map(p=>option(p.id,p.title)).join('');
    if(project.innerHTML!==values)project.innerHTML=values;
    project.value=missing?'missing':target;
  }
  function show(data) {
    // The Mac has one active blank composer. An older blank handle is now stale.
    for(const key of drafts.keys()) {
      if(key.startsWith(device.value+'|draft-') && key!==device.value+'|'+data.session.id)drafts.delete(key);
    }
    select(data.session.id);
    current=data.session;
    if(pendingDraft && params.device===device.value && params.chat===current.id && !input.value) {
      input.value=pendingDraft;
      drafts.set(draftKey(),pendingDraft);
    }
    pendingDraft='';
    away=false;
    stale=false;
    list(data);
    q('[data-chat]').hidden=false;
    root.classList.add('dc-in-chat');
    q('[data-empty]').hidden=true;
    q('[data-title]').textContent=current.title;
    q('[data-state]').textContent=states[current.status] || states.unknown;
    q('[data-state]').dataset.state=current.status;
    q('[data-count]').textContent=current.messages.length+' loaded'+(current.latest?' · Earlier history':'');
    q('[data-seen]').textContent='Checked '+time(current.observedAt);
    q('[data-source]').hidden=!current.url;
    if(current.url) q('[data-source]').href=current.url;
    q('[data-unlink]').hidden=!data.links?.some(s=>s.id===selected);
    if(previous!==current.revision) {
      const follow=!previous || turns.scrollHeight-turns.clientHeight-turns.scrollTop<65;
      previous=current.revision;
      q('[data-settings]').innerHTML=(current.older?'<button data-older>Load earlier</button>':'')+
        (current.url && !current.latest?'<button data-history>History and files</button>':'')+
        (current.latest?'<button data-latest>Jump to latest</button>':'')+(current.project?`<span>${esc(current.project)}</span>`:'')+
        Object.entries(current.config).map(([k,v])=>`<button data-setting="${esc(k)}">${k==='model'?'Model':'Effort'} · ${esc(v)} ▾</button>`).join('');
      turns.innerHTML=current.messages.map(m=>`<article class="dc-${m.role==='user'?'user':'response'}"><b>${m.role==='user'?'You':m.role==='assistant'?'ChatGPT':'Message'}</b><p>${esc(m.text)}</p></article>`).join('') ||
        '<small>No messages exposed in this view yet.</small>';
      if(follow) turns.scrollTop=turns.scrollHeight;
      q('[data-downloads]').hidden=!current.files.length;
      q('[data-downloads] summary').textContent='Files in loaded messages · '+current.files.length;
      const counts=new Map();
      for(const f of current.files)counts.set(f.name,(counts.get(f.name)||0)+1);
      const version=new Map();
      q('[data-files]').innerHTML=current.files.map(f=>{
        const n=(version.get(f.name)||0)+1;
        version.set(f.name,n);
        const label=esc(f.name)+(counts.get(f.name)>1?' · '+n+' of '+counts.get(f.name):'');
        return f.downloadable?`<button data-file="${esc(f.id)}">↓ ${label}</button>`:`<small>Attachment · ${label}</small>`;
      }).join('');
    }
    controls();
  }
  async function call(action,fields={}) {
    const target=device.value;
    const data=await desktopRequest(target,action,fields,signal);
    if(action==='file')return;
    if(data.device!==target || !alive())throw Error('Desktop changed.');
    return data;
  }
  async function read() {
    const data=await call('read',{id:selected});
    if (!data.away) {show(data);return;}
    away=true;
    list({links:data.links,active:null});
    tell('This chat is not active on the Mac. Reopen it to continue.');
  }
  function onLocked() {
    waitingForUnlock=true;
    connected=false;
    stale=true;
    q('[data-health]').textContent='Mac locked · reconnecting after unlock';
    q('[data-health]').classList.remove('st-on');
  }
  function schedule() {
    clearTimeout(timer);
    if(!alive() || busy || document.querySelector('dialog.dc-connect') || document.hidden)return;
    if(waitingForUnlock) {
      timer=setTimeout(()=>perform(()=>refresh({lockCheck:true})),8000);
      return;
    }
    if(!connected || !current || stale || away || menu)return;
    timer=setTimeout(async()=>{
      const epoch=++requestEpoch;
      try {
        const result=await call('read',{id:selected});
        if(!alive() || epoch!==requestEpoch)return;
        if(result.away) {
          away=true; list({links:result.links,active:null});
          tell('The active conversation changed on the Mac. Reopen this chat to continue.');
        } else show(result);
      } catch (e) {
        if(!alive() || epoch!==requestEpoch)return;
        if(e.status===423)onLocked();
        else {stale=true; tell(e.message);}
      }
      controls(); schedule();
    },current.status==='working'?2500:6500);
  }
  async function perform(work) {
    if(busy || !alive())return;
    ++requestEpoch; busy=true; clearTimeout(timer); tell(); controls();
    try { await work(); }
    catch(e) { if(alive()){
      if(e.status===423)onLocked();
      else {stale=true; if(!connected)q('[data-health]').textContent='Connection unavailable'; tell(e.message || 'Check the Mac, then refresh.');}
    } }
    finally {busy=false; if(alive()){controls();schedule();}}
  }
  async function refresh(fields={}) {
    menu=null; options.hidden=true;
    const health=q('[data-health]'), setup=q('[data-setup]');
    connected=false;
    waitingForUnlock=false;
    if(!fields.lockCheck)health.textContent='Checking ChatGPT…';
    const data=await call('health',fields);
    list({links:data.links});
    const h=data.health;
    connected=!!(h.trusted && h.running && !h.locked);
    setup.textContent=connected || data.registered?'Connection':'Set up ChatGPT';
    if(h.locked){onLocked();return;}
    health.textContent=!h.supported?'Choose a Mac running ChatGPT.':!h.installed?'Build the local helper on this Mac.':
      !h.trusted?'Enable Supercalm Bridge in Privacy & Security → Accessibility, then refresh.':
      !h.running?'Open ChatGPT and sign in on this Mac.':'Connected';
    health.classList.toggle('st-on',connected);
    if(!connected){stale=true;return;}
    const overview=await call('list');
    list(overview);
    stale=false;away=false;
    if (!selected && overview.active && overview.links?.some(l=>l.id===overview.active))select(overview.active);
    if (!selected && !overview.active && /^draft-[a-f0-9]{32}$/.test(overview.blank))select(overview.blank);
    if(selected) await read();
  }
  function changeDevice(id) {
    if(![...device.options].some(o=>o.value===id))device.add(new Option(id,id));
    device.value=id;
    available={}; connected=false; away=false;waitingForUnlock=false;
    select('');list({}); link.value='';
  }
  device.onchange=()=>perform(async()=>{
    changeDevice(device.value);
    await refresh();
  });
  function connect(mode) {
    if(busy)return;
    ++requestEpoch;
    clearTimeout(timer);
    openDesktopSetup({mode,device:device.value,signal,
      onClose:()=>perform(()=>refresh()),
      onDone:({device:id})=>perform(async()=>{
        if(id!==device.value)changeDevice(id);
        await refresh();
      }),
      onOpen(data){
        if(!alive())return;
        if(data.device!==device.value)changeDevice(data.device);
        connected=true;
        waitingForUnlock=false;
        q('[data-health]').textContent='Connected';
        q('[data-health]').classList.add('st-on');
        q('[data-setup]').textContent='Connection';
        menu=null;options.hidden=true;tell();show(data);schedule();
      },
    });
  }
  q('[data-setup]').onclick=()=>connect('setup');
  q('[data-import-session]').onclick=()=>connect('import');
  q('[data-create-session]').onclick=()=>connect('new');
  q('[data-refresh]').onclick=()=>perform(()=>refresh({wake:true}));
  q('[data-link]').onsubmit=e=>{
    e.preventDefault();
    void perform(async()=>{
      const result=await call('import',{url:link.value.trim()});
      link.value='';show(result);
    });
  };
  q('[data-unlink]').onclick=()=>perform(async()=>{
    const {links}=await call('unlink',{id:selected});
    drafts.delete(draftKey());select('');list({links});
  });
  q('[data-new-chat]').onclick=()=>perform(async()=>show(await call('new',{project:project.value})));
  const command=(action,fields)=>call(action,{id:selected,revision:current.revision,...fields});
  function renderHistory() {
    const term=q('[data-query]').value.trim().toLowerCase();
    const filesOnly=q('[data-only-files]').checked;
    if(!catalog) {
      summary.textContent='Scan up to '+historyPageLimit+' pages, then return to the latest reply.';
      return;
    }
    const {messages,reason,gaps,fileCount,pages}=catalog;
    let matches=0;
    const totals=[messages.length+' messages',fileCount+' file entries',pages+' pages',
      gaps?gaps+' gaps between pages':'',reason?'Partial history · '+reason:''].filter(Boolean).join(' · ');
    results.innerHTML=messages.map((m,i)=>{
      if(filesOnly && !m.files.length)return '';
      if(term && ![m.text,...m.files.map(f=>f.name)].some(t=>t.toLowerCase().includes(term)))return '';
      matches++;
      const files=m.files.map(f=>`<div>${f.preview?'Upload':'Output'} · ${esc(f.name)}</div>`).join('');
      return `<article><strong>${i+1} · ${m.role==='user'?'You':'ChatGPT'}</strong>${files}
        <details><summary>${esc(m.text.slice(0,100))}${m.text.length>100?'…':''}</summary><p>${esc(m.text)}</p></details>
        ${files?'<button data-locate="'+i+'">Show files in chat</button>':''}</article>`;
    }).join('') || '<small>No matches in these pages.</small>';
    summary.textContent=(term || filesOnly?matches+' matching '+(matches===1?'message':'messages')+' · Scanned ':'')+totals;
    results.scrollTop=0;
  }
  function walk(locate) {
    if(scanning) {cancelled=true;scan.disabled=true;return;}
    void perform(async()=>{
      scanning=true;cancelled=false;
      scan.textContent='Stop scan';
      results.inert=true;
      let pages=0;
      try {
        const data=await collectHistory({id:selected},async request=>{
          if(request.action==='older')pages++;
          summary.textContent=request.action==='latest'?'Returning to latest…':
            (locate?'Finding files':'Reading ChatGPT')+' · Page '+(pages+1);
          return call(request.action,request);
        },{cancelled:()=>cancelled || !alive(),locate});
        if(!alive())return;
        if(!locate)catalog=data;
        renderHistory();
        await read();
        if (locate) {
          const matches=current?.messages.map((m,i)=>m.role===locate.role && m.text===locate.text?i:-1).filter(i=>i>=0);
          if(!data.located || away || matches?.length!==1 || !current.files.some(f=>f.message===matches[0])) {
            summary.textContent='Could not confirm that file on the Mac. Scan again to update the list.';
            return;
          }
          dialog.close();
          q('[data-downloads]').open=true;
          const index=current.files.findIndex(f=>f.message===matches[0]);
          q('[data-files]').children[index]?.scrollIntoView({block:'center'});
          q('[data-files]').children[index]?.focus();
        }
      } catch(error) {
        summary.textContent=error.message;
        throw error;
      } finally {
        scanning=false;scan.disabled=false;
        scan.textContent='Scan history';
        results.inert=false;
      }
    });
  }
  q('[data-query]').oninput=q('[data-only-files]').onchange=()=>{if(!scanning)renderHistory();};
  scan.onclick=()=>walk();
  q('[data-close-history]').onclick=()=>dialog.close();
  dialog.onclose=()=>{cancelled=true;};
  results.onclick=e=>{
    const b=e.target.closest('[data-locate]');
    if(b && catalog)walk(catalog.messages[Number(b.dataset.locate)]);
  };
  root.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if(!b || b.disabled)return;
    if(b.dataset.open)void perform(async()=>{
      const data=await call('open',{id:b.dataset.open});
      menu=null;options.hidden=true;show(data);
    });
    if(b.hasAttribute('data-older'))void perform(async()=>show(await command('older')));
    if(b.hasAttribute('data-history')) {renderHistory();dialog.showModal();}
    if(b.hasAttribute('data-latest'))void perform(async()=>show(await command('latest')));
    if(b.hasAttribute('data-dismiss'))void perform(async()=>{
      const data=await command('dismiss');
      menu=null;options.hidden=true;show(data);
    });
    if(b.dataset.file)void perform(()=>command('file',{file:b.dataset.file}));
    if(b.dataset.setting)void perform(async()=>{
      const setting=b.dataset.setting;
      const data=await command('options',{setting});
      show(data);
      menu=setting; options.hidden=false;
      options.innerHTML=(data.power?`<small>Power ${data.power.level} of ${data.power.max}</small>`:'')+
        (data.fast==null?'':`<small>Fast ${data.fast?'on':'off'}</small>`)+data.options.map(name=>`<button data-choice="${esc(name)}">${esc(name)}</button>`).join('')+'<button data-dismiss>Close menu</button>';
    });
    if(b.dataset.choice)void perform(async()=>{
      const data=await command('configure',{setting:menu,value:b.dataset.choice});
      menu=null;options.hidden=true;show(data);
    });
  });
  input.oninput=()=>{
    if(input.value)drafts.set(draftKey(),input.value);
    else drafts.delete(draftKey());
    controls();
  };
  input.onkeydown=e=>{
    if(e.key==='Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing && !send.disabled){e.preventDefault();send.click();}
  };
  q('[data-composer]').onsubmit=e=>{
    e.preventDefault();
    if(send.disabled)return;
    const text=input.value;
    void perform(async()=>{
      const result=await command('reply',{text});
      if(input.value===text) {input.value='';drafts.delete(draftKey());}
      show(result);
    });
  };
  stop.onclick=()=>perform(async()=>show(await command('stop',{turn:current.turn})));
  signal.addEventListener('abort',()=>{clearTimeout(timer);},{once:true});
  document.addEventListener('visibilitychange',schedule,{signal});
  window.addEventListener('aios:desktop-setup',schedule,{signal});
  void perform(async()=>{
    const {devices}=await api('api/execution/devices',{signal});
    if(!alive())return;
    rememberDevices(devices);
    device.innerHTML=devices.map(d=>option(d.id,d.label+(d.online?'':' (offline)'))).join('');
    const preferred=params.device?devices.find(d=>d.id===params.device):devices.find(d=>d.default && d.online) || devices.find(d=>d.online);
    if(params.device && !preferred) {
      device.selectedIndex=-1;
      throw Error('This Mac is unavailable. Select a device to connect.');
    }
    if(!preferred)throw Error('Connect a Mac in Settings first.');
    device.value=preferred.id;
    await refresh({wake:!document.hidden && !!params.device});
  });
}
