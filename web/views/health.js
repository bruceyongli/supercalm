import { api, escapeHtml } from '../common.js';
import { mountHealthStorage } from '../health-storage.js';
import { mountHealthResources } from '../health-resources.js';
import { systemPanels } from '../system-panels.js';

const esc = value => escapeHtml(String(value ?? ''));
let dispose;

function age(seconds) {
  if (seconds < 60) return Math.floor(seconds) + 's';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h';
  return Math.floor(seconds / 86400) + 'd';
}

function renderAuth(auth, error) {
  if (!auth) return `<p class="health-warn">${esc(error || 'Sign-in status unavailable')}</p>`;
  return [
    `<div class="health-row"><span>Mode</span><b>${esc(auth.mode)}${auth.proxyUp ? ' · proxy up' : ''}</b></div>`,
    ...(auth.providers || []).map(p => {
      const ok = p.loggedIn || (p.id === 'antigravity' && (p.proxyLoggedIn || p.cliLoggedIn));
      return `<div class="health-row"><span>${esc(p.label || p.id)}</span><span class="${ok ? 'health-ok' : 'health-warn'}">${ok ? 'Signed in' : 'Missing'}${p.expiresInSec ? ' · ' + age(p.expiresInSec) + ' left' : ''}</span></div>`;
    }),
  ].join('');
}

export function init(host) {
  host.innerHTML = `<div class="sys health-wrap">
    <div class="sys-top">
      <div class="sys-heading"><h1>Health</h1><span id="health-pill" role="status">Checking…</span>
        <button type="button" data-health-refresh>Refresh</button></div>
      <nav class="sys-nav" aria-label="Health section"></nav>
    </div>
    <section id="health-root" data-panel="Overview">
      <div data-notices></div>
      <div class="health-grid" data-stats>Loading health…</div>
      <div class="health-columns">
        <section class="health-section"><div class="sys-line"><h2>Host resources</h2><a href="#health-resources">Sessions →</a></div>
          <div data-host-summary>Measuring resources…</div>
        </section>
        <section class="health-section"><div class="sys-line"><h2>Authentication</h2><a href="settings#st-agents">Sign-in →</a></div><div data-auth></div></section>
      </div>
    </section>
    <section id="health-resources" data-panel="Resources"></section>
    <section id="health-storage" data-panel="Storage &amp; cleanup"></section>
    <section id="health-graphs" data-panel="Project graphs">
      <div class="sys-line"><h2>Project graphs</h2><input type="search" placeholder="Find a project" aria-label="Find a project" data-graph-search>
        <label><input type="checkbox" data-stale> Stale only</label></div>
      <div data-graphs></div>
    </section>
    <div role="status" data-health-note></div>
  </div>`;
  const page = host.querySelector('.health-wrap');
  const $ = selector => page.querySelector(selector);
  const pill = $('#health-pill'), refresh = $('[data-health-refresh]');
  const query = $('[data-graph-search]'), stale = $('[data-stale]');
  let graphs = [], stopped = false, working = false, stopStorage, active;
  function renderGraphs() {
    const term = query.value.trim().toLowerCase();
    const rows = graphs.filter(g => (!stale.checked || g.stale) &&
      (g.name + ' ' + g.path).toLowerCase().includes(term)).sort((a,b) => Number(!!b.stale) - Number(!!a.stale));
    $('[data-graphs]').innerHTML = rows.length ? `<div class="sys-table"><table class="health-table">
      <thead><tr><th>Project</th><th>Status</th><th>Freshness</th><th>Indexed</th></tr></thead>
      <tbody>${rows.map(g => `<tr><td><a href="projects?project=${encodeURIComponent(g.project_id)}">${esc(g.name)}</a>
        <details><summary class="health-meta">Path &amp; counts</summary><div class="health-meta">${esc(g.path)}<br>
        ${Object.entries(g.counts || {}).map(([k,v]) => esc(k) + ' ' + esc(v)).join(' · ')}</div></details></td>
        <td class="${g.ok ? 'health-ok' : 'health-warn'}">${esc(g.status)}</td>
        <td class="${g.stale ? 'health-info' : 'health-ok'}">${g.stale ? esc(g.stale_reasons?.join(', ') || 'Stale') : g.ok ? 'Fresh' : '—'}</td>
        <td>${g.indexed_at ? age((Date.now()-g.indexed_at)/1000) + ' ago' : 'Never'}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="empty">No matching projects.</p>';
  }
  query.oninput = stale.onchange = renderGraphs;

  let health, pressure;
  function showStatus() {
    if (!health) return;
    const issues = health.issues || [];
    const warn = !health.auth || pressure === 'critical' || issues.some(i => i.severity === 'warn');
    const notice = issues.length || pressure === 'warning';
    pill.className = warn ? 'health-warn' : notice ? 'health-info' : 'health-ok';
    pill.textContent = !health.auth ? 'Auth unavailable' : warn ? 'Needs attention' : notice ? 'Notice' : 'Healthy';
  }

  function render(h) {
    const issues = h.issues || [], s = h.sessions || {};
    health = h;
    showStatus();
    const next = h.graphs || [];
    if (JSON.stringify(graphs) !== JSON.stringify(next) || !$('[data-graphs]').childElementCount) {
      graphs = next;
      renderGraphs();
    }
    const staleCount = graphs.filter(g => g.stale && g.project_id).length;
    $('[data-notices]').innerHTML = issues.map(i => `<div class="health-notice ${i.severity === 'warn' ? 'warn' : ''}">
      <b>${esc(i.area)}</b><span>${esc(i.message)}</span></div>`).join('') +
      (staleCount ? `<div class="sys-line graph-repair"><a href="#health-graphs">${staleCount} stale graph${staleCount > 1 ? 's' : ''} →</a><button data-reindex>Re-index stale graphs</button></div>` : '');
    $('[data-stats]').innerHTML = `
      <a href="#health-resources"><span>Live sessions</span><strong>${esc(s.live || 0)}</strong><small>${esc(s.working || 0)} working · ${esc(s.waiting || 0)} waiting · ${esc(s.exited || 0)} exited</small></a>
      <a href="#health-graphs"><span>Projects</span><strong>${esc(h.projects?.total || 0)}</strong><small>${graphs.filter(g => g.ok).length} graphs ready</small></a>
      <div><span>Version</span><strong>${esc(h.version)}</strong><small>Uptime ${age(h.uptime_sec || 0)}</small></div>`;
    $('[data-auth]').innerHTML = renderAuth(h.auth, h.auth_error);
  }

  async function load(force = false) {
    if (stopped || working) return;
    refresh.disabled = true;
    working = true;
    try {
      const data = await api('api/product/health' + (force ? '?fresh=1' : ''));
      if (stopped) return;
      render(data);
      $('[data-health-note]').textContent = '';
    } catch (e) {
      health = null;
      pill.textContent = 'Unavailable';
      pill.className = 'health-warn';
      $('[data-health-note]').textContent = 'Health check failed. ' + e.message;
    } finally { working = false; refresh.disabled = false; }
  }

  $('[data-notices]').onclick = async e => {
    const btn = e.target.closest('[data-reindex]');
    if (!btn || working) return;
    working = true;
    refresh.disabled = btn.disabled = true;
    btn.textContent = 'Re-indexing…';
    const results = await Promise.allSettled(graphs.filter(g => g.stale && g.project_id).map(g =>
      api('api/project/' + encodeURIComponent(g.project_id) + '/graph/rebuild', { method:'POST' })));
    working = false;
    await load(true);
    if (results.some(r => r.status === 'rejected')) $('[data-health-note]').textContent = 'Some graphs could not be rebuilt. Check Project graphs.';
  };
  refresh.onclick = () => {
    load(true);
    if (active.id === 'health-root') $('[data-resource-refresh]').click();
  };
  const stopResources = mountHealthResources($('#health-resources'), $('[data-host-summary]'), level => {
    pressure = level;
    showStatus();
  });
  systemPanels(page, {
    initial: new URLSearchParams(location.search).has('scratch') ? 'health-storage' : '',
    onSelect(panel) {
      active = panel;
      refresh.hidden = ['health-storage','health-resources'].includes(panel.id);
      if (panel.id === 'health-storage' && !stopStorage) stopStorage = mountHealthStorage(panel);
    },
  });
  load();
  const timer = setInterval(() => { if (!document.hidden) load(); }, 30000);
  dispose = () => { stopped = true; clearInterval(timer); stopResources(); stopStorage?.(); };
}

export function teardown() { dispose?.(); dispose = null; }
