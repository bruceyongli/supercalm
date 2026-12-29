import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';

const browser=await chromium.launch();
try {
  for(const width of [1440,390]) {
    const page=await browser.newPage({viewport:{width,height:900}});
    let locked=false;
    const errors=[], calls=[], id=randomUUID(), title='Project <test>';
    const session={id,title,status:'ready',observedAt:Date.now(),url:'https://chatgpt.com/c/'+id,
      revision:'a',config:{model:'6.3 Astra',effort:'Pro'},project:'Lab',canReply:true,
      messages:[{role:'user',text:'What changed?'},{role:'assistant',text:'<img src=x onerror=alert(1)> Summary'}],
      older:true,files:[{name:'Report.html',message:1,id:'download',downloadable:true},{name:'Report.html',message:1,id:'newer',downloadable:true}]};
    const data={device:'local',active:id,links:[{id,title}],projects:[{id:'lab',title:'Lab'}],chats:[],canStart:true};
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const request=route.request(), path=new URL(request.url()).pathname;
      if(path==='/aios/studio')return route.fulfill({contentType:'text/html',body:`<!DOCTYPE html>
        <html style="color-scheme:dark;background:#0a0e14"><head><base href="/aios/">
        <link rel="stylesheet" href="studio.css"></head><body style="background:#0a0e14;margin:0">
        <main></main><script type="module">
        import {init} from './views/studio.js';
        init(document.querySelector('main'),{tab:'desktop'});
        </script></body></html>`});
      if(path==='/aios/api/execution/devices')return route.fulfill({json:{devices:[{id:'local',label:'Test Mac',online:true}]}});
      if(path==='/aios/api/desktop/chatgpt'){
        assert.equal(request.method(),'POST');
        assert.equal(request.headers()['x-aios-desktop'],'1');
        const params=request.postDataJSON();
        calls.push(params);
        if(params.action==='health')return route.fulfill({json:{...data,health:{installed:true,supported:true,running:true,trusted:true,locked}}});
        if(params.action==='list')return route.fulfill({json:data});
        if(params.action==='import')assert.equal(params.url,session.url);
        if(params.action==='older'||params.action==='latest') {
          session.latest=params.action==='older';
          session.older=session.canReply=!session.latest;
          session.revision=session.latest?'earlier':'a';
        }
        if(params.action==='options')return route.fulfill({json:{...data,session,options:['GPT-6.2 Sol']}});
        if(params.action==='configure'){
          session.config.model=params.value;session.revision='b';
        }
        if(params.action==='reply'){
          assert.equal(params.revision,'b');assert.equal(params.id,id);
          session.messages.push({role:'user',text:params.text});session.revision='c';
          session.canReply=false;session.canStop=true;session.status='working';
        }
        if(params.action==='stop'){
          session.canReply=true;session.canStop=false;session.status='ready';
        }
        if(params.action==='file'){
          assert.equal(params.file,'newer');
          return route.fulfill({contentType:'application/octet-stream',body:'file',headers:{'x-desktop-name':'Report.html'}});
        }
        return route.fulfill({json:{...data,session}});
      }
      if(/^\/aios\/[\w./-]+\.(?:js|css)$/.test(path)){
        const file=new URL('../web/'+path.slice(6),import.meta.url);
        return route.fulfill({body:await readFile(file),contentType:path.endsWith('js')?'text/javascript':'text/css'});
      }
      return route.abort();
    });
    await page.goto('http://localhost/aios/studio?tab=desktop');
    const q=s=>page.locator(s);
    await q('[data-chat]:visible').waitFor();
    assert.equal(await q('[data-title]').textContent(),title);
    assert.equal(await q('img').count(),0);
    assert.equal(await q('[data-turns] article').count(),2);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    if(width===390) {
      assert(!await q('.dc-rail').isVisible());
      const box=await q('[data-turns]').boundingBox();
      assert(box.y<480 && box.height>180,'The chat should fit on the first screen');
      await q('[data-toggle-chats]').click();
    }
    await q('[data-link] input').fill(session.url);
    await q('[data-link] button').click();
    await q('[data-history]').click();
    await q('[data-scan]').click();
    await q('[data-results] article').first().waitFor();
    assert.match(await q('[data-summary]').textContent(),/2 file entries/);
    await q('[data-query]').fill('report.html');
    await q('[data-only-files]').check();
    assert.match(await q('[data-summary]').textContent(),/1 matching message · Scanned 2 messages/);
    await q('[data-query]').fill('not present');
    assert.match(await q('[data-summary]').textContent(),/^0 matching messages/);
    await q('[data-query]').fill('report.html');
    await q('[data-locate]').click();
    await q('dialog').waitFor({state:'hidden'});
    await q('[data-downloads] summary').click();
    await q('[data-older]').click();
    await q('[data-latest]').waitFor();
    assert.match(await q('[data-count]').textContent(),/Earlier history/);
    await q('[data-latest]').click();
    await q('[data-setting=model]').click();
    await q('[data-choice]').click();
    await q('[data-setting=model]').filter({hasText:'Sol'}).waitFor();
    await q('[data-downloads] summary').click();
    const downloaded=page.waitForEvent('download');await q('[data-file]').filter({hasText:'2 of 2'}).click();
    assert.equal((await downloaded).suggestedFilename(),'Report.html');
    await q('textarea').fill('Keep me');
    await q('[data-refresh]').click();
    await q('[data-send]:enabled').waitFor();
    assert.equal(await q('textarea').inputValue(),'Keep me');
    await q('[data-send]').click();await q('[data-stop]:visible').waitFor();
    assert.equal(await q('[data-state]').textContent(),'Generating');
    await q('[data-stop]').click();await q('[data-stop]').waitFor({state:'hidden'});
    assert.equal(await q('[data-state]').textContent(),'Ready');
    assert.equal(calls.filter(p=>p.action==='reply').length,1);
    assert(calls.some(p=>p.action==='import' && p.url===session.url));
    if(width===390) {
      await page.clock.install();
      locked=true;
      await q('[data-refresh]').click();
      await q('[data-health]').filter({hasText:'Mac locked'}).waitFor();
      assert.equal(calls.at(-1).wake,true);
      const count=calls.length;
      locked=false;
      await page.clock.fastForward(8100);
      await q('[data-health]').filter({hasText:'Connected'}).waitFor();
      await q('[data-refresh]:enabled').waitFor();
      assert.equal(calls[count].lockCheck,true);
      assert(!calls[count].wake);
      assert.deepEqual(calls.slice(count).map(c=>c.action),['health','list','read']);
    }
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('Desktop Studio · link, text escaping, model picker, download, draft, send and stop passed at',width);
  }
} finally {await browser.close();}
