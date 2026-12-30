import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {networkInterfaces} from 'node:os';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {registerScreen} from '../src/screen_share.js';
import {screenDescription,checkScreenPath} from '../web/screen-protocol.js';
import {directAddress,allowed} from '../web/direct-protocol.js';

assert(!allowed('POST','/aios/api/screen/share'));
const sdp=['v=0','m=video 9 UDP/TLS/RTP/SAVPF 96','a=sendonly',
  'a=fingerprint:sha-256 '+Array(32).fill('ab').join(':'),
  'a=candidate:1 1 udp 123 127.0.0.1 45000 typ host',
  'a=candidate:2 1 tcp 123 192.0.2.2 45000 typ host',
  'a=candidate:3 1 udp 123 192.0.2.3 45000 typ relay',
  'a=candidate:4 1 udp 123 192.0.2.4 45000 typ host',''].join('\r\n');
const offer={type:'offer',sdp},answer={type:'answer',sdp:sdp.replace('sendonly','recvonly')};
assert.deepEqual(screenDescription(offer,'offer').sdp.match(/^a=candidate:.*/gm),['a=candidate:4 1 udp 123 192.0.2.4 45000 typ host']);
for(const extra of ['m=audio 9 UDP/TLS/RTP/SAVPF 96','a=recvonly','m=application 9 UDP/DTLS/SCTP webrtc-datachannel'])
  assert.throws(()=>screenDescription({...offer,sdp:sdp+extra},'offer'));
await assert.rejects(checkScreenPath({getStats:async()=>new Map([
  ['t',{type:'transport',selectedCandidatePairId:'p'}],['p',{state:'succeeded',localCandidateId:'local',remoteCandidateId:'remote'}],
  ['local',{protocol:'udp',candidateType:'host',address:'127.0.0.1'}],
  ['remote',{protocol:'udp',candidateType:'host',address:'192.0.2.2'}],
])}));

const lan=Object.values(networkInterfaces()).flat().filter(n=>n.family==='IPv4' && !n.internal && directAddress(n.address)).map(n=>n.address);
let handler,published;
const json=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
registerScreen({route:(m,p,h)=>{handler=h;},json,lan:()=>lan,
  authorize:async req=>{
    const user=req.headers['x-fixture'];
    if(!user || req.headers['x-aios-screen']!=='1')throw Error();
    return {publisher:user==='host',ip:user};
  },
  readBody:async req=>{let body='';for await(const bytes of req)body+=bytes;
    if(JSON.parse(body).action==='publish')published?.();
    return body;
  },
});
const server=createServer(async(req,res)=>{
  if(req.url==='/aios/api/screen/share')return handler(req,res);
  if(/^\/aios\/(?:screen-share|screen-protocol|direct-protocol)\.js$/.test(req.url)){
    res.setHeader('content-type','text/javascript');
    return res.end(await readFile('web/'+req.url.split('/').pop()));
  }
  res.setHeader('content-type','text/html');
  res.end(`<base href="/aios/"><div id="card"></div><script type="module">
    import {mountScreenShare} from './screen-share.js';
    window.life=new AbortController();mountScreenShare(document.querySelector('#card'),life.signal);
  </script>`);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port+'/aios/';
const send=(action,user,fields={})=>fetch(base+'api/screen/share',{method:'POST',
  headers:{'x-fixture':user,'x-aios-screen':'1'},body:JSON.stringify({action,...fields})});
let browser;
try{
  assert.equal((await send('status','')).status,403);
  assert.equal((await send('publish','viewer',{offer})).status,403);
  const early=send('view','early',{wait:true});
  await new Promise(resolve=>setTimeout(resolve,80));
  const waiting=new Promise(r=>published=r);
  const publication=send('publish','host',{offer});
  await waiting;
  const initial=await (await early).json();
  assert(initial.ticket);
  assert.equal((await send('leave','other',{ticket:initial.ticket})).status,400);
  assert.equal((await send('status','viewer').then(r=>r.json())).state,'joining');
  assert.equal((await send('leave','early',{ticket:initial.ticket})).status,200);
  const {ticket}=await (await send('view','viewer')).json();
  assert(ticket);
  assert.equal((await send('view','second')).status,409);
  assert.equal((await send('answer','second',{ticket,answer})).status,403);
  assert.equal((await send('answer','viewer',{ticket,answer})).status,200);
  assert.equal((await publication).status,200);
  assert.equal((await send('answer','viewer',{ticket,answer})).status,403);
  if(lan.length){
    browser=await chromium.launch();
    const host=await browser.newPage({extraHTTPHeaders:{'x-fixture':'host'}});
    const viewer=await browser.newPage({extraHTTPHeaders:{'x-fixture':'viewer'}});
    const errors=[];
    for(const page of [host,viewer]){
      page.on('pageerror',e=>errors.push(e.message));
      await page.addInitScript(()=>{
        // No real screen capture, device prompt, or external STUN in tests.
        const Peer=RTCPeerConnection;
        window.RTCPeerConnection=class extends Peer{constructor(){super({iceServers:[]});window.peer=this;}};
        window.picks=0;
        navigator.mediaDevices.getDisplayMedia=async opts=>{
          if(opts.audio!==false || !navigator.userActivation.isActive)throw Error('Capture requires a click');
          window.picks++;
          const canvas=document.createElement('canvas');
          canvas.width=640;canvas.height=360;
          const ctx=canvas.getContext('2d');
          setInterval(()=>{ctx.fillStyle='#216d53';ctx.fillRect(0,0,640,360);},100);
          return window.stream=canvas.captureStream(10);
        };
      });
      await page.goto(base);
    }
    await viewer.locator('[data-view]').waitFor();
    assert(!await viewer.locator('[data-share]').isVisible());
    assert.equal(await host.evaluate(()=>picks),0);
    const ready=new Promise(r=>published=r);
    await viewer.locator('[data-view]').click();
    await viewer.locator('[role=status]').filter({hasText:'Waiting for'}).waitFor();
    await host.locator('[data-share]').click();
    await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('Missing local offer')),8000).unref())]);
    try {
      await viewer.waitForFunction(()=>document.querySelector('video').videoWidth===640,null,{timeout:15000});
      await host.locator('[data-live]').waitFor();
    } catch(e) {
      console.error(await host.locator('[role=status]').innerText(),await viewer.locator('[role=status]').innerText(),errors);
      throw e;
    }
    assert.equal(await viewer.evaluate(()=>picks),0);
    assert.equal(await host.evaluate(()=>picks),1);
    assert.equal(await viewer.evaluate(()=>peer.getReceivers().length),1);
    assert.equal(await viewer.evaluate(()=>peer.getReceivers()[0].track.kind),'video');
    assert.match(await viewer.locator('[data-guide]').innerText(),/Disconnect/);
    assert.match(await host.locator('[data-guide]').innerText(),/Leaving it stops/);
    assert.equal(await viewer.evaluate(()=>{
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      ctx.drawImage(document.querySelector('video'),0,0);
      const [r,g,b]=ctx.getImageData(5,5,1,1).data;
      return g>90 && g>r && g>b;
    }),true,'viewer decoded the synthetic green frame');
    await host.locator('[data-stop]').click();
    assert.equal(await host.evaluate(()=>stream.getTracks()[0].readyState),'ended');
    assert.equal(await host.evaluate(()=>peer.connectionState),'closed');
    await viewer.bringToFront();
    await viewer.locator('video').waitFor({state:'hidden',timeout:18000});
    assert.equal(await viewer.locator('[role=status]').innerText(),'Screen sharing ended.');
    assert.match(await viewer.locator('[data-guide]').innerText(),/View screen/);
    assert.equal(await viewer.evaluate(()=>peer.connectionState),'closed');
    await viewer.evaluate(()=>life.abort());
    assert(await viewer.locator('video').isHidden());
    assert.deepEqual(errors,[]);
    console.log('Direct WebRTC video received and stopped, using synthetic frames');
  }
  console.log('Screen · one viewer, identity, replay, UDP path and video-only controls passed');
}finally{
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
