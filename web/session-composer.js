// One Story surface and message composer for every session. Each workspace
// supplies delivery, tools, draft scope and its own run settings.
import { api, escapeHtml, wireMic } from './common.js';
import { glyph, installQuote, installTemplates } from './workspace-ui.js';
import { bindPrompts } from './workspace-actions.js';
import { installSessionViewportSync } from './session-viewport.js';

export function workspaceTabs({key,label,icon=key,description=label},extra='') {
  return `<div class="story-toggle workspace-tabs" data-story-toggle role="group" aria-label="Session workspace">
    <button data-mode="story" data-pane="story" type="button" title="Plain-language story of the session" aria-label="Story">${glyph('story')}<span>Story</span></button>
    <button data-mode="${key}" data-pane="${key}" type="button" title="${description}" aria-label="${label}">${glyph(icon)}<span>${label}</span></button>
    <button id="workspace-split" data-pane="split" type="button" title="Compare Story and ${label}" aria-label="Split" aria-pressed="false">${glyph('split')}<span>Split</span></button>
    ${extra}
  </div>`;
}

export const storyPanelMarkup=`<section id="story-panel" class="story-panel main-view-panel" data-main-panel="story" data-story-panel hidden aria-live="polite"></section>`;
export const storyFindMarkup=`<button type="button" id="story-find" class="story-find-toggle" aria-expanded="false" aria-controls="story-search-bar" aria-label="Find in Story" title="Find in Story">${glyph('search')}</button>`;
export const composerMarkup=`<div class="message-box footer-composer" id="message-box" aria-label="Message composer">
          <div id="composer-quote" hidden>${glyph('quote')}<button type="button" data-quote-text aria-expanded="false"></button><button type="button" data-unquote aria-label="Remove quote">×</button></div>
          <div id="composer-add-menu" hidden>
            <button type="button" data-choose-files>${glyph('attach')}Attach files</button>
            <span class="workspace-label">Task templates</span>
          </div>
          <div class="attachment-list" id="attachments" hidden></div>
          <textarea id="reply" rows="1" aria-label="Message" placeholder="Ask a follow-up or type / for templates…"></textarea>
          <div id="dictation-preview" hidden></div>
          <div class="composer-notice" id="composer-notice" role="status" aria-live="polite" hidden></div>
          <div class="composer-bottom">
            <div class="composer-options">
              <div class="composer-settings-popover" id="composer-settings-popover">
                <div class="composer-settings-head">
                  <span>Run settings</span>
                  <button type="button" id="composer-settings-close" aria-label="Close run settings">×</button>
                </div>
                <div class="settings composer-settings" id="s-settings" aria-busy="true">Loading settings…</div>
                <div id="run-notice" role="status" hidden></div>
              </div>
              <select id="composer-prompts" title="Insert an editable task template" aria-label="Insert a task template"><option value="">Templates</option></select>
              <button class="btn ghost icon-btn attach-btn attach-desktop" id="attach-desktop" type="button" aria-label="Attach files/images">+</button>
              <input id="file-input" type="file" multiple hidden />
            </div>
            <button class="composer-hint" id="composer-hint" type="button" title="How Enter behaves — click to switch" hidden></button>
            <div class="composer-actions">
              <button class="btn ghost icon-btn attach-btn attach-mobile" id="attach" type="button" aria-label="Attach files/images">+</button>
              <button class="composer-settings-toggle" id="composer-settings-toggle" type="button" aria-expanded="false" aria-label="Run settings" aria-controls="composer-settings-popover">${glyph('shield')}<span>Loading…</span>${glyph('down')}</button>
              <span class="composer-action-spacer"></span>
              <span class="mic-status" id="mic-status" role="status"></span>
              <button class="btn mic" id="mic" type="button" aria-label="Dictate"></button>
              <button class="btn ghost send-btn" id="send" type="button" aria-label="Send">↑</button>
            </div>
          </div>
        </div>`;

// All workspaces use these controls. Adapters supply the options they can
// actually apply, including fixed permissions on restricted runtimes.
export function settingSelect(label, key, options = '') {
  return `<label class="setting setting-select setting-${escapeHtml(key)}">${escapeHtml(label)}<select name="session-${escapeHtml(key)}" data-set="${escapeHtml(key)}" aria-label="${escapeHtml(label)}">${options}</select></label>`;
}

export const fixedSetting = (label, value) =>
  `<span class="setting"><span>${escapeHtml(label)}</span><span>${escapeHtml(value || 'Unavailable')}</span></span>`;

export function showRunSettings(toggle, { model, permission, effort }) {
  if (!toggle) return;
  toggle.dataset.permission = permission || '';
  toggle.innerHTML = glyph('shield') + '<span>' + escapeHtml(model || 'Model unavailable') + '</span>' + glyph('down');
  const title = ['Run settings', model, permission, effort].filter(Boolean).join(', ');
  toggle.setAttribute('aria-label', title);
  toggle.title = title;
}

export function fitSettingSelect(el) {
  if (el.dataset.set === 'model') for (const option of el.options) {
    option.title = option.textContent;
    option.textContent = option.textContent.replace(/\s*\(vision\)$/i, '');
  }
  const text = el.options[el.selectedIndex]?.textContent || el.value || '';
  // Safari insets the text by a few pixels. Reserve an extra character.
  const ch = Math.max(3, Math.min(54, text.length + 1));
  el.style.setProperty('--select-width', `${ch}ch`);
}

export function mountComposer({
  shell,id,signal:_sig,sendInput,updateSendState,revealDraft,fork,hint:agentHint,stt,
  onSize,onViewport,onOpenSettings,closeActions,onTyping,commands=()=>[],storage,onCloseSettings,
}) {
  const $=selector=>shell.querySelector(selector);
  const reply=$('#reply'),messageBox=$('#message-box'),fileInput=$('#file-input');
  const micBtn=$('#mic'),sendBtn=$('#send'),speechPreview=$('#dictation-preview');
  const attachBtns=[...messageBox.querySelectorAll('.attach-btn')];
  const draftKey=`aios_draft_${id}`;
  const quote=installQuote($('#composer-quote'),id,reply,storage);
  const finePointer=matchMedia('(pointer: fine)');
  $('#composer-settings-popover').append($('#composer-hint'));
  sendBtn.onclick=sendInput;

  attachBtns.forEach((btn) => {
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>';
  });
  sendBtn.innerHTML =
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';

  function closeAddMenu() {
    $('#composer-add-menu').hidden=true;
    attachBtns.forEach(btn=>btn.setAttribute('aria-expanded','false'));
  }

  function setComposerSettingsOpen(open) {
    const composer = $('#message-box');
    const trigger = $('#composer-settings-toggle');
    if (!composer || !trigger) return;
    if (open) {
      updatePopoverSpace();
      onOpenSettings?.();
      closePalette();
      closeAddMenu();
    }
    if (!open && composer.classList.contains('settings-open')) onCloseSettings?.();
    composer.classList.toggle('settings-open', open);
    trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  $('#composer-settings-toggle')?.addEventListener('click', (event) => {
    event.stopPropagation();
    closeActions?.();
    setComposerSettingsOpen(!$('#message-box')?.classList.contains('settings-open'));
  });
  window.addEventListener('aios:run-options', () => {
    revealDraft();
    setComposerSettingsOpen(true);
    $('#composer-settings-close').focus();
  }, { signal: _sig });
  $('#composer-settings-close')?.addEventListener('click', () => setComposerSettingsOpen(false));
  document.addEventListener('click', (event) => {
    if (!event.composedPath().includes($('#composer-settings-popover')) && !event.target.closest('#composer-settings-toggle, [data-run-options]')) setComposerSettingsOpen(false);
  }, { signal: _sig });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if ($('#message-box')?.classList.contains('settings-open')) event.preventDefault();
    closeActions?.();
    setComposerSettingsOpen(false);
  }, { signal: _sig });

  function replyHeightCap() {
    const viewportHeight = Number(window.visualViewport?.height || window.innerHeight || 800);
    return compactComposerQuery.matches
      ? Math.max(88, Math.min(180, Math.round(viewportHeight * 0.22)))
      : Math.max(160, Math.min(360, Math.round(viewportHeight * 0.42)));
  }

  function updatePopoverSpace() {
    const top = messageBox.getBoundingClientRect().top - (window.visualViewport?.offsetTop || 0);
    messageBox.style.setProperty('--menu-space', Math.max(88, top - 15) + 'px');
  }

  function autoExpandReply() {
    const field = speechPreview.hidden ? reply : speechPreview;
    field.style.height = 'auto';
    // Grow until the composer has used a useful share of the viewport, then scroll the text itself.
    // Unbounded growth pushed the action row (including Send) below the iPhone viewport.
    messageBox.classList.remove('long-draft');
    field.style.overflowY = 'hidden';
    const text = speechPreview.hidden ? reply.value : speechPreview.textContent;
    if (text && (text.includes('\n') || field.scrollHeight > 36)) messageBox.classList.add('long-draft');
    const desired = text ? Math.max(34, field.scrollHeight) : 34;
    const cap = replyHeightCap();
    field.style.height = Math.min(desired, cap) + 'px';
    field.style.overflowY = desired > cap ? 'auto' : 'hidden';
    updatePopoverSpace();
    updateSendState();
    onSize?.();
  }

  const compactComposerQuery = matchMedia('(max-width: 600px)');

  // ---- "/" command palette (composer) -----------------------------------------
  // Type "/" at the start of the message box to open a small menu (like Claude Code / Codex desktop).
  // Commands are derived live from the existing session-settings controls (#s-settings) + the action
  // buttons, so they always match what this session supports; applying one just drives that existing
  // control (no duplicated settings logic). A "/cmd" that isn't a known Supercalm command is offered as
  // "send to agent" — covering codex/claude's own line commands (/compact, …). For the agent's NATIVE
  // interactive menu, type "/" directly in the terminal.
  const palette = document.createElement('div');
  palette.className = 'cmd-palette';
  palette.hidden = true;
  document.body.appendChild(palette);
  _sig.addEventListener('abort',()=>palette.remove(),{once:true}); // body + position:fixed so the composer's overflow:auto can't clip it
  let paletteItems = [];
  let paletteSel = 0;
  const paletteOpen = () => !palette.hidden;

  function paletteCommands() {
    const cmds = [];
    const LABEL = { autonomy: 'permissions', effort: 'effort', model: 'model', orchestration: 'orchestration' };
    $('#s-settings')?.querySelectorAll('select[data-set]:enabled').forEach((sel) => {
      if (sel.closest('[hidden]')) return;
      const cur = sel.options[sel.selectedIndex]?.text || '';
      cmds.push({ name: LABEL[sel.dataset.set] || sel.dataset.set, hint: cur, run: () => { setComposerSettingsOpen(true); sel.focus(); try { sel.showPicker ? sel.showPicker() : sel.click(); } catch { sel.click(); } } });
    });
    const fast = $('#s-settings')?.querySelector('button[data-toggle="fastMode"]');
    if (fast) cmds.push({ name: 'fast', hint: fast.getAttribute('aria-pressed') === 'true' ? 'on' : 'off', run: () => fast.click() });
    cmds.push(...commands());
    // saved prompt snippets (quick-insert) + the manager
    snippets.forEach((s) => cmds.push({ name: s.name, hint: 'snippet', snippet: s }));
    cmds.push({ name: 'snippets', hint: 'manage saved prompts', run: () => openSnippetManager() });
    return cmds;
  }

  function renderPalette() {
    palette.innerHTML = paletteItems
      .map((it, i) => `<div class="cmd-item ${i === paletteSel ? 'sel' : ''}" data-i="${i}"><span class="cmd-name">/${escapeHtml(it.name)}</span>${it.hint ? `<span class="cmd-hint">${escapeHtml(it.hint)}</span>` : ''}</div>`)
      .join('');
    palette.querySelectorAll('.cmd-item').forEach((el) => {
      el.onmousedown = (e) => { e.preventDefault(); applyPalette(Number(el.dataset.i)); }; // mousedown keeps reply focused
    });
  }

  function closePalette() { palette.hidden = true; paletteItems = []; }

  function applyPalette(i) {
    const it = paletteItems[i];
    if (!it) return;
    closePalette();
    if (it.send) return sendInput(); // unknown "/cmd" -> send the whole line to the agent
    if (it.snippet) return insertSnippet(it.snippet.body); // saved prompt -> drop into the composer to edit/send
    reply.value = '';
    autoExpandReply();
    persistDraft(); // the "/cmd" was consumed by a setting, not typed text — drop it from the saved draft
    it.run();
  }

  function syncPalette() {
    const m = /^\/(\S*)$/.exec(reply.value); // leading "/" and no space yet
    if (!m) { if (paletteOpen()) closePalette(); return; }
    closeAddMenu();
    setComposerSettingsOpen(false);
    const q = m[1].toLowerCase();
    const matches = paletteCommands().filter((c) => c.name.startsWith(q));
    paletteItems = matches.length ? matches : [{ name: reply.value.slice(1) || '…', hint: 'send to agent', send: true }];
    paletteSel = 0;
    renderPalette();
    const r = messageBox.getBoundingClientRect(); // anchor just above the composer
    palette.style.left = `${Math.round(r.left)}px`;
    palette.style.width = `${Math.round(r.width)}px`;
    palette.style.bottom = `${Math.round(window.innerHeight - r.top + 6)}px`;
    palette.hidden = false;
  }

  // ---- composer history + crash-proof draft -----------------------------------
  // Shell-style recall: ArrowUp/Down cycle previously-sent messages for THIS session. The unsent draft is
  // stashed the moment you step into history and brought back the instant you arrow down past the newest
  // entry — so an accidental arrow can never eat what you typed. The live draft is also mirrored to
  // the draft store on every keystroke, so a refresh/crash/tab-close never loses a single word. Recall only
  // fires when the "/" palette is closed and the caret sits on the first/last line, so multi-line editing and
  // the palette both keep working untouched. (cmdHistory — not `history` — to avoid shadowing window.history.)

  const HIST_KEY = `aios_hist_${id}`;
  const HIST_MAX = 200;
  let cmdHistory = [];
  let histIdx = null; // null = editing the live draft; otherwise an index into cmdHistory
  let histStash = ''; // the live draft, parked here while you browse history
  try { cmdHistory = (JSON.parse((storage || localStorage).getItem(HIST_KEY) || '[]') || []).filter((x) => typeof x === 'string'); } catch {}

  function persistDraft() {
    // Save the REAL unsent draft, never a peeked history entry: while navigating that's the stash.
    const v = histIdx === null ? reply.value : histStash;
    try { v ? (storage || localStorage).setItem(draftKey, v) : (storage || localStorage).removeItem(draftKey); } catch {}
  }
  function rememberHistory(text) {
    const t = String(text || '').trim();
    if (t && cmdHistory[cmdHistory.length - 1] !== t) { // dedupe consecutive repeats, like a shell
      cmdHistory.push(t);
      if (cmdHistory.length > HIST_MAX) {
        cmdHistory = cmdHistory.slice(-HIST_MAX);
        if (histIdx !== null) histIdx = Math.max(0, histIdx - 1);
      }
      try { (storage || localStorage).setItem(HIST_KEY, JSON.stringify(cmdHistory)); } catch {}
    }
  }
  function pushHistory(text) {
    rememberHistory(text);
    histIdx = null;
    histStash = '';
    try { (storage || localStorage).removeItem(draftKey); } catch {}
  }

  function setComposer(val) {
    reply.value = val ?? '';
    autoExpandReply();
    const n = reply.value.length;
    try { reply.setSelectionRange(n, n); } catch {} // caret to end, like a recalled shell line
  }
  function caretAtFirstLine() {
    return reply.selectionStart === reply.selectionEnd && !reply.value.slice(0, reply.selectionStart).includes('\n');
  }
  function caretAtLastLine() {
    return reply.selectionStart === reply.selectionEnd && !reply.value.slice(reply.selectionEnd).includes('\n');
  }
  function historyPrev() { // ArrowUp -> older
    if (!cmdHistory.length) return;
    if (histIdx === null) { histStash = reply.value; histIdx = cmdHistory.length; } // entering history: park the draft
    histIdx = Math.max(0, histIdx - 1);
    setComposer(cmdHistory[histIdx]);
  }
  function historyNext() { // ArrowDown -> newer; stepping past the newest restores the parked draft
    if (histIdx === null) return;
    histIdx += 1;
    if (histIdx >= cmdHistory.length) { histIdx = null; setComposer(histStash); }
    else setComposer(cmdHistory[histIdx]);
  }
  // Restore the active scope on mount or an explicit version change.
  function restoreDraft() {
    closePalette();
    histIdx=null;
    histStash='';
    let saved='';
    try { saved=(storage || localStorage).getItem(draftKey) || ''; } catch {}
    setComposer(saved);
    lastFreeText=saved;
    quote.restore();
  }
  // ---- composer parity: Enter-to-send, send-key hint, paste-to-file, saved snippets ----------------
  // Match the muscle memory of the Claude / ChatGPT composers so switching to Supercalm feels seamless.
  const hintEl = $('#composer-hint');
  // Keep a desktop preference from changing Return on the touch keyboard.
  const enterPreference = () => finePointer.matches ? 'aios_enter_sends' : 'aios_touch_enter_sends';
  let enterSends;
  let lastFreeText = reply.value || ''; // most recent NON-slash draft — seeds "save as snippet"
  let snippets = [];
  function renderSendHint() {
    const saved = localStorage.getItem(enterPreference());
    enterSends = saved === null ? finePointer.matches : saved === '1';
    if (!hintEl) return;
    hintEl.hidden = false;
    hintEl.setAttribute('aria-pressed', String(enterSends));
    hintEl.textContent = 'Send with Enter';
    let help = $('#run-help');
    if (!help) {
      help = document.createElement('small');
      help.id = 'run-help';
      hintEl.after(help);
    }
    help.textContent = enterSends ? 'Enter sends. Shift+Enter adds a line.' : 'Enter adds a line. ⌘ / Ctrl+Enter sends.';
  }
  if (hintEl)
    hintEl.onclick = () => {
      enterSends = !enterSends;
      try { localStorage.setItem(enterPreference(), enterSends ? '1' : '0'); } catch {}
      renderSendHint();
    };

  // Saved prompt snippets — stored server-side (cross-device), surfaced as "/name" in the command palette.
  async function loadSnippets() {
    try { const r = await api('api/snippets',{signal:_sig}); snippets = Array.isArray(r?.snippets) ? r.snippets : []; } catch {}
  }
  function insertSnippet(body) {
    histIdx = null;
    setComposer(body || '');
    persistDraft();
    reply.focus();
  }
  function openSnippetManager() {
    const overlay = document.createElement('div');
    overlay.className = 'modal';
    overlay.innerHTML = `<div class="box">
        <h3>Saved prompts</h3>
        <label for="sn-name">Name</label>
        <input id="sn-name" maxlength="80" placeholder="tests" autocomplete="off" />
        <label for="sn-body">Prompt</label>
        <textarea id="sn-body" rows="4" placeholder="run the tests and report any failures"></textarea>
        <div class="row"><button class="btn" id="sn-save">Save</button><span class="msg" id="sn-msg"></span><button class="btn ghost" id="sn-close" style="margin-left:auto">Close</button></div>
        <div class="snippet-list" id="sn-list"></div>
      </div>`;
    document.body.appendChild(overlay);
    const q = (s) => overlay.querySelector(s);
    q('#sn-body').value = lastFreeText || ''; // seed with what you just typed, so "save this prompt" is one step
    const close = () => overlay.remove();
    _sig.addEventListener('abort',close,{once:true});
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    q('#sn-close').onclick = close;
    const renderList = () => {
      q('#sn-list').innerHTML = snippets.length
        ? snippets
            .map(
              (s) =>
                `<div class="snippet-item"><div class="snippet-meta"><b>/${escapeHtml(s.name)}</b><span>${escapeHtml((s.body || '').replace(/\s+/g, ' ').slice(0, 90))}</span></div><button class="btn sm" data-ins="${escapeHtml(s.id)}">Insert</button><button class="btn ghost sm" data-del="${escapeHtml(s.id)}" title="Delete">✕</button></div>`,
            )
            .join('')
        : '<div class="msg">No saved prompts yet — add one above.</div>';
      q('#sn-list').querySelectorAll('[data-ins]').forEach((b) => (b.onclick = () => { const s = snippets.find((x) => x.id === b.dataset.ins); if (s) { insertSnippet(s.body); close(); } }));
      q('#sn-list').querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
        try { await api(`api/snippets/${encodeURIComponent(b.dataset.del)}`, { method: 'DELETE' }); await loadSnippets(); renderList(); }
        catch (err) { q('#sn-msg').textContent = 'Delete failed: ' + err.message; q('#sn-msg').className = 'msg err'; }
      }));
    };
    q('#sn-save').onclick = async () => {
      const name = q('#sn-name').value.trim();
      const body = q('#sn-body').value;
      const msg = q('#sn-msg');
      if (!name || !body.trim()) { msg.textContent = 'Name and prompt are required.'; msg.className = 'msg err'; return; }
      try {
        await api('api/snippets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, body }) });
        q('#sn-name').value = '';
        await loadSnippets();
        renderList();
        msg.textContent = 'Saved.'; msg.className = 'msg';
      } catch (err) { msg.textContent = 'Save failed: ' + err.message; msg.className = 'msg err'; }
    };
    renderList();
    setTimeout(() => q('#sn-name').focus(), 30);
  }

  reply.addEventListener('input', () => {
    histIdx = null;
    autoExpandReply();
    syncPalette();
    persistDraft();
    if (reply.value.trim()) onTyping?.(); // you're composing -> ask the supervisor to stand down
    if (!reply.value.startsWith('/')) lastFreeText = reply.value; // remember real prose, not a "/command"
  });
  bindPrompts($('#composer-prompts'), reply);
  $('#composer-prompts').addEventListener('change', () => setComposerSettingsOpen(false));
  reply.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (paletteOpen()) {
      if (e.key === 'ArrowDown') { e.preventDefault(); paletteSel = Math.min(paletteSel + 1, paletteItems.length - 1); renderPalette(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); paletteSel = Math.max(paletteSel - 1, 0); renderPalette(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); applyPalette(paletteSel); return; }
      if (e.key === 'Escape') { e.preventDefault(); closePalette(); return; }
    }
    // terminal-style history recall — only when the palette is closed, no modifier is held, and the caret is
    // at the edge line (so Up/Down still move within a multi-line draft; only the boundary recalls history).
    if (!paletteOpen() && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing) {
      if (e.key === 'ArrowUp' && cmdHistory.length && caretAtFirstLine()) { e.preventDefault(); historyPrev(); return; }
      if (e.key === 'ArrowDown' && histIdx !== null && caretAtLastLine()) { e.preventDefault(); historyNext(); return; }
    }
    // Enter-to-send (matches Claude/ChatGPT): on desktop Enter sends and Shift+Enter makes a newline; the
    // toggle (the send-key hint) flips to Cmd/Ctrl+Enter for people who'd rather Enter stay a newline.
    // Cmd/Ctrl+Enter ALWAYS sends in either mode. Touch defaults to a newline unless explicitly changed.
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && !paletteOpen()) {
      if (e.metaKey || e.ctrlKey) { e.preventDefault(); sendInput(); return; }
      if (enterSends && !e.shiftKey && !e.altKey) { e.preventDefault(); sendInput(); return; }
    }
  });
  reply.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== reply) closePalette(); }, 120));
  installTemplates($('#composer-add-menu'), $('#composer-prompts'), fileInput, attachBtns, _sig, () => {
    updatePopoverSpace();
    closePalette();
    setComposerSettingsOpen(false);
  });
  window.addEventListener('aios:story-action', ({detail}) => {
    if (detail?.sessionId !== id || typeof detail.text !== 'string' || (!detail.text.trim() && !(detail.action === 'resend' && detail.attachments?.length))) return;
    if (detail.action === 'fork') return void fork(detail);
    revealDraft();
    if (detail.action === 'quote') {
      quote.set(detail);
      reply.focus();
    } else if (detail.action === 'resend' && detail.author === 'You') {
      void sendInput({ resend: detail });
    }
  }, { signal: _sig });

  let lastComposerWidth = -1;
  const composerObserver = new ResizeObserver(([entry]) => {
    if (!entry || entry.contentRect.width === lastComposerWidth) return;
    lastComposerWidth = entry.contentRect.width;
    autoExpandReply();
  });
  composerObserver.observe(messageBox);
  _sig.addEventListener('abort',()=>composerObserver.disconnect(),{once:true});
  addEventListener('resize', autoExpandReply, { signal: _sig });
  installSessionViewportSync({
    shell,
    input: reply,
    signal: _sig,
    onLayout: () => {
      autoExpandReply();
      onViewport?.();
    },
  });
  compactComposerQuery.addEventListener?.('change', autoExpandReply, { signal: _sig });
  // Render tentative words in the same grid cell. The real textarea remains
  // the sole source for keyboard edits, draft persistence and delivery.
  function hideDictationPreview() {
    speechPreview.hidden = true;
    speechPreview.replaceChildren();
    autoExpandReply();
  }
  speechPreview.onclick = () => { hideDictationPreview(); reply.focus(); };
  const mic=wireMic(micBtn, reply, $('#mic-status'), {
    inline(phase, preview) {
      if (phase === 'idle') {
        delete messageBox.dataset.dictating;
        if (!speechPreview.hidden) hideDictationPreview();
      } else {
        // Safari may leave the textarea focused when the microphone is tapped.
        if (phase === 'starting') reply.blur();
        messageBox.dataset.dictating = phase;
        if (preview && !reply.matches(':focus')) {
          if (!preview.spoken) return hideDictationPreview();
          const spoken = document.createElement('span');
          spoken.textContent = preview.spoken;
          speechPreview.replaceChildren(preview.before, spoken, preview.after);
          speechPreview.hidden = false;
          autoExpandReply();
          speechPreview.scrollTop = spoken.offsetTop + spoken.offsetHeight - speechPreview.clientHeight + 6;
        }
      }
      updateSendState();
    },
    signal: _sig,
    hint: agentHint,
    stt, // ground STT in THIS session's task/project context
  }); // tap once to record, again to transcribe; ?agent= matches THIS session's agent for STT
  autoExpandReply();

  renderSendHint(); // now that finePointer exists: show the send-key hint (desktop) and reflect the toggle
  finePointer.addEventListener?.('change', renderSendHint, { signal: _sig });
  loadSnippets(); // populate the "/" palette's saved prompts

  if(!reply.value)restoreDraft();
  window.addEventListener('pagehide',persistDraft,{signal:_sig});
  return {quote,mic,setComposer,setComposerSettingsOpen,autoExpandReply,restoreDraft,
    pushHistory,rememberHistory,persistDraft,hasHistory:text=>cmdHistory.includes(text),
    draft:()=>histIdx===null?reply.value:histStash,recalling:()=>histIdx!==null,
    endRecall:()=>{histIdx=null;histStash='';}};
}
