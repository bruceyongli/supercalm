import { api, escapeHtml as esc, fmtAgo } from '../common.js';

let host = null;
let offset = 0, request = 0;
let searchTimer = null;
let viewGeneration = 0;
let viewAbortController = null;
const $ = (s) => host?.querySelector(s);
const localToMs = (v) => (v ? new Date(v).getTime() : 0);
const SELECTS = ['rc-project', 'rc-session', 'rc-tool', 'rc-model', 'rc-source', 'rc-dir'];

function queryString() {
  if (!host || !$('#rc-project')) return null;
  const p = new URLSearchParams();
  const set = (k, v) => { if (v) p.set(k, v); };
  set('project', $('#rc-project').value);
  set('session', $('#rc-session').value);
  set('tool', $('#rc-tool').value);
  set('model', $('#rc-model').value);
  set('source', $('#rc-source').value);
  set('direction', $('#rc-dir').value);
  const since = localToMs($('#rc-since').value); if (since) p.set('since', String(since));
  const until = localToMs($('#rc-until').value); if (until) p.set('until', String(until));
  set('q', $('#rc-q').value.trim());
  p.set('limit', '40');
  p.set('offset', String(offset));
  return p.toString();
}

async function load(append = false, token = viewGeneration, signal = viewAbortController?.signal) {
  const qs = queryString();
  if (qs == null) return;
  const seq = ++request;
  const more = $('#rc-more'), status = $('#rc-count');
  more.disabled = true;
  status.textContent = 'Searching…';
  let r;
  try { r = await api('api/records?' + qs, { signal }); }
  catch (e) {
    if (signal.aborted || seq !== request) return;
    if (append) offset -= 40;
    else $('#rc-list').replaceChildren();
    more.disabled = false;
    more.hidden = !append;
    status.textContent = 'Search failed. ' + e.message;
    return;
  }
  if (!host || token !== viewGeneration || seq !== request) return;
  const cards = (r.records || []).map((x) => `
    <div class="rc-card" data-rc-card>
      <div class="rc-top">
        <b>${esc(x.tool || '')}</b>
        ${x.model ? `<span class="sys-chip">${esc(x.model)}</span>` : ''}
        <span>${esc(x.direction === 'in' ? '→ to agent' : '← from agent')}</span>
        <span>${esc(x.project || '')}</span>
        <a href="session?id=${esc(x.session_id)}">${esc((x.session_id || '').slice(0, 13))}</a>
        <span style="margin-left:auto">${fmtAgo(x.ts)} ago</span>
      </div>
      <div class="rc-text">${esc(x.text || '')}</div>
      ${x.text?.length > 500 ? '<button data-rc-expand aria-expanded="false">Read more</button>' : ''}
    </div>`).join('');
  const list = $('#rc-list');
  if (!list) return;
  if (append) list.insertAdjacentHTML('beforeend', cards);
  else list.innerHTML = cards || '<div class="dk-allclear">No records match.</div>';
  more.disabled = false;
  more.hidden = (r.records || []).length !== 40;
  status.textContent = list.childElementCount && (append || r.records?.length) ? list.childElementCount + ' shown' : '';

}

async function populate(token, signal) {
  try {
    const st = await api('api/state', { signal });
    if (!host || token !== viewGeneration) return;
    const fill = (sel, items) => {
      const el = $(sel);
      if (!el) return;
      for (const it of items) {
        const o = document.createElement('option');
        o.value = it.value;
        o.textContent = it.label;
        el.appendChild(o);
      }
    };
    fill('#rc-project', (st.projects || []).map((p) => ({ value: p.id, label: p.name })));
    fill('#rc-session', (st.sessions || []).map((s) => ({ value: s.id, label: `${s.project ? s.project.name : 'adhoc'} · ${s.tool} · ${s.id.slice(0, 8)}` })));
    fill('#rc-tool', [...new Set((st.sessions || []).map((s) => s.tool))].filter(Boolean).map((t) => ({ value: t, label: t })));
    fill('#rc-model', [...new Set((st.sessions || []).map((s) => s.model))].filter(Boolean).map((m) => ({ value: m, label: m })));
    fill('#rc-source', ['text', 'voice', 'detect', 'extracted', 'hook'].map((s) => ({ value: s, label: s })));
  } catch {}
}

export function init(el) {
  host = el;
  const token = ++viewGeneration;
  try { viewAbortController?.abort(); } catch {}
  viewAbortController = new AbortController();
  const signal = viewAbortController.signal;
  offset = 0;
  host.innerHTML = `
    <div class="sys rc-wrap" data-rc>
      <div class="sys-top"><div class="sys-heading"><h1>Records</h1>
        <span id="rc-count" role="status"></span><button id="rc-export" title="Up to 2,000 matching messages">Export JSON</button>
      </div></div>
      <div class="rc-filter" data-rc-filter>
        <div class="filter-main">
          <input type="search" id="rc-q" aria-label="Search messages" placeholder="Search messages">
          <select id="rc-project" aria-label="Project"><option value="">All projects</option></select>
          <select id="rc-dir" aria-label="Direction"><option value="">All messages</option><option value="in">To agent</option><option value="out">From agent</option></select>
          <button id="rc-clear">Clear</button>
        </div>
        <details class="filter-extra"><summary>More filters</summary><div class="filter-fields">
          <label>Session<select id="rc-session"><option value="">All sessions</option></select></label>
          <label>Tool<select id="rc-tool"><option value="">All tools</option></select></label>
          <label>Model<select id="rc-model"><option value="">All models</option></select></label>
          <label>Source<select id="rc-source"><option value="">All sources</option></select></label>
          <label>From<input type="date" id="rc-since"></label>
          <label>To<input type="date" id="rc-until"></label>
        </div></details>
      </div>
      <div id="rc-list"></div>
      <div class="pager"><button id="rc-more" hidden>Load more</button></div>
    </div>`;

  for (const id of [...SELECTS, 'rc-since', 'rc-until']) $('#' + id).onchange = () => { offset = 0; load(false, token, signal); };
  $('#rc-q').oninput = () => { request++; $('#rc-more').disabled = true; clearTimeout(searchTimer); searchTimer = setTimeout(() => { offset = 0; load(false, token, signal); }, 350); };
  $('#rc-clear').onclick = () => { for (const id of [...SELECTS, 'rc-since', 'rc-until', 'rc-q']) $('#' + id).value = ''; offset = 0; load(false, token, signal); };
  $('#rc-list').onclick = e => {
    const btn = e.target.closest('[data-rc-expand]');
    if (!btn) return;
    const expanded = btn.closest('.rc-card').classList.toggle('expanded');
    btn.setAttribute('aria-expanded', String(expanded));
    btn.textContent = expanded ? 'Show less' : 'Read more';
  };
  $('#rc-more').onclick = () => { offset += 40; load(true, token, signal); };
  $('#rc-export').onclick = () => { const params = new URLSearchParams(queryString());
    params.set('limit', '2000');
    params.set('offset', '0');
    location.href = 'api/records?' + params; };
  (async () => {
    await populate(token, signal);
    if (host && token === viewGeneration) await load(false, token, signal);
  })().catch(() => {});
}

export function teardown() {
  clearTimeout(searchTimer);
  searchTimer = null;
  try { viewAbortController?.abort(); } catch {}
  viewAbortController = null;
  viewGeneration++;
  host = null;
}
