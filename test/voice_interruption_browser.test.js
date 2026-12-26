import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { updateFixture } from './fixtures/voice_update.mjs';

const browser = await chromium.launch();
try {
  for (const [say, question] of [
    ['AIOS 的语音输入已经更新。', '等一下，为什么以前不支持中文？'],
    ['Voice Assistant report quality.', 'Wait, what actually caused the problem?'],
  ]) {
    const page = await browser.newPage(), turns = [];
    await updateFixture(page, (method, body) => {
      if (method === 'start') return {json:{voiceId:'voice', confirmationRequired:true, streamInput:true,
        preparationId:'ready', say, current:{reportId:1}}};
      if (method === 'converse') { turns.push(body); return {status:503, json:{error:'Offline'}}; }
    });
    await page.click('#open');
    await page.waitForFunction(() => window.say && window.clip);
    assert.equal(await page.locator('[data-start]').innerText(), 'Interrupt');
    await page.evaluate(text => window.say(text), say);
    await page.waitForFunction(() => document.querySelector('.va[data-phase=speaking]'));
    assert.equal(turns.length, 0, 'speaker echo never becomes a question');
    await page.evaluate(text => window.say(text), say + ' ' + question);
    await page.locator('.va[data-phase=error]').waitFor();
    assert.deepEqual(turns.map(turn => turn.userText), [question]);
    assert.equal(turns[0].voiceId, 'voice');
    assert.equal(await page.evaluate(() => window.plays), 1);
    assert.match(await page.locator('.va-feed').innerText(), /Interrupted/);
    await page.click('[data-close]');
    await page.evaluate(() => window.update);
    await page.close();
  }
} finally { await browser.close(); }
console.log('voice_interruption_browser.test ok');
