import {escapeHtml as esc} from './common.js';
import {glyph} from './workspace-ui.js';

// Only an explicit folder read touches Documents. Page changes and searches
// use the controller's saved index, even if the Mac has gone offline.
export function mountProjectFolder(root,call,signal) {
  const q=s=>root.querySelector(s);
  root.innerHTML=`<summary>Project files · <b></b></summary>
    <div class="dc-folder-source"><small></small><button type="button" data-index>Read folder</button></div>
    <div role="status"></div>
    <div data-filters hidden>
      <input type="search" maxlength="256" aria-label="Filter project files" placeholder="Search project files">
      <label><input type="checkbox"> Include dependencies</label>
    </div>
    <div data-pager hidden><button type="button" data-prev>Previous</button><span></span><button type="button" data-next>Next</button></div>
    <div data-entries></div>`;
  const entries=q('[data-entries]'),status=q('[role=status]'),refresh=q('[data-index]');
  const search=q('input[type=search]'),deps=q('input[type=checkbox]'),pager=q('[data-pager]');
  const prev=q('[data-prev]'),next=q('[data-next]');
  let project,catalog,checked=false,epoch=0,timer;
  const size=bytes=>bytes<1024?bytes+' B':bytes<1048576?Math.ceil(bytes/1024)+' KB':(bytes/1048576).toFixed(1)+' MB';
  function render() {
    const {total,dependencies,matches,page,pages,files,partial,checkedAt}=catalog;
    entries.innerHTML=files.map(f=>`<button type="button" data-project-file="${esc(f.token)}" ${f.downloadable?'':'disabled'}>
      ${glyph(f.downloadable?'download':'file')}<span>${esc(f.path)}</span><small>${size(f.size)}</small></button>`).join('');
    q('[data-filters]').hidden=!total;
    q('label').hidden=!dependencies;
    pager.hidden=pages<=1;
    prev.disabled=page===0;next.disabled=page+1>=pages;
    q('[data-pager] span').textContent=(page+1)+' / '+pages;
    status.textContent=[
      total?(matches===total?total:matches+' of '+total)+' files':
        partial?'No readable files':'No visible files in this folder',
      partial?'Partial list':'','Indexed '+new Date(checkedAt).toLocaleString()
    ].filter(Boolean).join(' · ');
  }
  async function request(task) {
    if(!project)return;
    const token=++epoch;
    refresh.disabled=entries.inert=pager.inert=true;
    try {
      const result=await task();
      if(signal.aborted || epoch!==token)return;
      if(result?.projectIndex){
        catalog=result.projectIndex;
        refresh.textContent='Refresh';
        render();
      }else if(catalog)render();
      else status.textContent='Read file names and sizes from this Mac. Files stay in the original folder.';
    } catch(e){
      if(!signal.aborted && epoch===token)status.textContent=e.message+(catalog?' Showing the saved list.':'');
    } finally {
      if(epoch===token)refresh.disabled=entries.inert=pager.inert=q('[data-filters]').inert=false;
    }
  }
  function list(page=0,savedOnly=true) {
    clearTimeout(timer);
    if(!savedOnly)q('[data-filters]').inert=true;
    status.textContent=savedOnly?'Checking saved list…':'Reading folder on Mac…';
    void request(()=>call('projectFiles',{project,savedOnly,page,query:search.value,dependencies:deps.checked}));
  }
  root.ontoggle=()=>{
    if(!root.open || checked)return;
    checked=true;
    list();
  };
  refresh.onclick=()=>list(0,false);
  search.oninput=()=>{clearTimeout(timer);timer=setTimeout(()=>list(),300);};
  deps.onchange=()=>list();
  prev.onclick=()=>list(catalog.page-1);
  next.onclick=()=>list(catalog.page+1);
  entries.onclick=e=>{
    const b=e.target.closest('[data-project-file]');
    if(b && !b.disabled)void request(()=>call('projectFile',{project,file:b.dataset.projectFile}));
  };
  signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  return name=>{
    if(name===project)return;
    epoch++;
    clearTimeout(timer);
    project=name;
    root.hidden=!project;
    root.open=checked=refresh.disabled=entries.inert=pager.inert=q('[data-filters]').inert=false;
    catalog=null;
    entries.replaceChildren();
    q('[data-filters]').hidden=pager.hidden=true;
    search.value='';deps.checked=false;
    refresh.textContent='Read folder';
    q('summary b').textContent=name || '';
    q('small').textContent='~/Documents/ChatGPT/'+(name || '');
  };
}
