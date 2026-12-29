// Session provider for a single explicitly managed conversation. Opening the
// workspace observes the Mac. Only an explicit action may change the active chat.
import {escapeHtml as esc,setSessionBrowserIdentity} from './common.js';
import {desktopRequest,desktopRow,privateDrafts} from './desktop-client.js';
import {openDesktopSetup} from './desktop-setup.js';
import {history as collectHistory,historyPageLimit} from './desktop-history.js';
import {mountComposer,showRunSettings} from './session-composer.js';
import {initStoryView,destroyStoryView,setStoryActive} from './story-view.js';
import {openLaunch,isPinned,togglePin} from './shell.js';
import {navigate} from './navigation.js';
import {glyph} from './workspace-ui.js';

export function mountDesktopSession({shell,id,device,signal,renderHeaderTitle,closeActions}) {
  const q=s=>shell.querySelector(s);
  const alive=()=>!signal.aborted && shell.isConnected;
  const panel=q('#story-panel'),files=q('#workspace-files'),input=q('#reply'),send=q('#send');
  const settings=q('#s-settings'),tools=q('#workspace-menu'),toolsButton=q('#workspace-add');
  const actions=q('#session-actions-menu'),notice=q('#composer-notice');
  const park=q('#b-stop'),resume=q('#b-resume'),unlink=q('#b-kill');
  let current,selected,link,menu,composer,previous,timer,epoch=0;
  let busy=false,stale=false,away=false,locked=false,error='',scanning=false,cancelled=false,catalog;
  const idle=()=>!busy && !away && !stale && !locked && !link?.parked && !!current;
  const label=()=>link?.alias || link?.title || 'ChatGPT';
  const state=()=>link?.parked?'Parked':locked?'Mac locked':away?'Not open on Mac':
    stale?'Check connection':!current?'Connecting…':current.status==='working'?'Generating':
    current.status==='ready'?'Ready':'Status unavailable';
  const time=value=>new Date(value).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'});

  for(const node of shell.querySelectorAll('#term,[data-mode=terminal],#workspace-split,#term-keys,#term-draft,.session-tools,#session-voice,.session-cleanup-row,[data-session-resources],[data-session-tools],[data-session-project],[data-choose-files]'))node.hidden=true;
  q('#s-badge').innerHTML='<small>'+glyph('device')+'<span>'+esc(device)+'</span></small>';
  panel.dataset.agent='ChatGPT';
  const fileTab=q('[data-mode=files]');
  fileTab.hidden=false;
  fileTab.removeAttribute('data-optional-workspace');
  fileTab.title='Files in this conversation';
  fileTab.setAttribute('aria-label','Files');
  fileTab.dataset.pane='files';
  fileTab.innerHTML=glyph('folder')+'<span>Files</span>';
  files.innerHTML=`<div class="workspace-head"><div><b>Files</b><span data-count></span></div>
    <button class="btn ghost sm" data-history>History and files</button></div>
    <div data-files class="dc-files"></div>`;
  shell.insertAdjacentHTML('beforeend',`
    <dialog class="st-ui dc-history" aria-label="ChatGPT history">
      <header><h2>History and files</h2><button data-close-history>Close</button></header>
      <small>Scanning scrolls this conversation on the Mac and may copy its private link. Results stay in this tab.</small>
      <div class="dc-search">
        <button data-scan>Scan history</button>
        <input type="search" data-query aria-label="Find messages and files" placeholder="Find messages and files">
        <label><input type="checkbox" data-only-files> Files only</label>
      </div>
      <p data-summary role="status"></p><div data-results></div>
    </dialog>`);
  const dialog=q('.dc-history'),scan=q('[data-scan]'),summary=q('[data-summary]'),results=q('[data-results]');
  tools.innerHTML=`<span class="workspace-column">
    <span class="workspace-label" data-health></span>
    <button type="button" data-refresh><b>Refresh</b><span data-seen></span></button>
    <button type="button" data-older><b>Load earlier messages</b></button>
    <button type="button" data-latest><b>Jump to latest</b></button>
    <button type="button" data-history><b>History and files</b><span>Search earlier messages and files</span></button>
    <button type="button" data-setup><b>Check connection</b><span>ChatGPT Desktop · ${esc(device)}</span></button>
    <button type="button" data-source><b>View on web ↗</b></button>
  </span>`;
  actions.querySelector('.session-menu-meta').insertAdjacentHTML('afterend',
    '<button type="button" data-action-rename role="menuitem"><b>Rename session</b><span>Only in Supercalm</span></button>');
  park.innerHTML='<b>Park session</b><span>Pause monitoring. Keep the chat on the Mac.</span>';
  unlink.innerHTML='<b>Remove from Supercalm</b><span>Keeps your conversation in ChatGPT.</span>';
  notice.innerHTML=`<span></span><button type="button" data-reopen>Open on Mac</button>
    <button type="button" data-latest>Jump to latest</button><button type="button" data-refresh>Refresh</button>
    <button type="button" data-setup>Check connection</button><button type="button" data-dismiss>Close menu</button>`;
  input.maxLength=16000;
  input.placeholder='Message ChatGPT…';
  function title() {
    const project=link?.project || 'ChatGPT';
    const row={id,title:label(),project:{name:project},toolLabel:'ChatGPT',model:current?.config.model,
      status:link?.parked?'exited':current?.status==='working'?'working':'ready',execution_node:device};
    renderHeaderTitle(row);
    setSessionBrowserIdentity(row);
  }
  function controls() {
    const paused=!!link?.parked;
    send.disabled=!idle() || !current.canReply || !input.value.trim() || !!menu;
    input.disabled=!link || paused;
    park.hidden=!link || paused;
    resume.hidden=!paused;
    unlink.hidden=!link;
    for(const b of [park,resume,unlink,q('[data-action-rename]'),q('[data-session-rename]')])b.disabled=busy || !link || !!menu;
    for(const b of shell.querySelectorAll('[data-refresh],[data-setup],[data-reopen]'))b.disabled=busy;
    for(const b of shell.querySelectorAll('[data-file],[data-setting],[data-older],[data-latest],[data-history],[data-choice]')) {
      b.disabled=!idle() || !!current.canStop || (!!menu && !b.dataset.choice);
      if(b.hasAttribute('data-history')) b.disabled ||= !current?.url || current.latest || current.hasDraft;
    }
    for(const b of shell.querySelectorAll('[data-dismiss]'))b.disabled=busy;
    q('[data-older]').hidden=!current?.older;
    q('[data-source]').hidden=!current?.url;
    tools.querySelector('[data-latest]').hidden=!current?.latest;
    const status=state();
    q('[data-health]').textContent='ChatGPT · '+status;
    q('#s-status').textContent=status;
    q('[data-seen]').textContent=current?'Checked '+time(current.observedAt):'Check the Mac';
    const rollup=q('#session-rollup');
    rollup.hidden=false;
    rollup.textContent=[status,current && current.messages.length+(current.messages.length===1?' message loaded':' messages loaded'),link?.project].filter(Boolean).join(' · ');
    const hint=error || (paused?'Session parked. Resume to reconnect.':locked?'Mac locked. Reconnecting after unlock…':
      away?'This session is not active on the Mac.':menu?'A settings menu is open on the Mac.':
      current?.hasDraft?'A draft is already open on the Mac.':current?.latest?'Viewing earlier messages.':
      !current?'Connecting to ChatGPT…':'');
    if(!current) {
      const empty=panel.querySelector('.story-empty');
      if(empty)empty.textContent=[label(),state()].join(' · ');
      showRunSettings(q('#composer-settings-toggle'),{model:'ChatGPT'});
      settings.textContent=hint;
      settings.setAttribute('aria-busy',String(busy));
    }
    notice.hidden=!hint;
    notice.querySelector('span').textContent=hint;
    notice.querySelector('[data-reopen]').hidden=!away || !link || locked || paused;
    notice.querySelector('[data-refresh]').hidden=!(error || locked || away);
    notice.querySelector('[data-setup]').hidden=!stale || locked;
    notice.querySelector('[data-latest]').hidden=!current?.latest || !idle();
    notice.querySelector('[data-dismiss]').hidden=!menu;
    const cancel=panel.querySelector('[data-cancel]');
    if(cancel)cancel.disabled=!idle() || !current.canStop;
  }
  const source={
    private:true,filters:[['','All messages'],['you','My requests'],['report','ChatGPT']],
    empty(node){node.textContent=link?'Send a message to start this conversation.':'Opening session…';},
    cancel(){if(idle() && current.canStop)void perform(async()=>show(await command('stop',{turn:current.turn})));},
    decorate(node,event) {
      if(!event.files?.length)return;
      const group=document.createElement('div');
      group.className='dc-turn-files';
      group.innerHTML=event.files.map(fileButton).join('');
      node.append(group);
    },
  };
  const publish=initStoryView({sessionId:id,panel,signal,source});
  function pane(name) {
    const story=name==='story';
    shell.classList.toggle('story-mode',story);
    shell.classList.toggle('workspace-mode',!story);
    panel.hidden=!story;files.hidden=story;
    for(const b of shell.querySelectorAll('[data-mode]')) {
      b.classList.toggle('active',b.dataset.mode===name);
      b.setAttribute('aria-pressed',String(b.dataset.mode===name));
    }
    setStoryActive(story);
  }
  for(const b of [fileTab,q('[data-mode=story]')])b.onclick=()=>pane(b.dataset.mode);
  q('#story-find').onclick=()=>window.dispatchEvent(new CustomEvent('aios:story-find',{detail:{sessionId:id}}));
  pane('story');
  publish([]);
  title();

  function fileButton(f) {
    const same=current.files.filter(item=>item.name===f.name);
    const name=esc(f.name)+(same.length>1?' · '+(same.indexOf(f)+1)+' of '+same.length:'');
    return f.downloadable?`<button type="button" data-file="${esc(f.id)}">${glyph('download')}${name}</button>`:`<span>${glyph('file')}${name}</span>`;
  }
  function show(data) {
    const row=desktopRow(id);
    if(!row || row.id!==data.session?.id)throw Error('This session changed. Refresh to check it.');
    link=row;selected=row.id;
    current=data.session;
    stale=away=locked=false;
    error='';
    title();
    if(previous!==current.revision) {
      const first=!previous;
      previous=current.revision;
      const rows=current.messages.map((m,i)=>({
        kind:m.role==='user'?'you':'report',body:m.text,messageId:'turn-'+i,
        _author:m.role==='user'?null:'ChatGPT',files:current.files.filter(f=>f.message===i),
      }));
      publish(rows,current.status==='working'?{verb:'ChatGPT is responding…'}:null,first);
      if(!rows.length)panel.querySelectorAll('.story-empty').forEach(source.empty);
      files.querySelector('[data-count]').textContent=current.files.length+' loaded';
      q('[data-files]').innerHTML=current.files.map((f,i)=>`<div><small>${i+1} · Message ${f.message+1}</small>${fileButton(f)}</div>`).join('') ||
        '<p class="timeline-empty">No files in the loaded messages. Scan history to find earlier files.</p>';
      showRunSettings(q('#composer-settings-toggle'),{model:current.config.model || 'ChatGPT',effort:current.config.effort});
      settings.setAttribute('aria-busy','false');
      settings.innerHTML=Object.entries(current.config).map(([key,value])=>
        `<button type="button" class="setting" data-setting="${esc(key)}">${key==='model'?'Model':'Effort'} · ${esc(value)} ▾</button>`).join('')+
        '<div data-options></div><small>Sending replaces the clipboard on this Mac and clears the pasted text.</small>';
    }
    controls();
  }
  async function call(action,fields={}) {
    const data=await desktopRequest(device,action,{...fields,id:selected,handle:link.handle},signal);
    if(!alive())throw Error('Session changed.');
    return data;
  }
  const command=(action,fields)=>call(action,{revision:current.revision,...fields});
  function applyLink() {
    link=desktopRow(id);
    if(!link)throw Error('Session unavailable. Check the Mac or import this conversation from Sessions.');
    selected=link.id;
    title();
  }
  async function read(request=epoch) {
    const result=await call('read');
    if(request!==epoch)return;
    if(result.away) {
      away=true;
      applyLink();
      return;
    }
    show(result);
  }
  function schedule() {
    clearTimeout(timer);
    if(!alive() || busy || link?.parked || document.hidden || document.querySelector('dialog.dc-connect'))return;
    if(locked) {
      timer=setTimeout(()=>perform(()=>refresh({lockCheck:true})),8000);
      return;
    }
    if(!idle() || menu)return;
    timer=setTimeout(async()=>{
      const request=++epoch;
      try {await read(request);}
      catch(e) {if(alive() && request===epoch)failure(e);}
      if(alive() && request===epoch){controls();schedule();}
    },current.status==='working'?2500:6500);
  }
  function failure(e) {
    locked=e.status===423;
    stale=true;
    error=locked?'':e.message || 'Check the Mac, then refresh.';
  }
  async function perform(work) {
    if(busy || !alive())return;
    ++epoch;busy=true;clearTimeout(timer);error='';controls();
    try {await work();}
    catch(e) {if(alive())failure(e);}
    finally {busy=false;if(alive()){controls();schedule();}}
  }
  async function refresh(fields={}) {
    if(!fields.lockCheck || !link) {
      await desktopRequest(device,'directory',{},signal);
      if(!alive())return;
      applyLink();
    }
    if(link.parked)return;
    const {health:h}=await call('health',fields);
    locked=!!h.locked;
    stale=away=false;
    if(locked)return;
    if(!h.trusted || !h.running)throw Error(!h.running?'Open ChatGPT on the Mac.':'Enable Supercalm Bridge in Accessibility.');
    await read();
  }
  function clearMenu() {
    menu=null;
    q('[data-options]')?.replaceChildren();
  }
  function dismiss() {
    if(!menu || busy)return;
    void perform(async()=>{
      const data=await command('dismiss');
      clearMenu();
      show(data);
    });
  }
  function toolsOpen(open) {
    tools.hidden=!open;
    toolsButton.setAttribute('aria-expanded',String(open));
    shell.classList.toggle('workspace-menu-open',open);
    if(open){composer.setComposerSettingsOpen(false);closeActions();}
  }
  toolsButton.onclick=()=>toolsOpen(tools.hidden);
  document.addEventListener('click',e=>{
    if(!e.target.closest('.workspace-add-wrap') || e.target.closest('#workspace-menu button'))toolsOpen(false);
  },{signal});
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape')toolsOpen(false);
  },{signal});
  q('[data-action-rename]').onclick=()=>window.dispatchEvent(new Event('aios:rename-session'));
  park.onclick=()=>perform(async()=>{
    await call('park');applyLink();
  });
  resume.onclick=()=>perform(async()=>{
    await call('resume');await refresh({wake:true});
  });
  unlink.onclick=()=>{
    if(!link || busy || !confirm('Remove “'+label()+'” from Supercalm? The original chat stays in ChatGPT.'))return;
    void perform(async()=>{
      await call('unlink');
      if(isPinned(id))togglePin(id);
      navigate('./');
    });
  };
  composer=mountComposer({
    shell,id,signal,storage:privateDrafts,hint:'ChatGPT',revealDraft:()=>pane('story'),
    updateSendState:controls,closeActions,onCloseSettings:dismiss,
    fork:({text})=>openLaunch({initialTask:text,signal}),
    sendInput(){
      if(send.disabled || !idle() || menu || !current.canReply)return;
      const draft=input.value,quote=composer.quote.get();
      const text=composer.quote.format(draft);
      void perform(async()=>{
        const result=await command('reply',{text});
        show(result);
        if(input.value===draft && composer.quote.get()===quote) {
          composer.pushHistory(text);
          composer.quote.set(null);
          composer.setComposer('');
        }
      });
    },
  });
  for(const b of shell.querySelectorAll('.attach-btn'))b.setAttribute('aria-label','Insert a task template');
  for(const b of shell.querySelectorAll('[data-refresh]'))b.onclick=()=>perform(()=>refresh({wake:true}));
  for(const b of shell.querySelectorAll('[data-setup]'))b.onclick=()=>openDesktopSetup({device,signal,
    onDone:()=>perform(()=>refresh()),onClose:()=>perform(()=>refresh())});
  q('[data-reopen]').onclick=()=>perform(async()=>{clearMenu();show(await call('open'));});
  q('[data-source]').onclick=()=>{if(current?.url)window.open(current.url,'_blank','noopener,noreferrer');};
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
          pane('files');
          const index=current.files.findIndex(f=>f.message===matches[0]);
          q('[data-files]').children[index]?.scrollIntoView({block:'center'});
          q('[data-files]').children[index]?.querySelector('button')?.focus();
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
  shell.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if(!b || b.disabled || busy)return;
    if(b.hasAttribute('data-older'))void perform(async()=>show(await command('older')));
    if(b.hasAttribute('data-history')){renderHistory();dialog.showModal();}
    if(b.hasAttribute('data-latest'))void perform(async()=>show(await command('latest')));
    if(b.hasAttribute('data-dismiss'))dismiss();
    if(b.dataset.file)void perform(()=>command('file',{file:b.dataset.file}));
    if(b.dataset.setting)void perform(async()=>{
      const setting=b.dataset.setting;
      const data=await command('options',{setting});
      show(data);
      menu=setting;
      q('[data-options]').innerHTML=(data.power?`<small>Power ${data.power.level} of ${data.power.max}</small>`:'')+
        (data.fast==null?'':`<small>Fast ${data.fast?'on':'off'}</small>`)+data.options.map(name=>`<button type="button" data-choice="${esc(name)}">${esc(name)}</button>`).join('')+'<button type="button" data-dismiss>Close menu</button>';
      if(!q('#message-box').classList.contains('settings-open'))composer.setComposerSettingsOpen(true);
    });
    if(b.dataset.choice)void perform(async()=>{
      const data=await command('configure',{setting:menu,value:b.dataset.choice});
      clearMenu();show(data);
    });
  });
  signal.addEventListener('abort',()=>{
    clearTimeout(timer);cancelled=true;
    if(dialog.open)dialog.close();
    destroyStoryView(id);
  },{once:true});
  document.addEventListener('visibilitychange',schedule,{signal});
  window.addEventListener('aios:desktop-setup',schedule,{signal});
  // Importing the session already mounted is a same-URL navigation. Refresh
  // it in place so a newly verified chat immediately replaces an away notice.
  window.addEventListener('aios:desktop-opened',({detail})=>{
    if(detail===id && !busy)void perform(()=>refresh());
  },{signal});
  void perform(()=>refresh({wake:!document.hidden}));
  return {
    closeSettings:()=>composer.setComposerSettingsOpen(false),
    async rename(title) {
      if(busy || !link || menu)throw Error('Wait for the current action to finish.');
      await call('rename',{title});
      applyLink();
    },
  };
}
