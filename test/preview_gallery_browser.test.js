import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

for (const [engine,width] of [[chromium,1200],[webkit,820],[chromium,390]]) {
  const browser = await engine.launch();
  try {
    const mobile = width < 500;
    const page = await browser.newPage({viewport:{width,height:800},hasTouch:mobile});
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',async route=>{
      const path = new URL(route.request().url()).pathname;
      if (/^\/[\w-]+\.(js|css)$/.test(path)) return route.fulfill({
        body:await readFile(new URL('../web'+path,import.meta.url)),
        contentType:path.endsWith('.js') ? 'text/javascript':'text/css',
      });
      if (path !== '/') return route.abort();
      return route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8">
        <link rel="stylesheet" href="/styles.css">
        <script type="module">
          import {createPreview,mediaPager} from '/common.js';
          const {surface,content,label} = createPreview('Background cleanup');
          const sizes = [[148,34],[920,1400],[1400,390]];
          function select(i) {
            const [w,h]=sizes[i], img=new Image();
            label.textContent = ['Background cleanup','Portrait','Landscape'][i];
            img.src='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'"><rect width="100%" height="100%" fill="#232b30"/><circle cx="15" cy="17" r="4" fill="#90c5b5"/><text x="28" y="22" font-size="13" fill="#e4e8ed">Reconnect the ev…</text></svg>');
            img.className='asset-detail-image';
            const box=document.createElement('div');
            box.className='asset-detail-body';
            box.append(img);
            content.replaceChildren(i===0?img:box);
          }
          select(0);
          mediaPager(surface,sizes.length,0,select);
        </script>`});
    });
    await page.goto('http://localhost/');
    const nav=page.locator('.media-pager'), img=page.locator('.asset-detail-image');
    const next=nav.getByRole('button',{name:'Next media'}), prev=nav.getByRole('button',{name:'Previous media'});
    const visible = () => page.waitForFunction(()=>getComputedStyle(document.querySelector('.media-pager')).opacity==='1');
    const hidden = () => page.waitForFunction(()=>getComputedStyle(document.querySelector('.media-pager')).opacity==='0');
    const ready = () => page.waitForFunction(()=>document.querySelector('.asset-detail-image').naturalWidth>0);
    const snap = async name => {
      if (process.env.STORY_SHOTS) await page.screenshot({path:process.env.STORY_SHOTS+'/gallery-'+width+'-'+name+'.png'});
    };
    await ready();
    if (mobile) await img.tap(); else await img.hover();
    await visible();
    const fixed = await nav.boundingBox();
    const btn = await next.boundingBox();
    assert(btn.width>=64 && btn.height>=48);
    assert(Math.abs(fixed.x+fixed.width/2-width/2)<1);
    assert(fixed.y>720 && fixed.y+fixed.height<=800);
    await snap('small');
    if (mobile) await next.tap(); else await next.click({position:{x:btn.width-9,y:btn.height/2}});
    await ready();
    const portrait = await img.boundingBox();
    assert.equal(await nav.locator('output').textContent(),'2 / 3');
    assert(portrait.y+portrait.height<fixed.y,'pager clears the bottom of the image');
    assert.deepEqual(await nav.boundingBox(),fixed);
    await snap('tall');
    await hidden();
    assert.equal(await nav.evaluate(el=>getComputedStyle(el).pointerEvents),'none');
    assert.deepEqual(await img.boundingBox(),portrait);
    if (mobile) await img.tap(); else await page.mouse.move(12,330);
    await visible();
    if (mobile) await next.tap(); else await page.keyboard.press('ArrowRight');
    await ready();
    assert.equal(await nav.locator('output').textContent(),'3 / 3');
    assert.deepEqual(await nav.boundingBox(),fixed);
    if (mobile) await prev.tap(); else await prev.click();
    assert.equal(await nav.locator('output').textContent(),'2 / 3');
    await page.locator('[data-file-full]').click();
    await page.locator('.preview-surface.full').waitFor();
    assert.equal((await page.locator('.preview-content').boundingBox()).height,800);
    await page.locator('[data-file-full]').click();
    await page.locator('.preview-surface:not(.full)').waitFor();
    await page.mouse.click(4,400);
    await page.locator('dialog').waitFor({state:'detached'});
    assert.deepEqual(errors,[]);
    console.log(engine.name(),width,'fixed pager, large targets, idle fade, fullscreen and backdrop passed');
  } finally {await browser.close();}
}
