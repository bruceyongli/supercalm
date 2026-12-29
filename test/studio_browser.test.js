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
import { agentSetup } from '../src/agent_setup.js';
import { designers,designerFor } from '../web/design-identity.js';
import { designerSessions } from '../src/design_threads.js';
import { designModels } from '../src/design_settings.js';
import { ROOT } from '../src/config.js';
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
    const errors=[], launches=[], posts=[], sends=[], visualPosts=[], visualRuns=[];
    let unavailable=false;
    let changed=false;
    let versions=[];
    const actions=[],designLaunches=[],opened=[];
    let dropResponse=false;
    const db=new DatabaseSync(':memory:');
    const getProject=id=>id===projectId?{id,name:'AIOS',lifecycle:'persistent',path:ROOT}:null;
    const actors=sessions.map(s=>({...s,revision:3,category:'review',status:'waiting'}));
    actors.push({...actors[0],id:'s_inspect',title:'Compare both designs'});
    const getSession=id=>actors.find(s=>s.id===id);
    const registered=new Map([[designers[0].id,'spark']]);
    const profiles={
      added:()=>designers.filter(a=>registered.has(a.id)).map(a=>({...a,model:registered.get(a.id)})),
      resolve:engine=>{
        const d=designerFor(engine);
        assert(registered.has(d.id));return {name:d.skill,source:'fixture',version:d.version};
      },
      add:async id=>registered.set(id,'spark'),
      settings:({action,id,model})=>{
        if(action==='remove')registered.delete(id);else registered.set(id,model);
        return {designers:profiles.added()};
      }
    };
    const defaults={configure({id,effort,action}){
      assert.equal(id,'pi');
      return {tools:tools.map(t=>t.id===id && action==='configure'?{...t,configured:true,defaultEffort:effort}:t)};
    }};
    const setup=agentSetup({profiles,defaults,model:async({catalog})=>catalog.filter(a=>a.role==='designer').map(a=>({id:a.id,operation:'connect-canvas'})),
      ensureDesign:async()=>{},device:id=>assert.equal(id,device),authorize:async()=>{},connectCode:async(dev,id)=>({id,version:'1.12.0'})});
    const designs=studioDesigns({db,getProject,getSession,profiles,host:async()=>({level:'healthy'}),hermes:async()=>true,
      generate:async({brief,image,engine,profile})=>image ? {engine,review:'Check heading spacing.'} :
        brief!=='Weekly focus · Interactive chart' ? {...sample,engine,skill:profile?.name,model:'Local Qwen'} : ({engine:'hermes',model:'Local Qwen',checks:'All steps visible on mobile.',css:'body{padding:20px}',
        html:'<section data-screen="brief"><h2>Weekly focus</h2><button data-go="details">Review draft</button></section><section data-screen="details"><button data-go="brief">Return</button></section>'})});
    const designId=randomUUID();
    designs.submit({projectId,id:designId,action:'create',brief:'Weekly focus · Interactive chart',engine:'hermes'});
    await tick();
    registered.clear();
    const workflows=studioWorkflows({db,getSession,getProject,designs});
    const plan={id:randomUUID(),projectId,designId,action:'create',title:'Agent Studio · Design handoff',steps:[
      {kind:'agent',tool:'codex',name:'Build A',task:'Build the chart',needs:['approval']},
      {kind:'agent',tool:'claude',name:'Build B',task:'Build the chart',needs:['approval']},
      {kind:'agent',tool:'codex',name:'Compare',task:'Verify delivery',needs:['n0','n1']},
      {kind:'human',name:'Sign off',task:'Check mobile evidence',needs:['n2']}]};
    workflows.submit(plan);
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
      if(p==='api/studio/agents'){
        if(req.method()==='GET')return json(setup.snapshot());
        assert.equal(req.headers()['x-aios-studio'],'1');
        assert.equal(req.headers()['x-aios-pairing'],'1');
        return json(await setup.submit(req.postDataJSON()));
      }
      if(p==='api/studio/design-context')return json(designs.context(url.searchParams.get('project')));
      if(p==='api/studio/designs'){
        const param=k=>url.searchParams.get(k);
        try{
          if(req.method()==='GET'){
            const result=await designs.list(param('project'),param('id'),param('thread'));
            if(param('thread'))result.flows=workflows.forDesign(projectId,param('thread'));
            return json(result);
          }
          assert.equal(req.headers()['x-aios-studio'],'1');
          const body=req.postDataJSON(); actions.push(body.action);
          assert.equal(body.projectId,projectId);
          if(body.action==='review')assert(body.image.startsWith('data:image/jpeg;base64,'));
          const result=designs.submit(body);
          if(body.action==='open'){
            opened.push(body);
            if(dropResponse && body.engine==='hermes' && body.model==='astra'){
              dropResponse=false;
              return route.abort();
            }
          }
          return json(result);
        }catch(e){return route.fulfill({status:400,json:{error:e.message}});}
      }
      if(p==='api/phone/home')return json({sessions:[...sessions,actors.at(-1)],designerSessions:designerSessions(db),counts:{}});
      if(p==='api/launch-options')return json({projects:[{id:projectId,name:'AIOS',path:'/fixture'}],executionDevices:[{id:device,label:'Development Mac',online:true,default:true}],tools,designModels:designModels(),designers:profiles.added()});
      if(p==='api/studio/capabilities')return json({device,projectId,parallel:!unavailable,wiki:true,checkedAt:now,agents:tools.map((t,i)=>({id:t.id,parallel:t.id!=='agy',state:i===3?'missing':'installed',version:['0.180.0','2.1.0','1.11.0',null][i],skills:i===0?['accessibility','browser-check']:[],flags:['--model','--resume'],supported:true})).concat(await designs.inventory())});
      if(p==='api/studio/runs') {
        if(req.method()==='GET')return json({runs:[...visualRuns,run]});
        const body=req.postDataJSON();
        assert.equal(req.headers()['x-aios-studio'],'1');
        if(body.tools.some(id=>designers.some(d=>d.id===id))){
          visualPosts.push(body);
          const lanes=body.tools.map(id=>({tool:'designer',agentId:id,designModel:body.agentSettings[id].model,designEffort:body.agentSettings[id].effort,
            sessionId:'d_'+randomUUID(),status:'working',summary:'Queued'}));
          const record={id:body.id,title:body.task,device:'local',projectId,createdAt:Date.now(),base:'',lanes};
          visualRuns.unshift(record);
          return json({run:record});
        }
        posts.push(body);
        if(posts.length===1)return route.abort();
        return json({run:{...run,id:body.id,title:body.task}});
      }
      if(p==='api/studio/design-session') return json({flow:workflows.reference(url.searchParams.get('session')),design:versions[1] ? {projectId,id:versions[1].id,root:versions[1].root,version:1} : null});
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
    assert.equal(await pick('[data-tab-studio=design]').count(),0);
    const drawer=async()=>{if(!await pick('#dk-sess-plus').isVisible() || await pick('#dk-side').evaluate(el=>el.inert))
      await pick('body.session-page [data-rail-toggle],body:not(.session-page) #dk-menu-btn').first().click();};
    await page.goto('http://localhost/aios/studio?project='+projectId+'&design='+designId);
    await pick('[data-open-review]').waitFor();
    assert.match(page.url(),new RegExp('session\\?id=d_'+designId));
    assert.equal(await pick('#term,[data-mode=terminal]').count(),0);
    assert.match(await pick('#composer-notice').textContent(),/unavailable/);
    assert.equal(await pick('#dk-sessions [data-designer][aria-current]').count(),1);
    await pick('[data-links]').click();
    await pick('dialog a[href*="'+plan.id+'"]').click();
    await pick('[data-node=design]').click();
    await pick('[data-act=designer]').click();
    await pick('[data-open-review]').waitFor();
    await drawer();
    await pick('#dk-sess-plus').click();
    assert.equal(await pick('#nl-tool [data-tool=designer],#nl-tool [data-role=designer]').count(),0);
    assert.equal(await pick('#nl-coding-label').innerText(),'Coding');
    assert.equal(await pick('#nl-design-label').innerText(),'Design');
    assert.equal(await pick('#nl-designers .nl-no-designers').innerText(),'No agents added');
    await snapshot('launcher-empty');
    await pick('#nl-task').fill('Keep my draft');
    await pick('#nl-add-agent').click();
    await pick('.agent-setup [data-id=opendesign]').waitFor();
    assert.deepEqual(await pick('.as-roles [data-role]').allTextContents(),['Design','Coding']);
    await snapshot('add-agent');
    await pick('.agent-setup [data-role=coding]').click();
    await pick('.agent-setup [data-id=pi] input').check();
    await pick('.agent-setup [data-add]').click();
    await pick('.agent-setup [data-id=pi] [data-use]').waitFor();
    const piSetup=pick('.agent-setup [data-id=pi]');
    assert(await piSetup.locator('[data-default-model]').isVisible());
    await piSetup.locator('[data-default-effort]').selectOption('low');
    await piSetup.locator('[data-reset]').waitFor();
    assert.equal(await piSetup.locator('[data-default-effort]').inputValue(),'low');
    await piSetup.locator('[data-reset]').click();
    await piSetup.locator('[data-reset]').waitFor({state:'detached'});
    assert.equal(await piSetup.locator('[data-default-effort]').inputValue(),'medium');
    await pick('.agent-setup [data-role=designer]').click();
    await pick('.as-find input').fill('我需要设计师');
    await pick('.as-find button').click();
    await pick('.as-card input:checked').first().waitFor();
    assert.equal(await pick('.as-card input:checked').count(),3);
    await snapshot('role');
    await pick('.agent-setup [data-add]').click();
    await pick('.as-card [data-use]').first().waitFor();
    assert.equal(await pick('.as-card [data-use]').count(),3);
    assert.equal(await pick('.agent-setup [data-add]').textContent(),'Use all 3 designers');
    await page.waitForFunction(()=>document.querySelector('#composer-notice')?.hidden);
    await pick('.as-card[data-id=opendesign] [data-default-model]').selectOption('astra');
    await pick('.as-result').filter({hasText:'Saved'}).waitFor();
    await snapshot('agents-ready');
    await pick('.agent-setup [data-add]').click();
    assert(await pick('#nl-multiple').isChecked());
    assert.equal(await pick('#nl-task').inputValue(),'Keep my draft');
    await pick('#nl-add-agent').click();
    const remove=pick('.as-card[data-id=hermes-claude-design] [data-remove]');
    await remove.click();await remove.click();
    await pick('.as-card[data-id=hermes-claude-design] input').waitFor();
    await page.waitForFunction(()=>document.querySelector('#composer-notice')?.textContent.includes('unavailable'));
    assert.equal(await pick('#nl-tool [data-tool=hermes-claude-design]').count(),0);
    await pick('.agent-setup [data-all]').click();
    await pick('.agent-setup [data-add]').click();
    await pick('.as-card[data-id=opendesign] [data-use]').click();
    assert.equal(await pick('#nl-task').inputValue(),'Keep my draft');
    assert.equal(await pick('#nl-model').inputValue(),'astra');
    await pick('#nl-task').fill('');
    await pick('#nl-tool [data-tool=hermes-claude-design]').click();
    assert.deepEqual(await page.getByRole('group',{name:'Coding',exact:true}).locator('button').allTextContents(),tools.map(t=>t.label));
    assert.deepEqual(await page.getByRole('group',{name:'Design',exact:true}).locator('button').allTextContents(),designers.map(d=>d.label));
    assert.equal(await pick('#nl-model').inputValue(),'spark');
    assert(await pick('#nl-model').isVisible()); assert(!await pick('#nl-device').isVisible());
    assert(await pick('#nl-auto').isVisible()); assert(!await pick('#nl-effort').isVisible());
    assert.equal(await pick('#nl-auto').inputValue(),'canvas');
    assert(await pick('#nl-auto').isDisabled());
    assert.equal(await pick('#nl-go').innerText(),'Launch');
    assert.equal(await pick('label[for=nl-task]').innerText(),'Task');
    const geometry=()=>page.evaluate(()=>['#nl-model','#nl-auto','#nl-effort'].map(selector=>{
      const el=document.querySelector(selector),box=el.getBoundingClientRect();
      return [el.parentElement.parentElement.className,box.width,box.height].map(x=>typeof x==='number'?Math.round(x):x);
    }));
    await pick('#nl-tool [data-tool=codex]').click();
    const codingLayout=await geometry();
    await pick('#nl-auto').selectOption('auto');
    await pick('#nl-tool [data-tool=opendesign]').click();
    assert.deepEqual(await geometry(),codingLayout);
    await pick('#nl-tool [data-tool=pi]').click();
    assert.equal(await pick('#nl-auto').inputValue(),'full');
    await pick('#nl-tool [data-tool=codex]').click();
    assert.equal(await pick('#nl-auto').inputValue(),'auto');
    assert.equal(await pick('#nl-device').inputValue(),device);
    await pick('#nl-tool [data-tool=hermes-claude-design]').click();
    await pick('#nl-model').selectOption('codex:gpt-5.5');
    await pick('#nl-effort').selectOption('high');
    assert.equal(await pick('#nl-prompts option').nth(1).innerText(),'Redesign a flow');
    await pick('#nl-canvas summary').click();
    const launchContext=pick('#nl-canvas [data-project-preview]');
    await launchContext.filter({hasText:'New session'}).waitFor();
    await pick('#nl-canvas [data-context]').fill('Keep the primary action in reach on a phone.');
    await snapshot('context');
    await pick('#nl-canvas summary').click();
    await snapshot('launcher');
    await pick('#nl-go').click();
    await pick('[data-example]').click();
    const designSession=new URL(page.url()).searchParams.get('id'),thread=designSession.slice(2);
    assert.notEqual(thread,designId);
    assert.equal(await pick('[data-intro-author]').textContent(),'Hermes claude-design');
    await snapshot('designer');
    const modelPill=pick('#composer-settings-toggle span');
    assert.equal(await modelPill.innerText(),'GPT-5.5');
    assert(await modelPill.isVisible());
    assert.equal(await pick('#composer-settings-toggle svg').count(),2);
    assert.equal(await pick('#s-settings .setting-model select').getAttribute('aria-label'),'Model');
    assert.equal(await pick('#s-settings .setting-effort select').getAttribute('aria-label'),'Reasoning');
    assert.equal(await pick('#s-settings .setting').nth(2).textContent(),'PermissionsCanvas only');
    await pick('#composer-settings-toggle').click();
    assert.equal(await pick('[data-set=model]').inputValue(),'codex:gpt-5.5');
    assert.equal(await pick('[data-set=effort]').inputValue(),'high');
    assert.equal(await pick('#s-settings [data-engine]').count(),0);
    assert.equal(await pick('#s-settings .setting').count(),3);
    await pick('[data-set=model]').selectOption('astra');
    await pick('[data-set=effort]').selectOption('xhigh');
    assert.equal(await modelPill.innerText(),'GPT-6.3 Astra');
    assert.match(await pick('#composer-settings-toggle').getAttribute('aria-label'),/GPT-6.3 Astra, Canvas only, xhigh/);
    await snapshot('settings');
    await pick('#composer-settings-close').click();
    await pick('#session-identity').click();
    assert.equal(await pick('.dd-settings [data-context]').inputValue(),'Keep the primary action in reach on a phone.');
    assert.equal(await pick('[data-engine] option').count(),4);
    await pick('.dd-settings summary').click();
    await pick('.dd-settings [data-context]').fill('Focus on fast project selection.');
    await snapshot('settings-notes');
    await pick('dialog [data-dismiss]').click();
    if(width===1440){
      await page.reload();
      await pick('[data-example]').waitFor();
      await pick('#composer-settings-toggle').click();
      assert.equal(await modelPill.innerText(),'GPT-6.3 Astra');
      assert.equal(await pick('[data-set=model]').inputValue(),'astra');
      assert.equal(await pick('[data-set=effort]').inputValue(),'xhigh');
      await pick('#composer-settings-close').click();
      await pick('#session-more').click();
      assert.equal(await pick('.dd-settings [data-context]').inputValue(),'Focus on fast project selection.');
      await pick('dialog [data-dismiss]').click();
      if(!await pick('#reply').inputValue())await pick('[data-example]').click();
    }
    const storyPane=async()=>{if(!await pick('#reply').isVisible())await pick('[data-pane=story]').click();};
    if(width===1440 || width===390) {
      await pick('#send').click();
      await pick('[data-story-working]').waitFor();
      await pick('[data-open-review]').waitFor();
      versions=(await designs.list(projectId,null,thread)).versions;
      assert.equal(versions.length,1);
      const savedSettings=(await designs.list(projectId,null,thread)).settings;
      assert.equal(savedSettings.model,'astra');
      assert.equal(savedSettings.effort,'xhigh');
      assert.equal(savedSettings.context,'Focus on fast project selection.');
      const canvas=page.frameLocator('[data-current] iframe');
      await canvas.getByText('Open review').click();
      assert.equal(await canvas.locator('section:visible').evaluate(el=>getComputedStyle(el).display),'grid');
      await canvas.getByText('Go back').click();
      assert.equal(await canvas.locator('section:visible').getAttribute('data-screen'),'first');
      assert.equal(await canvas.locator('script:not([nonce]),a,img,[onclick]').count(),0);
      await pick('[data-width]').click(); await pick('[data-expand]').click();
      await snapshot('canvas');
      await pick('[data-expand]').focus();
      await pick('[data-expand]').press('Enter');
      await pick('[data-play]').click();
      await canvas.getByText('Go back').waitFor();
      await pick('[data-prev]').click();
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
      await storyPane();
      // The same composer and Story actions as CLI sessions, with real version-scoped drafts.
      assert.equal(await pick('#story-panel .story-author').innerText(),'Hermes claude-design');
      assert.equal(await modelPill.innerText(),'GPT-6.3 Astra');
      assert(await modelPill.isVisible());
      assert.equal(await pick('#s-badge').count(),0);
      assert.equal(await pick('#message-box').count(),1);
      assert.equal(await pick('#reply').getAttribute('rows'),'1');
      await pick('#story-find').click();
      await pick('.story-find select').selectOption('artifact');
      assert.equal(await pick('.story-match [data-open-artifact]').count(),1);
      await pick('.story-find input').fill('No overflow');
      assert.equal(await pick('.story-match').count(),1);
      await pick('[data-close-find]').click();
      await pick('[data-kind=note] [data-story-action=quote]').evaluate(el=>el.click());
      assert.match(await pick('[data-quote-text]').innerText(),/Hermes/);
      await pick('#session-identity').click();
      assert.equal(await pick('[data-engine]').inputValue(),'hermes');
      await pick('dialog [data-dismiss]').click();
      await pick('#attach-desktop').click();
      assert(await pick('#composer-add-menu').isVisible());
      await pick('#reply').fill('/eng');
      assert(!await pick('#composer-add-menu').isVisible());
      assert.match(await pick('.cmd-item.sel').innerText(),/engine/);
      await pick('#reply').press('Enter');
      await pick('dialog [data-engine]').waitFor();
      await pick('dialog [data-dismiss]').click();
      await pick('#reply').fill('/context');
      await pick('#reply').press('Enter');
      await pick('dialog [data-context]').waitFor();
      assert.equal(await pick('dialog [data-context]').inputValue(),'Focus on fast project selection.');
      await pick('dialog [data-dismiss]').click();
      await pick('#reply').fill('Increase the spacing');
      await pick('#reply').press('ArrowUp');
      assert.match(await pick('#reply').inputValue(),/weekly focus/);
      await pick('#reply').press('ArrowDown');
      assert.equal(await pick('#reply').inputValue(),'Increase the spacing');
      await pick('#file-input').setInputFiles({name:'example.png',mimeType:'image/png',buffer:await page.screenshot()});
      await pick('#attachments img').waitFor();
      await pick('.asset-card-open').click();
      await pick('dialog .asset-detail-image').waitFor();
      await page.keyboard.press('Escape');
      await drawer(); await pick('[data-sid="d_'+designId+'"]').first().click();
      await pick('[data-current] iframe').waitFor();
      await drawer(); await pick('[data-sid="'+designSession+'"]').first().click();
      await page.waitForURL('**/*id='+designSession+'*');
      await pick('[data-current] iframe').waitFor();
      await storyPane();
      assert.equal(await pick('#reply').inputValue(),'Increase the spacing');
      assert.match(await pick('[data-quote-text]').innerText(),/Hermes/);
      assert(await pick('#attachments img').isVisible());
      await pick('#send').click();
      await pick('[data-compare]').click();
      await pick('[data-other] iframe').waitFor({state:'attached'});
      if(await pick('[data-before]').isVisible()){
        assert(await pick('[data-current] iframe').isVisible());
        assert(!await pick('[data-other] iframe').isVisible());
        await pick('[data-before]').click();
        assert(!await pick('[data-current] iframe').isVisible());
        assert(await pick('[data-other] iframe').isVisible());
        await pick('[data-after]').click();
      }
      if(width===390)assert(await pick('[data-current] iframe').evaluate(f=>f.clientHeight>450));
      else if(!await pick('[data-before]').isVisible())assert(await pick('[data-other] iframe').isVisible());
      versions=(await designs.list(projectId,null,thread)).versions;
      assert.equal(await pick('[data-develop]').count(),0);
      assert.equal(versions[0].hasReference,1);
      assert.match(versions[0].feedback,/^> \*\*Hermes claude-design\*\*.*Increase the spacing$/s);
      assert.equal(await pick('[data-kind=you]').last().locator('[data-story-action=resend]').count(),0);
      assert.equal(await pick('[data-kind=you]').first().locator('[data-story-action=resend]').count(),1);
      assert.equal(await pick('[data-open-artifact]').count(),2);
      assert.equal(await pick('#attachments img').count(),0);
      await snapshot('versions');
      await pick('[data-versions]').selectOption(versions[1].id);
      await pick('[data-open-review]').filter({hasText:'Hand off'}).click();
      await pick('[data-develop]').waitFor();
      if(width===1440){
        const shot={name:'screen.png',mimeType:'image/png',buffer:await page.screenshot()};
        await pick('[data-visual] summary').click();
        for(const file of ['reference','build'])await pick('[data-'+file+']').setInputFiles(shot);
        await pick('[data-review]').click();
        await pick('[data-story-working]').waitFor();
        await pick('[data-story-working]').waitFor({state:'detached'});
        await pick('[data-open-review]').click();
        await page.getByText('Check heading spacing.').waitFor();
        assert.deepEqual(actions,['open','create','approve','revise','review']);
      }
      await pick('dialog [data-dismiss]').click();
      await pick('[data-edit]').click();
      await canvas.getByText('Open review').click();
      assert.equal(await pick('[data-go-to]').inputValue(),'review');
      await pick('[data-text]').fill('Review now');
      await canvas.getByText('Review now').waitFor();
      await pick('[data-undo]').click();
      await canvas.getByText('Open review').waitFor();
      await pick('[data-redo]').click();
      await canvas.getByText('Review now').waitFor();
      await snapshot('editing');
      await page.reload();
      await canvas.getByText('Review now').waitFor();
      if(width===1440){
        await pick('[data-edit]').click();
        await canvas.getByText('Review now').click();
        await pick('[data-ask]').click();
        assert.match(await pick('#reply').inputValue(),/Review now/);
      }
      await pick('[data-save]').click();
      await pick('[data-versions] option').nth(2).waitFor({state:'attached'});
      if(width===1440){
        assert.match(await pick('#reply').inputValue(),/Review now/);
        await pick('#reply').fill('');
      }
      const saved=(await designs.list(projectId,null,thread)).design;
      assert.equal(saved.approvedAt,null); assert.equal(saved.version,3);assert.equal(saved.parent,versions[1].id);
      assert.match(saved.html,/Review now/);assert.doesNotMatch(saved.html,/onclick|script|data-picked/);
      if(width===1440){
        const atEnd=()=>page.waitForFunction(()=>{
          const log=document.querySelector('#story-panel .story-feed');
          return log.clientHeight>0 && log.scrollTop>0 && log.scrollHeight-log.scrollTop-log.clientHeight<4;
        });
        await page.setViewportSize({width:820,height:500});
        await atEnd();
        await page.setViewportSize({width:390,height:440});
        await pick('#story-panel').waitFor({state:'hidden'});
        await storyPane();
        await atEnd();
        const log=pick('#story-panel .story-feed');
        await log.evaluate(el=>el.scrollTop=20);
        await pick('[data-pane=canvas]').click();
        await storyPane();
        assert.equal(await log.evaluate(el=>el.scrollTop),20);
        await page.setViewportSize({width,height:930});
        await pick('[data-pane=split][aria-pressed=true]').waitFor();
      }
      await pick('[data-links]').click();
      await pick('[data-map-design]').click();
      await pick('[data-wf-design]').waitFor();
      assert.equal(await pick('[data-wf-design]').inputValue(),saved.id);
      await pick('dialog [data-dismiss]').click();
      const make=title=>workflows.submit({...plan,title,id:randomUUID(),designId:saved.id}).flow;
      const first=make('轻量周报 · 客户端开发'),second=make('轻量周报 · 官网演示');
      workflows.submit({projectId,id:first.id,rev:first.rev,step:'approval',action:'return',target:'design',reason:'Change the title'});
      await page.goto('http://localhost/aios/studio?project='+projectId+'&flow='+first.id+'&step=design');
      await pick('[data-act=designer]').click();
      await pick('[data-current] iframe').waitFor();
      await storyPane();
      assert.equal(await pick('#reply').inputValue(),'Change the title');
      await pick('#send').click();
      await pick('#reply').fill('Keep the follow-up draft');
      await pick('[data-versions] option').nth(3).waitFor({state:'attached'});
      assert.equal(await pick('#reply').inputValue(),'Keep the follow-up draft');
      if(width===1440){
        await pick('[data-edit]').click();
        await canvas.getByText('Open review').click();
        await pick('[data-text]').fill('Inspect revision');
        await canvas.getByText('Inspect revision').waitFor();
        await pick('[data-save]').click();
        await pick('[data-versions] option').nth(4).waitFor({state:'attached'});
        await pick('[data-links]').click();
        await pick('dialog a[href*="'+first.id+'"]').click();
        await pick('[data-replace] option').nth(1).waitFor({state:'attached'});
        assert.deepEqual(await pick('[data-replace] option').evaluateAll(list=>list.map(el=>el.textContent.split(' ')[0])),['v5','v4']);
        await pick('[data-act=designer]').click();
        await pick('[data-versions]').selectOption((await designs.list(projectId,null,thread)).design.id);
        await canvas.getByText('Inspect revision').waitFor();
      }else{
        assert(await pick('#reply').isVisible(),'a completed job must not replace a mobile follow-up draft with the canvas');
        await pick('[data-pane=canvas]').click();
      }
      await pick('[data-links]').click();
      assert.equal(await pick('[data-submit-flow]').count(),1);
      assert.equal(await pick('.dd-flow').count(),2);
      assert.match(await pick('.dd-flow:has([data-submit-flow])').innerText(),/Change the title/);
      await snapshot('multi-flow');
      await pick('[data-submit-flow="'+first.id+'"]').click();
      await pick('[data-node=approval][data-state=decision]').waitFor();
      assert.equal(workflows.load(projectId,first.id).flow.design.version,width===1440?5:4);
      assert.equal(workflows.load(projectId,second.id).flow.design.version,3);
      assert.equal(designLaunches.length,1);
      assert(!leak);
    }
    await page.goto('http://localhost/aios/studio');
    await drawer();
    await pick('#dk-sess-plus').click();
    await pick('#nl-tool [data-tool=opendesign]').click();
    assert.equal(await pick('#nl-model').inputValue(),'astra');
    await pick('#nl-multiple').check();
    await pick('#nl-go').click();
    assert.match(await pick('#nl-gate').innerText(),/one brief/);
    const brief='Redesign the New session UX flow for faster project and agent selection.';
    await pick('#nl-effort').selectOption('high');
    await pick('#nl-task').fill(brief);
    await snapshot('compare-launch');
    dropResponse=width===1440;
    await pick('#nl-go').click();
    if(width===1440){
      await pick('#nl-gate').filter({hasText:'1 opened'}).waitFor();
      await pick('#nl-go').click();
    }
    await pick('[data-open-review]').waitFor();
    const comparison=opened.filter(r=>r.brief===brief);
    assert.equal(comparison.length,width===1440?5:3);
    assert.equal(new Set(comparison.map(r=>r.id)).size,3);
    assert(comparison.every(r=>r.projectId===projectId && r.model==='astra' && r.effort==='high' && r.includeProject));
    assert.deepEqual(comparison.slice(-3).map(r=>r.engine),['opendesign','hermes','impeccable']);
    assert.equal(new URL(page.url()).searchParams.get('id'),'d_'+comparison[0].id);
    const rows=designerSessions(db).filter(s=>s.title===brief.slice(0,-1));
    assert.equal(rows.length,3);
    await drawer();
    for(const row of rows){
      const item=pick('#dk-sessions [data-designer][data-sid="'+row.id+'"]').first();
      assert(await item.isVisible(),row.agentLabel);
      assert.equal(await item.locator('.dk-agent').count(),0);
      assert.equal(await item.locator('b').textContent(),row.title);
      assert((await item.getAttribute('title')).includes(row.agentLabel.split(' · ')[0]),row.agentLabel);
    }
    await snapshot('comparison');
    await page.goto('http://localhost/aios/studio');
    await pick('[data-tab-studio=agents]').click();
    await pick('[data-new=pi]').waitFor(); assert(await pick('[data-new=agy]').isDisabled());
    // Header, tabs, selectors and page edges stay put even at the former
    // maximum width and when a short tab no longer needs a scrollbar.
    for (const size of width===1440 ? [1920,1440] : [width]) {
      await page.setViewportSize({width:size,height:930});
      let reference;
      for (const name of ['flow','agents','runs','flow','agents']) {
        await pick('[data-tab-studio='+name+']').click();
        const layout=await page.evaluate(()=>['.studio>header','.st-tabs','[data-tab-studio=runs]','[data-project]','[data-device]'].map(selector=>{
          const {x,y,width,height}=document.querySelector(selector).getBoundingClientRect();
          return [x,y,width,height].map(Math.round);
        }));
        if(!reference)reference=layout;
        assert.deepEqual(layout,reference,size+' '+name+' moved the Studio controls');
        if(size===1920)assert(layout[0][2]>1536,'use the available wide layout');
      }
    }
    assert.deepEqual(await pick('[data-agents] h3').allTextContents(),['Coding','Design']);
    assert.equal(await pick('[data-agents] .st-agent').count(),7);
    const lines=await pick('.st-agent-line').evaluateAll(rows=>rows.map(el=>[...el.children].map(child=>[child.tagName,child.className,Math.round(child.getBoundingClientRect().width)])));
    for(const line of lines)assert.deepEqual(line,lines[0]);
    for(const d of designers){
      const row=pick('[data-agent="'+d.id+'"]');
      assert.equal(await row.locator('h2').textContent(),d.label);
      assert((await row.locator('.st-on').textContent()).includes(d.version));
      assert.equal(await row.locator('details dt').count(),5);
      assert((await row.locator('summary').textContent()).includes('1 skill'));
      assert((await row.locator('details').textContent()).includes('No shell'));
    }
    assert.equal(await pick('[data-agent=opendesign] .st-model strong').textContent(),'GPT-6.3 Astra');
    assert.equal(await pick('[data-agent=opendesign] .st-effort strong').textContent(),'medium');
    await pick('[data-new=impeccable]').click();
    await pick('#nl-tool [data-tool=impeccable].on').waitFor();
    assert(await pick('#nl-project').isDisabled());
    assert(await pick('#nl-tool [data-tool=impeccable]').isDisabled());
    assert.equal(await pick('#nl-device').inputValue(),'__controller');
    assert(await pick('#nl-device').isDisabled());
    assert(await pick('#nl-task').evaluate(e=>e===document.activeElement));
    await pick('#nl-cancel').click();
    await pick('[data-add-agent]').click();
    await pick('.as-card [data-use]').first().waitFor();
    await pick('.agent-setup [data-back]').click();
    await pick('#nl-cancel').click();
    await pick('.st-agent summary').first().click(); await snapshot('agents');
    await pick('[data-new=pi]').click(); await pick('#nl-task').waitFor();
    assert(await pick('#nl-task').evaluate(e=>e===document.activeElement));
    await pick('#nl-task').fill('Test the latest changes.'); await pick('#nl-go').click();
    assert.equal(launches.length,0); await pick('#nl-pi-full').check(); await pick('#nl-go').click();
    await page.waitForFunction(()=>document.querySelector('#nl-gate')?.textContent.includes('Captured'));
    assert.equal(launches[0].autonomy,'full'); assert.equal(launches[0].tool,'pi');
    await pick('#nl-cancel').click();
    await pick('[data-tab-studio=runs]').click(); await pick('[data-lane=s_codex]').waitFor();
    assert.equal(await pick('[data-choice]').count(),7);
    assert.equal(await pick('[data-choice]:checked').count(),0);
    assert(await pick('[data-choice][value=agy]').isDisabled());
    await pick('[data-task]').fill('Keep the draft across a network outage. Verify reconnect and compare the results.');
    await pick('[data-run-add]').click();
    await pick('dialog.agent-setup .as-card').first().waitFor();
    assert.equal(await pick('#dk-launch').count(),0);
    await pick('dialog.agent-setup [data-id=opendesign] [data-remove]').click();
    await pick('dialog.agent-setup [data-id=opendesign] [data-remove]').click();
    await pick('dialog.agent-setup input[value=opendesign]').check();
    assert(await pick('[data-choice][value=opendesign]').isDisabled());
    await pick('dialog.agent-setup [data-add]').click();
    await pick('dialog.agent-setup [data-add]').filter({hasText:'Back to parallel run'}).click();
    await pick('dialog.agent-setup').waitFor({state:'detached'});
    assert(await pick('[data-choice][value=opendesign]').isEnabled());
    assert.match(await pick('[data-task]').inputValue(),/Keep the draft/);
    assert.equal(posts.length,0);
    await pick('[data-choice][value=codex]').check();
    await pick('[data-choice][value=claude]').check();
    await pick('[data-participant=codex] [data-run-effort]').selectOption('low');
    await pick('[data-choice][value=pi]').check(); assert(await pick('[data-start]').isDisabled());
    await pick('[data-pi-check] input').check(); await snapshot('runs');
    await pick('[data-start]').click(); await page.getByText('Retry same request',{exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('[data-outcome]').textContent.includes('Run recorded'));
    assert.equal(posts.length,2); assert.deepEqual(posts[0],posts[1]); assert.equal(posts[1].piFull,true);
    assert.deepEqual(posts[1].agentSettings.codex,{model:'codex-test',effort:'low'});
    assert.deepEqual(posts[1].agentSettings.claude,{model:'claude-test',effort:'max'});
    await pick('[data-group=coding] [data-select-group]').click();
    assert.equal(await pick('[data-choice]:checked').count(),0);
    assert(await pick('[data-pi-check]').isHidden());
    if(width===1024){
      unavailable=true;
      await pick('[data-refresh]').click();
      await pick('[data-load]').filter({hasText:'Parallel coding'}).waitFor();
      assert(await pick('[data-choice][value=codex]').isDisabled());
    }
    await pick('[data-group=design] [data-select-group]').click();
    await pick('[data-match]').check();
    await pick('[data-participant=opendesign] [data-run-model]').selectOption('astra');
    await pick('[data-participant=impeccable] [data-run-effort]').selectOption('high');
    assert.equal(await pick('[data-participant=hermes-claude-design] [data-run-effort]').inputValue(),'high');
    await pick('[data-match]').uncheck();
    await pick('[data-participant=impeccable] [data-run-model]').selectOption('spark');
    assert.equal(await pick('[data-participant=opendesign] [data-run-model]').inputValue(),'astra');
    await pick('[data-match]').check();
    await pick('[data-run-context] summary').click();
    await pick('[data-run-context] [data-context]').fill('Use the same screen widths.');
    await pick('[data-run-context] summary').click();
    await pick('[data-task]').fill('x'.repeat(3001));
    assert(await pick('[data-start]').isDisabled());
    await pick('[data-task]').fill('Design an interactive weekly focus chart. Show the full week and let me open a day to review its sessions.');
    assert(await pick('[data-start]').isEnabled());
    if(width!==1024){
      await pick('[data-choice][value=codex]').check();
      assert.equal(await pick('[data-start]').innerText(),'Start 4 agents');
      await pick('[data-choice][value=codex]').uncheck();
    }
    await snapshot('design-run');
    await pick('[data-start]').click();
    await pick('[data-lane^=d_]').first().waitFor();
    assert.equal(visualPosts.length,1);
    assert.equal(visualPosts[0].device,undefined);
    assert.deepEqual(visualPosts[0].tools,designers.map(d=>d.id));
    for(const d of designers)assert.deepEqual(visualPosts[0].agentSettings[d.id],{model:'astra',effort:'high'});
    assert.equal(visualPosts[0].context,'Use the same screen widths.');
    assert.equal(await pick('[data-lane^=d_] a').count(),3);
    assert.equal(await pick('[data-lane^=d_] a').first().innerText(),'Open canvas');
    assert.equal(await pick('.st-run:has([data-lane^=d_]) [data-map-run]').count(),0,'canvases cannot import as branch steps');
    assert(await pick('.st-run:has([data-lane=s_codex]) [data-map-run]').count()>0);
    await pick('[data-lane=s_codex]').first().evaluate(el=>el.closest('details').open=true);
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
      await pick('[data-open-review]').filter({hasText:'Hand off'}).click();
      await pick('[data-develop]').waitFor();
      assert.equal(await pick('[data-versions]').inputValue(),versions[1].id);
      assert.equal(designLaunches.length,1);
    }
    await page.close(); db.close(); console.log(`Designer sessions and Studio ${width} · workflows, versions, rework, review, Pi consent, same-ID retry and handoff passed`);
  }
} finally { await browser.close(); await rm(cacheDir,{recursive:true,force:true}); }
