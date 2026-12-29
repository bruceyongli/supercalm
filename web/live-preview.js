const query = new URLSearchParams(location.search);
const sid = query.get('session') || '', id = query.get('id') || '';
const find = selector => document.querySelector(selector);
const status = find('#status'), screen = find('main'), img = find('img'), message = find('section');
const retry = find('#retry'), size = find('#size'), full = find('#full');
let current, app, loading;
size.onclick = () => {
  size.textContent = screen.classList.toggle('actual') ? 'Fit to window' : 'Actual size';
};
full.onclick = async () => {
  try { await screen.requestFullscreen(); }
  catch { if (current && (app || !img.hidden)) screen.classList.add('expanded'); }
};
function collapse() {
  screen.classList.remove('expanded');
  if (document.fullscreenElement === screen) document.exitFullscreen().catch(() => {});
}
find('#exit').onclick = collapse;
document.addEventListener('keydown', event => { if (event.key === 'Escape') collapse(); });

function stop(label, reason, canRetry = true) {
  clearTimeout(loading);
  current?.abort();
  current = null;
  status.classList.remove('live');
  status.textContent = label;
  app?.remove();
  app = null;
  document.body.classList.remove('interactive');
  find('small').textContent = '';
  collapse();
  img.hidden = size.hidden = full.hidden = true;
  img.removeAttribute('src');
  message.hidden = false;
  find('p').textContent = reason;
  retry.hidden = !canRetry;
}

window.addEventListener('message', event => {
  if (!app || event.source !== app.contentWindow || event.origin !== 'null' || event.data !== 'supercalm:app-ready') return;
  clearTimeout(loading);
  message.hidden = true;
  full.hidden = false;
  status.textContent = 'Live';
  status.classList.add('live');
});

function openApp(path, scope) {
  if (app || !/^[a-f0-9]{48}$/.test(scope) || typeof path !== 'string' || !/^\/(?!\/)/.test(path)) throw Error();
  const base = new URL('api/live-preview/' + sid + '/' + id + '/app/' + scope + '/', document.baseURI);
  const target = new URL(path.slice(1), base);
  if (!target.href.startsWith(base.href)) throw Error();
  app = document.createElement('iframe');
  app.title = 'Interactive session app';
  app.setAttribute('sandbox', 'allow-scripts');
  app.referrerPolicy = 'no-referrer';
  app.src = target.href;
  document.body.classList.add('interactive');
  find('small').textContent = 'Interactive';
  status.textContent = 'Loading';
  find('p').textContent = 'Opening the app…';
  const failed = () => stop('Unavailable', 'The app did not open. Check that its server is running and reconnect.');
  loading = setTimeout(failed, 65000);
  app.addEventListener('load', () => {
    if (app && !message.hidden) {
      clearTimeout(loading);
      loading = setTimeout(failed, 1500);
    }
  }, {once:true});
  screen.prepend(app);
}

async function connect() {
  if (current || document.hidden) return;
  if (window.top !== window || !/^s_[\w-]+$/.test(sid) || !/^[a-f0-9]{12}$/.test(id))
    return stop('Unavailable', 'Open the complete preview link in a new tab.', false);
  stop('Connecting', 'Connecting to the session…', false);
  const controller = current = new AbortController();
  const { signal } = controller;
  let deadline;
  const arm = () => {
    clearTimeout(deadline);
    deadline = setTimeout(() => !signal.aborted && stop('Disconnected', 'The session stopped sending updates.'), 20000);
  };
  arm();
  try {
    const response = await fetch('api/live-preview/' + sid + '/' + id, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AIOS-Preview': '1' },
      signal, cache: 'no-store', redirect: 'error',
    });
    if (signal.aborted) return;
    if (response.status === 403) return stop('Private', 'Open this link through SuperCalm with the operator account.');
    if (response.status === 404) return stop('Ended', 'This preview has ended or is unavailable. Ask the session for a new link.');
    if (!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream')) throw Error();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (signal.aborted) return;
      if (done) return stop('Ended', 'The session stopped sharing this preview.');
      const events = (pending + decoder.decode(value, {stream:true})).split('\n\n');
      pending = events.pop();
      if (pending.length > 2800000) throw Error();
      for (const event of events) {
        if (!event.startsWith('data: ') || event.length > 2800000) throw Error();
        const data = event.slice(6);
        if (data === '=' && (app || !img.hidden)) { arm(); continue; }
        if (data.startsWith('{') && img.hidden && !app) {
          openApp(JSON.parse(data).app, response.headers.get('x-aios-preview-scope'));
          arm();
          continue;
        }
        if (app) throw Error();
        if (!/^\/9j\/[a-zA-Z0-9+/]*={0,2}$/.test(data)) throw Error();
        const next = new Image();
        next.src = 'data:image/jpeg;base64,' + data;
        await next.decode();
        if (signal.aborted) return;
        img.src = next.src;
        find('small').textContent = 'View only';
        img.hidden = size.hidden = false;
        message.hidden = true;
        full.hidden = false;
        status.textContent = 'Live';
        status.classList.add('live');
        arm();
      }
    }
  } catch {
    if (!signal.aborted) stop('Disconnected', 'Could not reach the live preview. Check the connection and retry.');
  } finally { clearTimeout(deadline); }
}

retry.onclick = connect;
const pause = () => stop('Paused', 'Preview paused while this tab is hidden.', false);
// Keep app navigation, search and replay position across tab switches.
document.addEventListener('visibilitychange', () => { if (!app) document.hidden ? pause() : connect(); });
window.addEventListener('pagehide', pause);
window.addEventListener('pageshow', event => { if (event.persisted) connect(); });
connect();
