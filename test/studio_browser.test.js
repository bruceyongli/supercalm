// Drive the versioned app. All calls are intercepted, including launches, uploads and typing.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, extname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createWebAssets } from '../src/web_assets.js';
import { makeBrief, patchLines } from '../web/studio-review.js';
const webDir=fileURLToPath(new URL('../web/',import.meta.url)), cacheDir=await mkdtemp(join(tmpdir(),'studio-ui-'));
const assets=createWebAssets({webDir,cacheDir});
const html=await assets.html((await readFile(join(webDir,'app.html'),'utf8')).replace(/<link\b[^>]*https:\/\/fonts\.[^>]+>/g,''));
const now=Date.now(), base='abcd1234'.repeat(5), head='f7b1e012'.repeat(5);
const device='dev', projectId='p_lab';
const tools=[['codex','Codex','high'],['claude','Claude Code','max'],['pi','Pi','medium'],['agy','Antigravity',null]].map(([id,label,level])=>({id,label,efforts:level?['low',level]:[], defaultEffort:level,modelLabel:id==='pi'?'Pi default':label+' default',models:id==='pi'?[]:[{id:id+'-test',label:label+' default'}]}));
const sessions=tools.slice(0,3).map((t,i)=>({id:'s_'+t.id,project:'AIOS',project_id:projectId,title:['Reconnect after sleep','Preserve draft on retry','Check duplicate events'][i],execution_node:device,status:i===1?'waiting':'working',tool:t.id,model:t.id+'-test',branch:'supercalm/aios/'+t.id,last_activity:now-9000,
  summary:['Testing network interruption and resume.','Three checks passed. Ready to review.','Checking the event sequence after reconnect.'][i]}));
const run={id:'demo',project:'AIOS',projectId,device,createdAt:now-250000,base,title:'Keep drafts when the event stream reconnects',lanes:sessions.map(s=>({...s,sessionId:s.id}))};
const story={sessionId:'s_codex',status:'working',meta:{source:'transcript'},events:[
  {kind:'you',body:'保留断线前的输入草稿。',ts:now-120000},
  {kind:'check',title:'Reconnect tests passed',ts:now-90000},
  {kind:'report',body:'Draft restored after reconnect.\npassword: example-only\nAwaiting review.',ts:now-10000}]};
const patch='diff --git a/web/live.js b/web/live.js\n--- a/web/live.js\n+++ b/web/live.js\n@@ -8,4 +8,5 @@ function subscribe() {\n   const prior = readDraft();\n-  reconnect();\n+  await reconnect();\n+  restoreDraft(prior);\n   refresh();\n }\n@@ -42 +43 @@\n-keep = false;\n+keep = true;\n';
const changes={sessionId:'s_codex',branch:'feature/reconnect',head,base,scope:'Launch commit to working tree',warnings:[],files:[{path:'web/live.js',status:'M',additions:3,deletions:2,patch},{path:'test/reconnect.test.js',status:'A',additions:1,deletions:0,patch:'@@ -0,0 +1 @@\n+verifyDraft();\n'}]};
assert.equal(patchLines(patch).at(-1).after,43);
assert.throws(()=>makeBrief(sessions[1],story,changes),/changed/);
assert.doesNotMatch(makeBrief(sessions[0],story,changes),/example-only/);
const browser=await chromium.launch();
try {
  for(const width of [1440,1024,820,390]) {
    const page=await browser.newPage({viewport:{width,height:930},hasTouch:width<900,serviceWorkers:'block'});
    page.setDefaultTimeout(6000);
    const errors=[], launches=[], posts=[], sends=[];
    let changed=false;
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{window.EventSource=class{addEventListener(){} close(){}};});
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!=='http://localhost'||!url.pathname.startsWith('/aios/'))return route.abort();
      const p=url.pathname.slice(6),json=data=>route.fulfill({json:data});
      if(p==='api/phone/home')return json({sessions,counts:{}});
      if(p==='api/launch-options')return json({projects:[{id:projectId,name:'AIOS',path:'/fixture'}],executionDevices:[{id:device,label:'Development Mac',online:true,default:true}],tools});
      if(p==='api/studio/capabilities')return json({device,projectId,parallel:true,wiki:true,checkedAt:now,agents:tools.map((t,i)=>({id:t.id,state:i===3?'missing':'installed',version:['0.180.0','2.1.0','1.11.0',null][i],skills:i===0?['accessibility','browser-check']:[],flags:['--model','--resume'],supported:true}))});
      if(p==='api/studio/runs') {
        if(req.method()==='GET')return json({runs:[run]});
        const body=req.postDataJSON(); posts.push(body);
        assert.equal(req.headers()['x-aios-studio'],'1');
        if(posts.length===1)return route.abort();
        return json({run:{...run,id:body.id,title:body.task}});
      }
      if(p==='api/session') {launches.push(req.postDataJSON());return json({error:'Captured in fixture.'});}
      if(p==='api/session/s_codex')return json({...sessions[0],project:{id:projectId,name:'AIOS'},autonomy:'ask',effort:'high',composer_history:[{text:'historical request'}]});
      if(p.endsWith('/changes'))return json(changed?{...changes,head:'e'.repeat(40)}:changes);
      if(p.endsWith('/story'))return json(story);
      if(p.endsWith('/agents'))return json({agents:[]});
      if(/\/(type|input|key|answers)$/.test(p))sends.push(p);
      if(p.startsWith('api/'))return json({});
      if(!extname(p))return route.fulfill({body:html,contentType:'text/html'});
      const asset=p.startsWith('assets/')?await assets.get('/'+p):null;
      const file=resolve(webDir,p);
      if(!asset&&!file.startsWith(webDir))return route.abort();
      const body=asset?.body || await readFile(file).catch(()=>null);
      if(!body)return route.abort();
      return route.fulfill({body,contentType:({'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'})[extname(p)]||'application/octet-stream'});
    });
    const pick=s=>page.locator(s);
    const snapshot=async name=>{
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1), `${name} ${width} overflowed`);
      if(process.env.AIOS_TEST_SCREENSHOTS && [1440,390].includes(width))await page.screenshot({path:join(process.env.AIOS_TEST_SCREENSHOTS,`${name}-${width}.png`),animations:'disabled'});
    };
    await page.goto('http://localhost/aios/studio');
    await pick('[data-new=pi]').waitFor(); assert(await pick('[data-new=agy]').isDisabled());
    await pick('.st-agent summary').first().click(); await snapshot('agents');
    await pick('[data-new=pi]').click(); await pick('#nl-task').waitFor();
    assert(await pick('#nl-task').evaluate(e=>e===document.activeElement));
    await pick('#nl-task').fill('Test the latest changes.'); await pick('#nl-go').click();
    assert.equal(launches.length,0); await pick('#nl-pi-full').check(); await pick('#nl-go').click();
    await page.waitForFunction(()=>document.querySelector('#nl-gate')?.textContent.includes('Captured'));
    assert.equal(launches[0].autonomy,'full'); assert.equal(launches[0].tool,'pi');
    await pick('#nl-cancel').click();
    await pick('[data-tab-studio=runs]').click(); await pick('[data-lane=s_codex]').waitFor();
    await pick('[data-task]').fill('Keep the draft across a network outage. Verify reconnect and compare the results.');
    await pick('[data-choice][value=pi]').check(); assert(await pick('[data-start]').isDisabled());
    await pick('[data-pi-check] input').check(); await snapshot('runs');
    await pick('[data-start]').click(); await page.getByText('Retry same request',{exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('[data-outcome]').textContent.includes('Run recorded'));
    assert.equal(posts.length,2); assert.deepEqual(posts[0],posts[1]); assert.equal(posts[1].piFull,true);
    await pick('[data-lane=s_codex] a').first().click(); await pick('#reply').fill('保留这个草稿');
    const open=async action=>{await pick('#workspace-add').click(); await pick(`[data-studio-action=${action}]`).click();};
    await open('changes'); await pick('.st-line.add').first().click(); await pick('[data-note]').fill('Keep the original buffer if reconnect fails.');
    await snapshot('diff'); changed=true; await pick('[data-apply]').click(); await page.getByText(/The diff changed/).waitFor();
    assert.equal(await pick('#reply').inputValue(),'保留这个草稿'); changed=false;
    await pick('[data-apply]').click(); await pick('.st-modal').waitFor({state:'detached'});
    const draft=await pick('#reply').inputValue(); assert.match(draft,/^保留这个草稿[\s\S]*web\/live\.js:9 \(new\)/);
    await open('handoff'); await pick('[data-brief]').waitFor();
    const text=await pick('[data-brief]').inputValue(); assert(text.includes(head)&&text.includes('保留断线前')&&!text.includes('example-only')&&!text.includes('保留这个草稿'));
    await pick('[data-dest-agent]').selectOption('claude'); await snapshot('handoff'); await pick('[data-apply]').click();
    assert.equal(await pick('#nl-task').inputValue(),text); assert.equal(await pick('#nl-auto').inputValue(),'ask');
    assert.equal(await pick('#nl-tool button.on').getAttribute('data-tool'),'claude'); assert(await pick('#nl-project').isDisabled());
    await pick('#nl-cancel').click(); assert.equal(await pick('#reply').inputValue(),draft);
    assert.equal(launches.length,1); assert.deepEqual(sends,[]); assert.deepEqual(errors,[]);
    await page.close(); console.log(`Agent Studio ${width}: versioned routes, Pi consent, same-ID retry, anchored review and handoff passed`);
  }
} finally { await browser.close(); await rm(cacheDir,{recursive:true,force:true}); }
