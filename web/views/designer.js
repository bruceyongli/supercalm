import { api, escapeHtml as esc, setSessionBrowserIdentity, wireMic } from '../common.js';
import { glyph, installDivider } from '../workspace-ui.js';
import { installSessionViewportSync } from '../session-viewport.js';
import { upsertSession, openLaunch, togglePin, pinLabel, subscribeHome, toast } from '../shell.js';
import { studioDialog, option } from '../workflow-editor.js';
import { mountCanvas } from '../design-editor.js';
import { designReview, workflowURL } from '../design-review.js';

const example='Design a weekly focus dashboard. Let me choose a day, inspect its sessions, then return to the week.';
const when=ts=>new Date(ts).toLocaleString([],{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
const tabs=[['story','Story','story'],['canvas','Canvas','edit'],['split','Split','split']];
const markup=`<div id="session-shell" class="session-shell embedded designer">
  <header>
    <button data-rail-toggle aria-controls="dk-side" aria-label="Show sidebar">${glyph('pulse')}</button>
    <span id="s-title"><button id="session-identity" title="Session details">
      <b data-project-name></b><span class="slash">/</span><span id="session-title-value">Designer</span>${glyph('down')}</button>
    </span>
    <span id="s-badge"><small>Designer</small></span>
    <div id="session-toolbar" class="session-toolbar">
      <div class="workspace-tabs" role="group" aria-label="Session workspace">${tabs.map(([key,label,icon])=>
        `<button data-pane="${key}" title="${label}" aria-label="${label}">${glyph(icon)}<span>${label}</span></button>`).join('')}</div>
      <button id="session-more" title="Session actions" aria-label="Session actions">•••</button>
    </div>
  </header>
  <main class="session-main">
    <section class="design-story" aria-label="Story">
      <div class="design-log" role="log"></div>
      <div class="design-status" role="status" hidden></div>
      <form id="message-box" class="long-draft">
        <textarea id="reply" data-request rows="1" aria-label="Design brief" placeholder="Describe your design…" disabled></textarea>
        <div id="dictation-preview" hidden></div>
        <select data-engine aria-label="Designer engine"></select>
        <div class="composer-actions">
          <span id="mic-status" role="status"></span>
          <button type="button" id="mic" aria-label="Dictate"></button>
          <button id="send" data-generate type="submit" disabled aria-label="Send" title="Send">${glyph('down')}</button>
        </div>
      </form>
    </section>
    <div id="workspace-divider" role="separator" aria-label="Resize Story and Canvas" aria-orientation="vertical" aria-valuemin="32" aria-valuemax="68" aria-valuenow="37" tabindex="0"></div>
    <section class="design-canvas" aria-label="Design canvas"></section>
  </main>
  <div class="st-ui design-dialogs"></div>
</div>`;

let lifetime;
export function teardown(){lifetime?.abort();lifetime=null;}

export function init(host, params) {
  teardown();
  const {signal}=lifetime=new AbortController();
  const id=params.id,thread=id.slice(2);
  host.innerHTML=markup;
  const root=host.firstElementChild,q=s=>root.querySelector(s);
  const log=q('.design-log'), stage=q('.design-canvas'),dialogs=q('.design-dialogs');
  const input=q('#reply'),engine=q('[data-engine]'),form=q('#message-box'),status=q('.design-status');
  let data,canvas,canvasCtrl,token=0,timer,refresh,submitting=false,dirty=false,dictating=false;
  let layout,compact,initial=true,activeVersion=params.version,restoreScroll;
  let followLatest=true,logWidth,logHeight;
  const busy=()=>data?.job?.state==='working';
  const fail=e=>{if(!signal.aborted)toast(e.message || 'Could not finish this action.');};
  const draftKey=()=>id+'.design.draft.'+(data?.design?.id || 'new')+'.'+(params.flow || '');
  function draft(value) {
    try{
      if(value===undefined)return sessionStorage.getItem(draftKey()) || '';
      if(value)sessionStorage.setItem(draftKey(),value);else sessionStorage.removeItem(draftKey());
    }catch{return '';}
  }
  function setPane(mode) {
    if(mode==='split' && compact)mode='story';
    if(mode==='canvas' && !q('.design-story').hidden && data){
      rememberPosition();
      restoreScroll=log.scrollTop;
    }
    layout=mode;
    root.classList.toggle('story-split',mode==='split');
    q('.design-story').hidden=mode==='canvas';
    stage.hidden=mode==='story';
    if(stage.hidden)canvas?.pause();
    if(mode!=='canvas'){
      updateComposer();
      measureMessages();
      if(!followLatest && restoreScroll!=null)log.scrollTop=restoreScroll;
      restoreScroll=null;
    }
    for(const b of root.querySelectorAll('[data-pane]')){
      b.setAttribute('aria-pressed',String(b.dataset.pane===mode));
      b.hidden=compact && b.dataset.pane==='split';
    }
  }
  function size(){
    const narrow=root.clientWidth<800;
    if(narrow===compact)return;
    compact=narrow;
    setPane(!compact?'split':data?.design || params.version?'canvas':'story');
  }
  for(const b of root.querySelectorAll('[data-pane]'))b.onclick=()=>setPane(b.dataset.pane);
  size();
  const observer=new ResizeObserver(size);
  observer.observe(root);
  installDivider(q('#workspace-divider'),q('.session-main'),root,signal,37);
  installSessionViewportSync({shell:root,input,signal});
  function updateComposer(){
    input.disabled=!data || submitting;
    q('#send').disabled=!data || submitting || busy() || dirty || dictating || !input.value.trim() || !engine.value;
    engine.disabled=submitting || busy();
    input.style.height='auto';
    input.style.height=Math.max(34,Math.min(180,input.scrollHeight))+'px';
    q('#send').title=dirty?'Save your edits before requesting a revision':'Send';
    status.hidden=!dirty;
    status.textContent=dirty?'Canvas edits saved in this tab. Save a version to send more changes.':'';
  }
  input.oninput=()=>{draft(input.value);updateComposer();};
  input.onkeydown=e=>{
    if(e.key==='Enter' && !e.shiftKey && !e.isComposing && e.keyCode!==229) {
      e.preventDefault();
      if(!q('#send').disabled)form.requestSubmit();
    }
  };
  const mic=wireMic(q('#mic'),input,q('#mic-status'),{signal,
    stt:()=>data?'&project='+encodeURIComponent(data.projectId):'',
    inline:(phase,preview)=>{
      dictating=['starting','recording','busy'].includes(phase);
      if(dictating)form.dataset.dictating=phase;else delete form.dataset.dictating;
      const el=q('#dictation-preview');
      if(preview) {
        el.innerHTML=esc(preview.before)+'<span>'+esc(preview.spoken)+'</span>'+esc(preview.after);
        el.hidden=false;el.scrollTop=el.scrollHeight;
      } else if(!dictating)el.hidden=true;
      updateComposer();
    }});
  const request=(version,scope=signal)=>api('api/studio/designs?'+new URLSearchParams({thread,...(version?{id:version}:{})}),{signal:scope});
  const post=body=>api('api/studio/designs',{signal,method:'POST',headers:{'content-type':'application/json','x-aios-studio':'1'},
    body:JSON.stringify({id:crypto.randomUUID(),thread,projectId:data.projectId,target:data.design?.id,...body})});

  function dialog(mode) {
    if(!data?.design || dialogs.querySelector('dialog[open]'))return;
    if(mode==='review' && (busy() || dirty || submitting))return fail(Error('Finish the current changes before reviewing.'));
    canvas?.pause();
    designReview(dialogs,{data,signal,mode,submit,engine:engine.value,dirty});
  }
  function rename(){
    if(!data)return;
    const {q:find,submit:accept}=studioDialog(dialogs,'Rename session',
      `<label>Session name<input data-title required maxlength="100" value="${esc(data.session.title)}"></label>`,'Save');
    find('[data-title]').select();
    accept(async()=>{
      const result=await post({action:'rename',title:find('[data-title]').value});
      if(!signal.aborted){data.session=result.session;identity();}
    });
  }
  function actions(){
    if(!data)return;
    canvas?.pause();
    const {q:find,close}=studioDialog(dialogs,'Designer session',`
      <div class="dd-links">
        ${data.design?'<button type="button" data-flows>Workflows and handoffs</button>':''}
        <button type="button" data-rename>Rename session</button>
        <button type="button" data-pin>${pinLabel(id)}</button>
        <button type="button" data-copy-link>Copy session link</button>
        <button type="button" data-new>New session</button>
        <a href="projects?project=${encodeURIComponent(data.projectId)}">Project settings</a>
      </div><small>Designer · ${esc(data.model)}</small>`);
    if(data.design)find('[data-flows]').onclick=()=>{close();dialog('links');};
    find('[data-rename]').onclick=()=>{close();rename();};
    find('[data-pin]').onclick=()=>{togglePin(id);close();};
    find('[data-new]').onclick=()=>{close();void openLaunch({projectId:data.projectId,signal});};
    find('[data-copy-link]').onclick=async()=>{
      try{await navigator.clipboard.writeText(location.href);toast('Session link copied');close();}
      catch{find('[role=alert]').textContent=location.href;}
    };
  }
  window.addEventListener('aios:rename-session',rename,{signal});
  q('#session-identity').onclick=q('#session-more').onclick=actions;

  function identity(){
    const s=data.session;
    q('[data-project-name]').textContent=s.project;
    q('#session-title-value').textContent=s.title;
    q('#session-identity').title=s.title+' · Designer';
    setSessionBrowserIdentity({...s,project:{name:s.project},toolColor:'#79deca'});
    upsertSession(s);
  }
  function story(){
    const {design:d,versions,job}=data;
    const message=text=>`<div class="design-user"><p>${esc(text)}</p><button data-more hidden>Show more</button></div>`;
    const checkpoints=text=>text.split('\n').filter(Boolean);
    const items=versions.slice().reverse().map(v=>{
      const selected=v.id===d.id;
      const lines=checkpoints(v.checks || '');
      const from=versions.find(item=>item.id===v.parent);
      return `<article data-turn="${esc(v.id)}">
        ${message(v.feedback || d.brief)}
        <div class="design-answer">
          <small>${v.manual?'Canvas edit':'Designer'} <time>${esc(when(v.createdAt))}</time></small>
          <button data-version="${esc(v.id)}" aria-current="${selected}">${glyph('edit')}<b>Prototype v${v.version}</b>${from && from.version!==v.version-1?' from v'+from.version:''}
            ${v.approvedAt?' · Approved':''}${glyph('external')}</button>
          ${lines.length?`<details ${selected?'open':''}><summary>Acceptance checks</summary>
            <ul>${lines.map(line=>`<li>${esc(line)}</li>`).join('')}</ul></details>`:''}
          ${selected?`<button data-story-review>${v.approvedAt?'Hand off…':'Review version'}</button>`:''}
        </div>
      </article>`;
    });
    const source=data.flows?.find(f=>f.id===params.flow);
    log.innerHTML=`<div class="design-dialogue">${items.join('')}
      ${!d && !job?`<div class="design-intro">${glyph('edit')}<h2>What are we designing?</h2>
        <p>Describe a screen and what happens when someone uses it.</p>
        <button data-example>Try a weekly dashboard ${glyph('external')}</button></div>`:''}
      ${source?`<div class="design-return"><a href="${esc(workflowURL(source))}">${glyph('branch')} ${esc(source.title)} ↗</a>
        ${source.feedback?`<p>${esc(source.feedback)}</p>${source.designId===d?.id?'<button data-use-feedback>Use feedback</button>':''}`:''}</div>`:''}
      ${job?`<article data-job>${job.text?message(job.text):''}
        ${busy()?`<div class="design-busy"><span data-busy>${job.queued?'Queued':job.action==='review'?'Comparing screenshots':'Designing'}…</span><button data-cancel>Cancel</button></div>`:
          `<p class="design-error">${esc(job.error)}</p>${job.text?'<button data-retry>Restore request</button>':''}`}</article>`:''}
    </div>`;
    const fill=text=>{input.value=[input.value,text].filter(Boolean).join('\n\n');input.oninput();input.focus();};
    if(q('[data-example]'))q('[data-example]').onclick=()=>{
      if(!input.value.trim())fill(example);
      else input.focus();
    };
    if(q('[data-use-feedback]')){
      const b=q('[data-use-feedback]');
      if(initial && !input.value){input.value=source.feedback;draft(input.value);}
      b.hidden=input.value.includes(source.feedback);
      b.onclick=()=>{fill(source.feedback);b.hidden=true;};
    }
    if(q('[data-retry]'))q('[data-retry]').onclick=async()=>{
      if(job.target && job.target!==d?.id)await load(job.target);
      if(!signal.aborted && (data.design?.id || null)===(job.target || null))fill(job.text);
    };
    if(q('[data-cancel]'))q('[data-cancel]').onclick=()=>submit({action:'cancel',id:job.id}).catch(fail);
    for(const b of log.querySelectorAll('[data-more]'))b.onclick=()=>{
      b.textContent=b.parentNode.classList.toggle('open')?'Show less':'Show more';
    };
    for(const b of log.querySelectorAll('[data-version]'))b.onclick=()=>{
      if(compact || layout==='story')setPane(compact?'canvas':'split');
      if(d.id!==b.dataset.version)void load(b.dataset.version);
    };
    if(q('[data-story-review]'))q('[data-story-review]').onclick=()=>dialog('review');
    followLatest=true;
    measureMessages();
    if(d && versions[0].id!==d.id && !job && !source && log.clientHeight){
      q('[aria-current=true][data-version]')?.scrollIntoView({block:'nearest'});
      rememberPosition();
    }
  }
  // Wrapping, the keyboard and switching panes all change the last scroll
  // offset. Follow the end only if the reader was already there.
  function rememberPosition(){
    // Chromium can clamp the offset and dispatch scroll before ResizeObserver.
    if(log.clientWidth!==logWidth || log.clientHeight!==logHeight)return;
    followLatest=log.scrollHeight-log.clientHeight-log.scrollTop<4;
  }
  log.addEventListener('scroll',rememberPosition,{signal,passive:true});
  function measureMessages(){
    if(!log.clientHeight)return;
    for(const b of log.querySelectorAll('.design-user:not(.open) [data-more]')){
      const p=b.previousElementSibling;
      b.hidden=p.scrollHeight<=p.clientHeight+1;
    }
    logWidth=log.clientWidth;
    logHeight=log.clientHeight;
    if(followLatest)log.scrollTop=log.scrollHeight;
  }
  const messages=new ResizeObserver(measureMessages);
  messages.observe(log);
  function showDesign(){
    canvasCtrl?.abort();canvas=null;dirty=false;
    canvasCtrl=new AbortController();
    const d=data.design;
    if(!d){
      stage.innerHTML=`<div class="dc-empty">${glyph('split')}<b>${busy()?'Building your prototype…':'Design canvas'}</b>
        <span>${busy()?'You can switch sessions while this runs.':'Preview, edit and play your design here.'}</span></div>`;
      return;
    }
    try {
      canvas=mountCanvas(stage,{design:d,signal:canvasCtrl.signal,versions:data.versions,flows:data.flows || [],fail,
        review:dialog,selectVersion:id=>load(id),onChange:changed=>{
          dirty=changed;updateComposer();
          if(q('[data-story-review]'))q('[data-story-review]').hidden=dirty;
        },
        save:html=>submit({action:'edit',html,feedback:'Edited on canvas · v'+d.version}),initialPhone:false});
    }catch(e){stage.textContent=e.message;fail(e);}
  }
  function paint(result){
    const switched=data?.design?.id!==result.design?.id || initial;
    const followUp=switched && busy() && data.job.id===result.design?.id && input.value;
    if(followUp)draft('');
    if(switched)mic.abort();
    data=result;
    activeVersion=data.design?.id;
    const selected=engine.value || data.job?.engine || data.design?.engine;
    engine.innerHTML=data.engines.map(e=>option(e.id,e.label,selected===e.id && e.installed)).join('');
    data.engines.forEach((e,i)=>{engine.options[i].disabled=!e.installed;});
    if(!engine.selectedOptions[0] || engine.selectedOptions[0].disabled)engine.value=data.engines.find(e=>e.installed)?.id || '';
    engine.title=data.model;
    identity();
    if(switched){
      input.value=followUp || draft();
      if(followUp)draft(input.value);
    }
    input.maxLength=data.design?1800:3000;
    input.placeholder=data.design?'Describe changes to v'+data.design.version+'…':'Describe your design…';
    input.setAttribute('aria-label',data.design?'Revision request':'Design brief');
    if(compact && switched)setPane(data.design?'canvas':'story');
    const url=new URL(location.href);
    if(activeVersion)url.searchParams.set('version',activeVersion);
    history.replaceState(history.state,'',url);
    story();showDesign();updateComposer();
    initial=false;
    monitor();
  }
  function monitor(){
    clearTimeout(timer);
    if(!busy() || signal.aborted)return;
    timer=setTimeout(async()=>{
      const current=token;
      try{
        const next=await request();
        if(signal.aborted || current!==token)return;
        if(next.job?.state==='working' && data.job.id===next.job.id){
          if(data.job.queued!==next.job.queued){data.job=next.job;story();}
          return monitor();
        }
        const completed=data.job.action==='review' ? data.job.target : data.job.id;
        if(next.design?.id===completed || !activeVersion || !next.design || next.design.id===activeVersion)paint(next);
        else await load(activeVersion);
      }catch(e){if(!signal.aborted && current===token)monitor();}
    },1400);
  }
  async function load(version){
    if(submitting)return;
    const current=++token;
    try{
      const result=await request(version);
      if(signal.aborted || current!==token)return;
      if(result.session?.id!==id || version && result.design?.id!==version)throw Error('This version is unavailable.');
      paint(result);
    }catch(e){
      if(signal.aborted || current!==token)return;
      if(!data){
        log.innerHTML='<div class="design-error"></div><button data-reload>Retry</button>';
        q('.design-error').textContent=e.message;
        q('[data-reload]').onclick=()=>load(version);
        setPane('story');
      }else {
        if(q('[data-versions]'))q('[data-versions]').value=activeVersion;
        fail(e);monitor();
      }
    }
  }
  async function submit(body){
    if(submitting || signal.aborted || busy() && body.action!=='cancel')throw Error('Wait for this design request to finish.');
    const current=++token;
    submitting=true;updateComposer();
    try{
      const result=await post(body);
      if(signal.aborted || current!==token)return;
      if(['create','revise'].includes(body.action)){input.value='';draft('');}
      if(body.action==='cancel'){monitor();return;}
      if(result.state==='working'){
        data.job=result;
        upsertSession({...data.session,status:'working',summary:'Designing'});
        story();
        if(!data.design)showDesign();
        monitor();
        return;
      }
      if(body.action==='edit')try{sessionStorage.removeItem('designer.canvas.'+data.design.id);}catch{}
      submitting=false;
      await load(result.designId || activeVersion);
      if(body.action==='approve' && !signal.aborted && data.design?.approvedAt){
        dialogs.querySelector('dialog[open]')?.close();
        dialog('review');
      }
    }finally{
      submitting=false;
      if(!signal.aborted){updateComposer();monitor();}
    }
  }
  form.onsubmit=e=>{
    e.preventDefault();
    if(q('#send').disabled)return;
    const text=input.value.trim();
    submit({engine:engine.value,...(data.design ? {action:'revise',feedback:text} : {action:'create',brief:text})}).catch(fail);
  };
  const unsubscribe=subscribeHome(home=>{
    const row=home.sessions.find(s=>s.id===id);
    if(!data || !row || submitting || busy() || row.revision<=data.session.revision)return;
    clearTimeout(refresh);
    refresh=setTimeout(()=>{
      if(!submitting && !busy() && !dirty && !input.value && !dialogs.querySelector('dialog[open]'))void load(activeVersion);
    },250);
  });
  signal.addEventListener('abort',()=>{
    canvasCtrl?.abort();observer.disconnect();messages.disconnect();unsubscribe();clearTimeout(timer);clearTimeout(refresh);
    for(const dlg of dialogs.querySelectorAll('dialog[open]'))dlg.close();
  },{once:true});
  void load(activeVersion);
}
