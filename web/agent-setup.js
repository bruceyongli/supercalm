import { modelPicker, canvasAgent } from './model-select.js';
import { stamp } from './run-picker.js';
import { api, escapeHtml as esc } from './common.js';

const endpoint='api/studio/agents';
const post=body=>api(endpoint,{method:'POST',headers:{'content-type':'application/json','x-aios-studio':'1','x-aios-pairing':'1'},body:JSON.stringify(body)});

// Keep the launch form mounted so choosing an agent never discards a draft.
export function openAgentSetup({host,device,deviceLabel,tools,onTools,onChange,onChoose}){
  if(host.querySelector('.agent-setup'))return;
  const dialog=document.createElement('dialog');
  dialog.className='agent-setup';
  dialog.setAttribute('aria-labelledby','as-title');
  dialog.innerHTML=`<div class="as-top"><h2 id="as-title">Add agent</h2>
    <button type="button" data-dismiss aria-label="Close">×</button></div>
    <form class="as-find"><input type="text" maxlength="320" aria-label="Describe the role" placeholder="Describe a role…" autocomplete="off">
      <button type="submit">Find agents</button></form>
    <div class="as-roles"><button data-role="designer">Design</button><button data-role="coding">Coding</button>
    <button data-all>Select all</button></div>
    <div class="as-list"></div><p class="as-about"></p><div class="as-result" role="status" aria-live="polite"></div>
    <div class="as-bottom"><button data-back>Back</button><button data-add class="as-primary" disabled>Add</button></div>`;
  host.append(dialog);
  const q=s=>dialog.querySelector(s),all=s=>[...dialog.querySelectorAll(s)];
  let data,role='designer',busy=false,rank=[],results=[],ready=[],selected=new Set(),confirmId;
  const items=()=>data.catalog.filter(a=>a.role===role);
  const connected=a=>role==='designer'?data.designers.find(d=>d.id===a.id):results.find(r=>r.id===a.id&&r.ok);
  const launchTool=id=>role==='designer'?canvasAgent(data.designers.find(d=>d.id===id),data.designModels):tools.find(t=>t.id===id);
  const available=()=>items().filter(a=>!connected(a));
  const allDesignersReady=()=>role==='designer' && ready.length>1 && ready.length===data.designers.length;
  const notice=(text,error=false)=>{
    q('.as-result').textContent=text;
    q('.as-result').classList.toggle('as-error',error);
  };
  function close(){
    if(!busy)dialog.close();
  }
  dialog.addEventListener('close',()=>dialog.remove());
  dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  dialog.addEventListener('keydown',e=>e.stopPropagation());
  q('[data-dismiss]').onclick=q('[data-back]').onclick=close;
  function buttons(){
    const count=selected.size;
    const add=q('[data-add]');
    add.disabled=busy||(!count&&!ready.length);
    add.textContent=busy?'Working…':count?'Add '+count+(count===1?' agent':' agents'):!onChoose && ready.length?'Back to parallel run':
      allDesignersReady()?'Use all '+ready.length+' designers':ready.length>1?'Back to New session':ready.length?'Use '+ready[0].label:'Add';
    q('[data-back]').textContent=ready.length?'Done':'Back';
    q('[data-back]').hidden=!count && (onChoose ? ready.length>1 && !allDesignersReady() : !!ready.length);
    q('[data-all]').hidden=!available().length;
    q('[data-all]').textContent=available().length===count?'Clear selection':'Select all';
  }
  function draw(){
    for(const b of all('[data-role]'))b.setAttribute('aria-pressed',String(b.dataset.role===role));
    const order=a=>rank.includes(a.id)?rank.indexOf(a.id):rank.length;
    q('.as-list').innerHTML=items().sort((a,b)=>order(a)-order(b)).map(a=>{
      const saved=connected(a),error=results.find(r=>r.id===a.id&&!r.ok)?.error;
      return `<div class="as-card" data-id="${esc(a.id)}">
        <label>${stamp(a.id)}
          <span><b>${esc(a.label)}</b>${saved?`<small>Ready · ${esc(saved.version)}</small>`:''}
          <span>${esc(a.description)}</span></span>
          ${saved?'':`<input type="checkbox" value="${esc(a.id)}" ${selected.has(a.id)?'checked':''}>`}
        </label>
        ${error?`<div class="as-error">${esc(error)}</div>`:''}
        ${!saved?'':`<div class="as-config">
          ${onChoose?'<button data-use>Use</button>':''}
          <label>Model<select data-default-model aria-label="Default model for ${esc(a.label)}"></select></label>
          <label>Effort<select data-default-effort aria-label="Default effort for ${esc(a.label)}"></select></label>
          ${role==='designer'?`<button data-remove>${confirmId===a.id?'Confirm removal':'Remove'}</button>`:
            launchTool(a.id)?.configured?'<button data-reset>Reset</button>':''}
        </div>`}
      </div>`;
    }).join('');
    for(const card of all('.as-card:has([data-default-model])')){
      const picker=modelPicker(card.querySelector('[data-default-model]'),card.querySelector('[data-default-effort]'));
      const tool=launchTool(card.dataset.id);
      picker.set(tool || {});
      card.querySelector('[data-default-model]').onchange=()=>picker.levels();
      if(!tool?.models?.length && role==='coding')card.querySelector('[data-default-model]').disabled=true;
    }
    q('.as-about').textContent=role==='designer'
      ? 'Canvas · Uses private Hermes sessions on the controller. Setup verifies each profile and prepares Hermes if missing. Spark is the default. The selected provider receives briefs, context and previews.'
      : 'Terminal · Checks '+deviceLabel+' and installs missing CLIs there. Existing versions and sign-ins are kept. A provider login may still be required.';
    buttons();
  }
  async function run(text,work){
    if(busy)return;
    busy=true;
    dialog.setAttribute('aria-busy','true');
    const controls=all('input,select,button').filter(el=>!el.disabled);
    controls.forEach(el=>el.disabled=true);
    notice(text);
    try {await work();}
    catch(e){notice(e.message||'Setup failed. Please retry.',true);}
    finally{
      busy=false;
      dialog.removeAttribute('aria-busy');
      controls.forEach(el=>el.disabled=false);
      if(data && dialog.isConnected)draw();
    }
  }
  function reset(next){
    role=next;rank=[];ready=[];confirmId=null;selected.clear();notice('');
  }
  for(const b of all('[data-role]'))b.onclick=()=>{if(data){reset(b.dataset.role);draw();}};
  q('[data-all]').onclick=()=>{
    if(!data)return;
    selected=selected.size===available().length?new Set():new Set(available().map(a=>a.id));
    draw();
  };
  q('.as-find').onsubmit=e=>{
    e.preventDefault();
    const intent=q('.as-find input').value.trim();
    if(!intent||!data)return;
    run('Finding agents…',async()=>{
      const {ids,planned}=await post({action:'find',intent});
      const first=data.catalog.find(a=>a.id===ids[0]);
      if(!first){
        reset(role);
        notice('No match in the catalog. Choose a role below.',true);
        return;
      }
      reset(first.role);rank=ids;
      selected=new Set(available().filter(a=>ids.includes(a.id)).map(a=>a.id));
      notice(planned?'Suggested matches selected. You can change the selection.':'Model unavailable. Showing catalog matches.');
    });
  };
  function change(response){
    if(response.tools){
      tools=response.tools;
      if(dialog.isConnected)onTools(tools);
      return;
    }
    data.designers=response.designers;
    if(dialog.isConnected)onChange(data.designers);
  }
  function use(id,multiple=false){
    if(busy)return;
    close();
    onChoose(id,multiple);
  }
  q('.as-list').onchange=e=>{
    const el=e.target,id=el.closest('[data-id]')?.dataset.id;
    if(el.matches('input')){
      if(el.checked)selected.add(id);else selected.delete(id);
      buttons();
    }else if(el.matches('select'))run('Saving the model…',async()=>{
      const card=el.closest('.as-card');
      const model=card.querySelector('[data-default-model]').value;
      const effort=card.querySelector('[data-default-effort]').value || null;
      change(await post({action:'configure',id,model,effort}));
      notice('Saved for new sessions. Existing sessions keep their settings.');
    });
  };
  q('.as-list').onclick=e=>{
    const id=e.target.closest('[data-id]')?.dataset.id;
    if(e.target.matches('[data-use]'))use(id);
    if(e.target.matches('[data-reset]'))return run('Restoring defaults…',async()=>{
      change(await post({action:'reset',id}));
      notice('New sessions will follow the current defaults.');
    });
    if(!e.target.matches('[data-remove]'))return;
    if(confirmId!==id){
      confirmId=id;notice('Remove from New session? Existing designs, versions and the shared runtime will be kept.');draw();return;
    }
    run('Removing…',async()=>{
      change(await post({action:'remove',id}));
      results=results.filter(r=>r.id!==id);ready=ready.filter(a=>a.id!==id);
      confirmId=null;notice('Removed from New session. You can add it again here.');
    });
  };
  q('[data-add]').onclick=()=>{
    if(!selected.size && ready.length){
      if(!onChoose)return close();
      if(allDesignersReady())return use(ready[0].id,true);
      return ready.length===1?use(ready[0].id):close();
    }
    const ids=[...selected];
    run('Preparing and verifying '+ids.length+(ids.length===1?' agent…':' agents…'),async()=>{
      const result=await post({action:'add',ids,...(role==='coding'?{device}:{})});
      change(result);
      if(role==='coding' && result.results.some(r=>r.ok))window.dispatchEvent(new CustomEvent('aios:cli-changed',{detail:{device}}));
      results=[...results.filter(r=>!ids.includes(r.id)),...result.results];
      ready=ids.flatMap(id=>items().filter(a=>a.id===id&&connected(a)));
      selected=new Set(ids.filter(id=>!ready.some(a=>a.id===id)));
      if(selected.size)notice(ready.length+' ready. Retry the marked agents.',true);
      else notice((result.planned?'':'Used the built-in setup. ')+(result.installedRuntime?'Installed Hermes ACP. ':'')+ready.length+(ready.length===1?' agent is':' agents are')+
        ' ready. Keep the defaults or choose a model above.');
    });
  };
  dialog.showModal();
  run('Loading available agents…',async()=>{
    data=await api(endpoint+(device?'?'+new URLSearchParams({device}):''));
    results=data?.installed || [];
    if(!Array.isArray(data?.catalog)||!Array.isArray(data?.designers)){data=null;throw Error('Agent catalog unavailable. Reopen to retry.');}
    change(data);notice('');
  });
}
