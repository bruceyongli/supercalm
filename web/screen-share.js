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

export function mountScreenShare(card,lifetime){
  card.innerHTML=`
    <div class="ob-row"><b>Private screen</b><span class="ob-ver" role="status">Checking access…</span>
      <button type="button" class="dk-new" data-share hidden>Share this screen</button>
      <button type="button" data-view hidden>View screen</button>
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
        guide.textContent='In Supercalm on '+mac+', click Share this screen and approve the picker. macOS Screen Sharing alone cannot start this connection. Keep both panels open.';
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
        guide.textContent='Keep this panel open. On your other device choose View screen within ten minutes.';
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
      'Approve a window or display here and keep this panel open. Select View screen on the other device within ten minutes.':
      'Choose View screen here. On '+mac+', open Supercalm in Chrome and approve Share this screen. Leave both panels open.';
    view.classList.toggle('dk-new',!local);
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
    q('[role=status]').textContent='ChatGPT · '+desktop.state();
    q('[data-connect]').onclick=async e=>{
      e.currentTarget.disabled=true;
      q('[role=status]').textContent='Connecting…';
      await desktop.connect();
      q('[role=status]').textContent='ChatGPT · '+desktop.state();
      q('[data-connect]').disabled=false;
    };
  }
  const mac=location.hostname.split('.')[0];
  if(device==='local' || device.toLowerCase()===mac.toLowerCase())mountScreenShare(q('#st-screen'),ctrl.signal);
  else q('#st-screen').textContent='Private screen sharing is available on the controller ('+mac+') only.';
  dialog.showModal();
}
