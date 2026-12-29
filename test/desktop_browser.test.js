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
    const handle='a'.repeat(32);
    const data={device:'local',active:id,links:[{id,title,handle,seen:Date.now(),project:'Lab'}],projects:[{id:'lab',title:'Lab'}],chats:[],canStart:true};
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>{console.error(e);errors.push(e.message);});
    await page.addInitScript(()=>{
      delete Navigator.prototype.serviceWorker;
      window.EventSource=class{addEventListener(){} close(){}};
    });
    await page.route('**/*',async route=>{
      const request=route.request(), path=new URL(request.url()).pathname;
      if(path==='/aios/session')return route.fulfill({contentType:'text/html',
        body:await readFile(new URL('../web/app.html',import.meta.url),'utf8')});
      if(path==='/aios/api/launch-options')return route.fulfill({json:{executionDevices:[{id:'local',label:'Test Mac',online:true}],tools:[],projects:[]}});
      if(path==='/aios/api/execution/devices')return route.fulfill({json:{devices:[{id:'local',label:'Test Mac',online:true}]}});
      if(path==='/aios/api/desktop/chatgpt'){
        assert.equal(request.method(),'POST');
        assert.equal(request.headers()['x-aios-desktop'],'1');
        const params=request.postDataJSON();
        calls.push(params);
        if(params.action==='health')return route.fulfill({json:{...data,health:{installed:true,supported:true,running:true,trusted:true,locked}}});
        if(params.action!=='directory')assert.equal(params.handle,handle);
        if(params.action==='directory')return route.fulfill({json:data});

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
          session.canReply=true;session.canStop=false;session.status='ready';session.revision='d';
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
      if(path.startsWith('/aios/api/')){
        if(request.url().includes('s_chatgpt_'))errors.push(path);
        return route.fulfill({json:{}});
      }
      return route.abort();
    });
    await page.goto('http://localhost/aios/session?id=s_chatgpt_local_'+handle);
    const q=s=>page.locator(s);
    await q('#story-panel [data-story-ev]').first().waitFor();
    assert.equal(await q('#session-title-value').textContent(),title);
    assert.equal(await q('#story-panel img').count(),0);
    assert.equal(await q('#story-panel [data-story-ev]').count(),2);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    assert.equal(await q('[data-mode=terminal]').isVisible(),false);
    const box=await q('.story-feed').boundingBox();
    assert(box.y<180 && box.height>360,'The conversation should fit on the first screen');
    await q('#story-find').click();
    await q('#story-search-bar input').fill('Summary');
    await q('#story-search-bar [data-close-find]').click();
    const tool=async selector=>{await q('#workspace-add').click();await q('#workspace-menu '+selector).click();};
    await q('[data-mode=files]').click();
    assert.equal(await q('[data-files] [data-file]').count(),2);
    await q('#workspace-files [data-history]').click();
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
    await tool('[data-older]');
    await q('#composer-notice [data-latest]').click();
    await q('#composer-settings-toggle').click();
    await q('[data-setting=model]').click();
    await q('[data-choice]').click();
    await q('[data-setting=model]').filter({hasText:'Sol'}).waitFor();
    await q('#composer-settings-close').click();
    const downloaded=page.waitForEvent('download');await q('[data-files] [data-file=newer]').click();
    assert.equal((await downloaded).suggestedFilename(),'Report.html');
    await q('[data-mode=story]').click();
    await q('#reply').fill('Keep me');
    await tool('[data-refresh]');
    await q('#send:enabled').waitFor();
    assert.equal(await q('#reply').inputValue(),'Keep me');
    await q('#send').click();await q('[data-cancel]:visible').waitFor();
    assert.match(await q('[data-health]').textContent(),/Generating/);
    await q('[data-cancel]').click();await q('[data-cancel]').waitFor({state:'hidden'});
    assert.match(await q('[data-health]').textContent(),/Ready/);
    assert.equal(calls.filter(p=>p.action==='reply').length,1);
    assert(!calls.some(p=>['list','import','open','new'].includes(p.action)));
    if(width===390) {
      await page.clock.install();
      locked=true;
      await tool('[data-refresh]');
      await q('#composer-notice').filter({hasText:'Mac locked'}).waitFor();
      assert.equal(calls.at(-1).wake,true);
      const count=calls.length;
      locked=false;
      await page.clock.fastForward(8100);
      await q('[data-health]').filter({hasText:'Ready'}).waitFor({state:'attached'});
      assert.equal(calls[count].lockCheck,true);
      assert(!calls[count].wake);
      assert.deepEqual(calls.slice(count).map(c=>c.action),['health','read']);
    }
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('Shared ChatGPT session · search, text escaping, model picker, download, draft, send and stop passed at',width);
  }
} finally {await browser.close();}
