// Exercise the versioned shell, navigation, add-agent dialog and ChatGPT workspace
// together. No test request reaches a real desktop, provider or coding-session API.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {createWebAssets} from '../src/web_assets.js';
import {agentSetup} from '../src/agent_setup.js';

const webDir=fileURLToPath(new URL('../web/',import.meta.url));
const cacheDir=await mkdtemp(join(tmpdir(),'desktop-ui-'));
const assets=createWebAssets({webDir,cacheDir});
const html=await assets.html((await readFile(join(webDir,'app.html'),'utf8')).replace(/<link\b[^>]*https:\/\/fonts\.[^>]+>/g,''));
const welcome=await assets.html(await readFile(join(webDir,'onboarding.html'),'utf8'));
const phone=await assets.html(await readFile(join(webDir,'phone.html'),'utf8'));
const catalog=agentSetup({defaults:{tools:()=>[]}});
const browser=await chromium.launch();
try {
  for (const width of [1440,390]) {
    const page=await browser.newPage({viewport:{width,height:880},hasTouch:width<600});
    const devices=[{id:'offline',label:'Travel',online:false},{id:'mac',label:'Desk Mac',online:true,default:true},
      {id:'other',label:'Spare Mac',online:true}];
    const health={supported:true,installed:false,trusted:false,running:false,locked:false,appFound:false};
    const id=randomUUID(), title='Create visual report', url='https://chatgpt.com/c/'+id;
    const draft='draft-'+'a'.repeat(32), project='project-'+'b'.repeat(32), row='row-'+'c'.repeat(32);
    const errors=[],calls=[],directoryFailures=[],handle='d'.repeat(32),sid='s_chatgpt_mac_'+handle;
    let registered=false,links=[],active='',rejectOnce=true,setupComplete=false,alternateLocked=true;
    const coding={id:'s_coding',project:'Atlas',tool:'codex',title:'Review workspace changes',last_activity:Date.now(),status:'waiting'};
    let failHealth=false,showProject=true,includeCoding=false,projects=[];
    page.setDefaultTimeout(5500);
    page.on('pageerror',e=>{console.error(e);errors.push(e.message);});
    await page.addInitScript(()=>{
      delete Navigator.prototype.serviceWorker;
      window.EventSource=class{addEventListener(){} close(){}};
    });
    await page.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url()),p=u.pathname.slice(6);
      if(u.origin!=='http://localhost'||!u.pathname.startsWith('/aios/'))return route.abort();
      const json=(data,status=200)=>route.fulfill({json:data,status});
      if(p==='onboarding')return route.fulfill({body:welcome,contentType:'text/html'});
      if(p==='phone')return route.fulfill({body:phone,contentType:'text/html'});
      if(p==='healthz')return json({version:'test'});
      if(p==='api/setup' && req.method()==='POST'){setupComplete=true;return json({complete:true});}
      if(p==='api/phone/home')return json({sessions:includeCoding?[coding]:[],counts:{waiting:0,working:0,live:0}});
      if(p==='api/session/s_coding')return json({...coding,project:{name:'Atlas'},toolLabel:'Codex'});
      if(p==='api/session/s_coding/story')return json({sessionId:coding.id,status:'waiting',meta:{source:'transcript'},
        events:[{kind:'report',body:'Coding session only',ts:Date.now()}]});
      if(p==='api/launch-options')return json({executionDevices:devices,projects,tools:[]});
      if(p==='api/execution/devices')return json({devices});
      if(p==='api/studio/agents' && req.method()==='GET')return json({...catalog.snapshot(),installed:[]});
      if(p==='api/studio/workflows')return json({workflows:[]});
      if(p==='api/desktop/chatgpt'){
        const b=req.postDataJSON(),{device,action}=b;
        calls.push(b);
        if(req.method()!=='POST'||req.headers()['x-aios-desktop']!=='1'||!b.requestId)errors.push('Missing desktop header or ID');
        if(device==='offline' && action==='directory' && b.savedOnly)return json({device,links:[],registered:false});
        if(device==='offline')errors.push('Offline request');
        if(device==='other')return json({device,links:[],registered:true,health:{...health,locked:alternateLocked},
          chats:[],projects:[],active:null,canStart:true});
        const base={device,registered,links};
        if(action==='directory' && directoryFailures.length)return json({error:'Directory unavailable'},directoryFailures.shift());
        if(action==='directory')return json(base);
        if(action==='health' && failHealth){failHealth=false;return json({error:'Unavailable'},503);}
        if(action==='setup')health.installed=true;
        if(['health','setup'].includes(action))return json({...base,health});
        if(action==='register'){
          if(rejectOnce){rejectOnce=false;return json({error:'Sign in and open the main window.'},409);}
          registered=true;
        }
        const list={...base,registered,projects:showProject?[{id:project,title:'morph'}]:[],canStart:true,currentTitle:b.candidates?title:null,
          blank:active===draft?draft:undefined,
          chats:b.candidates?[{id:row,title:'Research notes'}]:undefined,active:active===id?id:null};
        if(['register','list'].includes(action))return json(list);
        if(action==='unlink'){links=links.filter(l=>l.id!==b.id);return json({...base,links});}
        if(['rename','park','resume'].includes(action)){
          const managed=links.find(l=>l.id===b.id && b.handle===l.handle);
          if(!managed)return json({error:'No such session'},409);
          if(action==='rename')managed.alias=b.title;
          else managed.parked=action==='park';
          return json({...base,links});
        }
        if(action==='new'){
          active=draft;
          links=[{id:draft,handle:'e'.repeat(32),title:'New chat',project:'morph',state:'ready',seen:Date.now()}];
        }
        else if(action==='open'||action==='import'){
          if(action==='import' && b.url!==url)return json({error:'Choose a private conversation URL.'},400);
          active=id;
          links=[{id,handle,title,project:'morph',state:'ready',seen:Date.now()},...links.filter(l=>l.id!==id)];
        } else if(action==='read'){
          if(b.id!==active)return json({...base,away:true});
        } else errors.push('Unexpected desktop action '+action);
        return json({...list,links,active:active===id?id:null,session:{id:active,title:active===id?title:'New chat',
          project:'morph',revision:'rev',status:'ready',canReply:true,url:active===id?url:null,observedAt:Date.now(),
          config:{model:'Astra'},files:[],messages:active===id?[{role:'assistant',text:'Here is your report.'}]:[]}});
      }
      if(p.startsWith('api/')){
        if(req.url().includes('s_chatgpt_'))errors.push('Private session sent to '+p);
        if(req.method()==='POST' && !p.startsWith('api/session/s_coding/') && /^(api\/session|api\/studio\/agents|api\/project)/.test(p))errors.push(p);
        return json({});
      }
      if(/^vendor\/xterm(?:-fit)?\.(js|css)$/.test(p))return route.fulfill({
        body:await readFile(join(webDir,p)),contentType:p.endsWith('.css')?'text/css':'text/javascript'});
      if(!extname(p))return route.fulfill({body:html,contentType:'text/html'});
      const file=p.startsWith('assets/')?await assets.get('/'+p):null;
      if(!file)return route.abort();
      return route.fulfill({body:file.body,contentType:({'.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png'})[extname(p)]||'application/octet-stream'});
    });
    const q=s=>page.locator(s), w=s=>q('dialog.dc-connect '+s);
    const drawer=async()=>{
      if(!await q('#dk-sess-plus').isVisible() || await q('#dk-side').evaluate(el=>el.inert))await q('[data-rail-toggle]:visible, #dk-menu-btn:visible').first().click();
    };
    const check=async name=>{
      const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],dialog[open] [data-body]')]
        .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.tagName+' '+el.className));
      assert.deepEqual(overflow,[],name+' overflow at '+width);
      if(process.env.AIOS_TEST_SCREENSHOTS)await page.screenshot({path:join(process.env.AIOS_TEST_SCREENSHOTS,name+'-'+width+'.png'),animations:'disabled'});
    };
    const home='http://localhost/aios/?desktop=1';
    await page.goto('http://localhost/aios/onboarding');
    await q('[data-ob-chatgpt]').waitFor();
    await check('first-run');
    await q('[data-ob-chatgpt]').click();
    await w('a[href*="chatgpt.com/download"]').waitFor();
    await w('[data-exit]').click();
    assert.equal(setupComplete,false);
    await page.goto(home);
    await q('[data-import-chat]').waitFor();
    await drawer();
    await q('#dk-sess-plus').click();
    await q('#nl-task').fill('Unsent private draft');
    await q('#nl-add-agent').click();
    await q('.agent-setup [data-role=general]:enabled').click();
    await q('.as-card[data-id=chatgpt-desktop]').waitFor();
    await check('general');
    await q('.agent-setup [data-add]').click();
    await w('a[href*="chatgpt.com/download"]').waitFor();
    await w('[data-device]').selectOption('offline');
    await w('h3').filter({hasText:'online'}).waitFor();
    await w('[data-device]').selectOption('other');
    await w('h3').filter({hasText:'Unlock'}).waitFor();
    await w('[data-device]').selectOption('mac');
    await w('[data-next]').filter({hasText:'Set up'}).click();
    await w('[data-next]').filter({hasText:'Request Accessibility'}).waitFor();
    await check('access');
    Object.assign(health,{appFound:true,trusted:true});
    await w('[data-retry]').click();
    await w('h3').filter({hasText:'Open ChatGPT'}).waitFor();
    health.running=true;
    await w('[data-retry]').click();
    await w('[data-next]').filter({hasText:'Verify and add'}).click();
    await w('[data-progress]').filter({hasText:'Sign in'}).waitFor();
    assert.equal(registered,false);
    await w('[data-retry]').click();
    await w('[data-next]').filter({hasText:'Verify and add'}).click();
    await w('[data-new]').click();
    await w('[data-project]').selectOption(project);
    await w('[data-retry]').click();
    await w('[data-retry]:enabled').waitFor();
    assert.equal(await w('[data-project]').inputValue(),project);
    showProject=false;
    await w('[data-retry]').click();
    await w('[data-retry]:enabled').waitFor();
    assert(await w('[data-next]').isDisabled(),'lost project cannot create outside the project');
    showProject=true;
    await w('[data-retry]').click();
    await w('[data-retry]:enabled').waitFor();
    assert.equal(await w('[data-project]').inputValue(),project);
    await check('create');
    await w('[data-next]').click();
    await q('#session-shell #send:enabled').waitFor();
    assert.equal(await q('#reply').inputValue(),'Unsent private draft');
    assert(!page.url().includes('draft'));
    assert(!JSON.stringify(calls).includes('Unsent private draft'));
    assert.deepEqual(calls.filter(b=>b.action==='new').map(b=>[b.device,b.project]),[['mac',project]]);
    assert.equal(await q('[data-desktop-link]').count(),0);
    assert.equal(await q('#session-identity b').textContent(),'morph');
    await page.reload();
    await q('#reply:enabled').waitFor();
    assert.equal(await q('#session-title-value').textContent(),'New chat');
    assert.equal(await q('#session-identity b').textContent(),'morph');
    assert.equal(await q('#reply').inputValue(),'','no private text on disk');
    assert.equal(calls.filter(b=>b.action==='new').length,1,'reload must not create another chat');
    assert.equal(await q('#dk-sessions [data-dk-sess]').count(),1);
    await drawer();
    await q('#dk-import-session').click();
    await w('[data-current]').waitFor();
    await check('import');
    await w('[data-url] input').fill('https://example.org/c/'+id);
    await w('[data-url] button').click();
    await w('[data-progress][data-error]').waitFor();
    assert.equal(links.length,1);
    await w('[data-url] input').fill(url);
    await w('[data-retry]').click();
    await w('[data-retry]:enabled').waitFor();
    assert.equal(await w('[data-url] input').inputValue(),url);
    await check('url-refresh');
    await w('[data-new]').click();
    await w('[data-import]').click();
    assert.equal(await w('[data-url] input').inputValue(),url);
    await w('[data-url] button').click();
    await q('#session-title-value').filter({hasText:title}).waitFor();
    assert.equal(await q('#reply').inputValue(),'');
    assert(page.url().endsWith('session?id='+sid));
    assert(!page.url().includes(id));
    const rail=q('#dk-sessions [data-sid="'+sid+'"]');
    const card=q('#dk-rows [data-sid="'+sid+'"]');
    await q('#story-panel [data-story-ev]').first().waitFor();
    await q('#reply').fill('Keep my in-tab reply');
    await check('draft');
    await drawer();
    await q('[data-nav=studio]').click();
    await q('[data-tab-studio=agents]').click();
    await q('[data-desktop-badge]').filter({hasText:'Added'}).waitFor();
    assert.equal(await q('[data-tab-studio=desktop]').count(),0);
    await check('capabilities');
    await drawer();await rail.click();
    await q('#reply:enabled').waitFor();
    assert.equal(await q('#reply').inputValue(),'Keep my in-tab reply');
    await check('draft-return');
    await drawer();await q('#dk-sess-plus').click();await q('#nl-chatgpt').click();
    await w('[data-project]').waitFor();
    assert.equal(await w('[data-project]').inputValue(),project);
    await check('project-default');
    await w('[data-exit]').click();
    await page.keyboard.press('Escape');
    assert(!JSON.stringify(calls).includes('Keep my in-tab reply'));
    assert(!await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('Keep my in-tab reply')));
    await q('#reply').fill('');
    includeCoding=true;
    const lastDevice=()=>page.waitForResponse(r=>r.url().endsWith('/api/desktop/chatgpt') &&
      r.request().postDataJSON().device==='other' && r.request().postDataJSON().action==='directory');
    const initialDirectory=lastDevice();
    await page.goto(home);
    await initialDirectory;
    await card.waitFor();
    assert.equal(await q('#dk-hero-start').count(),0);
    assert.equal(await rail.count(),1);
    assert.equal(await q('[data-chatgpt-list],#dk-desktop-sessions').count(),0);
    assert(!await q('body').evaluate(el=>el.textContent.includes('Research notes')));
    await check('sessions');
    // Refresh the device directory on focus. A busy Mac keeps the current
    // row, a denied operator loses it, and a verified refresh restores it.
    const refreshDirectory=async (...failures)=>{
      directoryFailures.push(...failures);
      const start=calls.length;
      const done=lastDevice();
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await done;
      const requests=calls.slice(start).filter(b=>b.device==='mac');
      assert.deepEqual(requests.map(b=>b.action),failures[0]===429?['directory','directory']:['directory']);
      assert.equal(directoryFailures.length,0);
    };
    await refreshDirectory(429,429);
    assert.equal(await rail.count(),1);
    assert.equal(await card.count(),1);
    await refreshDirectory(403);
    await rail.waitFor({state:'detached'});
    await card.waitFor({state:'detached'});
    await refreshDirectory(429);
    await card.waitFor();
    assert.equal(await rail.count(),1);
    await card.click();
    await q('#story-panel').filter({hasText:'Here is your report'}).waitFor();
    await q('#reply').fill('Private ChatGPT draft');
    await q('[data-story-ev=report]').click();
    await q('[data-story-ev=report] [data-story-action=quote]').click();
    const doc=await page.evaluate(()=>performance.timeOrigin);
    await drawer();await q('#dk-sessions [data-sid=s_coding]').click();
    await q('#story-panel').filter({hasText:'Coding session only'}).waitFor();
    assert(await q('[data-mode=terminal]').isVisible());
    assert.equal(await q('#reply').inputValue(),'');
    assert(!await q('#composer-quote').isVisible());
    await q('#reply').fill('Codex draft');
    await check('coding');
    await drawer();await rail.click();
    await q('#story-panel').filter({hasText:'Here is your report'}).waitFor();
    assert.equal(await page.evaluate(()=>performance.timeOrigin),doc);
    assert.equal(await q('#reply').inputValue(),'Private ChatGPT draft');
    assert(await q('#composer-quote').isVisible());
    assert(!await q('#story-panel').evaluate(el=>el.textContent.includes('Coding session only')));
    assert(!await page.evaluate(()=>/Here is your report|Private ChatGPT draft/.test(JSON.stringify([localStorage,sessionStorage]))));
    await check('switch-back');
    await q('#reply').fill('');
    await q('[data-unquote]').click();
    await drawer();await q('[data-nav=inbox]').click();
    await card.waitFor();
    await page.keyboard.press('Control+k');
    await q('#dk-palette-q').fill('@chatgpt #morph visual report');
    await q('#dk-palette-list').filter({hasText:title}).waitFor();
    assert.equal(await q('#dk-palette-list .dk-pal-item').count(),1);
    await check('search');
    await page.keyboard.press('Enter');
    await q('#story-panel').filter({hasText:'Here is your report'}).waitFor();
    const action=async selector=>{await q('#session-more').click();await q(selector).click();};
    await action('#session-pin');
    await rail.locator('xpath=self::*[@data-pinned]').waitFor({state:'attached'});
    await action('[data-action-rename]');
    await q('#session-title-input').fill('My report');
    await q('#session-title-input').press('Enter');
    await q('#session-title-value').filter({hasText:'My report'}).waitFor();
    await action('#b-stop');
    await q('#b-resume:enabled').waitFor();
    assert(await q('#reply').isDisabled());
    await check('parked');
    await q('#b-resume').click();
    await q('#reply:enabled').waitFor();
    await q('#session-more').click();
    await check('management');
    assert(await q('#session-actions-menu').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'session ID fits the menu');
    page.once('dialog',d=>d.accept());
    await q('#b-kill').click();
    await rail.waitFor({state:'detached'});
    assert(!links.some(l=>l.id===id));
    const count=calls.filter(c=>c.action!=='directory').length;
    await page.goto('http://localhost/aios/studio?tab=desktop&device=mac&chat='+id);
    await q('[data-import-chat]').waitFor();
    assert.equal(calls.filter(c=>c.action!=='directory').length,count);
    await page.goto('http://localhost/aios/session?id='+sid);
    await q('#composer-notice').filter({hasText:'Session unavailable'}).waitFor();
    assert.equal(calls.filter(c=>c.action!=='directory').length,count);
    await page.goto(home);
    await q('[data-import-chat]').click();
    await w('[data-current]').click();
    await q('#session-title-value').filter({hasText:title}).waitFor();
    assert(calls.some(b=>b.action==='open'&&b.id==='current'));
    await page.goto('http://localhost/aios/studio?tab=agents');
    await q('[data-desktop-badge]').filter({hasText:'Added'}).waitFor();
    await q('[data-desktop-mode=new]').click();
    await w('[data-project]').waitFor();
    await w('[data-exit]').click();
    await drawer();
    await q('#dk-sess-plus').click();
    await q('#nl-chatgpt').click();
    await w('[data-project]').waitFor();
    await page.keyboard.press('Escape');
    await q('#nl-import').click();
    await w('[data-row]').click();
    await q('#session-title-value').filter({hasText:title}).waitFor();
    assert(calls.some(b=>b.action==='open'&&b.id===row));
    await page.goto('http://localhost/aios/onboarding');
    await q('[data-ob-chatgpt]').click();
    await w('[data-next]').filter({hasText:'Back to sessions'}).click();
    if(width===390)await q('.sessrow[data-open="'+sid+'"]').waitFor();
    else await card.waitFor();
    assert(setupComplete);
    active='';
    await page.goto(home);
    const opens=calls.filter(b=>b.action==='open').length;
    await card.click();
    await q('[data-reopen]').waitFor();
    assert.equal(calls.filter(b=>b.action==='open').length,opens);
    await q('[data-reopen]').click();
    await q('#session-title-value').filter({hasText:title}).waitFor();
    await q('#story-panel [data-story-ev]').first().waitFor();
    alternateLocked=false;
    await q('#workspace-add').click();
    await q('#workspace-menu [data-setup]').click();
    await w('[data-device]').selectOption('other');
    await w('.dc-verified').filter({hasText:'Spare Mac'}).waitFor();
    await w('[data-next]').click();
    await q('#reply:enabled').waitFor();
    assert.equal(await q('#s-badge span').textContent(),'mac','checking another device cannot retarget this session');
    await page.goto('http://localhost/aios/studio?tab=desktop&device=mac&chat='+id);
    await q('#story-panel [data-story-ev]').first().waitFor();
    assert(page.url().endsWith('session?id='+sid));
    assert.equal(calls.filter(b=>b.action==='setup').length,1);
    assert.equal(calls.filter(b=>b.action==='register').length,2);
    if(width===390){
      await page.goto('http://localhost/aios/phone');
      await q('.sessrow[data-open="'+sid+'"]').waitFor();
      await check('phone');
      await q('.sessrow[data-open="'+sid+'"]').click();
      await q('#story-panel [data-story-ev]').first().waitFor();
      assert(page.url().endsWith(sid+'&from=phone'));
    }
    if(width===1440){
      const owner={id:'p_morph',name:'morph'};
      projects=[{id:'p_else',name:'Unrelated'},owner];
      await page.goto(home);await card.waitFor();
      const parent=rail.locator('xpath=ancestor::details[contains(@class,"rail-project")][1]');
      assert.equal(await parent.locator('[data-project-actions]').getAttribute('data-project-actions'),owner.id);
      assert.equal(await q('.rail-project-name').filter({hasText:'morph'}).count(),1);
      await page.clock.install();
      await q('[data-rail-new="p_morph"]').click();
      failHealth=true;
      await q('#nl-chatgpt').click();
      await w('h3').filter({hasText:'Reconnecting'}).waitFor();
      await page.clock.fastForward(8200);
      await w('[data-project]').waitFor();
      assert.equal(await w('[data-project]').inputValue(),project);
      await w('[data-device]').selectOption('other');
      await w('.dc-verified').filter({hasText:'Spare Mac'}).waitFor();
      assert(await w('[data-next]').isDisabled(),'missing project on the other Mac needs confirmation');
      await w('[data-exit]').click();
      projects=[{id:'p_main',name:'Main',merged_projects:[owner]}];
      await page.goto(home);await card.waitFor();
      assert.equal(await parent.locator('[data-project-actions]').getAttribute('data-project-actions'),'p_main');
      projects=[owner,{id:'p_second',name:'morph'}];
      await page.goto(home);await card.waitFor();
      assert.equal(await parent.locator('[data-project-actions]').count(),0,'ambiguous names stay separate');
    }
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('ChatGPT onboarding',width,'· permissions, devices, verification, project draft, three imports, sessions, search and unlink passed');
  }
} finally {await browser.close();await rm(cacheDir,{recursive:true,force:true});}
