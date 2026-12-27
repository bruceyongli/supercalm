import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

// A single live turn and two independent pages of older turns.
const turn = n => {
  const ts = 1720000000000 + n * 60000 + Math.floor(n / 5) * 7200000;
  return [
    { kind:'you', inputMessageId:n, ts, body:n === 32 ? '请把更之前的ABCDEF都考虑进去' : '检查第 ' + n + ' 轮的更新' },
    { kind:'note', ts:ts+1, body:'正在处理第 ' + n + ' 轮' },
    { kind:'report', ts:ts+2, body:n === 32 ? '我会把**六个方案**都纳入，再和现有的方案对照。只有错误记录的题目，我们才会用来追踪反复出现的问题。' : '第 ' + n + ' 轮已经完成。\n\n验证通过。' },
  ];
};
for (const [engine,width] of [[chromium,1240],[webkit,820],[chromium,390]]) {
  const browser = await engine.launch();
  try {
    const mobile = width === 390;
    const page = await browser.newPage({viewport:{width,height:800},hasTouch:mobile});
    const errors = [], requests = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route => {
      const url = new URL(route.request().url()), path = url.pathname;
      if (path === '/api/session/s_turns/story') {
        const n = Number(url.searchParams.get('cursor') || 41);
        const compact = url.searchParams.has('outline');
        requests.push([n,compact]);
        const size = Math.min(n, Number(url.searchParams.get('rounds') || 1));
        const rows = Array.from({length:size},(_,i)=>turn(n-size+1+i));
        const events = compact ? rows.map(([q,,a])=>({...q,reply:a.body})) : rows.flat();
        const cursor = n > size ? String(n-size) : null;
        return route.fulfill({json:{sessionId:'s_turns',events,status:'waiting',meta:{file:'/turns.jsonl',source:'transcript',cursor,trimmed:!!cursor}}});
      }
      if (/^\/[\w-]+\.(js|css)$/.test(path)) return route.fulfill({
        body:await readFile(new URL('../web'+path,import.meta.url)),
        contentType:path.endsWith('.js') ? 'text/javascript':'text/css',
      });
      if (path !== '/') return route.abort();
      return route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8">
        <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/story-reading.css">
        <style>body{margin:0;display:block}#story-panel{height:100vh;width:100%}</style>
        <section class="story-panel" id="story-panel" data-agent="Codex"></section>
        <script type="module">window.story=await import('/story-view.js'); await story.initStoryView({sessionId:'s_turns',panel:document.querySelector('#story-panel')});</script>`});
    });
    await page.goto('http://localhost/');
    const bars = page.locator('.story-bars'), card = page.locator('.story-peek');
    const button = bars.getByRole('button',{name:/ABCDEF/});
    const feed = page.locator('.story-feed');
    const snap = async name => {
      if (process.env.STORY_SHOTS) await page.screenshot({path:process.env.STORY_SHOTS+'/'+name+'-'+width+'.png'});
    };
    await button.waitFor();
    await page.waitForTimeout(100);
    assert.deepEqual(requests,[[41,false],[40,true]]);
    assert.equal(await page.locator('[data-kind=you]').count(),1);
    assert.equal(await page.locator('.story-tick').count(),21);
    assert(!await card.isVisible());
    await snap('rest');
    // A short first page cannot emit a native scroll event. The first
    // upward gesture still needs to materialize history, without shrinking
    // the outline even transiently while that page and the live poll overlap.
    await page.evaluate(() => {
      window.sizes = [21];
      new MutationObserver(() => sizes.push(document.querySelectorAll('.story-tick').length))
        .observe(document.querySelector('.story-bars'), {childList:true});
    });
    await page.mouse.move(width/2,200);
    if (mobile) {
      const touch = await page.context().newCDPSession(page);
      for (const [type,y] of [['touchStart',300],['touchMove',394],['touchEnd',0]]) {
        await touch.send('Input.dispatchTouchEvent',{type,touchPoints:y?[{x:180,y}]:[]});
      }
    } else await page.mouse.wheel(0,-360);
    await page.waitForFunction(()=>document.querySelectorAll('[data-kind=you]').length === 2);
    await page.evaluate(()=>story.refreshStory());
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.story-tick').count(),21);
    await feed.evaluate(f=>{ f.scrollTop = 0; });
    if (await feed.evaluate(f=>f.scrollHeight<=f.clientHeight)) {
      await page.waitForTimeout(320);
      await page.mouse.wheel(0,-360);
    }
    await page.waitForFunction(()=>document.querySelectorAll('[data-kind=you]').length === 3);
    assert.equal(await page.locator('.story-tick').count(),21);
    assert.ok(await page.evaluate(()=>sizes.every(n=>n>=21)));
    await page.waitForTimeout(220);
    const before = await feed.evaluate(f=>f.scrollTop);
    if (mobile) await button.tap(); else await button.hover();
    await card.waitFor();
    assert.match(await card.innerText(),/六个方案/);
    assert.equal(await feed.evaluate(f=>f.scrollTop),before);
    await page.waitForTimeout(180);
    await snap('peek');
    const save = card.locator('.story-save');
    if (mobile) await save.tap(); else await save.click();
    assert.equal(await save.getAttribute('aria-pressed'),'true');
    if (mobile) await card.locator('.story-go').tap(); else await button.click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-kind=you]').length === 23);
    const top = () => page.locator('[data-kind=you]').filter({hasText:'ABCDEF'}).evaluate(el=>el.getBoundingClientRect().top);
    await page.waitForTimeout(120);
    assert.ok(Math.abs(await top()-20)<2, 'jump places the original prompt near the top');
    assert.equal(await button.getAttribute('aria-current'),'location');
    assert.equal(await button.getAttribute('data-saved'),'');
    assert(!await card.isVisible());
    await page.evaluate(()=>story.refreshStory());
    assert.ok(Math.abs(await top()-20)<2);
    await page.setViewportSize({width,height:480});
    await page.locator('.story-more').click();
    await page.waitForFunction(()=>document.querySelectorAll('.story-tick').length===41);
    assert.ok((await bars.boundingBox()).height >= 450, 'long rail uses the available panel height');
    assert.equal(await page.locator('.story-tick').count(),41);
    const old = await bars.evaluate(b=>b.scrollTop);
    assert(old>0);
    if (engine===chromium && !mobile) {
      await button.hover();
      await page.mouse.wheel(0,-90);
      await page.waitForFunction(y=>document.querySelector('.story-bars').scrollTop<y,old);
    } else await bars.evaluate(b=>b.scrollTop-=70);
    assert.ok(Math.abs(await top()-20)<2);
    await page.mouse.move(width-20,90);
    await snap('jump');
    await page.locator('[data-story-latest]').click();
    await page.waitForFunction(()=>{const f=document.querySelector('.story-feed'); return f.scrollHeight-f.scrollTop-f.clientHeight<3});
    await page.evaluate(()=>story.destroyStoryView('s_turns'));
    assert.equal(await page.locator('.story-timeline').count(),0);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),width,'Story preview, bookmark, jump, paging and independent scroll passed');
  } finally { await browser.close(); }
}
