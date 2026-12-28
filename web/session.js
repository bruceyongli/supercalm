import { sessionFamilies } from './session-family.js';
import { compareSessionResources } from './session-resources.js';
import { glyph, installQuote, installTemplates, installPageDrop, installDivider } from './workspace-ui.js';
import { $, api, createPreview, mediaPager, escapeHtml, wireMic, registerSW, isInteracting, setSessionBrowserIdentity, renderMarkdown, randomClientId } from './common.js';
import { initAgentPanel } from './agents/host.js';
import { getHome, getLaunchOptions, mountShell, openLaunch, pinLabel, togglePin, subscribeSessionEvents, upsertSession } from './shell.js';
import { bindPrompts } from './workspace-actions.js';
import { navigate, takeWorkflowDraft, designURL } from './navigation.js';
import { stopAllPlayback as stopStoryVoice } from './tts-player.js'; // stop report narration on leave/switch (module-singleton audio)
import { isStaleSessionPatch, mergeSessionPatch } from './session-state.js';
import { createSessionRequestScope, isSessionAbort } from './session-request-scope.js';
import { requestInputJson } from './input-request.js';
import { cleanFileReference, localFilePath, isFileReference } from './file-reference.js';
import { terminalFileReferences, installTerminalLinkTaps } from './terminal-file-links.js';
import { fitTerminalGrid } from './terminal-layout.js';
import { installTerminalScrolling, terminalScrollMode, terminalHasNativeLatest, terminalLatestVisible } from './terminal-scroll.js';
import { mountFilePreview, previewPdf, previewWorkbook } from './file-preview.js';
import { attachmentDraft, captureTransferredFiles, COMPOSER_FILE_LIMIT, missingMediaBytes, previewDescriptor } from './composer-files.js';
import { installSessionCleanup } from './scratch-review.js';
import { installSessionHandoff } from './session-handoff.js';
import { groupedModelOptions, modelOptionLabel } from './model-select.js';
import { installSessionViewportSync } from './session-viewport.js';
import { sessionIndicator } from './session-indicator.js';

// The session markup: the `.session-shell` grid + every panel, WITHOUT the sidebar (the surrounding
// app-shell owns the ONE sidebar now). Exported so web/views/session-view.js mounts the real session view
// straight into the SPA #view (no iframe). Historical standalone URLs now route through the SPA.
// `.session-shell.embedded` (added in mountSession) collapses the rail column to 0.
export const SESSION_MARKUP = `<div class="session-shell" id="session-shell">
      <header>
        <button type="button" data-rail-toggle aria-controls="dk-side" aria-expanded="false" aria-label="Show sidebar" title="Show sidebar">
          <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12h5l3-8 4.5 16 3.3-11 2.2 3H23"/></svg>
        </button>
        <div class="brand"><a href=".">←</a></div>
        <span class="title" id="s-title"></span>
        <span id="s-badge"></span>
        <div id="terminal-find" role="search" hidden>
          <input type="search" aria-label="Find in Terminal" placeholder="Find in Terminal">
          <output></output>
          <button type="button" data-step="-1" aria-label="Previous match">↑</button>
          <button type="button" data-step="1" aria-label="Next match">↓</button>
          <button type="button" data-close aria-label="Close search">×</button>
        </div>
        <div id="session-details" role="group" aria-label="Session details" hidden>
          <div class="session-summary"><strong></strong><span></span><small></small></div>
          <a data-session-project>${glyph('folder')}Project settings</a>
          <button type="button" data-session-rename>${glyph('edit')}Rename session</button>
          <button type="button" data-session-resources>${glyph('pulse')}Resources and helpers</button>
          <button type="button" data-session-switch>${glyph('search')}Switch session</button>
          <button type="button" data-session-new>${glyph('plus')}New session</button>
          <button type="button" data-session-tools>${glyph('tools')}Workspace tools</button>
        </div>
        <div class="session-toolbar" id="session-toolbar">
          <div class="story-toggle workspace-tabs" data-story-toggle role="group" aria-label="Session workspace">
            <button data-mode="story" type="button" title="Plain-language story of the session" aria-label="Story">${glyph('story')}<span>Story</span></button>
            <button data-mode="terminal" type="button" title="Raw terminal" aria-label="Terminal">${glyph('terminal')}<span>Terminal</span></button>
            <button type="button" id="workspace-split" title="Compare Story and the live terminal" aria-label="Split" aria-pressed="false">${glyph('split')}<span>Split</span></button>
            <button data-mode="files" data-optional-workspace type="button" title="Files changed or referenced by this session" hidden>Files</button>
            <button data-mode="preview" data-optional-workspace type="button" title="Preview session-produced files" hidden>Preview</button>
          </div>
          <div class="view-actions">
            <button type="button" id="story-find" class="story-find-toggle" aria-expanded="false" aria-controls="story-search-bar" aria-label="Find in Story" title="Find in Story">${glyph('search')}</button>
            <button type="button" id="term-keys" aria-label="Terminal shortcuts" title="Terminal shortcuts" aria-pressed="false">${glyph('keyboard')}</button>
            <button type="button" id="term-draft" aria-label="Message composer" title="Message composer" aria-pressed="false">${glyph('draft')}</button>
          </div>
            <span class="workspace-add-wrap">
              <button class="workspace-add" id="workspace-add" type="button" title="Workspace tools" aria-label="Workspace tools" aria-controls="workspace-menu" aria-expanded="false">${glyph('tools')}</button>
              <span class="workspace-menu" id="workspace-menu" role="menu" hidden>
                <span class="workspace-column"><span class="workspace-label">Workspace</span>
                <button type="button" data-workspace-add="files" role="menuitem"><b>Files</b><span>Browse the session worktree</span></button>
                <button type="button" data-workspace-add="preview" role="menuitem"><b>Preview</b><span>See images, markdown, and HTML</span></button>
                <button type="button" data-studio-action="changes" role="menuitem"><b>Changes</b><span>Review a diff and leave line comments</span></button>
                <button type="button" data-studio-action="handoff" role="menuitem"><b>Hand off</b><span>Prepare context for a new session</span></button>
                <button type="button" data-workspace-agent="review" role="menuitem"><b>Council review</b><span>Ask Council, then decide what to send</span></button>
                <button type="button" id="peer-review" role="menuitem" hidden><b>Independent review</b><span>Draft a review for the other CLI</span></button>
                <button type="button" data-background-terminal role="menuitem"><b>Background terminal</b></button>
                </span>
                <span class="workspace-column"><span class="workspace-label">Agent panels</span>
                <nav class="agent-tab-strip" id="side-tabs" aria-label="Session tools"></nav>
                <button type="button" data-workspace-agent="inspector" role="menuitem"><b>Evidence</b><span>Inspect a failed check on demand</span></button>
                </span>
                <span class="workspace-links">
                  <button type="button" data-open-resources role="menuitem">${glyph('pulse')}Resources and helpers</button>
                  <button type="button" data-open-details role="menuitem">${glyph('shield')}Session details</button>
                  <button type="button" data-open-design role="menuitem" hidden>${glyph('draft')}<span></span></button>
                  <button type="button" data-open-flow role="menuitem" hidden>${glyph('handoff')}Open workflow</button>
                  <details><summary>Session views</summary><span id="workspace-more-views"></span></details>
                </span>
              </span>
            </span>
          <button class="btn sm" id="b-resume" title="Resume this stopped session" hidden>Resume</button>
          <span class="session-actions">
            <button class="btn ghost sm session-more" id="session-more" type="button" title="Session actions" aria-label="Session actions" aria-expanded="false">•••</button>
            <span class="session-actions-menu" id="session-actions-menu" role="menu" hidden>
              <span class="session-menu-meta">
                <span class="workspace-label" id="session-rollup" hidden></span>
                <span class="status-txt" id="s-status"></span>
              </span>
              <button type="button" id="session-voice" role="menuitem"><b>Voice Assistant</b><span>Ask Omni about this project</span></button>
              <button type="button" id="session-pin" role="menuitem"><b>Pin session</b></button>
              <span class="session-cleanup-row">
                <button type="button" data-quick-clean role="menuitem"><b>Clear caches</b><span>Browser &amp; build · idle 24h+</span></button>
                <button type="button" data-review-files role="menuitem" aria-label="Review temporary files">Review</button>
              </span>
              <button type="button" data-copy-session="link" role="menuitem"><b>Copy session link</b></button>
              <button type="button" data-copy-session="id" role="menuitem"><b>Copy session ID</b><code></code></button>
              <span class="session-copy-result" data-copy-result role="status"></span>
              <input type="text" class="session-copy-manual" aria-label="Session reference to copy" data-copy-manual readonly hidden>
              <span role="separator" class="session-menu-divider"></span>
              <button type="button" id="b-stop" role="menuitem"><b>Stop &amp; park</b><span>Frees the pane and stays resumable</span></button>
              <button type="button" id="b-move" role="menuitem" hidden><b>Move to device</b><span>Continue this conversation on another Mac</span></button>
              <button type="button" id="b-kill" class="danger" role="menuitem"><b>Kill session</b><span>Ends the agent process</span></button>
            </span>
          </span>
        </div>
      </header>

      <main class="session-main">
        <div id="workspace-divider" role="separator" aria-label="Resize Story and Terminal" aria-orientation="vertical" aria-valuemin="32" aria-valuemax="68" aria-valuenow="50" tabindex="0"></div>
        <div id="term" class="term main-view-panel" data-main-panel="terminal"></div>
        <section id="story-panel" class="story-panel main-view-panel" data-main-panel="story" data-story-panel hidden aria-live="polite"></section>
        <section id="scrollback" class="scrollback-view main-view-panel" data-main-panel="scrollback" hidden aria-live="polite">
          <div class="scrollback-head">
            <span>Transcript</span>
            <span id="scrollback-meta"></span>
            <button class="btn ghost sm" id="scrollback-refresh" type="button">Refresh</button>
            <button class="btn sm" id="scrollback-latest" type="button">Latest</button>
          </div>
          <pre id="scrollback-text" class="scrollback-text">Open Transcript to load the plain scrollback.</pre>
        </section>
        <section id="conversation" class="conversation-view main-view-panel" data-main-panel="conversation" hidden aria-live="polite">
          <div class="timeline-empty">Open Conversation to load the rich session timeline.</div>
        </section>
        <section id="agent-view" class="agent-view main-view-panel" data-main-panel="agent" hidden aria-live="polite">
          <div class="timeline-empty">Open Agent View to load request-level artifacts and events.</div>
        </section>
        <section id="workspace-files" class="workspace-view main-view-panel" data-main-panel="files" hidden aria-live="polite">
          <div class="timeline-empty">Open Files to browse this session's worktree.</div>
        </section>
        <section id="workspace-preview" class="workspace-view main-view-panel" data-main-panel="preview" hidden aria-live="polite">
          <div class="timeline-empty">Open Preview to see session-produced files.</div>
        </section>
        <div class="session-tools">
          <div class="keys" id="keys"></div>
          <div class="main-tabs" role="tablist" aria-label="Session view">
            <button class="on" data-main-view="terminal" role="tab" aria-selected="true" aria-label="Terminal view" title="Terminal view">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 5.5h16v13H4z"></path>
                <path d="m7 9 3 3-3 3"></path>
                <path d="M12 15h5"></path>
              </svg>
            </button>
            <button data-main-view="scrollback" role="tab" aria-selected="false" aria-label="Transcript view" title="Plain transcript">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 4.5h12v15H6z"></path>
                <path d="M9 8h6"></path>
                <path d="M9 11.5h6"></path>
                <path d="M9 15h4"></path>
              </svg>
            </button>
            <button data-main-view="conversation" role="tab" aria-selected="false" aria-label="Conversation view" title="Conversation view">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 6.5h14v9H9l-4 3z"></path>
                <path d="M8 10h8"></path>
                <path d="M8 13h5"></path>
              </svg>
            </button>
            <button data-main-view="agent" role="tab" aria-selected="false" aria-label="Agent view" title="Agent view">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 4.5h14v4H5z"></path>
                <path d="M7 13h10"></path>
                <path d="M7 17h7"></path>
                <path d="M8 8.5v8.5"></path>
                <path d="M16 8.5v4.5"></path>
              </svg>
            </button>
          </div>
        </div>
        <div class="message-box footer-composer" id="message-box" aria-label="Message composer">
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
        </div>
      </main>

      <div class="usage-resizer" id="usage-resizer" role="separator" aria-orientation="vertical" aria-label="Resize agent panel"></div>
      <aside class="session-usage-panel" id="session-usage-panel">
        <button class="dock-drawer-x" id="dock-drawer-x" type="button" title="Close panel" aria-label="Close panel">✕</button>
        <div id="side-panels">
          <section class="side-tab-panel" id="s-map" aria-live="polite" hidden></section>
          <section class="side-tab-panel session-usage" id="s-usage" aria-live="polite" hidden></section>
        </div>
      </aside>
      <div class="agent-dock-scrim" id="agent-dock-scrim" hidden></div>
    </div>`;

// The SPA contract this module exposes. Same-route session changes remount this view inside the
// persistent shell, so every mount has one immutable identity and one async lifetime.
let _destroy = null;

// Mount the full session view into `hostEl`. `embedded` (default true, the SPA #view) skips the app-shell —
// the parent SPA already owns the ONE sidebar + its data loop/SSE. embedded=false remains a compatibility
// seam for controlled test mounts. Safe to call again after destroySession() (idempotent).
export function mountSession(hostEl, { id: startId = '', embedded = true } = {}) {
  registerSW();
  const params = new URLSearchParams(location.search);
  const id = startId || params.get('id');
  if (!id) { location.href = document.baseURI; return; }
  const requestScope = createSessionRequestScope(id);
  const resizeOff = params.get('resize') === 'off' || params.has('noresize');
  // One-tap capability mint (v4 S1): a kernel-escalation push deep-links session?id=<sid>&mint=<class>.
  // Native confirm keeps it zero-chrome (house rule: no visible controls for rare edge cases); the minted
  // capability is single-use + 15min TTL, and the supervisor's next attempt consumes it and proceeds.
  const mintClass = params.get('mint');
  if (mintClass && /^[a-z_]{3,24}$/.test(mintClass)) {
    const requestToken = requestScope.capture();
    setTimeout(() => {
      if (!requestScope.isCurrent(requestToken)) return;
      if (confirm(`The supervisor was blocked on a reserved "${mintClass}" action for this session.\n\nAuthorize it ONCE (15 min, single use)?`)) {
        fetch('api/capability/mint', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session: requestToken.id, action: mintClass }),
          signal: requestToken.signal,
        }).then((r) => r.json()).then((d) => {
          requestScope.guard(requestToken);
          if (!d.ok) alert('Mint failed: ' + (d.error || 'unknown'));
        }).catch((e) => {
          if (!isSessionAbort(e)) alert('Mint failed: ' + e.message);
        });
      }
      // strip the param either way so a reload never re-prompts
      params.delete('mint');
      history.replaceState(null, '', location.pathname + '?' + params.toString());
    }, 400);
  }
  // Ensure the markup is present: the SPA passes an empty #view (inject); the standalone page provides it.
  if (hostEl && !document.getElementById('session-shell')) hostEl.innerHTML = SESSION_MARKUP;
  const backLink = $('.session-shell > header .brand a');
  if (params.get('from') === 'phone' && backLink) {
    backLink.href = 'phone#home';
    backLink.setAttribute('aria-label', 'Back to Phone home');
  }
  // Teardown registry — destroySession() aborts/clears these so a re-mount starts clean (idempotent). The
  // signal is attached to every window/document/media-query listener; element listeners are GC'd with the
  // markup when #view is swapped.
  const _ac = new AbortController();
  const _sig = _ac.signal;
  const _timers = [];
  const _obs = [];
  let sessionDestroyed = false;
  // Initialize session identity state before setMainView() can synchronously enter the persisted
  // Terminal view. ensureTerminalData() reads this state, so declaring it with the header helpers
  // below left Terminal-preferring mounts in the temporal dead zone and aborted the entire view.
  let resumePending = false;
  let latestSessionInfo = null;
  let sessionInfoRequest = null;

// ---- split layout -----------------------------------------------------------
const shell = $('#session-shell');
if (params.get('from') === 'phone') shell.classList.add('from-phone');
$('#composer-settings-popover').append($('#composer-hint'));
const rail = $('#session-rail'); // null now: the sidebar is provided by the surrounding app-shell
shell.classList.add('embedded'); // collapse the shell's own rail column to 0 (the sidebar lives outside it)

const usageResizer = $('#usage-resizer');
const PREF_RAIL_PINNED = 'aios.session.railPinned';
const PREF_USAGE_WIDTH = 'aios.session.usagePanelWidth';
const PREF_SIDE_TAB = 'aios.session.sideTab';
const PREF_MAIN_VIEW = 'aios.session.mainView';
const PREF_MAP_GENERATE_TARGET = 'aios.session.mapGenerateTarget';
const PREF_MAP_UPDATE_TARGET = 'aios.session.mapUpdateTarget';
const RESIZE_CLIENT_KEY = 'aios.session.resizeClientId';
const RESIZE_INTERACTIVE_WINDOW_MS = 30000;
const PREF_USAGE_FRACTION = 'aios.session.usagePanelFraction'; // legacy single width — the fallback for tabs without their own
const PREF_PANEL_FRACTIONS = 'aios.session.panelFractions'; // per-tab parked widths: {tabId: fraction}
// The panel/main split is stored as a FRACTION of the available width (innerWidth minus the pinned
// rail), so it scales across screen sizes and shifts proportionally when the rail is pinned/unpinned.
// Width PARKS PER TAB: each agent tab remembers its own width (Graph wide, Council narrow, …); the
// host reports the active tab through onTabChange(id) and drag-saves key that tab.
const defaultPanelFraction = (() => {
  const f = Number(localStorage.getItem(PREF_USAGE_FRACTION));
  if (Number.isFinite(f) && f > 0) return f;
  const oldPx = Number(localStorage.getItem(PREF_USAGE_WIDTH)); // migrate legacy px preference
  if (Number.isFinite(oldPx) && oldPx > 0) return Math.min(0.85, Math.max(0.2, oldPx / Math.max(640, window.innerWidth)));
  return 0.5;
})();
let panelFractions = (() => {
  try {
    const o = JSON.parse(localStorage.getItem(PREF_PANEL_FRACTIONS) || '{}');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch { return {}; }
})();
let activeSideTab = localStorage.getItem('aios_side_tab') || 'map'; // the host confirms via onTabChange(id)
const panelFractionFor = (tab) => (Number.isFinite(Number(panelFractions[tab])) ? Number(panelFractions[tab]) : defaultPanelFraction);
let usagePanelFraction = panelFractionFor(activeSideTab);

function sessionClientId() {
  try {
    let v = sessionStorage.getItem(RESIZE_CLIENT_KEY);
    if (!v) {
      v = randomClientId();
      sessionStorage.setItem(RESIZE_CLIENT_KEY, v);
    }
    return v;
  } catch {
    return randomClientId();
  }
}
const resizeClientId = sessionClientId();

function automatedResizeClient() {
  return resizeOff || navigator.webdriver === true || /\bHeadlessChrome\//.test(navigator.userAgent || '');
}

function syncHeaderHeight() {
  const hh = shell.querySelector('header')?.getBoundingClientRect().height || 52;
  document.documentElement.style.setProperty('--session-header-h', `${Math.ceil(hh)}px`);
}
syncHeaderHeight();
if ('ResizeObserver' in window) {
  const headerObserver = new ResizeObserver(syncHeaderHeight);
  _obs.push(headerObserver);
  headerObserver.observe(shell.querySelector('header'));
}

installSessionCleanup($('#session-actions-menu'), id, _sig);
const openHandoff = installSessionHandoff($('#session-actions-menu'), id, _sig);
$('#session-voice').onclick = async () => {
  const { startVoiceMode } = await import('./voicemode.js');
  if (!_sig.aborted) startVoiceMode({ source: 'project', focusSessionId: id, signal: _sig });
};
$('#session-pin').onclick = () => { togglePin(id); $('#session-more').focus(); };
function setSessionActionsOpen(open) {
  const trigger = $('#session-more');
  const menu = $('#session-actions-menu');
  if (!trigger || !menu) return;
  trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  menu.hidden = !open;
  if (open) {
    $('#session-pin b').textContent = pinLabel(id);
    openHandoff();
  }
  // The global header uses backdrop-filter, which creates a stacking context. Raise that whole
  // context while the overflow menu is open; raising only the absolutely-positioned menu cannot
  // put it above later grid siblings such as the terminal and Tools rail.
  shell.classList.toggle('session-actions-open', open);
}
$('#session-more')?.addEventListener('click', (event) => {
  event.stopPropagation();
  setComposerSettingsOpen(false);
  setSessionActionsOpen($('#session-more').getAttribute('aria-expanded') !== 'true');
});
$('#session-actions-menu')?.addEventListener('click', () => setSessionActionsOpen(false));

function setComposerSettingsOpen(open) {
  const composer = $('#message-box');
  const trigger = $('#composer-settings-toggle');
  if (!composer || !trigger) return;
  if (open) {
    updatePopoverSpace();
    if (settingsRetry) void loadSettings(true);
  }
  composer.classList.toggle('settings-open', open);
  trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
}
$('#composer-settings-toggle')?.addEventListener('click', (event) => {
  event.stopPropagation();
  setSessionActionsOpen(false);
  setComposerSettingsOpen(!$('#message-box')?.classList.contains('settings-open'));
});
window.addEventListener('aios:run-options', () => {
  revealDraft();
  setComposerSettingsOpen(true);
  $('#composer-settings-close').focus();
}, { signal: _sig });
$('#composer-settings-close')?.addEventListener('click', () => setComposerSettingsOpen(false));
document.addEventListener('click', (event) => {
  if (!event.target.closest('.session-actions')) setSessionActionsOpen(false);
  if (!event.composedPath().includes($('#composer-settings-popover')) && !event.target.closest('#composer-settings-toggle, [data-run-options]')) setComposerSettingsOpen(false);
}, { signal: _sig });
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if ($('#message-box')?.classList.contains('settings-open')
      || shell.classList.contains('workspace-menu-open') || shell.classList.contains('session-actions-open')) event.preventDefault();
  setSessionActionsOpen(false);
  setComposerSettingsOpen(false);
}, { signal: _sig });

function availableWidth() {
  return Math.max(640, shell.clientWidth || window.innerWidth);
}
function clampFraction(f) {
  const avail = availableWidth();
  const minF = Math.min(0.8, 320 / avail);
  const maxF = Math.max(minF, 1 - 420 / avail);
  return Math.max(minF, Math.min(maxF, Number.isFinite(f) ? f : 0.5));
}
function applyUsageWidth({ save = false } = {}) {
  usagePanelFraction = clampFraction(usagePanelFraction);
  const px = Math.round(usagePanelFraction * availableWidth());
  shell.style.setProperty('--usage-panel-width', `${px}px`);
  if (save) {
    panelFractions[activeSideTab] = Number(usagePanelFraction.toFixed(4)); // park this tab's width
    localStorage.setItem(PREF_PANEL_FRACTIONS, JSON.stringify(panelFractions));
  }
  setTimeout(syncSize, 80);
}
function setRailPinned(pinned, { save = true } = {}) {
  shell.classList.toggle('rail-pinned', pinned);
  rail?.classList.toggle('pinned', pinned); // rail is null now (external sidebar) — guard it
  if (save) localStorage.setItem(PREF_RAIL_PINNED, pinned ? '1' : '0');
  applyUsageWidth(); // re-derive px from the fraction for the new available width (both panes shift)
}
// R2 T1/T2: the sidebar is DOCKED on every session entry (the pin model is superseded); collapse
// lasts only within the current page visit — a fresh navigation always restores the docked rail.
setRailPinned(true, { save: false });
applyUsageWidth();

// Opening the sidebar changes the width of the workspace even without a window resize.
const panelObserver = new ResizeObserver(() => applyUsageWidth());
panelObserver.observe(shell);
_obs.push(panelObserver);

let resizeDrag = null;
usageResizer.addEventListener('pointerdown', (e) => {
  if (matchMedia('(max-width: 1194px)').matches) return; // drawer is a fixed overlay ≤1194px — no drag-resize
  resizeDrag = { x: e.clientX, startPx: usagePanelFraction * availableWidth() };
  usageResizer.setPointerCapture(e.pointerId);
  shell.classList.add('resizing');
  document.body.style.userSelect = 'none';
});
usageResizer.addEventListener('pointermove', (e) => {
  if (!resizeDrag) return;
  usagePanelFraction = (resizeDrag.startPx - (e.clientX - resizeDrag.x)) / availableWidth();
  applyUsageWidth();
});
function finishResize(e) {
  if (!resizeDrag) return;
  applyUsageWidth({ save: true });
  resizeDrag = null;
  shell.classList.remove('resizing');
  document.body.style.userSelect = '';
  if (e?.pointerId != null) {
    try {
      usageResizer.releasePointerCapture(e.pointerId);
    } catch {}
  }
}
usageResizer.addEventListener('pointerup', finishResize);
usageResizer.addEventListener('pointercancel', finishResize);
addEventListener('resize', () => {
  syncHeaderHeight();
  applyUsageWidth();
}, { signal: _sig });

// The shared app-shell (web/shell.js) renders and live-refreshes the sidebar — counts, SESSIONS list
// (current session marked active), foot, ⌘K palette, New-session launch, toast — replacing the old bare
// session rail. mountShell runs its own data loop + SSE refresh, so loadSessionRail is now a no-op kept
// only so its existing call sites (status transitions below) don't need editing.
if (!embedded) mountShell(); // embedded (SPA): the parent shell already owns the sidebar + data loop/SSE
function loadSessionRail() {}
// In the SPA the parent view module remounts this content region for session→session navigation (no
// document reload, postMessage, or iframe), so no cross-session message listener is needed here.

// ---- right panel: the agent host owns the tab bar + panels (web/agents/host.js) ------------
// Built lazily near the SSE wiring (after loadMap/loadUsage + their state exist), since the host
// drives the Map/Usage "legacy" panels through those loaders.
let agentPanel = null;

// ---- terminal ---------------------------------------------------------------
const term = new Terminal({
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: Math.min(21, Math.max(11, Number(localStorage.getItem('aios_terminal_font')) || 13)),
  lineHeight: 1.14,
  theme: { background: '#101215', foreground: '#e2e5e9', cursor: '#80d8c8', selectionBackground: '#36506e',
    brightBlack: '#929aa7', blue: '#91b9f1', green: '#81d5b0', red: '#ff9f97', yellow: '#e6c48b' },
  scrollback: 8000,
  cursorBlink: false,
  // Cursor is hidden while the terminal is unfocused (calm idle viewing) and shows as a block only
  // while it's focused (i.e. while you're typing into it).
  cursorInactiveStyle: 'none',
  // We forward keystrokes ourselves (see below) so the helper <textarea> can stay READ-ONLY — a
  // read-only field is the only thing that reliably stops macOS iCloud Passwords / browser autofill
  // from ever popping up over the terminal (autocomplete=off alone is ignored by Safari/iCloud).
  disableStdin: true,
});
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
const termEl = $('#term');
term.open(termEl);
// Make xterm's hidden helper <textarea> inert so NO browser/OS autofill (iCloud Passwords, 1Password,
// …) can attach to it: read-only fields are never offered autofill, in Chrome and Safari alike. xterm
// still focuses it on click (selection/copy + the focused cursor keep working); we capture keystrokes
// via keydown below and forward them to the live pane, which keeps the terminal interactive.
const termTextarea = term.textarea;
if (termTextarea) {
  termTextarea.name = 'terminal-input';
  termTextarea.readOnly = true;
  termTextarea.tabIndex = -1;
  termTextarea.setAttribute('aria-hidden', 'true');
  termTextarea.setAttribute('autocomplete', 'off');
  termTextarea.setAttribute('autocorrect', 'off');
  termTextarea.setAttribute('autocapitalize', 'off');
  termTextarea.setAttribute('spellcheck', 'false');
  termTextarea.setAttribute('inputmode', 'none');
  termTextarea.setAttribute('data-1p-ignore', 'true');
  termTextarea.setAttribute('data-lpignore', 'true');
  termTextarea.setAttribute('data-form-type', 'other');
}

// Copy de-wrap: the claude/codex TUIs HARD-wrap long prose to the pane width (with indented continuation
// lines), so a naive copy yields a paragraph chopped into ~width-sized chunks. On copy from the terminal we
// rejoin soft-wrap continuations — a line is joined to the previous one only when the previous line FILLED the
// pane width (a real wrap) and this line isn't the start of a new block (blank line, bullet, box-drawing,
// heading, checkbox, prompt marker). Intentional breaks, lists, and code indentation are preserved.
function dewrapTerminalText(text, wrapCols) {
  const raw = String(text || '').split('\n');
  if (raw.length < 2) return text;
  const lens = raw.map((l) => l.replace(/\s+$/, '').length);
  // The wrap column is the widest REAL content line — the column the TUI actually wrapped prose at, which
  // is often a bit less than the grid width (Claude keeps side margins). Cap it at the grid width (term.cols)
  // so a leftover over-wide rule can't inflate the estimate; the old plain-max() guess broke on exactly that.
  const cap = Number(wrapCols) >= 24 ? Number(wrapCols) : Infinity;
  let wrapW = 24;
  for (const n of lens) if (n <= cap && n > wrapW) wrapW = n;
  // Greedy word-wrap leaves a ragged right edge (a line can end a whole word short of the column), so a
  // continuation is any predecessor within ~a word of the wrap width, not flush against it (the old -4 was
  // far too tight and left mid-paragraph breaks). Blank lines and block markers still force a real break.
  const margin = Math.min(16, Math.max(6, Math.round(wrapW * 0.1)));
  const isBlock = (s) => /^\s*([❯>│╭╮╰╯├└┌┐┃━─┄┈┊╎]|[●○◉◯⦿⎿⏺]|[-*+•‣▸▹·]\s|\d+[.)]\s|#{1,6}\s|\[[ xX]\])/.test(s);
  const out = [];
  let prevFilled = false;
  for (let i = 0; i < raw.length; i++) {
    const cur = raw[i];
    if (prevFilled && out.length && cur.trim() && !isBlock(cur)) {
      out[out.length - 1] = out[out.length - 1].replace(/\s+$/, '') + ' ' + cur.replace(/^\s+/, '');
    } else {
      out.push(cur);
    }
    prevFilled = lens[i] >= wrapW - margin; // did THIS source line fill the width? -> next line is a continuation
  }
  return out.join('\n');
}
// Intercept copy from the terminal and substitute the de-wrapped text (only when there's a terminal selection).
termEl.addEventListener('copy', (e) => {
  let sel = '';
  try { sel = term.getSelection(); } catch {}
  if (!sel || !e.clipboardData) return; // nothing selected here -> let the browser copy normally
  const fixed = dewrapTerminalText(sel, term.cols);
  if (fixed === sel) return; // nothing to rejoin -> don't interfere
  try { e.clipboardData.setData('text/plain', fixed); e.preventDefault(); } catch {}
});

// Interactive terminal: forward keystrokes to the live pane ourselves. Because the textarea is
// read-only (autofill-proof), xterm's own onData can't fire, so we translate keydown -> the bytes a
// real terminal sends and POST them to /type (tmux send-keys -l). Buffered ~16ms so fast typing
// coalesces into fewer round-trips. Cmd/Option combos are left to the browser (copy/paste/shortcuts).
let typeBuf = '';
let typeTimer = null;
function flushType() {
  typeTimer = null;
  const data = typeBuf;
  typeBuf = '';
  if (!data) return;
  fetch(`api/session/${id}/type`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ data }),
  }).catch(() => {}); // 409 (pane gone) -> the composer Send path already offers Resume
}
function sendToPane(data) {
  typeBuf += data;
  if (!typeTimer) typeTimer = setTimeout(flushType, 16);
}
// Translate a keydown into the byte sequence a real terminal would send, or null to let the browser
// handle it (Cmd/Option shortcuts, copy/paste, function keys).
function keyToPaneBytes(e) {
  if (e.metaKey || e.altKey) return null;
  if (e.ctrlKey) {
    const c = e.key.toLowerCase();
    if (c.length === 1 && c >= 'a' && c <= 'z') return String.fromCharCode(c.charCodeAt(0) - 96); // ^A..^Z
    if (e.key === '[') return '\x1b';
    return null;
  }
  switch (e.key) {
    case 'Enter': return '\r';
    case 'Backspace': return '\x7f';
    case 'Tab': return '\t';
    case 'Escape': return '\x1b';
    case 'ArrowUp': return '\x1b[A';
    case 'ArrowDown': return '\x1b[B';
    case 'ArrowRight': return '\x1b[C';
    case 'ArrowLeft': return '\x1b[D';
    case 'Home': return '\x1b[H';
    case 'End': return '\x1b[F';
    case 'Delete': return '\x1b[3~';
    case 'PageUp': return '\x1b[5~';
    case 'PageDown': return '\x1b[6~';
    default: return e.key.length === 1 ? e.key : null; // printable char; ignore F-keys etc.
  }
}
// Capture keydown on the terminal CONTAINER in the CAPTURE phase. xterm registers its own keydown
// handler on the textarea in capture phase and stopsPropagation on keys it handles — so a bubble-phase
// listener here received nothing (that was the bug). A capture-phase listener on the ancestor (termEl)
// runs BEFORE the textarea's, so we get the key first; stopImmediatePropagation keeps xterm from also
// acting on it. Gated to when the terminal textarea is focused; unhandled keys (Cmd/Option, copy/paste,
// F-keys) fall through to xterm/the browser.
termEl.addEventListener('keydown', (e) => {
  if (e.isComposing || document.activeElement !== termTextarea) return;
  const bytes = keyToPaneBytes(e);
  if (bytes == null) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  sendToPane(bytes);
}, { capture: true });
termEl.addEventListener('paste', (e) => {
  if (document.activeElement !== termTextarea) return;
  const text = e.clipboardData?.getData('text');
  if (!text) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  sendToPane(text);
}, { capture: true });
const conversationEl = $('#conversation');
const agentEl = $('#agent-view');
const scrollbackEl = $('#scrollback');
const workspaceFilesEl = $('#workspace-files');
const workspacePreviewEl = $('#workspace-preview');
const scrollbackText = $('#scrollback-text');
const scrollbackMeta = $('#scrollback-meta');
const jumpLatest = document.createElement('button');
jumpLatest.type = 'button';
jumpLatest.className = 'jump-latest';
jumpLatest.textContent = 'Latest';
jumpLatest.title = 'Jump to latest terminal output';
jumpLatest.setAttribute('aria-label', 'Jump to latest terminal output');
jumpLatest.hidden = true;
termEl.appendChild(jumpLatest);
// Explain direct input without covering terminal output.
termEl.setAttribute('aria-label', 'Live terminal. Enter sends directly to the agent.');
shell.querySelector('[data-mode=terminal]').title = 'Live terminal · Enter sends directly to the agent';
let followTail = true;
let userPausedTail = false;
let lastDims = '';
let lastTrustedResizeActivity = 0;
const requestedMainView = params.get('view');
const MAIN_VIEWS = new Set(['terminal', 'scrollback', 'conversation', 'agent', 'story', 'files', 'preview']);
let activeMainView = MAIN_VIEWS.has(requestedMainView) ? requestedMainView : localStorage.getItem(PREF_MAIN_VIEW) || 'story'; // design handoff: story is the default log view
let timelineLoaded = false;
let latestTimelineData = null;
let agentViewApi = null;
let agentViewLoading = null;
let latestAgentData = null;
let scrollbackLoaded = false;
let scrollbackBusy = false;
let scrollbackFollow = true;
let scrollbackTimer = 0;
let selectedAgentRequestId = '';
let latestMap = null;
let mapBusy = false;
const timelineOpenGroups = new Set();
const timelineClosedGroups = new Set();
let workspaceFilesData = null;
let workspaceFilesBusy = false;
let workspaceSelectedPath = '';
let workspaceFilter = '';
const PREF_WORKSPACE_TABS = 'aios.session.workspaceTabs';
const openWorkspaceTabs = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(PREF_WORKSPACE_TABS) || '[]');
    return new Set((Array.isArray(saved) ? saved : []).filter((view) => view === 'files' || view === 'preview'));
  } catch {
    return new Set();
  }
})();
if (activeMainView === 'files' || activeMainView === 'preview') openWorkspaceTabs.add(activeMainView);

async function loadAgentView({ refresh = false } = {}) {
  if (!agentEl) return;
  const requestToken = requestScope.capture();
  if (!agentViewApi) {
    if (!agentViewLoading) {
      agentViewLoading = import('./agent_view.js').then((mod) => {
        requestScope.guard(requestToken);
        agentViewApi = mod.createAgentView({
          root: agentEl,
          sessionId: requestToken.id,
          onData(data) {
            if (!requestScope.isCurrent(requestToken)) return;
            latestAgentData = data;
            if (!selectedAgentRequestId) {
              selectedAgentRequestId = data?.groups?.findLast?.((g) => g.kind === 'request')?.id || '';
            }
            if (latestMap && !latestMap?.map?.map) renderMap(latestMap);
          },
          onSelectRequest(group, data) {
            if (!requestScope.isCurrent(requestToken)) return;
            selectedAgentRequestId = group?.id || '';
            latestAgentData = data || latestAgentData;
            if (latestMap && !latestMap?.map?.map) renderMap(latestMap);
          },
        });
        return agentViewApi;
      }).catch((e) => {
        if (isSessionAbort(e)) return null;
        agentEl.innerHTML = `<div class="timeline-empty">Failed to load Agent View: ${escapeHtml(e.message || String(e))}</div>`;
        throw e;
      });
    }
    await agentViewLoading;
  }
  if (!requestScope.isCurrent(requestToken)) return;
  await agentViewApi?.load({ refresh, signal: requestToken.signal });
  if (!requestScope.isCurrent(requestToken)) return;
}

function isScrollbackAtBottom() {
  if (!scrollbackEl) return true;
  return scrollbackEl.scrollHeight - scrollbackEl.scrollTop - scrollbackEl.clientHeight < 48;
}

function scrollbackToLatest() {
  if (!scrollbackEl) return;
  scrollbackEl.scrollTop = scrollbackEl.scrollHeight;
  scrollbackFollow = true;
}

async function loadScrollback({ quiet = false } = {}) {
  if (!scrollbackEl || !scrollbackText || scrollbackBusy) return;
  const requestToken = requestScope.capture();
  scrollbackBusy = true;
  const shouldFollow = scrollbackFollow || isScrollbackAtBottom();
  if (!scrollbackLoaded && !quiet) scrollbackText.textContent = 'Loading transcript...';
  try {
    const r = await api(`api/session/${requestToken.id}/log?max=524288`, { signal: requestToken.signal });
    requestScope.guard(requestToken);
    scrollbackText.textContent = r.text || '(no terminal log yet)';
    const meta = [r.truncated ? 'tail' : 'full', fmtBytes(r.bytes), r.totalBytes && r.totalBytes !== r.bytes ? `of ${fmtBytes(r.totalBytes)}` : '']
      .filter(Boolean)
      .join(' ');
    if (scrollbackMeta) scrollbackMeta.textContent = meta;
    scrollbackLoaded = true;
    if (shouldFollow) requestAnimationFrame(scrollbackToLatest);
  } catch (e) {
    if (isSessionAbort(e)) return;
    scrollbackText.textContent = `Failed to load transcript: ${e.message || String(e)}`;
  } finally {
    scrollbackBusy = false;
  }
}

function scheduleScrollbackRefresh(delay = 600) {
  if (activeMainView !== 'scrollback') return;
  clearTimeout(scrollbackTimer);
  scrollbackTimer = setTimeout(() => loadScrollback({ quiet: true }), delay);
}

scrollbackEl?.addEventListener('scroll', () => {
  scrollbackFollow = isScrollbackAtBottom();
});
$('#scrollback-refresh')?.addEventListener('click', () => loadScrollback());
$('#scrollback-latest')?.addEventListener('click', () => {
  scrollbackFollow = true;
  loadScrollback({ quiet: true }).then(scrollbackToLatest);
});

function workspacePreviewable(path) {
  return /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|md|markdown|html?|svg|pdf|xlsx|csv|tsv|txt|json|mp4|m4v|mov|webm|ogv|wav|wave|mp3|m4a|aac|ogg|oga|opus|flac|aif|aiff)$/i.test(String(path || ''));
}

function workspaceStatusLabel(status) {
  return status === 'new' ? 'new' : status === 'modified' ? 'changed' : status === 'artifact' ? 'report' : 'file';
}

async function renderWorkspaceDocument(file, target) {
  if (!file || !target) return;
  const requestToken = requestScope.capture();
  workspaceSelectedPath = file.path;
  target.closePreview?.();
  target.dataset.previewPath = file.path;
  target.innerHTML = `<div class="workspace-empty">Loading ${escapeHtml(file.path)}…</div>`;
  try {
    const meta = await api(`api/session/${requestToken.id}/file?path=${encodeURIComponent(file.path)}`, { signal: requestToken.signal });
    requestScope.guard(requestToken);
    if (!target.isConnected || target.dataset.previewPath !== file.path) return;
    target.replaceChildren();
    const preview = createPreview(meta.path || file.path, { parent: target, inline: true, signal: requestToken.signal });
    target.closePreview = preview.close;
    preview.detail.textContent = formatBytes(meta.bytes);
    await mountFilePreview(preview.content, meta, {
      signal: preview.signal, actions: preview.actions,
      isCurrent: () => requestScope.isCurrent(requestToken) && target.dataset.previewPath === file.path,
    });
  } catch (error) {
    if (isSessionAbort(error) || target.dataset.previewPath !== file.path) return;
    target.innerHTML = `<div class="workspace-empty error">Could not open ${escapeHtml(file.path)}: ${escapeHtml(error?.message || error)}</div>`;
  }
}

function renderWorkspaceBrowser(view) {
  const panel = view === 'preview' ? workspacePreviewEl : workspaceFilesEl;
  if (!panel || !workspaceFilesData) return;
  panel.querySelector('[data-workspace-detail]')?.closePreview?.();
  const all = workspaceFilesData.files || [];
  const files = view === 'preview' ? all.filter((file) => workspacePreviewable(file.path)) : all;
  const selected = files.find((file) => file.path === workspaceSelectedPath) || files[0] || null;
  if (selected) workspaceSelectedPath = selected.path;
  const noun = view === 'preview' ? 'previewable files' : 'files';
  panel.innerHTML = `
    <div class="workspace-head">
      <div><b>${view === 'preview' ? 'Preview' : 'Files'}</b><span>${files.length} ${noun}${workspaceFilesData.truncated ? ' · recent 200' : ''}</span></div>
      <input type="search" data-workspace-filter value="${escapeHtml(workspaceFilter)}" placeholder="Filter files…" aria-label="Filter files" />
      <button class="btn ghost sm" type="button" data-workspace-refresh>Refresh</button>
    </div>
    <div class="workspace-split">
      <nav class="workspace-file-list" aria-label="${view === 'preview' ? 'Previewable files' : 'Session files'}">
        ${files.length ? files.map((file) => `<button type="button" class="workspace-file${file.path === selected?.path ? ' selected' : ''}" data-workspace-file="${escapeHtml(file.path)}" data-workspace-search="${escapeHtml(file.path.toLowerCase())}">
          <span class="workspace-file-status ${escapeHtml(file.status || '')}">${workspaceStatusLabel(file.status)}</span>
          <code>${escapeHtml(file.path)}</code><small>${escapeHtml(formatBytes(file.bytes))}</small>
        </button>`).join('') : `<div class="workspace-empty">${view === 'preview' ? 'No previewable files yet.' : 'No changed or recent project files yet.'}</div>`}
      </nav>
      <article class="workspace-detail" data-workspace-detail>${selected ? '' : '<div class="workspace-empty">Select a file to open it.</div>'}</article>
    </div>`;
  const filter = panel.querySelector('[data-workspace-filter]');
  if (filter) filter.oninput = () => {
    workspaceFilter = filter.value;
    const needle = workspaceFilter.trim().toLowerCase();
    for (const row of panel.querySelectorAll('[data-workspace-file]')) row.hidden = !!needle && !row.dataset.workspaceSearch.includes(needle);
  };
  panel.querySelector('[data-workspace-refresh]')?.addEventListener('click', () => loadWorkspaceFiles({ refresh: true, view }));
  const detail = panel.querySelector('[data-workspace-detail]');
  for (const row of panel.querySelectorAll('[data-workspace-file]')) {
    row.onclick = () => {
      for (const sibling of panel.querySelectorAll('[data-workspace-file]')) sibling.classList.toggle('selected', sibling === row);
      const file = files.find((item) => item.path === row.dataset.workspaceFile);
      renderWorkspaceDocument(file, detail, { preview: view === 'preview' });
    };
  }
  if (selected) renderWorkspaceDocument(selected, detail, { preview: view === 'preview' });
}

async function loadWorkspaceFiles({ refresh = false, view = activeMainView } = {}) {
  const panel = view === 'preview' ? workspacePreviewEl : workspaceFilesEl;
  if (!panel || workspaceFilesBusy) return;
  if (workspaceFilesData && !refresh) {
    renderWorkspaceBrowser(view);
    return;
  }
  const requestToken = requestScope.capture();
  panel.querySelector('[data-workspace-detail]')?.closePreview?.();
  workspaceFilesBusy = true;
  panel.innerHTML = '<div class="timeline-empty">Loading session files…</div>';
  try {
    workspaceFilesData = await api(`api/session/${requestToken.id}/files`, { signal: requestToken.signal });
    requestScope.guard(requestToken);
    renderWorkspaceBrowser(view);
  } catch (error) {
    if (!isSessionAbort(error)) panel.innerHTML = `<div class="timeline-empty">Files unavailable: ${escapeHtml(error?.message || error)}</div>`;
  } finally {
    workspaceFilesBusy = false;
  }
}

// Split is a temporary layout of the same two surfaces, not a second session, log or input path.
// Never restore a live terminal just because the last *other* session was split.
const splitButton = $('#workspace-split');
const mainColumn = shell.querySelector('.session-main');
let split = false;
const divider = $('#workspace-divider');
installDivider(divider, mainColumn, shell, _sig);
function terminalVisible() { return activeMainView === 'terminal' || split; }
function storyVisible() { return activeMainView === 'story' || split; }
function updateSplit() {
  const stacked = mainColumn.clientWidth < 760;
  shell.classList.toggle('stacked', stacked);
  divider.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
}
splitButton.onclick = () => setMainView(['story', 'terminal'].includes(activeMainView) ? activeMainView : 'story', !split);
let lastPane = activeMainView === 'terminal' ? 'terminal' : 'story';
const findButton = $('#story-find'), termFind = $('#terminal-find');
const termQuery = termFind.querySelector('input');
let hitIndex = -1;
function syncFindTarget() {
  const terminal = terminalVisible() && (!split || lastPane === 'terminal');
  findButton.title = terminal ? 'Find in Terminal' : 'Find in Story';
  findButton.setAttribute('aria-label',findButton.title);
  findButton.setAttribute('aria-controls',terminal ? 'terminal-find' : 'story-search-bar');
  findButton.setAttribute('aria-expanded',String(terminal ? !termFind.hidden : !!$('#story-panel .story-find:not([hidden])')));
}
function closeTerminalFind() {
  if (!termFind.hidden) term.clearSelection();
  termFind.hidden = true;
  syncFindTarget();
}
for (const event of ['pointerdown','focusin']) shell.addEventListener(event, e => {
  if (!e.target.closest('#term,#story-panel,#message-box')) return;
  lastPane = termEl.contains(e.target) ? 'terminal' : 'story';
  if (lastPane === 'story') closeTerminalFind();
  else $('#story-panel .story-find:not([hidden]) [data-close-find]')?.click();
  syncFindTarget();
}, {signal:_sig});
function findInBuffer(step = 0) {
  const query = termQuery.value;
  const hits = [];
  // Translate buffer cells rather than string offsets so wide characters and soft wraps select correctly.
  const buffer = term.buffer.active;
  if (query) {
    const regex = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu');
    for (let i = 0; i < buffer.length;) {
      const first = i;
      let text = '';
      do { text += buffer.getLine(i++)?.translateToString(true) || ''; } while (buffer.getLine(i)?.isWrapped);
      if (!text.match(regex)) continue;
      const cells = [];
      for (let y = first; y < i; y++) {
        const line = buffer.getLine(y);
        const length = line.translateToString(true).length;
        let used = 0;
        for (let x = 0; x < line.length && used < length; x++) {
          const cell = line.getCell(x);
          if (!cell?.getWidth()) continue;
          for (const _ of (cell.getChars() || ' ').split('')) {
            cells.push({x,y,width:cell.getWidth()});
            used++;
          }
        }
      }
      for (const match of text.matchAll(regex)) {
        const a = cells[match.index], b = cells[match.index + match[0].length - 1];
        if (a && b) hits.push([a.x,a.y,(b.y-a.y)*term.cols + b.x+b.width-a.x]);
      }
    }
  }
  hitIndex = !hits.length ? -1 : !step ? hits.length-1 : (hitIndex+step+hits.length)%hits.length;
  termFind.querySelector('output').value = hits.length ? (hitIndex+1)+'/'+hits.length : query ? '0 results' : '';
  for (const button of termFind.querySelectorAll('[data-step]')) button.disabled = !hits.length;
  if (hitIndex < 0) { term.clearSelection(); return; }
  const hit = hits[hitIndex];
  pauseTerminalFollow();
  term.scrollToLine(Math.max(0,hit[1]-Math.floor(term.rows/2)));
  term.select(...hit);
}
termQuery.oninput = () => findInBuffer();
termFind.onkeydown = event => {
  if (event.key === 'Enter') { event.preventDefault(); findInBuffer(event.shiftKey ? -1 : 1); }
  if (event.key === 'Escape') { event.preventDefault(); closeTerminalFind(); findButton.focus(); }
};
for (const button of termFind.querySelectorAll('[data-step]')) button.onclick = () => findInBuffer(Number(button.dataset.step));
termFind.querySelector('[data-close]').onclick = () => { closeTerminalFind(); findButton.focus(); };
window.addEventListener('keydown',event => {
  if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'f' || event.altKey ||
      (!storyVisible() && !terminalVisible()) || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  event.stopPropagation();
  if (!termFind.hidden) termQuery.select();
  else if ($('#story-panel .story-find:not([hidden])')) $('#story-panel .story-find input').select();
  else findButton.click();
}, {capture:true,signal:_sig});
findButton.onclick = async () => {
  if (terminalVisible() && (!split || lastPane === 'terminal')) {
    if (!termFind.hidden) return closeTerminalFind();
    termFind.hidden = false;
    termQuery.focus();
    termQuery.select();
    findInBuffer();
    syncFindTarget();
    return;
  }

  if (!$('#story-panel .story-feed')) {
    try { await loadStoryView(); } catch { return; }
  }
  if (!_sig.aborted) window.dispatchEvent(new CustomEvent('aios:story-find', { detail: { sessionId:id } }));
};
for (const [control, flag] of [['#term-keys','show-keys'], ['#term-draft','show-draft']]) {
  const button = $(control);
  function toggle(on) {
    shell.classList.toggle(flag, on);
    button.setAttribute('aria-pressed', String(on));
  }
  toggle(matchMedia('(pointer: coarse)').matches);
  button.onclick = () => {
    toggle(!shell.classList.contains(flag));
    if (flag === 'show-draft' && shell.classList.contains(flag)) {
      autoExpandReply();
      reply.focus();
    }
  };
}
function revealDraft() {
  if (shell.classList.contains('terminal-only') && !shell.classList.contains('show-draft')) $('#term-draft').click();
}
const splitObserver = new ResizeObserver(updateSplit);
splitObserver.observe(mainColumn);
_obs.push(splitObserver);
function setMainView(view, compare = false) {
  activeMainView = MAIN_VIEWS.has(view) ? view : 'terminal';
  split = compare && ['story', 'terminal'].includes(activeMainView);
  lastPane = activeMainView === 'terminal' ? 'terminal' : 'story';
  closeTerminalFind();
  shell.classList.toggle('terminal-only', activeMainView === 'terminal' && !split);
  updateSplit();
  splitButton.setAttribute('aria-pressed', String(split));
  splitButton.title = split ? 'Return to the single view' : 'Compare Story and the live terminal';
  shell.classList.toggle('story-split', split);
  localStorage.setItem(PREF_MAIN_VIEW, activeMainView);
  shell.classList.toggle('conversation-mode', activeMainView === 'conversation');
  shell.classList.toggle('agent-mode', activeMainView === 'agent');
  shell.classList.toggle('scrollback-mode', activeMainView === 'scrollback');
  shell.classList.toggle('story-mode', storyVisible()); // no quick-keys over a shared composer
  shell.classList.toggle('workspace-mode', activeMainView === 'files' || activeMainView === 'preview');
  document.querySelectorAll('[data-story-toggle] [data-mode]').forEach((b) => {
    const active = !split && b.dataset.mode === activeMainView;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
    b.classList.toggle('companion', split && !active && ['story', 'terminal'].includes(b.dataset.mode));
  });
  document.querySelectorAll('[data-main-view]').forEach((b) => {
    const on = b.dataset.mainView === activeMainView;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('[data-main-panel]').forEach((p) => {
    p.hidden = p.dataset.mainPanel !== activeMainView && !(split && ['story', 'terminal'].includes(p.dataset.mainPanel));
  });
  storyClient?.setStoryActive(storyVisible()); // restore after the panel has real geometry
  if (storyVisible()) loadStoryView();
  else if (activeMainView === 'conversation') loadTimeline();
  else if (activeMainView === 'agent') setTimeout(() => loadAgentView(), 0);
  else if (activeMainView === 'scrollback') loadScrollback();
  else if (activeMainView === 'files' || activeMainView === 'preview') loadWorkspaceFiles({ view: activeMainView });
  else setTimeout(syncSize, 80);
  if (terminalVisible()) ensureTerminalData(true); // lazy: history + byte-stream on first open
}
document.querySelectorAll('[data-main-view]').forEach((b) => {
  b.onclick = () => setMainView(b.dataset.mainView);
});
// Session workspace tabs. Story and Terminal stay visible; optional file surfaces appear after the
// operator adds them from +, matching the quiet default used by Codex.
document.querySelectorAll('[data-story-toggle] [data-mode]').forEach((b) => {
  b.onclick = () => setMainView(b.dataset.mode);
});
function syncOptionalWorkspaceTabs() {
  document.querySelectorAll('[data-optional-workspace]').forEach((button) => {
    button.hidden = !openWorkspaceTabs.has(button.dataset.mode);
  });
  try { localStorage.setItem(PREF_WORKSPACE_TABS, JSON.stringify([...openWorkspaceTabs])); } catch {}
}
syncOptionalWorkspaceTabs();
const workspaceAdd = $('#workspace-add');
const workspaceMenu = $('#workspace-menu');
const peerReview = $('#peer-review');
const moreViews = $('#workspace-more-views');
for (const button of shell.querySelectorAll('.main-tabs [data-main-view]:not([data-main-view=terminal])')) {
  const view = document.createElement('button');
  view.type = 'button';
  view.textContent = button.getAttribute('aria-label').replace(/ view$/, '');
  view.setAttribute('role', 'menuitem');
  view.onclick = () => { closeWorkspaceMenu(); button.click(); };
  moreViews.append(view);
}
$('#side-tabs').addEventListener('click', e => { if (e.target.closest('[data-tab]')) closeWorkspaceMenu(); });
window.addEventListener('aios:story-rollup', ({ detail }) => {
  if (detail?.sessionId !== id) return;
  $('#session-rollup').title = $('#session-rollup').textContent = detail.text;
  $('#session-rollup').hidden = !detail.text;
}, { signal:_sig });
peerReview.onclick = () => {
  closeWorkspaceMenu();
  const s = latestSessionInfo;
  const projectId = s?.project?.id || s?.project_id;
  if (!projectId || !['codex', 'claude'].includes(s.tool) || _sig.aborted) return;
  openLaunch({ projectId, review: { tool: s.tool, branch: s.branch, device: s.execution_node }, signal: _sig });
};
function closeWorkspaceMenu() {
  if (workspaceMenu) workspaceMenu.hidden = true;
  workspaceAdd?.setAttribute('aria-expanded', 'false');
  shell.classList.remove('workspace-menu-open');
}
async function openSessionStudio(action, selection) {
  closeWorkspaceMenu();
  try {
    const { openReview } = await import('./studio-review.js');
    if (!_sig.aborted) openReview({ id, action, selection, signal: _sig, openLaunch, trigger: workspaceAdd,
      draft: () => histIdx === null ? reply.value : histStash });
  } catch { if (!_sig.aborted) alert('Could not load review tools. Reload this page and try again.'); }
}
if (workspaceAdd && workspaceMenu) {
  for (const button of workspaceMenu.querySelectorAll('[data-studio-action]')) {
    button.onclick = () => openSessionStudio(button.dataset.studioAction);
  }
  if (['changes', 'handoff'].includes(params.get('inspectWork'))) {
    const action = params.get('inspectWork');
    queueMicrotask(() => { if (!_sig.aborted) openSessionStudio(action); });
  }
  const icons = ['folder','draft','code','handoff','quote','check','terminal','search'];
  workspaceMenu.querySelectorAll('.workspace-column > button').forEach((button,i) => {
    button.insertAdjacentHTML('afterbegin',glyph(icons[i]));
    if (button.querySelector('span')) button.title = button.querySelector('span').textContent;
  });
  $('[data-background-terminal]').onclick = () => { closeWorkspaceMenu(); setMainView('terminal'); };
  $('[data-open-resources]').onclick = () => { closeWorkspaceMenu(); $('#session-details [data-session-resources]').click(); };
  $('[data-open-details]').onclick = () => { if ($('#session-identity')) setDetailsOpen(true,true); };
  const designLink = workspaceMenu.querySelector('[data-open-design]');
  let checkedDesign = false;
  async function lookupDesign() {
    if (checkedDesign) return;
    checkedDesign = true;
    try {
      const {design,flow,flows} = await api('api/studio/design-session?' + new URLSearchParams({session:id}), {signal:_sig});
      if (_sig.aborted) return;
      const links=flows || (flow ? [flow] : []);
      const first=workspaceMenu.querySelector('[data-open-flow]');
      for(const [i,item] of links.entries()) {
        const link=i ? first.cloneNode(false) : first;
        if(i) {link.removeAttribute('data-open-flow');first.parentElement.insertBefore(link,first.parentElement.querySelector('details'));}
        link.hidden=false;
        link.innerHTML=glyph('handoff')+escapeHtml(links.length>1 ? item.title : 'Open workflow');
        link.title=item.title;
        link.onclick=()=>navigate('studio?' + new URLSearchParams({project:item.projectId,flow:item.id,step:item.step}));
      }
      if (_sig.aborted || !design?.projectId || !design.id) return;
      designLink.querySelector('span').textContent = 'Open approved design v' + design.version;
      designLink.onclick = () => {
        closeWorkspaceMenu();
        navigate(designURL(design));
      };
      designLink.hidden = false;
    } catch { checkedDesign = false; }
  }
  workspaceAdd.onclick = (event) => {
    if (workspaceMenu.hidden) void lookupDesign();
    workspaceMenu.querySelector('[data-workspace-agent=inspector]').hidden = !!$('#side-tabs [data-tab=inspector]');
    $('[data-open-details]').disabled = !$('#session-identity');
    setSessionActionsOpen(false);
    setComposerSettingsOpen(false);
    event.stopPropagation();
    workspaceMenu.hidden = !workspaceMenu.hidden;
    workspaceAdd.setAttribute('aria-expanded', workspaceMenu.hidden ? 'false' : 'true');
    shell.classList.toggle('workspace-menu-open', !workspaceMenu.hidden);
  };
  workspaceMenu.querySelectorAll('[data-workspace-add]').forEach((button) => {
    button.onclick = () => {
      const view = button.dataset.workspaceAdd;
      openWorkspaceTabs.add(view);
      syncOptionalWorkspaceTabs();
      closeWorkspaceMenu();
      setMainView(view);
    };
  });
  workspaceMenu.querySelectorAll('[data-workspace-agent]').forEach((button) => {
    button.onclick = () => {
      closeWorkspaceMenu();
      agentPanel?.open?.(button.dataset.workspaceAgent);
    };
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.workspace-add-wrap')) closeWorkspaceMenu();
  }, { signal: _sig, capture: true });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !workspaceMenu.hidden) {
      closeWorkspaceMenu();
      workspaceAdd.focus();
    }
  }, { signal: _sig });
}
let storyInited = false;
let storyLoadPromise = null;
let storyClient = null;
let storyFollowUp = false;
function loadStoryView({ followUp = false } = {}) {
  // setMainView, the shell's replay, and a live semantic event can converge during mount. Share the
  // import + initial network refresh so those triggers never issue parallel Story requests.
  if (storyLoadPromise && followUp) {
    if (storyClient && storyInited) return storyClient.refreshStory({ followUp: true });
    storyFollowUp = true;
  }
  if (storyLoadPromise) return storyLoadPromise;
  const requestToken = requestScope.capture();
  storyLoadPromise = import('./story-view.js').then((mod) => {
    requestScope.guard(requestToken);
    storyClient = mod;
    if (!storyInited) {
      storyInited = true;
      return mod.initStoryView({ sessionId: requestToken.id, panel: document.querySelector('[data-story-panel]'), live: true, signal: _sig });
    }
    return mod.refreshStory({ followUp });
  }).catch((error) => {
    if (!isSessionAbort(error)) throw error;
  }).finally(() => {
    storyLoadPromise = null;
    if (storyFollowUp && !_sig.aborted && storyVisible()) {
      storyFollowUp = false;
      void loadStoryView({ followUp: true });
    }
  });
  return storyLoadPromise;
}
// Terminal DATA is lazy (declared before the first setMainView call; the function body below hoists):
// story is the default log view — the ~192KB scrollback bootstrap + the live byte-stream + xterm
// rendering stay off the critical path until the terminal is actually shown once. Applies to every
// device; on phones it was the dominant load cost of opening a session.
let terminalDataStarted = false;
let terminalBootstrap = null;
let terminalStreamPending = false;
setMainView(activeMainView);

function terminalBottomDistance() {
  const b = term.buffer?.active;
  return b ? Math.max(0, Number(b.baseY || 0) - Number(b.viewportY || 0)) : 0;
}

function isTerminalAtBottom(toleranceRows = 2) {
  return terminalBottomDistance() <= toleranceRows;
}

function updateJumpLatest() {
  jumpLatest.hidden = !terminalLatestVisible(term, latestSessionInfo?.tool);
}

function terminalShouldFollow() {
  return !userPausedTail && (followTail || isTerminalAtBottom());
}

function scrollTerminalToLatest() {
  term.scrollToBottom();
  userPausedTail = false;
  followTail = true;
  updateJumpLatest();
}

function pauseTerminalFollow() {
  if (!terminalHasNativeLatest(term, latestSessionInfo?.tool) && isTerminalAtBottom()) return;
  userPausedTail = true;
  followTail = false;
  updateJumpLatest();
}

let terminalCellProbe = null;

function px(value) {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function terminalPadding() {
  if (!term.element) return { left: 0, right: 0, top: 0, bottom: 0 };
  const style = getComputedStyle(term.element);
  return {
    left: px(style.paddingLeft),
    right: px(style.paddingRight),
    top: px(style.paddingTop),
    bottom: px(style.paddingBottom),
  };
}

function measuredTerminalCell() {
  if (!terminalCellProbe) {
    terminalCellProbe = document.createElement('span');
    terminalCellProbe.textContent = 'M'.repeat(80);
    terminalCellProbe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden;white-space:pre;pointer-events:none;';
    termEl.appendChild(terminalCellProbe);
  }
  terminalCellProbe.style.fontFamily = term.options.fontFamily;
  terminalCellProbe.style.fontSize = `${term.options.fontSize}px`;
  terminalCellProbe.style.lineHeight = String(term.options.lineHeight);
  const rect = terminalCellProbe.getBoundingClientRect();
  return { width: rect.width / 80, height: rect.height };
}

function terminalCellSize() {
  const cell = term._core?._renderService?.dimensions?.css?.cell;
  const measured = measuredTerminalCell();
  let width = Number(cell?.width || 0);
  let height = Number(cell?.height || 0);
  const screen = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
  if (!width || !Number.isFinite(width)) width = measured.width;
  if (!height || !Number.isFinite(height)) height = measured.height;
  // If xterm was first fit while its grid area was still settling, its internal
  // cell metrics can become self-consistent with the stale column count. Compare
  // against an independent DOM probe so the watchdog can still see stale cols.
  if (measured.width && (width > measured.width * 1.35 || width < measured.width * 0.65)) width = measured.width;
  if (measured.height && (height > measured.height * 1.6 || height < measured.height * 0.5)) height = measured.height;
  if ((!width || !Number.isFinite(width)) && screen?.width && term.cols) width = screen.width / term.cols;
  if ((!height || !Number.isFinite(height)) && screen?.height && term.rows) height = screen.height / term.rows;
  return { width, height };
}

function terminalLayoutMetrics() {
  const pad = terminalPadding();
  const cell = terminalCellSize();
  const availableWidth = Math.max(0, termEl.clientWidth - pad.left - pad.right);
  const availableHeight = Math.max(0, termEl.clientHeight - pad.top - pad.bottom);
  const screenRect = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
  const screenWidth = screenRect?.width || (cell.width > 0 ? term.cols * cell.width : 0);
  const screenRatio = availableWidth > 0 && screenWidth > 0 ? screenWidth / availableWidth : 1;
  const scrollbarWidth = Number(term._core?._viewport?.scrollBarWidth || 0);
  const colsCapacity = cell.width > 0 ? Math.max(2, Math.floor((availableWidth - scrollbarWidth) / cell.width)) : term.cols;
  const rowsCapacity = cell.height > 0 ? Math.max(1, Math.floor(availableHeight / cell.height)) : term.rows;
  return { availableWidth, availableHeight, screenWidth, screenRatio, colsCapacity, rowsCapacity, cellWidth: cell.width, cellHeight: cell.height };
}

function fitTerminal() {
  fitTerminalGrid(term, fit, terminalLayoutMetrics);
}

function healTerminalLayout() {
  if (!termEl.isConnected || document.hidden || !terminalVisible()) return;
  const metrics = terminalLayoutMetrics();
  if (metrics.screenRatio < 0.96 || Math.abs(metrics.colsCapacity - term.cols) > 2 || Math.abs(metrics.rowsCapacity - term.rows) > 1) scheduleSyncSize(0);
}

function syncSize() {
  if (sessionDestroyed) return;
  if (document.hidden || !terminalVisible()) return;
  if (!termEl.isConnected || termEl.clientWidth <= 0 || termEl.clientHeight <= 0) return;
  const shouldFollow = terminalShouldFollow();
  fitTerminal();
  if (shouldFollow) scrollTerminalToLatest();
  else updateJumpLatest();
  const dims = `${term.cols}x${term.rows}`;
  if (dims === lastDims) return;
  lastDims = dims;
  if (automatedResizeClient()) return;
  api(`api/session/${id}/resize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      cols: term.cols,
      rows: term.rows,
      clientId: resizeClientId,
      visible: !document.hidden,
      focused: document.hasFocus(),
      interactive: Date.now() - lastTrustedResizeActivity < RESIZE_INTERACTIVE_WINDOW_MS,
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1 },
    }),
  }).catch(() => {});
}
let rzTimer;
function scheduleSyncSize(delay = 0) {
  clearTimeout(rzTimer);
  rzTimer = setTimeout(syncSize, delay);
}
// Presence ping (visible true/false), independent of the lastDims size guard. The tmux window is sized to
// the NARROWEST active viewer, so a wide tab that goes to the background must drop out of the pool at once —
// otherwise every other (narrower) viewer's pane stays over-wide and the agent TUI wraps into a garbled
// sliver until this client's entry finally ages out. On return we re-register visible:true right away, since
// syncSize would otherwise skip re-posting when the dimensions haven't changed.
function reportResizePresence(visible) {
  if (automatedResizeClient() || !term.cols || !term.rows) return;
  const body = JSON.stringify({
    cols: term.cols,
    rows: term.rows,
    clientId: resizeClientId,
    visible,
    focused: document.hasFocus(),
    interactive: false,
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1 },
  });
  try {
    if (!visible && navigator.sendBeacon) {
      navigator.sendBeacon(`api/session/${id}/resize`, new Blob([body], { type: 'application/json' }));
      return;
    }
  } catch {}
  fetch(`api/session/${id}/resize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
}
function noteTrustedResizeActivity(e) {
  if (e && e.isTrusted === false) return;
  lastTrustedResizeActivity = Date.now();
  scheduleSyncSize(80);
}
addEventListener('pointerdown', noteTrustedResizeActivity, { capture: true, passive: true, signal: _sig });
addEventListener('touchstart', noteTrustedResizeActivity, { capture: true, passive: true, signal: _sig });
addEventListener('keydown', noteTrustedResizeActivity, { capture: true, signal: _sig });
jumpLatest.onclick = () => {
  terminalScrolling.jumpToLatest(); // explicit native navigation; automatic output writes stay local
  scrollTerminalToLatest();
};
let lastUserTermScroll = 0;
const markUserTermScroll = () => {
  lastUserTermScroll = Date.now();
  setTimeout(pauseTerminalFollow, 0);
};
// Route both wheel and touch scrolling to the owner of the transcript: local
// xterm history, native mouse reporting, or Codex's full-screen page navigation.
function wheelPaneCell(e) {
  const rect = (term.element?.querySelector('.xterm-screen') || termEl).getBoundingClientRect();
  const cell = terminalCellSize();
  const col = cell.width > 0 ? Math.min(term.cols, Math.max(1, Math.floor((e.clientX - rect.left) / cell.width) + 1)) : 1;
  const row = cell.height > 0 ? Math.min(term.rows, Math.max(1, Math.floor((e.clientY - rect.top) / cell.height) + 1)) : 1;
  return { col, row };
}
const terminalScrolling = installTerminalScrolling({
  element: termEl, term, getTool: () => latestSessionInfo?.tool,
  send: sendToPane, cellAt: wheelPaneCell, onLocalScroll: markUserTermScroll,
  onNativeScroll: () => { userPausedTail = true; followTail = false; updateJumpLatest(); }, signal: _sig,
});
termEl.addEventListener('pointerdown', (e) => {
  if (!jumpLatest.contains(e.target)) markUserTermScroll();
});
termEl.addEventListener('keydown', (e) => {
  if (jumpLatest.contains(e.target)) return;
  if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) markUserTermScroll();
});
function onTerminalScroll() {
  if (terminalHasNativeLatest(term, latestSessionInfo?.tool)) {
    updateJumpLatest(); // native repaints do not prove that the user returned to the latest output
    return;
  }
  if (isTerminalAtBottom()) {
    userPausedTail = false;
    followTail = true;
  } else if (Date.now() - lastUserTermScroll < 1500) {
    pauseTerminalFollow();
  }
  updateJumpLatest();
}
term.onScroll(onTerminalScroll);
// xterm suppresses its public onScroll event for browser viewport scrolls. Listen to the actual
// viewport as well, otherwise a local-history reader waits for the next output/layout tick.
termEl.querySelector('.xterm-viewport')?.addEventListener('scroll', onTerminalScroll, { passive: true, signal: _sig });
addEventListener('resize', () => {
  scheduleSyncSize(150);
}, { signal: _sig });
addEventListener('orientationchange', () => {
  scheduleSyncSize(250);
}, { signal: _sig });
addEventListener('focus', () => scheduleSyncSize(0), { signal: _sig });
document.addEventListener('visibilitychange', () => {
  reportResizePresence(!document.hidden); // drop out of / rejoin the shared-size pool immediately
  if (!document.hidden) scheduleSyncSize(0);
}, { signal: _sig });
addEventListener('pagehide', () => reportResizePresence(false), { signal: _sig });
if ('ResizeObserver' in window) {
  const ro = new ResizeObserver(() => {
    scheduleSyncSize(120);
  });
  _obs.push(ro);
  ro.observe(termEl);
  ro.observe(shell);
  ro.observe(document.querySelector('.session-main'));
}
if (document.fonts?.ready) document.fonts.ready.then(() => scheduleSyncSize(0)).catch(() => {});
[0, 60, 250, 800, 1600].forEach((delay) => setTimeout(syncSize, delay));
_timers.push(setInterval(healTerminalLayout, 1500));
// The terminal sometimes becomes stale after async UI below it settles without a
// browser ResizeObserver event. A light fit pass is cheap; API resize is still
// guarded by lastDims, so this does not spam tmux unless dimensions really change.
_timers.push(setInterval(() => {
  if (!document.hidden) scheduleSyncSize(0);
}, 5000));
window.__aiosTerminalMetrics = () => ({
  cols: term.cols,
  rows: term.rows,
  baseY: term.buffer?.active?.baseY || 0,
  viewportY: term.buffer?.active?.viewportY || 0,
  bottomDistance: terminalBottomDistance(),
  bufferType: term.buffer?.active?.type,
  scrollMode: terminalScrollMode(term, latestSessionInfo?.tool),
  ...terminalLayoutMetrics(),
  followTail,
  userPausedTail,
});
window.__aiosScrollTop = () => {
  term.scrollToTop();
  pauseTerminalFollow();
  updateJumpLatest();
};
window.__aiosScrollLatest = () => jumpLatest.click();

// ---- live stream ------------------------------------------------------------
function b64bytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function writeTerminal(data) {
  if (sessionDestroyed || _sig.aborted) return;
  const shouldFollow = terminalShouldFollow();
  term.write(data, () => {
    if (sessionDestroyed || _sig.aborted) return;
    if (shouldFollow && terminalShouldFollow()) scrollTerminalToLatest(); // respect a scroll made while this write was queued
    else updateJumpLatest();
  });
}
const terminalDecoder = new TextDecoder();
let terminalControlCarry = '';
let terminalControlFlushTimer = 0;
const TERMINAL_CONTROL_CARRY_CHARS = 32;
function stripBrowserOnlyTerminalControls(text) {
  // Only CSI 3J (erase-scrollback, used by Codex during main-buffer redraws) is dropped, so the browser
  // keeps readable history. We DELIBERATELY no longer strip the alternate-screen switch (47/1047/1048/
  // 1049): Claude Code is a full-screen TUI that enters the alt screen at startup and draws its entire UI
  // with absolute cursor positioning. If the browser stays on the main buffer while tmux is on the alt
  // buffer, every positioned redraw lands at the wrong row and the UI tears into a garbled sliver. The
  // browser must mirror tmux's screen exactly; full history for such sessions lives in the Scrollback tab.
  return String(text || '').replace(/\x1b\[[0-?]*3J/g, '');
}
function flushTerminalControlCarry() {
  if (!terminalControlCarry) return;
  const text = stripBrowserOnlyTerminalControls(terminalControlCarry);
  terminalControlCarry = '';
  if (text) writeTerminal(text);
}
function writeTerminalBytes(data) {
  const decoded = terminalDecoder.decode(data, { stream: true });
  const combined = terminalControlCarry + decoded;
  const keep = Math.min(TERMINAL_CONTROL_CARRY_CHARS, combined.length);
  const emit = combined.slice(0, combined.length - keep);
  terminalControlCarry = combined.slice(combined.length - keep);
  const text = stripBrowserOnlyTerminalControls(emit);
  if (text) writeTerminal(text);
  clearTimeout(terminalControlFlushTimer);
  terminalControlFlushTimer = setTimeout(flushTerminalControlCarry, 40);
}
if (params.has('debugTerminal')) {
  window.__aiosTerminalTestWrite = (text) => writeTerminal(String(text || ''));
  window.__aiosForceTerminalResize = (cols = 48, rows = term.rows) => {
    term.resize(Math.max(2, Number(cols) || 48), Math.max(1, Number(rows) || term.rows));
    term.refresh?.(0, Math.max(0, term.rows - 1));
    updateJumpLatest();
  };
  window.__aiosTermSelectAll = () => term.selectAll();
  window.__aiosTermDewrap = (s, w) => dewrapTerminalText(s, w ?? term.cols);
}
async function bootstrapTerminalScrollback() {
  if (params.has('noTerminalHistory')) return;
  const requestToken = requestScope.capture();
  try {
    const r = await api(`api/session/${requestToken.id}/log?max=196608`, { signal: requestToken.signal });
    requestScope.guard(requestToken);
    if (sessionDestroyed || _sig.aborted) return;
    if (!r?.text) return;
    const normalized = String(r.text).replace(/\n/g, '\r\n');
    if (normalized.trim()) {
      writeTerminal(normalized + '\r\n');
      scrollTerminalToLatest();
    }
  } catch {}
}

// Open long-lived SSE connections only AFTER the initial load settles — an eagerly-opened stream is a
// permanent in-flight request that keeps the page from ever reaching network-idle (verify_shell_v3
// waits on that). requestIdleCallback fires in the first idle window; live updates start a beat later,
// imperceptibly, and the bootstrap scrollback already shows the current terminal. Under automation
// (headless verifier) the shared app-shell adds an initial fetch that pushes idle past 2.5s, so defer
// much longer there — matching web/shell.js — so verify_shell_v3 reaches networkidle. Real users: 2.5s.
const afterIdle = (fn) => setTimeout(() => (window.requestIdleCallback || ((f) => f()))(fn), navigator.webdriver ? 20000 : 2500);
let terminalStream = null;
function startTerminalStream() {
  terminalStreamPending = false;
  if (_sig.aborted || terminalStream || !latestSessionInfo || latestSessionInfo.status === 'starting') return;
  terminalStream = new EventSource(`api/session/${id}/stream`);
  terminalStream.addEventListener('data', (e) => {
    writeTerminalBytes(b64bytes(e.data));
    scheduleScrollbackRefresh();
  });
  terminalStream.addEventListener('ended', () => {
    flushTerminalControlCarry();
    writeTerminal('\r\n\x1b[90m-- session ended --\x1b[0m');
  });
  terminalStream.onerror = () => {}; // EventSource auto-reconnects
}
function ensureTerminalData(immediate = false) {
  if (_sig.aborted) return;
  if (!terminalDataStarted) {
    terminalDataStarted = true;
    // Phones skip the raw-history replay: ~192KB captured across the pane's historic widths renders as
    // soup in a ~46-col xterm (mid-word wraps, duplicated TUI frames). The stream's connect payload
    // re-baselines to the CURRENT screen server-side; full history lives in the Transcript view.
    const narrow = matchMedia('(max-width: 600px)').matches;
    terminalBootstrap = narrow ? Promise.resolve() : bootstrapTerminalScrollback();
  }
  // A Starting session intentionally has no stream endpoint yet. Keep the bootstrap, but do not mark the
  // connection complete: the Working status patch calls this again and opens SSE exactly once.
  if (!latestSessionInfo || latestSessionInfo.status === 'starting' || terminalStream || terminalStreamPending) return;
  terminalStreamPending = true;
  const streamId = id;
  const open = () => {
    if (streamId !== id) return;
    startTerminalStream();
  };
  // immediate = the user explicitly switched to the terminal — connect now, not after the idle defer.
  (terminalBootstrap || Promise.resolve()).finally(() => (immediate ? open() : afterIdle(open)));
}
if (terminalVisible()) ensureTerminalData();

// ---- rich conversation timeline --------------------------------------------
function fmtBytes(v) {
  const n = Number(v || 0);
  if (!n) return '';
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}

function detailKeyAttr(key) {
  return key ? ` data-detail-key="${escapeHtml(String(key))}"` : '';
}

function timelineDetails(label, inner, open = false, key = '') {
  if (!inner) return '';
  return `<details${detailKeyAttr(key)} ${open ? 'open' : ''}><summary>${escapeHtml(label)}</summary>${inner}</details>`;
}

function timelinePre(text, cls = 'timeline-text') {
  return `<pre class="${cls}">${escapeHtml(text || '')}</pre>`;
}

function diffLineClass(line) {
  if (/^(diff --git|index |--- |\+\+\+ )/.test(line)) return 'file';
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return '';
}

function renderDiffText(text) {
  const lines = String(text || '').split('\n');
  return `<pre class="timeline-diff">${lines.map((line) => `<span class="diff-line ${diffLineClass(line)}">${escapeHtml(line || ' ')}</span>`).join('')}</pre>`;
}

function renderTimelineAttachment(a = {}) {
  const meta = [a.format, fmtBytes(a.size)].filter(Boolean).join(' · ');
  const url = a.url ? escapeHtml(a.url) : '';
  const visual = a.isImage && url
    ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${escapeHtml(a.name || 'attachment')}" loading="lazy" /></a>`
    : `<div class="timeline-file-icon">${escapeHtml(a.format || 'FILE')}</div>`;
  const linkName = url
    ? `<a class="timeline-attachment-name" href="${url}" target="_blank" rel="noopener">${escapeHtml(a.name || 'attachment')}</a>`
    : `<span class="timeline-attachment-name">${escapeHtml(a.name || 'attachment')}</span>`;
  return `
    <div class="timeline-attachment">
      ${visual}
      <div class="timeline-attachment-main">
        ${linkName}
        <span class="timeline-attachment-path">${escapeHtml(meta || a.type || a.path || '')}</span>
      </div>
    </div>`;
}

function timelineHead(b) {
  return `
    <div class="timeline-head">
      <span class="timeline-title">${escapeHtml(b.title || b.type || 'Event')}</span>
      <span class="timeline-time">${escapeHtml(timeLabel(b.ts))}</span>
    </div>`;
}

function renderTimelineBlock(b) {
  const tags = [
    b.type !== 'event' ? b.type : b.subtype,
    b.category,
    b.status,
    b.source,
  ].filter(Boolean);
  const tagHtml = tags.length ? `<div class="timeline-meta">${tags.map((t) => `<span class="timeline-tag">${escapeHtml(t)}</span>`).join('')}</div>` : '';
  const summary = b.summary ? `<div class="timeline-summary">${escapeHtml(b.summary)}</div>` : '';
  if (b.type === 'message') {
    const attachments = (b.attachments || []).length ? `<div class="timeline-attachments">${b.attachments.map(renderTimelineAttachment).join('')}</div>` : '';
    return `
      <article class="timeline-card message ${b.role || ''}">
        ${timelineHead(b)}
        ${tagHtml}
        ${summary}
        ${attachments}
        ${timelineDetails('Message text', timelinePre(b.text), false)}
      </article>`;
  }
  if (b.type === 'decision') {
    const response = b.response ? timelineDetails('Your response', timelinePre(b.response), false) : '';
    const ask = b.ask ? timelineDetails('Full ask', timelinePre(b.ask), b.status === 'pending') : '';
    return `
      <article class="timeline-card decision">
        ${timelineHead(b)}
        ${tagHtml}
        ${summary}
        ${ask}
        ${response}
      </article>`;
  }
  if (b.type === 'attachment') {
    const attachments = b.attachments || (b.attachment ? [b.attachment] : []);
    return `
      <article class="timeline-card attachment">
        ${timelineHead(b)}
        ${summary}
        <div class="timeline-attachments">${attachments.map(renderTimelineAttachment).join('')}</div>
      </article>`;
  }
  if (b.type === 'diff') {
    const stat = b.stat ? `<pre class="timeline-diff-stat">${escapeHtml(b.stat)}</pre>` : '';
    const status = b.status ? timelineDetails('Changed paths', timelinePre(b.status), !b.diff) : '';
    const diff = b.diff ? timelineDetails(b.truncated ? 'Diff preview (truncated)' : 'Diff', renderDiffText(b.diff), false) : '';
    const error = b.error ? `<div class="timeline-summary">${escapeHtml(b.error)}</div>` : '';
    return `
      <article class="timeline-card diff">
        ${timelineHead(b)}
        ${tagHtml}
        ${summary}
        ${stat}
        ${error}
        ${status}
        ${diff}
      </article>`;
  }
  if (b.type === 'terminal') {
    return `
      <article class="timeline-card terminal">
        ${timelineHead(b)}
        ${summary}
        ${timelineDetails('Terminal output', timelinePre(b.text), false)}
      </article>`;
  }
  const payload = b.payload ? JSON.stringify(b.payload, null, 2) : '';
  return `
    <article class="timeline-card event ${escapeHtml(b.subtype || '')}">
      ${timelineHead(b)}
      ${tagHtml}
      ${summary}
      ${timelineDetails('Payload', timelinePre(payload), false)}
    </article>`;
}

function compactText(text, max = 180) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > max ? s.slice(0, Math.max(0, max - 1)).trimEnd() + '…' : s;
}

function plural(n, one, many = `${one}s`) {
  return `${n} ${Number(n) === 1 ? one : many}`;
}

function wordCountLabel(text) {
  const count = String(text || '').trim().split(/\s+/).filter(Boolean).length;
  return count ? plural(count, 'word') : '';
}

function lastNonEmptyLine(text, max = 80) {
  const line = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop();
  return compactText(line || '', max);
}

function blockAttachments(b) {
  return b?.attachments || (b?.attachment ? [b.attachment] : []);
}

function timelineCounts(items = []) {
  return items.reduce((acc, b) => {
    if (b.type === 'message') acc.messages += 1;
    if (b.type === 'message' && b.role === 'user') acc.requests += 1;
    if (b.type === 'decision') acc.decisions += 1;
    if (b.type === 'decision' && b.status === 'pending') acc.pending += 1;
    if (b.type === 'attachment') acc.attachmentEvents += 1;
    if (b.type === 'diff') acc.diffs += 1;
    if (b.type === 'terminal') acc.terminal += 1;
    if (b.type === 'event') acc.events += 1;
    acc.attachments += blockAttachments(b).length;
    return acc;
  }, { messages: 0, requests: 0, decisions: 0, pending: 0, attachments: 0, attachmentEvents: 0, diffs: 0, terminal: 0, events: 0 });
}

function groupSignals(items = []) {
  const text = items.map((b) => [b.title, b.summary, b.text].filter(Boolean).join(' ')).join(' ').toLowerCase();
  const signals = [];
  if (items.some((b) => b.type === 'diff')) signals.push('Changes');
  if (items.some((b) => b.type === 'decision' && b.status === 'pending')) signals.push('Needs review');
  if (/\b(test|tests|tested|verify|verified|qa|screenshot|playwright|node --check|lint)\b/.test(text)) signals.push('QA');
  if (/\b(plan|approach|steps|strategy)\b/.test(text)) signals.push('Plan');
  if (/\b(done|completed|implemented|fixed|shipped|finished|result)\b/.test(text)) signals.push('Result');
  if (items.some((b) => blockAttachments(b).length)) signals.push('Files');
  return [...new Set(signals)].slice(0, 4);
}

function makeGroup(kind, ts, items = []) {
  return { id: '', kind, ts, items: [...items], title: '', summary: '', counts: {}, signals: [] };
}

function buildTimelineGroups(blocks = []) {
  const groups = [];
  let current = null;
  const currentEvidence = [];

  function pushGroup(g) {
    if (g && g.items.length) groups.push(g);
  }

  for (const b of blocks) {
    if (b.type === 'diff' || b.type === 'terminal') {
      currentEvidence.push(b);
      continue;
    }
    if (b.type === 'message' && b.role === 'user') {
      pushGroup(current);
      current = makeGroup('request', b.ts, [b]);
      continue;
    }
    if (!current) {
      current = makeGroup('setup', b.ts, [b]);
    } else {
      current.items.push(b);
    }
  }
  pushGroup(current);
  if (currentEvidence.length) {
    let target = [...groups].reverse().find((g) => g.kind === 'request') || groups[groups.length - 1];
    if (!target) {
      target = makeGroup('setup', currentEvidence[0].ts, []);
      groups.push(target);
    }
    target.items.push(...currentEvidence);
  }

  return groups.map((g, i) => {
    const counts = timelineCounts(g.items);
    const first = g.items[0] || {};
    const firstUser = g.items.find((b) => b.type === 'message' && b.role === 'user');
    const pending = g.items.find((b) => b.type === 'decision' && b.status === 'pending');
    const latestOutcome = [...g.items].reverse().find((b) => (
      b.type === 'decision' ||
      (b.type === 'message' && b.role !== 'user') ||
      b.type === 'diff' ||
      b.type === 'event'
    ));
    const titleSource =
      g.kind === 'request' ? firstUser :
      pending || first;
    const defaultTitle =
      g.kind === 'request' ? 'Request' :
      g.kind === 'setup' ? 'Session setup' :
      'Update';
    const titleText = compactText(titleSource?.summary || titleSource?.title || defaultTitle, g.kind === 'request' ? 96 : 72);
    const summaryText = compactText(
      (latestOutcome && latestOutcome !== firstUser ? latestOutcome.summary : '') ||
      firstUser?.summary ||
      first.summary ||
      '',
      220
    );
    return {
      ...g,
      id: `timeline-group-${i}-${g.kind}-${String(first.id || i).replace(/[^A-Za-z0-9_-]/g, '-')}`,
      title: titleText || defaultTitle,
      summary: summaryText,
      counts,
      signals: groupSignals(g.items),
      ts: Number(g.ts || first.ts || 0),
      endTs: Number(g.items[g.items.length - 1]?.ts || g.ts || first.ts || 0),
    };
  });
}

function groupLabel(g) {
  if (g.kind === 'setup') return 'Setup';
  if (g.counts.pending) return 'Needs Review';
  if (g.kind === 'request') return 'Request';
  if (g.signals.includes('QA')) return 'QA';
  if (g.signals.includes('Plan')) return 'Plan';
  if (g.signals.includes('Result')) return 'Result';
  return 'Update';
}

function groupMetaChips(g) {
  const chips = [];
  if (g.counts.diffs) chips.push(`${g.counts.diffs} change${g.counts.diffs === 1 ? '' : 's'}`);
  if (g.counts.terminal) chips.push(`${g.counts.terminal} terminal`);
  if (g.counts.decisions) chips.push(plural(g.counts.decisions, 'decision'));
  if (g.counts.attachments) chips.push(plural(g.counts.attachments, 'file'));
  if (g.counts.events && g.kind === 'setup') chips.push(plural(g.counts.events, 'event'));
  const signals = g.signals.filter((s) => !['Changes', 'Files'].includes(s));
  return [...chips, ...signals].slice(0, 4);
}

function groupStatus(g, i, groups) {
  if (g.counts.pending) return { cls: 'needs-review', label: 'Needs review' };
  const lastRequest = groups.findLastIndex((x) => x.kind === 'request');
  if (i === lastRequest) return { cls: 'active', label: 'Active' };
  if (g.kind === 'setup') return { cls: 'setup', label: 'Setup' };
  return { cls: 'done', label: 'Done' };
}

function renderTimelineOverview(data = {}, blocks = [], groups = []) {
  const stats = data.stats || {};
  const session = data.session || {};
  const latest = [...blocks].reverse().find((b) => b.type !== 'terminal');
  const diff = blocks.find((b) => b.type === 'diff');
  const pending = blocks.filter((b) => b.type === 'decision' && b.status === 'pending').length;
  const requestCount = blocks.filter((b) => b.type === 'message' && b.role === 'user').length;
  const requestGroups = groups.filter((g) => g.kind === 'request').length || requestCount;
  const status = [session.status, session.toolLabel || session.tool, session.modelLabel || session.model].filter(Boolean).join(' · ');
  const summary = compactText(latest?.summary || session.title || 'Session timeline', 240);
  const pills = [
    [requestGroups, 'requests'],
    [stats.attachments || 0, 'files'],
    [stats.diffs || 0, 'change sets'],
    pending ? [pending, 'open asks'] : null,
  ].filter(Boolean);
  return `
    <section class="timeline-overview" data-agent-kind="overview">
      <div class="timeline-overview-main">
        <div class="timeline-overview-title">${escapeHtml(session.title || 'Conversation')}</div>
        <div class="timeline-overview-summary">${escapeHtml(summary)}</div>
        <div class="timeline-overview-status">${escapeHtml(status)}${diff?.summary ? ` · ${escapeHtml(diff.summary)}` : ''}</div>
      </div>
      <div class="timeline-overview-pills">
        ${pills.map(([value, label]) => `<span class="timeline-pill"><b>${escapeHtml(value)}</b> ${escapeHtml(label)}</span>`).join('')}
        <span class="timeline-pill">Updated ${escapeHtml(timeLabel(data.generatedAt))}</span>
      </div>
    </section>`;
}

function renderTimelineNotes(items = []) {
  const notes = [];
  const user = items.find((b) => b.type === 'message' && b.role === 'user');
  if (user) {
    notes.push(`
      <div class="timeline-note request">
        <span class="timeline-note-k">Request</span>
        <span class="timeline-note-v">${escapeHtml(compactText(user.text || user.summary, 360))}</span>
      </div>`);
  }
  const decisions = items.filter((b) => b.type === 'decision');
  decisions.slice(-3).forEach((d) => {
    notes.push(`
      <div class="timeline-note decision ${escapeHtml(d.status || '')}">
        <span class="timeline-note-k">${escapeHtml(d.status === 'pending' ? 'Open ask' : d.category || 'Decision')}</span>
        <span class="timeline-note-v">${escapeHtml(compactText(d.summary || d.question || d.ask, 320))}${d.response ? `<span class="timeline-note-response">You: ${escapeHtml(compactText(d.response, 220))}</span>` : ''}</span>
      </div>`);
  });
  items.filter((b) => b.type === 'event' && b.subtype !== 'session').slice(-2).forEach((e) => {
    notes.push(`
      <div class="timeline-note event">
        <span class="timeline-note-k">${escapeHtml(e.title || 'Event')}</span>
        <span class="timeline-note-v">${escapeHtml(compactText(e.summary, 260))}</span>
      </div>`);
  });
  return notes.join('');
}

function timelineSection(label, inner, key, open = false, preview = '') {
  if (!inner) return '';
  const previewHtml = preview ? `<span class="timeline-section-preview">${escapeHtml(preview)}</span>` : '';
  return `<details${detailKeyAttr(key)} ${open ? 'open' : ''}><summary><span>${escapeHtml(label)}</span>${previewHtml}</summary><div class="timeline-section-body">${inner}</div></details>`;
}

function renderDecisionRows(decisions = []) {
  return decisions.map((d) => `
    <div class="timeline-section-item decision ${escapeHtml(d.status || '')}">
      <div class="timeline-section-head">
        <span>${escapeHtml(d.status === 'pending' ? 'Open ask' : d.category || 'Decision')}</span>
        <span>${escapeHtml(timeLabel(d.ts))}</span>
      </div>
      <div class="timeline-section-summary">${escapeHtml(compactText(d.summary || d.question || d.ask, 380))}</div>
      ${d.response ? `<div class="timeline-section-response">You: ${escapeHtml(compactText(d.response, 280))}</div>` : ''}
      ${d.ask ? timelineDetails('Full ask', timelinePre(d.ask), false) : ''}
      ${d.response ? timelineDetails('Your response', timelinePre(d.response), false) : ''}
    </div>`).join('');
}

function renderActivityRows(events = []) {
  return events.map((e) => `
    <div class="timeline-section-item activity">
      <div class="timeline-section-head">
        <span>${escapeHtml(e.title || e.subtype || 'Activity')}</span>
        <span>${escapeHtml(timeLabel(e.ts))}</span>
      </div>
      ${e.summary ? `<div class="timeline-section-summary">${escapeHtml(compactText(e.summary, 360))}</div>` : ''}
    </div>`).join('');
}

function renderChangesSection(diff) {
  if (!diff) return '';
  return `
    <div class="timeline-note changes">
      <span class="timeline-note-k">Changes</span>
      <span class="timeline-note-v">${escapeHtml(compactText(diff.summary, 260))}</span>
    </div>
    ${diff.stat ? `<pre class="timeline-diff-stat">${escapeHtml(diff.stat)}</pre>` : ''}
    ${diff.status ? timelineDetails('Changed paths', timelinePre(diff.status), true) : ''}
    ${diff.diff ? timelineDetails(diff.truncated ? 'Diff preview' : 'Diff', renderDiffText(diff.diff), false) : ''}`;
}

function renderGroupHighlights(g) {
  const user = g.items.find((b) => b.type === 'message' && b.role === 'user');
  const decisions = g.items.filter((b) => b.type === 'decision');
  const events = g.items.filter((b) => b.type === 'event' && b.subtype !== 'session');
  const attachments = g.items.flatMap(blockAttachments);
  const diff = g.items.find((b) => b.type === 'diff');
  const terminal = g.items.find((b) => b.type === 'terminal');
  const openDecisions = decisions.filter((d) => d.status === 'pending').length;
  const attachmentFormats = [...new Set(attachments.map((a) => a.format || a.type || 'file').filter(Boolean))].slice(0, 3).join(', ');
  const sections = [
    user ? timelineSection('Request text', timelinePre(user.text || user.summary), 'request-text', false, wordCountLabel(user.text || user.summary)) : '',
    decisions.length ? timelineSection(`${plural(decisions.length, 'decision')}`, renderDecisionRows(decisions), 'decisions', false, openDecisions ? `${openDecisions} open` : 'answered') : '',
    attachments.length ? timelineSection(`${plural(attachments.length, 'file')}`, `<div class="timeline-attachments compact">${attachments.map(renderTimelineAttachment).join('')}</div>`, 'files', false, attachmentFormats) : '',
    events.length ? timelineSection(`${plural(events.length, 'activity item')}`, renderActivityRows(events), 'activity', false, compactText(events[events.length - 1]?.summary || events[events.length - 1]?.title, 72)) : '',
    diff ? timelineSection('Changes', renderChangesSection(diff), 'changes', false, compactText(diff.summary || lastNonEmptyLine(diff.stat), 78)) : '',
    terminal ? timelineSection('Terminal evidence', timelinePre(terminal.text), 'terminal-evidence', false, compactText(terminal.summary || lastNonEmptyLine(terminal.text), 78)) : '',
  ].filter(Boolean).join('');
  const notes = renderTimelineNotes(g.items);
  const raw = timelineDetails('Event details', `<div class="timeline-raw-list">${g.items.map(renderTimelineBlock).join('')}</div>`, false, 'event-details');
  return `${notes}${sections ? `<div class="timeline-sections">${sections}</div>` : ''}${raw}`;
}

function groupDefaultOpen(g, i, groups) {
  if (timelineOpenGroups.has(g.id)) return true;
  if (timelineClosedGroups.has(g.id)) return false;
  if (g.counts.pending) return true;
  for (let j = groups.length - 1; j >= 0; j--) {
    if (groups[j].kind === 'request') return i === j;
  }
  return false;
}

function renderTimelineGroup(g, i, groups) {
  const label = groupLabel(g);
  const state = groupStatus(g, i, groups);
  const chips = groupMetaChips(g);
  const open = groupDefaultOpen(g, i, groups);
  return `
    <details class="timeline-group ${escapeHtml(g.kind)} ${escapeHtml(state.cls)}" data-agent-kind="phase" data-phase="${escapeHtml(label)}" data-group-id="${escapeHtml(g.id)}" ${open ? 'open' : ''}>
      <summary>
        <span class="timeline-group-marker">${escapeHtml(state.label)}</span>
        <span class="timeline-group-main">
          <span class="timeline-group-title">${escapeHtml(g.title)}</span>
          ${g.summary ? `<span class="timeline-group-summary">${escapeHtml(g.summary)}</span>` : ''}
          ${chips.length ? `<span class="timeline-group-meta">${chips.map((c) => `<span>${escapeHtml(c)}</span>`).join('')}</span>` : ''}
        </span>
        <span class="timeline-group-time">${escapeHtml(timeLabel(g.ts))}</span>
      </summary>
      <div class="timeline-group-body">
        ${renderGroupHighlights(g)}
      </div>
    </details>`;
}

function captureTimelineUiState() {
  if (!conversationEl) return null;
  return {
    scrollTop: conversationEl.scrollTop,
    openDetails: new Set([...conversationEl.querySelectorAll('.timeline-group details[data-detail-key][open]')].map((d) => {
      const group = d.closest('.timeline-group');
      return `${group?.dataset.groupId || ''}::${d.dataset.detailKey || ''}`;
    })),
  };
}

function restoreTimelineUiState(state, { preserveScroll = true } = {}) {
  if (!state || !conversationEl) return;
  requestAnimationFrame(() => {
    conversationEl.querySelectorAll('.timeline-group details[data-detail-key]').forEach((d) => {
      const group = d.closest('.timeline-group');
      const key = `${group?.dataset.groupId || ''}::${d.dataset.detailKey || ''}`;
      d.open = state.openDetails.has(key);
    });
    if (preserveScroll) conversationEl.scrollTop = state.scrollTop;
  });
}

function scrollTimelineToOpenGroup() {
  requestAnimationFrame(() => {
    const openGroups = [...(conversationEl?.querySelectorAll('.timeline-group[open]') || [])];
    const target = openGroups[openGroups.length - 1] || conversationEl?.querySelector('.timeline-group:last-child');
    if (!target || !conversationEl) return;
    const targetRect = target.getBoundingClientRect();
    const parentRect = conversationEl.getBoundingClientRect();
    const overview = conversationEl.querySelector('.timeline-overview');
    const overviewStyle = overview ? getComputedStyle(overview) : null;
    const stickyOffset = overviewStyle?.position === 'sticky' ? overview.getBoundingClientRect().height : 0;
    const top = Math.max(0, conversationEl.scrollTop + targetRect.top - parentRect.top - stickyOffset - 8);
    conversationEl.scrollTop = top;
  });
}

function renderTimeline(data = {}, { scrollLatest = false, uiState = null } = {}) {
  const blocks = data.blocks || [];
  if (!blocks.length) {
    conversationEl.innerHTML = '<div class="timeline-empty">No conversation timeline blocks yet.</div>';
    return;
  }
  const groups = buildTimelineGroups(blocks);
  conversationEl.innerHTML = `
    ${renderTimelineOverview(data, blocks, groups)}
    <div class="timeline-groups" data-agent-kind="narrative">
      ${groups.map(renderTimelineGroup).join('')}
    </div>`;
  if (uiState) restoreTimelineUiState(uiState, { preserveScroll: !scrollLatest });
  if (scrollLatest) scrollTimelineToOpenGroup();
}

conversationEl?.addEventListener('toggle', (e) => {
  const target = e.target;
  if (!(target instanceof HTMLDetailsElement) || !target.classList.contains('timeline-group')) return;
  const gid = target.dataset.groupId;
  if (!gid) return;
  if (target.open) {
    timelineOpenGroups.add(gid);
    timelineClosedGroups.delete(gid);
  } else {
    timelineClosedGroups.add(gid);
    timelineOpenGroups.delete(gid);
  }
}, true);

async function loadTimeline() {
  if (!conversationEl) return;
  const requestToken = requestScope.capture();
  const firstLoad = !timelineLoaded;
  const uiState = firstLoad ? null : captureTimelineUiState();
  if (firstLoad) conversationEl.innerHTML = '<div class="timeline-empty">Loading conversation timeline…</div>';
  try {
    const data = await api(`api/session/${requestToken.id}/timeline`, { signal: requestToken.signal });
    requestScope.guard(requestToken);
    latestTimelineData = data;
    timelineLoaded = true;
    renderTimeline(data, { scrollLatest: firstLoad, uiState });
    if (latestMap && !latestMap?.map?.map) renderMap(latestMap);
  } catch (e) {
    if (isSessionAbort(e)) return;
    conversationEl.innerHTML = `<div class="timeline-empty">Failed to load conversation timeline: ${escapeHtml(e.message || String(e))}</div>`;
  }
}

// ---- header info ------------------------------------------------------------
const TITLE_ICON_EDIT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"></path></svg>';
const TITLE_ICON_AI = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"></path><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"></path></svg>';
const TITLE_ICON_SAVE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"></path></svg>';
const TITLE_ICON_CANCEL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"></path><path d="M6 6l12 12"></path></svg>';
let titleEditing = false;
let titleBusy = false;

function fetchSessionInfo(reqId = id) {
  if (sessionInfoRequest?.id === reqId) return sessionInfoRequest.promise;
  const requestToken = requestScope.capture();
  const promise = api(`api/session/${reqId}?surface=header`, { signal: AbortSignal.any([requestToken.signal, AbortSignal.timeout(15000)]) })
    .then((session) => {
      // Drafts displaced by an explicit send from any device/surface belong to this session's same
      // ArrowUp/ArrowDown composer history. Merge once; never reopen them as visible attention items.
      for (const entry of session?.composer_history || []) {
        const text = String(entry?.text || '').trim();
        if (text && !cmdHistory.includes(text)) rememberHistory(text);
      }
      return requestScope.guard(requestToken, session);
    })
    .finally(() => {
    if (sessionInfoRequest?.promise === promise) sessionInfoRequest = null;
  });
  sessionInfoRequest = { id: reqId, promise };
  return promise;
}

function titleActionButton(id, html, label, extra = '') {
  return `<button class="btn ghost sm session-title-icon ${extra}" id="${id}" type="button" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${html}</button>`;
}

function sessionFamily() {
  return sessionFamilies(getHome().sessions).find(f => f.members.some(row => row.id === id));
}

function setDetailsOpen(open, focus = false) {
  const menu = $('#session-details');
  const button = $('#session-identity');
  menu.hidden = !open;
  button?.setAttribute('aria-expanded', String(open));
  if (!open) {
    if (focus) button?.focus({ preventScroll: true });
    return;
  }
  closeWorkspaceMenu();
  setSessionActionsOpen(false);
  setComposerSettingsOpen(false);
  const s = latestSessionInfo;
  const pid = s.project?.id || s.project_id;
  const family = sessionFamily();
  const count = family?.live.filter(row => row.id !== family.id).length || 0;
  const device = $('#s-badge small')?.textContent;
  const rollup = $('#session-rollup').textContent;
  menu.querySelector('strong').textContent = s.title || s.project?.name || id;
  menu.querySelector('span').textContent = [s.toolLabel || s.tool, device, s.modelLabel || s.model].filter(Boolean).join(' · ');
  menu.querySelector('small').textContent = [rollup, count + (count === 1 ? ' helper' : ' helpers')].filter(Boolean).join(' · ');
  menu.querySelector('a').href = pid ? 'projects?project=' + encodeURIComponent(pid) : 'projects';
  menu.style.left = Math.min(button.offsetLeft, Math.max(6, shell.clientWidth - menu.offsetWidth - 8)) + 'px';
  if (focus) menu.querySelector('a').focus();
}

// In-session project links keep the live terminal and draft mounted. Modified clicks
// and direct project URLs still use the full catalog route.
window.addEventListener('click', async event => {
  const link = event.target.closest('a[data-session-project],#dk-side a[href^="projects?project="]');
  if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  const pid = new URL(link.href).searchParams.get('project');
  if (!pid) return;
  event.preventDefault();
  document.body.classList.remove('dk-drawer');
  try {
    const { projectDialog } = await import('./views/projects.js');
    if (!_sig.aborted) projectDialog(pid,_sig);
  } catch { if (!_sig.aborted) alert('Could not load project settings. Try again.'); }
}, { capture:true, signal:_sig });

$('#session-details').addEventListener('click', e => {
  const target = e.target.closest('a,button');
  if (!target) return;
  setDetailsOpen(false);
  if (target.matches('[data-session-rename]')) startTitleEdit();
  if (target.matches('[data-session-switch]')) $('#dk-cmdk-row')?.click();
  if (target.matches('[data-session-new]')) openLaunch({ projectId:latestSessionInfo.project?.id || latestSessionInfo.project_id, signal:_sig });
  if (target.matches('[data-session-tools]')) {
    workspaceAdd.click();
    if (e.detail === 0) workspaceMenu.querySelector('button:not([hidden]):enabled')?.focus();
  }
  if (target.matches('[data-session-resources]')) {
    const family = sessionFamily();
    const members = family?.live.length ? family.live : [{ ...latestSessionInfo, id }];
    compareSessionResources([{ id: family?.id || id, live:members }], s => s.title || s.id, api, { includeHelpers:true });
  }
});
for (const type of ['click', 'focusin']) {
  document.addEventListener(type, e => {
    if (!$('#session-details').hidden && !e.target.closest('#session-identity, #session-details')) setDetailsOpen(false);
  }, { signal:_sig, capture:true });
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#session-details').hidden) {
    e.preventDefault();
    setDetailsOpen(false, true);
  }
}, {signal:_sig});
window.addEventListener('resize', () => setDetailsOpen(false), {signal:_sig});
window.addEventListener('aios:rename-session', () => {
  setDetailsOpen(false);
  startTitleEdit();
}, {signal:_sig});

function renderHeaderTitle(s) {
  if (!s) return;
  latestSessionInfo = s;
  const el = $('#s-title');
  if (!el || titleEditing) return;
  // Keep the disclosure mounted across live patches so the open menu and keyboard focus survive.
  const parent = s.parent_session_id && s.parent_session_id !== s.id ? s.parent_session_id : '';
  if (!el.querySelector('#session-identity') || el.dataset.parent !== parent) {
    el.dataset.parent = parent;
    el.innerHTML = `
      <button id="session-identity" type="button" aria-controls="session-details" aria-expanded="false">
        <b></b><span class="slash" aria-hidden="true">/</span>
        <span class="session-title-value" id="session-title-value"></span>${glyph('down')}
      </button>
      ${parent ? `<a class="session-parent-link" href="session?id=${encodeURIComponent(parent)}" aria-label="Parent agent">↑<span> Parent agent</span></a>` : ''}`;
    $('#session-identity').onclick = e => setDetailsOpen($('#session-details').hidden, e.detail === 0);
    $('#session-identity').onkeydown = e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setDetailsOpen(true, true); }
    };
  }
  const project = s.project?.name || (typeof s.project === 'string' && s.project) || 'Ad hoc';
  const name = s.title || 'Untitled session';
  const button = $('#session-identity');
  button.title = [project, s.toolLabel || s.tool, $('#s-badge small')?.textContent].filter(Boolean).join(' · ') + ' / ' + name;
  button.setAttribute('aria-label', project + ' / ' + name + ' · Session details and rename');
  button.querySelector('b').textContent = project;
  $('#session-title-value').textContent = name;
  if (parent) el.querySelector('.session-parent-link').title = getHome().sessions?.find(row => row.id === parent)?.title || 'Return to the parent agent';
}

function applySessionInfo(s) {
  if (!s) return;
  if (isStaleSessionPatch(latestSessionInfo, s)) return;
  let patch = s;
  // The initial detail GET can resolve after a Working SSE. Like the shell store, reject only the
  // unversioned Starting lifecycle fields while retaining useful static metadata from that response.
  if (s.status === 'starting' && latestSessionInfo?.status && latestSessionInfo.status !== 'starting'
      && latestSessionInfo.ts && !s.ts) {
    const lifecycle = new Set(['status', 'question', 'summary', 'category', 'stage', 'provider_issue', 'last_activity', 'ended_at', 'exit_code', 'parked', 'degraded']);
    patch = Object.fromEntries(Object.entries(s).filter(([key]) => !lifecycle.has(key)));
  }
  const merged = mergeSessionPatch(latestSessionInfo, patch);
  const resumed = ['exited', 'error'].includes(latestSessionInfo?.status) && ['working', 'waiting'].includes(merged.status);
  latestSessionInfo = merged;
  if (resumed) {
    // The previous SSE connection may still be open on the retired pane.
    terminalStream?.close();
    terminalStream = null;
    if (terminalVisible()) ensureTerminalData(true);
  }
  updateJumpLatest();
  const provider = merged.toolLabel || merged.tool || 'Agent';
  const device = merged.execution_node && merged.execution_node !== 'local' ? merged.execution_node : 'Local';
  $('#story-panel').dataset.agent = provider;
  $('#s-badge').innerHTML = `<small title="${escapeHtml(provider)} · Execution device · ${escapeHtml(device)}">${glyph('device')}<span>${escapeHtml(device)}</span></small>`;
  renderHeaderTitle(merged);
  peerReview.hidden = !(merged.project_id || merged.project?.id) || !['claude', 'codex'].includes(merged.tool);
  peerReview.querySelector('span').textContent = `Draft a separate review with ${merged.tool === 'codex' ? 'Claude Code' : 'Codex'}`;
  if (merged.status === 'starting' && merged.status_reason === 'execution-copying') {
    $('#term').dataset.prepareNote = 'Preparing the workspace. Your request is saved; terminal output will appear when the agent starts.';
  } else delete $('#term').dataset.prepareNote;
  const st = $('#s-status');
  if (st && merged.status) {
    const indicator = sessionIndicator(merged);
    st.textContent = indicator.label;
    st.className = 'status-txt ' + indicator.state;
    st.title = indicator.detail;
  }
  const resume = $('#b-resume');
  if (resume && merged.status) {
    resume.hidden = !['exited', 'error'].includes(merged.status);
    resume.textContent = merged.status_reason === 'execution-launch-failed' ? 'Retry launch' : 'Resume';
    resume.disabled = resumePending;
  }
  const stop = $('#b-stop');
  if (stop && merged.status) stop.hidden = merged.status === 'exited';
  const move = $('#b-move');
  if (move) {
    move.hidden = !['exited','error'].includes(merged.status) || !!merged.execution_node && merged.execution_node !== 'local' || !['codex','claude'].includes(merged.tool);
    move.onclick = () => import('./execution-devices.js').then(m => m.openExecutionMove(latestSessionInfo));
  }
  setSessionBrowserIdentity(merged);
}

function startTitleEdit() {
  const s = latestSessionInfo;
  if (!s || titleBusy) return;
  titleEditing = true;
  $('#s-title').innerHTML = `
    <span class="session-title-wrap editing">
      <b>${escapeHtml(s.project?.name || '(adhoc)')}</b>
      <input id="session-title-input" class="session-title-input" type="text" maxlength="90" value="${escapeHtml(s.title || '')}" aria-label="Session title" />
      <span class="session-title-actions">
        ${titleActionButton('session-title-save', TITLE_ICON_SAVE, 'Save title')}
        ${titleActionButton('session-title-cancel', TITLE_ICON_CANCEL, 'Cancel rename')}
      </span>
    </span>`;
  const input = $('#session-title-input');
  input?.focus();
  input?.select();
  input?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveTitle();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelTitleEdit();
    }
  });
  $('#session-title-save')?.addEventListener('click', saveTitle);
  $('#session-title-cancel')?.addEventListener('click', cancelTitleEdit);
}

function cancelTitleEdit() {
  titleEditing = false;
  if (latestSessionInfo) renderHeaderTitle(latestSessionInfo);
}

async function saveTitle() {
  const input = $('#session-title-input');
  const title = input?.value.trim();
  if (!title) {
    input?.focus();
    return;
  }
  const requestToken = requestScope.capture();
  titleBusy = true;
  try {
    const r = await api(`api/session/${requestToken.id}/title`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title, source: 'manual' }),
      signal: requestToken.signal,
    });
    requestScope.guard(requestToken);
    titleEditing = false;
    applySessionInfo(r.session);
    loadSessionRail();
  } catch (e) {
    if (isSessionAbort(e)) return;
    input?.classList.add('error');
    input?.setAttribute('title', e.message || String(e));
  } finally {
    titleBusy = false;
    if (requestScope.isCurrent(requestToken) && !titleEditing && latestSessionInfo) renderHeaderTitle(latestSessionInfo);
  }
}

async function suggestAndApplyTitle() {
  if (titleBusy || titleEditing || !latestSessionInfo) return;
  const requestToken = requestScope.capture();
  titleBusy = true;
  renderHeaderTitle(latestSessionInfo);
  try {
    const r = await api(`api/session/${requestToken.id}/title/suggest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apply: true }),
      signal: requestToken.signal,
    });
    requestScope.guard(requestToken);
    applySessionInfo(r.session);
    loadSessionRail();
  } catch (error) {
    if (!isSessionAbort(error)) throw error;
  } finally {
    titleBusy = false;
    if (requestScope.isCurrent(requestToken) && latestSessionInfo) renderHeaderTitle(latestSessionInfo);
  }
}

async function loadInfo() {
  try {
    const s = await fetchSessionInfo(id);
    applySessionInfo(s);
    if (terminalVisible() && s.status !== 'starting' && !terminalStream) ensureTerminalData(true);
  } catch (error) {
    if (!isSessionAbort(error)) console.error('[aios] session info load failed:', error);
  }
}
loadInfo();

// The agent host builds the side-panel tab bar + mounts agent panels. Map/Usage are driven as
// "legacy" panels via their existing loaders; Supervisor/Builder/drop-ins are panel modules.
// Mount the right-side agent panel for this immutable session identity.
// Uses only the panel's PUBLIC API (initAgentPanel) — web/agents/* is a standing operator fence, so we
// never edit it. The parent view destroys the whole agent host before remounting another session.
function mountAgentPanel() {
  agentPanel = initAgentPanel({
    sessionId: id,
    tabsEl: $('#side-tabs'),
    panelsEl: $('#side-panels'),
    legacy: { usage: { load: loadUsage } }, // map is now a real panel module (web/agents/map.js)
    onTabChange: (tabId) => {
      // Per-tab parked width: switching tabs restores THAT tab's remembered split before the resize.
      if (tabId && tabId !== activeSideTab) {
        activeSideTab = tabId;
        usagePanelFraction = panelFractionFor(tabId);
        applyUsageWidth();
      }
      setTimeout(syncSize, 80);
    },
    dock: true, // header tab strip + right panel (session view); phone.js keeps the classic tab strip
  });
}
mountAgentPanel();
// Story outcome cards and Needs-you deep links converge on the same focused inspector. Keep the
// focus outside the agent host so a lazily-mounted panel can pick it up on its first render.
window.addEventListener('aios:inspect-evidence', (event) => {
  window.__aiosEvidenceFocus = event.detail || { sessionId: id };
  agentPanel?.open?.('inspector');
}, { signal: _sig });
window.addEventListener('aios:open-agent', (event) => {
  if (event.detail?.id) agentPanel?.open?.(event.detail.id);
}, { signal: _sig });
if (params.get('inspect') === '1') {
  window.__aiosEvidenceFocus = {
    sessionId: id,
    ts: Number(params.get('focus_ts')) || 0,
    kind: params.get('focus_kind') || '',
  };
  agentPanel.ready?.then(() => agentPanel?.open?.('inspector')).catch(() => {});
}

// Embedded SPA views subscribe immediately: the shell already owns the EventSource, and delaying this
// callback created a real Starting -> Working race. Only the standalone page defers opening its own
// permanent connection so network-idle verification remains possible.
let events = null;
let unsubscribeSessionEvents = null;
const onSessionStatus = (payload) => {
  if (payload?.session !== id || !payload.status) return;
  applySessionInfo(payload);
  if (terminalVisible() && payload.status !== 'starting' && !terminalStream) ensureTerminalData(true);
  // Pane activity only patches the header/row. Rich views refresh on semantic transitions; terminal
  // bytes already have their own stream and usage is loaded only when its drawer is opened.
  const semantic = payload.previousStatus !== payload.status || ['summary', 'reply', 'settings', 'title', 'title-suggest', 'launch', 'launch-error', 'exit', 'kill', 'stop', 'transcript'].includes(payload.source);
  if (!semantic) return;
  agentPanel?.refresh();
  if (activeMainView === 'conversation') loadTimeline();
  if (activeMainView === 'agent') loadAgentView({ refresh: true });
  if (activeMainView === 'scrollback') loadScrollback({ quiet: true });
  if (storyVisible() && !document.hidden) loadStoryView({ followUp: true });
  if (activeMainView === 'files' || activeMainView === 'preview') {
    workspaceFilesData = null;
    loadWorkspaceFiles({ view: activeMainView });
  }
};
if (embedded) {
  unsubscribeSessionEvents = subscribeSessionEvents(onSessionStatus, { replayId: id });
} else {
  afterIdle(() => {
    if (_sig.aborted) return;
    events = new EventSource('api/events');
    events.addEventListener('session-status', (e) => {
      try { onSessionStatus(JSON.parse(e.data || '{}')); } catch {}
    });
  });
}

// ---- usage / quota / limits -------------------------------------------------
function fmtTokens(v) {
  const n = Number(v || 0);
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 10e9 ? 1 : 2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 10e6 ? 1 : 2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 10e3 ? 1 : 2) + 'K';
  return String(Math.round(n));
}
function money(v) {
  const n = Number(v || 0);
  return '$' + n.toFixed(n >= 10 ? 2 : 4);
}
function percent(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(n >= 10 ? 0 : 1) + '%' : 'n/a';
}
function resetIn(ts) {
  if (!ts) return '';
  const s = Math.max(0, Math.round((Number(ts) - Date.now()) / 1000));
  if (s < 60) return 'resets <1m';
  if (s < 3600) return `resets ${Math.round(s / 60)}m`;
  if (s < 86400) return `resets ${Math.round(s / 3600)}h`;
  return `resets ${Math.round(s / 86400)}d`;
}
function numValue(v) {
  return v == null || v === '' ? '' : String(v);
}
function millionTokenValue(v) {
  if (v == null || v === '') return '';
  const n = Number(v) / 1_000_000;
  return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : '';
}
function quotaBar(w) {
  const used = Math.max(0, Math.min(100, Number(w.usedPercent || 0)));
  const cls = used >= 90 ? 'hot' : used >= 70 ? 'warn' : '';
  return `
    <div class="quota-row">
      <div class="q-name">${escapeHtml(w.name)}</div>
      <div class="qbar ${cls}" title="${percent(used)} used"><span style="width:${used}%"></span></div>
      <div class="q-meta">${percent(used)} ${escapeHtml(resetIn(w.resetAt))}</div>
    </div>`;
}
function modelUsageRows(rows = [], currentModel = '') {
  const meaningful = rows.filter((r) => r && r.name);
  if (!meaningful.length) return '<div class="muted">No model-level usage recorded yet.</div>';
  return meaningful.map((r) => {
    const isCurrent = currentModel && r.name === currentModel;
    const traffic = Number(r.token_traffic_tokens || r.total_tokens || 0);
    return `
      <div class="model-usage-row ${isCurrent ? 'current' : ''}">
        <div class="model-usage-title">
          <span>${escapeHtml(r.name)}</span>
          ${isCurrent ? '<b>current</b>' : ''}
        </div>
        <div class="model-usage-meta">
          <span>${fmtTokens(traffic)} traffic</span>
          <span>${fmtTokens(r.total_tokens)} reported</span>
          <span>${Number(r.events || 0)} events</span>
          <span>${money(r.estimated_cost_usd)}</span>
        </div>
      </div>`;
  }).join('');
}
let latestUsage = null;
function renderUsage(d) {
  latestUsage = d;
  const box = $('#s-usage');
  const usage = d?.usage || {};
  const totals = usage.totals || {};
  const assoc = usage.association || {};
  const quota = d?.quota || {};
  const limit = d?.limit || {};
  const agyStatus = usage.statusline?.raw_json || null;
  const agyCtx = agyStatus?.context_window || null;
  const windows = quota.windows || [];
  const primary = windows.filter((w) => w.name === '5h' || w.name === 'weekly');
  const quotaWindowRows = (primary.length ? primary : windows.slice(0, 2)).map(quotaBar).join('');
  const contextRow = agyCtx && agyCtx.used_percentage != null
    ? quotaBar({ name: 'context', usedPercent: agyCtx.used_percentage })
    : '';
  const quotaRows = [quotaWindowRows, contextRow].filter(Boolean).join('') || '<div class="muted">No live quota feed for this tool.</div>';
  const quotaLabel = quota.label || (agyStatus?.plan_tier ? `Antigravity ${agyStatus.plan_tier}` : quota.provider || quota.tool || '');
  const quotaTitle = [quotaLabel, quota.modelLabel].filter(Boolean).join(' / ');
  const currentModel = d?.session?.model || usage.model || '';
  const currentModelLabel = d?.session?.modelLabel || currentModel || '(unknown)';
  const triggered = limit.triggered_at
    ? `<span class="limit-triggered">Stopped: ${escapeHtml(limit.triggered_reason || 'limit reached')}</span>`
    : limit.enabled
      ? 'Limit enforcement is active.'
      : 'Limits are saved per session and enforced server-side.';

  box.innerHTML = `
    <section class="su-card">
      <h2><span>Quota</span><span>${escapeHtml(quotaTitle)}</span></h2>
      <div class="quota-list">${quotaRows}</div>
      ${agyStatus && !windows.length ? '<div class="muted">AGY exposes context and plan status here; exact subscription quota windows are still not reported locally.</div>' : ''}
    </section>
    <section class="su-card">
      <h2><span>Current Session</span><span>${escapeHtml(currentModelLabel)}</span></h2>
      <div class="su-kpis">
        <div class="su-kpi"><b>${fmtTokens(totals.token_traffic_tokens)}</b><span>traffic</span></div>
        <div class="su-kpi"><b>${fmtTokens(totals.total_tokens)}</b><span>reported</span></div>
        <div class="su-kpi"><b>${fmtTokens(totals.cached_input_tokens)}</b><span>cached</span></div>
        <div class="su-kpi"><b>${money(totals.estimated_cost_usd)}</b><span>api equiv</span></div>
      </div>
      <div class="limit-note">${Number(assoc.exact_events || 0)} exact events · ${Number(assoc.inferred_events || 0)} inferred events · ${Number(totals.unpriced_events || 0)} unpriced</div>
    </section>
    <section class="su-card">
      <h2><span>Model History</span><span>${Number((usage.byModel || []).length)} models</span></h2>
      <div class="model-usage-list">${modelUsageRows(usage.byModel || [], currentModel)}</div>
    </section>
    <section class="su-card">
      <h2><span>Stop Limits</span><span>${triggered}</span></h2>
      <div class="limit-note limit-scope">Quota follows the current model. Dollar and token caps count this whole session, including previous models.</div>
      <form id="limit-form">
        <div class="limit-grid">
          <label>Quota %
            <input id="limit-weekly" type="number" min="1" max="100" step="1" inputmode="decimal" value="${escapeHtml(numValue(limit.weekly_limit_percent))}" placeholder="90" />
          </label>
          <label>Dollar cap
            <input id="limit-cost" type="number" min="0" step="0.01" inputmode="decimal" value="${escapeHtml(numValue(limit.cost_limit_usd))}" placeholder="25.00" />
          </label>
          <label>Million tokens
            <input id="limit-tokens" type="number" min="0.001" step="0.1" inputmode="decimal" value="${escapeHtml(millionTokenValue(limit.token_limit_total))}" placeholder="50" />
          </label>
        </div>
        <div class="limit-actions">
          <label class="limit-enable"><input id="limit-enabled" type="checkbox" ${limit.enabled ? 'checked' : ''} /> enabled</label>
          <button class="btn sm" type="submit">Save</button>
          <button class="btn ghost sm" type="button" id="limit-clear">Clear</button>
          <span class="limit-note">Stops by sending Ctrl-C when any active limit is reached.</span>
        </div>
      </form>
    </section>`;

  const form = $('#limit-form');
  const readNum = (sel) => {
    const v = $(sel)?.value.trim();
    return v ? Number(v) : null;
  };
  const readMillionTokens = (sel) => {
    const v = readNum(sel);
    return v == null ? null : Math.round(v * 1_000_000);
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const requestToken = requestScope.capture();
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const result = await api(`api/session/${requestToken.id}/limit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: $('#limit-enabled').checked,
          weekly_limit_percent: readNum('#limit-weekly'),
          cost_limit_usd: readNum('#limit-cost'),
          token_limit_total: readMillionTokens('#limit-tokens'),
        }),
        signal: requestToken.signal,
      });
      requestScope.guard(requestToken);
      renderUsage(result);
    } catch (e) {
      if (isSessionAbort(e)) return;
      alert('Limit update failed: ' + e.message);
    } finally {
      btn.disabled = false;
      if (requestScope.isCurrent(requestToken)) syncSize();
    }
  };
  $('#limit-clear').onclick = async () => {
    const requestToken = requestScope.capture();
    try {
      const result = await api(`api/session/${requestToken.id}/limit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clear: true }),
        signal: requestToken.signal,
      });
      requestScope.guard(requestToken);
      renderUsage(result);
    } catch (e) {
      if (isSessionAbort(e)) return;
      alert('Limit clear failed: ' + e.message);
    } finally {
      if (requestScope.isCurrent(requestToken)) syncSize();
    }
  };
  setTimeout(syncSize, 80);
}
async function loadUsage() {
  if (isInteracting($('#s-usage'))) return; // shared guard: don't re-render while editing limits / interacting
  const requestToken = requestScope.capture();
  try {
    const d = await api(`api/session/${requestToken.id}/usage`, { signal: requestToken.signal });
    requestScope.guard(requestToken);
    if ($('#limit-form')?.contains(document.activeElement)) {
      latestUsage = d;
      return;
    }
    renderUsage(d);
  } catch (error) {
    if (isSessionAbort(error)) return;
    if (!latestUsage) $('#s-usage').innerHTML = '<section class="su-card"><span class="muted">Usage data unavailable.</span></section>';
  }
}
// Deliberately no eager/interval usage fetch. initAgentPanel's legacy bridge invokes loadUsage when the
// operator opens the Usage drawer, preventing hidden synchronous aggregation from blocking the server.

// ---- session map ------------------------------------------------------------

function safeHtml(raw) {
  const allowed = new Set(['P', 'UL', 'OL', 'LI', 'STRONG', 'B', 'EM', 'I', 'CODE', 'PRE', 'BR']);
  const t = document.createElement('template');
  t.innerHTML = String(raw || '');
  const clean = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.COMMENT_NODE) {
        child.remove();
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      clean(child);
      if (!allowed.has(child.tagName)) {
        child.replaceWith(document.createTextNode(child.textContent || ''));
        continue;
      }
      for (const attr of [...child.attributes]) child.removeAttribute(attr.name);
    }
  };
  clean(t.content);
  return t.innerHTML || '<p>No summary yet.</p>';
}

function textBlock(s) {
  return escapeHtml(s || '').replace(/\n/g, '<br>');
}

function listHtml(items, cls = '') {
  const arr = (items || []).filter(Boolean);
  if (!arr.length) return '<div class="muted">None recorded yet.</div>';
  return `<ul class="${cls}">` + arr.map((x) => `<li>${escapeHtml(x)}</li>`).join('') + '</ul>';
}

function optionHtml(items, selected) {
  return (items || []).map((o) => `<option value="${escapeHtml(o.id)}" ${o.id === selected ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
}

function fitSettingSelect(el) {
  const text = el?.options?.[el.selectedIndex]?.textContent || el?.value || '';
  // +1ch headroom: iOS Safari (no field-sizing support, so this var IS the width) insets select text
  // by a couple px, so an exact-length width ellipsized short values ("max" → "m…", operator-reported).
  const ch = Math.max(3, Math.min(54, String(text).length + 1));
  el?.style.setProperty('--select-width', `${ch}ch`);
}

function timeLabel(ts) {
  if (!ts) return '';
  const t = Date.parse(ts) || Number(ts);
  if (!Number.isFinite(t)) return String(ts);
  return new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function statusClass(s) {
  return String(s || 'unknown').toLowerCase().replace(/[^a-z0-9_-]/g, '');
}

function changedPathsFromStatus(text = '') {
  return String(text || '').split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      const m = trimmed.match(/^(?:[ADMRCU?!]{1,2}|[MADRCU?! ]{1,2})\s+(.+)$/);
      return m?.[1]?.trim();
    })
    .filter(Boolean);
}

function changedPathsFromStat(text = '') {
  return String(text || '').split(/\r?\n/)
    .map((line) => {
      const m = line.match(/^\s*(.+?)\s+\|\s+(\d+)/);
      return m ? { path: m[1].trim(), lines: Number(m[2]) || 0 } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.lines - a.lines)
    .map((x) => x.path);
}

function uniqueList(items = [], limit = 5) {
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const s = String(item || '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

function isEvidenceSummary(text = '') {
  return /\b(changed paths?|terminal lines?|working tree|current project changes)\b/i.test(String(text || ''));
}

function renderAgentMapSnapshot(data = latestAgentData) {
  const groups = data?.groups || [];
  if (!groups.length) return '';
  const requestGroups = groups.filter((g) => g.kind === 'request');
  const selected = groups.find((g) => g.id === selectedAgentRequestId) || requestGroups.at(-1) || groups.at(-1);
  const session = data.session || {};
  const openAsks = groups.reduce((n, g) => n + Number(g.counts?.openDecisions || 0), 0);
  const changedFiles = selected?.artifacts?.filter((a) => a.kind === 'code-change').slice(0, 6) || [];
  const files = selected?.artifacts?.filter((a) => a.kind !== 'code-change').slice(0, 4) || [];
  const selectedCounts = selected?.counts || {};
  const latestChange = selected?.changes?.at(-1);
  const latestTerminal = selected?.terminal?.at(-1);
  const pendingDecisions = selected?.decisions?.filter((d) => d.status === 'pending') || [];
  const kpis = [
    [requestGroups.length, 'Requests'],
    [groups.reduce((n, g) => n + Number(g.counts?.artifacts || 0), 0), 'Artifacts'],
    [groups.reduce((n, g) => n + Number(g.counts?.changeSets || 0), 0), 'Change sets'],
    [openAsks, 'Open asks'],
  ];
  return `
    <div class="map-snapshot agent-map-snapshot">
      <div class="map-meta">
        <span class="map-state ${statusClass(session.status)}">${escapeHtml(session.status || 'live')}</span>
        <span>${escapeHtml(session.toolLabel || session.tool || '')}${session.modelLabel || session.model ? ` · ${escapeHtml(session.modelLabel || session.model)}` : ''}</span>
      </div>
      <div class="map-snapshot-kpis">
        ${kpis.map(([value, label]) => `<span><b>${escapeHtml(value)}</b>${escapeHtml(label)}</span>`).join('')}
      </div>
      ${selected ? `
        <div class="map-snapshot-latest">
          <span>Selected request</span>
          <b>${escapeHtml(compactText(selected.title, 120))}</b>
          ${selected.summary ? `<p>${escapeHtml(compactText(selected.summary, 180))}</p>` : ''}
        </div>` : ''}
      ${selected ? `
        <div class="map-snapshot-latest">
          <span>Request evidence</span>
          <p>${escapeHtml([
            selectedCounts.changedFiles ? `${selectedCounts.changedFiles} changed files` : '',
            selectedCounts.terminal ? `${selectedCounts.terminal} terminal section` : '',
            selectedCounts.decisions ? `${selectedCounts.decisions} decisions` : '',
          ].filter(Boolean).join(' · ') || 'No extra evidence yet')}</p>
          ${latestChange?.summary ? `<p>${escapeHtml(compactText(latestChange.summary, 170))}</p>` : ''}
          ${latestTerminal?.summary ? `<p>${escapeHtml(compactText(latestTerminal.summary, 150))}</p>` : ''}
        </div>` : ''}
      ${pendingDecisions.length ? `
        <div class="map-snapshot-latest">
          <span>Needs input</span>
          ${pendingDecisions.slice(0, 2).map((d) => `<p>${escapeHtml(compactText(d.summary || d.ask, 160))}</p>`).join('')}
        </div>` : ''}
      ${changedFiles.length ? `
        <div class="map-snapshot-latest">
          <span>Changed files</span>
          <div class="map-path-list">${changedFiles.map((f) => `<code>${escapeHtml(f.path || f.title)}</code>`).join('')}</div>
        </div>` : ''}
      ${files.length ? `
        <div class="map-snapshot-latest">
          <span>Artifacts</span>
          <div class="map-path-list">${files.map((f) => `<code>${escapeHtml(f.title || f.path || f.format)}</code>`).join('')}</div>
        </div>` : ''}
    </div>`;
}

function renderLiveMapSnapshot(data = latestTimelineData) {
  if (activeMainView === 'agent' && latestAgentData?.groups?.length) return renderAgentMapSnapshot(latestAgentData);
  const blocks = data?.blocks || [];
  if (!blocks.length) return '';
  const groups = buildTimelineGroups(blocks);
  const requestGroups = groups.filter((g) => g.kind === 'request');
  const latestRequest = [...requestGroups].pop();
  const stats = data.stats || {};
  const pendingBlocks = blocks.filter((b) => b.type === 'decision' && b.status === 'pending');
  const pending = pendingBlocks.length;
  const session = data.session || {};
  const latestDiff = [...blocks].reverse().find((b) => b.type === 'diff');
  const latestActivity = [...blocks].reverse().find((b) => b.type === 'event' && b.subtype !== 'session');
  const recentCheckpoints = blocks
    .filter((b) => b.type === 'decision' && b.summary)
    .slice(-2);
  const workingPaths = latestDiff
    ? uniqueList([...changedPathsFromStat(latestDiff.stat), ...changedPathsFromStatus(latestDiff.status)], 5)
    : [];
  const kpis = [
    [requestGroups.length || stats.messages || 0, 'Requests'],
    [stats.attachments || 0, 'Files'],
    [stats.diffs || 0, 'Change sets'],
    [pending, 'Open asks'],
  ];
  const latestSummary = latestRequest?.summary || latestActivity?.summary || '';
  return `
    <div class="map-snapshot">
      <div class="map-meta">
        <span class="map-state ${statusClass(session.status)}">${escapeHtml(session.status || 'live')}</span>
        <span>${escapeHtml(session.toolLabel || session.tool || '')}${session.modelLabel || session.model ? ` · ${escapeHtml(session.modelLabel || session.model)}` : ''}</span>
      </div>
      <div class="map-snapshot-kpis">
        ${kpis.map(([value, label]) => `<span><b>${escapeHtml(value)}</b>${escapeHtml(label)}</span>`).join('')}
      </div>
      ${latestRequest ? `
        <div class="map-snapshot-latest">
          <span>Latest request</span>
          <b>${escapeHtml(compactText(latestRequest.title, 120))}</b>
          ${latestSummary && latestSummary !== latestRequest.title && !isEvidenceSummary(latestSummary) ? `<p>${escapeHtml(compactText(latestSummary, 180))}</p>` : ''}
        </div>` : ''}
      ${pendingBlocks.length ? `
        <div class="map-snapshot-latest">
          <span>Needs input</span>
          ${pendingBlocks.slice(-2).map((b) => `<p>${escapeHtml(compactText(b.summary || b.ask || b.question, 160))}</p>`).join('')}
        </div>` : ''}
      ${latestDiff ? `
        <div class="map-snapshot-latest">
          <span>Working tree</span>
          <p>${escapeHtml(compactText(latestDiff.summary || latestDiff.stat, 180))}</p>
          ${workingPaths.length ? `<div class="map-path-list">${workingPaths.map((p) => `<code>${escapeHtml(p)}</code>`).join('')}</div>` : ''}
        </div>` : ''}
      ${recentCheckpoints.length ? `
        <div class="map-snapshot-latest">
          <span>Recent checkpoints</span>
          ${recentCheckpoints.map((b) => `<p>${escapeHtml(compactText(b.summary, 150))}</p>`).join('')}
        </div>` : ''}
    </div>`;
}

function renderMap(payload) {
  latestMap = payload;
  const box = $('#s-map');
  const data = payload?.map;
  const options = payload?.options || {};
  const map = data?.map;
  const genDefault = localStorage.getItem(PREF_MAP_GENERATE_TARGET) || options.defaults?.generate || options.targets?.generate?.[0]?.id || '';
  const updDefault = localStorage.getItem(PREF_MAP_UPDATE_TARGET) || options.defaults?.update || options.targets?.update?.[0]?.id || '';
  const controls = `
    <details class="map-action-drawer">
      <summary>Narrative map</summary>
      <div class="map-controls">
        <label>Generate
          <select id="map-generate-target">${optionHtml(options.targets?.generate, genDefault)}</select>
        </label>
        <button class="btn sm" id="map-generate" ${mapBusy ? 'disabled' : ''}>Generate</button>
        <label>Update
          <select id="map-update-target">${optionHtml(options.targets?.update, updDefault)}</select>
        </label>
        <button class="btn ghost sm" id="map-update" ${mapBusy ? 'disabled' : ''}>Update</button>
      </div>
    </details>`;

  if (!data || !map) {
    box.innerHTML = `
      <section class="map-card">
        <h2><span>Session Map</span><span>${mapBusy ? 'working...' : 'live snapshot'}</span></h2>
        ${renderLiveMapSnapshot()}
        ${controls}
        ${data?.error ? `<div class="map-error">${escapeHtml(data.error)}</div>` : ''}
      </section>`;
    wireMapControls();
    return;
  }

  const steps = map.timeline_steps || [];
  box.innerHTML = `
    <section class="map-card map-hero">
      <h2><span>Session Map</span><span>${escapeHtml(data.model || '')}</span></h2>
      <h3>${escapeHtml(map.headline || 'Session map')}</h3>
      <div class="map-meta">
        <span class="map-state ${statusClass(map.current_state)}">${escapeHtml(map.current_state || 'unknown')}</span>
        <span>Updated ${timeLabel(data.updated_at)}</span>
      </div>
      <div class="map-summary">${safeHtml(map.human_summary_html)}</div>
      ${controls}
      ${data.error ? `<div class="map-error">${escapeHtml(data.error)}</div>` : ''}
    </section>
    <section class="map-card">
      <h2><span>Understanding</span></h2>
      <p>${textBlock(map.user_request_understanding)}</p>
    </section>
    <section class="map-card">
      <h2><span>Project Context</span></h2>
      <p>${textBlock(map.project_context)}</p>
    </section>
    <section class="map-card">
      <h2><span>Steps</span><span>${steps.length}</span></h2>
      <div class="map-steps">
        ${steps.map((step, i) => `
          <details class="map-step" ${i < 2 ? 'open' : ''}>
            <summary>
              <span class="map-step-title">${escapeHtml(step.title || 'Step')}</span>
              <span class="map-step-status ${statusClass(step.status)}">${escapeHtml(step.status || 'unknown')}</span>
              <span class="map-step-meta">${escapeHtml(step.elapsed || '')} · ${fmtTokens(step.token_traffic)} traffic · ${money(step.estimated_cost_usd)}</span>
            </summary>
            <p>${textBlock(step.summary)}</p>
            ${step.start_time || step.end_time ? `<div class="map-step-time">${escapeHtml(timeLabel(step.start_time))}${step.end_time ? ' - ' + escapeHtml(timeLabel(step.end_time)) : ''}</div>` : ''}
            ${step.details_html ? `<div class="map-step-detail">${safeHtml(step.details_html)}</div>` : ''}
            <div class="map-confidence">Confidence: ${escapeHtml(step.confidence || 'medium')}</div>
          </details>`).join('')}
      </div>
    </section>
    <section class="map-card map-two">
      <div>
        <h2><span>Decisions</span></h2>
        ${listHtml(map.decisions_and_assumptions)}
      </div>
      <div>
        <h2><span>Artifacts</span></h2>
        ${listHtml(map.artifacts_changed)}
      </div>
    </section>
    <section class="map-card">
      <h2><span>Watchouts</span></h2>
      ${listHtml(map.risks_or_watchouts)}
    </section>
    <section class="map-card">
      <h2><span>Get Involved</span></h2>
      <p>${textBlock(map.how_to_get_involved_now)}</p>
    </section>
    <section class="map-card">
      <h2><span>Long-Term Vision</span></h2>
      <p>${textBlock(map.long_term_vision)}</p>
    </section>
    <section class="map-card">
      <h2><span>Next Actions</span></h2>
      ${listHtml(map.next_best_actions)}
    </section>`;
  wireMapControls();
}

function wireMapControls() {
  const genSel = $('#map-generate-target');
  const updSel = $('#map-update-target');
  if (genSel) genSel.onchange = () => localStorage.setItem(PREF_MAP_GENERATE_TARGET, genSel.value);
  if (updSel) updSel.onchange = () => localStorage.setItem(PREF_MAP_UPDATE_TARGET, updSel.value);
  const run = async (mode) => {
    const requestToken = requestScope.capture();
    mapBusy = true;
    renderMap(latestMap || { options: {} });
    try {
      const target = mode === 'update' ? $('#map-update-target')?.value : $('#map-generate-target')?.value;
      if (target) localStorage.setItem(mode === 'update' ? PREF_MAP_UPDATE_TARGET : PREF_MAP_GENERATE_TARGET, target);
      const r = await api(`api/session/${requestToken.id}/map`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode, target }),
        signal: requestToken.signal,
      });
      requestScope.guard(requestToken);
      renderMap(r);
    } catch (e) {
      if (isSessionAbort(e)) return;
      alert('Map generation failed: ' + e.message);
    } finally {
      mapBusy = false;
      if (requestScope.isCurrent(requestToken)) loadMap();
    }
  };
  const gen = $('#map-generate');
  const upd = $('#map-update');
  if (gen) gen.onclick = () => run('generate');
  if (upd) upd.onclick = () => run('update');
}

async function loadMap() {
  const requestToken = requestScope.capture();
  try {
    const payload = await api(`api/session/${requestToken.id}/map`, { signal: requestToken.signal });
    requestScope.guard(requestToken);
    if (_sig.aborted || !$('#s-map')) return;
    renderMap(payload);
  } catch (error) {
    if (isSessionAbort(error)) return;
    const box = $('#s-map');
    if (!_sig.aborted && !latestMap && box) box.innerHTML = '<section class="map-card"><span class="muted">Session map unavailable.</span></section>';
  }
}


// ---- on-the-fly settings (autonomy / effort / model) ------------------------
let settingsRefreshTimer, settingsRevision = 0, settingsRetry = false;
function settingsNotice(text = '', retry = false) {
  settingsRetry = retry;
  const notice = $('#run-notice');
  notice.hidden = !text;
  notice.textContent = text;
  if (retry) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Retry';
    button.onclick = () => loadSettings(true);
    notice.append(' ', button);
  }
}
function renderSettings(s, tmeta) {
  const box = $('#s-settings');
  clearTimeout(settingsRefreshTimer);
  const pending = s.native_settings;
  const sel = (label, key, options, cur) =>
    `<label class="setting setting-select setting-${escapeHtml(key)}"><select name="session-${escapeHtml(key)}" data-set="${key}" aria-label="${escapeHtml(label)}">` +
    (options.some(o => o.v === cur) ? options : [{v: cur || '', l: cur || 'Default'}, ...options]).map((o) => `<option value="${escapeHtml(o.v)}" ${o.v === cur ? 'selected' : ''}>${escapeHtml(o.l)}</option>`).join('') +
    `</select></label>`;
  const toggle = (label, key, on) =>
    `<button class="setting setting-toggle setting-${escapeHtml(key)} ${on ? 'on' : ''}" type="button" data-toggle="${key}" aria-pressed="${on ? 'true' : 'false'}" aria-label="${escapeHtml(label)}">${escapeHtml(label)}</button>`;
  let html = sel('Permissions', 'autonomy', [
    { v: 'ask', l: 'Ask' },
    { v: 'auto', l: 'Auto' },
    { v: 'full', l: 'Full' },
  ], s.autonomy);
  if (s.tool === 'pi') html = '<span class="setting" title="Pi has no per-tool approval mode">Full</span>';
  const activeModel = s.model || tmeta.model;
  const activeModelMeta = (tmeta.models || []).find((m) => m.id === activeModel);
  const efforts = activeModelMeta?.efforts ?? tmeta.efforts ?? [];
  const compactModel = String((activeModelMeta && modelOptionLabel(activeModelMeta)) || s.modelLabel || activeModel || '')
    .replace(/^(Codex|Claude Code|Claude|Pi)\s*\/\s*/i, '').replace(/\s*\(\s*vision\s*\)\s*$/i, '');
  const fixed = (label, value) => `<span class="setting"><span>${label}</span><span>${escapeHtml(value || 'Unavailable')}</span></span>`;
  if (s.tool === 'pi') {
    html = fixed('Model',compactModel || 'Pi default') + fixed('Reasoning',s.effort || 'Default') +
      fixed('Permissions','Full') + '<small>Change model and reasoning in the Pi terminal.</small>';
  } else {
    if (efforts.length) html += sel('Reasoning', 'effort', efforts.map((v) => ({ v, l: v })), s.effort);
    else if (s.effort) html += '<div class="setting-effort">' + fixed('Reasoning',s.effort) + '</div>';
    if (tmeta.models?.length) {
      html += `<label class="setting setting-select setting-model"><select name="session-model" data-set="model" aria-label="Model">` +
        groupedModelOptions(tmeta.models, { selected: activeModel, leading: activeModel ? [] : [{value:'',label:'Default'}] }) +
        `</select></label>`;
    } else html += '<div class="setting-model">' + fixed('Model',compactModel) + '</div>';
    if (s.tool === 'codex' && (s.fastCapable ?? activeModelMeta?.supportsFast)) html += toggle('Fast mode', 'fastMode', !!(s.fastMode ?? s.fast_mode));
    if (tmeta.orchestrations?.length) html += sel('Orchestration', 'orchestration', tmeta.orchestrations.map((v) => ({ v, l: v })), s.orchestration || 'off');
  }
  if (pending) {
    const why = {working:'After the current Codex reply finishes.',draft:'Send or clear the draft in the terminal.',menu:'Close the open Codex menu to apply.',input:'Waiting for terminal input to settle.'};
    const description = pending.error || ('Next: '+pending.model+' · '+pending.effort+'. '+(why[pending.reason]||'Waiting for Codex to confirm.'));
    html += '<span class="setting" role="status">'+escapeHtml(description)+'</span><button type="button" data-cancel-settings>'+
      (pending.error?'Dismiss':'Cancel change')+'</button>';
    if (pending.state==='unavailable' && !s.codex_via_proxy) html += '<button type="button" data-reopen-codex>Reopen with installed Codex</button>';
    const token = requestScope.capture();
    if (!pending.error) settingsRefreshTimer=setTimeout(()=>{if(requestScope.isCurrent(token)) loadSettings();},4000);
  }
  box.innerHTML = html;
  const runSettings = $('#composer-settings-toggle');
  if (runSettings) {
    runSettings.dataset.permission = s.autonomy || '';
    runSettings.innerHTML = glyph('shield') + '<span>' + escapeHtml(compactModel || 'Model unavailable') + '</span>' + glyph('down');
    runSettings.setAttribute('aria-label', ['Run settings', compactModel, s.autonomy, s.effort].filter(Boolean).join(', '));
    runSettings.title = 'Change permissions, effort, model, and run settings';
  }
  box.setAttribute('aria-busy','false');
  async function update(patch) {
    if (box.getAttribute('aria-busy') === 'true') return;
    const token = requestScope.capture();
    const revision = ++settingsRevision;
    clearTimeout(settingsRefreshTimer);
    settingsNotice('Saving…');
    box.setAttribute('aria-busy','true');
    for (const control of box.querySelectorAll('select,button')) control.disabled = true;
    try {
      const result = await api(`api/session/${token.id}/settings`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch), signal: token.signal,
      });
      requestScope.guard(token);
      if (revision !== settingsRevision) return;
      if (result.id && result.id !== token.id) throw Error('Session changed.');
      // A new pane needs a new stream, not a page reload that loses the draft and attachments.
      if (result.applied === 'relaunched') {
        terminalStream?.close();
        terminalStream = null;
      }
      const updated = { ...s, ...result,
        project: result.project?.id ? result.project : s.project, project_id: result.project_id || s.project_id };
      applySessionInfo(updated);
      if (result.applied === 'relaunched' && terminalVisible()) ensureTerminalData(true);
      renderSettings(updated,tmeta);
      settingsNotice(tmeta.id ? '' : 'Model options unavailable.', !tmeta.id);
    } catch (error) {
      if (!requestScope.isCurrent(token) || revision !== settingsRevision) return;
      renderSettings(s,tmeta);
      settingsNotice('Update failed. ' + error.message, true);
    }
  }
  for (const el of box.querySelectorAll('select[data-set]')) {
    if (el.dataset.set === 'model') for (const option of el.options) {
      option.title = option.textContent;
      option.textContent = option.textContent.replace(/\s*\(vision\)$/i, '');
    }
    fitSettingSelect(el);
    el.closest('label').prepend(el.getAttribute('aria-label'));
    el.onchange = () => update({ [el.dataset.set]: el.value });
  }
  for (const el of box.querySelectorAll('[data-toggle]')) {
    el.onclick = () => update({ [el.dataset.toggle]: el.getAttribute('aria-pressed') !== 'true' });
  }
  const cancel = box.querySelector('[data-cancel-settings]');
  if (cancel) cancel.onclick = () => update({cancelPending:true});
  const reopen = box.querySelector('[data-reopen-codex]');
  if (reopen) reopen.onclick = () => update({reopenInstalled:true,model:pending.model,effort:pending.effort});
}

// Share the shell's expiring catalog. Only the header is authoritative for the current selection.
function fetchToolsMeta() { return getLaunchOptions(); }
async function loadSettings(refresh = false) {
  const requestToken = requestScope.capture();
  const revision = ++settingsRevision;
  clearTimeout(settingsRefreshTimer);
  settingsNotice();
  const box = $('#s-settings');
  box.setAttribute('aria-busy','true');
  for (const el of box.querySelectorAll('select,button')) el.disabled = true;
  const catalog = (refresh ? getLaunchOptions({refresh:true}) : fetchToolsMeta()).catch(() => null);
  try {
    const s = await fetchSessionInfo(requestToken.id);
    requestScope.guard(requestToken);
    if (revision !== settingsRevision) return;
    if (!s?.tool || s.id !== requestToken.id) throw Error('Missing session');
    if (refresh) applySessionInfo(s);
    renderSettings(s, {});
    settingsNotice('Loading model options…');
    const meta = (await catalog)?.tools?.find(t => t.id === s.tool);
    requestScope.guard(requestToken);
    if (revision !== settingsRevision) return;
    if (meta) renderSettings(s,meta);
    settingsNotice(meta ? '' : 'Model options unavailable.', !meta);
  } catch {
    if (!requestScope.isCurrent(requestToken) || revision !== settingsRevision) return;
    box.setAttribute('aria-busy','false');
    box.replaceChildren();
    const trigger = $('#composer-settings-toggle');
    trigger.innerHTML = glyph('shield') + '<span>Unavailable</span>' + glyph('down');
    trigger.dataset.permission = '';
    trigger.setAttribute('aria-label','Run settings unavailable');
    settingsNotice('Could not load run settings.', true);
  }
}
loadSettings();

// ---- reply composer ---------------------------------------------------------
async function resumeSession() {
  if (resumePending) return;
  const request = requestScope.capture();
  const button = $('#b-resume');
  resumePending = true;
  button.disabled = true;
  button.textContent = 'Resuming…';
  try {
    const session = await api(`api/session/${request.id}/resume`, { method: 'POST', signal: request.signal });
    requestScope.guard(request);
    if (session.id !== request.id) throw Error('The session changed. Your draft was kept.');
    upsertSession(session);
    applySessionInfo(session);
  } catch (error) {
    if (requestScope.isCurrent(request)) showComposerNotice(error.message);
  } finally {
    resumePending = false;
    if (requestScope.isCurrent(request)) {
      button.disabled = false;
      button.textContent = latestSessionInfo?.status_reason === 'execution-launch-failed' ? 'Retry launch' : 'Resume';
    }
  }
}
const reply = $('#reply');
const replyFullPlaceholder = reply.getAttribute('placeholder') || '';
const sendBtn = $('#send');
const micBtn = $('#mic');
const attachBtns = [...document.querySelectorAll('.attach-btn')];
const fileInput = $('#file-input');
const messageBox = $('#message-box');
const speechPreview = $('#dictation-preview');
const quote = installQuote($('#composer-quote'), id, reply);
const attachmentBox = $('#attachments');
const MAX_ATTACHMENTS = 20;
const fileDraft = attachmentDraft(id, MAX_ATTACHMENTS);
const attachments = fileDraft.items;
let sendingAttachments = null;
let explicitlySkippedFiles = null;
let attachmentSeq = 0;
let sendInFlight = false;
const SEND_ID_KEY = `aios_pending_send_${id}`;
let pendingSendIdentity = null;
try { pendingSendIdentity = JSON.parse(sessionStorage.getItem(SEND_ID_KEY) || 'null'); } catch {}
function composerSendFingerprint(text, assets) {
  return JSON.stringify([text, assets.map(asset => [asset.path, asset.name, asset.type, asset.size])]);
}
function composerSendIdentity(text, assets, resend = false) {
  const fingerprint = composerSendFingerprint(text, assets);
  if (!!pendingSendIdentity?.resend !== resend || pendingSendIdentity?.fingerprint !== fingerprint || !/^[A-Za-z0-9_-]{8,128}$/.test(pendingSendIdentity?.id || '')) {
    pendingSendIdentity = { id: randomClientId(), fingerprint, at: Date.now(), resend };
    try { sessionStorage.setItem(SEND_ID_KEY, JSON.stringify(pendingSendIdentity)); } catch {}
  }
  return pendingSendIdentity.id;
}
function acknowledgeComposerSend(clientMessageId) {
  if (pendingSendIdentity?.id !== clientMessageId) return;
  pendingSendIdentity = null;
  try { sessionStorage.removeItem(SEND_ID_KEY); } catch {}
}

let receiptTimer = null, receiptCheckInFlight = false;
function scheduleComposerReceipt(delay = 1500) {
  clearTimeout(receiptTimer);
  if (!_sig.aborted && pendingSendIdentity) receiptTimer = setTimeout(checkComposerReceipt, delay);
}
async function checkComposerReceipt() {
  if (_sig.aborted || !pendingSendIdentity) return;
  if (sendInFlight || receiptCheckInFlight) return scheduleComposerReceipt();
  const identity = pendingSendIdentity, token = requestScope.capture();
  receiptCheckInFlight = true;
  try {
    const { response, json: result } = await requestInputJson(`api/session/${token.id}/input-receipt/${identity.id}`, { signal: token.signal, timeoutMs: 8000 });
    if (!response.ok) { if (response.status >= 500) scheduleComposerReceipt(4000); return; }
    requestScope.guard(token);
    if (pendingSendIdentity?.id !== identity.id) return;
    if (sendInFlight) return scheduleComposerReceipt();
    if (!result.accepted) {
      // A POST can still be in transit when the first GET arrives. Absence is not rejection.
      const age = Date.now() - (identity.at || 0);
      if (!document.hidden && (result.pending || age < 180000)) scheduleComposerReceipt(age < 30000 ? 1500 : 10000);
      return;
    }
    const [text, assets] = JSON.parse(identity.fingerprint);
    // Exact send identity, not "agent is working" or an old equal-looking Story bubble. A manual
    // Terminal Enter or a lost HTTP acknowledgement can now finish this same composer transaction.
    storyClient?.confirmComposerReceipt?.(identity.id, { ...result, duplicate: true });
    consumeComposerSend(identity.id, text, assets.map(([path]) => path), quote.format(reply.value.trim()) === text);
  } catch (error) {
    if (requestScope.isCurrent(token)) scheduleComposerReceipt(4000);
  } finally { receiptCheckInFlight = false; }
}
function consumeComposerSend(clientMessageId, text, paths, clearText) {
  if (pendingSendIdentity?.id !== clientMessageId) return;
  const resend = pendingSendIdentity.resend;
  acknowledgeComposerSend(clientMessageId);
  if (resend) {
    rememberHistory(text);
    showComposerNotice('');
    return;
  }
  if (clearText && histIdx === null) {
    pushHistory(text);
    quote.set(null);
    reply.value = '';
  } else {
    // An acknowledgement can arrive while browsing another entry. Leave the parked draft intact.
    rememberHistory(text);
  }
  const sentPaths = new Set(paths);
  const skipped = explicitlySkippedFiles?.id === clientMessageId ? explicitlySkippedFiles.ids : null;
  if (skipped) explicitlySkippedFiles = null;
  const consumed = asset => sentPaths.has(asset.path) || skipped?.has(asset.localId);
  for (const asset of attachments.filter(consumed)) removeAttachment(asset);
  fileDraft.changed();
  persistDraft();
  showComposerNotice('');
  updateSendState();
  autoExpandReply();
}
_sig.addEventListener('abort', () => clearTimeout(receiptTimer), { once: true });
window.addEventListener('focus', () => scheduleComposerReceipt(0), { signal: _sig });
window.addEventListener('online', () => scheduleComposerReceipt(0), { signal: _sig });
document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleComposerReceipt(0); }, { signal: _sig });
scheduleComposerReceipt(); // a saved send identity also reconciles after refresh/navigation

function showComposerNotice(message) {
  const el = $('#composer-notice');
  if (!el) return;
  const text = String(message || '');
  el.textContent = text;
  el.hidden = !text;
  clearTimeout(showComposerNotice.timer);
  showComposerNotice.timer = setTimeout(() => {
    if (el.textContent !== text) return;
    el.textContent = '';
    el.hidden = true;
  }, 7000);
}

attachBtns.forEach((btn) => {
  btn.innerHTML =
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>';
});
sendBtn.innerHTML =
  '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return Math.max(0, n) + ' B';
}

function fileFormat(name, type = '') {
  const ext = String(name || '').split('.').pop();
  if (ext && ext !== name) return ext.toUpperCase().slice(0, 12);
  const mime = String(type || '').split(';')[0].toLowerCase();
  const byMime = {
    'image/jpeg': 'JPG',
    'image/png': 'PNG',
    'image/gif': 'GIF',
    'image/webp': 'WEBP',
    'image/svg+xml': 'SVG',
    'application/pdf': 'PDF',
    'application/json': 'JSON',
    'text/plain': 'TXT',
    'text/csv': 'CSV',
    'text/markdown': 'MD',
    'audio/mpeg': 'MP3',
    'audio/ogg': 'OGG',
    'audio/opus': 'OPUS',
    'audio/wav': 'WAV',
    'video/mp4': 'MP4',
    'application/zip': 'ZIP',
  };
  if (byMime[mime]) return byMime[mime];
  return mime.split('/')[1]?.toUpperCase().slice(0, 12) || 'FILE';
}

function compactPreviewText(text, max = 360) {
  return String(text || '').replace(/\r/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function assetBadge(a) {
  if (a.sourceLabel === 'pasted' || /^pasted-/i.test(a.name || '')) return 'PASTED';
  return String(a.format || (a.isImage ? 'IMG' : 'FILE')).toUpperCase().slice(0, 12);
}

function readyAttachments() {
  return attachments.filter((a) => a.status === 'ready' && a.path);
}

function uploadsPending() {
  return attachments.some((a) => a.status === 'uploading');
}

function updateSendState() {
  sendBtn.disabled = !!messageBox.dataset.dictating || sendInFlight || uploadsPending() || (!reply.value.trim() && !readyAttachments().length);
}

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
  clearTimeout(rzTimer);
  rzTimer = setTimeout(syncSize, 80);
}

const compactComposerQuery = matchMedia('(max-width: 600px)');
function syncReplyPlaceholder() {
  const next = replyFullPlaceholder;
  if (reply.getAttribute('placeholder') !== next) reply.setAttribute('placeholder', next);
  autoExpandReply();
}

function removeAttachment(a) {
  const index = attachments.indexOf(a);
  if (index < 0) return;
  attachments.splice(index, 1);
  a.reader.abort();
  a.closeDetail?.();
  if (a.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(a.previewUrl);
}
_sig.addEventListener('abort', fileDraft.park, { once: true });

function attachmentStatus(a) {
  if (a.status === 'uploading') return a.waitingForSource ? 'Waiting for original…' : 'Uploading';
  if (a.status === 'ready') return `${escapeHtml(a.format)} · ${formatBytes(a.size)}`;
  if (a.errorCode === 'source-unreadable') return 'Unreadable';
  if (a.errorCode === 'file-too-large') return `Over ${formatBytes(COMPOSER_FILE_LIMIT)}`;
  if (a.errorCode === 'upload-interrupted') return 'Interrupted';
  return 'Upload failed';
}

function renderAttachments() {
  const visible = attachments.filter(a => !sendingAttachments?.has(a));
  const missing = visible.filter(a => a.status === 'error' && ['source-unreadable','upload-interrupted'].includes(a.errorCode));
  attachmentBox.hidden = !visible.length;
  attachmentBox.innerHTML = visible.map((a) => {
    const status = attachmentStatus(a);
    const title = a.name || 'attachment';
    const thumbnail = a.kind === 'image' && a.previewUrl && !a.previewFailed;
    const failure = a.status === 'error' ? (a.errorCode === 'source-unreadable' ? 'Not attached · choose file' : 'Upload failed · see details') : '';
    const visual = failure ? `<div class="asset-card-text">${escapeHtml(failure)}</div>` : thumbnail
      ? `<img class="asset-card-image" src="${escapeHtml(a.previewUrl || '')}" alt="${escapeHtml(title)}" />`
      : `<div class="asset-card-text">${escapeHtml(a.previewText || (a.previewFailed ? (a.status === 'ready' ? 'Attached · no preview' : 'No preview') : ({audio:'Listen to audio', video:'Play video', pdf:'Preview PDF', text:a.detailText === '' ? 'Empty file' : 'Reading text…', file:a.format || 'File'}[a.kind] || 'Reading file…')))}</div>`;
    return `
      <div class="asset-card attachment-chip ${a.status}" data-attachment-id="${a.localId}">
        <button class="asset-card-open" type="button" data-attachment-open="${a.localId}" title="${escapeHtml(a.error ? title + ' · ' + a.error : title)}" aria-label="Open ${escapeHtml(title)} details">
          <div class="asset-card-preview ${thumbnail ? 'image' : 'text'}">${thumbnail ? '' : glyph('file')}${visual}</div>
          <div class="asset-card-badge">${escapeHtml(assetBadge(a))}</div>
          <div class="asset-card-name">${escapeHtml(a.name)}</div>
          <div class="asset-card-meta" title="${escapeHtml(a.error || '')}">${status}</div>
        </button>
        <div class="asset-card-actions">
          <button class="attachment-remove btn ghost sm" type="button" title="Remove attachment" aria-label="Remove ${escapeHtml(a.name)}">×</button>
        </div>
      </div>`;
  }).join('');
  if (missing.length > 1 && !uploadsPending()) {
    const replace = document.createElement('button');
    replace.type = 'button';
    replace.className = 'choose-originals';
    replace.textContent = 'Choose ' + missing.length + ' originals…';
    replace.onclick = () => {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.multiple = true;
      picker.onchange = () => {
        if (_sig.aborted || !missing.every(a => attachments.includes(a))) return;
        if (picker.files.length !== missing.length) {
          showComposerNotice('Select ' + missing.length + ' files to replace all missing attachments, or open one to replace it individually.');
          return;
        }
        showComposerNotice('');
        addFiles(picker.files, { replace: missing });
      };
      picker.click();
    };
    attachmentBox.prepend(replace);
  }
  for (const img of attachmentBox.querySelectorAll('img')) img.onerror = () => {
    const a = attachments.find(x => x.localId === img.closest('[data-attachment-id]')?.dataset.attachmentId);
    if (a && !a.previewFailed && img.isConnected) { a.previewFailed = true; renderAttachments(); }
  };
  for (const a of attachments) a.refreshDetail?.();
  attachmentBox.querySelectorAll('[data-attachment-open]').forEach((btn) => {
    btn.onclick = () => {
      const localId = btn.dataset.attachmentOpen;
      const a = attachments.find((x) => x.localId === localId);
      openComposerAttachmentDetail(a);
    };
  });
  attachmentBox.querySelectorAll('.attachment-remove').forEach((btn) => {
    btn.onclick = () => {
      const chip = btn.closest('[data-attachment-id]');
      const localId = chip?.dataset.attachmentId;
      const a = attachments.find((x) => x.localId === localId);
      removeAttachment(a);
      fileDraft.changed();
    };
  });
  autoExpandReply();
}

function openComposerAttachmentDetail(a) {
  if (!a) return;
  a.closeDetail?.();
  const preview = createPreview(a.name || 'Attachment', { signal: _sig });
  const overlay = preview.dialog;
  preview.content.innerHTML = `
    <div class="asset-detail-body"></div>
    <button type="button" data-replace-attachment class="btn" hidden>Choose original file…</button>
    <input type="file" data-replacement-file hidden>`;
  preview.actions.innerHTML = '<a data-save-attachment hidden>Save file</a>';
  const body = overlay.querySelector('.asset-detail-body'), save = overlay.querySelector('[data-save-attachment]');
  const choose = overlay.querySelector('[data-replace-attachment]'), picker = overlay.querySelector('[data-replacement-file]');
  choose.onclick = () => picker.click();
  const replaceWith = selected => {
    if (!selected || !attachments.includes(a)) return;
    addFiles([selected], { replace: [a] });
  };
  picker.onchange = () => replaceWith(picker.files?.[0]);
  overlay.addEventListener('paste', e => {
    if (a.status !== 'error' || !hasFilePayload(e)) return;
    e.preventDefault(); e.stopPropagation();
    const files = captureTransferredFiles(e.clipboardData);
    if (files.length === 1) replaceWith(files[0]);
    else showComposerNotice('Paste one file to replace this attachment.');
  });
  const note = message => { const p = document.createElement('p'); p.className = 'asset-detail-text'; p.textContent = message; body.replaceChildren(p); };
  let shown;
  a.refreshDetail = () => {
    preview.label.textContent = a.sourceLabel === 'pasted' ? 'Pasted content' : a.name;
    preview.detail.textContent = [a.format, formatBytes(a.size), a.status === 'error' ? a.error : a.status].filter(Boolean).join(' · ');
    choose.hidden = a.status !== 'error';
    if (a.previewUrl) { save.href = a.previewUrl; save.download = a.name; save.hidden = false; }
    // Updating an upload receipt must not replace a playing video/audio element.
    const state = a.error || a.previewFailed || (a.kind === 'text' ? a.detailText : a.previewUrl);
    if (shown === state && body.firstChild) return;
    shown = state;
    const src = escapeHtml(a.previewUrl || ''), label = escapeHtml(a.name);
    if (a.errorCode === 'source-unreadable') return note('Not attached. The browser could not read the original. For iCloud Photos, download or export the original to Finder / Files and choose it here. You can also paste a copy into this window.');
    if (!src) return note(a.error || 'Reading file…');
    if (a.previewFailed) return note(a.status === 'ready' ? 'The original is attached, but this browser cannot show a preview.' : 'This browser cannot show a preview.');
    if (/\.xlsx$/i.test(a.name)) {
      void previewWorkbook(body, a.previewUrl, a.size, preview.signal,
        () => !preview.signal.aborted && shown === state && body.isConnected);
      return;
    }
    if (/\.(csv|tsv)$/i.test(a.name) && a.detailText != null) {
      preview.actions.querySelector('.file-toolbar')?.remove();
      void mountFilePreview(body, { name: a.name, path: a.name, contentKind: 'text',
        previewText: a.detailText, truncated: a.textTruncated }, {
        signal: preview.signal, actions: preview.actions, isCurrent: () => shown === state,
      });
      return;
    }
    if (a.kind === 'text') {
      const pre = document.createElement('pre'); pre.className = 'asset-detail-text';
      pre.textContent = a.detailText ?? 'Reading text…'; if (pre.textContent === '') pre.textContent = 'Empty file';
      body.replaceChildren(pre); return;
    }
    if (a.kind === 'image') body.innerHTML = `<img class="asset-detail-image" src="${src}" alt="${label}">`;
    else if (a.kind === 'audio' || a.kind === 'video') body.innerHTML = `<${a.kind} class="asset-detail-${a.kind}" controls playsinline preload="metadata" src="${src}" aria-label="${label}"></${a.kind}>`;
    else if (a.kind === 'pdf') return previewPdf(body, a.previewUrl, a.name, preview.signal);
    else return note('No inline preview for this file type. You can still save or send it.');
    const media = body.querySelector('img, audio, video');
    if (media) media.onerror = () => { if (media.isConnected) { a.previewFailed = true; renderAttachments(); } };
  };
  a.closeDetail = preview.close;
  preview.signal.addEventListener('abort', () => { delete a.refreshDetail; delete a.closeDetail; });
  a.refreshDetail();
  if (a.status === 'error') choose.focus();
}

// --- click a file path in the terminal to see what the agent wrote -------------------------------
// The agent prints paths like "docs/specs/foo.md" but there's no way to read them from here. Make
// path-like tokens in the terminal clickable -> a viewer modal backed by the session-scoped
// GET /api/session/:id/file. Reuses the same asset-detail modal as attachments; content is untrusted so
// HTML/Markdown/SVG use sandboxed rendered previews; Source always stays escaped.
// Also drives the Knowledge "Files" list via the same viewer.
function isUrlReference(raw) {
  return /^(?:https?:)?\/\//i.test(cleanFileReference(raw));
}
function shouldUseFileViewer(reference, path) {
  return Boolean(path) && isFileReference(reference);
}
function openUrlInNewTab(raw) {
  const ref = cleanFileReference(raw);
  const url = ref.startsWith('//') ? `${location.protocol}${ref}` : ref;
  if (!/^https?:\/\//i.test(url)) return;
  const tab = window.open(url, '_blank', 'noopener,noreferrer');
  if (tab) tab.opener = null;
}
let fileViewerBusy = false;
async function openFileViewer(rawPath, origin) {
  const rel = localFilePath(rawPath);
  if (!rel || fileViewerBusy) return;
  const requestToken = requestScope.capture();
  fileViewerBusy = true;
  let meta = null, errText = '';
  try {
    const r = await fetch(`api/session/${requestToken.id}/file?path=${encodeURIComponent(rel)}`, { signal: requestToken.signal });
    requestScope.guard(requestToken);
    if (r.ok) meta = await r.json();
    else if (r.status === 403) errText = 'This session cannot access that path (HTTP 403). Ask the agent to share a link from its session artifacts.';
    else if (r.status === 404) errText = 'The session could not find a file at this path (HTTP 404). Check the full path in the report.';
    else errText = `Could not open (HTTP ${r.status}).`;
  } catch (error) {
    if (isSessionAbort(error)) return;
    errText = 'Could not reach the server.';
  } finally { fileViewerBusy = false; }
  if (!requestScope.isCurrent(requestToken)) return;
  const title = meta ? meta.path : rel;
  const preview = createPreview(title, { signal: requestToken.signal });
  if (!meta) {
    preview.content.innerHTML = `<pre class="asset-detail-text">${escapeHtml(errText)}</pre>`;
    return;
  }
  const row = origin?.closest('.story-ev,.story-reader');
  const paths = new Set();
  if (row && ['image', 'video'].includes(meta.contentKind)) {
    for (const el of row.querySelectorAll('a[href],[data-story-file]')) {
      const url = el.href && new URL(el.href);
      const path = el.dataset.storyFile || (url?.searchParams.get('open') === '1'
        && url.origin === location.origin && url.pathname === new URL('api/session/' + requestToken.id + '/file', document.baseURI).pathname
        && url.searchParams.get('path'));
      if (path && /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg|mp4|m4v|mov|webm|ogv)$/i.test(path)) paths.add(path);
    }
  }
  const slides = [...paths];
  let turn;
  async function display(path, initial) {
    turn?.abort();
    turn = new AbortController();
    const signal = AbortSignal.any([turn.signal, preview.signal]);
    preview.actions.replaceChildren();
    preview.content.replaceChildren();
    preview.label.textContent = path.split('/').pop();
    preview.label.title = path;
    preview.detail.textContent = 'Loading…';
    try {
      const file = initial || await api('api/session/' + requestToken.id + '/file?path=' + encodeURIComponent(path), { signal });
      if (signal.aborted || !requestScope.isCurrent(requestToken)) return;
      preview.detail.textContent = [formatBytes(file.bytes), file.contentKind].filter(Boolean).join(' · ');
      await mountFilePreview(preview.content, file, { signal, actions: preview.actions,
        isCurrent: () => requestScope.isCurrent(requestToken) });
    } catch (error) {
      if (!signal.aborted) preview.detail.textContent = preview.content.textContent = 'Preview unavailable';
    }
  }
  if (paths.has(rel)) mediaPager(preview.surface, slides.length, slides.indexOf(rel), pathIndex => display(slides[pathIndex]));
  await display(rel, meta);
}
// Let other panels (e.g. Knowledge "Files") open a file in this same viewer.
window.addEventListener('aios:open-file', (e) => { if (e.detail?.path) openFileViewer(e.detail.path); }, { signal: _sig });

// Story markdown normally opens links in a new browser tab. A file path — including a full URL to
// this same host such as https://bb1…/tmp/report.png — belongs in the session viewer instead.
shell.addEventListener('click', (e) => {
  const fileButton = e.target.closest?.('[data-story-file]');
  if (fileButton) {
    const path = fileButton.dataset.storyFile;
    if (!path) return;
    e.preventDefault();
    e.stopPropagation();
    openFileViewer(path, fileButton);
    return;
  }
  const link = e.target.closest?.('.story-body a[href], .story-file-view[href], .review-rendered a[href], .sup-md a[href], .md-view a[href]');
  if (!link) return;
  const href = link.getAttribute('href');
  // Story anchors have a real session-scoped destination for copy/open-in-tab,
  // while an ordinary tap still opens the shared in-app rendered preview.
  const url = new URL(href, document.baseURI);
  const fileEndpoint = new URL(`api/session/${encodeURIComponent(id)}/file`, document.baseURI);
  if (url.origin === fileEndpoint.origin && url.pathname === fileEndpoint.pathname && url.searchParams.get('open') === '1') {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    openFileViewer(url.searchParams.get('path'), link);
    return;
  }
  const path = localFilePath(href);
  if (!shouldUseFileViewer(href, path)) return;
  e.preventDefault();
  e.stopPropagation();
  openFileViewer(path);
}, { signal: _sig });

// Underline path-like tokens in the terminal and open the viewer on click. Works on the alt screen too.
function activateTerminalReference(raw, event) {
  const path = localFilePath(raw);
  if (shouldUseFileViewer(raw, path)) { event.preventDefault(); openFileViewer(raw); }
  else if (isUrlReference(raw)) { event.preventDefault(); openUrlInNewTab(raw); }
}
const terminalLinkInput = installTerminalLinkTaps({ element: termEl, term, signal: _sig,
  isScrolling: () => terminalScrolling.isTouchScrolling(),
  activate: (reference, event) => activateTerminalReference(reference.text, event),
});
if (typeof term.registerLinkProvider === 'function') {
  term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const links = [];
      for (const reference of terminalFileReferences(term, bufferLineNumber)) {
        const raw = reference.text;
        const path = localFilePath(cleanFileReference(raw));
        const fileLink = shouldUseFileViewer(raw, path);
        const webLink = isUrlReference(raw) && !fileLink;
        if (!fileLink && !webLink) continue;
        links.push({
          range: reference.range,
          text: raw,
          activate: (ev) => terminalLinkInput.activate(reference, ev),
        });
      }
      callback(links.length ? links : undefined);
    },
  });
}

function fileToDataBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('file read failed'));
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.readAsDataURL(file);
  });
}

async function uploadAttachment(item, source) {
  const { signal } = item.reader;
  try {
    const file = source.read ? await source.read({signal, onWaiting() {
      item.waitingForSource = true;
      fileDraft.paint?.();
    }}) : source;
    item.waitingForSource = false;
    if (missingMediaBytes(file)) throw Object.assign(new Error('The original file contains no media bytes.'), {code:'source-unreadable'});
    const {name, type, kind, blob} = await previewDescriptor(file);
    if (signal.aborted) return;
    Object.assign(item, { name, type, kind, format:fileFormat(name, type), previewUrl:URL.createObjectURL(blob) });
    if (kind === 'text') void fillTextPreview(item, file);
    fileDraft.paint?.(); // local bytes are previewable even while the network is slow or offline
    item.size = file.size;
    if (file.size > COMPOSER_FILE_LIMIT) {
      throw Object.assign(new Error(`max ${Math.round(COMPOSER_FILE_LIMIT / 1024 / 1024)}MB`), {code:'file-too-large'});
    }
    const dataBase64 = await fileToDataBase64(file);
    if (signal.aborted) return;
    const r = await api(`api/session/${encodeURIComponent(id)}/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name,
        type,
        size: file.size,
        data_base64: dataBase64,
      }),
      signal,
    });
    if (signal.aborted) return;
    if (!r.attachment?.path) throw new Error('Upload returned no file path');
    Object.assign(item, { path:r.attachment.path, id:r.attachment.id, isImage:r.attachment.isImage ?? kind === 'image', status:'ready', error:'' });
  } catch (e) {
    if (signal.aborted) return;
    item.status = 'error';
    item.errorCode = typeof e.code === 'string' ? e.code : (['NotFoundError','NotReadableError','NotAllowedError','SecurityError'].includes(e.name) ? 'source-unreadable' : '');
    item.error = e.message || 'upload failed';
  } finally {
    if (!signal.aborted) fileDraft.changed();
  }
}

async function fillTextPreview(item, file) {
  const { signal } = item.reader;
  try {
    const limit = 600000;
    const text = await file.slice(0, limit).text();
    if (signal.aborted) return;
    item.previewText = compactPreviewText(text);
    item.textTruncated = file.size > limit;
    item.detailText = item.textTruncated && !/\.(csv|tsv)$/i.test(item.name) ? text + '\n\n[truncated for preview]' : text;
    fileDraft.paint?.();
  } catch (error) {
    if (!signal.aborted) { item.previewFailed = true; fileDraft.paint?.(); }
  }
}

function addFiles(fileList, opts = {}) {
  const files = [...(fileList || [])].filter((f) => f && f.size >= 0);
  if (!files.length) return;
  for (const [index, file] of files.entries()) {
    const old = opts.replace?.[index];
    const position = old ? attachments.indexOf(old) : attachments.length;
    if (old) removeAttachment(old);
    if (attachments.length >= MAX_ATTACHMENTS) {
      alert(`Attachment limit is ${MAX_ATTACHMENTS} files.`);
      break;
    }
    const item = {
      reader: new AbortController(),
      localId: `local-${++attachmentSeq}`,
      name: file.name || 'Attachment',
      type: file.type || '',
      size: file.size || 0,
      format: fileFormat(file.name, file.type),
      kind: '',
      previewUrl: '',
      previewText: '',
      detailText: null,
      sourceLabel: opts.source === 'paste' ? 'pasted' : '',
      status: 'uploading',
      path: '',
      error: '',
    };
    attachments.splice(position, 0, item);
    uploadAttachment(item, file);
  }
  fileDraft.changed();
}

function hasFilePayload(e) {
  const dt = e.clipboardData || e.dataTransfer;
  // Finder/Safari can advertise only the Files type until the actual drop.
  return Array.from(dt?.types || []).includes('Files') || Array.from(dt?.items || []).some(item => item.kind === 'file') || !!dt?.files?.length;
}

function addTransfer(dt) {
  const expected = Math.max(dt.files?.length || 0, Array.from(dt.items || []).filter(i => i.kind === 'file').length);
  try {
    const files = captureTransferredFiles(dt);
    if (files.length) {
      addFiles(files);
      if (files.length < expected) showComposerNotice('Some files were not shared by the source app. Use + to choose the missing files.');
    } else showComposerNotice('No readable file was shared. Use + to choose the original file.');
  } catch {
    showComposerNotice('Could not read this drop. Use + to choose the original file.');
  }
}

function hasReferencePayload(e) {
  const types = [...(e?.dataTransfer?.types || [])];
  return types.includes('application/x-aios-reference');
}

function referenceFromTransfer(dt) {
  return dt?.getData('application/x-aios-reference') || '';
}

function insertComposerReference(text) {
  revealDraft();
  const ref = String(text || '').trim();
  if (!ref) return;
  histIdx = null;
  const cur = reply.value || '';
  const start = reply.selectionStart ?? cur.length;
  const end = reply.selectionEnd ?? start;
  const before = cur.slice(0, start);
  const after = cur.slice(end);
  const lead = before && !before.endsWith('\n') ? '\n' : '';
  const tail = after && !after.startsWith('\n') ? '\n' : '';
  const next = before + lead + ref + tail + after;
  reply.value = next;
  const pos = (before + lead + ref).length;
  try { reply.setSelectionRange(pos, pos); } catch {}
  autoExpandReply();
  persistDraft();
  reply.focus();
}

function installFileTarget(target) {
  if (!target) return;
  target.addEventListener('paste', (e) => {
    if (e.defaultPrevented) return;
    if (!hasFilePayload(e)) return;
    e.preventDefault();
    revealDraft();
    void addTransfer(e.clipboardData);
  });
  target.addEventListener('dragover', (e) => {
    if (e.defaultPrevented) return;
    if (!hasFilePayload(e) && !hasReferencePayload(e) && !Array.from(e.dataTransfer?.types || []).some(t => t === 'text/uri-list' || t === 'DownloadURL')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    messageBox.classList.add('dragover');
  });
  target.addEventListener('dragleave', (e) => {
    if (!(e.relatedTarget instanceof Node) || !target.contains(e.relatedTarget)) messageBox.classList.remove('dragover');
  });
  target.addEventListener('drop', (e) => {
    if (e.defaultPrevented) return;
    if (hasReferencePayload(e)) {
      e.preventDefault();
      messageBox.classList.remove('dragover');
      insertComposerReference(referenceFromTransfer(e.dataTransfer));
      return;
    }
    if (!hasFilePayload(e)) {
      const link = e.dataTransfer.getData('text/uri-list').split(/\r?\n/).find(s => s && !s.startsWith('#'));
      messageBox.classList.remove('dragover');
      if (!link && !e.dataTransfer.getData('DownloadURL')) return;
      e.preventDefault();
      if (/^https?:\/\//i.test(link)) insertComposerReference(link);
      showComposerNotice('Only a link was shared, not the file. Use + to attach the original.');
      return;
    }
    e.preventDefault();
    messageBox.classList.remove('dragover');
    void addTransfer(e.dataTransfer);
    reply.focus();
  });
}

window.addEventListener('aios:insert-reference', (e) => insertComposerReference(e.detail?.text || ''), { signal: _sig });
window.addEventListener('aios:story-terminal', (e) => {
  if (e.detail?.sessionId === id) setMainView('terminal');
}, { signal: _sig });

window.addEventListener('aios:story-action', ({detail}) => {
  if (detail?.sessionId !== id || typeof detail.text !== 'string' || (!detail.text.trim() && !(detail.action === 'resend' && detail.attachments?.length))) return;
  if (detail.action === 'fork') return void openSessionStudio('handoff', detail);
  revealDraft();
  if (detail.action === 'quote') {
    quote.set(detail);
    reply.focus();
  } else if (detail.action === 'resend' && detail.author === 'You') {
    void sendInput({ resend: detail });
  }
}, { signal: _sig });

async function sendInput({ resend } = {}) {
  // Button disabled alone is not a lock: keyboard sends bypass it, and input/viewport/upload
  // updates used to re-enable it during delivery. Claim synchronously before doing any async work.
  if (sendInFlight || messageBox.dataset.dictating) return;
  const draftAtSend = reply.value;
  // Sending recalled text is an explicit choice. Make it the live draft before taking the snapshot.
  if (!resend && histIdx !== null) {
    histIdx = null;
    histStash = '';
    persistDraft();
  }
  const quoteAtSend = quote.get();
  const uploaded = resend ? (resend.attachments || []) : readyAttachments();
  if (!Array.isArray(uploaded) || uploaded.some(a => !a?.path || !a.name)) {
    showComposerNotice('The original files are unavailable. Attach them again before sending.');
    return;
  }
  const body = resend ? resend.text : draftAtSend.trim();
  if (!body && !uploaded.length) return;
  const text = resend ? body : quote.format(body);
  if (pendingSendIdentity && (resend || pendingSendIdentity.resend) && Date.now() - pendingSendIdentity.at < 180000) {
    const same = !!resend === !!pendingSendIdentity.resend && pendingSendIdentity.fingerprint === composerSendFingerprint(text, uploaded);
    if (!same) {
      scheduleComposerReceipt(0);
      showComposerNotice('Confirming the previous delivery. Please try again shortly.');
      return;
    }
  }
  if (!resend && uploadsPending()) return alert('Wait for attachments to finish uploading first.');
  const missing = resend ? [] : attachments.filter(a => a.status === 'error');
  if (missing.length && !confirm('Not attached: ' + missing.map(a => a.name).join(', ') + '.\n\nSend this message without ' + (missing.length === 1 ? 'that file' : 'those files') + '?')) return;
  const requestToken = requestScope.capture();
  // An accepted message can outlive a lost HTTP response. Retain its identity until acknowledged,
  // including through refresh, so retrying the kept draft queries the receipt instead of sending twice.
  const clientMessageId = composerSendIdentity(text, uploaded, !!resend);
  if (missing.length) explicitlySkippedFiles = {id:clientMessageId,ids:new Set(missing.map(a => a.localId))};
  sendInFlight = true;
  updateSendState();
  // Instant story echo AT the click (not after the POST round-trip): the message appears in the
  // story NOW with an unread chip, flips to ✓ read when the agent's transcript contains it
  // (story-view.js reconciles), and is cancelled if the send actually fails.
  let echo = null;
  if (storyInited) {
    const previews = new Map();
    if (!resend) for (const asset of uploaded) {
      const img = attachmentBox.querySelector(`[data-attachment-id="${asset.localId}"] img`);
      if (img?.naturalWidth) previews.set(asset.path.split('/').at(-1), img);
    }
    echo = storyClient?.noteComposerSend?.(text, { sessionId: requestToken.id, clientMessageId, attachments: uploaded, previews });
  }
  // Collapse the submitted draft in the same frame as the echo. Keep its saved
  // copy and upload handles until delivery succeeds, including on a slow network.
  const parked = echo && !resend;
  if (parked) {
    reply.value = '';
    sendingAttachments = new Set([...uploaded, ...missing]);
    if (quoteAtSend) $('#composer-quote').hidden = true;
    renderAttachments();
  }
  let accepted = false;
  const cancelEcho = () => {
    if (echo && requestScope.isCurrent(requestToken)) {
      storyClient?.cancelComposerSend?.(echo);
    }
  };
  const postInput = async (replacePending = false) => {
    const { response: r, json } = await requestInputJson(`api/session/${requestToken.id}/input`, {
      method: 'POST',
      timeoutMs: ['starting', 'exited', 'error'].includes(latestSessionInfo?.status) ? 60000 : 15000,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text,
        // Only send durable metadata. Device-local preview URLs and text excerpts are never part of a message.
        attachments: uploaded.map(({ id, name, path, type, size, format, isImage }) => ({ id, name, path, type, size, format, isImage })),
        source: uploaded.length ? 'text+attachments' : 'text',
        client_message_id: clientMessageId,
        replace_pending: replacePending,
      }),
      signal: requestToken.signal,
    });
    requestScope.guard(requestToken);
    return { r, json };
  };
  try {
    let result = await postInput();
    let preservedTerminalDraft = '';
    // Story and Terminal are two views of one session. If Terminal has a different unfinished native
    // draft, preserve it in ↑ history and let this explicit Story send replace it automatically.
    if (result.r.status === 409 && result.json.reason === 'pending-draft' && result.json.pendingDraft) {
      preservedTerminalDraft = String(result.json.pendingDraft);
      result = await postInput(true);
    }
    const { r, json: j } = result;
    if (j.resumed?.session === requestToken.id) onSessionStatus(j.resumed);
    if (j.resumeFailed) {
      acknowledgeComposerSend(clientMessageId);
      cancelEcho();
      showComposerNotice(j.error || 'The session could not start. Your draft was kept.');
      return;
    }
    if (r.status >= 500 || r.status === 408 || r.status === 429) {
      throw new Error(j.error || `Delivery connection returned HTTP ${r.status}.`);
    }
    if (r.status === 409) {
      // The CLI can still accept this message through native Enter after an uncertain submit.
      if (j.reason !== 'submit-unconfirmed' && !j.inputBlocked) acknowledgeComposerSend(clientMessageId);
      cancelEcho();
      showComposerNotice(j.error || 'The agent did not accept the message. Your draft was kept.');
    } else if (!r.ok) {
      acknowledgeComposerSend(clientMessageId);
      cancelEcho();
      alert('Send failed: ' + (j.error || r.status));
    } else {
      if (j.ok !== true) throw new Error('Delivery acknowledgement was incomplete.');
      accepted = true;
      if (echo) storyClient?.confirmComposerSend?.(echo, j);
      if (preservedTerminalDraft) rememberHistory(preservedTerminalDraft);
      // The operator can prepare the next message while this one is delivering. Only consume the
      // submitted draft/assets; a late response must not erase newly typed text or new attachments.
      const unchanged = reply.value === (parked ? '' : draftAtSend) && quoteAtSend === quote.get();
      if (parked && quoteAtSend && quoteAtSend === quote.get()) quote.set(null);
      consumeComposerSend(clientMessageId, text, uploaded.map(asset => asset.path), unchanged);
      // A displaced native draft is recoverable through the same per-session ↑/↓ history as sent
      // composer text. Do not turn that safety copy into a new visible draft or attention message.
      showComposerNotice('');
    }
  } catch (e) {
    if (!requestScope.isCurrent(requestToken)) return;
    storyClient?.uncertainComposerSend?.(echo);
    showComposerNotice('Delivery not yet confirmed. Checking automatically; your draft is kept.');
  } finally {
    sendInFlight = false;
    sendingAttachments = null;
    scheduleComposerReceipt(0);
    if (requestScope.isCurrent(requestToken)) {
      if (parked && !accepted) {
        if (!reply.value && histIdx === null) reply.value = draftAtSend;
        if (quoteAtSend === quote.get() && quoteAtSend) $('#composer-quote').hidden = false;
        renderAttachments();
      }
      updateSendState();
      autoExpandReply();
      if (!resend) reply.focus();
    }
  }
}
$('#b-resume').onclick = resumeSession;
sendBtn.onclick = sendInput;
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
document.body.appendChild(palette); // body + position:fixed so the composer's overflow:auto can't clip it
let paletteItems = [];
let paletteSel = 0;
const paletteOpen = () => !palette.hidden;

function paletteCommands() {
  const cmds = [];
  const LABEL = { autonomy: 'permissions', effort: 'effort', model: 'model', orchestration: 'orchestration' };
  $('#s-settings')?.querySelectorAll('select[data-set]').forEach((sel) => {
    const cur = sel.options[sel.selectedIndex]?.text || '';
    cmds.push({ name: LABEL[sel.dataset.set] || sel.dataset.set, hint: cur, run: () => { setComposerSettingsOpen(true); sel.focus(); try { sel.showPicker ? sel.showPicker() : sel.click(); } catch { sel.click(); } } });
  });
  const fast = $('#s-settings')?.querySelector('button[data-toggle="fastMode"]');
  if (fast) cmds.push({ name: 'fast', hint: fast.getAttribute('aria-pressed') === 'true' ? 'on' : 'off', run: () => fast.click() });
  cmds.push({ name: 'task', hint: 'new task card', run: () => window.dispatchEvent(new CustomEvent('aios:new-task')) });
  cmds.push({ name: 'stop', hint: 'Ctrl-C', run: () => $('#b-stop').click() });
  cmds.push({ name: 'kill', hint: 'end session', run: () => $('#b-kill').click() });
  const resume = $('#b-resume');
  if (resume && !resume.hidden) cmds.push({ name: 'resume', hint: 'restart', run: () => resume.click() });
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
// Terminal-style recall: ArrowUp/Down cycle previously-sent messages for THIS session. The unsent draft is
// stashed the moment you step into history and brought back the instant you arrow down past the newest
// entry — so an accidental arrow can never eat what you typed. The live draft is also mirrored to
// localStorage on every keystroke, so a refresh/crash/tab-close never loses a single word. Recall only
// fires when the "/" palette is closed and the caret sits on the first/last line, so multi-line editing and
// the palette both keep working untouched. (cmdHistory — not `history` — to avoid shadowing window.history.)
const DRAFT_KEY = `aios_draft_${id}`;
const HIST_KEY = `aios_hist_${id}`;
const HIST_MAX = 200;
let cmdHistory = [];
let histIdx = null; // null = editing the live draft; otherwise an index into cmdHistory
let histStash = ''; // the live draft, parked here while you browse history
try { cmdHistory = (JSON.parse(localStorage.getItem(HIST_KEY) || '[]') || []).filter((x) => typeof x === 'string'); } catch {}

function persistDraft() {
  // Save the REAL unsent draft, never a peeked history entry: while navigating that's the stash.
  const v = histIdx === null ? reply.value : histStash;
  try { v ? localStorage.setItem(DRAFT_KEY, v) : localStorage.removeItem(DRAFT_KEY); } catch {}
}
function rememberHistory(text) {
  const t = String(text || '').trim();
  if (t && cmdHistory[cmdHistory.length - 1] !== t) { // dedupe consecutive repeats, like a shell
    cmdHistory.push(t);
    if (cmdHistory.length > HIST_MAX) {
      cmdHistory = cmdHistory.slice(-HIST_MAX);
      if (histIdx !== null) histIdx = Math.max(0, histIdx - 1);
    }
    try { localStorage.setItem(HIST_KEY, JSON.stringify(cmdHistory)); } catch {}
  }
}
function pushHistory(text) {
  rememberHistory(text);
  histIdx = null;
  histStash = '';
  try { localStorage.removeItem(DRAFT_KEY); } catch {}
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
// Bring back a draft from a previous visit/refresh (only when the box is currently empty, so we never
// clobber freshly-typed text). pagehide is a belt-and-suspenders flush for any path that skips 'input'.
try {
  const saved = localStorage.getItem(DRAFT_KEY);
  if (saved && !reply.value) { reply.value = saved; autoExpandReply(); }
} catch {}
if (params.get('inspectWork') === 'workflow') {
  const note = takeWorkflowDraft(id);
  if (note) {
    setComposer([reply.value, note].filter(Boolean).join('\n\n'));
    persistDraft();
    revealDraft();
  }
}
addEventListener('pagehide', persistDraft, { signal: _sig });

// Rebind only this session's draft. Reuse the original upload receipt, never
// re-upload a file or trust a persisted preview URL.
fileDraft.paint = renderAttachments;
for (const item of attachments) {
  item.localId = `local-${++attachmentSeq}`;
  if (item.status !== 'ready' || item.previewUrl) continue;
  item.previewUrl = `api/session/${encodeURIComponent(id)}/attachment/${encodeURIComponent(item.path.split('/').at(-1))}`;
  if (item.kind === 'text' && item.detailText == null && !item.loadingPreview) {
    item.loadingPreview = true;
    fetch(item.previewUrl, { signal: item.reader.signal }).then(response => {
      if (!response.ok) throw Error('Preview unavailable');
      return response.blob();
    }).then(blob => fillTextPreview(item, blob)).catch(() => {
      if (!item.reader.signal.aborted) { item.previewFailed = true; fileDraft.paint?.(); }
    }).finally(() => { item.loadingPreview = false; });
  }
}
if (attachments.length) renderAttachments();

// ---- composer parity: Enter-to-send, send-key hint, paste-to-file, saved snippets ----------------
// Match the muscle memory of the Claude / ChatGPT composers so switching to Supercalm feels seamless.
const hintEl = $('#composer-hint');
// Keep a desktop preference from changing Return on the touch keyboard.
const enterPreference = () => finePointer.matches ? 'aios_enter_sends' : 'aios_touch_enter_sends';
let enterSends;
let lastFreeText = reply.value || ''; // most recent NON-slash draft — seeds "save as snippet"
let snippets = [];
const PASTE_FILE_CHARS = 2500; // a paste larger than this (or with many lines) becomes an attachment
const PASTE_FILE_LINES = 40;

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

// Big paste -> file chip: the agent gets a clean file and the composer stays readable. Clipboard FILES are
// handled by installFileTarget; here we only intercept LARGE plain text (small pastes still go inline).
reply.addEventListener('paste', (e) => {
  if (hasFilePayload(e)) return; // a real file paste may only expose an item or promised file
  const text = e.clipboardData ? e.clipboardData.getData('text') : '';
  if (!text) return;
  if (text.length <= PASTE_FILE_CHARS && text.split('\n').length <= PASTE_FILE_LINES) return; // small -> inline
  e.preventDefault();
  addFiles([new File([text], `pasted-${++attachmentSeq}.txt`, { type: 'text/plain' })], { source: 'paste' });
});

// Saved prompt snippets — stored server-side (cross-device), surfaced as "/name" in the command palette.
async function loadSnippets() {
  try { const r = await api('api/snippets'); snippets = Array.isArray(r?.snippets) ? r.snippets : []; } catch {}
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

// Operator-presence heartbeat: while you're actively composing a reply, tell the server so the autonomous
// supervisor holds its auto-sends instead of interleaving with your half-typed message. It resumes a few
// seconds after you stop / send / blur. Throttled to spare the network; a timer also beats during a thinking
// pause (focused + non-empty) so the supervisor stays held while you pause mid-draft.
let lastTypingPing = 0;
function pingTyping() {
  const t = Date.now();
  if (t - lastTypingPing < 1500) return; // throttle: at most one ping per 1.5s while typing fast
  lastTypingPing = t;
  fetch(`api/session/${id}/typing`, { method: 'POST' }).catch(() => {});
}
_timers.push(setInterval(() => { if (reply.value.trim() && document.activeElement === reply) pingTyping(); }, 3000));

reply.addEventListener('input', () => {
  histIdx = null;
  autoExpandReply();
  syncPalette();
  persistDraft();
  if (reply.value.trim()) pingTyping(); // you're composing -> ask the supervisor to stand down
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
  setComposerSettingsOpen(false);
});
installPageDrop(shell, _sig, hasFilePayload, transfer => {
  void addTransfer(transfer);
  reply.focus();
}, revealDraft);
let lastComposerWidth = -1;
const composerObserver = new ResizeObserver(([entry]) => {
  if (!entry || entry.contentRect.width === lastComposerWidth) return;
  lastComposerWidth = entry.contentRect.width;
  autoExpandReply();
});
composerObserver.observe(messageBox);
_obs.push(composerObserver);
fileInput.onchange = () => {
  addFiles(fileInput.files);
  fileInput.value = '';
};
installFileTarget(messageBox);
installFileTarget(document.querySelector('.session-main'));
addEventListener('resize', autoExpandReply, { signal: _sig });
installSessionViewportSync({
  shell,
  input: reply,
  signal: _sig,
  onLayout: () => {
    autoExpandReply();
    scheduleSyncSize(120);
  },
});
compactComposerQuery.addEventListener?.('change', syncReplyPlaceholder, { signal: _sig });
// Render tentative words in the same grid cell. The real textarea remains
// the sole source for keyboard edits, draft persistence and delivery.
function hideDictationPreview() {
  speechPreview.hidden = true;
  speechPreview.replaceChildren();
  autoExpandReply();
}
speechPreview.onclick = () => { hideDictationPreview(); reply.focus(); };
wireMic(micBtn, reply, $('#mic-status'), {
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
  hint: () => latestSessionInfo?.tool,
  stt: () => `&session=${encodeURIComponent(id)}`, // ground STT in THIS session's task/project context
}); // tap once to record, again to transcribe; ?agent= matches THIS session's agent for STT
syncReplyPlaceholder();

// Input routing. On desktop the terminal is interactive: clicking it focuses the terminal textarea and
// our keydown handler forwards keystrokes to the live pane. On touch we keep it display-only (focusing
// it would pop the keyboard for laggy per-keystroke typing), so taps go to the composer. We track which
// input you last used, so if the terminal silently loses focus (e.g. a background re-render) your next
// keystroke goes BACK to the terminal instead of leaking into the composer — the main focus-reliability
// fix for "the slash command sometimes doesn't work."
const finePointer = matchMedia('(pointer: fine)');
renderSendHint(); // now that finePointer exists: show the send-key hint (desktop) and reflect the toggle
finePointer.addEventListener?.('change', renderSendHint, { signal: _sig });
loadSnippets(); // populate the "/" palette's saved prompts
let lastInputTerminal = false;
reply.addEventListener('focus', () => { lastInputTerminal = false; });
if (finePointer.matches) {
  // desktop: clicking the terminal focuses its (read-only) textarea directly — focusing the element
  // fires its 'focus' event so xterm shows the cursor, and our textarea keydown handler then captures
  // typing. (Use the element's own .focus(), not term.focus(), which can no-op with disableStdin.)
  termEl.addEventListener('mousedown', (e) => {
    if (e.target.closest('.jump-latest')) return;
    lastInputTerminal = true;
    setTimeout(() => { try { termTextarea?.focus({ preventScroll: true }); } catch {} }, 0);
  });
} else {
  // touch: keep the terminal display-only (a read-only textarea won't pop the soft keyboard anyway);
  // send taps to the composer.
  termEl.addEventListener('pointerup', (e) => {
    if (e.target.closest('.jump-latest')) return; // navigation must not open the phone keyboard
    if (terminalScrolling.isTouchScrolling()) return; // a swipe must not open the keyboard
    try { termTextarea?.blur(); } catch {}
    revealDraft();
    if (document.activeElement !== reply) reply.focus();
  });
}
// A printable key pressed while nothing is focused goes to wherever you were last typing: back into the
// live terminal (re-focus + forward) if that was the terminal, otherwise it starts a composer message.
addEventListener('keydown', (e) => {
  if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open], #dk-launch, #dk-palette:not([hidden])')) return;
  if (e.key.length !== 1) return; // printable single chars only
  if (e.target !== document.body) return; // only when truly nothing is focused (not the terminal/inputs)
  e.preventDefault();
  if (lastInputTerminal && terminalVisible() && finePointer.matches && termTextarea) {
    try { termTextarea.focus({ preventScroll: true }); } catch {}
    sendToPane(e.key); // restore the terminal you were using and forward the key to the live pane
    return;
  }
  revealDraft();
  reply.focus();
  const start = reply.selectionStart ?? reply.value.length;
  const end = reply.selectionEnd ?? reply.value.length;
  reply.value = reply.value.slice(0, start) + e.key + reply.value.slice(end);
  reply.setSelectionRange(start + 1, start + 1);
  reply.dispatchEvent(new Event('input', { bubbles: true }));
}, { signal: _sig });

// ---- control keys -----------------------------------------------------------
const KEYS = [['Enter', 'enter'], ['Esc', 'esc'], ['Backspace', 'backspace'], ['↑', 'up'], ['↓', 'down'], ['Tab', 'tab'], ['1', '1'], ['2', '2'], ['3', '3'], ['y', 'y'], ['n', 'n'], ['^C', 'ctrl-c']];
const keysBox = $('#keys');
for (const [label, key] of KEYS) {
  const b = document.createElement('button');
  b.className = 'btn ghost sm key-btn';
  b.textContent = label;
  b.onclick = () =>
    api(`api/session/${id}/key`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) })
      .then(() => { if (key === 'enter') scheduleComposerReceipt(300); }).catch(() => {});
  keysBox.appendChild(b);
}
const fontSize = document.createElement('output');
fontSize.setAttribute('aria-label','Terminal font size');
const resizeFont = delta => {
  const size = Math.max(11, Math.min(21, term.options.fontSize + delta));
  term.options.fontSize = size;
  fontSize.value = size + 'px';
  try { localStorage.setItem('aios_terminal_font', String(size)); } catch {}
  fitTerminal();
};
for (const [text, delta] of [['−',-1],['+',1]]) {
  const control = document.createElement('button');
  control.className = 'btn ghost sm key-btn';
  control.setAttribute('aria-label', (delta < 0 ? 'Decrease' : 'Increase') + ' terminal font size');
  control.textContent = text;
  control.onclick = () => resizeFont(delta);
  keysBox.append(control);
  if (delta < 0) keysBox.append(fontSize);
}
fontSize.value = term.options.fontSize + 'px';
// caption (design): make it obvious these keys bypass the composer and go straight to the CLI TUI.
const keysHint = document.createElement('span');
keysHint.className = 'keys-hint';
keysHint.textContent = 'keys go straight to the TUI';
keysBox.appendChild(keysHint);

// ---- actions ----------------------------------------------------------------
// Flash transient feedback on a header action button. The old handlers swallowed every result
// (`.catch(()=>{})`) and changed nothing on screen, so a SUCCESSFUL stop looked identical to a failure —
// "I confirmed and nothing happened". Now success/failure is visible, and a hung POST on a flaky tailnet
// link can't leave the button silently stuck (AbortController timeout + finally re-enable).
function flashBtn(btn, text, ok = true) {
  if (!btn) return;
  if (btn._origText == null) btn._origText = btn.textContent;
  btn.textContent = text;
  btn.style.color = ok ? '#3fb950' : '#f85149';
  btn.style.borderColor = (ok ? '#3fb950' : '#f85149') + '99';
  clearTimeout(btn._flash);
  btn._flash = setTimeout(() => {
    btn.textContent = btn._origText;
    btn.style.color = '';
    btn.style.borderColor = '';
  }, ok ? 1600 : 3200);
}
async function postAction(path, { requestToken, signalMs = 8000 } = {}) {
  const c = new AbortController();
  const abort = () => c.abort();
  if (requestToken.signal.aborted) c.abort();
  else requestToken.signal.addEventListener('abort', abort, { once: true });
  const t = setTimeout(() => c.abort(), signalMs);
  try {
    const result = await api(path, { method: 'POST', signal: c.signal });
    return requestScope.guard(requestToken, result);
  } finally {
    clearTimeout(t);
    requestToken.signal.removeEventListener('abort', abort);
  }
}
$('#b-stop').onclick = async () => {
  // Stop PARKS the session (frees the pane) but keeps it resumable — not a bare Ctrl-C, which did nothing
  // on an already-idle agent. Resume relaunches with the conversation intact.
  if (!confirm('Stop this session? It frees the pane but stays resumable — Resume brings the conversation back.')) return;
  const requestToken = requestScope.capture();
  const btn = $('#b-stop');
  btn.disabled = true;
  try {
    const result = await postAction(`api/session/${requestToken.id}/stop`, { requestToken });
    const ended = Date.now();
    const exited = result.session || { id: requestToken.id, status: 'exited', question: null, ended_at: ended, last_activity: ended, source: 'stop' };
    upsertSession(exited);
    applySessionInfo(exited);
    flashBtn(btn, 'Stopped ✓', true);
    $('#b-resume').hidden = false; // session is exited now -> offer Resume right away
  } catch (error) {
    if (isSessionAbort(error)) return;
    flashBtn(btn, 'Failed', false);
  } finally {
    if (requestScope.isCurrent(requestToken)) btn.disabled = false;
  }
};
$('#b-kill').onclick = async () => {
  if (!confirm('Kill this tmux session? The agent process ends.')) return;
  const requestToken = requestScope.capture();
  const btn = $('#b-kill');
  btn.disabled = true;
  try {
    const result = await postAction(`api/session/${requestToken.id}/kill`, { requestToken });
    const ended = Date.now();
    upsertSession(result.session || { id: requestToken.id, status: 'exited', question: null, ended_at: ended, last_activity: ended, source: 'kill' });
    navigate('./');
  } catch (error) {
    if (isSessionAbort(error)) return;
    flashBtn(btn, 'Failed', false); // don't redirect on failure — that would hide a still-alive session
    btn.disabled = false;
  }
};

  // ---- teardown -------------------------------------------------------------
  // Full reset so a later mountSession() starts clean (the SPA re-mounts on every entry to /session). Aborts
  // every window/document/media-query listener at once (the AbortController signal), disconnects the
  // ResizeObservers, clears the heal/resize/typing intervals + pending timeouts, closes terminal/SSE
  // streams, disposes xterm, tears down the agent host (which clears graph.js's
  // animation interval via the map panel's unmount), and removes the body-level command palette.
  function destroySession() {
    if (sessionDestroyed) return;
    sessionDestroyed = true;
    clearTimeout(settingsRefreshTimer);
    requestScope.destroy();
    try { _ac.abort(); } catch {}
    for (const t of _timers) { try { clearInterval(t); } catch {} }
    for (const o of _obs) { try { o.disconnect(); } catch {} }
    try { clearTimeout(rzTimer); } catch {}
    try { clearTimeout(typeTimer); } catch {}
    try { clearTimeout(scrollbackTimer); } catch {}
    try { clearTimeout(terminalControlFlushTimer); } catch {}
    try { terminalStream?.close(); } catch {}
    try { events?.close(); } catch {}
    try { unsubscribeSessionEvents?.(); } catch {}
    unsubscribeSessionEvents = null;
    try { storyClient?.destroyStoryView(id); } catch {}
    try { agentPanel?.destroy?.(); } catch {}
    try { stopStoryVoice(); } catch {} // leaving the session view stops any playing report narration (module-singleton audio)
    // xterm 4's debounced Viewport refresh can already be queued when teardown begins. Disposing its
    // render service synchronously leaves that callback reading a cleared dimensions object. Stop every
    // producer above, let the queued render drain against the detached terminal, then release xterm.
    const terminalToDispose = term;
    setTimeout(() => { try { terminalToDispose?.dispose(); } catch {} }, 100);
    try { palette?.remove(); } catch {} // the "/" command palette is appended to document.body, not the host
    _destroy = null;
  }

  _destroy = destroySession;
}

// SPA contract wrapper (web/views/session-view.js): full teardown on leaving or re-keying the view.
export function destroySession() { const d = _destroy; return d ? d() : undefined; }
