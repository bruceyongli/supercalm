import { $, api, escapeHtml } from '../common.js';
import { systemPanels } from '../system-panels.js';

let host = null;
let panelTimer = null;      // doctrine-panel.js 45s self-refresh interval
let msgDebounce = null;     // Messages tab search-input debounce

// ---- 1. Messages tab (port of decisions.js) ------------------------------------------------------
function initMessages() {
  const root = $('#dc-messages');
  let request = 0;
  const PAGE = 50;
  let offset = 0;
  let total = 0;

  const fmtTs = (ts) => new Date(ts).toLocaleString();
  const localToMs = (v) => (v ? new Date(v).getTime() : 0);
  function fmtDur(ms) {
    const s = Math.round(ms / 1000);
    if (s < 60) return s + 's';
    if (s < 3600) return Math.floor(s / 60) + 'm';
    if (s < 86400) return Math.floor(s / 3600) + 'h';
    return Math.floor(s / 86400) + 'd';
  }

  function filters() {
    return {
      project: $('#f-project').value,
      session: $('#f-session').value,
      tool: $('#f-tool').value,
      model: $('#f-model').value,
      category: $('#f-category').value,
      status: $('#f-status').value,
      since: localToMs($('#f-since').value) || '',
      until: localToMs($('#f-until').value) || '',
      q: $('#f-q').value.trim(),
    };
  }
  function qs(extra = {}) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...filters(), ...extra })) if (v) p.set(k, v);
    return p.toString();
  }

  async function load() {
    if (!root.isConnected) return;
    const seq = ++request;
    $('#prev').disabled = $('#next').disabled = true;
    $('#results').innerHTML = '<div class="empty">loading…</div>';
    try {
      const res = await api('api/decisions?' + qs({ limit: PAGE, offset }));
      if (!root.isConnected || seq !== request) return;
      total = res.total;
      render(res.records);
      $('#summary').textContent = `${total} decision${total === 1 ? '' : 's'}`;
      const from = total ? offset + 1 : 0;
      const to = Math.min(offset + PAGE, total);
      $('#pageinfo').textContent = `${from}–${to} of ${total}`;
      $('#prev').disabled = offset <= 0;
      $('#next').disabled = offset + PAGE >= total;
    } catch (e) {
      if (root.isConnected && seq === request) $('#results').innerHTML = '<div class="empty">Failed to load: ' + escapeHtml(e.message || String(e)) + '</div>';
    }
  }

  function render(records) {
    const box = $('#results');
    if (!records.length) {
      box.innerHTML = '<div class="empty">No decisions match these filters.</div>';
      return;
    }
    box.innerHTML = '';
    for (const r of records) {
      const cat = ['action', 'decision', 'review'].includes(r.category) ? r.category : 'review';
      const el = document.createElement('div');
      el.className = 'dec cat-' + cat;
      const proj = r.project || '(adhoc)';
      el.innerHTML =
        '<div class="rh">' +
        `<span>${fmtTs(r.asked_at)}</span>` +
        `<span class="cat">${escapeHtml(cat)}</span>` +
        `<span class="st st-${escapeHtml(r.status || 'pending')}">${escapeHtml(r.status || 'pending')}</span>` +
        `<span class="sys-chip">${escapeHtml(r.tool || '?')}</span>` +
        (r.model ? `<span class="src-tag">${escapeHtml(r.model)}</span>` : '') +
        `<b>${escapeHtml(proj)}</b>` +
        `<a class="rlink" href="session?id=${encodeURIComponent(r.session_id)}" title="open this session">${escapeHtml((r.session_id || '').slice(0, 10))} ↗</a>` +
        '</div>' +
        '<div class="summary"></div>' +
        '<details><summary>Original question</summary><div class="ask"></div></details>' +
        '<div class="resp' + (r.response ? '' : ' none') + '"></div>';
      el.querySelector('.summary').textContent = r.summary || '(no summary)';
      const askEl = el.querySelector('.ask');
      askEl.textContent = r.ask || r.question || '(no detail captured)';
      const respEl = el.querySelector('.resp');
      if (r.response) {
        const dt = r.responded_at && r.asked_at ? ` · after ${fmtDur(r.responded_at - r.asked_at)}` : '';
        respEl.innerHTML = `<span class="who">you ▸ ${escapeHtml(r.response_source || '?')}</span> <span class="rmeta">${dt}</span><br>`;
        respEl.appendChild(document.createTextNode(r.response));
      } else {
        respEl.innerHTML = `<span class="who">no response</span> <span class="rmeta">· ${r.status === 'superseded' ? 'superseded by a later ask' : 'still pending'}</span>`;
      }
      box.appendChild(el);
    }
  }

  async function populate() {
    const st = await api('api/state');
    if (!root.isConnected) return;
    const fill = (sel, items) => {
      const el = $(sel);
      for (const it of items) {
        const o = document.createElement('option');
        o.value = it.value;
        o.textContent = it.label;
        el.appendChild(o);
      }
    };
    fill('#f-project', (st.projects || []).map((p) => ({ value: p.id, label: p.name })));
    fill('#f-session', (st.sessions || []).map((s) => ({
      value: s.id,
      label: `${s.project ? s.project.name : 'adhoc'} · ${s.tool} · ${s.id.slice(0, 8)}${s.title ? ' — ' + s.title.slice(0, 30) : ''}`,
    })));
    fill('#f-tool', [...new Set((st.sessions || []).map((s) => s.tool))].filter(Boolean).map((t) => ({ value: t, label: t })));
    fill('#f-model', [...new Set((st.sessions || []).map((s) => s.model))].filter(Boolean).map((m) => ({ value: m, label: m })));
  }

  $('#clear').onclick = () => {
    root.querySelectorAll('.filters select, .filters input').forEach((e) => (e.value = ''));
    offset = 0;
    load();
  };
  $('#prev').onclick = () => { offset = Math.max(0, offset - PAGE); load(); };
  $('#next').onclick = () => { offset += PAGE; load(); };
  $('#export').onclick = async () => {
    try {
      const res = await api('api/decisions?' + qs({ limit: 2000, offset: 0 }));
      const blob = new Blob([JSON.stringify(res.records, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'aios-decisions.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (e) {
      alert('Export failed: ' + (e.message || e));
    }
  };

  $('#f-q').addEventListener('input', () => { clearTimeout(msgDebounce); msgDebounce = setTimeout(() => { offset = 0; load(); }, 350); });
  root.querySelectorAll('.filters select, #f-since, #f-until').forEach((e) =>
    e.addEventListener('change', () => { offset = 0; load(); })
  );

  (async () => {
    try { await populate(); } catch {}
    load();
  })();
}

function initDoctrinePanel() {
  const box = document.getElementById('doctrine');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ago = (ts) => {
    const m = Math.round((Date.now() - Number(ts || 0)) / 60000);
    if (m < 60) return m + 'm ago';
    if (m < 60 * 48) return Math.round(m / 60) + 'h ago';
    return Math.round(m / 1440) + 'd ago';
  };

  let rules = [];
  let triaging = false;

  async function load() {
    try {
      const j = await api('api/doctrine');
      if (!box.isConnected) return;
      rules = j.rules || [];
      render();
    } catch {
      if (host) box.innerHTML = '<p class="hint">doctrine unavailable</p>';
    }
  }

  function evidenceHtml(r) {
    if (!r.ask && !r.response) return '';
    return `<details class="doct-ev"><summary>evidence · learned ${esc(ago(r.created_at))}${r.session_id ? ` · <a class="rlink" href="session?id=${esc(r.session_id)}">${esc(r.session_id)}</a>` : ''}</summary>
      <div class="doct-ask">ask ▸ ${esc(r.ask || '')}</div>
      <div class="doct-resp">you ▸ ${esc(r.response || '')}</div>
      ${r.divergence ? `<div class="doct-div">divergence ▸ ${esc(r.divergence)}</div>` : ''}
    </details>`;
  }

  function triageChip(r) {
    if (r.status !== 'candidate' || !r.triage_verdict) return '';
    if (r.triage_verdict === 'approve') return `<span class="doct-chip rec-ok" title="${esc(r.triage_reason || '')}">#${r.triage_rank || '?'} ✓ suggested</span>`;
    if (r.triage_verdict === 'duplicate') return `<span class="doct-chip rec-no" title="${esc(r.triage_reason || '')}">⇄ dup of ${esc((r.triage_dup_of || '').slice(0, 12))}</span>`;
    return `<span class="doct-chip rec-no" title="${esc(r.triage_reason || '')}">✕ suggested reject</span>`;
  }

  function card(r) {
    const enfChip = `<span class="doct-chip ${r.enforcement === 'audit' ? 'audit' : ''}" title="${r.enforcement === 'audit' ? 'Checked against work evidence on every completion review' : 'Shapes the supervisor’s judgment (prompt-injected)'}">${esc(r.enforcement || 'advisory')}</span>`;
    const scopeChip = `<span class="doct-chip">${esc(r.scope || 'project')}</span>`;
    const viol = Number(r.violation_count) ? `<span class="doct-chip viol" title="times the audit caught this rule violated">⚠ ${r.violation_count}×</span>` : '';
    const stale = r.source === 'stale-recheck' ? '<span class="doct-chip viol">stale — re-approve?</span>' : '';
    const counts = `${triageChip(r)}${enfChip}${scopeChip}${viol}${stale}<span class="hint">Seen ${r.evidence_count || 1}×${r.reuse_count ? ` · used ${r.reuse_count}×` : ''}</span>`;
    const body = `
      <div class="doct-when">WHEN ${esc(String(r.situation || 'applicable').replace(/^\s*when(ever)?[\s,:]+/i, ''))}</div>
      <div class="doct-rule" data-view>${esc(r.rule)}</div>
      ${r.apply_how ? `<div class="doct-apply" data-view>apply ▸ ${esc(r.apply_how)}</div>` : ''}
      <div class="doct-edit" hidden>
        <label>When (situation)<input data-f="situation" value="${esc(r.situation || '')}" /></label>
        <label>Rule<textarea data-f="rule" rows="3">${esc(r.rule)}</textarea></label>
        <label>How to apply<input data-f="apply_how" value="${esc(r.apply_how || '')}" /></label>
        <label>Enforcement<select data-f="enforcement"><option value="advisory" ${r.enforcement !== 'audit' ? 'selected' : ''}>advisory — shapes judgment</option><option value="audit" ${r.enforcement === 'audit' ? 'selected' : ''}>audit — checked against evidence</option></select></label>
        <label>Scope<select data-f="scope"><option value="project" ${r.scope !== 'global' ? 'selected' : ''}>this project</option><option value="global" ${r.scope === 'global' ? 'selected' : ''}>everywhere</option></select></label>
      </div>
      ${evidenceHtml(r)}`;
    const actions = r.status === 'candidate'
      ? `<button data-act="approve">✓ Approve</button>
         <button data-act="edit">✎ Edit</button>
         <button data-act="cancel" hidden>Cancel</button>
          <button data-act="save" hidden>Save &amp; approve</button>
         <button data-act="reject">✕ Reject</button>`
      : r.status === 'active'
        ? `<button data-act="edit">✎ Edit</button>
           <button data-act="cancel" hidden>Cancel</button>
          <button data-act="save" hidden>Save</button>
           <button data-act="demote">Demote</button>
           <button data-act="delete">Delete</button>`
        : `<button data-act="restore">Restore</button>
           <button data-act="delete">Delete</button>`;
    return `<div class="doct st-${esc(r.status)}" data-dc-rule data-id="${esc(r.id)}">${body}<div class="doct-actions">${actions} ${counts}</div></div>`;
  }

  function render() {
    const expanded = new Map([...box.querySelectorAll('.doct-group')].map(d => [d.dataset.group, d.open]));
    const cand = rules.filter((r) => r.status === 'candidate').sort((a, b) => {
      // triaged first, by verdict (approve>dup>reject) then rank; untriaged keep recency order
      const w = (r) => (r.triage_verdict === 'approve' ? (r.triage_rank || 99) : r.triage_verdict === 'duplicate' ? 200 : r.triage_verdict === 'reject' ? 300 : 150);
      return w(a) - w(b);
    });
    const act = rules.filter((r) => r.status === 'active');
    const rej = rules.filter((r) => r.status === 'rejected');
    box.innerHTML = `
      <div role="status" id="doct-result"></div>
      <h2 class="doct-h">Supervisor rules ${cand.length ? `<span class="doct-badge">${cand.length} to review</span>` : ''}</h2>
      <p class="hint" style="margin:2px 0 8px">Approved rules guide future replies. Review the evidence before approving.</p>
      ${cand.length ? `<div class="doct-triage-bar">
        <button id="doct-triage" ${triaging ? 'disabled' : ''}>${triaging ? 'Reviewing…' : 'Review suggestions'}</button>
        ${cand.some((r) => r.triage_verdict) ? `<button id="doct-triage-apply" title="approve the ✓-suggested, reject the ✕/dup-suggested — per-card buttons still work">Apply ${cand.filter((r) => r.triage_verdict).length} suggestions</button>` : ''}
        <span class="hint" id="doct-triage-msg"></span>
      </div>` : ''}
      ${cand.length ? cand.map(card).join('') : '<p class="hint">No new learnings to review — candidates appear when you reply to builders in supervised sessions.</p>'}
      ${act.length ? `<details class="doct-group" data-group="active" ${expanded.get("active") !== false ? "open" : ""}><summary>Active rules (${act.length})</summary>${act.map(card).join('')}</details>` : ''}
      ${rej.length ? `<details class="doct-group" data-group="rejected" ${expanded.get("rejected") ? "open" : ""}><summary>Rejected (${rej.length})</summary>${rej.map(card).join('')}</details>` : ''}`;
  }

  // A silently-failed approve leaves the UI lying (the operator believes the rule is live). Surface every
  // failure on the card, and only trust the server's returned state.
  function flashError(id, msg) {
    const el = box.querySelector(`.doct[data-id="${CSS.escape(id)}"] .doct-actions`);
    if (el) {
      let e = el.querySelector('.doct-err');
      if (!e) { e = document.createElement('span'); e.className = 'doct-err'; el.appendChild(e); }
      e.textContent = msg;
    } else {
      alert(msg);
    }
  }
  async function post(id, body) {
    try {
      const r = await fetch('api/doctrine/' + id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error(j.error || 'HTTP ' + r.status);
      if (body.status && j.rule?.status !== body.status) throw new Error('server did not apply the change');
      load();
    } catch (e) {
      flashError(id, '⚠ failed: ' + (e.message || e) + ' — retry');
    }
  }

  box.addEventListener('click', async (e) => {
    if (e.target?.id === 'doct-triage') {
      triaging = true; render();
      try {
        const r = await fetch('api/doctrine/triage', { method: 'POST' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || j.error) throw new Error(j.error || 'HTTP ' + r.status);
        rules = j.rules || rules;
      } catch (err) {
        triaging = false; render();
        const m = box.querySelector('#doct-triage-msg'); if (m) m.textContent = '⚠ ' + (err.message || err);
        return;
      }
      triaging = false; render();
      return;
    }
    if (e.target?.id === 'doct-triage-apply') {
      if (!confirm('Apply all suggested approvals and rejections?')) return;
      e.target.disabled = true;
      try {
        const j = await api('api/doctrine/triage/apply', { method: 'POST' });
        rules = j.rules || rules;
        render();
        box.querySelector('#doct-result').textContent =
          `Applied · ${j.approved || 0} approved · ${(j.rejected || 0) + (j.duplicates || 0)} removed`;
      } catch (error) {
        e.target.disabled = false;
        box.querySelector('#doct-result').textContent = 'Could not apply suggestions. ' + error.message;
      }
      return;
    }
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const cardEl = btn.closest('.doct');
    const id = cardEl?.dataset.id;
    if (!id) return;
    const act = btn.dataset.act;
    if (act === 'edit') {
      cardEl.querySelector('.doct-edit').hidden = false;
      for (const el of cardEl.querySelectorAll('[data-view]')) el.hidden = true;
      btn.hidden = true;
      cardEl.querySelector('[data-act="save"]').hidden = false;
      cardEl.querySelector('[data-act="cancel"]').hidden = false;
      return;
    }
    if (act === 'cancel') {
      cardEl.outerHTML = card(rules.find(r => r.id === id));
      return;
    }
    if (act === 'save') {
      const f = (k) => cardEl.querySelector(`[data-f="${k}"]`)?.value || '';
      const isCandidate = rules.find((r) => r.id === id)?.status === 'candidate';
      return post(id, { situation: f('situation'), rule: f('rule'), apply_how: f('apply_how'), enforcement: f('enforcement'), scope: f('scope'), ...(isCandidate ? { status: 'active' } : {}) });
    }
    if (act === 'approve') return post(id, { status: 'active' });
    if (act === 'reject') return post(id, { status: 'rejected' });
    if (act === 'demote' || act === 'restore') return post(id, { status: 'candidate' });
    if (act === 'delete') {
      if (!confirm('Delete this rule permanently?')) return;
      try {
        await api('api/doctrine/' + encodeURIComponent(id), { method: 'DELETE' });
        load();
      } catch (error) { flashError(id, error.message); }
    }
  });

  load();
  // Keep the queue fresh while the page sits open — but NEVER re-render over an interaction in progress
  // (an open edit form, or a click that hasn't resolved). An innerHTML refresh mid-tap replaces the very
  // button being pressed and the action silently vanishes (the classic settings-reset clobber bug).
  let interactingUntil = 0;
  box.addEventListener('pointerdown', () => { interactingUntil = Date.now() + 15000; });
  panelTimer = setInterval(() => {
    if (triaging || Date.now() < interactingUntil || box.closest('[hidden]') || box.querySelector('.doct-ev[open]')) return;
    if (box.querySelector('.doct-edit:not([hidden])')) return; // an edit is open — don't wipe it
    load();
  }, 45000);
}

export function init(el) {
  host = el;
  host.innerHTML = `
    <div class="sys dc-wrap">
      <div class="sys-top">
        <div class="sys-heading"><h1>Decisions</h1></div>
        <nav class="sys-nav" data-dc-seg aria-label="Decisions section"></nav>
      </div>
      <section id="dc-doctrine" data-panel="Rules" data-dc-doctrine>
        <div id="doctrine">Loading rules…</div>
      </section>
      <section id="dc-messages" data-panel="Messages" hidden>
        <div class="filters">
          <div class="filter-main">
            <input type="search" aria-label="Search decisions" id="f-q" placeholder="Search questions and replies">
            <select aria-label="Project" id="f-project"><option value="">All projects</option></select>
            <select aria-label="Status" id="f-status"><option value="">All statuses</option><option value="answered">answered</option><option value="pending">pending</option><option value="superseded">superseded</option><option value="expired">expired</option></select>
            <button id="clear">Clear</button>
          </div>
          <details class="filter-extra"><summary>More filters</summary><div class="filter-fields">
            <label>Session <select id="f-session"><option value="">all</option></select></label>
            <label>Tool <select id="f-tool"><option value="">all</option></select></label>
            <label>Model <select id="f-model"><option value="">all</option></select></label>
            <label>Category <select id="f-category"><option value="">all</option><option value="decision">decision</option><option value="action">action</option><option value="review">review</option></select></label>
            <label>From <input type="datetime-local" id="f-since" /></label>
            <label>To <input type="datetime-local" id="f-until" /></label>
          </div></details>
        </div>
        <div class="sys-line"><span role="status" id="summary"></span><button id="export">Export JSON</button></div>
        <div id="results"></div>
        <div class="pager"><button id="prev">← Previous</button><span class="hint" id="pageinfo"></span><button id="next">Next →</button></div>
      </section>
    </div>`;

  let loaded = false;
  const { links } = systemPanels(host.querySelector('.dc-wrap'), {
    onSelect(panel) {
      if (panel.id === 'dc-messages' && !loaded) { loaded = true; initMessages(); }
    },
  });
  for (const link of links) link.dataset.dcTab = link.hash.slice(4);
  initDoctrinePanel();
}

export function teardown() {
  if (panelTimer) clearInterval(panelTimer);
  panelTimer = null;
  if (msgDebounce) clearTimeout(msgDebounce);
  msgDebounce = null;
  host = null;
}
