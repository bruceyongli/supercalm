import { systemPanels } from '../system-panels.js';
import { api, escapeHtml as esc } from '../common.js';
import { mountStorageSettings } from '../settings-storage.js';
import { mountExecutionSettings } from '../execution-devices.js';
import { mountToolSettings } from '../settings-tools.js';
let teardownTools = null;
let teardownExecution = null;
let host = null;
let searchObserver = null;
let teardownStorage = null;
let screen = null;
const $ = s => host?.querySelector(s);

function settingsNavigation(page) {
  screen?.abort();
  screen=null;
  function screenPanel(visible) {
    if(!visible){screen?.abort();screen=null;return;}
    if(screen)return;
    const ctrl=screen=new AbortController();
    const card=page.querySelector('#st-screen');
    import('../screen-share.js').then(({mountScreenShare,mountMacAccess})=>{
      if(ctrl.signal.aborted)return;
      mountMacAccess(page.querySelector('[data-mac-access]'),ctrl.signal);
      mountScreenShare(card,ctrl.signal);
    }).catch(()=>{if(!ctrl.signal.aborted)card.textContent='Screen sharing unavailable. Reload Settings.';});
  }
  const search = page.querySelector('[data-st-search]');
  const clear = page.querySelector('[data-st-clear]');
  const empty = page.querySelector('[data-st-empty]');
  const matches = page.querySelector('[data-st-matches]');
  let current;
  const { panels, show } = systemPanels(page, { onSelect(section) {
    current = section;
    screenPanel(current.id==='st-remote');
    search.value = '';
    clear.hidden = matches.hidden = empty.hidden = true;
    page.classList.remove('searching');
    for (const row of page.querySelectorAll('[data-search-hidden]')) row.removeAttribute('data-search-hidden');
  }});
  function filter() {
    const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return show(current.id, false);
    page.classList.add('searching');
    matches.hidden = clear.hidden = false;
    const has = text => terms.every(t => text.toLowerCase().includes(t));
    const results = [];
    for (const panel of panels) {
      const label = panel.dataset.panel + ' ' + panel.dataset.search;
      const direct = has(label);
      panel.hidden = !direct && !has(label + ' ' + panel.textContent);
      if (panel.hidden) continue;
      results.push(panel);
      const rows = [...panel.querySelectorAll('.st-tool,.st-pref,.vc2-prov,.vc2-row,#st-clis .ob-row,#st-prov [data-proxy],#st-prov [data-id]')];
      const hits = rows.filter(r => has(r.textContent));
      for (const row of rows) row.toggleAttribute('data-search-hidden', hits.length > 0 && !hits.includes(row));
      if (hits.some(row => row.matches('.vc2-prov'))) panel.querySelector('.vc2-manage').open = true;
    }
    empty.hidden = results.length > 0;
    screenPanel(results.some(panel=>panel.id==='st-remote'));
    matches.textContent = results.length + (results.length === 1 ? ' matching section' : ' matching sections');
  }
  search.oninput = () => { host.scrollTop = 0; filter(); };
  clear.onclick = () => { show(current.id, false); search.focus(); };
  search.onkeydown = e => {
    if (e.key === 'Escape' && search.value) { e.preventDefault(); clear.click(); }
  };
  // Data arrives independently. Refilter only the content, never observe the
  // result counter itself or rewrite an operator's in-progress form.
  searchObserver = new MutationObserver(() => { if (search.value.trim()) filter(); });
  for (const panel of panels) searchObserver.observe(panel, { childList:true, subtree:true });
}

// ---- Agents & sign-in --------------------------------------------------------------------------
async function loadAgents() {
  try {
    const st = await api('api/auth/status');
    if (!host) return; // torn down mid-fetch → $() would resolve to null
    $('#st-authpath').innerHTML = `
      <div class="ob-row"><b>Session auth path</b><span class="dk-chip" style="color:#79b8ff;border-color:#79b8ff55">${esc((st.mode || '?').toUpperCase())}</span>
      <span class="ob-ver">${st.proxyUp ? '● proxy reachable' : 'no local proxy'}</span>
      <button class="dk-reply-btn" id="st-recheck">Re-check proxy</button></div>
      <p class="ob-fine">Sessions try the proxy first, then Supercalm sign-in, then the tool’s own login.</p>`;
    $('#st-recheck').onclick = loadAgents;
    // r4 4b: ONE merged card per CLI — install/version state + login state together, never two rows.
    let tools = [];
    try { tools = (await api('api/tools/versions')).tools || []; } catch {}
    if (!host) return; // second suspension point — re-check before touching #st-clis
    const authAlias = { agy: 'antigravity' };
    const authById = {};
    for (const p of st.providers || []) authById[p.id] = p;
    $('#st-clis').innerHTML = tools.map((t) => {
      const a = authById[authAlias[t.id] || t.id] || {};
      const login = a.loggedIn
        ? '<span class="dk-chip" style="color:#4ecb6c;border-color:#4ecb6c55">LOGGED IN</span>'
        : '<span class="dk-chip" style="color:#8a95a5;border-color:currentColor">SIGNED OUT</span>';
      const versionOrInstall = t.current
        ? `<span class="ob-ver">${esc(t.current)}</span>${t.latest && t.latest !== t.current ? `<span class="dk-chip" style="color:#e2b23e;border-color:#e2b23e55">${esc(t.latest)} AVAILABLE</span><button class="dk-reply-btn" data-up="${esc(t.id)}">Update</button>` : ''}`
        : '<span class="ob-ver">not found</span><a class="dk-new sm" href="auth">Install</a>';
      const expiry = a.expiresInSec ? `<span class="ob-ver">token ${Math.round(a.expiresInSec / 3600)}h</span>` : '';
      return `
      <div class="ob-row"><b>${esc(t.id)}</b>
        ${versionOrInstall}
        ${login}
        ${expiry}
        <a class="dk-reply-btn" href="auth">${a.loggedIn ? 'Re-login ▸' : 'Sign in ▸'}</a>
        <span class="ob-msg" data-upmsg="${esc(t.id)}"></span>
      </div>`;
    }).join('');
    for (const b of document.querySelectorAll('[data-up]')) b.onclick = async () => {
      const m = document.querySelector(`[data-upmsg="${b.dataset.up}"]`);
      m.textContent = 'updating…';
      b.disabled = true;
      try {
        const result = await api(`api/tools/${b.dataset.up}/update`, { method: 'POST' });
        if (!result.ok || !result.changed) throw Error('Controller version did not change.');
        await loadAgents();
      } catch (e) { m.textContent = '⚠ ' + (e.message || e); }
      finally { b.disabled = false; }
    };
  } catch (e) { if (host) $('#st-authpath').textContent = 'unavailable: ' + (e.message || e); }
}

// ---- API providers (management migrated from the auth page — no bounce-out) -----------------------
async function loadProviders() {
  try {
    const r = await api('api/models/providers');
    if (!host) return; // torn down mid-fetch
    const box = $('#st-prov');
    const builtin = (r.builtin || []).map((p) => `
      <div class="ob-row" data-proxy="${esc(p.id.replace('builtin:', ''))}"><b>${esc(p.name)}</b>
        <span class="ob-ver">built-in · ${esc(p.base_url || '')} · ${(p.models || []).length} models · key auto</span>
        <label class="ob-ver" style="margin-left:auto;cursor:pointer"><input type="checkbox" data-act="bi-toggle" ${p.enabled ? 'checked' : ''}/> use</label>
      </div>`).join('');
    const rows = (r.providers || []).map((p) => `
      <div class="ob-row" data-id="${esc(p.id)}"><b>${esc(p.name)}</b>
        <span class="ob-ver">${esc(p.kind)} · ${esc(p.base_url || '')} · ${(p.models || []).length} models · ${p.key_set ? 'key set' : 'no key'}</span>
        <button class="dk-reply-btn" data-act="test">Test</button>
        <button class="dk-reply-btn" data-act="del">Remove</button>
        <span class="ob-msg" data-role="msg"></span>
      </div>`).join('');
    const pr = r.pricing || {};
    box.innerHTML = `<div class="ob-card">${builtin}${rows || (builtin ? '' : '<p class="ob-fine">No API providers yet — add one below to use API models without a local proxy fleet.</p>')}
      </div><details class="ob-card"><summary>Add a provider</summary><div class="st-form">
        <div class="st-form-row">
          <select class="st-sel" id="st-ap-kind">
            <option value="anthropic">Anthropic API (serves claude sessions + agents)</option>
            <option value="openai">OpenAI-compatible API (any /v1/chat/completions endpoint)</option>
          </select>
          <input class="st-inp" id="st-ap-name" placeholder="Name (e.g. Anthropic, OpenRouter)" />
        </div>
        <input class="st-inp" id="st-ap-base" placeholder="Base URL — blank = https://api.anthropic.com" />
        <div class="st-form-row">
          <input class="st-inp" id="st-ap-key" type="password" placeholder="API key (blank for open/local endpoints)" autocomplete="off" />
          <input class="st-inp" id="st-ap-models" placeholder="Models (comma-separated; blank = auto-discover)" />
          <button class="dk-reply-btn" id="st-ap-add">Test &amp; add</button>
        </div>
        <span class="ob-msg" id="st-ap-msg"></span>
      </div>
      </details><details class="ob-card"><summary>Model pricing</summary><div class="ob-row"><b>Cost stats</b><span class="ob-ver">${pr.configured ? `✓ ${pr.count} priced models (${esc(pr.source_kind || '')})` : 'optional — point at a price manifest for $ estimates on Usage'}</span></div>
      <div class="st-form-row">
        <input class="st-inp" id="st-price-url" placeholder="Price manifest URL (Supercalm / LiteLLM shapes)" value="${esc(pr.configured ? pr.url : '')}" />
        <button class="dk-reply-btn" id="st-price-set">Set</button>
        <button class="dk-reply-btn" id="st-price-ours" title="${esc(pr.suggested_url || '')}">Use Supercalm's list</button>
        ${pr.configured ? '<button class="dk-reply-btn" id="st-price-clear">Clear</button>' : ''}
        <span class="ob-msg" id="st-price-msg"></span>
      </div></details>`;
    for (const row of box.querySelectorAll('[data-proxy]')) {
      row.querySelector('[data-act="bi-toggle"]').onchange = async (e) => {
        await api(`api/models/providers/builtin/${row.dataset.proxy}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: e.target.checked }) }).catch(() => {});
        api('api/models/refresh', { method: 'POST' }).catch(() => {});
      };
    }
    for (const row of box.querySelectorAll('[data-id]')) {
      const id = row.dataset.id;
      const m = row.querySelector('[data-role="msg"]');
      row.querySelector('[data-act="test"]').onclick = async () => {
        m.textContent = 'testing…';
        try { const j = await api(`api/models/providers/${id}/test`, { method: 'POST' }); m.textContent = j.ok ? `✓ ${j.models.length} models` : '⚠ ' + j.error; }
        catch (e) { m.textContent = '⚠ ' + (e.message || e); }
      };
      row.querySelector('[data-act="del"]').onclick = async () => { await api(`api/models/providers/${id}`, { method: 'DELETE' }).catch(() => {}); loadProviders(); };
    }
    $('#st-ap-kind').onchange = () => {
      $('#st-ap-base').placeholder = $('#st-ap-kind').value === 'anthropic' ? 'Base URL — blank = https://api.anthropic.com' : 'Base URL (e.g. https://api.openai.com or https://openrouter.ai/api)';
    };
    $('#st-ap-add').onclick = async () => {
      const msg = $('#st-ap-msg');
      msg.textContent = 'testing…';
      try {
        const body = {
          kind: $('#st-ap-kind').value, name: $('#st-ap-name').value.trim(), base_url: $('#st-ap-base').value.trim(),
          api_key: $('#st-ap-key').value, models: $('#st-ap-models').value.split(',').map((x) => x.trim()).filter(Boolean),
        };
        const j = await api('api/models/providers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        if (!j.ok) throw new Error(j.error || 'failed');
        msg.textContent = '✓ added';
        loadProviders();
      } catch (e) { msg.textContent = '⚠ ' + (e.message || e); }
    };
    const priceMsg = $('#st-price-msg');
    const setPrice = async (u) => {
      priceMsg.textContent = 'fetching…';
      try {
        const j = await api('api/models/pricing', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: u }) });
        if (!j.ok) throw new Error(j.error || 'failed');
        priceMsg.textContent = `✓ ${j.count} models`;
        setTimeout(loadProviders, 600);
      } catch (e) { priceMsg.textContent = '⚠ ' + (e.message || e); }
    };
    $('#st-price-set').onclick = () => setPrice($('#st-price-url').value.trim());
    $('#st-price-ours').onclick = () => setPrice('');
    const pc = $('#st-price-clear');
    if (pc) pc.onclick = async () => { await api('api/models/pricing', { method: 'DELETE' }).catch(() => {}); loadProviders(); };
  } catch (e) { if (host) $('#st-prov').textContent = 'unavailable: ' + (e.message || e); }
}

// ---- Voice — the FULL speech-provider config lives here now (migrated off the auth page). ---------
// One OpenAI-compatible audio endpoint covers GPT TTS + STT (or Groq/local Kokoro-FastAPI/speaches):
// once saved, /api/tts and /api/transcribe use it AUTOMATICALLY (Spark device, when set, speaks
// first; the provider is the fallback — and the only path on Spark-less installs).
// Play the FULL TTS chain and report which backend spoke (reused by Spark + cloud rows).
async function playTts(m, body = {}) {
  m.textContent = 'synthesizing…';
  try {
    const r2 = await fetch('api/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Voice check — this is how your reports will sound.', ...body }) });
    if (!r2.ok) throw new Error('HTTP ' + r2.status);
    const src = r2.headers.get('x-tts-backend') || r2.headers.get('x-aios-tts-source') || '?';
    const a = new Audio(URL.createObjectURL(await r2.blob()));
    a.onended = () => { m.textContent = `✓ spoke via ${src}`; };
    m.textContent = `playing (via ${src})…`;
    await a.play();
  } catch (e) { m.textContent = '⚠ ' + (e.message || e); }
}
// Round-trip STT: synthesize a phrase, feed the audio back through STT (no mic needed).
async function roundTripStt(m, backend) {
  m.textContent = 'round-trip: synthesizing…';
  try {
    const q = backend ? `?backend=${backend}` : '';
    const t = await fetch('api/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'voice check one two three', ...(backend ? { backend } : {}) }) });
    if (!t.ok) throw new Error('tts HTTP ' + t.status);
    const audio = await t.blob();
    m.textContent = 'round-trip: transcribing…';
    const s = await fetch(`api/transcribe${q}${q ? '&' : '?'}processing=raw`, { method: 'POST', headers: { 'content-type': audio.type || 'audio/mpeg' }, body: audio });
    const j = await s.json().catch(() => ({}));
    if (!s.ok) throw new Error(j.error || 'stt HTTP ' + s.status);
    m.textContent = `✓ ${j.model || 'STT'} heard “${(j.text || '').slice(0, 60)}”`;
  } catch (e) { m.textContent = '⚠ ' + (e.message || e); }
}
// Two-click inline confirm (no modal): first click arms + shows a confirm label, second within 3s runs.
function armConfirm(btn, confirmLabel, fn) {
  if (!btn) return;
  const orig = btn.textContent; let armed = false, t;
  btn.onclick = () => {
    if (armed) { clearTimeout(t); btn.textContent = orig; armed = false; fn(); return; }
    armed = true; btn.textContent = confirmLabel;
    t = setTimeout(() => { armed = false; btn.textContent = orig; }, 3000);
  };
}

// ---- Provider-centric voice config (docs/specs/voice-providers-redesign.md) ---------------------
// Every source is a PROVIDER with capabilities; TTS and STT are chosen INDEPENDENTLY, each a primary +
// a collapsed fallback list. A "Manage providers" table configures each provider once. Replaces the old
// bundled 3-card + bolted-on dictation dropdown.
const SHORT_LABEL = { spark: 'Spark', codex: 'Codex', claude: 'Claude', cloud: 'Cloud', macos: 'macOS say', browser: 'Browser', 'match-agent': 'Match agent' };
const STATUS_META = {
  ok: { c: '#4ecb6c', t: 'READY' }, 'needs-signin': { c: '#e2b23e', t: 'SIGN IN' },
  'not-configured': { c: '#8a95a5', t: 'NOT SET' }, unavailable: { c: '#f2554d', t: 'UNAVAILABLE' },
};
const statusChip = (p) => { const s = STATUS_META[p.status] || STATUS_META['not-configured']; return `<span class="dk-chip" style="color:${s.c};border-color:${s.c}55">${s.t}</span>`; };
const capBadges = (p) => [p.caps.tts ? 'TTS' : '', p.caps.stt ? 'STT' : ''].filter(Boolean).map((c) => `<span class="vc2-cap">${c}</span>`).join('');
const resolvedText = (ids) => (ids.length ? ids.map((id) => SHORT_LABEL[id] || id).join(' → ') : '⚠ nothing available — configure a provider below');

function primaryOptions(cap, providers, sel) {
  const opts = [];
  if (cap === 'stt') opts.push(`<option value="match-agent"${sel.primary === 'match-agent' ? ' selected' : ''}>Match the session's agent</option>`);
  for (const p of providers) {
    const reason = p.available ? '' : ` — ${p.status === 'needs-signin' ? 'sign in first' : p.status === 'unavailable' ? p.detail : 'not configured'}`;
    opts.push(`<option value="${p.id}"${sel.primary === p.id ? ' selected' : ''}${p.available ? '' : ' disabled'}>${esc(p.label)}${esc(reason)}</option>`);
  }
  return opts.join('');
}
function fallbackChips(cap, providers, sel) {
  const rows = providers.filter((p) => p.id !== sel.primary).map((p) => {
    const on = sel.fallbacks.includes(p.id);
    const cloud = p.location === 'cloud';
    return `<label class="vc2-fbchip${p.available ? '' : ' dis'}"><input type="checkbox" data-fb="${cap}" data-pid="${p.id}"${on ? ' checked' : ''}${p.available ? '' : ' disabled'}/> ${esc(SHORT_LABEL[p.id] || p.label)}${cloud ? ' <span class="vc2-cloud">↗ sends audio to cloud</span>' : ''}</label>`;
  }).join('');
  return rows || '<span class="ob-fine">no other providers available</span>';
}
function capabilityRow(cap, title, sub, sel, providers, resolved) {
  return `
    <div class="vc2-row">
      <div class="vc2-rowhead"><b>${title}</b> <span class="vc2-sub">${sub}</span></div>
      <div class="vc2-primary">
        <label>Primary <select class="st-sel" id="vc2-${cap}-primary">${primaryOptions(cap, providers, sel)}</select></label>
        <span class="vc2-chain">${esc(resolvedText(resolved))}</span>
      </div>
      <details class="vc2-fb"><summary>Fallbacks</summary><div class="vc2-fbwrap">${fallbackChips(cap, providers, sel)}</div></details>
    </div>`;
}

// Per-provider config block for the Manage Providers table.
function cloudForm(sp) {
  return `<div class="st-form" id="st-sp-form" hidden>
    <input class="st-inp" id="st-sp-base" placeholder="Base URL (https://api.openai.com · http://127.0.0.1:8880 for Kokoro-FastAPI)" value="${esc(sp?.base_url || '')}" />
    <input class="st-inp" id="st-sp-sttbase" placeholder="STT base URL — only if dictation runs on a DIFFERENT server (blank = same)" value="${esc(sp?.stt_base_url || '')}" />
    <input class="st-inp" id="st-sp-key" type="password" placeholder="API key${sp?.key_set ? ' (saved — blank keeps it)' : ' (blank for local/open servers)'}" autocomplete="off" />
    <div class="st-form-row"><input class="st-inp" id="st-sp-sttm" placeholder="STT model (whisper-1)" value="${esc(sp?.stt_model || 'whisper-1')}" /><input class="st-inp" id="st-sp-ttsm" placeholder="TTS model (tts-1 · kokoro)" value="${esc(sp?.tts_model || 'tts-1')}" /><input class="st-inp" id="st-sp-voice" placeholder="TTS voice (alloy · af_heart)" value="${esc(sp?.tts_voice || 'alloy')}" /></div>
    <input class="st-inp" id="st-sp-instr" placeholder="Speaking style, optional (gpt-4o-mini-tts follows it)" value="${esc(sp?.tts_instructions || '')}" />
    <div class="st-form-row"><button class="dk-new sm" id="st-sp-save">Test &amp; save</button><button class="dk-reply-btn" id="st-sp-cancel">Cancel</button><span class="ob-msg" id="st-sp-msg"></span></div>
  </div>`;
}
function providerConfig(p, profile, sp) {
  if (p.id === 'spark') {
    if (!p.configured) return '<p class="ob-fine">Configure the existing local proxy credential to use Omni voice. Credentials stay on the server.</p>';
    return `
      <p class="ob-fine">${esc(profile.asr?.model || 'Recognition unavailable')} · ${esc(profile.tts?.model || 'Speech unavailable')}</p>
      <p class="ob-fine">Automatic voice by first phrase · ${esc((profile.tts?.presets || []).join(' / '))} · ${Number(profile.tts?.sample_rate || 0) / 1000 || '—'} kHz · 1×</p>
      <div class="vc-detail-actions">
        <button class="dk-reply-btn" id="st-spark-sample">▶ Play</button>
        <button class="dk-reply-btn" id="st-spark-stt">Test file STT</button>
        <button class="dk-reply-btn" id="st-spark-health">Re-check</button>
        <span class="ob-msg" id="st-spark-msg" style="margin-left:auto"></span>
      </div>
`;
  }
  if (p.id === 'codex') {
    return `<p class="ob-fine">${p.available ? 'Dictation runs through your own ChatGPT login. <b>Unofficial endpoint</b> — may change without notice; your audio goes to your ChatGPT account.' : 'Sign in to Codex to dictate from your ChatGPT subscription (no local Whisper needed).'} <a class="dk-reply-btn" href="auth">${p.available ? 'Re-login ▸' : 'Sign in ▸'}</a></p>`;
  }
  if (p.id === 'claude') {
    return "<p class=\"ob-fine\">Claude's dictation service is browser-gated (Cloudflare) with no supported headless API, so it can't run from the server. Nothing to configure — a Claude session uses the fallbacks above.</p>";
  }
  if (p.id === 'macos') {
    return '<div class="vc-detail-actions"><button class="dk-reply-btn" id="st-macos-test">▶ Play</button><span class="ob-msg" id="st-macos-msg"></span></div>';
  }
  if (p.id === 'browser') {
    return '<p class="ob-fine">On-device speech — no setup, instant, lower quality. Used when you pick it, or as the final fallback. Quality depends on your browser and OS voices.</p>';
  }
  if (p.id === 'cloud') {
    if (sp?.base_url) {
      return `
        <div class="ob-row"><span class="ob-ver">${esc(sp.base_url)} · STT ${esc(sp.stt_model || '—')} · TTS ${esc(sp.tts_model || '—')}/${esc(sp.tts_voice || '—')}${sp.key_set ? '' : ' · no key'}</span></div>
        <div class="vc-detail-actions"><button class="dk-reply-btn" id="st-sp-sample">▶ Play</button><button class="dk-reply-btn" id="st-sp-stt">Test STT</button><button class="dk-reply-btn" id="st-sp-edit-btn">Edit</button><button class="dk-reply-btn" id="st-sp-del" style="color:#f2554d;border-color:#f2554d55">Remove</button><span class="ob-msg" id="st-sp-rowmsg"></span></div>
        ${cloudForm(sp)}`;
    }
    return `<p class="ob-fine">An OpenAI-compatible endpoint (OpenAI · Groq · local Kokoro-FastAPI / speaches) adds cloud TTS + STT. <button class="dk-reply-btn" id="st-sp-add-btn">+ Add provider</button></p>${cloudForm(sp)}`;
  }
  return '';
}

async function loadVoice() {
  const host = $('#st-voicecard');
  if (!host) return;
  try {
    const [state, r, profile] = await Promise.all([api('api/voice/state'), api('api/models/providers'), api('api/voice/profile')]);
    if (!$('#st-voicecard')) return; // torn down mid-fetch
    const { providers, config: cfg, resolved } = state;
    const sp = r.speech;
    const ttsP = providers.filter((p) => p.caps.tts);
    const sttP = providers.filter((p) => p.caps.stt);
    // Bridge to the client TTS stacks (they read localStorage.aios_tts): browser primary → device voice.
    try { localStorage.setItem('aios_tts', cfg.tts.primary === 'browser' ? 'browser' : 'neural'); } catch {}

    host.innerHTML = `
      ${capabilityRow('tts', 'Speech output', 'reports &amp; voice replies', cfg.tts, ttsP, resolved.tts)}
      ${capabilityRow('stt', 'Speech input', 'dictation to the agent', cfg.stt, sttP, resolved.stt)}
      <details class="vc2-manage"><summary>Manage providers</summary>
        <div class="vc2-provlist">
          ${providers.map((p) => `
            <div class="vc2-prov">
              <div class="vc2-provhead"><b>${esc(p.label)}</b> ${capBadges(p)} ${statusChip(p)}<span class="vc2-provdetail">${esc(p.detail || '')}</span></div>
              <div class="vc2-provbody">${providerConfig(p, profile, sp)}</div>
            </div>`).join('')}
        </div>
      </details>`;

    // ---- capability selection (primary + fallback checkboxes) ----
    const saveCap = async (cap) => {
      const primary = $(`#vc2-${cap}-primary`).value;
      const fallbacks = [...document.querySelectorAll(`input[data-fb="${cap}"]:checked`)].map((el) => el.dataset.pid);
      if (cap === 'tts') { try { localStorage.setItem('aios_tts', primary === 'browser' ? 'browser' : 'neural'); } catch {} }
      try { await api('api/voice/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [cap]: { primary, fallbacks } }) }); } catch {}
      loadVoice();
    };
    for (const cap of ['tts', 'stt']) {
      const primEl = $(`#vc2-${cap}-primary`);
      if (primEl) primEl.onchange = () => saveCap(cap);
      for (const cb of document.querySelectorAll(`input[data-fb="${cap}"]`)) cb.onchange = () => saveCap(cap);
    }

    // ---- provider config wiring ----
    wireSpark();
    wireCloud(sp);
    const macTest = $('#st-macos-test');
    if (macTest) macTest.onclick = () => playTts($('#st-macos-msg'), { backend: 'local' });
  } catch (e) {
    if ($('#st-voicecard')) $('#st-voicecard').textContent = 'voice settings unavailable';
  }
}

// Spark provider config: inline dirty-tracked editor + tests + per-field env reset (unchanged behavior,
// just no longer gated behind a "card"). No-op if Spark isn't configured (no editor rendered).
function wireSpark() {
  const m = $('#st-spark-msg');
  if (!m) return;
  $('#st-spark-sample') && ($('#st-spark-sample').onclick = () => playTts(m, { backend: 'spark' }));
  $('#st-spark-stt') && ($('#st-spark-stt').onclick = () => roundTripStt(m, 'spark'));
  $('#st-spark-health') && ($('#st-spark-health').onclick = async () => {
    m.textContent = 'checking…';
    try { const j = await api('api/spark/health'); m.textContent = j.status && j.status < 400 ? `✓ reachable (${esc(j.via || 'spark')})` : `⚠ ${esc(j.error || 'unreachable')}`; }
    catch (e) { m.textContent = '⚠ ' + (e.message || e); }
  });

}

// Cloud (OpenAI-compatible) provider config: add/edit form + tests + remove (unchanged behavior).
function wireCloud(sp) {
  const showForm = () => { const f = $('#st-sp-form'); if (f) { f.hidden = false; $('#st-sp-base')?.focus(); } };
  $('#st-sp-add-btn') && ($('#st-sp-add-btn').onclick = showForm);
  $('#st-sp-edit-btn') && ($('#st-sp-edit-btn').onclick = () => { const f = $('#st-sp-form'); if (f) f.hidden = !f.hidden; });
  $('#st-sp-cancel') && ($('#st-sp-cancel').onclick = () => { const f = $('#st-sp-form'); if (f) f.hidden = true; });
  $('#st-sp-save') && ($('#st-sp-save').onclick = async () => {
    const msg = $('#st-sp-msg'); msg.textContent = 'testing tts…';
    try {
      const j = await api('api/models/speech', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        base_url: $('#st-sp-base').value.trim(), stt_base_url: $('#st-sp-sttbase').value.trim(), api_key: $('#st-sp-key').value,
        stt_model: $('#st-sp-sttm').value.trim(), tts_model: $('#st-sp-ttsm').value.trim(),
        tts_voice: $('#st-sp-voice').value.trim(), tts_instructions: $('#st-sp-instr').value.trim(),
      }) });
      if (!j.ok) throw new Error(j.error || 'failed');
      msg.textContent = '✓ saved'; loadVoice();
    } catch (e) { msg.textContent = '⚠ ' + (e.message || e); }
  });
  if (sp?.base_url) {
    const m = $('#st-sp-rowmsg');
    $('#st-sp-sample') && ($('#st-sp-sample').onclick = () => playTts(m, { backend: 'provider' }));
    $('#st-sp-stt') && ($('#st-sp-stt').onclick = () => roundTripStt(m, 'provider'));
    armConfirm($('#st-sp-del'), 'Confirm remove', async () => { await api('api/models/speech', { method: 'DELETE' }).catch(() => {}); loadVoice(); });
  }
}

// ---- Remote access -------------------------------------------------------------------------------
async function loadRemote() {
  const tailnet = /ts\.net$/.test(location.hostname);
  $('#st-remotecard').innerHTML = `
    <div class="ob-row"><b>${tailnet ? 'Serving over Tailscale' : 'Local access'}</b><i class="dk-dot ${tailnet ? 'ok' : ''}"></i><span class="ob-ver">${esc(location.origin)}</span></div>
    <p class="ob-fine">${tailnet ? 'Open this URL on any tailnet device; on the phone, Add to Home Screen installs the app.' : 'Run bin/expose on the host to serve HTTPS on your tailnet (path /aios); the phone app installs from that URL.'}</p>`;
}

// ---- Preferences (real controls; consumed by the phone/voice surfaces via localStorage) -----------
const PREFS = [
  { key: 'aios_autoplay', label: 'Auto-play unread on open', sub: 'phone: play the unread queue when the app opens', type: 'toggle' },
  { key: 'aios_voice_rate', label: 'Voice rate', sub: 'read-out speed for TTS surfaces', type: 'step', min: 0.5, max: 2, step: 0.1, dflt: 1 },
  { key: 'aios_quickkeys', label: 'Quick-key chips', sub: 'terminal view: Enter/Esc/arrows/y/n row', type: 'toggle', dflt: true },
  { key: 'aios_release_notify', label: 'Release notifications', sub: 'reload nudge when a new version deploys. Stable only skips routine auto-deploys; Off silences them entirely.', type: 'select', options: [['stable', 'Stable only'], ['every', 'Every release'], ['off', 'Off']], dflt: 'stable' },
];
function renderPrefs() {
  $('#st-prefscard').innerHTML = PREFS.map((p) => {
    if (p.type === 'toggle') {
      const on = localStorage.getItem(p.key) == null ? !!p.dflt : localStorage.getItem(p.key) === '1';
      return `<div class="st-pref"><div><b>${esc(p.label)}</b><div class="sub">${esc(p.sub)}</div></div><button class="st-toggle${on ? ' on' : ''}" data-pref="${p.key}" role="switch" aria-label="${esc(p.label)}" aria-checked="${on}"></button></div>`;
    }
    if (p.type === 'select') {
      const cur = localStorage.getItem(p.key) || p.dflt;
      const opts = p.options.map(([v, lbl]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(lbl)}</option>`).join('');
      return `<div class="st-pref"><div><b>${esc(p.label)}</b><div class="sub">${esc(p.sub)}</div></div><select class="st-sel" aria-label="${esc(p.label)}" data-pref-sel="${p.key}">${opts}</select></div>`;
    }
    const v = Number(localStorage.getItem(p.key) || p.dflt);
    return `<div class="st-pref"><div><b>${esc(p.label)}</b><div class="sub">${esc(p.sub)}</div></div><span class="st-step"><button aria-label="Decrease voice rate" data-dec="${p.key}">−</button>${v.toFixed(1)}×<button aria-label="Increase voice rate" data-inc="${p.key}">+</button></span></div>`;
  }).join('');
  for (const b of document.querySelectorAll('[data-pref]')) b.onclick = () => { const on = b.classList.toggle('on'); localStorage.setItem(b.dataset.pref, on ? '1' : '0'); b.setAttribute('aria-checked', on); };
  for (const s of document.querySelectorAll('[data-pref-sel]')) s.onchange = () => localStorage.setItem(s.dataset.prefSel, s.value);
  for (const b of document.querySelectorAll('[data-dec],[data-inc]')) b.onclick = () => {
    const key = b.dataset.dec || b.dataset.inc;
    const p = PREFS.find((x) => x.key === key);
    let v = Number(localStorage.getItem(key) || p.dflt) + (b.dataset.inc ? p.step : -p.step);
    v = Math.min(p.max, Math.max(p.min, Math.round(v * 10) / 10));
    localStorage.setItem(key, String(v));
    renderPrefs();
  };
}

function showTransport() {
  const label = $('#st-transport');
  if (!label) return;
  label.textContent = window.supercalmTransport || 'HTTPS / local';
  $('#st-reconnect').hidden = !window.supercalmTransport?.startsWith('HTTPS fallback');
}

export function init(el) {
  host = el;
  host.innerHTML = `
    <div class="sys st-wrap" data-st>
      <div class="sys-top">
        <div class="sys-heading"><h1>Settings</h1>
          <div class="st-search"><input type="search" data-st-search placeholder="Search all settings" autocomplete="off" aria-label="Search settings" /><button class="st-search-clear" data-st-clear type="button" aria-label="Clear search" hidden>×</button></div>
        </div>
        <nav class="sys-nav st-nav" data-st-nav aria-label="Settings section"></nav>
        <div data-st-matches role="status" hidden></div>
      </div>
      <div class="st-body">
      <section class="st-sec" id="st-tools" data-panel="Coding tools" data-search="cli agent codex claude coding tools upgrade update versions 版本 工具 升级">
        <div class="st-device-heading"><h2>Coding tools</h2><button class="dk-reply-btn" type="button" data-tool-refresh>Check versions</button></div>
        <p class="ob-fine">Updates affect new sessions only. Update all includes future devices and queues offline devices until they reconnect.</p>
        <div role="status"></div><div data-tool-list>Checking versions…</div>
      </section>
      <section class="st-sec" data-panel="Devices" id="st-devices" data-search="设备 配对 add pair connect mac bb1 bb2 execution devices ssh local SSD sessions migration">
        <div class="st-device-heading"><h2>Execution devices</h2><button class="dk-new" type="button" id="st-add-device" aria-expanded="false" aria-controls="st-device-pair">Add device</button></div><div id="st-devicecard"></div>
      </section>
      <section class="st-sec" id="st-agents" data-panel="Sign-in" data-st-agents data-search="agents access cli login authentication subscription proxy controller 登录 授权">
        <h2>Session access</h2>
        <div class="ob-card" id="st-authpath">Loading…</div>
        <h2>Controller sign-in &amp; tools</h2>
        <div class="ob-card" id="st-clis">Loading…</div>
      </section>
      <section class="st-sec" data-panel="Models" id="st-providers" data-st-providers data-search="模型 供应商 models api endpoints keys pricing openai anthropic aliyun">
        <h2>Models &amp; providers</h2>
        <div id="st-prov">loading…</div>
      </section>
      <section class="st-sec" data-panel="Voice" id="st-voice" data-st-voice data-search="语音 听写 speech tts stt dictation microphone spark nano ming omni">
        <h2>Voice</h2>
        <div id="st-voicecard">loading…</div>
      </section>
      <section class="st-sec" data-panel="Remote access" id="st-remote" data-st-remote data-search="网络 远程 屏幕共享 webrtc screen sharing remote desktop vnc unattended direct connection tailscale phone url network expose">
        <h2>Remote access</h2>
        <div class="ob-card" data-mac-access>Mac remote desktop</div>
        <div class="ob-card">
          <div class="ob-row"><b>Workspace connection</b><span class="ob-ver" id="st-transport" role="status"></span>
            <button class="dk-reply-btn" id="st-reconnect" type="button">Retry direct</button></div>
          <p class="ob-fine">Story, terminal and voice use WebRTC when connected. Opening the app and reconnecting require HTTPS.</p>
        </div>
        <div class="ob-card" id="st-screen">Private screen sharing</div>
        <div class="ob-card" id="st-remotecard">loading…</div>
      </section>
      <section class="st-sec" data-panel="Storage" id="st-storage" data-st-storage data-search="存储 磁盘 disk local remote spark smb nas files folders migration keychain storage device">
        <div class="st-device-heading"><h2>Storage</h2><a href="health#health-storage">Usage &amp; cleanup →</a></div>
        <div id="st-storagecard"></div>
      </section>
      <section class="st-sec" data-panel="Preferences" id="st-prefs" data-st-prefs data-search="偏好 通知 notifications autoplay quick keys voice rate interface">
        <h2>Preferences</h2>
        <div class="ob-card" id="st-prefscard"></div>
      </section>
      <div class="st-search-empty" data-st-empty hidden>No settings match that search.</div>
      </div>
    </div>`;

  showTransport();
  window.addEventListener('supercalm-transport', showTransport);
  $('#st-reconnect').onclick = () => window.dispatchEvent(new Event('supercalm-reconnect'));
  settingsNavigation(host.querySelector('[data-st]'));

  loadAgents(); loadProviders(); loadVoice(); loadRemote(); renderPrefs();
  teardownTools?.();
  teardownTools = mountToolSettings(host.querySelector('#st-tools'));
  teardownStorage?.();
  teardownStorage = mountStorageSettings(host.querySelector('#st-storagecard'));
  teardownExecution?.();
  teardownExecution = mountExecutionSettings(host.querySelector('#st-devicecard'));
}

export function teardown() {
  screen?.abort(); screen=null;
  window.removeEventListener('supercalm-transport', showTransport);
  teardownTools?.(); teardownTools = null;
  teardownExecution?.(); teardownExecution = null;
  teardownStorage?.();
  teardownStorage = null;
  searchObserver?.disconnect();
  searchObserver = null;
  host = null;
}
