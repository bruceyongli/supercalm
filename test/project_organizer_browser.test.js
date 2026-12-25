import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { chromium, webkit } from 'playwright';

const data = await mkdtemp(join(tmpdir(),'organize-browser-'));
process.env.AIOS_DATA = data;
const store = await import('../src/store.js');
const { organizeProject, organizedProjects, projectSessions } = await import('../src/project_links.js');
const projects = ['SuperCalm', 'Mobile Studio', 'Reports'].map((name,i) =>
  store.createProject({id:'p_'+i,name,path:'/workspace/'+name.toLowerCase().replace(' ','-')}));
for (const [i,title] of ['Release notes','Sidebar refinements','Verify layout','Check defaults','Export summary'].entries()) {
  store.createSession({id:'s_'+i,title,tool:'codex',tmux:'sample'+i,project_id:i===0?'p_0':i===4?'p_2':'p_1',
    parent_session_id:i===2?'s_1':null,status:i===3?'exited':i===2?'waiting':'working'});
}
store.db.exec("UPDATE sessions SET execution_node='bb3' WHERE id='s_2'");
const sessions = store.listSessions().map(s=>({...s,project:store.getProject(s.project_id).name}));
const base = 'http://127.0.0.1:58999/aios/';
const mime = {'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml'};
try {
  for (const [engine,width] of [[chromium,1440],[webkit,390]]) {
    const browser = await engine.launch();
    try {
      const mobile = width < 720;
      const page = await browser.newPage({viewport:{width,height:mobile?844:940},hasTouch:mobile,serviceWorkers:'block'});
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*', async route=>{
        const req=route.request();
        if (!req.url().startsWith(base)) return route.abort();
        const path = new URL(req.url()).pathname.slice(6);
        const json = body => route.fulfill({json:body});
        if (path==='api/phone/home') return json({sessions,counts:{live:4}});
        if (path==='api/product/health') return json({graphs:projects.map(p=>({...p,project_id:p.id}))});
        if (path==='api/launch-options') return json({projects:organizedProjects(),tools:[{id:'codex',label:'Codex',models:[]}],
          executionDevices:[{id:'local',label:'This Mac',default:true,online:true}]});
        if (path==='api/release') return json({targets:[]});
        if (path==='api/version') return json({version:'test'});
        if (path==='api/projects/p_0/sessions') return json(projectSessions('p_0'));
        if (path.endsWith('/organize')) {
          try { return json(organizeProject(path.split('/')[2],req.postDataJSON())); }
          catch(e){return route.fulfill({status:409,json:{error:e.message}});}
        }
        if (path.startsWith('api/')) return json({});
        const file = extname(path) ? path : 'app.html';
        return mime[extname(file)] ? route.fulfill({path:join('web',file),contentType:mime[extname(file)]}) : route.abort();
      });
      const rail = page.locator('#dk-sessions');
      const dialog=page.locator('.po-dialog');
      const shot = async (locator, name) => {
        if(process.env.PROJECT_QA_DIR) await locator.screenshot({path:join(process.env.PROJECT_QA_DIR,`organization-${width}-${name}.png`)});
      };
      const show = async () => {
        await page.goto(base+'projects');
        await page.locator('[data-pj-row="p_1"]').waitFor();
        if (mobile) await page.locator('#dk-menu-btn').click();
      };
      const menu = async (id,mode) => {
        const button=rail.locator(`[data-project-actions="${id}"]`);
        if (!mobile) await button.hover();
        await button.click();
        if(mode==='nest') await shot(page.locator('#dk-side'),'menu');
        await page.locator('#rail-project-menu [data-organize='+mode+']').first().click();
      };
      async function confirm(name) {
        const apply = dialog.locator('[data-apply]:enabled');
        await apply.waitFor();
        assert.equal(await dialog.locator('.po-stats b').first().innerText(),'3');
        assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth && d.getBoundingClientRect().right<=innerWidth));
        await shot(dialog,name);
        await apply.click();
        await dialog.waitFor({state:'detached'});
      }
      await show();
      await menu('p_1','nest');
      assert(await dialog.locator('[data-apply]').isDisabled());
      await dialog.locator('select').selectOption('p_0');
      await confirm('nest');
      const parent=rail.locator('[data-key="project:id:p_0"]');
      const nested=parent.locator('[data-project-actions="p_1"]');
      await nested.waitFor();
      await shot(rail,'nested');
      await show();
      await nested.waitFor();
      await menu('p_0','merge');
      assert.equal(await dialog.locator('option[value=p_1]').count(),0);
      await dialog.locator('[data-close]').first().click();
      await menu('p_1','merge');
      await dialog.locator('select').selectOption('p_0');
      await confirm('merge');
      await nested.waitFor({state:'detached'});
      await parent.locator('[data-sid=s_1]').waitFor();
      assert.equal(await parent.locator('[data-sid=s_2]').count(),1);
      await shot(rail,'merged');
      await menu('p_0','sessions');
      await dialog.locator('.po-rows a').first().waitFor();
      assert.equal(await dialog.locator('.po-rows a').count(),4);
      await shot(dialog,'history');
      await dialog.locator('input').fill('s_3');
      assert.equal(await dialog.locator('a').getAttribute('href'),'session?id=s_3');
      await dialog.locator('button').click();
      await page.locator('[data-pj-row=p_1]').waitFor({state:'detached'});
      await parent.locator(':scope > summary [data-rail-new]').click();
      await page.locator('#nl-project').waitFor();
      assert.equal(await page.locator('#nl-project').inputValue(),'p_0');
      assert.equal(await page.locator('#nl-project option[value=p_1]').count(),0);
      await page.locator('#nl-cancel').click();
      await page.reload();
      const sources = page.locator('.pj-sources');
      await sources.locator('summary').click();
      await shot(page.locator('#pj-list'),'catalog');
      await sources.locator('[data-organize=undo]').click();
      await confirm('undo');
      const restored=page.locator('.pj-children [data-pj-row=p_1]');
      await restored.locator('[data-organize=undo]').click();
      await confirm('restore');
      await page.locator('#pj-list > [data-pj-row=p_1]').waitFor();
      assert.equal(store.db.prepare('SELECT COUNT(*) n FROM project_links').get().n,0);
      assert.deepEqual(errors,[]);
      console.log(width,'project placement, merge, launch choice, reload and both undo paths passed');
    } finally {await browser.close();}
  }
} finally {
  store.db.close();
  await rm(data,{recursive:true,force:true});
}
