// Exercise the real project rail without sending requests to a running session.
import assert from 'node:assert/strict';
import { extname, join } from 'node:path';
import { chromium, webkit } from 'playwright';

const now = Date.now();
const projects = ['elevate', 'aios'].map(name => ({ name, id: 'p_' + name, path: '/fixture/' + name }));
const sessions = [];
for (const [i,project] of projects.entries()) {
  const row = { project: project.name, project_id: project.id, status: 'working', last_activity: now, tool: 'codex' };
  sessions.push({ ...row, id:'s_'+i, title:i ? 'SC improvements' : 'skill web app',
    ...(i ? {status:'waiting', category:'review', unread:1} : {}) });
  for (let k=0; k<(i ? 2 : 5); k++) sessions.push({...row, id:'s_helper_'+i+k, parent_session_id:'s_'+i, title:'Review '+k});
  for (const [j,title] of (i ? ['Voice assistant','PDF preview'] : ['Course planner','Lesson notes']).entries()) {
    sessions.push({ ...row, id:'s_old_'+i+j, title, last_activity:now-(3+2*j)*86400000 });
  }
}

const base = 'http://localhost/aios/';
const mime = {'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml'};
for (const [engine,width] of [[chromium,1440],[webkit,390]]) {
  const touch = width === 390, browser = await engine.launch();
  try {
    const page = await browser.newPage({viewport:{width,height:900}, hasTouch:touch, serviceWorkers:'block', deviceScaleFactor:2});
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.addInitScript(()=>{window.EventSource=class {addEventListener(){} close(){}};});
    await page.route('**/*',route=>{
      if (!route.request().url().startsWith(base)) return route.abort();
      const path = new URL(route.request().url()).pathname.slice(6);
      const json = data => route.fulfill({json:data});
      if (path==='api/phone/home') return json({sessions,counts:{}});
      if (path==='api/launch-options') return json({projects,tools:[]});
      if (path==='api/version') return json({version:'test'});
      if (path.startsWith('api/')) return json({});
      const file=extname(path) ? path : 'app.html';
      return mime[extname(file)] ? route.fulfill({path:join('web',file),contentType:mime[extname(file)]}) : route.abort();
    });
    await page.goto(base+'?desktop=1');
    if (touch) await page.locator('#dk-menu-btn').tap();
    const rail = page.locator('#dk-sessions');
    const button = rail.getByRole('button',{ name:'Older sessions in aios (2)' });
    const project = rail.locator('[data-key="project:id:p_aios"]');
    const heading = project.locator('.rail-project-name');
    const history = project.locator('.rail-history-rows');
    const opacity = locator => locator.evaluate(el=>getComputedStyle(el).opacity);
    const shot = async name=>{
      if (process.env.PROJECT_QA_DIR) await rail.screenshot({path:join(process.env.PROJECT_QA_DIR,'history-'+width+'-'+name+'.png'),animations:'disabled'});
    };
    await button.waitFor();
    await page.evaluate(async()=>{
      history.replaceState(null,'','/aios/?desktop=1&id=s_1');
      const {upsertSession}=await import('/aios/shell.js');
      upsertSession({id:'s_1',summary:'Current session'});
    });
    assert.equal(await rail.locator('.dk-older').count(),0);
    assert(await history.isHidden());
    assert.equal(await opacity(button),touch?'1':'0');
    const bounds=await heading.boundingBox();
    await shot('rest');
    if (!touch) {
      await heading.hover();
      assert.equal(await opacity(button),'1');
      assert.equal(await opacity(rail.locator('.rail-history').first()),'0');
      assert.deepEqual(await heading.boundingBox(),bounds);
      await shot('hover');
    }
    const activate=()=>touch ? button.tap() : button.click();
    await activate();
    assert(await history.isVisible());
    assert.equal(await rail.locator('.rail-history-rows:visible').count(),1);
    assert.equal(await button.getAttribute('aria-expanded'),'true');
    assert(await project.locator('[data-sid=s_1]').isVisible());
    if (!touch) {
      await page.mouse.move(600,400);
      assert.equal(await opacity(button),'0','mouse focus must not leave the icon visible');
    }
    await shot('open');
    await page.evaluate(async()=>{const {upsertSession}=await import('/aios/shell.js');upsertSession({id:'s_old_10',summary:'Updated'});});
    assert(await history.isVisible());
    if (!touch) {
      await heading.focus();
      await page.keyboard.press('Tab');
      assert(await button.evaluate(el=>document.activeElement===el));
      assert.equal(await opacity(button),'1');
      await page.keyboard.press('Space');
    } else await activate();
    assert(await history.isHidden());
    await page.evaluate(async()=>{
      history.replaceState(null,'','/aios/?desktop=1&id=s_old_10');
      const {upsertSession}=await import('/aios/shell.js');
      upsertSession({id:'s_old_10',summary:'Selected'});
    });
    assert(await history.isVisible(),'an old session opened via navigation must be visible');
    await activate();
    await page.evaluate(async()=>{const {upsertSession}=await import('/aios/shell.js');upsertSession({id:'s_old_10',summary:'Updated again'});});
    assert(await history.isHidden(),'updates respect explicit collapse');
    await page.evaluate(async()=>{const {upsertSession}=await import('/aios/shell.js');upsertSession({id:'s_old_10',last_activity:Date.now()});});
    assert(await project.locator('.rail-history').isHidden());
    assert(await project.locator('[data-sid=s_old_11]').isVisible(),'one older session remains directly reachable');
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
}
console.log('PASS project history: pointer, focus, touch, selection and live updates');
