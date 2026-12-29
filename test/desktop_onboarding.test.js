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
    const errors=[],calls=[];
    let registered=false,links=[],active='',rejectOnce=true,setupComplete=false,alternateLocked=true;
    let showProject=true;
    page.setDefaultTimeout(5500);
    page.on('pageerror',e=>errors.push(e.message));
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
      if(p==='api/phone/home')return json({sessions:[],counts:{waiting:0,working:0,live:0}});
      if(p==='api/launch-options')return json({executionDevices:devices,projects:[],tools:[]});
      if(p==='api/execution/devices')return json({devices});
      if(p==='api/studio/agents' && req.method()==='GET')return json({...catalog.snapshot(),installed:[]});
      if(p==='api/studio/workflows')return json({workflows:[]});
      if(p==='api/desktop/chatgpt'){
        const b=req.postDataJSON(),{device,action}=b;
        calls.push(b);
        if(req.method()!=='POST'||req.headers()['x-aios-desktop']!=='1'||!b.requestId)errors.push('Missing desktop header or ID');
        if(device==='offline')errors.push('Offline request');
        if(device==='other')return json({device,links:[],registered:true,health:{...health,locked:alternateLocked},
          chats:[],projects:[],active:null,canStart:true});
        const base={device,registered,links};
        if(action==='directory')return json(base);
        if(action==='setup')health.installed=true;
        if(['health','setup'].includes(action))return json({...base,health});
        if(action==='register'){
          if(rejectOnce){rejectOnce=false;return json({error:'Sign in and open the main window.'},409);}
          registered=true;
        }
        const list={...base,registered,projects:showProject?[{id:project,title:'morph'}]:[],canStart:true,currentTitle:title,
          blank:active===draft?draft:undefined,
          chats:[{id:row,title:'Research notes'}],active:active===id?id:null};
        if(['register','list'].includes(action))return json(list);
        if(action==='unlink'){links=[];return json({...base,links});}
        if(action==='new')active=draft;
        else if(action==='open'||action==='import'){
          if(action==='import' && b.url!==url)return json({error:'Choose a private conversation URL.'},400);
          active=id;
          links=[{id,title,project:'morph',state:'ready',seen:Date.now()}];
        } else if(action==='read'){
          if(b.id!==active)return json({...base,away:true});
        } else errors.push('Unexpected desktop action '+action);
        return json({...list,links,active:active===id?id:null,session:{id:active,title:active===id?title:'New chat',
          project:'morph',revision:'rev',status:'ready',canReply:true,url:active===id?url:null,observedAt:Date.now(),
          config:{model:'Astra'},files:[],messages:active===id?[{role:'assistant',text:'Here is your report.'}]:[]}});
      }
      if(p.startsWith('api/')){
        if(req.method()==='POST' && /^(api\/session|api\/studio\/agents|api\/project)/.test(p))errors.push(p);
        return json({});
      }
      if(!extname(p))return route.fulfill({body:html,contentType:'text/html'});
      const file=p.startsWith('assets/')?await assets.get('/'+p):null;
      if(!file)return route.abort();
      return route.fulfill({body:file.body,contentType:({'.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml'})[extname(p)]||'application/octet-stream'});
    });
    const q=s=>page.locator(s), w=s=>q('dialog.dc-connect '+s);
    const drawer=async()=>{
      if(!await q('#dk-sess-plus').isVisible() || await q('#dk-side').evaluate(el=>el.inert))await q('#dk-menu-btn').click();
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
    await q('.dc-room:visible [data-send]:enabled').waitFor();
    assert.equal(await q('.dc-room textarea').inputValue(),'Unsent private draft');
    assert(!page.url().includes('draft'));
    assert(!JSON.stringify(calls).includes('Unsent private draft'));
    assert.deepEqual(calls.filter(b=>b.action==='new').map(b=>[b.device,b.project]),[['mac',project]]);
    assert.equal(await q('[data-desktop-link]').count(),0);
    assert.equal(await q('[data-project-list]').inputValue(),project);
    await page.reload();
    await q('.dc-room:visible textarea').waitFor();
    assert.equal(await q('[data-title]').textContent(),'New chat');
    assert.equal(await q('[data-project-list]').inputValue(),project);
    assert.equal(await q('.dc-room textarea').inputValue(),'','no private text on disk');
    assert.equal(calls.filter(b=>b.action==='new').length,1,'reload must not create another chat');
    await q('[data-import-session]').click();
    await w('[data-current]').waitFor();
    await check('import');
    await w('[data-url] input').fill('https://example.org/c/'+id);
    await w('[data-url] button').click();
    await w('[data-progress][data-error]').waitFor();
    assert.equal(links.length,0);
    await w('[data-url] input').fill(url);
    await w('[data-retry]').click();
    await w('[data-retry]:enabled').waitFor();
    assert.equal(await w('[data-url] input').inputValue(),url);
    await w('[data-new]').click();
    await w('[data-import]').click();
    assert.equal(await w('[data-url] input').inputValue(),url);
    await w('[data-url] button').click();
    await q('[data-title]').filter({hasText:title}).waitFor();
    assert.equal(await q('.dc-room textarea').inputValue(),'');
    assert(page.url().includes(id));
    await q('.dc-room textarea').fill('Keep my in-tab reply');
    await q('[data-tab-studio=agents]').click();
    await q('[data-desktop-badge]').filter({hasText:'Added'}).waitFor();
    await q('[data-tab-studio=desktop]').click();
    await q('.dc-room:visible textarea').waitFor();
    assert.equal(await q('.dc-room textarea').inputValue(),'Keep my in-tab reply');
    assert(!JSON.stringify(calls).includes('Keep my in-tab reply'));
    assert(!await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('Keep my in-tab reply')));
    await q('.dc-room textarea').fill('');
    await page.goto(home);
    await q('[data-chatgpt-list] [data-desktop-link]').filter({hasText:title}).waitFor();
    assert.equal(await q('#dk-hero-start').count(),0);
    assert.equal(await q('#dk-desktop-sessions [data-desktop-link]').count(),1);
    await check('sessions');
    await page.keyboard.press('Control+k');
    await q('#dk-palette-q').fill('@chatgpt #morph visual report');
    await q('#dk-palette-list').filter({hasText:title}).waitFor();
    await page.keyboard.press('Enter');
    await q('[data-turns]').filter({hasText:'Here is your report'}).waitFor();
    await q('[data-unlink]').click();
    await q('#dk-desktop-sessions [data-desktop-link]').waitFor({state:'detached'});
    await page.goto(home);
    await q('[data-import-chat]').click();
    await w('[data-current]').click();
    await q('[data-title]').filter({hasText:title}).waitFor();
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
    await q('[data-title]').filter({hasText:title}).waitFor();
    assert(calls.some(b=>b.action==='open'&&b.id===row));
    await page.goto('http://localhost/aios/onboarding');
    await q('[data-ob-chatgpt]').click();
    await w('[data-next]').filter({hasText:'Open workspace'}).click();
    await q('[data-title]').filter({hasText:title}).waitFor();
    assert(setupComplete);
    active='';
    await page.goto(home);
    const opens=calls.filter(b=>b.action==='open').length;
    await q('[data-chatgpt-list] a').click();
    await q('[data-reopen]').waitFor();
    assert.equal(calls.filter(b=>b.action==='open').length,opens);
    await q('[data-reopen]').click();
    await q('[data-title]').filter({hasText:title}).waitFor();
    alternateLocked=false;
    await q('[data-setup]').click();
    await w('[data-device]').selectOption('other');
    await w('.dc-verified').filter({hasText:'Spare Mac'}).waitFor();
    await w('[data-next]').click();
    await q('[data-refresh]:enabled').waitFor();
    assert.equal(await q('[data-mac]').inputValue(),'other');
    assert.equal(await q('[data-chat]').isVisible(),false);
    assert.equal(await q('[data-saved] button').count(),0);
    assert.equal(calls.filter(b=>b.action==='setup').length,1);
    assert.equal(calls.filter(b=>b.action==='register').length,2);
    if(width===390){
      await page.goto('http://localhost/aios/phone');
      await q('[data-chatgpt-list] a').filter({hasText:title}).waitFor();
      await check('phone');
      await q('.ph-chatgpt').click();
      await q('[data-create-session]').waitFor();
    }
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('ChatGPT onboarding',width,'· permissions, devices, verification, project draft, three imports, sessions, search and unlink passed');
  }
} finally {await browser.close();await rm(cacheDir,{recursive:true,force:true});}
