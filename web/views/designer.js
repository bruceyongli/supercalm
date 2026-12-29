import { api, escapeHtml as esc, setSessionBrowserIdentity } from '../common.js';
import { glyph, installDivider, quotedPrompt } from '../workspace-ui.js';
import { workspaceTabs, storyPanelMarkup, storyFindMarkup, composerMarkup, mountComposer, settingSelect, fixedSetting, fitSettingSelect, showRunSettings } from '../session-composer.js';
import { initStoryView, setStoryActive } from '../story-view.js';
import { download } from '../design-transfer.js';
import { mountDesignReference } from '../design-reference.js';
import { upsertSession, openLaunch, togglePin, pinLabel, subscribeHome, toast } from '../shell.js';
import { studioDialog, option } from '../workflow-editor.js';
import { mountCanvas } from '../design-editor.js';
import { designReview, workflowURL } from '../design-review.js';
import { contextPanel, providerNotice } from '../design-settings.js';
import { canvasAgent, compactModelLabel, modelPicker } from '../model-select.js';
import { designerFor, designAuthor as provider } from '../design-identity.js';

const example='Design a weekly focus dashboard. Let me choose a day, inspect its sessions, then return to the week.';
const phases={draft:'Designing…',repair:'Repairing navigation…',inspect:'Testing three screen sizes…',refine:'Refining from screenshots…',verify:'Checking the revision…'};
const prompts = [
  ['Design a screen','Design a screen for …\nPeople should be able to …','edit'],
  ['Add an interaction','When I select …, show …\nLet me return using …','branch'],
  ['Adapt for mobile','Adapt the layout for a phone. Keep the primary action easy to reach and preserve the existing content.','device'],
];
const markup=`<div id="session-shell" class="session-shell embedded designer">
  <header>
    <button data-rail-toggle aria-controls="dk-side" aria-label="Show sidebar">${glyph('pulse')}</button>
    <span id="s-title"><button id="session-identity" title="Session details">
      <b data-project-name></b><span class="slash">/</span><span id="session-title-value">Designer</span>${glyph('down')}</button>
    </span>
    <div id="session-toolbar" class="session-toolbar">
      ${workspaceTabs({key:'canvas',label:'Canvas',description:'View and edit the design'})}
      <div class="view-actions">${storyFindMarkup}</div>
      <button id="session-more" title="Session actions" aria-label="Session actions">•••</button>
    </div>
  </header>
  <main class="session-main">
    ${storyPanelMarkup}
    <div id="workspace-divider" role="separator" aria-label="Resize Story and Canvas" aria-orientation="vertical" aria-valuemin="32" aria-valuemax="68" aria-valuenow="40" tabindex="0"></div>
    <section class="design-canvas main-view-panel" aria-label="Design canvas"></section>
    ${composerMarkup}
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
  const panel=q('#story-panel'), stage=q('.design-canvas'),dialogs=q('.design-dialogs');
  const input=q('#reply'), form=q('#message-box'), status=q('#composer-notice');
  const settings=q('#s-settings');
  settings.innerHTML=settingSelect('Model','model') + settingSelect('Reasoning','effort') +
    fixedSetting('Permissions','Canvas only') + '<small data-model></small>';
  // A canvas can change hands. Keep attribution and project notes with the
  // session details, independent of the model used for the next message.
  const details=document.createElement('div');
  details.className='dd-settings';
  details.innerHTML='<label>Agent<select data-engine></select></label><div data-settings-context></div>';
  const engine=details.querySelector('[data-engine]'),model=q('[data-set=model]'),effort=q('[data-set=effort]');
  const picker=modelPicker(model,effort),background=contextPanel(details.querySelector('[data-settings-context]'));
  const editContext=()=>{actions();background.open();};
  let data,canvas,canvasCtrl,token=0,timer,refresh,submitting=false,dirty=false;
  let layout,compact,initial=true,activeVersion=params.version,reference,selecting=false;
  const busy=()=>data?.job?.state==='working';
  const fail=e=>{if(!signal.aborted)toast(e.message || 'Could not finish this action.');};
  const draftKey=()=>id+'.design.draft.'+(data?.design?.id || 'new')+'.'+(params.flow || '');
  const revealDraft=()=>{if(layout==='canvas')setPane(compact?'story':'split');};
  const composer=mountComposer({
    shell:root,id,signal,sendInput,updateSendState:updateComposer,revealDraft,
    draftStore:sessionStorage,draftKey,quoteKey:draftKey,prompts,
    fork:detail=>openLaunch({projectId:data.projectId,designer:true,agentId:designerFor(engine.value)?.id,signal,initialTask:quotedPrompt(detail,'')}),
    hint:()=>provider(engine.value,data?.engines.find(e=>e.id===engine.value)?.skill),
    stt:()=>data?'&project='+encodeURIComponent(data.projectId):'',
    commands:()=>[
      {name:'engine',hint:'choose an agent',run:()=>{actions();engine.focus();}},
      {name:'context',hint:'project and session notes',run:editContext},
      {name:'canvas',hint:'open design',run:()=>setPane('canvas')},
      ...(busy()?[{name:'stop',hint:'cancel request',run:cancel}]:[]),
    ],
  });
  reference=mountDesignReference({root,signal,draftKey,revealDraft,fail,updateComposer});
  const paintStory=initStoryView({sessionId:id,panel,signal,source:{
    icon:'sketch',cancel,decorate,empty,filters:[['artifact','Design versions'],['fail','Failures']],
    open(version){
      if(layout==='story')setPane(compact?'canvas':'split');
      if(version!==activeVersion || stage.querySelector('.dc-pending'))void load(version);
    },
    async save(version){
      try {
        const d=version===activeVersion ? data.design : (await request(version)).design;
        if(!signal.aborted && d?.id===version)download(d);
      }catch(e){fail(e);}
    },
  }});
  function cancel(){
    if(busy() && !submitting)submit({action:'cancel',id:data.job.id}).catch(fail);
  }
  function setPane(mode) {
    if(mode==='split' && compact)mode='story';
    const show=mode!=='canvas';
    if(!show)setStoryActive(false);
    layout=mode;
    root.classList.toggle('story-split',mode==='split');
    root.classList.toggle('story-mode',show);
    form.hidden=panel.hidden=!show;
    stage.hidden=mode==='story';
    if(stage.hidden)canvas?.pause();
    if(show){
      composer.autoExpandReply();
      setStoryActive(true);
    }else composer.setComposerSettingsOpen(false);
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
  q('#story-find').onclick=()=>window.dispatchEvent(new CustomEvent('aios:story-find',{detail:{sessionId:id}}));
  document.addEventListener('keydown',e=>{
    if(panel.hidden || e.isComposing || e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase()!=='f'
       || document.querySelector('dialog[open],#dk-launch,.dk-drawer'))return;
    e.preventDefault();
    const field=q('.story-find:not([hidden]) input');
    if(field)field.select();else q('#story-find').click();
  },{signal});
  size();
  const observer=new ResizeObserver(size);
  observer.observe(root);
  installDivider(q('#workspace-divider'),q('.session-main'),root,signal,40);
  function updateComposer(){
    input.disabled=!data;
    const blocked=!data || submitting || selecting || busy() || dirty || form.dataset.dictating || !engine.value || !model.value || reference?.pending();
    q('#send').disabled=!!blocked || !input.value.trim();
    engine.disabled=effort.disabled=!data || submitting || busy();
    model.disabled=engine.disabled || engine.value==='spark';
    background.lock(engine.disabled);
    const message=dirty?'Save the canvas as a version before sending another request.':
      data && !engine.value?'This agent is unavailable. Add it in New session or choose another in Session details.':
      data && !model.value?'Choose an available model in Run settings.':'';
    q('#send').title=message || 'Send';
    status.hidden=!message;
    if(status.textContent!==message)status.textContent=message;
  }
  const author=()=>engine.value?provider(engine.value,data?.engines.find(e=>e.id===engine.value)?.skill):'Choose agent';
  function showEngine(){
    for(const el of [model,effort])fitSettingSelect(el);
    showRunSettings(q('#composer-settings-toggle'),{
      model:compactModelLabel(picker.current()),permission:'Canvas only',effort:effort.value,
    });
    q('[data-model]').textContent=providerNotice(picker.current());
    const intro=q('[data-intro-author]');
    if(intro)intro.textContent=author();
    settings.setAttribute('aria-busy','false');
    updateComposer();
  }
  // Stage the next turn alongside its unsent draft in this tab. A server
  // revision on another device supersedes unsent settings from an older visit.
  const settingsKey=id+'.design.settings';
  const choices=()=>({engine:engine.value,...picker.values(),...background.values()});
  function stageSettings(){
    if(!data || !engine.value || !model.value || busy() || submitting)return;
    try{
      sessionStorage.setItem(settingsKey,JSON.stringify({projectId:data.projectId,revision:data.session.revision,values:choices()}));
    }catch{}
  }
  settings.addEventListener('change',stageSettings);
  details.addEventListener('change',stageSettings);
  details.querySelector('[data-context]').addEventListener('input',stageSettings);
  const modelsForAgent=()=>engine.value==='spark'?data.designModels.filter(m=>m.id==='spark'):data.designModels;
  function refreshEngines(){
    let saved=data.settings;
    if(initial)try{
      const staged=JSON.parse(sessionStorage.getItem(settingsKey));
      if(!busy() && staged?.projectId===data.projectId && staged.revision===data.session.revision)saved=staged.values;
      else sessionStorage.removeItem(settingsKey);
    }catch{}
    const original=saved?.engine || data.job?.engine || data.design?.engine || data.launchEngine;
    const selected=engine.value || designerFor(original)?.engine || original;
    const selection=model.value?picker.values():saved || {model:original?.endsWith('-astra')?'astra':'spark'};
    background.setProject(data.projectId,data.projectContext,saved);
    engine.innerHTML=data.engines.map(e=>option(e.id,e.label,selected===e.id && e.installed)).join('');
    data.engines.forEach((e,i)=>{engine.options[i].disabled=!e.installed;});
    if(selected && !data.engines.some(e=>e.id===selected && e.installed)){
      engine.prepend(new Option('Choose an available agent…','',true,true));
      engine.options[0].disabled=true;
      engine.value='';
    }else if(!selected)engine.value='spark';
    picker.set(canvasAgent(selection,modelsForAgent()));
    showEngine();
  }
  engine.onchange=()=>{
    picker.set(canvasAgent(data.engines.find(e=>e.id===engine.value),modelsForAgent()));
    showEngine();
  };
  model.onchange=()=>{picker.levels(effort.value);showEngine();};
  effort.onchange=showEngine;
  const request=(version,scope=signal)=>api('api/studio/designs?'+new URLSearchParams({thread,...(version?{id:version}:{})}),{signal:scope});
  // Refresh only the choices. Repainting the session would discard unsaved canvas edits.
  let catalogRequest=0;
  window.addEventListener('aios:designers-changed',async()=>{
    const current=++catalogRequest;
    try{
      const result=await request(activeVersion);
      if(signal.aborted || !data || current!==catalogRequest)return;
      data.engines=result.engines;
      data.designModels=result.designModels;
      refreshEngines();
    }catch(e){fail(e);}
  },{signal});
  const post=body=>api('api/studio/designs',{signal,method:'POST',headers:{'content-type':'application/json','x-aios-studio':'1'},
    body:JSON.stringify({id:crypto.randomUUID(),thread,projectId:data.projectId,target:data.design?.id,...body})});

  function dialog(mode) {
    if(!data?.design || selecting || dialogs.querySelector('dialog[open]'))return;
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
    composer.setComposerSettingsOpen(false);
    const {q:find,close}=studioDialog(dialogs,'Session details',`
      <div class="dd-links">
        ${data.design?'<button type="button" data-flows>Workflows and handoffs</button>':''}
        <button type="button" data-rename>Rename session</button>
        <button type="button" data-pin>${pinLabel(id)}</button>
        <button type="button" data-copy-link>Copy session link</button>
        <button type="button" data-new>New session</button>
        <a href="projects?project=${encodeURIComponent(data.projectId)}">Project settings</a>
      </div>`);
    find('.wf-dialog-body').prepend(details);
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
    q('#session-identity').title=s.title+' · '+(s.agentLabel || 'Designer');
    setSessionBrowserIdentity({...s,project:{name:s.project},toolColor:'#79deca'});
    upsertSession(s);
  }
  function fill(text){
    input.value=[input.value,text].filter(Boolean).join('\n\n');
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.focus();
  }
  function empty(el){
    el.innerHTML=`<div class="design-intro"><div data-intro-author>${esc(author())}</div><h2>What are we designing?</h2>
      <p>Describe the screen and how it should work.</p>
      <button data-example>Try a weekly dashboard ${glyph('external')}</button>
      <button data-run-options>Project context</button></div>`;
    el.querySelector('[data-run-options]').onclick=editContext;
    el.querySelector('button').onclick=()=>input.value.trim()?input.focus():fill(example);
  }
  function decorate(el,ev){
    if(ev.flow){
      const flow=ev.flow;
      const link=document.createElement('a');
      link.className='design-return';
      link.href=workflowURL(flow);
      link.textContent=flow.title+' ↗';
      el.append(link);
      if(ev.canUseFeedback){
        const button=document.createElement('button');
        button.dataset.useFeedback='';
        button.textContent='Use feedback';
        button.onclick=()=>input.value.includes(flow.feedback)?input.focus():fill(flow.feedback);
        el.append(button);
      }
    }
    if(ev.retry){
      const button=document.createElement('button');
      button.dataset.retry='';
      button.textContent='Restore request';
      button.onclick=async()=>{
        const {target,text}=ev.retry;
        if(target && target!==activeVersion)await load(target);
        if(!signal.aborted && (activeVersion || null)===(target || null))fill(text);
      };
      el.append(button);
    }
  }
  function story(latest=false){
    const {design:d,versions,job}=data;
    const turns=[];
    const byId=new Map(versions.map(v=>[v.id,v]));
    const requestTurn=(v,text,ts)=>({
      kind:'you',inputMessageId:v.id,body:text,ts,delivery:v.queued?'queued':'read',
      resend:!v.hasReference && v!==job,chips:v.hasReference?['Reference image']:[],
    });
    for(const v of versions.slice().reverse()){
      if(!v.manual)turns.push(requestTurn(v,v.feedback || d.brief,v.createdAt));
      const parent=byId.get(v.parent)?.version;
      const type=[v.id===d.id?'On canvas':'HTML',parent && parent!==v.version-1?'From v'+parent:'',
        v.approvedAt?'Approved':''].filter(Boolean).join(' · ');
      const checks=(v.checks || '').split('\n').map(line=>line.trim()).filter(Boolean);
      const body=v.manual?v.feedback:checks.map(t=>checks.length===1?t:'- '+t.replace(/^[-*•]\s*/, '')).join('\n');
      turns.push({kind:v.manual?'sys':'note',toolId:v.id,ts:v.createdAt,author:v.manual?'You':provider(v.engine,v.skill),body,
        artifact:{id:v.id,name:'Prototype v'+v.version,type,icon:'sketch',current:v.id===d.id}});
    }
    const flow=data.flows?.find(f=>f.id===params.flow);
    if(flow)turns.push({kind:'sys',toolId:flow.id,body:flow.feedback || '',flow,canUseFeedback:!!flow.feedback && flow.designId===activeVersion});
    if(job?.text)turns.push(requestTurn(job,job.text,job.startedAt));
    if(job && !busy())turns.push({kind:'fail',toolId:job.id,ts:job.startedAt,title:job.error,
      body:job.hasReference?'Attach the reference image again before retrying.':'',retry:job.text?job:null});
    const verb=job?.queued?'Queued':job?.action==='review'?'Comparing screenshots…':phases[job?.phase] || 'Designing…';
    paintStory(turns,busy()?{verb,detail:provider(job.engine,job.skill)}:null,latest);
  }
  function showDesign(draft=!data.design && !!data.preview){
    canvasCtrl?.abort();canvas=null;dirty=false;
    canvasCtrl=new AbortController();
    const preview=data.preview && busy() && {id:data.job.id,version:'draft',provisional:true,...data.preview};
    const d=(draft && preview) || data.design;
    if(!d){
      stage.innerHTML=`<div class="dc-empty"><div class="dc-outline" aria-hidden="true"><i></i><i></i><i></i></div><b>${busy()?phases[data.job?.phase] || 'Building your prototype…':'Design canvas'}</b>
        <span>${busy()?'You can switch sessions while this runs.':'Preview, edit and play your design here.'}</span></div>`;
      return;
    }
    try {
      const versions=preview?[preview,...data.versions]:data.versions;
      canvas=mountCanvas(stage,{design:d,signal:canvasCtrl.signal,versions,provisional:d===preview,flows:data.flows || [],fail,
        review:dialog,selectVersion:id=>data.preview && id===data.job?.id?showDesign(true):load(id),ask:text=>{revealDraft();fill(text);},onChange:changed=>{
          if(dirty!==changed){dirty=changed;updateComposer();}
        },
        save:html=>submit({action:'edit',html,feedback:'Edited on canvas · v'+d.version}),initialPhone:false});
    }catch(e){stage.textContent=e.message;fail(e);}
  }
  function paint(result,savedParent){
    const switched=data?.design?.id!==result.design?.id || initial;
    // During generation the composer remains available for a follow-up. Move only
    // the draft based on the completed request, never one from another branch.
    const follows=switched && (busy() && data.job.id===result.design?.id && data.job.target===data.design?.id ||
      savedParent && savedParent===data?.design?.id && savedParent===result.design?.parent && result.design.manual);
    const followUp=follows && {text:composer.draft(),quote:composer.quote.get(),key:draftKey()};
    if(switched){
      if(!follows)composer.mic.abort();
      if(follows){
        composer.quote.set(null);
        try{sessionStorage.removeItem(followUp.key);}catch{}
      }else if(!initial)composer.persistDraft();
    }
    data=result;
    activeVersion=data.design?.id;
    refreshEngines();
    identity();
    if(switched){
      composer.restoreDraft();
      reference.restore(followUp?.key);
      if(followUp?.quote)composer.quote.set(followUp.quote);
      const flow=data.flows?.find(f=>f.id===params.flow && f.designId===activeVersion);
      if(followUp?.text || initial && flow?.feedback && !input.value){
        composer.setComposer(followUp?.text || flow.feedback);
        composer.persistDraft();
      }
    }
    input.maxLength=data.design?1800:3000;
    input.placeholder=data.design?'Revise v'+data.design.version+'…':'Describe your design…';
    const composing=follows && (input.value || form.dataset.dictating || composer.quote.get() || reference.value() || reference.pending());
    if(compact && switched)setPane(data.design && !composing?'canvas':'story');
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
          if(data.job.queued!==next.job.queued || data.job.phase!==next.job.phase || !!data.preview!==!!next.preview){
            const arrived=!data.preview && !!next.preview;
            data.job=next.job;data.preview=next.preview;story();
            if(!data.design && (!canvas || !next.preview))showDesign();
            else if(arrived && data.design){
              // Keep the user's screen, selection and zoom while a new version is built.
              const history=q('[data-versions]');
              if(history){
                const id=history.value;
                history.prepend(new Option('Draft',data.job.id));
                history.value=id;
              }
            }
          }
          return monitor();
        }
        const completed=data.job.action==='review' ? data.job.target : data.job.id;
        const followResult=next.design?.id===completed && data.job.target===activeVersion;
        if(followResult || !activeVersion || !next.design || next.design.id===activeVersion)paint(next);
        else await load(activeVersion);
      }catch(e){if(!signal.aborted && current===token)monitor();}
    },1400);
  }
  async function load(version,savedParent){
    if(submitting)return;
    clearTimeout(timer);clearTimeout(refresh);
    const current=++token;
    selecting=true;updateComposer();
    try{
      const result=await request(version);
      if(signal.aborted || current!==token)return;
      if(result.session?.id!==id || version && result.design?.id!==version)throw Error('This version is unavailable.');
      paint(result,savedParent);
    }catch(e){
      if(signal.aborted || current!==token)return;
      if(!data){
        panel.innerHTML='<div class="design-error"></div><button data-reload>Retry</button>';
        q('.design-error').textContent=e.message;
        q('[data-reload]').onclick=()=>load(version);
        setPane('story');
      }else {
        if(q('[data-versions]'))q('[data-versions]').value=activeVersion;
        fail(e);monitor();
      }
    }finally{
      if(!signal.aborted && current===token){selecting=false;updateComposer();}
    }
  }
  async function submit(body,sent){
    if(submitting || selecting || signal.aborted || busy() && body.action!=='cancel')throw Error('Wait for this design request to finish.');
    const current=++token;
    submitting=true;updateComposer();
    try{
      if(['create','revise','review'].includes(body.action)){
        if(!model.value || !engine.value)throw Error('Choose an agent in Session details and a model in Run settings.');
        body={...body,...choices()};
      }
      const result=await post(body);
      if(signal.aborted || current!==token)return;
      if(body.engine)try{sessionStorage.removeItem(settingsKey);}catch{}
      if(sent){
        if(sent.resend)composer.rememberHistory(sent.text);
        else {
          composer.pushHistory(sent.text);
          if(composer.quote.get()===sent.quote)composer.quote.set(null);
          if(input.value===sent.draft)composer.setComposer('');
          composer.persistDraft();
          reference.consume(sent.reference);
        }
      }
      if(body.action==='cancel'){monitor();return;}
      if(result.state==='working'){
        data.job=result;
        upsertSession({...data.session,status:'working',summary:'Designing'});
        story(true);
        if(!data.design)showDesign();
        monitor();
        return;
      }
      if(body.action==='edit')try{sessionStorage.removeItem('designer.canvas.'+data.design.id);}catch{}
      submitting=false;
      await load(result.designId || activeVersion,body.action==='edit'?activeVersion:null);
      if(body.action==='approve' && !signal.aborted && data.design?.approvedAt){
        dialogs.querySelector('dialog[open]')?.close();
        dialog('review');
      }
    }finally{
      submitting=false;
      if(!signal.aborted){updateComposer();monitor();}
    }
  }
  function sendInput({resend}={}){
    if(!data || submitting || selecting || form.dataset.dictating || !engine.value || !model.value)return;
    if(busy() || dirty)return fail(Error(dirty?'Save your edits first.':'Wait for the current design request to finish.'));
    if(!resend && q('#send').disabled)return;
    const draft=input.value;
    const text=resend?resend.text:composer.quote.format(draft.trim());
    if(text.length>input.maxLength)return fail(Error('Shorten the message or quote to '+input.maxLength+' characters.'));
    const image=resend?undefined:reference.value();
    submit({engine:engine.value,reference:image,...(data.design?{action:'revise',feedback:text}:{action:'create',brief:text})},
      {resend,text,draft,quote:composer.quote.get(),reference:image}).catch(fail);
  }
  const unsubscribe=subscribeHome(home=>{
    const row=home.sessions.find(s=>s.id===id);
    if(!data || !row || submitting || selecting || busy() || row.revision<=data.session.revision)return;
    clearTimeout(refresh);
    refresh=setTimeout(()=>{
      if(!submitting && !busy() && !dirty && !form.dataset.dictating && !input.value && !dialogs.querySelector('dialog[open]'))void load(activeVersion);
    },250);
  });
  signal.addEventListener('abort',()=>{
    canvasCtrl?.abort();observer.disconnect();unsubscribe();clearTimeout(timer);clearTimeout(refresh);
    for(const dlg of dialogs.querySelectorAll('dialog[open]'))dlg.close();
  },{once:true});
  void load(activeVersion);
}
