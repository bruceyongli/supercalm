import { createPreview, escapeHtml as esc } from './common.js';
import { hasFilePayload, captureTransferredFiles } from './composer-files.js';
import { installPageDrop } from './workspace-ui.js';
import { referenceImage } from './design-transfer.js';

// Keep pending reference images in this tab while navigating. Only a re-encoded
// reference travels with a generation request. No binary data goes into history.
const references = new Map();
export function mountDesignReference({root,signal,draftKey,revealDraft,fail,updateComposer}) {
  const q=s=>root.querySelector(s);
  const list=q('#attachments'),picker=q('#file-input');
  let active, reading;
  picker.multiple=false;
  picker.accept='image/png,image/jpeg,image/webp';
  q('[data-choose-files]').lastChild.textContent='One reference image';
  function paint(){
    const item=references.get(active);
    list.hidden=!item && !reading;
    list.replaceChildren();
    if(reading)list.textContent='Preparing reference image…';
    else if(item){
      list.innerHTML=`<div class="asset-card attachment-chip ready">
        <button class="asset-card-open" type="button" title="Preview reference">
          <div class="asset-card-preview image"><img class="asset-card-image" alt="Reference image"></div>
          <div class="asset-card-name">${esc(item.name)}</div>
          <div class="asset-card-meta">Reference</div>
        </button>
        <div class="asset-card-actions"><button type="button" class="attachment-remove btn ghost sm" aria-label="Remove reference">×</button></div>
      </div>`;
      list.querySelector('img').src=item.url;
      list.querySelector('.asset-card-open').onclick=()=>{
        const preview=createPreview(item.name,{signal});
        const img=new Image();
        img.className='asset-detail-image';
        img.alt=item.name;
        img.src=item.url;
        preview.content.append(img);
      };
      list.querySelector('.attachment-remove').onclick=()=>{references.delete(active);paint();};
    }
    updateComposer();
  }
  async function add(sources){
    if(!active || reading || sources.length!==1 || references.has(active))return fail(Error('Attach one reference image at a time. Remove the current image to replace it.'));
    const pending=reading=new AbortController();
    paint();
    try {
      const file=await sources[0].read({signal:pending.signal,limit:16000000});
      const url=await referenceImage(file);
      if(!pending.signal.aborted)references.set(active,{url,name:file.name});
    }catch(e){if(!pending.signal.aborted)fail(e);}
    finally{if(reading===pending){reading=null;paint();}}
  }
  const receive=dt=>{try{void add(captureTransferredFiles(dt));}catch(e){fail(e);}};
  picker.onchange=()=>{receive(picker);picker.value='';};
  q('#reply').addEventListener('paste',event=>{
    if(!hasFilePayload(event))return;
    event.preventDefault();
    receive(event.clipboardData);
  },{signal});
  installPageDrop(root,signal,hasFilePayload,receive,revealDraft);
  signal.addEventListener('abort',()=>reading?.abort(),{once:true});
  return {
    pending:()=>!!reading,
    value:()=>references.get(active)?.url,
    consume(url){
      if(url && url===references.get(active)?.url){references.delete(active);paint();}
    },
    restore(from){
      if(!from){reading?.abort();reading=null;}
      active=draftKey();
      if(from && references.has(from) && !references.has(active)){
        references.set(active,references.get(from));
        references.delete(from);
      }
      paint();
    },
  };
}
