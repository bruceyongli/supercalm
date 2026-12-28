import { api, escapeHtml as esc } from './common.js';
import { glyph } from './workspace-ui.js';
import { cleanPrototype, designDocument, applyPatch } from './design-canvas.js';
import { download } from './design-transfer.js';

const paths={
  resize:'M4 7h16M4 17h16M8 4v6m8 4v6', layers:'M2 8l10-5 10 5-10 5L2 8m0 4 10 5 10-5M2 16l10 5 10-5',
  play:'M6 3v18l15-9z', pause:'M8 4v16M16 4v16', prev:'m15 5-7 7 7 7', next:'m9 5 7 7-7 7',
  undo:'M8 4 3 9l5 5M4 9h11a6 6 0 0 1 0 12h-3',redo:'m16 4 5 5-5 5M20 9H9a6 6 0 0 0 0 12h3',
  phone:'M6 2h12v20H6zM11 19h2',expand:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  shrink:'M9 4v5H4m16 0h-5V4M4 15h5v5m6 0v-5h5',
};
const icon=key=>paths[key]?`<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[key]}"/></svg>`:glyph(key);
const tool=(name,label,key=name,text='')=>`<button data-${name} title="${label}" aria-label="${label}">${icon(key)}${text?`<span>${text}</span>`:''}</button>`;
function hex(color){
  const rgb=String(color).match(/\d+/g);
  if(!rgb || rgb[3]==='0')return '#191e22';
  return '#'+rgb.slice(0,3).map(n=>Number(n).toString(16).padStart(2,'0')).join('');
}

// Visit reachable screens by the shortest remaining path. Branches can
// require a real Back click. Never make up an edge just to advance an index.
export function playbackRoute(edges,start) {
  const path=[start], seen=new Set(path);
  while(seen.size<edges.length) {
    const queue=[[path.at(-1)]], visited=new Set(queue[0]);
    let step;
    while(queue.length) {
      const p=queue.shift(), last=p.at(-1);
      if(!seen.has(last)){step=p.slice(1);break;}
      for(const n of edges[last])if(!visited.has(n)){visited.add(n);queue.push([...p,n]);}
    }
    if(!step)break;
    path.push(...step); seen.add(step.at(-1));
  }
  return path;
}

function frameFor(box,d,editor=false) {
  const frame=document.createElement('iframe');
  frame.title='Design preview v'+d.version;
  frame.setAttribute('sandbox','allow-scripts');
  frame.referrerPolicy='no-referrer';
  frame.srcdoc=designDocument(d,{editor});
  box.replaceChildren(frame);
  return frame;
}

export function mountCanvas(root, {design:d,signal,save,onChange,fail,review,flows,versions,selectVersion,initialPhone,ask,provisional=false}) {
  const q=s=>root.querySelector(s);
  const key='designer.canvas.'+d.id;
  const original=cleanPrototype(d).html;
  const template=document.createElement('template');
  let html=original;
  try {
    const draft=!provisional && sessionStorage.getItem(key);
    if(draft)html=cleanPrototype({...d,html:draft}).html;
  } catch {}
  template.innerHTML=html;
  const screens=()=>[...template.content.querySelectorAll('section[data-screen]')];
  const names=screens().map(s=>s.dataset.screen);
  const links=()=>screens().map(s=>[...s.querySelectorAll('button[data-go]:not(:disabled)')].map(b=>names.indexOf(b.dataset.go)).filter(i=>i>=0));
  let edges=links();
  const history=[original], future=[];
  if(html!==original)history.push(html);
  let index=0,frame,editing=false,selected=-1,playing=false,timer,sequence=[],busy=false,ready=false;
  let lastChange, compare=false, comparing=false, wasDirty, otherFrame, otherNames=[];
  const title=name=>name.replace(/[-_]+/g,' ').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/^./,c=>c.toUpperCase());
  const label=i=>esc(title(names[i]));
  const send=(action,detail={})=>frame?.contentWindow?.postMessage({type:'canvas',action,...detail},'*');
  const design=()=>({...d,html:template.innerHTML});
  const dirty=()=>template.innerHTML!==original;
  root.innerHTML=`
    <div class="dc-bar" role="group" aria-label="Canvas tools">
      <select data-versions aria-label="Design history" title="Design history">${versions.map(v=>`<option value="${esc(v.id)}" ${v.id===d.id?'selected':''}>${v.provisional?'Draft':'v'+v.version}${v.approvedAt?' ✓':''}</option>`).join('')}</select>
      ${provisional?'<span class="dc-pending" role="status">Refining draft…</span>':''}
      <div class="dc-mode">${tool('preview','Preview interactions','eye','Preview')}${tool('edit','Edit design','edit','Edit')}</div>
      <div class="dc-tools">
        ${d.parent?tool('compare','Compare with previous version','split','Compare'):''}
        ${tool('export','Download interactive HTML','download')}
        ${tool('expand','Full screen','expand')}
      </div>
      <button data-open-review>${d.approvedAt?'Hand off':'Review'}</button>
      <button data-save hidden>Save version</button>
    </div>
    <div class="dc-board">
      <div class="dc-desk">
        <div class="dc-ruler">
          <span class="dc-current-name"></span>
          <div class="dc-size">
            <span data-dimensions></span>
            ${tool('width','Phone width','phone')}
            <select data-viewport aria-label="Preview width"><option value="0">Fit</option><option value="390">390 px</option><option value="720">720 px</option><option value="768">768 px</option><option value="1280">1280 px</option></select>
          </div>
        </div>
        <div class="dc-swap" role="group" aria-label="Compare versions"><button data-before></button><button data-after>v${d.version}</button></div>
        <div class="dc-stage"><div data-current></div></div>
      </div>
      <aside class="dc-editbar" hidden aria-label="Design inspector">
        <div class="dc-edithead"><b>Inspector</b>${tool('undo','Undo')}${tool('redo','Redo')}<button data-done aria-label="Done editing">Done</button></div>
        <div data-hint>Choose text, a button or a container in the design.</div>
        <div data-properties hidden></div>
      </aside>
    </div>
    <div class="dc-track" role="group" aria-label="Prototype playback">
      <div class="dc-scrub">
        ${tool('prev','Previous screen')}${tool('play','Play interactions','play')}${tool('next','Next screen')}
      </div>
      <div class="dc-steps">${names.map((name,i)=>`<button data-screen-id="${i}" title="${label(i)}" aria-label="Screen ${i+1} · ${esc(name)}"><small>${String(i+1).padStart(2,'0')}</small>${label(i)}</button>`).join('')}</div>
      <span data-screen-label aria-live="polite"></span>
      <button data-links title="Workflows and handoffs" aria-label="Workflows and handoffs">${glyph('branch')}<span>Workflows</span>${flows.length || ''}</button>
    </div>`;
  const stage=q('.dc-stage'),props=q('[data-properties]');
  const pressed=(name,val)=>q('[data-'+name+']')?.setAttribute('aria-pressed',String(val));
  if(provisional) {
    q('.dc-mode').hidden=true;
    q('[data-export]').hidden=true;
    q('[data-links]').hidden=true;
  }
  const swap=before=>{
    stage.classList.toggle('before',before);
    pressed('before',before);pressed('after',!before);
  };
  q('[data-before]').onclick=()=>{pause();swap(true);};
  q('[data-after]').onclick=()=>swap(false);
  const current=()=>template.content.querySelectorAll('*')[selected];
  q('[data-versions]').onchange=e=>selectVersion(e.target.value);
  q('[data-links]').onclick=()=>review('links');
  q('[data-open-review]').onclick=()=>review('review');
  q('[data-export]').onclick=()=>download(design());
  const viewport=q('[data-viewport]');
  const resize=()=>{
    for(const box of stage.children){
      const preview=box.querySelector('iframe');
      if(!preview || !box.clientWidth)continue;
      const width=Number(viewport.value) || box.clientWidth;
      const scale=Math.min(1,box.clientWidth/width);
      preview.style.width=width+'px';
      const height=Math.max(1,Math.floor((box.clientHeight-preview.offsetTop)/scale));
      preview.style.height=height+'px';
      preview.style.transform='scale('+scale+')';
      if(box.hasAttribute('data-current'))q('[data-dimensions]').textContent=width+' × '+height+(scale<1?' · '+Math.round(scale*100)+'%':'');
    }
  };
  const observer=new ResizeObserver(resize);
  observer.observe(q('[data-current]'));
  function width(value){
    viewport.value=String(value);
    const phone=value===390;
    stage.classList.toggle('phone',phone);
    pressed('width',phone);
    const b=q('[data-width]');
    b.innerHTML=icon(phone?'device':'phone');
    b.setAttribute('aria-label',b.title=phone?'Fit canvas':'Phone width');
    resize();
  }
  width(initialPhone?390:0);
  viewport.onchange=()=>width(Number(viewport.value));
  q('[data-width]').onclick=()=>width(viewport.value==='390'?0:390);
  const expand=q('[data-expand]');
  expand.onclick=()=>{
    const on=root.classList.toggle('expanded');
    pressed('expand',on);
    expand.innerHTML=icon(on?'shrink':'expand');
    expand.setAttribute('aria-label',expand.title=on?'Exit full screen':'Full screen');
  };
  const syncOther=()=>{
    const match=otherNames.indexOf(names[index]);
    if(!otherFrame)return;
    const to=match<0?0:match;
    otherFrame.contentWindow?.postMessage({type:'canvas',action:'screen',index:to},'*');
    q('[data-other]').dataset.label=otherFrame.title.replace('Design preview ','')+' · '+title(otherNames[to]);
    q('[data-before]').textContent=match<0?q('[data-other]').dataset.label:otherFrame.title.replace('Design preview ','');
  };

  function paint() {
    const changed=dirty();
    q('[data-save]').hidden=!changed;
    q('[data-open-review]').hidden=changed || provisional;
    q('[data-undo]').disabled=history.length<2;
    q('[data-redo]').disabled=!future.length;
    q('[data-save]').disabled=busy;
    q('[data-edit]').disabled=provisional || compare || comparing || busy;
    q('[data-versions]').disabled=busy;
    q('[data-play]').disabled=editing || !ready || !edges[index]?.some(i=>i!==index);
    q('[data-prev]').disabled=!index;
    q('[data-next]').disabled=index>=names.length-1;
    q('[data-screen-label]').textContent=(index+1)+' / '+names.length;
    q('.dc-current-name').textContent=title(names[index])+(changed?' · Edited':'');
    if(compare)q('[data-current]').dataset.label='v'+d.version+' · '+title(names[index]);
    for(const b of root.querySelectorAll('[data-screen-id]'))b.setAttribute('aria-current',String(+b.dataset.screenId===index));
    pressed('edit',editing);
    pressed('preview',!editing);
    const active=q('[data-screen-id][aria-current=true]');
    if(active){
      const rail=active.parentElement;
      if(active.offsetLeft<rail.scrollLeft || active.offsetLeft+active.offsetWidth>rail.scrollLeft+rail.clientWidth)
        rail.scrollLeft=active.offsetLeft-(rail.clientWidth-active.clientWidth)/2;
    }
    q('.dc-editbar').hidden=!editing;
    q('[data-play]').innerHTML=icon(playing?'pause':'play');
    q('[data-play]').setAttribute('aria-label',q('[data-play]').title=playing?'Pause':'Play interactions');
    pressed('play',playing);
    if(d.parent)q('[data-compare]').disabled=editing || comparing || busy;
    if(wasDirty!==changed){wasDirty=changed;onChange(changed);}
  }
  function pause(){
    clearTimeout(timer);playing=false;
    send('cue',{index:-1});paint();
  }
  function playStep() {
    if(!sequence.length)return pause();
    const next=sequence.shift();
    timer=setTimeout(()=>{
      send('cue',{index:next});
      timer=setTimeout(()=>{
        send('follow');
        timer=setTimeout(()=>{pause();fail(Error('No active control for this step.'));},1500);
      },780);
    },1350);
  }
  function show(i) {
    if(i<0 || i>=names.length)return;
    pause(); index=i;swap(false);
    send('screen',{index});syncOther();paint();
  }
  q('[data-play]').onclick=()=>{
    if(playing)return pause();
    swap(false);
    playing=true;
    sequence=playbackRoute(edges,index).slice(1);
    paint();playStep();
  };
  q('[data-prev]').onclick=()=>show(index-1);
  q('[data-next]').onclick=()=>show(index+1);
  for(const b of root.querySelectorAll('[data-screen-id]'))b.onclick=()=>show(+b.dataset.screenId);
  const resetSelection=()=>{
    lastChange=null; selected=-1;
    props.hidden=true;q('[data-hint]').hidden=false;
  };
  const mode=edit=>{
    if(provisional || edit===editing || busy || compare || comparing)return;
    pause();resetSelection();editing=edit;selected=-1;
    send('mode',{edit:editing});paint();
  };
  q('[data-edit]').onclick=()=>mode(true);
  q('[data-preview]').onclick=q('[data-done]').onclick=()=>mode(false);
  function persist() {
    try {if(dirty())sessionStorage.setItem(key,template.innerHTML);else sessionStorage.removeItem(key);}
    catch {fail(Error('Draft storage is full. Save this version before leaving.'));}
    paint();
  }
  function change(patch, field) {
    if(!editing || busy || !current())return;
    applyPatch(current(),patch);
    if(patch.key==='destination')edges=links();
    send('patch',{index:selected,patch});
    if(lastChange===field && history.length>1)history.pop();
    lastChange=field;
    history.push(template.innerHTML);
    if(history.length>61)history.splice(1,1);
    future.length=0;persist();
  }
  function properties(msg) {
    selected=msg.index;
    const el=current();
    if(!el)return;
    lastChange=null;
    props.hidden=false;
    q('[data-hint]').hidden=true;
    const fields=[...el.childNodes].flatMap((node,offset)=>node.nodeType===3 && (node.data.trim() || el.childNodes.length===1)
      ? [{key:'text',offset,label:'Text',value:node.data}] : []);
    if(el.matches('input,textarea'))fields.push({key:'placeholder',label:'Hint',value:el.getAttribute('placeholder')||''});
    if(el.matches('input'))fields.push({key:'value',label:'Value',value:el.getAttribute('value')||''});
    if(!el.childNodes.length && el.matches('textarea,button,span,p,h1,h2,h3,h4,h5,h6')){
      el.append('');fields.push({key:'text',offset:0,label:'Text',value:''});
    }
    const numbers=[['font-size','Size',msg.fontSize,160],['padding','Padding',msg.paddingTop,200],['border-radius','Radius',msg.borderRadius,300]];
    const parent=el.parentElement;
    props.innerHTML=`${parent?' <button data-parent title="Select parent">↑ '+esc(parent.localName)+'</button>':''}
      <b>${esc(el.localName)}</b>
      ${fields.map((f,i)=>`<label class="dc-text">${f.label}<textarea rows="1" data-text="${i}" maxlength="3000" aria-label="${f.label} ${i+1}"></textarea></label>`).join('')}
      ${el.matches('button[data-go]')?`<label>On click<select data-go-to>${names.map(n=>`<option value="${esc(n)}" ${el.dataset.go===n?'selected':''} ${el.closest('[data-screen]').dataset.screen===n?'disabled':''}>${esc(n)}</option>`).join('')}</select></label>`:''}
      <label>Text color<input type="color" data-style="color" value="${hex(msg.color)}"></label>
      <label>Fill<input type="color" data-style="background-color" value="${hex(msg.backgroundColor)}"></label>
      ${numbers.map(([key,label,value,max])=>`<label>${label}<input type="number" min="${key==='font-size'?6:0}" max="${max}" data-style="${key}" value="${Math.round(parseFloat(value)||0)}"></label>`).join('')}`;
    if(ask){
      const button=document.createElement('button');
      button.type='button';
      button.dataset.ask='';
      button.textContent='Ask about selection ↗';
      button.onclick=()=>{
        const label=(el.innerText || el.textContent || el.getAttribute('aria-label') || '').replace(/\s+/g,' ').trim().slice(0,160);
        if(root.classList.contains('expanded'))expand.click();
        ask('On “'+title(names[index])+'”, '+el.localName+' #'+(selected+1)+(label?' “'+label+'”':'')+' — ');
      };
      props.append(button);
    }
    if(parent)q('[data-parent]').onclick=()=>send('select',{index:[...template.content.querySelectorAll('*')].indexOf(parent)});
    if(q('[data-go-to]'))q('[data-go-to]').onchange=e=>{
      change({key:'destination',value:e.target.value},e.target);
      lastChange=null;
    };
    for(const field of props.querySelectorAll('textarea,input')){
      const item=fields[field.dataset.text];
      if(item)field.value=item.value;
      field.onblur=()=>{lastChange=null;};
      field.oninput=()=>{
        if(!field.validity.valid || field.type==='number' && field.value==='')return;
        change(item ? {...item,value:field.value} : {key:field.dataset.style,value:field.value+(field.type==='number'?'px':'')},field);
      };
    }
  }
  function renderFrame() {
    ready=false;
    frame=frameFor(q('[data-current]'),design(),true);
    resize();
    paint();
  }
  function restore(){
    template.innerHTML=history.at(-1);
    edges=links();
    lastChange=null;
    renderFrame();persist();
  }
  q('[data-undo]').onclick=()=>{if(history.length>1 && !busy){future.push(history.pop());restore();}};
  q('[data-redo]').onclick=()=>{if(future.length && !busy){history.push(future.pop());restore();}};
  q('[data-save]').onclick=async()=>{
    if(!dirty() || busy)return;
    if(new Set(playbackRoute(edges,0)).size!==names.length){
      fail(Error('Some screens are unreachable. Check the button destinations.'));
      return;
    }
    busy=true;props.inert=true;paint();
    try{
      await save(cleanPrototype(design()).html);
      try {sessionStorage.removeItem(key);}catch{}
    }catch(e){if(!signal.aborted)fail(e);}
    finally{if(!signal.aborted){busy=false;props.inert=false;paint();}}
  };
  if(d.parent)q('[data-compare]').onclick=async()=>{
    const b=q('[data-compare]');
    pause();
    if(compare) {
      q('[data-other]').remove();otherFrame=null;compare=false;pressed('compare',false);resize();paint();return;
    }
    comparing=true;paint();
    try {
      const {design:other}=await api('api/studio/designs?'+new URLSearchParams({project:d.projectId,id:d.parent,thread:d.root}),{signal});
      if(signal.aborted)return;
      const box=document.createElement('div');
      box.dataset.other='';
      const old=document.createElement('template');
      old.innerHTML=cleanPrototype(other).html;
      otherNames=[...old.content.querySelectorAll('[data-screen]')].map(el=>el.dataset.screen);
      stage.prepend(box);
      otherFrame=frameFor(box,other,true);
      q('[data-before]').textContent='v'+other.version;
      swap(false);
      box.dataset.label='v'+other.version;
      q('[data-current]').dataset.label='v'+d.version+(dirty()?' · Edited':'');
      compare=true;pressed('compare',true);resize();
    }catch(e){if(!signal.aborted)fail(e);}
    finally{comparing=false;if(!signal.aborted)paint();}
  };
  const close=()=>{if(root.classList.contains('expanded'))expand.click();else if(editing)mode(false);else if(compare)q('[data-compare]').click();else pause();};
  window.addEventListener('message',e=>{
    if(!frame || !e.source)return;
    if(e.data==='studio:preview-close' && (e.source===frame.contentWindow || e.source===q('[data-other] iframe')?.contentWindow))return close();
    if(e.source===otherFrame?.contentWindow && e.origin==='null'){
      if(e.data?.type==='prototype:ready')syncOther();
      if(e.data?.type==='prototype:screen' && otherNames[e.data.screen]){
        q('[data-other]').dataset.label=otherFrame.title.replace('Design preview ','')+' · '+title(otherNames[e.data.screen]);
        const i=names.indexOf(otherNames[e.data.screen]);
        if(i>=0 && i!==index && stage.classList.contains('before'))send('screen',{index:i});
      }
      return;
    }
    if(e.source!==frame.contentWindow || e.origin!=='null')return;
    const msg=e.data;
    if(msg?.type==='prototype:ready') {
      ready=true;
      send('mode',{edit:editing});
      send('screen',{index});
      if(editing && selected>=0)send('select',{index:selected});
      paint();
    }
    if(msg?.type==='prototype:manual' && playing)pause();
    if(msg?.type==='prototype:screen' && Number.isInteger(msg.screen) && names[msg.screen]!=null) {
      clearTimeout(timer);
      if(index!==msg.screen)resetSelection();
      index=msg.screen;syncOther();paint();
      if(playing)playStep();
    }
    if(msg?.type==='prototype:selected' && editing && Number.isInteger(msg.index))properties(msg);
  },{signal});
  document.addEventListener('keydown',e=>{
    if(root.hidden || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open],#dk-launch,.dk-drawer'))return;
    if(e.key==='Escape')close();
    if(e.target.closest('textarea,input,select'))return;
    if(editing && (e.metaKey || e.ctrlKey) && e.key.toLowerCase()==='z'){
      e.preventDefault();q(e.shiftKey?'[data-redo]':'[data-undo]').click();
    }
  },{signal});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();},{signal});
  signal.addEventListener('abort',()=>{clearTimeout(timer);observer.disconnect();root.classList.remove('expanded');},{once:true});
  renderFrame();
  return {pause,dirty,fit:resize};
}
