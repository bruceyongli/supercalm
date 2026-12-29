// Drive the versioned app. All calls are intercepted, including launches, uploads and typing.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, extname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { studioWorkflows } from '../src/studio_workflows.js';
import { agentSetup } from '../src/agent_setup.js';
import { designers } from '../web/agent-identity.js';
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
tools[0].model='codex-test';
tools[0].models.push({id:'gpt-6.3-astra',modelLabel:'GPT-6.3 Astra',label:'GPT-6.3 Astra',efforts:['medium','high'],defaultEffort:'medium',supportsFast:true});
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
    const actions=[],designLaunches=[],profileLaunches=[];

    const db=new DatabaseSync(':memory:');
    const projects=[{id:projectId,name:'AIOS',lifecycle:'persistent',path:ROOT}];
    const getProject=id=>projects.find(p=>p.id===id);
    const actors=sessions.map(s=>({...s,revision:3,category:'review',status:'waiting'}));
    actors.push({...actors[0],id:'s_inspect',title:'Compare both designs'});
    const getSession=id=>actors.find(s=>s.id===id);
    const registered=new Set(), hidden=new Set(), prefs=new Map();
    const profiles={added:()=>designers.filter(a=>registered.has(a.id)),add:async id=>registered.add(id),remove:id=>registered.delete(id)};
    const defaults={
      listRuntime:(id,visible)=>visible?hidden.delete(id):hidden.add(id),
      tools:()=>[...tools.filter(t=>!hidden.has(t.id)),...profiles.added().map(d=>({...tools[0],...d}))].map(t=>({...t,...prefs.get(t.id)})),
      configure({id,model,effort,action}){
        if(action==='reset')prefs.delete(id);
        else prefs.set(id,{model,modelLabel:tools[0].models.find(m=>m.id===model)?.label,configured:true,defaultEffort:effort});
        return {tools:this.tools()};
      }
    };
    const setup=agentSetup({profiles,defaults,model:async({catalog})=>catalog.filter(a=>a.role==='designer').map(a=>({id:a.id,operation:'connect-cli'})),
      device:id=>assert.equal(id,device),authorize:async()=>{},connectCode:async(dev,id)=>({id,version:'1.12.0'})});
    const designs=studioDesigns({db,getProject,getSession});
    const makeSession=d=>({...actors[0],agent_profile:d.id,workspace:d.workspace,toolLabel:d.label,id:'s_'+d.id,title:'Redesign New session',model:'gpt-6.3-astra',autonomy:'ask',effort:'high',fastCapable:true});
    actors.push(...designers.map(makeSession));
    const {id:designId}=designs.publish('s_opendesign',projectId,'<style>body{padding:20px}</style><section data-screen="brief"><h2>Weekly focus</h2><button data-go="details">Review draft</button></section><section data-screen="details"><button data-go="brief">Return</button></section><checks>Check both views</checks>');
    const archivedRoot=designs.list(projectId,designId).design.root;
    db.prepare('DELETE FROM studio_canvases WHERE root=?').run(archivedRoot);
    const workflows=studioWorkflows({db,getSession,getProject,designs});
    const plan={id:randomUUID(),projectId,designId,action:'create',title:'Agent Studio · Design handoff',goal:'Check chart on phone & tablet',steps:[
      {kind:'agent',tool:'codex',name:'Build A',task:'Build the chart',needs:['approval']},
      {kind:'agent',tool:'claude',name:'Build B',task:'Build the chart',needs:['approval']},
      {kind:'agent',tool:'codex',name:'Compare',task:'Verify delivery',needs:['n0','n1']},
      {kind:'human',name:'Sign off',task:'Check mobile evidence',needs:['n2']}]};
    workflows.submit(plan);
    const sample = {css:'body{padding:16px}section{display:none!important}section.active[data-screen=review]{display:grid!important}', html:'<section data-screen="first"><a href="/bad">url</a><img src="/bad"><button data-go="review" onclick="top.location=1">Open review</button></section><section data-screen="review"><button data-go="first">Go back</button><script>document.body.remove()</script></section>', checks:'No overflow'};
    let leak=false;
    page.on('pageerror',e=>{errors.push(e.message); console.error(e);});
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
          if(req.method()==='GET')return json(url.searchParams.has('overview')?workflows.overview():
            workflows.load(url.searchParams.get('project'),url.searchParams.get('id')));
          assert.equal(req.headers()['x-aios-studio'],'1');
          if(req.postDataJSON().action==='plan'){
            const {intent,current,goal}=req.postDataJSON();
            assert(intent);
            if(intent==='Add final sign-off'){
              assert.match(goal,/Compare two New session designs/);
              assert.equal(current.length,5);
              assert.doesNotMatch(JSON.stringify(current),/s_codex/);
              return json({title:'Changed draft',steps:[
                ...current.map((s,ref)=>({...s,ref,kind:s.tool?'agent':'human'})),
                {name:'Confirm delivery',kind:'human',task:'Review the finished work.',after:[4]}
              ]});
            }
            return json({title:'New session · Design review',steps:[
              {name:'Prototype A',kind:'agent',tool:'opendesign',task:'Design a quick start flow.',after:[]},
              {name:'Prototype B',kind:'agent',tool:'impeccable',task:'Try a compact layout.',after:[]},
              {name:'Select design',kind:'human',task:'Choose a direction.',after:[0,1]},
              {name:'Build',kind:'agent',tool:'codex',task:'Build the selected design.',after:[2]},
              {name:'Verify',kind:'agent',tool:'claude',task:'Review the evidence.',after:[3]}
            ]});
          }
          return json(workflows.submit(req.postDataJSON()));
        }catch(error){return route.fulfill({status:error.status||400,json:{error:error.message}});}
      }
      if(p==='api/studio/agents'){
        if(req.method()==='GET')return json({...setup.snapshot(),installed:profiles.added().map(d=>({...d,ok:true}))});
        assert.equal(req.headers()['x-aios-studio'],'1');
        assert.equal(req.headers()['x-aios-pairing'],'1');
        return json(await setup.submit(req.postDataJSON()));
      }
      if(p==='api/studio/designs'){
        const param=k=>url.searchParams.get(k);
        try{
          if(req.method()==='GET'){
            if(param('saved'))return json({canvases:designs.saved(projectId)});
            const result=await designs.list(param('project'),param('id'),param('thread'),param('session'));
            if(result.thread)result.flows=workflows.forDesign(projectId,result.thread);
            return json(result);
          }
          assert.equal(req.headers()['x-aios-studio'],'1');
          const body=req.postDataJSON(); actions.push(body.action);
          if(body.action==='sync')return json({changed:false});
          assert.equal(body.projectId,projectId);
          return json(designs.submit(body));
        }catch(e){return route.fulfill({status:400,json:{error:e.message}});}
      }
      if(p==='api/phone/home')return json({sessions:actors,counts:{}});
      if(p==='api/launch-options')return json({projects:projects.map(p=>({...p,path:'/fixture'})),executionDevices:[{id:device,label:'Development Mac',online:true,default:true},{id:'other',label:'Test Mac',online:true}],tools:defaults.tools()});
      if(p==='api/studio/capabilities')return json({device:url.searchParams.get('device'),projectId:url.searchParams.get('project'),parallel:!unavailable,wiki:true,checkedAt:now,agents:defaults.tools().map((t,i)=>({id:t.id,parallel:t.id!=='agy',state:i===3?'missing':'installed',version:t.version || ['0.180.0','2.1.0','1.11.0',null][i],skills:t.skill?[t.skill]:i===0?['accessibility','browser-check']:[],flags:['--model','--resume'],supported:true}))});
      if(p==='api/studio/runs') {
        if(req.method()==='GET')return json({runs:[...visualRuns,run]});
        const body=req.postDataJSON();
        assert.equal(req.headers()['x-aios-studio'],'1');
        if(body.tools.some(id=>designers.some(d=>d.id===id))){
          visualPosts.push(body);
          const lanes=body.tools.map(id=>({tool:id,sessionId:'s_'+id,status:'working',summary:'Working',branch:'example/'+id}));
          const record={id:body.id,title:body.task,device,projectId,createdAt:Date.now(),base,lanes};
          visualRuns.unshift(record);
          return json({run:record});
        }
        posts.push(body);
        if(posts.length===1)return route.abort();
        return json({run:{...run,id:body.id,title:body.task}});
      }
      if(p==='api/studio/design-session') return json({flow:workflows.reference(url.searchParams.get('session')),design:versions[1] ? {projectId,id:versions[1].id,root:versions[1].root,version:1,sessionId:'s_hermes-claude-design'} : null});
      if(p==='api/session' && req.postDataJSON().studioDesign) {
        assert.equal(req.headers()['x-aios-studio'],'1');
        designLaunches.push(req.postDataJSON());
        return json({error:'Captured design launch.'});
      }
      if(p==='api/session' && req.postDataJSON().profile){
        const body=req.postDataJSON(); profileLaunches.push(body);
        return json(getSession('s_'+body.profile));
      }
      const active=p.startsWith('api/session/s_') && getSession(p.split('/')[2]);
      if(active?.agent_profile && p==='api/session/'+active.id)return json({...active,project:{id:projectId,name:'AIOS'}});
      if(p==='api/session') {launches.push(req.postDataJSON());return json({error:'Captured in fixture.'});}
      if(p==='api/session/s_codex')return json({...sessions[0],model:'gpt-6.3-astra',project:{id:projectId,name:'AIOS'},autonomy:'ask',effort:'high',composer_history:[{text:'historical request'}]});
      if(p.endsWith('/changes'))return json(changed?{...changes,head:'e'.repeat(40)}:changes);
      if(p==='api/session/s_inspect/story')return json({sessionId:'s_inspect',events:[{kind:'report',body:'See /Users/test/review.png\nREWORK n0: Please fix the contrast.'}]});
      if(p.endsWith('/story'))return json({...story,sessionId:active?.id || story.sessionId});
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
    assert.equal(await pick('[data-project]').inputValue(),'');
    assert.equal(await pick('[data-device]').inputValue(),'');
    await pick('.wf-inbox [data-jump=approval]').click();
    await pick('[data-act=approve]').waitFor();
    assert.equal(await pick('[data-node=approval]').getAttribute('aria-pressed'),'true');
    const flowShot=async name=>{
      await page.waitForTimeout(150);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      const container=await pick('dialog[open]').count()?pick('dialog[open]').last():pick('#view');
      if(process.env.AIOS_TEST_SCREENSHOTS)await container.screenshot({path:join(process.env.AIOS_TEST_SCREENSHOTS,`${name}-${width}.png`),animations:'disabled'});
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
      await pick('.wf-switch [data-mode=queue]').click();await pick('.wf-events [data-jump=approval]').click();
      await pick('[data-act=approve]').click();
      assert.match(await pick('dialog').innerText(),/After approval[\s\S]*Build A[\s\S]*Build B[\s\S]*No session starts/);
      assert.match(await pick('dialog').innerText(),/Check chart on phone & tablet/);
      await flowShot('approval-preview');
      await pick('dialog button[type=submit]').click();
      await pick('[data-act=launch]').waitFor();
      assert.equal(await pick('[data-node=n0]').getAttribute('data-state'),'ready');
      assert.match(await pick('[data-shared-goal]').innerText(),/Check chart on phone & tablet/);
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
      await pick('[data-act=edit]').click();
      assert.match(await pick('[data-block=approval]').innerText(),/Approved/);
      await pick('[data-block=n0] [data-pick]').click();
      await pick('[data-prop=sid]').selectOption('s_inspect');
      assert.match(await pick('[data-block=n0]').innerText(),/Will reopen/);
      assert.match(await pick('[data-block=n1]').innerText(),/Completed/);
      await pick('[data-undo-step]').click();
      assert.match(await pick('[data-block=n0]').innerText(),/Completed/);
      await page.keyboard.press('Escape');
      await pick('.wf-builder').waitFor({state:'detached'});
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
      assert.match(await pick('.wf-switch [data-mode=queue]').innerText(),/Needs you/);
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
      await pick('[data-wf-template]').selectOption('explore');
      assert.equal(await pick('.wb-missing').count(),3);
      assert(await pick('[data-block] small').evaluateAll(labels=>labels.every(n=>n.scrollWidth<=n.clientWidth)));
      await pick('.wb-missing [data-pick]').nth(1).click();
      assert.equal(await pick('[data-prop=tool]').inputValue(),'opendesign');
      assert(await pick('.wf-builder [type=submit]').isDisabled());
      assert.match(await pick('[data-wb-note]').innerText(),/3 unavailable/);
      await pick('[data-wf-template]').selectOption('pair');
      assert(await pick('.wf-builder [type=submit]').isEnabled());
      await flowShot('visual-builder');
      await pick('[data-wf-template]').selectOption('series');
      await pick('[data-row="0"] [data-prop=task]').fill('Compare screen candidates');
      await pick('[data-wf-template]').selectOption('repair');
      await pick('[data-keep-editing]').click();
      assert.equal(await pick('[data-prop=task]').inputValue(),'Compare screen candidates');
      await pick('[data-copy]').first().click();
      await pick('[data-more] summary').click();
      const effort=pick('[data-row="1"] [data-prop=effort]');
      await effort.scrollIntoViewIfNeeded();
      const top=await pick('.wb-side').evaluate(el=>el.scrollTop);
      await effort.selectOption('low');
      assert(await effort.evaluate(el=>el===document.activeElement && el.closest('details').open));
      assert.equal(await pick('.wb-side').evaluate(el=>el.scrollTop),top);
      await flowShot('builder');
      await pick('dialog button[type=submit]').click();
      await pick('.wf-selected [data-node=n0][data-state=ready]').waitFor();
      assert.match(await pick('.wf-selected [data-node=n1]').innerText(),/low/);
      await pick('.wf-selected [data-node=n2]').click();await pick('.wf-input').nth(1).waitFor();assert.equal(await pick('.wf-input').count(),2);
    }
    assert.equal(await pick('[data-tab-studio=design]').count(),0);
    const drawer=async()=>{if(!await pick('#dk-sess-plus').isVisible() || await pick('#dk-side').evaluate(el=>el.inert))
      await pick('body.session-page [data-rail-toggle],body:not(.session-page) #dk-menu-btn').first().click();};
    await pick('[data-canvases]').click();
    await pick('[data-saved] a').first().click();
    await pick('.saved-canvas .dc-stage iframe').waitFor();
    assert.equal(profileLaunches.length,0);
    await page.goto('http://localhost/aios/studio?project='+projectId+'&design='+designId);
    await pick('[data-open-review]').waitFor();
    assert(page.url().includes('canvas='+archivedRoot));
    assert.equal(await pick('#message-box,#session-more').count(),0);
    await page.goto('http://localhost/aios/session?id=d_'+archivedRoot+'&version='+designId);
    await pick('.saved-canvas header button').click();
    assert.match(await pick('#nl-task').inputValue(),/Continue the prototype/);
    await pick('#nl-cancel').click();
    assert.equal(profileLaunches.length,0);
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
    assert.equal(await pick('#nl-designers .dk-seg').innerText(),'No agents added');
    await snapshot('launcher-empty');
    await pick('#nl-task').fill('Keep my draft');
    await pick('#nl-add-agent').click();
    await pick('.agent-setup [data-id=opendesign]').waitFor();
    assert.deepEqual(await pick('.as-roles [data-role]').allTextContents(),['Design','Coding','General']);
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
    await piSetup.locator('[data-remove]').click();
    await piSetup.locator('[data-remove]').click();
    await piSetup.locator('input').waitFor();
    assert.equal(await pick('#nl-tool [data-tool=pi]').count(),0);
    await piSetup.locator('input').check();
    await pick('.agent-setup [data-add]').click();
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
    await pick('.as-card[data-id=opendesign] [data-default-model]').selectOption('gpt-6.3-astra');
    await pick('.as-result').filter({hasText:'Saved'}).waitFor();
    await snapshot('agents-ready');
    await pick('.agent-setup [data-add]').click();
    assert.equal(await pick('#nl-task').inputValue(),'Keep my draft');
    assert.deepEqual(await page.getByRole('group',{name:'Coding',exact:true}).locator('button').allTextContents(),tools.map(t=>t.label));
    assert.deepEqual(await page.getByRole('group',{name:'Design',exact:true}).locator('button').allTextContents(),designers.map(d=>d.label));
    const launchUI=()=>pick('#dk-launch .dk-launch-box').evaluate(el=>[...el.querySelectorAll('input,textarea,select,button')].map(b=>[b.id,b.type,b.disabled,!!b.getClientRects().length,b.placeholder,b.tagName==='SELECT'?[...b.options].map(o=>o.value):b.textContent]));
    await pick('#nl-model').selectOption('gpt-6.3-astra');
    const standard=await launchUI();
    const inspectSession=async()=>{
      await pick('#session-more').click();
      await pick('#session-actions-menu').waitFor();
      const menu=await pick('#session-actions-menu button').evaluateAll(buttons=>buttons.map(b=>[b.id,b.getAttribute('aria-label'),b.querySelector('b')?.textContent,!b.hidden]));
      assert(menu.some(([id])=>id==='b-stop') && menu.some(([id])=>id==='b-kill'));
      await snapshot('actions');
      await pick('#session-more').click();
      await pick('#session-identity').click();await pick('#session-details').waitFor();
      const details=await pick('#session-details :is(a,button)').allTextContents();
      await snapshot('details'); await pick('#session-identity').click();
      await pick('#composer-settings-toggle').click();
      await pick('#s-settings [data-set=model]').waitFor();
      const settings=await pick('#s-settings select').evaluateAll(inputs=>inputs.map(s=>[s.name,[...s.options].map(o=>o.value)]));
      assert.deepEqual(settings.map(s=>s[0]),['session-autonomy','session-effort','session-model']);
      assert.equal(await pick('#composer-settings-toggle span').innerText(),'GPT-6.3 Astra');
      await snapshot('settings');
      await pick('#composer-settings-close').click();
      return {menu,details,settings};
    };
    let common;
    for(const profile of [null,...designers]){
      if(profile){
        await drawer();await pick('#dk-sess-plus').click();
        await pick('#nl-tool [data-tool="'+profile.id+'"]').click();
        await pick('#nl-model').selectOption('gpt-6.3-astra');
        assert.deepEqual(await launchUI(),standard,profile.id+' uses the standard launch form');
        await pick('#nl-auto').selectOption('auto');
        await pick('#nl-device').selectOption('other');
        await pick('#nl-effort').selectOption('medium');
        await pick('#nl-task').fill('Redesign New session');
        await snapshot('launcher');
        await pick('#nl-go').click();
        await page.waitForURL('**/*id=s_'+profile.id+'*');
        assert.deepEqual(profileLaunches.at(-1),{tool:'codex',profile:profile.id,device:'other',task:'Redesign New session',model:'gpt-6.3-astra',autonomy:'auto',effort:'medium',project_id:projectId,path:'/fixture'});
        await pick('[data-mode=canvas]').waitFor();
        assert.equal(await pick('#session-title-value').innerText(),'Redesign New session');
        assert.deepEqual(await inspectSession(),common,profile.label+' has the same menus and model settings');
        await pick('[data-mode=story]').click();
        await pick('#story-panel').waitFor();
        await pick('#workspace-add').click();
        await pick('[data-background-terminal]').click();
        await pick('#term').waitFor();
        await pick('[data-mode=canvas]').click();
        await pick('[data-pane=split]').click();
        await pick('#story-panel').waitFor();
        await pick('.canvas-panel').waitFor();
        assert(await pick('#term').isHidden());
        await pick('[data-mode=canvas]').click();
      }else{
        await pick('#nl-cancel').click();
        await page.goto('http://localhost/aios/session?id=s_codex');
        await pick('#session-identity').waitFor();
        common=await inspectSession();
      }
    }
    assert.deepEqual(sends,[]);
    assert.deepEqual(errors,[]);
    if(width===1440 || width===390){
      const sid='s_hermes-claude-design';
      const raw=`<style>${sample.css}</style>${sample.html}<checks>${sample.checks}</checks>`;
      const {id:firstId}=designs.publish(sid,projectId,raw);
      const thread=designs.list(projectId,firstId).design.root;
      versions=designs.list(projectId,null,thread).versions;
      await page.goto('http://localhost/aios/session?id='+sid);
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
      await pick('[data-open-review]').filter({hasText:'Hand off'}).click();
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
      designs.publish(sid,projectId,raw.replace('Open review','Another version'));
      versions=designs.list(projectId,null,thread).versions;
      await page.reload();
      await pick('[data-versions]').selectOption(firstId);
      await canvas.getByText('Open review').waitFor();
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
      await pick('[data-compare]').click();
      if(width===390)await pick('[data-before]').click();
      await pick('[data-other] iframe').waitFor();
      if(width===390)await pick('[data-after]').click();
      await pick('[data-compare]').click();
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
      designs.publish(sid,projectId,raw.replace('Open review','Revised'));
      await page.goto('http://localhost/aios/session?id='+sid);
      await pick('[data-current] iframe').waitFor();
      await pick('[data-links]').click();
      assert.equal(await pick('[data-submit-flow]').count(),1);
      assert.equal(await pick('.dd-flow').count(),2);
      assert.match(await pick('.dd-flow:has([data-submit-flow])').innerText(),/Change the title/);
      await snapshot('multi-flow');
      await pick('[data-submit-flow="'+first.id+'"]').click();
      await pick('[data-card="'+first.id+'"] [data-node=approval][data-state=decision]').waitFor();
      assert.equal(workflows.load(projectId,first.id).flow.design.version,4);
      assert.equal(workflows.load(projectId,second.id).flow.design.version,3);
      assert.equal(designLaunches.length,1);
      assert(!leak);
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
    assert.deepEqual(await pick('[data-agents] h3').allTextContents(),['General','Coding','Design']);
    assert.equal(await pick('[data-agents] .st-agent').count(),7);
    const lines=await pick('.st-agent-line').evaluateAll(rows=>rows.map(el=>[...el.children].map(child=>[child.tagName,child.className,Math.round(child.getBoundingClientRect().width)])));
    for(const line of lines)assert.deepEqual(line,lines[0]);
    for(const d of designers){
      const row=pick('[data-agent="'+d.id+'"]');
      assert.equal(await row.locator('h2').textContent(),d.label);
      assert((await row.locator('.st-on').textContent()).includes(d.version));
      assert.equal(await row.locator('details dt').count(),5);
      assert((await row.locator('summary').textContent()).includes('1 skill'));
      assert((await row.locator('details').textContent()).includes('Native terminal'));
    }
    assert.equal(await pick('[data-agent=opendesign] .st-model strong').textContent(),'GPT-6.3 Astra');
    assert.equal(await pick('[data-agent=opendesign] .st-effort strong').textContent(),'medium');
    await pick('[data-new=impeccable]').click();
    await pick('#nl-tool [data-tool=impeccable].on').waitFor();
    assert(await pick('#nl-project').isDisabled());
    assert(await pick('#nl-tool [data-tool=impeccable]').isDisabled());
    assert.equal(await pick('#nl-device').inputValue(),device);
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
      await pick('[data-load]').filter({hasText:'Parallel work'}).waitFor();
      assert(await pick('[data-choice][value=codex]').isDisabled());
    }
    if(width===1024){
      assert(await pick('[data-choice][value=opendesign]').isDisabled());
      unavailable=false;
      await pick('[data-refresh]').click();
    }
    await pick('[data-group=design] [data-select-group]:enabled').click();
    for(const d of designers){
      await pick('[data-participant="'+d.id+'"] [data-run-model]').selectOption('gpt-6.3-astra');
      await pick('[data-participant="'+d.id+'"] [data-run-effort]').selectOption('high');
    }
    await pick('[data-task]').fill('x'.repeat(3001));
    assert(await pick('[data-start]').isEnabled());
    await pick('[data-task]').fill('Redesign the New session flow in this repository.');
    await pick('[data-choice][value=codex]').check();
    assert.equal(await pick('[data-start]').innerText(),'Start 4 agents');
    await pick('[data-choice][value=codex]').uncheck();
    await snapshot('design-run');
    await pick('[data-start]').click();
    await pick('[data-lane=s_opendesign]').first().waitFor();
    assert.equal(visualPosts.length,1);
    assert.equal(visualPosts[0].device,device);
    assert.deepEqual(visualPosts[0].tools,designers.map(d=>d.id));
    for(const d of designers){
      assert.deepEqual(visualPosts[0].agentSettings[d.id],{model:'gpt-6.3-astra',effort:'high'});
      assert.deepEqual(await pick('[data-lane="s_'+d.id+'"] a').allTextContents(),['Session','Changes','Hand off']);
    }
    assert.equal(await pick('.st-run:has([data-lane=s_opendesign]) [data-map-run]').count(),1);
    assert(await pick('.st-run:has([data-lane=s_codex]) [data-map-run]').count()>0);
    await pick('[data-lane=s_codex]').first().evaluate(el=>el.closest('details').open=true);
    await pick('[data-lane=s_codex] a').first().click(); await pick('[data-mode=story]').click(); await pick('#reply').fill('保留这个草稿');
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
    // Exercise independent cards and queue routing with identical step IDs.
    const other='p_audio';
    projects.push({id:other,name:'Voice Studio',lifecycle:'persistent',path:'/audio',launch_node:'other'});
    const add=(projectId,title,steps,device)=>workflows.submit({action:'create',id:randomUUID(),projectId,title,steps,device}).flow;
    const agent=(name,tool,needs=[],sid)=>({kind:'agent',name,task:'Check '+name,tool,needs,sid});
    const review=(name,needs,task)=>({kind:'human',name,needs,task});
    const gate=add(other,'Offline transcription',[
      review('Confirm scope',[],'Confirm support for local transcription before starting the build.'),
      agent('Build','codex',['n0']),agent('Verify','claude',['n1'])],'other');
    add(projectId,'Keyboard shortcuts',[agent('Map shortcuts','codex'),agent('Review conflicts','claude',['n0'])]);
    actors.push({...actors[0],id:'s_flow_question',project_id:other,execution_node:'other',category:'decision',question:'Should timestamps use the original time zone?'},
      {...actors[1],id:'s_compact',status:'working',execution_node:'other'});
    const mixed=add(projectId,'New session · Navigation update',[
      agent('Desktop','codex',[],'s_codex'),agent('Mobile','claude',[],'s_compact'),
      review('Choose layout',['n0','n1'],'Review both versions.'),agent('Integration','codex',['n2']),
      review('Final review',['n3'],'Confirm keyboard and touch support.')]);
    const question=add(other,'Transcript export',[
      agent('Timestamps','codex',[],'s_flow_question'),agent('Export view','claude',['n0']),
      agent('Verify files','pi',['n1']),review('Sign off',['n2'],'Confirm export formats and timing.')]);
    workflows.submit({action:'deliver',id:mixed.id,projectId,step:'n0',rev:mixed.rev,sid:'s_codex',sessionRevision:actors[0].revision,output:'Desktop flow verified.'});
    const before=workflows.overview().items;
    const card=f=>pick('[data-card="'+f.id+'"]');
    const jump=f=>pick('.wf-inbox [data-flow="'+f.id+'"][data-jump=n0]');
    const inView=()=>page.evaluate(()=>{
      const view=document.querySelector('.wf-cards').getBoundingClientRect();
      const node=document.querySelector('.wf-selected [data-node][aria-pressed=true]').getBoundingClientRect();
      return node.top>=view.top-1 && node.bottom<=view.bottom+1 && node.left>=view.left-1 && node.right<=view.right+1;
    });
    if(width===1440)await page.setViewportSize({width:1840,height:1070});
    await page.mouse.move(1,1);
    await page.goto('http://localhost/aios/studio');
    await jump(gate).waitFor();
    assert.equal(await pick('[data-card]').count(),before.length);
    assert.equal(await pick('[data-project]').inputValue(),'');
    assert.equal(await pick('[data-device]').inputValue(),'');
    assert.equal(await pick('[data-mode=queue]').getAttribute('aria-pressed'),'true');
    assert.equal(await pick('[data-node][aria-pressed=true]').count(),0);
    const markers=await pick('.wf-cards marker').evaluateAll(rows=>rows.map(m=>m.id));
    assert.equal(new Set(markers).size,before.length*4);
    assert.equal(await pick('.wf-inbox [data-state=running]').count(),0);
    assert.equal(await pick('[data-mode=queue] b').textContent(),String(await pick('.wf-inbox [data-flow]:not([data-state=ready])').count()));
    await flowShot('workflow-list');
    if(width===1440){
      await card(mixed).locator('.wf-scroll').hover();
      await page.mouse.wheel(0,190);
      await page.waitForFunction(()=>document.querySelector('.wf-cards').scrollTop>50);
      assert.equal(await pick('.wf-content').evaluate(e=>e.scrollTop),0);
    }
    if(width===390){
      await pick('[data-expand]').click();
      assert.equal(await pick('[data-expand]').getAttribute('aria-pressed'),'true');
    }
    await jump(gate).click();
    await pick('[data-act=approve]').waitFor();
    assert(await inView(),width+' selected step outside card viewport');
    assert.equal(await pick('.wf-selected').getAttribute('data-card'),gate.id);
    assert.equal(await pick('[data-node][aria-pressed=true]').getAttribute('data-node'),'n0');
    assert.equal(await pick('.wf-context b').textContent(),gate.title);
    assert.equal(await pick('.wf-detail h2').textContent(),'Confirm scope');
    await flowShot('workflow-selection');
    await pick('.wf-switch [data-mode=history]').click();
    await pick('.wf-events button').filter({hasText:'Workflow created'}).waitFor();
    assert.equal(await pick('.wf-context b').textContent(),gate.title);
    await pick('.wf-switch [data-mode=step]').click();
    await pick('.wf-switch [data-mode=queue]').click();
    await pick('.wf-switch [data-mode=step]').click();
    await pick('[data-act=approve]').waitFor();
    assert.equal(await pick('.wf-selected').getAttribute('data-card'),gate.id);
    await page.reload();
    await pick('[data-act=approve]').waitFor();
    assert.equal(await pick('.wf-selected').getAttribute('data-card'),gate.id);
    assert.deepEqual(workflows.overview().items,before);
    await pick('[data-act=approve]').click();
    await pick('dialog textarea').fill('Use local mode');
    await pick('dialog button[type=submit]').click();
    await pick('[data-act=launch]').waitFor();
    assert.equal(workflows.load(other,gate.id).flow.steps[0].output,'Use local mode');
    assert.equal(workflows.load(projectId,mixed.id).flow.steps[0].output,'Desktop flow verified.');
    assert.equal(await pick('[data-step-device]').inputValue(),'other');
    await pick('[data-act=launch]').click();
    await pick('#nl-task').waitFor();
    assert.equal(await pick('#nl-project').inputValue(),other);
    assert.equal(await pick('#nl-device').inputValue(),'other');
    assert.match(await pick('#nl-task').inputValue(),/Use local mode/);
    await pick('#nl-cancel').click();
    await pick('[data-mode=queue]').click();
    await jump(question).click();
    await pick('[data-act=session]').waitFor();
    assert.equal(await pick('.wf-selected').getAttribute('data-card'),question.id);
    await card(question).locator('[data-node=n2]').click();
    await pick('.wf-detail[data-state=locked]').waitFor();
    assert.equal(await pick('[data-act=approve],[data-act=launch],[data-act=session]').count(),0);
    await pick('[data-device]').selectOption('other');
    assert.equal(await pick('[data-card]').count(),3);
    await pick('[data-project]').selectOption(projectId);
    assert.equal(await pick('[data-card]').getAttribute('data-card'),mixed.id);
    await pick('[data-tab-studio=agents]').click();
    assert.equal(await pick('[data-device]').inputValue(),device);
    await pick('[data-tab-studio=flow]').click();
    await card(mixed).waitFor();
    assert.equal(await pick('[data-device]').inputValue(),'other');
    assert.equal(await pick('[data-project]').inputValue(),projectId);
    await pick('[data-project]').selectOption(other);
    assert.equal(await pick('[data-card]').count(),2);
    assert.equal(await pick('.wf-inbox [data-flow]').count(),2);
    await page.mouse.move(1,1);
    await flowShot('workflow-filter');
    await pick('[data-device]').selectOption(device);
    await pick('[data-clear]').waitFor();
    assert.equal(await pick('[data-card],.wf-inbox [data-flow]').count(),0);
    await pick('[data-clear]').click();
    assert.equal(await pick('[data-card]').count(),before.length);
    await pick('[data-device]').selectOption('@none');
    assert(await pick('[data-card]').count()>0);
    assert.equal(await card(question).count(),0);
    await pick('[data-device]').selectOption('');
    await pick('.wf-header [data-create]').click();
    await pick('[data-choose-project]').selectOption(other);
    await pick('dialog button[type=submit]').click();
    await pick('[data-wf-device]').waitFor();
    assert.equal(await pick('.wb-project').innerText(),'Voice Studio');
    assert.equal(await pick('[data-wf-device]').inputValue(),'other');
    assert(await pick('[data-wf-device]').isDisabled());
    await page.keyboard.press('Escape');
    if(width===1440 || width===390){
      await pick('[data-project]').selectOption(projectId);
      await pick('.wf-header [data-create]').click();
      await pick('[data-wf-device]').selectOption('other');
      await pick('[data-wf-brief]').fill('Compare two New session designs. Let me choose one before implementation and review.');
      const savedCount=workflows.overview().items.length;
      await pick('[data-generate]').click();
      await pick('[data-wb-note]').filter({hasText:'Draft ready'}).waitFor();
      assert.equal(workflows.overview().items.length,savedCount);
      assert.equal(await pick('[data-block]').count(),5);
      assert.equal(await pick('.wb-lines path').count(),4);
      const block=(name,part='[data-pick]')=>pick('[data-block]').filter({hasText:name}).locator(part);
      await block('Build').click();
      assert.equal(await pick('[data-prop=tool]').inputValue(),'codex');
      await pick('[data-prop=sid]').selectOption('s_codex');
      await page.mouse.move(1,1);
      await page.keyboard.press('Escape');
      await pick('[data-keep-editing]').click();
      assert.equal(await pick('[data-prop=sid]').inputValue(),'s_codex');
      await flowShot('graph-editor');
      const stageHeight=async()=>(await pick('[data-work-view]').boundingBox()).height;
      const heightBefore=await stageHeight();
      await pick('[data-expand-canvas]').click();
      assert(await pick('.wb-side').isHidden());
      assert.equal(await pick('[data-expand-canvas]').getAttribute('aria-pressed'),'true');
      if(width===390)assert((await stageHeight())>heightBefore+100);
      await pick('[data-zoom=fit]').click();
      await flowShot('graph-expanded');
      await pick('[data-expand-canvas]').click();
      assert(await pick('.wb-side').isVisible());
      await pick('[data-undo-step]').click();
      assert.equal(await pick('[data-prop=sid]').inputValue(),'');
      await pick('[data-redo-step]').click();
      assert.equal(await pick('[data-prop=sid]').inputValue(),'s_codex');
      // Connect a second input, reject a cycle, then remove that connection.
      await block('Prototype A','[data-port]').click();
      await block('Build').click();
      assert.equal(await pick('.wb-lines path').count(),5);
      await block('Verify','[data-port]').click();
      await block('Build').click();
      await pick('[data-wb-note]').filter({hasText:'loop'}).waitFor();
      if(width===1440){
        await block('Prototype A','[data-port]').dragTo(block('Build'));
      }else{
        await block('Prototype A','[data-port]').click();await block('Build').click();
      }
      assert.equal(await pick('.wb-lines path').count(),4);
      if(width===1440){
        await block('Prototype A').dragTo(block('Prototype B'));
        await pick('[data-wb-note]').filter({hasText:'occupied'}).waitFor();
        assert.notEqual((await block('Prototype A').boundingBox()).y,(await block('Prototype B').boundingBox()).y);
        const b=await block('Build').boundingBox();
        await page.mouse.move(b.x+55,b.y+40);
        await page.mouse.down();
        await page.mouse.move(b.x+66,b.y+110,{steps:12});
        await page.mouse.up();
        assert((await block('Build').boundingBox()).y>b.y+20);
        const css=()=>block('Build').evaluate(el=>el.parentElement.style.cssText);
        const moved=await css();
        await pick('.wf-builder [data-add]').click();
        assert.equal(await css(),moved);
        await pick('[data-undo-step]').click();
      }
      await pick('.wf-builder [type=submit]').click();
      await pick('.wf-builder').waitFor({state:'detached'});
      const created=workflows.overview().items.find(item=>item.title==='New session · Design review');
      const loadSaved=()=>workflows.load(projectId,created.id).flow;
      assert.equal(loadSaved().steps[3].sid,'s_codex');
      assert.equal(loadSaved().steps[3].state,'locked');
      assert.equal(loadSaved().device,'other');
      if(width===1440)assert(loadSaved().steps[3].point);
      await card(created).locator('[data-edit-flow]').click();
      await pick('[data-wf-change]').fill('Add final sign-off');
      await pick('[data-switch-goal]').click();
      await pick('.wf-builder [type=submit]').click();
      await pick('[data-wb-note]').filter({hasText:'Revise with AI'}).waitFor();
      assert.equal(await pick('[data-wf-change]').inputValue(),'Add final sign-off');
      assert.equal(loadSaved().rev,1);
      await pick('[data-generate]').click();
      await pick('[data-wb-note]').filter({hasText:'Draft ready'}).waitFor();
      assert.equal(await pick('[data-block]').count(),6);
      assert.equal(loadSaved().rev,1);
      await pick('[data-switch-goal]').click();
      assert.equal(await pick('[data-wf-brief]').inputValue(),loadSaved().goal);
      await pick('[data-switch-goal]').click();
      await block('Build').click();
      assert.equal(await pick('[data-prop=sid]').inputValue(),'s_codex');
      await block('Confirm delivery').click();
      await pick('[data-remove]').click();
      await block('Build').click();
      await pick('[data-prop=sid]').selectOption('s_inspect');
      await block('Select design').click();
      await pick('[data-remove]').click();
      await pick('.wf-builder [type=submit]').click();
      await pick('dialog[open]').last().filter({hasText:'Review workflow changes'}).locator('[type=submit]').click();
      await pick('.wf-builder').waitFor({state:'detached'});
      assert.equal(loadSaved().steps.length,4);
      assert.match(loadSaved().goal,/^Compare two New session designs/);
      assert.doesNotMatch(loadSaved().goal,/sign-off/);
      assert.deepEqual(loadSaved().steps[2].needs,['n0','n1']);
      assert.equal(loadSaved().steps[2].sid,'s_inspect');
      await card(created).locator('[data-node=n3]').click();
      await pick('[data-act=edit]').click();
      await pick('[data-delete-flow]').click();
      await flowShot('delete-dialog');
      await pick('.wb-delete [data-dismiss]').click();
      assert.equal(loadSaved().rev,2);
      await pick('[data-delete-flow]').click();
      await pick('.wb-delete [type=submit]').click();
      await card(created).waitFor({state:'detached'});
      assert.equal(workflows.overview().items.length,savedCount);
      assert(getSession('s_inspect'));
      assert.deepEqual(sends,[]);
    }
    assert.deepEqual(errors,[]);
    await page.close(); db.close(); console.log(`Shared sessions and Studio ${width} · workflows, versions, rework, review, Pi consent, same-ID retry and handoff passed`);
  }
} finally { await browser.close(); await rm(cacheDir,{recursive:true,force:true}); }
