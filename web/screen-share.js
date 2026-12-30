import {newPeer,gatherDescription} from './direct-protocol.js';
import {checkScreenPath,screenDescription} from './screen-protocol.js';

async function signal(body,signal) {
  const response=await fetch('api/screen/share',{
    method:'POST',redirect:'error',cache:'no-store',signal,
    headers:{'content-type':'application/json','x-aios-screen':'1'},
    body:JSON.stringify(body),
  });
  const result=await response.json();
  if(!response.ok)throw Error(result.error || 'Screen setup failed.');
  return result;
}

// Native connections use the target Mac's own login, never a Supercalm
// credential or an untrusted URL. Only a real user click opens a viewer.
export function mountMacAccess(card,lifetime,selected){
  const mac=location.hostname.split('.')[0];
  const macViewer=/Mac/.test(navigator.platform) && navigator.maxTouchPoints<2;
  card.innerHTML=`
    <div class="ob-row"><b>Remote desktop</b>
      <select aria-label="Remote Mac" hidden></select>
      <span class="ob-ver" aria-live="polite" data-service>Checking Mac…</span>
      <button type="button" data-refresh-mac>Check again</button></div>
    <p class="ob-fine" data-hint></p>
    <div class="mac-address" hidden>
      <code></code><button type="button" data-copy-host>Copy address</button>
      <a class="dk-new" data-open-mac hidden>Open Screen Sharing ↗</a>
    </div>
    <details hidden><summary>How to connect from another device</summary>
      <p>Connect the viewing device to Tailscale. Use a Mac account allowed under System Settings → General → Sharing → Screen Sharing.</p>
      <p><b>Mac</b> · Choose Open Screen Sharing, then sign in as a registered user. Or press ⌘K in Finder and enter <code data-finder></code>.</p>
      <p><b>iPhone, iPad, Android, Windows or Linux</b> · Add the copied address in a viewer that supports Apple Screen Sharing with Mac account authentication. Use port 5900 if asked. A viewer that accepts only a VNC password won’t work with Mac sign-in.</p>
      <p>Sign in only in your viewer. You can close Supercalm after connecting.</p>
    </details>`;
  const q=s=>card.querySelector(s),select=q('select'),status=q('[data-service]'),hint=q('[data-hint]');
  const address=q('.mac-address'),open=q('[data-open-mac]'),copy=q('[data-copy-host]'),details=q('details');
  if(!macViewer){
    copy.classList.add('dk-new');
    open.className='dk-reply-btn';
    open.textContent='Open in viewer ↗';
  }
  let request;
  async function check(){
    request?.abort();
    const ctrl=request=new AbortController();
    status.textContent='Checking Mac…';
    status.removeAttribute('data-on');
    hint.textContent='';
    address.hidden=details.hidden=open.hidden=true;
    open.removeAttribute('href');
    copy.textContent='Copy address';
    q('[data-refresh-mac]').disabled=true;
    const device=selected || select.value || 'local';
    try {
      const result=await signal({action:'mac',device},ctrl.signal);
      if(ctrl.signal.aborted)return;
      const {host,sharing,here,devices}=result;
      if(result.device!==device || typeof host!=='string' ||
        !/^[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9-]+\.ts\.net$/.test(host) ||
        host.slice(host.indexOf('.'))!==location.hostname.slice(mac.length))throw Error('Could not verify this Mac’s Tailscale address.');
      if(!selected){
        select.replaceChildren(...devices.map(id=>new Option(id==='local'?mac+' · Controller':id,id)));
        select.value=device;
        select.hidden=devices.length<2;
      }
      const ready=sharing==='listening';
      status.textContent=ready?'Screen Sharing on':sharing==='off'?'Screen Sharing off':sharing==='offline'?'Offline':'Status unavailable';
      if(ready)status.dataset.on='';
      const label=host.split('.')[0];
      hint.textContent=ready?(here?
        'This Mac is set up. On your other device, open Supercalm → Settings → Remote access and select '+label+'. You can close this tab.':
        macViewer?'Open Apple’s app over Tailscale. Sign in as a registered user with an allowed Mac account. No approval needed on '+label+'.':
        'Connect to Tailscale, then copy this address into a viewer that supports Mac account sign-in. No approval needed on '+label+'.'):
        sharing==='offline'?'Reconnect this Mac to Tailscale and check again.':
        'On '+label+', check System Settings → General → Sharing → Screen Sharing. Allow only the Mac accounts you use, then check again.';
      address.hidden=details.hidden=false;
      q('code').textContent=host;
      q('[data-finder]').textContent='vnc://'+host;
      if(ready && !here){
        open.href='vnc://'+host;
        open.hidden=false;
      }
      copy.onclick=async()=>{
        try {
          await navigator.clipboard.writeText(host);
          if(!ctrl.signal.aborted)copy.textContent='Copied';
        } catch {
          if(ctrl.signal.aborted)return;
          const range=document.createRange();
          range.selectNodeContents(q('code'));
          const selection=getSelection();
          selection.removeAllRanges();selection.addRange(range);
          copy.textContent='Copy selected text';
        }
      };
    }catch(error){
      if(!ctrl.signal.aborted){status.textContent='Unavailable';hint.textContent=error.message;}
    }finally{
      if(!ctrl.signal.aborted)q('[data-refresh-mac]').disabled=false;
    }
  }
  lifetime.addEventListener('abort',()=>request?.abort(),{once:true});
  select.onchange=q('[data-refresh-mac]').onclick=check;
  void check();
}

export function mountScreenShare(card,lifetime){
  card.innerHTML=`
    <div class="ob-row"><b>Browser sharing</b><span class="ob-ver" role="status">Checking access…</span>
      <button type="button" data-share hidden>Share this screen</button>
      <button type="button" data-view hidden>Join shared screen</button>
      <button type="button" data-stop hidden>Stop sharing</button>
    </div>
    <p class="ob-fine" data-guide>Start sharing from an unlocked controller Mac.</p>
    <p class="ob-fine">Direct WebRTC · One viewer · Video only · 30 minutes</p>
    <video aria-label="Shared screen" playsinline autoplay muted controls hidden></video>`;
  const q=s=>card.querySelector(s);
  const status=q('[role=status]'),share=q('[data-share]'),view=q('[data-view]'),stop=q('[data-stop]'),video=q('video');
  const guide=q('[data-guide]');
  const mac=location.hostname.split('.')[0];
  let active,local=false,instructions=guide.textContent;
  function idle(message) {
    status.textContent=message;
    guide.textContent=instructions;
    share.hidden=!local;
    view.hidden=false;
    stop.hidden=true;
    card.removeAttribute('data-live');
    video.srcObject=null;
    video.hidden=true;
  }
  function finish(message='Screen sharing ended.') {
    active?.abort();
    active=null;
    idle(message);
  }
  lifetime.addEventListener('abort',()=>finish(),{once:true});
  window.addEventListener('pagehide',()=>finish(),{signal:lifetime});
  stop.onclick=()=>finish();
  share.onclick=()=>start(true);
  view.onclick=()=>start(false);

  async function start(publishing){
    if(lifetime.aborted || active || (publishing && !local))return;
    const ctrl=active=new AbortController();
    const {signal:cancel}=ctrl;
    share.hidden=view.hidden=true;
    stop.hidden=false;
    stop.textContent=publishing?'Stop sharing':'Disconnect';
    const end=message=>{if(!cancel.aborted)finish(message);};
    let stream,pc,deadline,monitor,ticket;
    cancel.addEventListener('abort',()=>{
      clearTimeout(deadline);
      clearInterval(monitor);
      pc?.close();
      if(ticket)void signal({action:'leave',ticket}).catch(()=>{});
      stream?.getTracks().forEach(track=>track.stop());
    },{once:true});
    try {
      if(publishing){
        status.textContent='Choose a window or display…';
        stream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:{ideal:15,max:30}},audio:false});
        if(cancel.aborted){stream.getTracks().forEach(track=>track.stop());return;}
        const [track]=stream.getVideoTracks();
        if(!track || track.readyState!=='live')throw Error('No screen selected.');
        track.onended=()=>end();
        track.contentHint='detail';
      }
      let offer;
      if(!publishing){
        status.textContent='Waiting for '+mac+'…';
        guide.textContent='Someone at '+mac+' must open Settings → Remote access in Supercalm, choose Share this screen, then select a window or display. If you’re away, use Remote desktop instead.';
        stop.textContent='Cancel';
        for(let n=0;n<6;n++){
          const result=await signal({action:'view',wait:true},cancel);
          if(result.waiting)continue;
          ({offer,ticket}=result);
          break;
        }
        cancel.throwIfAborted();
        if(!offer)return end('No invitation received in two minutes. Check the Mac and try again.');
        stop.textContent='Disconnect';
      }
      status.textContent='Connecting…';
      pc=newPeer();
      const connectTimeout=()=>end('No direct UDP connection. Check both networks and try again.');
      deadline=setTimeout(connectTimeout,publishing?620000:25000);
      const sender=publishing && pc.addTransceiver('video',{direction:'sendonly'}).sender;
      let ready=false;
      pc.onconnectionstatechange=async()=>{
        if(cancel.aborted)return;
        if(['closed','disconnected','failed'].includes(pc.connectionState))return ready?end():connectTimeout();
        if(pc.connectionState!=='connected' || ready)return;
        ready=true;
        try {
          await checkScreenPath(pc);
          if(cancel.aborted)return;
          // No pixels leave the Mac before identity, DTLS and the selected
          // candidate pair have all been verified.
          if(publishing)await sender.replaceTrack(stream.getVideoTracks()[0]);
          else {
            const track=pc.getReceivers()[0]?.track;
            if(track?.kind!=='video')throw Error('No video');
            track.onended=()=>end();
            video.srcObject=new MediaStream([track]);
            video.hidden=false;
            await video.play();
          }
          if(cancel.aborted)return;
          clearTimeout(deadline);
          deadline=setTimeout(()=>end('30 minutes elapsed. Start a new share to continue.'),1800000);
          // After a peer stops, the selected pair can disappear before
          // connectionstatechange. Both events end an established share.
          monitor=setInterval(()=>checkScreenPath(pc).catch(()=>end()),3000);
          card.dataset.live='';
          status.textContent=publishing?'Sharing with one viewer':'Live · View only';
          guide.textContent=publishing?
            'Keep this panel open. Leaving it stops sharing.':
            'Disconnect to end screen sharing on both devices.';
        }catch {connectTimeout();}
      };
      if(publishing) {
        const offer=await gatherDescription(pc);
        cancel.throwIfAborted();
        status.textContent='Waiting for one viewer…';
        guide.textContent='Keep this panel open. On your other device choose Join shared screen within ten minutes.';
        const {answer}=await signal({action:'publish',offer},cancel);
        cancel.throwIfAborted();
        status.textContent='Verifying direct connection…';
        clearTimeout(deadline);
        deadline=setTimeout(connectTimeout,20000);
        await pc.setRemoteDescription(screenDescription(answer,'answer'));
      } else {
        await pc.setRemoteDescription(screenDescription(offer,'offer'));
        const answer=await gatherDescription(pc);
        await signal({action:'answer',answer,ticket},cancel);
        ticket=null;
      }
    } catch(error) {
      end(error.name==='NotAllowedError'?'Sharing cancelled or screen recording permission denied.':error.message || 'Screen connection failed.');
    }
  }
  signal({action:'status'},lifetime).then(({publisher,state})=>{
    if(lifetime.aborted)return;
    local=publisher && window.top===window && !!navigator.mediaDevices?.getDisplayMedia;
    instructions=local?
      'For a temporary view-only session, choose Share this screen and select a window or display. Keep this panel open.':
      'Requires someone at '+mac+' to select a screen in Supercalm. For unattended access, use Remote desktop above.';
    idle(state==='available'?'Invitation ready':state==='joining'?'Viewer connecting…':local?'Ready to share':'View only');
  }).catch(error=>{if(!lifetime.aborted)status.textContent=error.message;});
}

// Keep the current session mounted, including private drafts and its scroll position.
export function openDevicePanel(shell,device,lifetime,desktop){
  if(lifetime.aborted || shell.querySelector('.device-screen'))return;
  const dialog=document.createElement('dialog');
  dialog.className='device-screen sys';
  dialog.setAttribute('aria-label','Device connection');
  dialog.innerHTML=`<div class="sys-line"><strong></strong><button type="button" data-close>Close</button></div>
    <div class="ob-row" data-chat hidden><span role="status" class="ob-ver"></span>
      <button type="button" data-connect>Reconnect ChatGPT</button></div>
    <div class="ob-card" data-mac-access></div>
    <div class="ob-card" id="st-screen"></div>`;
  const ctrl=new AbortController(),q=s=>dialog.querySelector(s);
  const close=()=>{ctrl.abort();dialog.remove();lifetime.removeEventListener('abort',close);};
  q('strong').textContent=device+' · Device';
  q('[data-close]').onclick=()=>dialog.close();
  dialog.onclose=close;
  lifetime.addEventListener('abort',close,{once:true});
  shell.append(dialog);
  if(desktop){
    q('[data-chat]').hidden=false;
    const status=q('[data-chat] [role=status]'),connect=q('[data-connect]');
    desktop.watchDevice((state,disabled)=>{
      status.textContent='ChatGPT · '+state;
      connect.disabled=disabled;
    },ctrl.signal);
    connect.onclick=()=>desktop.connect();
  }
  const mac=location.hostname.split('.')[0];
  mountMacAccess(q('[data-mac-access]'),ctrl.signal,device);
  if(device==='local' || device.toLowerCase()===mac.toLowerCase())mountScreenShare(q('#st-screen'),ctrl.signal);
  else q('#st-screen').hidden=true;
  dialog.showModal();
}
