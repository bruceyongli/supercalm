// Render the same sanitized, nonce-scoped HTML as Canvas. Chrome receives no
// project path, credential, network access or executable model output.
import { spawn } from 'node:child_process';
import { access, constants, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const chrome = process.env.AIOS_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const designBrowserAvailable = () => access(chrome,constants.X_OK).then(()=>true,()=>false);
const renderer = new URL('../web/design-canvas.js',import.meta.url);

// Runs on the rendered document. Use the real navigation handler and hit-test
// controls after scrolling. Report only evidence we can actually measure.
function inspect(index) {
  const slides=[...document.querySelectorAll('body>section[data-screen]')];
  const screen=slides[index];
  show(screen);
  const issues=[], links=[];
  // Measure opaque text over a known solid background only. Gradients, alpha
  // blends and overlays require visual review rather than a guessed ratio.
  function luminance(color){
    if(!/^rgb\(\d+, \d+, \d+\)$/.test(color))return;
    const [r,g,b]=color.match(/\d+/g).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    return .2126*r+.7152*g+.0722*b;
  }
  function background(el){
    for(let p=el;p;p=p.parentElement){
      const style=getComputedStyle(p);
      if(style.backgroundImage!=='none' || style.opacity!=='1')return;
      if(style.backgroundColor!=='rgba(0, 0, 0, 0)')return luminance(style.backgroundColor);
    }
  }
  if (document.documentElement.scrollWidth>innerWidth+1) issues.push('horizontal overflow');
  if (!screen.innerText.trim() || !screen.getClientRects().length) issues.push('empty screen');
  for (const el of screen.querySelectorAll('h1,h2,h3,button,label,p,small,summary')) {
    if (!el.getClientRects().length) continue;
    const style=getComputedStyle(el);
    const text=el.innerText.trim().slice(0,40);
    if (!el.children.length && text && !el.disabled && style.visibility==='visible') {
      const ink=luminance(style.color),base=background(el),size=parseFloat(style.fontSize);
      const min=size>=24 || size>=18.67 && Number(style.fontWeight)>=700 ? 3 : 4.5;
      const ratio=(Math.max(ink,base)+.05)/(Math.min(ink,base)+.05);
      if(ratio<min)issues.push('low contrast '+ratio.toFixed(1)+':1 · '+text);
    }
    if ((el.scrollWidth>el.clientWidth+2 && el.clientWidth && style.overflowX==='hidden' && style.textOverflow!=='ellipsis')
      || (el.scrollHeight>el.clientHeight+2 && el.clientHeight && style.overflowY==='hidden')) {
      issues.push('clipped text '+el.innerText.slice(0,40));
    }
  }
  for (const b of [...screen.querySelectorAll('button:not(:disabled)')].slice(0,64)) {
    if (!b.getClientRects().length) continue;
    const label=b.innerText.trim().slice(0,40) || b.getAttribute('aria-label');
    const to=slides.findIndex(s=>s.dataset.screen===b.dataset.go);
    b.scrollIntoView({block:'center',behavior:'instant'});
    const rect=b.getBoundingClientRect();
    const hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
    if (to<0 || !b.contains(hit) || !label || !b.checkVisibility({opacityProperty:true,visibilityProperty:true})) issues.push('check control '+label);
    else {
      if (rect.height<24 || rect.width<24) issues.push('small target '+label);
      b.click();
      if (slides[to].hidden || !slides[to].getClientRects().length) issues.push('does not open '+label);
      else links.push(to);
    }
    show(screen);
  }
  scrollTo({top:0,left:0,behavior:'instant'});
  return {name:screen.dataset.screen,links,issues:issues.slice(0,10)};
}

function summarize(width,rows) {
  const problems=rows.flatMap(row=>row.issues.map(text=>row.name+' · '+text));
  const reaches = start => {
    const seen=new Set([start]);
    for(const index of seen) for(const next of rows[index].links) seen.add(next);
    return seen;
  };
  const flow=reaches(0);
  rows.forEach(({name},i)=>{
    if(!flow.has(i))problems.push('Cannot reach '+name);
    else if(!reaches(i).has(0))problems.push('No way back from '+name);
  });
  return {width,screens:rows.length,buttons:rows.reduce((n,row)=>n+row.links.length,0),issues:problems};
}

function connect(child,signal) {
  let pending='',seq=0,sessionId;
  const waiting=new Map();
  const fail=error=>{for(const req of waiting.values()) req.reject(error);waiting.clear();};
  child.on('error',fail);
  child.once('exit',()=>fail(Error('Preview closed')));
  child.stdio[3].on('error',fail);
  child.stdio[4].on('error',fail);
  signal.addEventListener('abort',()=>fail(signal.reason),{once:true});
  child.stdio[4].setEncoding('utf8').on('data',chunk=>{
    const frames=(pending+chunk).split('\0');
    pending=frames.pop();
    for (const frame of frames) {
      let msg;
      try {msg=JSON.parse(frame);} catch {continue;}
      const req=waiting.get(msg.id);
      if(!req)continue;
      waiting.delete(msg.id);
      if(msg.error)req.reject(Error(msg.error.message));
      else req.resolve(msg.result);
    }
  });
  const call=(method,params={})=>new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    if(child.exitCode!=null || child.signalCode)throw Error('Preview closed');
    const id=++seq;
    waiting.set(id,{resolve,reject});
    child.stdio[3].write(JSON.stringify({id,sessionId,method,params})+'\0');
  });
  return async () => {
    const {targetId}=await call('Target.createTarget',{url:'about:blank'});
    ({sessionId}=await call('Target.attachToTarget',{targetId,flatten:true}));
    await call('Network.enable');
    await call('Network.setBlockedURLs',{urls:['http:*','https:*','file:*','ws:*','wss:*']});
    await call('Page.enable');
    await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    return call;
  };
}

export async function probeDesign(design, parentSignal) {
  const signal=AbortSignal.any([parentSignal,AbortSignal.timeout(30000)]);
  signal.throwIfAborted();
  const dir=await mkdtemp(join(tmpdir(),'design-viewport-'));
  const child=spawn(chrome,['--headless=new','--disable-gpu','--hide-scrollbars','--no-first-run','--no-default-browser-check',
    '--disable-background-networking','--disable-sync','--disable-component-update','--disable-extensions','--mute-audio',
    '--password-store=basic','--user-data-dir='+dir,'--remote-debugging-pipe','about:blank'],
    {stdio:['ignore','ignore','ignore','pipe','pipe'],env:{HOME:dir,TMPDIR:dir,PATH:'/usr/bin:/bin'}});
  try {
    const call=await connect(child,signal)();
    const evaluate=async expression=>{
      const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
      if(result.exceptionDetails)throw Error('Invalid prototype rendering');
      return result.result.value;
    };
    const src=(await readFile(renderer)).toString('base64');
    const doc=await evaluate(`import("data:text/javascript;base64,${src}").then(m=>m.designDocument(${JSON.stringify({css:design.css,html:design.html})}))`);
    const {frameTree}=await call('Page.getFrameTree');
    const results=[],shots=[];
    for (const [width,height] of [[1280,820],[720,820],[390,844]]) {
      await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await call('Page.setDocumentContent',{frameId:frameTree.frame.id,html:doc});
      const count=await evaluate("document.querySelectorAll('body>section[data-screen]').length");
      if(count<2 || count>6)throw Error('Expected two to six independent screens');
      const rows=[];
      for(let index=0;index<count;index++){
        rows.push(await evaluate(`(${inspect.toString()})(${index})`));
        await delay(75,null,{signal});
        const {data}=await call('Page.captureScreenshot',{format:'jpeg',quality:78,captureBeyondViewport:false});
        shots.push({width,name:rows.at(-1).name,image:'data:image/jpeg;base64,'+data});
      }
      results.push(summarize(width,rows));
      await call('Page.navigate',{url:'about:blank'});
    }
    // One ordered contact sheet works even with single-image providers.
    const sheet=await evaluate(`(async images=>{
      const count=images.length/3;
      const c=document.createElement('canvas');
      c.width=1912;c.height=count*680;
      const gc=c.getContext('2d');
      gc.fillStyle='#17191c';gc.fillRect(0,0,c.width,c.height);
      for(const [i,src] of images.entries()){
        const image=new Image();image.src=src;await image.decode();
        gc.drawImage(image,[0,1024,1600][Math.floor(i/count)],(i%count)*680,image.width*.8,image.height*.8);
      }
      return c.toDataURL('image/jpeg',.82);
    })(${JSON.stringify(shots.map(s=>s.image))})`);
    return {results,shots,sheet};
  } finally {
    if(child.pid && child.exitCode==null && !child.signalCode){
      const exited=once(child,'exit').catch(()=>{});
      child.kill('SIGTERM');
      const force=setTimeout(()=>child.kill('SIGKILL'),2000);
      await exited;clearTimeout(force);
    }
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}
