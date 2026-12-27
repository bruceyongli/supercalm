import { api, escapeHtml } from './common.js';

const esc = v => escapeHtml(String(v ?? ''));
const sum = (rows, key = 'bytes') => rows.reduce((n, r) => n + r[key], 0);
const labels = { cache:'Browser cache only', profile:'Entire test profiles', build:'Build caches', recording:'Test videos & traces' };
const reasons = { recent:'Changed within 24h', protected:'Protected', busy:'In use', unknown:'Usage unknown', changed:'Changed', 'changed-or-partial':'Changed or partially removed' };
const post = (path, body) => api(path, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) });

export function formatDiskBytes(bytes) {
  if (!Number.isFinite(Number(bytes))) return '—';
  const n = Number(bytes);
  for (const [unit, scale] of [['TiB', 1024 ** 4], ['GiB', 1024 ** 3], ['MiB', 1024 ** 2], ['KiB', 1024]])
    if (n >= scale) return `${(n / scale).toFixed(1)} ${unit}`;
  return `${Math.round(n)} B`;
}

const cacheBytes = rows => rows.reduce((n,r) => n + (r.kind === 'build' ? r.bytes : r.cache || 0), 0);
const running = state => ['scanning','cleaning'].includes(state);

function renderFiles(body, data, title, submit) {
  const size = formatDiskBytes;
  const total = Object.values(data.totals).reduce((a,b) => a+b,0);
  const eligible = data.rows.filter(r => !r.reason);
  const kept = data.rows.filter(r => r.reason);
  const groups = Object.keys(labels).map(mode => {
    const rows = eligible.filter(r => mode === 'cache' ? r.cache : r.kind === mode);
    const bytes = sum(rows, mode === 'cache' ? 'cache' : 'bytes');
    return { mode, rows, bytes };
  }).filter(g => g.bytes);
  const protectedBytes = total - sum(eligible);
  const parts = [cacheBytes(eligible), sum(eligible)-cacheBytes(eligible), protectedBytes];
  const names = ['Caches','Needs review','Kept'];
  body.innerHTML = `<div class="scratch-top"><b>${size(total)} in tmp</b><span>${esc(data.device)} · ${size(data.available)} free · ${new Date(data.checked_at).toLocaleTimeString()}</span></div>
    <div class="scratch-bar">${parts.map(n=>`<i style="width:${100*n/(total||1)}%"></i>`).join('')}</div>
    <div class="scratch-legend">${parts.map((n,i)=>`<span>${names[i]} <b>${size(n)}</b></span>`).join('')}</div>
    ${!data.handles ? '<p class="health-info">Open files could not be verified. Cleanup is unavailable.</p>' : ''}
    ${data.errors ? `<p class="health-info">${data.errors} unreadable or changing locations. Totals are incomplete.</p>` : ''}
    <div class="health-meta">Temporary browser profiles · ${data.rows.filter(r=>r.kind==='profile').length} found · ${size(data.totals.profile || 0)} total · ${eligible.filter(r=>r.kind==='profile').length} ready for review</div>
    <details><summary>Largest items in tmp</summary>${data.largest.map(([name,n])=>`<div class="scratch-line"><span>${esc(name)}</span><b>${size(n)}</b></div>`).join('')}</details>
    <details><summary>Why files are kept · ${size(protectedBytes)}</summary>
      ${Object.entries(reasons).map(([key,label]) => {
        const rows = kept.filter(r=>r.reason===key);
        return rows.length ? `<div class="scratch-line"><span>${label} · ${rows.length}</span><b>${size(sum(rows))}</b></div>` : '';
      }).join('')}
      ${[['protected','Managed or marked folders'],['media','Other media'],['other','Unclassified files']].map(([key,label])=>data.totals[key] ? `<div class="scratch-line"><span>${label}</span><b>${size(data.totals[key])}</b></div>`:'').join('')}
      <p class="health-meta">A .aios-keep file protects its folder. Links, Git trees and managed jobs are excluded from this cleanup.</p>
    </details>
    ${groups.length ? `<div class="scratch-picker"><select aria-label="Cleanup category" data-category>${groups.map(g=>`<option value="${g.mode}">${labels[g.mode]} · ${size(g.bytes)}</option>`).join('')}</select></div>
      <div class="health-meta" data-mode-note></div><div class="scratch-picker"><input type="search" data-path-filter placeholder="Filter by path" aria-label="Filter temporary paths"><button data-all>Select all</button></div><div data-candidates></div>
      <div class="scratch-top scratch-footer"><span data-choice></span><button data-review-confirm disabled>Review cleanup</button></div>` : '<p>No eligible temporary files found.</p>'}`;
  if (!groups.length) return;
  const category = body.querySelector('[data-category]'), list = body.querySelector('[data-candidates]');
  const all = body.querySelector('[data-all]'), review = body.querySelector('[data-review-confirm]');
  const filter = body.querySelector('[data-path-filter]');
  let group, field, matches;
  const chosen = new Set();
  function update() {
    review.disabled = !matches.length;
    review.textContent = chosen.size ? 'Review selected' : filter.value ? 'Review matches' : 'Review all';
    all.disabled = !matches.length;
    all.textContent = chosen.size && chosen.size === matches.length ? 'Clear all' : filter.value ? 'Select matches' : 'Select all';
    body.querySelector('[data-choice]').textContent = chosen.size
      ? `${chosen.size} of ${matches.length} selected · ${size(sum([...chosen],field))}`
      : `${matches.length} items · ${size(sum(matches, field))}`;
  }
  function selectGroup() {
    chosen.clear();
    group = groups.find(g => g.mode === category.value);
    field = group.mode === 'cache' ? 'cache' : 'bytes';
    const note = body.querySelector('[data-mode-note]');
    note.classList.toggle('health-info',group.mode === 'profile');
    note.textContent = {
      cache:'Only HTTP, code and graphics caches. Keeps sign-ins, IndexedDB and offline data.',
      profile:'Includes the cache above, test sign-ins, IndexedDB and offline data. Choose only disposable test profiles.',
      build:'Only recognized compiler and build caches. Next builds may take longer.',
      recording:'Only Playwright video.webm and trace.zip in test output directories. Save required evidence first.'
    }[group.mode];
    matches = group.rows.filter(r => r.path.toLowerCase().includes(filter.value.trim().toLowerCase()));
    list.innerHTML = matches.map((r,i)=>`<label class="scratch-line"><input type="checkbox" value="${i}"><span>${esc(r.path)}<small>${new Date(r.newest).toLocaleString()}</small></span><b>${size(r[field])}</b></label>`).join('');
    list.scrollTop = 0;
    update();
  }
  category.onchange = () => { filter.value = ''; selectGroup(); };
  filter.oninput = selectGroup;
  list.onchange = e => {
    const row = matches[Number(e.target.value)];
    if (e.target.checked) chosen.add(row); else chosen.delete(row);
    update();
  };
  all.onclick = () => {
    const check = chosen.size !== matches.length;
    chosen.clear();
    list.querySelectorAll('input').forEach((el,i) => { el.checked = check; if (check) chosen.add(matches[i]); });
    update();
  };
  review.onclick = () => {
    const mode = group.mode;
    const targets = chosen.size ? [...chosen] : matches;
    const selection = targets.map(r=>({ index:r.index, mode }));
    const dialog = document.createElement('dialog');
    dialog.className = 'scratch-confirm scratch-ui';
    dialog.innerHTML = `<h2>Remove ${mode === 'cache' ? 'browser caches' : labels[mode].toLowerCase()}?</h2>
      <div class="storage-path">${esc(title)}</div>
      <p>${targets.length} selected · approximately ${size(sum(targets,field))}. Disk space actually freed may differ.</p>
      <p class="health-meta">${esc(body.querySelector('[data-mode-note]').textContent)} Changed or busy items will be skipped.</p>
      <div class="storage-confirm-paths">${targets.map(r=>`<div class="storage-path">${esc(r.path)} · ${size(r[field])}</div>`).join('')}</div>
      <label><input type="checkbox"> ${mode === 'profile' ? 'I accept permanent loss of the selected profiles and their local data.' : 'I understand this cannot be undone.'}</label>
      <div class="storage-confirm-actions"><button data-dismiss>Cancel</button><button data-remove disabled>Remove selected</button></div>`;
    body.append(dialog);
    const button = dialog.querySelector('[data-remove]');
    dialog.querySelector('input').onchange = e=> { button.disabled = !e.target.checked; };
    dialog.querySelector('[data-dismiss]').onclick = ()=>dialog.close();
    dialog.onclose = e=>e.target.remove();
    button.onclick = () => {
      button.disabled = true;
      dialog.close();
      submit({plan:data.id,selection,confirm:true,includeState:mode==='profile'});
    };
    dialog.showModal();
  };
  selectGroup();
}
function summary(data) {
  if (data.reconnecting) return 'Reconnecting to cleanup…';
  switch (data.state) {
    case 'scanning': return data.quick ? 'Finding unused caches… You can keep working.' : 'Scanning temporary files… You can keep working.';
    case 'cleaning': return data.quick ? 'Clearing unused caches…' : 'Rechecking and removing your selection…';
    case 'ready': {
      if (data.handles === false) return 'Cannot verify open files. Rescan before cleaning.';
      const rows = data.rows.filter(r => !r.reason);
      return formatDiskBytes(cacheBytes(rows)) + ' in caches · ' + formatDiskBytes(sum(rows)) + ' total eligible';
    }
    case 'done': {
      const result = data.removed ? 'Removed ' + data.removed + ' · ' + formatDiskBytes(data.estimated) + ' estimated'
        : data.skipped.length || data.errors ? 'Nothing removed' : 'No unused caches to clear';
      return result + (data.skipped.length ? ' · ' + data.skipped.length + ' skipped' : '')
        + (data.errors ? ' · Scan incomplete' : '') + ' · ' + formatDiskBytes(data.available) + ' free';
    }
    case 'failed': return data.error;
    default: return 'Review files to see sizes or remove entire test profiles.';
  }
}

// A fast A → B → A can remount before the executor acknowledges the first POST.
// Wait for its response before reading status. Never replay a mutation.
const pendingStarts = new Map();
const background = new Map();
function notifyRail(id, state) {
  window.dispatchEvent(new CustomEvent('aios:cleanup-state',{detail:{id,state}}));
}

// Observe only jobs this tab has seen, never poll the entire session list.
// A remounted controller takes over, including during an in-flight read.
function watchInBackground(id, path) {
  const job = { failures:0 };
  background.set(id,job);
  async function poll() {
    await pendingStarts.get(id)?.catch(() => {});
    if (background.get(id) !== job) return;
    let state;
    try {
      state = (await api(path + '?status=1')).state;
      job.failures = 0;
    } catch {
      if (++job.failures < 6 && background.get(id) === job) {
        job.timer = setTimeout(poll,10000);
        return;
      }
    }
    if (background.get(id) !== job) return;
    notifyRail(id,state);
    if (running(state)) job.timer = setTimeout(poll,4000);
    else background.delete(id);
  }
  job.timer = setTimeout(poll,2000);
}

// One controller belongs to exactly one session. Only read requests are polled.
// The executor owns the job after the first click, even if this view unmounts.
function cleanupController(id, title, quick, open, update) {
  const path = 'api/session/' + encodeURIComponent(id) + '/scratch';
  const takeover = background.get(id);
  clearTimeout(takeover?.timer);
  background.delete(id);
  let stopped = false, timer, modal, current, requesting = false;
  function show(data) {
    current = data;
    notifyRail(id,data.state);
    quick.disabled = running(data.state);
    update(data);
    if (!modal) return;
    const body = modal.querySelector('[data-review-body]');
    modal.querySelector('[data-review-scan]').disabled = running(data.state);
    if (data.state === 'ready') {
      renderFiles(body, data, title(), payload => run('cleanup', payload));
    } else {
      body.innerHTML = `<div class="scratch-message" role="status">${esc(summary(data))}</div>`;
      if (data.state === 'done') {
        const delta = data.net;
        if (Number.isFinite(delta)) body.insertAdjacentHTML('beforeend', `<p>Net change in free space ${delta < 0 ? '−' : '+'}${formatDiskBytes(Math.abs(delta))}</p>`);
        if (data.skipped.length) body.insertAdjacentHTML('beforeend', `<details><summary>Skipped or incomplete</summary>${data.skipped.map(r=>`<div class="storage-path">${esc(r.path)} · ${esc(reasons[r.reason] || r.reason)}</div>`).join('')}</details>`);
      }
    }
  }
  async function run(action = '', payload = {}, review = false) {
    if (stopped || requesting) return;
    clearTimeout(timer);
    requesting = true;
    quick.disabled = true;
    if (action) show({state:action === 'cleanup' ? 'cleaning' : 'scanning',quick:action === 'quick'});
    try {
      const response = action ? post(path + '/' + action,payload) : api(path);
      if (action) pendingStarts.set(id,response);
      let data;
      try { data = await response; }
      finally { if (pendingStarts.get(id) === response) pendingStarts.delete(id); }
      if (stopped) return;
      requesting = false;
      if (review && modal && !running(data.state) && data.state !== 'ready')
        return run('scan');
      show(data);
      if (running(data.state)) timer = setTimeout(() => run(), 1800);
    } catch (error) {
      requesting = false;
      if (stopped) return;
      if (!action && running(current?.state) && (!error.status || error.status >= 500)) {
        show({...current, reconnecting:true});
        timer = setTimeout(() => run(), 5000);
      } else show({state:'failed', error:error.message});
    }
  }
  function review(receipt = false) {
    if (modal || stopped) return;
    modal = document.createElement('dialog');
    modal.className = 'scratch-ui scratch-files';
    modal.setAttribute('aria-label','Session temporary files');
    modal.innerHTML = `<div class="scratch-top scratch-heading"><div><b>Temporary files</b><small>${esc(title())}</small></div>
      <button data-review-scan disabled>Rescan</button><button aria-label="Close" data-close-review>×</button></div>
      <div data-review-body>Checking session…</div>`;
    document.body.append(modal);
    modal.querySelector('[data-close-review]').onclick = () => modal.close();
    modal.querySelector('[data-review-scan]').onclick = () => run('scan');
    modal.addEventListener('click', e => {
      if (e.target !== modal) return;
      const r = modal.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) modal.close();
    });
    modal.onclose = () => { modal.remove(); modal = null; };
    modal.showModal();
    if (current && (running(current.state) || receipt && ['done','failed'].includes(current.state))) show(current);
    else if (current?.state === 'ready' && current.expires > Date.now()) show(current);
    else run('',{},true);
  }
  quick.onclick = () => run('quick',{confirm:true});
  open.onclick = () => review();
  async function resume() {
    try {
      if (pendingStarts.has(id)) {
        quick.disabled = true;
        await pendingStarts.get(id).catch(() => {});
        if (stopped || requesting || current) return;
        quick.disabled = false;
      }
      const status = await api(path + '?status=1');
      if (stopped || requesting || current) return; // an explicit action wins
      notifyRail(id,status.state);
      if (running(status.state)) {
        show(status);
        timer = setTimeout(() => run(),1800);
      } else if (status.id && ['done','failed'].includes(status.state)) {
        await run();
      }
    } catch {
      if (!stopped && !current && !requesting && takeover) timer = setTimeout(resume,10000);
    }
  }
  return { refresh: () => run(), resume, review, dispose() {
    stopped = true;
    clearTimeout(timer);
    if (running(current?.state) || pendingStarts.has(id) || (!current && takeover)) watchInBackground(id,path);
    modal?.remove();
    quick.onclick = open.onclick = null;
  }};
}

export function installSessionCleanup(menu, id, signal) {
  const quick = menu.querySelector('[data-quick-clean]'), open = menu.querySelector('[data-review-files]');
  const trigger = document.getElementById('session-more');
  const hint = quick.querySelector('span'), defaultHint = hint.textContent;
  const seenKey = 'aios_cleanup_seen_' + id;
  const title = () => [document.getElementById('session-title-value')?.textContent, id].filter(Boolean).join(' · ');
  const note = document.createElement('div');
  note.className = 'scratch-ui scratch-note';
  note.innerHTML = '<span role="status"></span><button data-note-review>Details</button><button aria-label="Dismiss" data-note-close>×</button>';
  let hide, dismissed = false, last;
  const control = cleanupController(id, title, quick, open, data => {
    const busy = running(data.state);
    const text = summary(data);
    trigger?.toggleAttribute('data-cleaning',busy);
    trigger?.setAttribute('title',busy ? text : 'Session actions');
    hint.textContent = data.reconnecting ? 'Reconnecting…' : busy
      ? data.state === 'scanning' ? 'Scanning in background…' : 'Cleaning in background…'
      : data.state === 'done' ? data.removed ? 'Last cleared · ' + formatDiskBytes(data.estimated) :
        data.errors || data.skipped.length ? 'Last run · Nothing removed' : 'Last run · No unused caches'
      : data.state === 'failed' ? 'Cleanup failed · Try again' : defaultHint;
    hint.title = text;
    if (data.id && ['done','failed'].includes(data.state)) {
      try {
        const key = data.id + ':' + data.state;
        if (sessionStorage.getItem(seenKey) === key) return;
        sessionStorage.setItem(seenKey,key);
      } catch {}
    }
    if (document.querySelector('.scratch-files[open]')) { note.remove(); last = ''; return; }
    if (text === last) return;
    last = text;
    clearTimeout(hide);
    if (!running(data.state)) dismissed = false;
    if (data.state === 'ready' || data.state === 'idle' || dismissed) {
      note.remove();
      return;
    }
    note.querySelector('span').textContent = text;
    note.toggleAttribute('data-busy', running(data.state));
    if (!note.isConnected) document.body.append(note);
    if (!running(data.state)) hide = setTimeout(() => note.remove(), 9000);
  });
  quick.addEventListener('click', () => { dismissed = false; last = ''; }, {capture:true, signal});
  note.querySelector('[data-note-close]').onclick = () => { dismissed = true; note.remove(); };
  note.querySelector('[data-note-review]').onclick = () => { note.remove(); control.review(true); };
  signal.addEventListener('abort', () => { control.dispose(); clearTimeout(hide); note.remove(); }, {once:true});
  void control.resume();
}

export function mountScratchReview(host) {
  const requested = new URLSearchParams(location.search).get('scratch');
  host.innerHTML = `<section class="scratch-ui scratch-review">
    <div class="scratch-top"><b>Session cleanup</b><label data-policy><input type="checkbox" disabled> Auto-clean after 72h</label></div>
    <div class="scratch-picker"><input type="search" data-session-filter placeholder="Find a project or session" aria-label="Find a device, project or session" disabled>
      <select aria-label="Session to inspect" disabled><option>Loading sessions…</option></select></div>
    <div class="scratch-buttons"><button data-quick-clean disabled>Clear caches</button><button data-review-files disabled>Review files</button></div>
    <div class="scratch-help">Clears browser and build caches unused for 24h. Keeps test data, recordings and saved files.</div>
    <div data-review-body role="status"></div></section>`;
  const picker = host.querySelector('select'), search = host.querySelector('[data-session-filter]');
  const status = host.querySelector('[data-review-body]'), auto = host.querySelector('[data-policy] input');
  const quick = host.querySelector('[data-quick-clean]'), open = host.querySelector('[data-review-files]');
  let stopped = false, timer, control, saving = false;
  function select() {
    clearTimeout(timer);
    control?.dispose();
    saving = false;
    auto.checked = false;
    auto.disabled = quick.disabled = open.disabled = true;
    if (!picker.value) { status.textContent = 'No matching sessions.'; return; }
    status.textContent = 'Checking session…';
    const target = picker.value;
    const title = picker.selectedOptions[0].textContent;
    control = cleanupController(target, () => title, quick, open, data => {
      status.textContent = summary(data);
      status.title = status.textContent;
      open.disabled = false;
      if (data.auto && !saving) {
        auto.disabled = false;
        auto.checked = data.auto.enabled;
        auto.title = data.auto.last ? 'Last run · ' + formatDiskBytes(data.auto.last.estimated) + ' estimated' : 'Browser caches only, while waiting';
      }
    });
    control.refresh();
  }
  auto.onchange = async () => {
    const enabled = auto.checked, target = control;
    if (enabled && !window.confirm('Automatically remove unused browser caches after 72 hours while this session is waiting?\n' + picker.selectedOptions[0].textContent)) {
      auto.checked = false;
      return;
    }
    saving = auto.disabled = true;
    try {
      const result = await post('api/session/' + encodeURIComponent(picker.value) + '/scratch/cache-policy', { enabled, confirm:true });
      if (!stopped && target === control) auto.checked = result.enabled;
    } catch (error) {
      if (!stopped && target === control) { auto.checked = !enabled; status.textContent = error.message; }
    } finally { if (!stopped && target === control) saving = auto.disabled = false; }
  };
  picker.onchange = select;
  api('api/product/storage/scratch').then(({ sessions }) => {
    if (stopped) return;
    function options(matches, previous) {
      picker.innerHTML = matches.map(s=>`<option value="${esc(s.id)}">${esc(s.device)} · ${esc(s.project)} / ${esc(s.title)} · ${esc(s.id)}</option>`).join('');
      if (matches.some(s=>s.id===previous)) picker.value = previous;
      picker.disabled = !matches.length;
    }
    search.disabled = false;
    search.oninput = () => {
      control?.dispose();
      clearTimeout(timer);
      auto.disabled = quick.disabled = open.disabled = true;
      control = null;
      const query = search.value.trim().toLowerCase();
      options(sessions.filter(s=>[s.device,s.project,s.title,s.id].join(' ').toLowerCase().includes(query)),picker.value);
      timer = setTimeout(select,200);
    };
    options(sessions,requested);
    if (requested && picker.value !== requested) picker.selectedIndex = -1;
    select();
  }).catch(e => { if (!stopped) status.textContent = 'Session list unavailable. ' + e.message; });
  return () => { stopped = true; clearTimeout(timer); control?.dispose(); };
}
