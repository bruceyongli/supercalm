import { readFileSync } from 'node:fs';

// Use prepared audio in a real assistant dialog. Only hardware and the
// network are simulated. Requests go to a local Playwright route.
export async function updateFixture(page, respond) {
  page.setDefaultTimeout(8500);
  await page.route('https://voice.test/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname.slice(1);
    if (!path) return route.fulfill({contentType:'text/html',body:'<link rel="stylesheet" href="styles.css"><button id="open">Answer</button>'});
    if (path.startsWith('api/')) {
      const json = data => route.fulfill({json:data});
      const method = path.split('/').pop();
      if (method === 'threads') return json({threads:['first','second'].map(id=>({id,title:id,project:'Review'})),
        agenda:[{sessionId:'first'},{sessionId:'second'}]});
      const result = await respond(method, request.postData() ? request.postDataJSON() : {});
      return route.fulfill(result || {json:{}});
    }
    if (!/^[\w./-]+\.(?:m?js|css)$/.test(path) || path.includes('..')) return route.abort();
    let body = readFileSync(new URL('../../web/' + path, import.meta.url), 'utf8');
    if (path === 'omni-input.js') body = 'export async function listenOmni(opts) { return new Promise(resolve => { window.say=async text=>{await opts.beforeRecognition(); opts.onPartial(text); resolve({text})} }) }';
    return route.fulfill({body,contentType:path.endsWith('.css')?'text/css':'text/javascript'});
  });
  await page.goto('https://voice.test/');
  await page.evaluate(async () => {
    window.ended = [];
    window.addEventListener('aios:voice-mode-end', e => window.ended.push(e.detail.reason));
    window.Audio = class {
      play() {
        if (this.src.startsWith('blob:')) { window.plays = (window.plays || 0) + 1; window.clip = this; }
        this.onplaying?.(); return Promise.resolve();
      }
      pause() { this.onpause?.(); }
    };
    const voice = window.voice = await import('./voicemode.js');
    document.querySelector('#open').onclick = () => {
      window.update = voice.startVoiceMode({focusSessionId:'first', preparedUpdate:{preparationId:'ready', audioBlob:new Blob(['fixture'])}});
    };
  });
}
