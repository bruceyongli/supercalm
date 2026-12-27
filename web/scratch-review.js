import { api, escapeHtml } from './common.js';

const esc = v => escapeHtml(String(v ?? ''));
const sum = (rows, key = 'bytes') => rows.reduce((n, r) => n + r[key], 0);
const labels = { cache:'Browser cache only', profile:'Entire test profiles', build:'Build caches', recording:'Test videos & traces' };
const reasons = { recent:'Changed within 24h', protected:'Protected', busy:'In use', unknown:'Usage unknown', changed:'Changed', 'changed-or-partial':'Changed or partially removed' };
const post = (path, body) => api(path, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) });

export function mountScratchReview(host, size) {
  const requested = new URLSearchParams(location.search).get('scratch');
  host.innerHTML = `<section class="scratch-review">
    <div class="scratch-top"><h3>Session scratch</h3><span>All devices</span></div>
    <div class="health-meta">Review temporary files while a session runs. Project source, saved outputs and uploads stay outside this scan.</div>
    <input type="search" data-session-filter placeholder="Find a device, project or session" aria-label="Find a device, project or session" hidden>
    <div class="scratch-picker"><select aria-label="Session to inspect" disabled><option>Loading sessions…</option></select>
    <button data-review-scan disabled>Analyze</button></div>
    <div data-policy hidden><label><input type="checkbox"> Auto-clean browser caches after 72 hours</label>
    <div class="health-meta">Only for this session on this device, while waiting. Preserves browser data, builds and recordings. <span></span></div></div>
    <div data-review-body aria-live="polite"></div>
    </section>`;
  const picker = host.querySelector('select'), scan = host.querySelector('[data-review-scan]');
  const body = host.querySelector('[data-review-body]');
  const policy = host.querySelector('[data-policy]'), auto = policy.querySelector('input');
  auto.onchange = async () => {
    const enabled = auto.checked, token = generation;
    if (enabled && !window.confirm('Enable automatic cache removal for ' + picker.selectedOptions[0].textContent +
        '? Only HTTP, code and GPU caches of temporary test profiles unchanged for 72 hours will be removed.')) {
      auto.checked = false;
      return;
    }
    auto.disabled = true;
    try {
      const result = await post('api/session/' + encodeURIComponent(picker.value) + '/scratch/cache-policy', { enabled, confirm:true });
      if (!stopped && token === generation) showPolicy(result);
    } catch (error) {
      if (stopped || token !== generation) return;
      auto.checked = !enabled;
      auto.disabled = false;
      policy.querySelector('span').textContent = error.message;
    }
  };
  function showPolicy(setting) {
    policy.hidden = !setting;
    if (!setting) return;
    auto.disabled = false;
    auto.checked = setting.enabled;
    policy.querySelector('span').textContent = setting.last
      ? 'Last check ' + new Date(setting.last.at).toLocaleString() + ' · ' + size(setting.last.estimated) + ' removed (estimated).' : '';
  }
  let stopped = false, generation = 0, timer, dialog;
  function showError(error) {
    body.textContent = error.message;
    picker.disabled = scan.disabled = false;
  }
  async function load(action = '', payload = {}) {
    const token = ++generation;
    clearTimeout(timer);
    const path = 'api/session/' + encodeURIComponent(picker.value) + '/scratch';
    scan.disabled = true; policy.hidden = true;
    if (action) body.textContent = action === 'scan' ? 'Starting inspection…' : 'Rechecking selected files…';
    try {
      const data = await (action ? post(path + '/' + action, payload) : api(path));
      if (stopped || token !== generation) return;
      showPolicy(data.auto);
      if (['cleaning','scanning'].includes(data.state)) {
        body.textContent = data.state === 'scanning' ? 'Measuring temporary files on the device… You can leave this page.' : 'Checking open files and removing unchanged selections…';
        timer = setTimeout(() => load(), 2000);
        return;
      }
      scan.disabled = false;
      if (data.state === 'ready') return render(data);
      if (data.state === 'done') {
        const delta = data.net == null ? '' : ` · Net free space ${data.net < 0 ? '−' : '+'}${size(Math.abs(data.net))}`;
        body.innerHTML = `<p>Removed ${data.removed} · ${size(data.estimated)} estimated${delta} · ${size(data.available)} available</p>` +
          (data.skipped.length ? `<details><summary>${data.skipped.length} skipped or incomplete</summary>${data.skipped.map(r => `<div class="storage-path">${esc(r.path)} · ${esc(reasons[r.reason] || r.reason)}</div>`).join('')}</details>` : '');
        return;
      }
      body.textContent = data.error || 'Analysis is read-only. Managed jobs keep their own retention rules.';
    } catch (error) { if (!stopped && token === generation) showError(error); }
  }

  function render(data) {
    const total = Object.values(data.totals).reduce((a,b) => a+b,0);
    const eligible = data.rows.filter(r => !r.reason);
    const kept = data.rows.filter(r => r.reason);
    const groups = Object.keys(labels).map(mode => {
      const rows = eligible.filter(r => mode === 'cache' ? r.cache : r.kind === mode);
      const bytes = sum(rows, mode === 'cache' ? 'cache' : 'bytes');
      return { mode, rows, bytes };
    }).filter(g => g.bytes);
    const protectedBytes = total - sum(eligible);
    const parts = [sum(eligible,'cache'), sum(eligible)-sum(eligible,'cache'), protectedBytes];
    const names = ['Browser cache','Other reviewable files','Kept'];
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
      ${groups.length ? `<div class="scratch-picker"><select aria-label="Cleanup category" data-category>${groups.map(g=>`<option value="${g.mode}">${labels[g.mode]} · ${size(g.bytes)}</option>`).join('')}</select><button data-all>Select all</button></div>
        <div class="health-meta" data-mode-note></div><input type="search" data-path-filter placeholder="Filter by folder or file name" aria-label="Filter temporary paths"><div data-candidates></div>
        <div class="scratch-top"><span data-choice></span><button data-review-confirm disabled>Review cleanup</button></div>` : '<p>No eligible temporary files found.</p>'}`;
    if (!groups.length) return;
    const category = body.querySelector('[data-category]'), list = body.querySelector('[data-candidates]');
    const all = body.querySelector('[data-all]'), review = body.querySelector('[data-review-confirm]');
    const filter = body.querySelector('[data-path-filter]');
    let group, field, matches;
    const chosen = new Set();
    function update() {
      review.disabled = !chosen.size;
      all.disabled = !matches.length;
      all.textContent = chosen.size && chosen.size === matches.length ? 'Clear all' : filter.value ? 'Select matches' : 'Select all';
      body.querySelector('[data-choice]').textContent = `${chosen.size} of ${matches.length} selected · ${size(sum([...chosen],field))}`;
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
      const selection = [...chosen].map(r=>({ index:r.index, mode }));
      dialog = document.createElement('dialog');
      dialog.className = 'storage-confirm';
      dialog.innerHTML = `<h2>Remove ${labels[mode].toLowerCase()}?</h2>
        <div class="storage-path">${esc(picker.selectedOptions[0].textContent)}</div>
        <p>${chosen.size} selected · approximately ${size(sum([...chosen],field))}. Disk space actually freed may differ.</p>
        <p class="health-meta">${esc(body.querySelector('[data-mode-note]').textContent)} Changed or busy items will be skipped.</p>
        <div class="storage-confirm-paths">${[...chosen].map(r=>`<div class="storage-path">${esc(r.path)} · ${size(r[field])}</div>`).join('')}</div>
        <label><input type="checkbox"> ${mode === 'profile' ? 'I accept permanent loss of the selected profiles and their local data.' : 'I understand this cannot be undone.'}</label>
        <div class="storage-confirm-actions"><button data-dismiss>Cancel</button><button data-remove disabled>Remove selected</button></div>`;
      document.body.append(dialog);
      const button = dialog.querySelector('[data-remove]');
      dialog.querySelector('input').onchange = e=> { button.disabled = !e.target.checked; };
      dialog.querySelector('[data-dismiss]').onclick = ()=>dialog.close();
      dialog.onclose = e=>e.target.remove();
      button.onclick = () => {
        button.disabled = true;
        dialog.close();
        load('cleanup',{plan:data.id,selection,confirm:true,includeState:mode==='profile'});
      };
      dialog.showModal();
    };
    selectGroup();
  }
  scan.onclick = () => load('scan');
  picker.onchange = () => { body.textContent = ''; load(); };
  api('api/product/storage/scratch').then(({ sessions }) => {
    if (stopped) return;
    const search = host.querySelector('[data-session-filter]');
    search.hidden = sessions.length < 6;
    function options(rows) {
      picker.innerHTML = rows.map(s=>`<option value="${esc(s.id)}">${esc(s.device)} · ${esc(s.project)} / ${esc(s.title)} · ${esc(s.status)} · ${esc(s.id)}</option>`).join('');
    }
    search.oninput = () => {
      clearTimeout(timer);
      generation++;
      const query = search.value.trim().toLowerCase();
      const matches = sessions.filter(s=>[s.device,s.project,s.title,s.id].join(' ').toLowerCase().includes(query));
      const previous = picker.value;
      options(matches);
      if (matches.some(s=>s.id===previous)) picker.value = previous;
      picker.disabled = !matches.length;
      scan.disabled = policy.hidden = true;
      body.textContent = matches.length ? '' : 'No matching sessions.';
      if (matches.length) timer = setTimeout(()=>load(),250);
    };
    options(sessions);
    if (!sessions.length) { body.textContent = 'No sessions available.'; return; }
    picker.disabled = false;
    if (sessions.some(s=>s.id===requested)) {
      picker.value = requested;
      host.scrollIntoView({block:'start'});
    }
    load();
  }).catch(e => { if (!stopped) body.textContent = 'Session list unavailable. ' + e.message; });
  return () => { stopped = true; clearTimeout(timer); dialog?.remove(); };
}
