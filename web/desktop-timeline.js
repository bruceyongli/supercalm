// Render archived observations as plain text. No cache markup, links or
// embedded commands are interpreted by the browser.
export function mountTimeline(dialog,call){
  const q=s=>dialog.querySelector(s);
  const status=q('[role=status]'),list=q('[data-events]'),refresh=q('[data-sync]'),search=q('input');
  const labels={user:'You',reply:'ChatGPT',progress:'Progress',browser:'Computer use',tool:'Tool activity'};
  let generation=0, timer, syncing;
  const date=at=>new Date(at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
  async function load(offset=0){
    const request=++generation;
    try{
      const {catalog,events,more}=await call('timeline',{query:search.value,offset});
      if(request!==generation || !dialog.open)return;
      if(!offset)list.replaceChildren();
      status.textContent=catalog?'ChatGPT · '+catalog.title+' · Updated '+date(catalog.updated):'Saved desktop activity';
      if(!offset && !events.length)status.textContent=search.value?'No matching entries.':'No saved activity yet.';
      list.querySelector('[data-more]')?.remove();
      for(const event of events){
        const article=document.createElement('article'),label=document.createElement('strong');
        label.textContent=labels[event.kind]+' · '+date(event.at)+(event.observed?' · Observed on Mac':'');
        const body=document.createElement('p');
        body.textContent=event.text;
        article.append(label,body);
        list.append(article);
      }
      if(more){
        const button=document.createElement('button');
        button.dataset.more='';
        button.textContent='Load earlier entries';
        button.onclick=()=>load(offset+events.length);
        list.append(button);
      }
      if(!offset)list.scrollTop=0;
    }catch(e){if(request===generation)status.textContent=e.message;}
  }
  function sync(manual=false){
    if(syncing)return syncing;
    refresh.disabled=true;
    syncing=call('syncTimeline',{refresh:manual}).then(()=>{
      if(dialog.open)return load();
    }).catch(e=>{
      if(dialog.open)status.textContent='Showing saved entries. '+e.message;
    }).finally(()=>{refresh.disabled=false;syncing=null;});
    return syncing;
  }
  refresh.onclick=()=>sync(true);
  q('[data-close]').onclick=()=>dialog.close();
  dialog.onclose=()=>{generation++;clearTimeout(timer);};
  search.oninput=()=>{generation++;clearTimeout(timer);timer=setTimeout(()=>load(),200);};
  return {sync,open(){
    dialog.showModal();
    void load();
  }};
}
