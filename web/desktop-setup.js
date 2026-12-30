// This wizard requests only app-specific actions on the chosen Mac. No URL
// parameter can create a session, grant permission or send the first message.
import {api,escapeHtml as esc} from './common.js';
import {navigate} from './navigation.js';
import {desktopRequest,desktopURL,rememberDevices,registeredDesktop,temporaryDesktopError} from './desktop-client.js';

const option=(id,label)=>`<option value="${esc(id)}">${esc(label)}</option>`;
export function openDesktopSetup({mode='setup',device='',projectHint,host=document.body,signal,onOpen,onClose,onDone}={}) {
  if(signal?.aborted || document.querySelector('dialog.dc-connect'))return;
  const modal=document.createElement('dialog');
  modal.className='dc-connect st-ui';
  modal.setAttribute('aria-labelledby','dc-connect-title');
  modal.innerHTML=`<div class="dc-wiz-head"><div><small>General agent</small><h2 id="dc-connect-title">ChatGPT Desktop</h2></div>
    <button data-exit type="button" aria-label="Close setup">×</button></div>
    <ol class="dc-steps"><li>Mac</li><li>Access</li><li>Session</li></ol>
    <label class="dc-wiz-mac">Run ChatGPT on<select data-device aria-label="ChatGPT Mac"></select></label>
    <div data-body></div><p data-progress role="status"></p>
    <div class="dc-wiz-foot"><button data-retry>Check again</button><button data-next class="st-primary" hidden></button></div>`;
  host.append(modal);
  const q=s=>modal.querySelector(s);
  const body=q('[data-body]'),mac=q('[data-device]'),progress=q('[data-progress]'),next=q('[data-next]'),retry=q('[data-retry]');
  const ctrl=new AbortController();
  let unlockTimer;
  let devices=[],busy=false,writing=false,opened=false,checking=false,overview;
  // A device refresh rebuilds the form. Keep its private inputs only in
  // this dialog, scoped to the Mac that will receive the operation.
  const forms=new Map();
  function formFor(device) {
    if(!forms.has(device)) {
      const hint=(projectHint?.fromProject || projectHint?.device===device) && projectHint?.project;
      const matches=hint && overview?.projects?.filter(p=>p.title.normalize('NFC').trim()===hint.normalize('NFC').trim());
      forms.set(device,{project:hint?(matches?.length===1?matches[0].id:'missing'):'',url:''});
    }
    return forms.get(device);
  }
  const call=(action,fields)=>desktopRequest(mac.value,action,fields,ctrl.signal);
  const live=()=>modal.open && modal.isConnected && !ctrl.signal.aborted;
  function close() {
    if(ctrl.signal.aborted)return;
    ctrl.abort();
    clearTimeout(unlockTimer);
    modal.close();
    modal.remove();
    if(!opened)onClose?.();
    window.dispatchEvent(new Event('aios:desktop-setup'));
  }
  signal?.addEventListener('abort',close,{once:true,signal:ctrl.signal});
  window.addEventListener('aios:navigate',close,{once:true,signal:ctrl.signal});
  modal.oncancel=e=>{e.preventDefault();if(!writing)close();};
  modal.onkeydown=e=>e.stopPropagation();
  q('[data-exit]').onclick=close;
  function step(i) {
    [...modal.querySelectorAll('li')].forEach((li,j)=>{
      li.dataset.done=String(j<i);
      if(j===i)li.setAttribute('aria-current','step');else li.removeAttribute('aria-current');
    });
  }
  function page(i,title,copy,button,handler) {
    step(i);
    body.innerHTML=`<h3>${esc(title)}</h3><p>${esc(copy)}</p>`;
    next.hidden=!button;
    next.textContent=button||'';
    next.onclick=handler || null;
    retry.textContent='Check again';
  }
  function downloadLink() {
    body.insertAdjacentHTML('beforeend','<a href="https://chatgpt.com/download/" rel="noreferrer" target="_blank">Get ChatGPT for Mac ↗</a>');
  }
  async function run(text,task,mutating=false) {
    if(busy || !live())return;
    busy=true;writing=mutating;
    body.inert=mac.disabled=retry.disabled=next.disabled=true;
    q('[data-exit]').disabled=writing;
    progress.textContent=text;
    progress.removeAttribute('data-error');
    try{
      await task();
      if(live())progress.textContent='';
    }catch(e){
      if(live()){
        if(checking)page(1,'Connection incomplete','Check the selected Mac, then try again.');
        progress.dataset.error='';
        progress.textContent=e.message || 'Check the selected Mac and try again.';
      }
    }finally{
      busy=writing=checking=false;
      body.inert=mac.disabled=retry.disabled=next.disabled=q('[data-exit]').disabled=false;
      if(q('[data-project]')?.value==='missing')next.disabled=true;
    }
  }
  const finish=result=>{
    if(!live() || result.device!==mac.value || !result.session?.id || desktopURL(result.device,result.session.id)==='./')throw Error('No conversation was confirmed.');
    opened=true;
    close();
    const target=desktopURL(result.device,result.session.id);
    if(target==='session'+location.search)window.dispatchEvent(new CustomEvent('aios:desktop-opened',{
      detail:new URLSearchParams(location.search).get('id'),
    }));
    if(onOpen)onOpen(result);
    else navigate(target);
  };
  function ready() {
    const form=formFor(mac.value);
    step(2);
    progress.textContent='';
    next.hidden=true;
    next.disabled=false;
    retry.textContent='Refresh';
    const create=mode==='new';
    const importing=mode==='import';
    body.innerHTML=`<div class="dc-verified">✓ Connected to ${esc(mac.selectedOptions[0].textContent)}</div>
      <div class="dc-mode"><button data-new aria-pressed="${create}">New session</button>
      <button data-import aria-pressed="${importing}">Import session</button></div>
      <div data-intent-view></div>`;
    q('[data-new]').onclick=()=>{mode='new';ready();};
    q('[data-import]').onclick=()=>{
      mode='import';
      if(overview.chats)return ready();
      void run('Checking the open conversation…',async()=>{
        overview=await call('list',{candidates:true});
        if(live())ready();
      });
    };
    const area=q('[data-intent-view]');
    if(create) {
      const projects=overview.projects||[];
      if(!overview.canStart){
        area.innerHTML='<p>Show the ChatGPT sidebar on your Mac, then choose Refresh to find the new chat button.</p>';
        return;
      }
      area.innerHTML=`<label>ChatGPT project<select data-project>${option('','Outside a project')}${projects.map(p=>option(p.id,p.title)).join('')}</select></label>
        <p>Review your first message before sending. Supercalm saves messages, cached history, activity and downloaded files for this chat.</p>`;
      const select=q('[data-project]');
      const missing=form.project && !projects.some(p=>p.id===form.project);
      if(missing) {
        const placeholder=new Option('Project unavailable — choose again', 'missing');
        placeholder.disabled=true;
        select.add(placeholder,0);
        area.insertAdjacentHTML('beforeend','<small>The selected project is no longer visible. Choose a project or refresh the sidebar.</small>');
      }
      select.value=missing?'missing':form.project;
      select.onchange=()=>{form.project=select.value;next.disabled=false;};
      next.hidden=false;
      next.disabled=!!missing;
      next.textContent='Create session';
      next.onclick=()=>run('Opening an empty ChatGPT composer…',async()=>{
        if(select.value==='missing')throw Error('Choose a project first.');
        finish(await call('new',{project:select.value}));
      },true);
    } else if(importing) {
      const rows=overview.chats||[];
      const current=overview.currentTitle || overview.chats?.find(c=>c.id===overview.active)?.title;
      const counts=new Map();
      for(const c of rows)counts.set(c.id,(counts.get(c.id)||0)+1);
      const visible=rows.filter(c=>counts.get(c.id)===1);
      area.innerHTML=`${current?'<button class="dc-current" data-current>Import open chat · '+esc(current)+'</button>':''}
        <form data-url><label>Private conversation link<input autocomplete="off" type="url" required placeholder="https://chatgpt.com/c/…"></label>
        <button class="st-primary">Import</button></form>
        <small>Open the conversation in ChatGPT first. Verification copies its private link to the Mac clipboard. Supercalm saves messages, cached history, activity and downloaded files only for linked chats.</small>
        ${visible.length?'<h3>Choose one chat from this Mac</h3><div class="dc-visible">'+visible.map(c=>`<button data-row="${esc(c.id)}">${esc(c.title)}${c.project?' · '+esc(c.project):''}</button>`).join('')+'</div>':''}`;
      const open=id=>run('Checking the conversation…',async()=>finish(await call('open',
        id==='current'?{id,currentTitle:current}:{id})),true);
      if(current)q('[data-current]').onclick=()=>open('current');
      for(const button of area.querySelectorAll('[data-row]'))button.onclick=()=>open(button.dataset.row);
      const input=q('[data-url] input');
      input.value=form.url;
      input.oninput=()=>{form.url=input.value;progress.textContent='';};
      q('[data-url]').onsubmit=e=>{
        e.preventDefault();
        const url=q('[data-url] input').value.trim();
        void run('Verifying the private link…',async()=>finish(await call('import',{url})),true);
      };
    } else {
      area.innerHTML='<p>ChatGPT Desktop is available on this Mac. Start a conversation or bring in a chat you already use.</p>';
      next.hidden=false;next.textContent='Back to sessions';
      next.onclick=()=>{
        const device=mac.value;
        opened=true;
        close();
        if(onDone)onDone({device});
        else navigate(desktopURL(device));
      };
    }
  }
  async function check(action='health') {
    clearTimeout(unlockTimer);
    checking=true;
    const device=devices.find(d=>d.id===mac.value);
    if(!device?.online)return page(0,'Choose an online Mac','Select a connected device. You can pair another Mac in Settings → Execution devices.');
    if(action!=='retryLock')page(1,'Checking ChatGPT','Verifying the helper and the current desktop.');
    const retry=()=>{
      if(!live() || device.id!==mac.value)return;
      if(document.hidden || busy){unlockTimer=setTimeout(retry,8000);return;}
      void run('',()=>check('retryLock'));
    };
    let result;
    try {
      result=await call(action==='setup'?'setup':'health',{
        wake:action==='health' && !document.hidden,lockCheck:action==='retryLock',
      });
    } catch(error) {
      if(!live())return;
      if(!['health','retryLock'].includes(action) || !temporaryDesktopError(error))throw error;
      unlockTimer=setTimeout(retry,8000);
      return page(0,'Reconnecting','Waiting for the selected Mac. Checking again automatically.');
    }
    const {health:h,registered}=result;
    if(!live())return;
    if(!h.supported)return page(0,'Choose a Mac','ChatGPT Desktop requires a Mac with a signed-in desktop.');
    if(h.locked){
      unlockTimer=setTimeout(retry,8000);
      if(h.inactive)return page(0,'Switch Mac user','Switch to the connected user on the Mac. Supercalm will check again automatically.');
      if(h.displayAsleep)return page(0,'Display asleep','Choose Check again to wake the Mac. Supercalm will reconnect when the desktop is available.');
      return page(0,'Unlock the Mac','macOS is locked. Leave ChatGPT open. Supercalm will reconnect after you unlock this Mac.');
    }
    if(!h.installed) {
      page(1,'Set up Supercalm Bridge','Install and sign in to ChatGPT on the selected Mac. Supercalm builds a local helper using Xcode Command Line Tools. The helper reads and controls ChatGPT with your permission.',
        'Set up on Mac',()=>run('Preparing the Mac helper…',()=>check('setup'),true));
      if(h.appFound===false)downloadLink();
      return;
    }
    if(!h.trusted)return page(1,'Allow Accessibility','On the selected Mac, go to System Settings → Privacy & Security → Accessibility. Enable Supercalm Bridge, then choose Check again.',
      'Request Accessibility',()=>run('Requesting permission on the Mac…',()=>check('setup'),true));
    if(!h.running){
      page(1,'Open ChatGPT','Open the ChatGPT desktop app, sign in and show its main window. Then choose Check again.');
      if(h.appFound===false)downloadLink();
      return;
    }
    if(!registered && action!=='register') {
      return page(1,'Verify the connection','Allow Supercalm to read the visible ChatGPT controls on this Mac. Verification does not send a message or change settings.',
        'Verify and add',()=>run('Verifying the ChatGPT window…',()=>check('register'),true));
    }
    overview=await call(registered?'list':'register',{candidates:mode==='import'});
    if(live())ready();
  }
  const load=()=>run('Checking devices…',async()=>{
    if(!devices.length){
      const data=await api('api/execution/devices',{signal:ctrl.signal});
      devices=data.devices||[];
      rememberDevices(devices);
      mac.innerHTML=devices.map(d=>option(d.id,d.label+(d.online?'':' (offline)'))).join('');
      const chosen=device?devices.find(d=>d.id===device):devices.find(d=>d.online&&registeredDesktop(d.id)) ||
        devices.find(d=>d.default&&d.online)||devices.find(d=>d.online);
      mac.value=chosen?.id||'';
    }
    await check();
  });
  retry.onclick=()=>{device=mac.value;devices=[];void load();};
  mac.onchange=()=>void load();
  modal.showModal();
  window.dispatchEvent(new Event('aios:desktop-setup'));
  void load();
}
