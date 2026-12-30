// Session provider for a single explicitly managed conversation. Opening the
// workspace observes the Mac. Only an explicit action may change the active chat.
import {escapeHtml as esc,setSessionBrowserIdentity} from './common.js';
import {desktopRequest,desktopRow,privateDrafts,temporaryDesktopError} from './desktop-client.js';
import {openDesktopSetup} from './desktop-setup.js';
import {history as collectHistory,historyPageLimit} from './desktop-history.js';
import {mountComposer,showRunSettings} from './session-composer.js';
import {chatgptMark,initStoryView,destroyStoryView,setStoryActive} from './story-view.js';
import {openLaunch,isPinned,togglePin} from './shell.js';
import {navigate} from './navigation.js';
import {glyph} from './workspace-ui.js';
import {mountProjectFolder} from './desktop-folder.js';
import {mountTimeline} from './desktop-timeline.js';
import {renderDesktopText} from './desktop-format.js';
import {desktopAttachments} from './desktop-attachments.js';

export function mountDesktopSession({shell,id,device,signal,renderHeaderTitle,closeActions}) {
  const q=s=>shell.querySelector(s);
  const alive=()=>!signal.aborted && shell.isConnected;
  const panel=q('#story-panel'),files=q('#workspace-files'),input=q('#reply'),send=q('#send');
  const settings=q('#s-settings'),tools=q('#workspace-menu'),toolsButton=q('#workspace-add');
  const actions=q('#session-actions-menu'),notice=q('#composer-notice');
  const park=q('#b-stop'),resume=q('#b-resume'),unlink=q('#b-kill');
  let current,selected,link,menu,composer,previous,timer,epoch=0;
  let busy=false,stale=false,away=false,locked=false,error='',scanning=false,cancelled=false,catalog;
  let retry=0, power='',wakePending=false, attemptedWake=false;
  let savedOnly=false;
  let deviceStatus;
  const showDeviceStatus=()=>deviceStatus?.(state(),busy || !!menu || !!link?.parked);
  const idle=()=>!savedOnly && !busy && !away && !stale && !locked && !link?.parked && !!current;
  const scrollable=s=>s?.url && s.status==='ready' && !s.canStop && !s.hasDraft;
  const hasEarlier=s=>!!(s?.messages.length && !s.historyComplete && (s.older || s.canProbeEarlier && s.header));
  const canLoadEarlier=()=>!!(idle() && !menu && scrollable(current) && hasEarlier(current));
  const label=()=>link?.alias || link?.title || 'ChatGPT';
  const state=()=>link?.parked?'Parked':locked?power || 'Mac locked':retry?'Reconnecting':away?'Not open on Mac':
    stale?'Check connection':savedOnly?'Saved · Connecting…':!current?'Connecting…':current.status==='working'?'Generating':
    current.status==='ready'?'Ready':'Status unavailable';
  const time=value=>new Date(value).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'});

  const attachments=desktopAttachments(shell,signal,call,controls);
  for(const node of shell.querySelectorAll('#term,[data-mode=terminal],#workspace-split,#term-keys,#term-draft,.session-tools,#session-voice,.session-cleanup-row,[data-session-resources],[data-session-tools],[data-session-project]'))node.hidden=true;
  q('#s-badge').innerHTML=`<small><i role="img" aria-label="ChatGPT">${chatgptMark}</i><span>${esc(device)}</span></small>`;
  panel.dataset.agent='ChatGPT';
  const fileTab=q('[data-mode=files]');
  fileTab.hidden=false;
  fileTab.removeAttribute('data-optional-workspace');
  fileTab.title='Files in this conversation';
  fileTab.setAttribute('aria-label','Files');
  fileTab.dataset.pane='files';
  fileTab.innerHTML=glyph('folder')+'<span>Files</span>';
  files.innerHTML=`<div class="workspace-head"><div><b>Files</b><span data-count></span></div>
    <button class="btn ghost sm" data-timeline>Timeline</button><button class="btn ghost sm" data-history>History and files</button></div>
    <div class="dc-file-scroll"><details class="dc-folder" hidden></details>
      <div data-files class="dc-files"></div></div>`;
  const projectFolder=mountProjectFolder(q('.dc-folder'),call,signal);
  shell.insertAdjacentHTML('beforeend',`
    <dialog class="st-ui dc-history dc-timeline" aria-label="Saved timeline">
      <header><h2>Saved timeline</h2><button data-close>Close</button></header>
      <small>Messages and progress from this chat’s local cache, plus activity observed on the Mac. Some steps may be missing.</small>
      <div class="dc-search"><input type="search" aria-label="Search timeline" placeholder="Search timeline">
        <button data-sync>Refresh from Mac</button></div>
      <p role="status"></p><div data-events></div>
    </dialog>
    <dialog class="st-ui dc-history dc-transcript" aria-label="ChatGPT history">
      <header><h2>History and files</h2><button data-close-history>Close</button></header>
      <small>Scanning scrolls this conversation on the Mac and may copy its private link. Supercalm saves the pages it reads.</small>
      <div class="dc-search">
        <button data-scan>Scan history</button>
        <input type="search" data-query aria-label="Find messages and files" placeholder="Find messages and files">
        <label><input type="checkbox" data-only-files> Files only</label>
      </div>
      <p data-summary role="status"></p><div data-results></div>
    </dialog>`);
  const timeline=mountTimeline(q('.dc-timeline'),call);
  let syncedId;
  const dialog=q('.dc-transcript'),scan=q('[data-scan]'),summary=q('[data-summary]'),results=q('[data-results]');
  tools.innerHTML=`<span class="workspace-column">
    <span class="workspace-label" data-health></span>
    <button type="button" data-refresh><b>Refresh</b><span data-seen></span></button>
    <button type="button" data-older><b>Load earlier messages</b></button>
    <button type="button" data-latest><b>Jump to latest</b></button>
    <button type="button" data-timeline><b>Saved timeline</b><span>Messages, progress and computer use</span></button>
    <button type="button" data-history><b>History and files</b><span>Search earlier messages and files</span></button>
    <button type="button" data-setup><b>Check connection</b><span>ChatGPT Desktop · ${esc(device)}</span></button>
    <button type="button" data-source><b>View on web ↗</b></button>
  </span>`;
  for(const button of shell.querySelectorAll('[data-timeline]')){
    button.disabled=true;
    button.onclick=()=>{toolsOpen(false);timeline.open();};
  }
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
    projectFolder(link?.project);
    const project=link?.project || 'ChatGPT';
    const row={id,title:label(),project:{name:project},toolLabel:'ChatGPT',model:current?.config.model,
      status:link?.parked?'exited':current?.status==='working'?'working':'ready',execution_node:device};
    renderHeaderTitle(row);
    setSessionBrowserIdentity(row);
  }
  function controls() {
    const paused=!!link?.parked;
    send.disabled=!idle() || !current.canReply || (!input.value.trim() && !attachments.count) || !!menu;
    q('#file-input').disabled=q('[data-choose-files]').disabled=busy || paused;
    for(const b of q('#attachments').querySelectorAll('button'))b.disabled=busy;
    input.disabled=!link || paused;
    park.hidden=!link || paused;
    resume.hidden=!paused;
    unlink.hidden=!link;
    for(const b of [park,resume,unlink,q('[data-action-rename]'),q('[data-session-rename]')])b.disabled=busy || !link || !!menu;
    for(const b of shell.querySelectorAll('[data-refresh],[data-setup],[data-reopen]'))b.disabled=busy;
    const canScan=idle() && !current?.canStop && !!current?.url && !current.latest && !current.hasDraft && !menu;
    if(!scanning)scan.disabled=!canScan;
    for(const b of shell.querySelectorAll('[data-file],[data-setting],[data-older],[data-latest],[data-history],[data-choice],[data-locate]')) {
      b.disabled=!idle() || !!current.canStop || (!!menu && !b.dataset.choice);
      if(b.hasAttribute('data-history'))b.disabled=!catalog && !canScan;
      if(b.hasAttribute('data-latest'))b.disabled=!idle() || !!menu || !scrollable(current);
      if(b.dataset.savedFile)b.disabled=false;
      if(b.hasAttribute('data-locate'))b.disabled=!canScan;
    }
    for(const b of shell.querySelectorAll('[data-dismiss]'))b.disabled=busy;
    q('[data-older]').hidden=!hasEarlier(current);
    q('[data-older]').disabled=!canLoadEarlier();
    const earlier=panel.querySelector('[data-story-prev]');
    if(earlier)earlier.disabled=!canLoadEarlier();
    q('[data-source]').hidden=!current?.url;
    tools.querySelector('[data-latest]').hidden=!current?.latest;
    const status=state();
    q('[data-health]').textContent='ChatGPT · '+status;
    q('#s-status').textContent=status;
    showDeviceStatus();
    q('[data-seen]').textContent=current?'Checked '+time(current.observedAt):'Check the Mac';
    const rollup=q('#session-rollup');
    rollup.hidden=false;
    rollup.textContent=[status,current && current.messages.length+(current.messages.length===1?' message loaded':' messages loaded'),link?.project].filter(Boolean).join(' · ');
    const hint=error || (paused?'Session parked. Resume to reconnect.':
      locked && power==='Display asleep'?'Display asleep. Waiting for the Mac to wake…':
      locked && power==='Inactive login'?'Switch to the connected user on the Mac.':
      locked?'Mac locked. Reconnecting after unlock…':
      away?'Not active on this Mac. Checking for your return…':menu?'A settings menu is open on the Mac.':
      current?.hasDraft?'A draft is already open on the Mac.':current?.latest?'Viewing earlier messages.':
      savedOnly?'Showing saved history while connecting…':
      !current?'Connecting to ChatGPT…':'');
    if(!current) {
      q('[data-files]').textContent=paused?'Resume this session to load files.':
        locked || stale || away?'Files will load after reconnection. '+status+'.':'Connecting to ChatGPT to load files…';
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
    private:true,icon:'chatgpt',allLabel:'All messages',filters:[['report','ChatGPT']],
    canLoadEarlier,loadEarlier,jumpToLatest,
    renderBody:ev=>renderDesktopText(ev.format),
    empty(node){node.textContent=link?'Send a message to start this conversation.':'Opening session…';},
    cancel(){if(idle() && current.canStop)void perform(async()=>show(await command('stop',{turn:current.turn})));},
    decorate(node,event) {
      for(const card of node.querySelectorAll('.dc-browser')){
        const open=document.createElement('button');
        open.type='button';
        open.textContent='Mac screen options';
        open.onclick=()=>q('#s-badge').click();
        card.querySelector('.dc-browser-title').append(open);
      }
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
  for(const button of shell.querySelectorAll('[data-story-prev],[data-older]'))
    button.title='Scroll ChatGPT on the Mac to load earlier messages. Verification may copy the private chat link.';
  title();

  function fileButton(f) {
    const same=current.files.filter(item=>item.name===f.name);
    const name=esc(f.name)+(same.length>1?' · '+(same.indexOf(f)+1)+' of '+same.length:'');
    if(f.saved)return `<button type="button" data-file="${esc(f.id)}" data-saved-file="${esc(f.slot)}">${glyph('download')}${name} · ${f.local?'Attached':'Saved'}</button>`;
    return f.downloadable?`<button type="button" data-file="${esc(f.id)}">${glyph('download')}${name}${f.slot?' · On Mac':''}</button>`:`<span>${glyph('file')}${name}${f.slot?' · Listed only':''}</span>`;
  }
  function show(data,{fromArchive=false,redraw=false,toLatest=false}={}) {
    const row=desktopRow(id);
    if(!row || row.id!==data.session?.id)throw Error('This session changed. Refresh to check it.');
    link=row;selected=row.id;
    const finished=current?.status==='working' && data.session.status==='ready';
    current=data.session;
    for(const button of shell.querySelectorAll('[data-timeline]'))button.disabled=!current.archiveVersion;
    if(!fromArchive && current.archiveVersion && current.url && (finished || syncedId!==current.id)){
      syncedId=current.id;
      void timeline.sync();
    }
    savedOnly=fromArchive;
    stale=away=locked=wakePending=attemptedWake=false;
    power='';retry=0;
    error='';
    title();
    const version=[current.revision,current.archiveVersion,savedOnly,hasEarlier(current)].join('/');
    if(redraw || toLatest || previous!==version) {
      const first=!previous;
      previous=version;
      const byTurn=current.messages.map(()=>[]);
      for(const f of current.files)byTurn[f.message].push(f);
      if(current.archiveVersion){
        catalog={messages:current.messages.map((m,i)=>({...m,files:byTurn[i]})),
          fileCount:current.files.length,saved:true};
      }
      const rows=current.messages.map((m,i)=>({
        kind:m.role==='user'?'you':'report',body:m.text,format:m.format,messageId:'turn-'+((current.turnBase ?? 0)+i),
        _author:m.role==='user'?null:'ChatGPT',files:byTurn[i],
      }));
      publish(rows,current.status==='working'?{verb:'ChatGPT is responding…'}:null,first || toLatest,hasEarlier(current));
      if(!rows.length)panel.querySelectorAll('.story-empty').forEach(source.empty);
      files.querySelector('[data-count]').textContent=current.files.length+' loaded'+
        (current.archiveVersion?' · '+current.files.filter(f=>f.saved).length+' saved':'');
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
  async function earlierPage() {
    const {id,header}=current;
    // The Mac may have returned to the bottom since our last visit. Walk
    // only through already saved windows, then display one new page.
    let page=current;
    for(let n=1;n<=historyPageLimit;n++){
      const result=await command('older',{revision:page.revision,header,...(!page.older?{probe:true}:{})});
      const next=result.session;
      if(next?.id!==id || header && next.header!==header)throw Error('The conversation changed. Refresh to check it.');
      if(!scrollable(next) || next.turnBase!==page.turnBase || document.hidden || panel.hidden)return result;
      // A short thread can expose a bottom button even though all of its
      // messages were already saved. Leave the composer usable in that case.
      if(next.historyComplete && next.latest && !current.latest)
        return command('latest',{revision:next.revision});
      if(!hasEarlier(next) || !(next.windowStart<page.windowStart) || n===historyPageLimit)return result;
      page=next;
    }
  }
  async function loadEarlier() {
    if(!canLoadEarlier())return;
    let failed=false;
    await perform(async()=>{
      try {show(await earlierPage());}
      catch(e) {
        if(!alive())return;
        // The window may have moved despite a timeout. Recheck ownership
        // and controls once, without replaying any native action.
        failed=true;
        await read();
        if(!away)error=e.message;
      }
    });
    return !failed;
  }
  function jumpToLatest() {
    if(idle() && !menu && current.latest && scrollable(current))
      void perform(async()=>show(await command('latest'),{toLatest:true}));
  }
  function applyLink() {
    link=desktopRow(id);
    if(!link)throw Error('Session unavailable. Check the Mac or import this conversation from Sessions.');
    selected=link.id;
    title();
  }
  async function read(request=epoch) {
    const result=await call('read',current?.archiveVersion?
      {ifRevision:current.revision,archiveVersion:current.archiveVersion}:{});
    if(request!==epoch)return;
    if(result.away) {
      away=true;retry=0;stale=false;error='';
      applyLink();
      return;
    }
    if(result.unchanged && current?.id===result.unchanged.id)result.session={...current,...result.unchanged};
    show(result);
  }
  function schedule(immediate=false) {
    clearTimeout(timer);
    if(!alive() || busy || link?.parked || document.hidden || document.querySelector('dialog.dc-connect') || menu)return;
    if(locked || retry) {
      // Only repeat health/directory/read. A failed send, stop, download
      // or change of settings must never enter an automatic retry loop.
      const ms=retry?Math.min(30000,2000*2**(retry-1)):8000;
      timer=setTimeout(()=>{
        const wake=wakePending && !document.hidden;
        wakePending=false;
        void perform(()=>refresh(wake?{wake:true}:{lockCheck:true}));
      },immediate===true?0:ms);
      return;
    }
    if(!idle() && !(away && !stale))return;
    timer=setTimeout(async()=>{
      const request=++epoch;
      try {await read(request);}
      catch(e) {if(alive() && request===epoch)failure(e,true);}
      if(alive() && request===epoch){controls();schedule();}
    },immediate===true?0:away?8000:current.status==='working'?2500:6500);
  }
  function failure(e,observing=false) {
    locked=e.status===423;
    stale=true;power='';
    retry=observing && temporaryDesktopError(e)?Math.min(5,retry+1):0;
    wakePending=observing && !attemptedWake && !e.offline && (locked || retry===1);
    error=locked?'':e.message || 'Check the Mac, then refresh.';
    if(retry)error=e.offline?'Open ChatGPT on the Mac. Checking automatically…':'Connection interrupted. Retrying automatically…';
  }
  async function perform(work) {
    if(busy || !alive())return;
    ++epoch;busy=true;clearTimeout(timer);error='';controls();
    try {await work();}
    catch(e) {if(alive())failure(e);}
    finally {busy=false;if(alive()){controls();schedule();}}
  }
  async function refresh(fields={}) {
    wakePending=false;
    if(fields.wake)attemptedWake=true;
    try {await observe(fields);}
    catch(e){if(alive())failure(e,true);}
  }
  async function observe(fields) {
    if(!fields.lockCheck || !link) {
      const initial=!current;
      const index=await desktopRequest(device,'directory',initial?{savedHandle:id.slice(-32)}:{},signal);
      if(!alive())return;
      applyLink();
      if(initial && index.savedSession)show({session:index.savedSession},{fromArchive:true});
    }
    if(link.parked)return;
    const {health:h}=await call('health',fields);
    locked=!!h.locked;
    power=h.inactive?'Inactive login':h.displayAsleep?'Display asleep':'';
    stale=away=false;
    if(locked){
      wakePending=h.displayAsleep && !h.inactive && !attemptedWake;
      retry=0;
      return;
    }
    if(!h.installed)throw Error('Set up Supercalm Bridge on the Mac.');
    if(!h.trusted)throw Error('Enable Supercalm Bridge in Accessibility.');
    if(!h.running)throw Object.assign(Error('Open ChatGPT on the Mac.'),{status:503,offline:true});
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
    if(!link || busy || !confirm('Remove “'+label()+'” and its saved history and files from Supercalm? The original chat stays in ChatGPT.'))return;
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
      const message=composer.quote.format(draft);
      void perform(async()=>{
        const text=await attachments.prepare(message);
        const before=current;
        try {
          show(await command('reply',{text}));
        } catch(e) {
          if(!alive() || !/Delivery unconfirmed/.test(e.message))throw e;
          // A slow Mac may have delivered the turn after the bridge timed
          // out. Reconcile against the saved transcript. Never replay Send.
          await read();
          const tail=current.messages.slice(before.messages.length);
          if(away || !before.archiveVersion || current.id!==before.id ||
             current.turnBase!==before.turnBase || tail[0]?.role!=='user' ||
             tail[0].text.trim()!==text.trim())throw e;
        }
        attachments.reset();
        if(input.value===draft && composer.quote.get()===quote) {
          if(message.trim())composer.pushHistory(message);
          composer.quote.set(null);
          composer.setComposer('');
        }
      });
    },
  });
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
    const totals=[messages.length+' messages',fileCount+' file entries',catalog.saved?'Saved history':pages+' pages',
      gaps?gaps+' gaps between pages':'',reason?'Partial history · '+reason:''].filter(Boolean).join(' · ');
    results.innerHTML=messages.map((m,i)=>{
      if(filesOnly && !m.files.length)return '';
      if(term){
        const activity=m.format?.flatMap(n=>n.tag==='tool' || n.tag==='browser'?n.children:[]) || [];
        if(![m.text,...activity,...m.files.map(f=>f.name)].some(t=>typeof t==='string' && t.toLowerCase().includes(term)))return '';
      }
      matches++;
      const files=m.files.map(f=>`<div>${f.preview?'Upload':'Output'} · ${f.saved?fileButton(f):esc(f.name)}</div>`).join('');
      return `<article><strong>${i+1} · ${m.role==='user'?'You':'ChatGPT'}</strong>${files}
        <details><summary>${esc(m.text.slice(0,100))}${m.text.length>100?'…':''}</summary>
          <div class="story-body md">${renderDesktopText(m.format) ?? '<p>'+esc(m.text)+'</p>'}</div></details>
        ${m.files.some(f=>!f.saved)?'<button data-locate="'+i+'">Show files in chat</button>':''}</article>`;
    }).join('') || '<small>No matches in these pages.</small>';
    summary.textContent=(term || filesOnly?matches+' matching '+(matches===1?'message':'messages')+' · '+(catalog.saved?'':'Scanned '):'')+totals;
    results.scrollTop=0;
    controls();
  }
  function walk(locate) {
    if(scanning) {cancelled=true;scan.disabled=true;return;}
    void perform(async()=>{
      scanning=true;cancelled=false;
      scan.disabled=false;scan.textContent='Stop scan';
      results.inert=true;
      let pages=0;
      try {
        const data=await collectHistory({id:selected},async request=>{
          if(request.action==='older')pages++;
          summary.textContent=request.action==='latest'?'Returning to latest…':
            (locate?'Finding files':'Reading ChatGPT')+' · Page '+(pages+1);
          return call(request.action,{...request,historyPage:true});
        },{cancelled:()=>cancelled || !alive(),locate});
        if(!alive())return;
        if(!locate && !catalog?.saved)catalog=data;
        renderHistory();
        await read();
        if(!locate && catalog?.saved) {
          catalog.reason=data.reason;
          catalog.gaps=data.gaps;
          renderHistory();
        }
        if (locate) {
          const matches=current?.messages.map((m,i)=>m.role===locate.role && m.text===locate.text?i:-1).filter(i=>i>=0);
          if(!data.located || away || matches?.length!==1 || !current.files.some(f=>f.message===matches[0] && f.downloadable)) {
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
    if(b && catalog){
      const i=Number(b.dataset.locate);
      const index=current?.files.findIndex(f=>f.message===i && f.downloadable);
      if(catalog.saved && index>=0){
        dialog.close();pane('files');
        q('[data-files]').children[index]?.querySelector('button')?.focus();
      } else walk(catalog.messages[i]);
    }
  };
  shell.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if(!b || b.disabled)return;
    if(b.dataset.savedFile){
      void call('file',{savedFile:b.dataset.savedFile}).catch(e=>{
        if(!alive())return;
        if(dialog.open)summary.textContent=e.message;
        else {error=e.message;controls();}
      });
      return;
    }
    if(busy && !b.hasAttribute('data-history'))return;
    if(b.hasAttribute('data-older'))void loadEarlier();
    if(b.hasAttribute('data-history')){renderHistory();dialog.showModal();}
    if(b.hasAttribute('data-latest'))jumpToLatest();
    if(b.hasAttribute('data-dismiss'))dismiss();
    if(b.dataset.file)void perform(async()=>{
      const file=current.files.find(f=>f.id===b.dataset.file && f.downloadable);
      const result=await command('file',{file:b.dataset.file});
      if(result?.saved && file) {
        file.saved=true;
        show({session:current},{redraw:true});
      }
    });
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
  function reconnect() {
    if(!document.hidden && (locked || retry || away)){
      if(power==='Display asleep')wakePending=true;
      schedule(true);
    }
    else schedule();
  }
  document.addEventListener('visibilitychange',reconnect,{signal});
  window.addEventListener('online',reconnect,{signal});
  window.addEventListener('focus',()=>{if(locked || retry || away)reconnect();},{signal});
  window.addEventListener('aios:desktop-setup',schedule,{signal});
  // Importing the session already mounted is a same-URL navigation. Refresh
  // it in place so a newly verified chat immediately replaces an away notice.
  window.addEventListener('aios:desktop-opened',({detail})=>{
    if(detail===id && !busy)void perform(()=>refresh());
  },{signal});
  void perform(()=>refresh({wake:!document.hidden}));
  return {
    watchDevice(update,lifetime){
      deviceStatus=update;
      lifetime.addEventListener('abort',()=>{if(deviceStatus===update)deviceStatus=null;},{once:true});
      showDeviceStatus();
    },
    connect:()=>perform(async()=>{
      await refresh({wake:true});
      if(away && !stale && !locked && !link?.parked)show(await call('open'));
    }),
    closeSettings:()=>composer.setComposerSettingsOpen(false),
    async rename(title) {
      if(busy || !link || menu)throw Error('Wait for the current action to finish.');
      await call('rename',{title});
      applyLink();
    },
  };
}
