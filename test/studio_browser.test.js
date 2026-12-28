// Drive the versioned app. All calls are intercepted, including launches, uploads and typing.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, extname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { setImmediate as tick } from 'node:timers/promises';
import { studioWorkflows } from '../src/studio_workflows.js';
import { studioDesigns } from '../src/studio_designs.js';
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
    const page=await browser.newPage({viewport:{width,height:930},hasTouch:width<900});
    page.setDefaultTimeout(6000);
    const errors=[], launches=[], posts=[], sends=[];
    let changed=false;
    let versions=[], job=null;
    const actions=[],designLaunches=[];
    const db=new DatabaseSync(':memory:');
    const getProject=id=>id===projectId?{id,lifecycle:'persistent',path:'/fixture'}:null;
    const actors=sessions.map(s=>({...s,revision:3,category:'review',status:'waiting'}));
    actors.push({...actors[0],id:'s_inspect',title:'Compare both designs'});
    const getSession=id=>actors.find(s=>s.id===id);
    const designs=studioDesigns({db,getProject,getSession,host:async()=>({level:'healthy'}),hermes:async()=>true,
      generate:async()=>({engine:'hermes',model:'Local Qwen',checks:'All steps visible on mobile.',css:'body{padding:20px}',
        html:'<section data-screen="brief"><h2>Weekly focus</h2><button data-go="details">Review draft</button></section><section data-screen="details"><button data-go="brief">Return</button></section>'})});
    const designId=randomUUID();
    designs.submit({projectId,id:designId,action:'create',brief:'Weekly focus · Interactive chart',engine:'hermes'});
    await tick();
    const workflows=studioWorkflows({db,getSession,getProject,designs});
    const plan={id:randomUUID(),projectId,designId,action:'create',title:'Agent Studio · Design handoff',steps:[
      {kind:'agent',tool:'codex',name:'Build A',task:'Build the chart',needs:['approval']},
      {kind:'agent',tool:'claude',name:'Build B',task:'Build the chart',needs:['approval']},
      {kind:'agent',tool:'codex',name:'Compare',task:'Verify delivery',needs:['n0','n1']},
      {kind:'human',name:'Sign off',task:'Check mobile evidence',needs:['n2']}]};
    workflows.submit(plan);
    const drawings = new Map();
    const sample = {css:'body{padding:16px}section{display:none!important}section.active[data-screen=review]{display:grid!important}', html:'<section data-screen="first"><a href="/bad">url</a><img src="/bad"><button data-go="review" onclick="top.location=1">Open review</button></section><section data-screen="review"><button data-go="first">Go back</button><script>document.body.remove()</script></section>', checks:'No overflow'};
    let leak=false;
    page.on('pageerror',e=>errors.push(e.message));
    // Playwright's serviceWorkers:block shim reads navigator.serviceWorker
    // inside every frame, including opaque origins where that read throws.
    await page.addInitScript(()=>{if (window===top) delete Navigator.prototype.serviceWorker; window.EventSource=class{addEventListener(){} close(){}};});
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!=='http://localhost'||!url.pathname.startsWith('/aios/'))return route.abort();
      const p=url.pathname.slice(6),json=data=>route.fulfill({json:data});
      if (p==='bad'||url.pathname==='/bad') leak=true;
      if (p==='api/studio/workflows') {
        try{
          if(req.method()==='GET')return json(workflows.load(projectId,url.searchParams.get('id')));
          assert.equal(req.headers()['x-aios-studio'],'1');
          return json(workflows.submit(req.postDataJSON()));
        }catch(error){return route.fulfill({status:error.status||400,json:{error:error.message}});}
      }
      if(p==='api/studio/designs' && url.searchParams.get('id')===designId) return json(await designs.list(projectId,designId));
      if (p==='api/studio/designs') {
        if (req.method()==='GET') {
          const design=drawings.get(url.searchParams.get('id')) || null;
          const response={projectId,engines:[{id:'hermes',label:'Hermes ACP',installed:true}],model:'Local Qwen',versions,design,job};
          job=null;
          return json(response);
        }
        assert.equal(req.headers()['x-aios-studio'],'1');
        const body=req.postDataJSON(); actions.push(body.action);
        const {id,action}=body;
        assert.equal(body.projectId,projectId);
        if (action==='approve') {
          const d=drawings.get(id); d.approvedAt=now;
          return json({design:d});
        }
        const parent=drawings.get(body.target);
        if (action==='review') {
          assert(body.image.startsWith('data:image/jpeg;base64,'));
          parent.reviews.push({id,createdAt:now,engine:body.engine,review:'Check heading spacing.'});
        } else {
          const d={...sample,projectId,version:versions.length+1,id,engine:body.engine,brief:parent?.brief||body.brief,feedback:body.feedback,createdAt:now,approvedAt:null,reviews:[],parent:parent?.id};
          drawings.set(id,d); versions.unshift({...d,title:d.brief});
        }
        return json({id,action,target:body.target,state:'working',startedAt:now});
      }
      if(p==='api/phone/home')return json({sessions:[...sessions,actors.at(-1)],counts:{}});
      if(p==='api/launch-options')return json({projects:[{id:projectId,name:'AIOS',path:'/fixture'}],executionDevices:[{id:device,label:'Development Mac',online:true,default:true}],tools});
      if(p==='api/studio/capabilities')return json({device,projectId,parallel:true,wiki:true,checkedAt:now,agents:tools.map((t,i)=>({id:t.id,state:i===3?'missing':'installed',version:['0.180.0','2.1.0','1.11.0',null][i],skills:i===0?['accessibility','browser-check']:[],flags:['--model','--resume'],supported:true}))});
      if(p==='api/studio/runs') {
        if(req.method()==='GET')return json({runs:[run]});
        const body=req.postDataJSON(); posts.push(body);
        assert.equal(req.headers()['x-aios-studio'],'1');
        if(posts.length===1)return route.abort();
        return json({run:{...run,id:body.id,title:body.task}});
      }
      if(p==='api/studio/design-session') return json({flow:workflows.reference(url.searchParams.get('session')),design:versions[1] ? {projectId,id:versions[1].id,version:1} : null});
      if(p==='api/session' && req.postDataJSON().studioDesign) {
        assert.equal(req.headers()['x-aios-studio'],'1');
        designLaunches.push(req.postDataJSON());
        return json({error:'Captured design launch.'});
      }
      if(p==='api/session') {launches.push(req.postDataJSON());return json({error:'Captured in fixture.'});}
      if(p==='api/session/s_codex')return json({...sessions[0],project:{id:projectId,name:'AIOS'},autonomy:'ask',effort:'high',composer_history:[{text:'historical request'}]});
      if(p.endsWith('/changes'))return json(changed?{...changes,head:'e'.repeat(40)}:changes);
      if(p==='api/session/s_inspect/story')return json({sessionId:'s_inspect',events:[{kind:'report',body:'See /Users/test/review.png\nREWORK n0: Please fix the contrast.'}]});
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
    await pick('[data-node=approval]').waitFor();
    assert.equal(await pick('[data-node]').count(),6);
    assert.equal(await pick('.wf-line').count(),6);
    assert.equal(await pick('[data-node=approval]').getAttribute('aria-pressed'),'true');
    const flowShot=async name=>{
      await page.waitForTimeout(150);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      if(process.env.AIOS_TEST_SCREENSHOTS)await pick('#view').screenshot({path:join(process.env.AIOS_TEST_SCREENSHOTS,`${name}-${width}.png`),animations:'disabled'});
    };
    await flowShot('workflow');
    if(width===1440){
      for(const w of [1280,980,356,1440]){
        await page.setViewportSize({width:w,height:930});
        await page.waitForFunction(()=>{
          const view=document.querySelector('.wf-scroll');
          return view.scrollWidth<=view.clientWidth+1 && [...view.querySelectorAll('[data-node]')].every(node=>{
            const box=node.getBoundingClientRect(), bounds=view.getBoundingClientRect();
            return box.left>=bounds.left && box.right<=bounds.right;
          });
        });
        if(process.env.AIOS_TEST_SCREENSHOTS)await pick('#view').screenshot({path:join(process.env.AIOS_TEST_SCREENSHOTS,`fit-${w}.png`),animations:'disabled'});
      }
    }
    if(width===1440 || width===390){
      await pick('[data-act=preview]').click();
      const prototype=page.frameLocator('[data-full-preview] iframe');
      await prototype.getByText('Review draft').click();
      await prototype.getByText('Return').click();
      await page.keyboard.press('Escape');
      await pick('[data-node=n2]').click();
      assert.match(await pick('.wf-why').innerText(),/Build A.*Build B/);
      assert.equal(await pick('[data-act=launch]').count(),0);
      await pick('[data-queue]').click();await pick('.wf-events [data-jump=approval]').click();
      await pick('[data-act=approve]').click();await pick('dialog button[type=submit]').click();
      await pick('[data-act=launch]').waitFor();
      assert.equal(await pick('[data-node=n0]').getAttribute('data-state'),'ready');
      for(const [step,sid] of [['n0','s_codex'],['n1','s_claude']]){
        await pick('[data-node='+step+']').click();
        await pick('[data-act=link]').click();
        await pick('dialog [data-sid]').selectOption(sid);
        await pick('dialog button[type=submit]').click();
        await pick('[data-node='+step+'][data-state=waiting]').waitFor();
        await pick('[data-node='+step+']').click();
        await pick('[data-act=deliver]').click();
        await pick('dialog textarea').fill('Delivered '+step);
        await pick('dialog button[type=submit]').click();
        await pick('[data-node='+step+'][data-state=done]').waitFor();
      }
      await pick('[data-act=launch]').click();
      assert.match(await pick('#nl-task').inputValue(),/Delivered n0[\s\S]*Delivered n1/);
      await pick('#nl-cancel').click();
      await pick('[data-act=link]').click();
      await pick('dialog [data-sid]').selectOption('s_inspect');
      await pick('dialog button[type=submit]').click();
      await pick('[data-node=n2][data-state=waiting]').waitFor();
      await pick('[data-suggestion] p').waitFor();
      assert.match(await pick('[data-story] a').getAttribute('href'),/review.png/);
      await pick('[data-act=return]').click();
      assert.equal(await pick('dialog select').inputValue(),'n0');
      assert.equal(await pick('dialog textarea').inputValue(),'Please fix the contrast.');
      await pick('dialog button[type=submit]').click();
      await pick('[data-node=n0][data-state=rework]').waitFor();
      assert.match(await pick('[data-queue]').innerText(),/Needs you/);
      assert.equal(await pick('[data-node=n1]').getAttribute('data-state'),'done');
      assert.equal(await pick('[data-node=n2]').getAttribute('data-state'),'locked');
      await pick('[data-story] .wf-story').waitFor();
      assert.doesNotMatch(await pick('[data-story]').innerText(),/example-only/);
      await flowShot('rework');
      if(width===1440){
        await pick('[data-node=n0]').dblclick();
        await pick('#reply').fill('Existing draft.');
        await pick('#workspace-add').click();await pick('[data-open-flow]').click();
        await pick('[data-act=draft]').click();
        await page.waitForFunction(()=>document.querySelector('#reply')?.value.includes('Please fix the contrast.'));
        assert.match(await pick('#reply').inputValue(),/^Existing draft\./);
        assert.deepEqual(sends,[]);
        await pick('#workspace-add').click();await pick('[data-open-flow]').click();
        await pick('[data-node=n0][data-state=rework]').waitFor();
      }
      await pick('.wf-switch [data-mode=history]').click();
      await pick('.wf-events button').filter({hasText:'Please fix the contrast.'}).click();
      await pick('[data-scale=plus]').click();await pick('[data-scale=fit]').click();
      await pick('[data-create]').click();
      await pick('[data-wf-name]').fill('Same role, different settings');
      await pick('[data-wf-template]').selectOption('series');
      await pick('[data-row="0"] [data-prop=task]').fill('Compare screen candidates');
      await pick('[data-copy]').first().click();
      await pick('[data-row="1"] [data-prop=effort]').selectOption('low');
      await flowShot('builder');
      await pick('dialog button[type=submit]').click();
      await pick('[data-node=n0][data-state=ready]').waitFor();
      assert.match(await pick('[data-node=n1]').innerText(),/low/);
      await pick('[data-node=n2]').click();assert.equal(await pick('.wf-input').count(),2);
    }
    await pick('[data-tab-studio=design]').click();
    await pick('[data-example]').click();
    await snapshot('designer');
    if(width===1440 || width===390) {
      await pick('[data-generate]').click();
      await pick('[data-busy]').waitFor();
      await pick('[data-open-review]').waitFor();
      const canvas=page.frameLocator('[data-current] iframe');
      await canvas.getByText('Open review').click();
      assert.equal(await canvas.locator('section:visible').evaluate(el=>getComputedStyle(el).display),'grid');
      await canvas.getByText('Go back').click();
      assert.equal(await canvas.locator('section:visible').getAttribute('data-screen'),'first');
      assert.equal(await canvas.locator('script:not([nonce]),a,img,[onclick]').count(),0);
      await pick('[data-width]').click(); await pick('[data-expand]').click();
      await snapshot('canvas');
      await pick('[data-expand]').click();
      assert.equal(await pick('[data-develop]').count(),0);
      await pick('[data-open-review]').click();
      await pick('[data-approve]').click();
      await pick('[data-developer]').selectOption('claude');
      await pick('[data-develop]').click();
      assert.match(await pick('#nl-task').inputValue(),/approved design v1/);
      assert.equal(await pick('#nl-auto').inputValue(),'ask');
      assert.equal(await pick('#nl-tool button.on').getAttribute('data-tool'),'claude');
      assert.equal(designLaunches.length,0);
      await pick('#nl-go').click();
      await page.waitForFunction(()=>document.querySelector('#nl-gate')?.textContent.includes('Captured design launch'));
      assert.equal(designLaunches.length,1);
      assert.equal(designLaunches[0].studioDesign,versions[0].id);
      assert.equal(designLaunches[0].studioProject,projectId);
      assert.equal(designLaunches[0].tool,'claude');
      assert.doesNotMatch(designLaunches[0].task,/onclick|document.body.remove/);
      await pick('#nl-cancel').click(); assert.equal(launches.length,0);
      await pick('[data-request]').fill('Increase the spacing');
      await pick('[data-generate]').click();
      await pick('[data-compare]').click(); await pick('[data-other] iframe').waitFor();
      assert.equal(await pick('[data-develop]').count(),0);
      await snapshot('versions');
      await pick('[data-versions]').selectOption(versions[1].id);
      await pick('[data-develop]').waitFor();
      if(width===1440){
        const shot={name:'screen.png',mimeType:'image/png',buffer:await page.screenshot()};
        await pick('.ds-check summary').click();
        for(const file of ['reference','build'])await pick('[data-'+file+']').setInputFiles(shot);
        await pick('[data-review]').click();
        await page.getByText('Check heading spacing.').waitFor();
        assert.deepEqual(actions,['create','approve','revise','review']);
      }
      assert(!leak);
    }
    await pick('[data-tab-studio=agents]').click();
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
    if (versions[1]) {
      await pick('#workspace-add').click();
      await pick('[data-open-design]').click();
      await pick('[data-develop]').waitFor();
      assert.equal(await pick('[data-versions]').inputValue(),versions[1].id);
      assert.equal(designLaunches.length,1);
    }
    await page.close(); db.close(); console.log(`Agent Studio ${width}: workflows, rework, versioned routes, Pi consent, same-ID retry, anchored review and handoff passed`);
  }
} finally { await browser.close(); await rm(cacheDir,{recursive:true,force:true}); }
