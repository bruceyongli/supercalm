import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { desktopArchive } from '../src/desktop/archive.js';

const browser=await chromium.launch();
try {
  for(const width of [1440,390]) {
    const page=await browser.newPage({viewport:{width,height:900}});
    let locked=false, displayAsleep=false, unavailable=false, away=false, rejectSend=false;
    let archived=false,indexed=false,paging,failOlder=false,healthGate;
    const errors=[], calls=[], id=randomUUID(), title='Project <test>';
    const session={id,title,status:'ready',observedAt:Date.now(),url:'https://chatgpt.com/c/'+id,
      revision:'a',config:{model:'6.3 Astra',effort:'Pro'},project:'Lab',canReply:true,
      messages:[{role:'user',text:'What changed?'},{role:'assistant',text:'<img src=x onerror=alert(1)> Summary'}],
      older:true,files:[{name:'Report.html',message:1,id:'download',downloadable:true},{name:'Report.html',message:1,id:'newer',downloadable:true}]};
    const handle='a'.repeat(32);
    const row=(tag,...values)=>({tag:'tr',children:values.map(value=>({tag,children:[value]}))});
    session.messages[1].format=[{tag:'h2',children:['Summary']},
      {tag:'p',children:[{tag:'strong',children:['Keep this']},' paragraph']},
      {tag:'tool',children:['Ran 18 commands','Inspecting Image Tools and Report Files']},
      {tag:'browser',children:['Checking the timeline and inspector layout','Using the in-app browser']},
      {tag:'table',children:[row('th','Finish','Visual effect'),row('td','Frosted','A light translucent background'),
        row('td','Smoked','A darker background with less glare')]},
      {tag:'table',children:[row('th','Plan','Cost'),row('td','Pending'),row('td','Standard','10')]},
      {tag:'script',children:['<img src=x onerror=alert(1)>']}];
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
        if(params.action==='older' && failOlder)
          return route.fulfill({status:409,json:{error:'History changed'}});
        if(paging && ['read','older','latest'].includes(params.action))
          return route.fulfill({json:paging(params)});
        if(params.action==='projectFiles'){
          assert.equal(params.project,'Lab');
          assert.equal(params.handle,handle);
          if(!params.savedOnly)indexed=true;
          const path=params.dependencies?'node_modules/lib/doc.html':params.page?'older.txt':'folder/Report.html';
          const files=params.query && !path.includes(params.query)?[]:[{path,size:42,downloadable:true,token:'known'}];
          return route.fulfill({json:{device:'local',projectIndex:indexed?{files,checkedAt:Date.now(),page:params.page,
            pages:params.query?1:2,matches:params.query?files.length:51,total:52,dependencies:1}:null}});
        }
        if(params.action==='projectFile'){
          assert.equal(params.file,'known');
          assert.equal(params.entry,undefined);
          return route.fulfill({contentType:'application/octet-stream',body:'ok',headers:{'x-desktop-name':'Report.html'}});
        }
        if(archived && params.action==='directory' && params.savedHandle===handle){
          return route.fulfill({json:{...data,savedSession:{...session,canReply:false,status:'saved',archiveVersion:'saved-1',
            files:[{...session.files[0],saved:true,slot:'offline-copy'},session.files[1]]}}});
        }
        if(archived && params.action==='file') {
          assert.equal(params.savedFile,'offline-copy');
          return route.fulfill({headers:{'content-type':'application/octet-stream','x-desktop-name':'Report.html',
            'x-desktop-saved':'1'},body:'archived'});
        }
        if(archived && params.action==='read'){
          assert.equal(params.ifRevision,session.revision);
          assert.equal(params.archiveVersion,'saved-1');
          return route.fulfill({json:{...data,unchanged:{id,status:'ready',canReply:true,observedAt:Date.now()}}});
        }
        if(params.action==='health'){
          await healthGate;
          return route.fulfill({json:{...data,health:{installed:true,supported:true,running:true,trusted:true,locked,displayAsleep}}});
        }
        if(params.action==='read' && unavailable || params.action==='reply' && rejectSend)
          return route.fulfill({status:503,json:{error:'No reply from the Mac'}});
        if(params.action==='read' && away)return route.fulfill({json:{...data,away:true}});
        if(params.action!=='directory')assert.equal(params.handle,handle);
        if(params.action==='directory')return route.fulfill({json:data});
        if(params.action==='syncTimeline')return route.fulfill({json:{device:'local',synced:true}});
        if(params.action==='timeline')return route.fulfill({json:{device:'local',
          catalog:{title,updated:Date.now()},events:[{at:Date.now(),kind:'browser',text:'Checked <img src=x> in Chrome'}]}});

        if(params.action==='older'||params.action==='latest') {
          session.latest=params.action==='older';
          session.older=session.canReply=!session.latest;
          session.revision=session.latest?'earlier':'a';
        }
        if(params.action==='options')return route.fulfill({json:{...data,session,options:['GPT-6.2 Sol']}});
        if(params.action==='configure'){
          session.config.model=params.value;session.revision='b';
        }
        if(params.action==='upload'){
          assert.equal(params.name,'Notes.txt');
          assert.equal(Buffer.from(params.data,'base64').toString(),'example');
          return route.fulfill({json:{device:'local',upload:{path:'/project/Notes.txt'}}});
        }
        if(params.action==='reply'){
          assert.equal(params.text,'Keep me\nFiles on this Mac:\n/project/Notes.txt');
          session.files.push({name:'Notes.txt',message:session.messages.length,id:'up',slot:'upload',local:true,saved:true});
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
    assert.equal(await q('#story-panel .story-body img').count(),0);
    assert.equal(await q('#story-panel img,#s-badge img').count(),0);
    for(const icon of ['.story-author .chatgpt-mark','#s-badge .chatgpt-mark']){
      const mark=q(icon);
      assert(await mark.isVisible());
      assert.deepEqual(await mark.evaluate(el=>{
        const css=getComputedStyle(el);
        const metrics=[css.width,css.height,css.stroke,css.fill,el.querySelectorAll('path').length];
        el.parentNode.style.setProperty('--story-mint','#123456');
        metrics.push(css.stroke);
        el.parentNode.style.removeProperty('--story-mint');
        return metrics;
      }),['20px','20px','rgb(104, 221, 198)','none',6,'rgb(18, 52, 86)']);
    }
    assert.equal(await q('#story-panel script').count(),0);
    assert.deepEqual(await q('#story-panel .dc-tool').allTextContents(),['Ran 18 commands','Inspecting Image Tools and Report Files']);
    const card=q('#story-panel .dc-browser');
    assert.match(await card.textContent(),/Using the in-app browser/);
    assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await card.locator('button').click();
    await q('.device-screen [data-close]').click();
    assert.equal(await q('#story-panel .story-body h2').textContent(),'Summary');
    assert.equal(await q('#story-panel .story-body strong').textContent(),'Keep this');
    const table=q('#story-panel .story-table table').first();
    assert.equal(await table.locator('thead th').count(),2);
    assert.equal(await table.locator('tbody tr').count(),2);
    assert(await table.evaluate(el=>{
      const [label,description]=el.rows[1].cells;
      return label.offsetWidth>=80 && label.offsetHeight===description.offsetHeight &&
        getComputedStyle(description).textAlign==='left' && el.offsetWidth===el.parentElement.clientWidth &&
        !getComputedStyle(description).fontFamily.includes('monospace');
    }),'two readable columns fill the table on both phone and desktop');
    assert.equal(await q('#story-panel .story-table table').last().locator('tr').count(),3,'a partial row cannot break chart detection');
    assert.deepEqual(await q('.story-find option').allTextContents(),['All messages','My requests','ChatGPT']);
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
    const folder=sel=>q('.dc-folder '+sel);
    await folder('summary').click();
    await folder('[role=status]').filter({hasText:'Files stay'}).waitFor();
    await folder('[data-index]').click();
    await folder('[data-project-file]').filter({hasText:'Report.html'}).waitFor();
    await folder('[data-next]').click();
    await folder('[data-project-file]').filter({hasText:'older.txt'}).waitFor();
    await folder('[type=checkbox]').check();
    await folder('[data-project-file]').filter({hasText:'node_modules'}).waitFor();
    await folder('[type=checkbox]').uncheck();
    await folder('[type=search]').fill('Report');
    await folder('[role=status]').filter({hasText:'1 of 52 files'}).waitFor();
    assert(await q('.dc-folder').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    const projectDownload=page.waitForEvent('download');
    await folder('[data-project-file]').click();
    assert.equal((await projectDownload).suggestedFilename(),'Report.html');
    assert.equal(calls.filter(c=>c.action==='projectFiles' && !c.savedOnly).length,1);
    await folder('summary').click();
    await q('#workspace-files [data-history]').click();
    await q('[data-scan]').click();
    await q('[data-results] article').first().waitFor();
    assert.equal(await q('[data-results] .story-body strong').textContent(),'Keep this');
    assert.equal(await q('[data-results] table').first().locator('tbody td').count(),4);
    assert.match(await q('[data-summary]').textContent(),/2 file entries/);
    await q('[data-query]').fill('18 commands');
    assert.equal(await q('[data-results] .dc-tool').count(),2);
    await q('[data-query]').fill('report.html');
    await q('[data-only-files]').check();
    assert.match(await q('[data-summary]').textContent(),/1 matching message · Scanned 2 messages/);
    await q('[data-query]').fill('not present');
    assert.match(await q('[data-summary]').textContent(),/^0 matching messages/);
    await q('[data-query]').fill('report.html');
    await q('[data-locate]').click();
    await q('.dc-transcript').waitFor({state:'hidden'});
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
    await q('#s-badge').click();
    await q('.device-screen [data-connect]').click();
    await q('.device-screen [data-chat]').filter({hasText:'Ready'}).waitFor();
    await q('.device-screen [data-close]').click();
    await q('#attach-desktop').click();
    const picker=page.waitForEvent('filechooser');
    await q('[data-choose-files]').click();
    await (await picker).setFiles({name:'Notes.txt',mimeType:'text/plain',buffer:Buffer.from('example')});
    await q('#attachments .attachment-chip').waitFor();
    assert(!calls.some(p=>p.action==='upload'));
    await q('#send:enabled').waitFor();
    await q('#reply').fill('Keep me');
    await tool('[data-refresh]');
    await q('#send:enabled').waitFor();
    assert.equal(await q('#reply').inputValue(),'Keep me');
    await q('#send').click();await q('[data-cancel]:visible').waitFor();
    assert.equal(calls.filter(p=>p.action==='upload').length,1);
    await q('#story-panel [data-saved-file=upload]').waitFor();
    assert(await q('#attachments').isHidden());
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
      await q('#reply').fill('Do not replay this');
      locked=displayAsleep=true;
      await tool('[data-refresh]');
      await q('#composer-notice').filter({hasText:'Display asleep'}).waitFor();
      locked=displayAsleep=false;
      await page.clock.fastForward(8100);
      await q('#send:enabled').waitFor();
      unavailable=true;
      await tool('[data-refresh]');
      await q('#composer-notice').filter({hasText:'Retrying'}).waitFor();
      await page.setViewportSize({width:320,height:610});
      assert(await q('#composer-notice').evaluate(el=>el.scrollHeight<=el.clientHeight+1));
      unavailable=false;
      await page.clock.fastForward(2200);
      await q('#send:enabled').waitFor();
      away=true;
      await tool('[data-refresh]');
      await q('#composer-notice [data-reopen]').waitFor();
      away=false;
      await page.clock.fastForward(8100);
      await q('#send:enabled').waitFor();
      assert.equal(await q('#reply').inputValue(),'Do not replay this');
      assert(!calls.some(c=>c.action==='open'));
      rejectSend=true;
      await q('#send').click();
      await q('#composer-notice').filter({hasText:'No reply'}).waitFor();
      const actions=calls.length;
      await page.clock.fastForward(60000);
      assert.equal(calls.length,actions);
      assert.equal(calls.filter(c=>c.action==='reply').length,2,'exactly two explicit sends');
      assert.equal(await q('#reply').inputValue(),'Do not replay this');
    }
    archived=locked=true;
    const gate=Promise.withResolvers();
    healthGate=gate.promise;
    const before=calls.length;
    await page.reload();
    await q('#s-badge .chatgpt-mark').waitFor();
    await q('#s-badge').click();
    const deviceState=q('.device-screen [data-chat] [role=status]');
    await deviceState.filter({hasText:'Saved · Connecting'}).waitFor();
    assert(await q('.device-screen [data-connect]').isDisabled());
    gate.resolve();
    await deviceState.filter({hasText:'Mac locked'}).waitFor();
    await q('.device-screen [data-connect]:enabled').waitFor();
    await q('.device-screen [data-close]').click();
    await q('#composer-notice').filter({hasText:'Mac locked'}).waitFor();
    await q('#story-panel .story-body h2').filter({hasText:'Summary'}).waitFor();
    await q('#reply').fill('Stay offline');
    assert(await q('#send').isDisabled());
    await q('[data-mode=files]').click();
    assert.equal(await q('[data-files] > div').count(),2);
    assert(await q('[data-files] [data-file=newer]').isDisabled());
    const offlineFile=page.waitForEvent('download');
    await q('[data-files] [data-saved-file]').click();
    assert.equal((await offlineFile).suggestedFilename(),'Report.html');
    await q('#workspace-files [data-history]').click();
    assert(await q('[data-scan]').isDisabled());
    await q('[data-query]').fill('Summary');
    assert.match(await q('[data-summary]').textContent(),/1 matching message.*Saved history/);
    await q('[data-close-history]').click();
    await q('#workspace-files [data-timeline]').click();
    await q('.dc-timeline article').filter({hasText:'Checked <img src=x>'}).waitFor();
    assert.equal(await q('.dc-timeline img').count(),0);
    assert(await q('.dc-timeline').evaluate(el=>el.scrollWidth<=el.clientWidth));
    await q('.dc-timeline [data-close]').click();
    assert(calls.slice(before).every(c=>['health','directory','file','timeline'].includes(c.action)));
    await q('[data-mode=story]').click();
    locked=false;
    await q('#composer-notice [data-refresh]').click();
    await q('#send:enabled').waitFor();
    assert.equal(await q('#reply').inputValue(),'Stay offline');
    assert.equal(await q('#story-panel .story-body h2').count(),1);
    assert.equal(calls.slice(before).filter(c=>c.action==='read').length,1);
    // Use the real archive against overlapping virtual Mac windows, starting
    // with a short page that has no scrollbar and no native loading row.
    const store=desktopArchive(':memory:');
    const turns=Array.from({length:24},(_,i)=>({role:i%2?'assistant':'user',
      text:i%2?'Revision '+(i+1)/2+' is ready for review.':'Review the layout for page '+(i/2+1)+'.'}));
    const windows=[turns.slice(22),turns.slice(10,23),turns.slice(0,12)];
    let index=0,draft=true;
    archived=false;
    const olderCalls=()=>calls.filter(c=>c.action==='older').length;
    const start=olderCalls();
    paging=params=>{
      if(params.action==='older'){
        assert.equal(params.header,'verified');
        assert.equal(params.probe,true);
        assert.equal(params.revision,'window-'+index);
        index=Math.min(index+1,2);
      }
      if(params.action==='latest')index=0;
      return store.record(params,{...data,session:{...session,revision:'window-'+index,header:'verified',
        hasDraft:draft,older:false,canProbeEarlier:true,latest:!!index,canReply:!index && !draft,
        messages:windows[index],files:[]}});
    };
    await page.reload();
    const feed=q('.story-feed'),prev=q('[data-story-prev]');
    await prev.waitFor();
    const pull=()=>feed.evaluate((el,touch)=>{
      if(!touch)return el.dispatchEvent(new WheelEvent('wheel',{deltaY:-80,cancelable:true}));
      for(const [name,clientY] of [['touchstart',50],['touchmove',120]])
        el.dispatchEvent(new TouchEvent(name,{touches:[new Touch({identifier:1,target:el,clientY})]}));
    },width===390);
    assert(await prev.isDisabled());
    await pull();
    draft=false;
    await tool('[data-refresh]');
    await q('[data-story-prev]:enabled').waitFor();
    assert.equal(olderCalls(),start);
    failOlder=true;
    await prev.click();
    await prev.filter({hasText:'Retry'}).waitFor();
    assert.equal(olderCalls(),start+1,'a failed scroll is not replayed');
    assert.equal(await q('[data-story-ev]').count(),2);
    failOlder=false;
    await pull();
    await q('[data-story-ev]').nth(13).waitFor();
    assert.equal(olderCalls(),start+2);
    await q('#composer-notice [data-latest]').click();
    await q('#composer-notice').waitFor({state:'hidden'});
    const first=q('[data-story-ev]').first();
    const key=await first.getAttribute('data-story-key');
    const expected=await first.evaluate(el=>el.getBoundingClientRect().top+el.closest('.story-feed').scrollTop);
    await feed.evaluate(el=>el.scrollTop=0);
    await q('[data-story-ev]').nth(23).waitFor();
    assert.equal(olderCalls(),start+4,'cross the saved window to reach one new page');
    const anchored=q('[data-story-key="'+key+'"]');
    assert.match(await anchored.textContent(),/page 6\./);
    assert(Math.abs((await anchored.boundingBox()).y-expected)<3,'keep the visible row in place');
    await feed.evaluate(el=>el.scrollTop=0);
    await prev.waitFor({state:'hidden'});
    assert.equal(olderCalls(),start+5);
    await pull();
    await q('[data-story-latest]').click();
    await q('#composer-notice').waitFor({state:'hidden'});
    assert.equal(index,0);
    assert(await feed.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop<2));
    assert.equal(await q('[data-story-ev]').count(),24);
    assert.equal(olderCalls(),start+5,'end of saved history survives Latest');
    assert(!await prev.isVisible());
    store.close();
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('Shared ChatGPT session · themed SVG, history paging, anchors, retry, search, safety and controls passed at',width);
  }
} finally {await browser.close();}
