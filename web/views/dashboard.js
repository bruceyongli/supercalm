// SPA dashboard view (the "Needs you" inbox + sessions list). Mounts into #view; subscribes to the shared
// home-data loop; tears the subscription down on leave. Logic mirrors the legacy desktop.js (which the
// server cutover will retire). View contract: export init(host, params) + teardown().
import { getHome, refreshHome, subscribeHome, upsertSession, agentChip, shortTitle, needsYou, dismissedAttention, sessionAttentionPreview, openLaunch, toast } from '../shell.js';
// cards/rows show the full first line (the rail keeps shortTitle); CSS ellipsizes/clamps per width
const fullTitle = (s) => (String(s.title || '').trim() || s.project || s.id || '').split('\n')[0].slice(0, 160);
import { api, escapeHtml as esc, fmtAgo, setupVerdict, isInteracting, setDashboardBrowserIdentity } from '../common.js';
import { startVoiceMode } from '../voicemode.js';
import { setVoiceUpdateStyle, subscribeOnTheGo, toggleOnTheGo } from '../on-the-go.js';
import { answerField, needsSubmit, wireAnswerFields, answersPayload, ensureOptionQuestions, getOptionQuestions } from '../attention-options.js';
import { splitSessionRecency } from '../session-recency.js';
import { sessionIndicator, sessionsByStatus } from '../session-indicator.js';
import { renderGroupedSessionList, parentContextHtml } from '../session-groups.js';
import { relatedSessionOrder } from '../session-family.js';
import { reportKind, sessionMatch } from '../workspace-actions.js';
import { sameAttentionMessage } from '../attention-preview.js';
import { desktopRows,hasDesktopAgent,renderDesktopLinks } from '../desktop-client.js';
import { openDesktopSetup } from '../desktop-setup.js';
function desktopSection(){
  renderDesktopLinks(host?.querySelector('[data-chatgpt-list]'));
  // The private directory can arrive after an empty terminal-session snapshot.
  const home=getHome();
  const showWelcome=!home.sessions.length && !desktopRows().length;
  if(host && !home.sessions.length && showWelcome!==!!host.querySelector('#dk-hero-start'))renderInbox(home);
  const line=host?.querySelector('[data-dk-setupline]');
  if(line)paintSetupLine(line);
}

// The empty-inbox hero's setup line is HONEST: "setup complete" only when the onboarding gates
// (a CLI installed + a credential) actually pass; otherwise it points at the wizard. Checked once
// per mount (three tiny GETs), painted in place — the hero renders instantly either way.
let setupLine = null; // null = unknown yet; {ok, missing}
async function checkSetup() {
  if (setupLine) return;
  try {
    const [tv, auth, prov] = await Promise.all([
      api('api/tools/versions').catch(() => ({})),
      api('api/auth/status').catch(() => ({})),
      api('api/models/providers').catch(() => ({})),
    ]);
    setupLine = setupVerdict({ tools: tv.tools || [], auth, providers: prov.providers || [] });
  } catch { setupLine = null; return; }
  const el = host?.querySelector('[data-dk-setupline]');
  if (el) paintSetupLine(el);
}
function paintSetupLine(el) {
  if(hasDesktopAgent()){el.innerHTML='<span class="ok">✓ ChatGPT Desktop added</span>';return;}
  if (!setupLine) return;
  if (setupLine.ok) { el.innerHTML = '<span class="ok">✓ setup complete — this box is yours</span>'; return; }
  const what = setupLine.missing === 'agents' ? 'Choose your first agent' : 'Connect ChatGPT Desktop or sign in to a coding agent';
  el.innerHTML = `<span class="warn" style="color:#e2b23e">${esc(what)}</span> <a class="dk-reply-btn" href="onboarding">Finish setup ▸</a>`;
}

const BADGE = { action: ['ACTION', '#f2554d'], decision: ['DECISION', '#e2b23e'], review: ['REVIEW', '#4ecb6c'] };
let stoppedExpanded = false;
let dismissedExpanded = false;
let olderNeedsExpanded = false;
let unsub = null;
let unsubOnTheGo = null;
let host = null;
let statusFilter = '';
const STATUS_LABELS = { blocked: 'Blocked', waiting: 'Waiting', working: 'Working' };
const choiceSelections = new Map(); // sid -> { reportKey, questions: Map<questionIndex, Set<optionIndex>> }

const $ = (s) => host?.querySelector(s);
let reportFilter = 'all';
// Filter the presentation only. Keep live cards mounted so typing, choice selections and pending
// requests survive a search. Never open/fetch older reports just because a search matched them.
function filterReports(recent, older) {
  const query = $('#dk-filter-q').value.trim();
  const matches = s => !query || sessionMatch(s, query);
  const within = s => reportFilter === 'all' || reportKind(s) === reportFilter;
  const fresh = recent.filter(matches);
  for (const button of host.querySelectorAll('[data-queue-filter]')) {
    const kind = button.dataset.queueFilter;
    const count = kind === 'all' ? fresh.length : fresh.filter(s => reportKind(s) === kind).length;
    button.setAttribute('aria-pressed', String(reportFilter === kind));
    button.querySelector('span').textContent = count;
  }
  const matchingOld = older.filter(s => within(s) && matches(s));
  const visible = new Set([...fresh.filter(within), ...matchingOld].map(s => s.id));
  for (const card of host.querySelectorAll('[data-dk-card]')) card.hidden = !visible.has(card.dataset.sid);
  const clear = $('[data-dk-allclear]');
  if (clear) clear.hidden = !!query || reportFilter !== 'all';
  $('#dk-older-needs').hidden = !matchingOld.length;
  $('#dk-older-needs-count').textContent = matchingOld.length;
  const empty = $('#dk-filter-empty');
  empty.hidden = (!recent.length && !older.length && !query && reportFilter === 'all') || visible.size > matchingOld.length;
  empty.querySelector('span').textContent = matchingOld.length ? 'No recent reports. Check the older reports below.' : 'No matching reports.';
  empty.querySelector('button').hidden = !query && reportFilter === 'all';
  $('#dk-filters').hidden = !recent.length && !older.length && !query && reportFilter === 'all';
  return visible;
}

function optionsOf(s) {
  const q = String(s.question || s.summary || '');
  const opts = [];
  for (const m of q.matchAll(/(?:^|\n)\s*(\d)[.)]\s*([^\n]{3,60})/g)) opts.push({ key: m[1], label: m[2].trim() });
  if (!opts.length && /\by\/n\b|\byes\/no\b/i.test(q)) opts.push({ key: 'y', label: 'yes' }, { key: 'n', label: 'no' });
  return opts.slice(0, 4);
}
function optionQuestions(s) {
  const structured = getOptionQuestions(s);
  if (structured.length) return structured;
  const fallback = optionsOf(s);
  return fallback.length ? [{ id: `fallback:${s.id}`, header: '', question: String(s.question || s.summary || ''), multiSelect: false, options: fallback }] : [];
}

// A focused reply can deliberately keep an older card connected during a live update. Never map
// its visible option indices, reply or dismissal onto a new prompt, even if the session ID matches.
function promptIdentity(s, questions) {
  return JSON.stringify([s.last_key?.id || null, s.category, s.question, s.summary, s.provider_issue, questions]);
}
// A response can arrive after a new question, even after the old card was replaced.
function currentPrompt(card) {
  const session = getHome().sessions?.find(s => s.id === card.dataset.sid);
  return !!session && !card.querySelector('[data-latest-report]') &&
    card._prompt === promptIdentity(session, optionQuestions(session));
}
function selectionsFor(s, questions) {
  const reportKey = promptIdentity(s, questions);
  let state = choiceSelections.get(s.id);
  if (!state || state.reportKey !== reportKey) {
    state = { reportKey, questions: new Map() };
    choiceSelections.set(s.id, state);
  }
  return state.questions;
}

function choicesComplete(questions, selections) {
  return questions.length > 0 && questions.every((_, index) => (selections.get(index)?.size || 0) > 0);
}

function choicesHtml(s, questions) {
  if (!questions.length) return '';
  const selections = selectionsFor(s, questions);
  const explicit = needsSubmit(questions);
  return `<div class="dk-card-questions" data-dk-questions>
    ${questions.map((question, questionIndex) => `
      <div class="dk-card-question" data-dk-question="${questionIndex}">
        ${questions.length > 1 || question.header ? `<div class="dk-card-question-head">${question.header ? esc(question.header) : `Question ${questionIndex + 1}`}</div>` : ''}
        ${question.question ? `<div class="dk-card-question-text">${esc(question.question)}</div>` : ''}
        ${answerField(question, questionIndex, selections)}<div class="dk-card-opts">${question.options.map((option, optionIndex) => {
          const selected = selections.get(questionIndex)?.has(optionIndex);
          return `<button class="dk-opt${selected ? ' selected' : ''}" data-dk-choice data-question="${questionIndex}" data-option="${optionIndex}" aria-pressed="${selected ? 'true' : 'false'}">
            <span>${option.key ? `${esc(option.key)} — ` : ''}${esc(option.label)}</span>${option.description ? `<small>${esc(option.description)}</small>` : ''}
          </button>`;
        }).join('')}</div>
      </div>`).join('')}
    ${explicit ? `<button class="dk-choice-submit" data-dk-choice-submit ${choicesComplete(questions, selections) ? '' : 'disabled'}>Send answers</button>` : `<span class="dk-choice-hint">${questions.length > 1 ? 'Choose one for each question — sends after the last choice' : 'Choose an option to answer'}</span>`}
  </div>`;
}

function keyedNode(html, key) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  const node = t.content.firstElementChild;
  node.dataset.key = key;
  node.dataset.render = html;
  return node;
}
function reconcile(container, specs) {
  const existing = new Map([...container.children].map((el) => [el.dataset.key, el]));
  const wanted = new Set(specs.map((s) => s.key));
  for (const [key, el] of existing) if (!wanted.has(key)) el.remove();
  specs.forEach((spec, i) => {
    let el = existing.get(spec.key);
    const changedPrompt = el && spec.prompt && spec.prompt !== el._prompt;
    const holdingDraft = changedPrompt && el.querySelector('.dk-reply textarea')?.value;
    const canReplace = !el || el._refreshPrompt || (!holdingDraft && !isInteracting(el) && !el.classList.contains('submitting'));
    if (!el || el._refreshPrompt || (canReplace && (el.dataset.render !== spec.html || changedPrompt))) {
      const fresh = keyedNode(spec.html, spec.key);
      fresh._prompt = spec.prompt;
      const draft = el?.querySelector('.dk-reply textarea');
      if (draft?.value && fresh.querySelector('.dk-reply textarea')) {
        fresh.querySelector('.dk-reply textarea').value = draft.value;
        fresh.querySelector('.dk-reply').hidden = el.querySelector('.dk-reply').hidden;
      }
      if (el) el.replaceWith(fresh);
      el = fresh;
    }
    if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
  });
}

function renderInbox(home) {
  if (!host) return;
  setDashboardBrowserIdentity(home);
  if (statusFilter) {
    const sessions = sessionsByStatus(home.sessions, statusFilter);
    $('#dk-status-count').textContent = sessions.length;
    reconcile($('#dk-status-results'), sessions.length ? sessions.map(s => {
      const indicator = sessionIndicator(s);
      const detail = indicator.blocked ? indicator.detail : s.summary || indicator.detail;
      return { key: s.id, html: `<a class="dk-status-result" data-status-result data-sid="${esc(s.id)}" href="session?id=${esc(s.id)}">
        <i class="dk-dot ${indicator.dot}" role="img" aria-label="${esc(indicator.detail)}"></i>
        <span class="dk-status-result-body">
          <span class="dk-status-result-context">${esc(s.project || s.id)} · ${esc(s.toolLabel || s.tool || 'agent')} · ${fmtAgo(s.last_activity)} ago${s.dismissed ? ' · Report dismissed' : ''}</span>
          <strong class="dk-status-result-title">${esc(fullTitle(s).replace(/^#+\s*/, ''))}</strong>
          <span class="dk-status-result-detail">${esc(String(detail).slice(0, 240))}</span>
        </span><span class="dk-status-result-arrow" aria-hidden="true">›</span>
      </a>` };
    }) : [{ key: 'empty', html: `<p class="dk-status-empty">No ${statusFilter} sessions.</p>` }]);
    return;
  }
  const cards = relatedSessionOrder(needsYou(), home.sessions || []);
  const { recent: recentCards, older: olderCards } = splitSessionRecency(cards);
  const nc = $('#dk-needs-count');
  if (nc) {
    nc.hidden = !cards.length;
    nc.textContent = `${recentCards.length} in 24h`;
    nc.title = `${cards.length} total reports, including ${olderCards.length} older than 24 hours`;
  }
  const cardsEl = $('#dk-cards');
  const cardSpec = (s) => {
    const [blabel, bcolor] = sessionIndicator(s).blocked ? ['BLOCKED', '#f85149'] : BADGE[s.category] || BADGE.review;
    const questions = optionQuestions(s);
    const preview = sessionAttentionPreview(s, { optionCount: questions.length });
    const handledReview = reportKind(s) === 'review' && preview.actionSource === 'default';
    const showOutcome = preview.outcome && !sameAttentionMessage(preview.request || fullTitle(s), preview.outcome);
    const showNext = preview.need && !handledReview && !questions.length;
    const outcomeMark = s.category === 'review' ? '✓' : s.category === 'decision' ? '◆' : '!';
    return { key: `card:${s.id}`, prompt: promptIdentity(s, questions), html: `
    <div class="dk-card" data-dk-card data-sid="${esc(s.id)}" style="--strip:${bcolor}">
      <div class="dk-card-top">
        <span class="dk-card-kind" style="color:${bcolor}">${blabel}</span>
        <span class="dk-card-context">${esc(s.project || s.id)} · ${esc(s.toolLabel || s.tool || 'agent')}</span>
        <span class="dk-card-meta">${fmtAgo(s.last_activity)} ago</span>
      </div>
      ${parentContextHtml(s, home.sessions || [])}
      <a class="dk-card-title" href="session?id=${esc(s.id)}">${esc(preview.request || fullTitle(s))}</a>
      ${showOutcome ? `<p class="dk-card-outcome"><span aria-hidden="true">${outcomeMark}</span>${esc(preview.outcome)}</p>` : ''}
      ${showNext ? `<div class="dk-card-next"><span aria-hidden="true">→</span><b>${esc(preview.need)}</b></div>` : ''}
      ${choicesHtml(s, questions)}
      <div class="dk-card-actions">${handledReview
        ? `<a class="dk-inspect-btn" href="session?id=${esc(s.id)}">Review result</a><button class="dk-reply-btn" data-dk-reply>Request changes</button>`
        : `${questions[0]?.askMode === 'async' && needsSubmit(questions) ? '' : '<button class="dk-reply-btn" data-dk-reply>Reply</button>'}<a class="dk-inspect-btn" href="session?id=${esc(s.id)}">Open session</a>`}<button class="dk-dismiss-btn" data-dk-dismiss title="Remove this report from Needs you">Dismiss</button></div>
      <div class="dk-reply" hidden><textarea rows="2" placeholder="Reply to ${esc(s.toolLabel || s.tool || 'agent')}…" aria-label="Reply to ${esc(fullTitle(s))}"></textarea><button class="dk-send" data-dk-send aria-label="Send reply" title="Send reply (⌘ / Ctrl + Enter)">➤</button></div>
    </div>` };
  };
  const cardSpecs = recentCards.map(cardSpec);
  if (!cards.length) cardSpecs.push((home.sessions || []).length === 0 && !desktopRows().length
    ? { key: 'empty:first', html: `<div class="dk-hero" data-dk-allclear><span data-dk-setupline><span class="ok">✓ this box is yours</span></span><p>Start with ChatGPT Desktop on a Mac or choose a project for a coding or design agent.</p><button class="dk-new" id="dk-hero-start">▶ Start first session</button></div>` }
    : { key: 'empty:clear', html: '<div class="dk-allclear" data-dk-allclear>All clear — nothing needs you.</div>' });
  const olderCardsEl = $('#dk-older-cards');
  // Move connected cards between groups before reconciliation: a fresh report must not discard a reply draft.
  const placements = new Map([
    ...recentCards.map(s => [`card:${s.id}`, cardsEl]),
    ...olderCards.map(s => [`card:${s.id}`, olderCardsEl]),
  ]);
  for (const container of [cardsEl, olderCardsEl]) {
    for (const card of [...(container?.children || [])]) {
      const target = placements.get(card.dataset.key);
      if (target && target !== container) {
        const focused = card.contains(document.activeElement) ? document.activeElement : null;
        target.appendChild(card);
        focused?.focus({ preventScroll: true });
      }
    }
  }
  if (cardsEl) reconcile(cardsEl, cardSpecs);
  const olderNeeds = $('#dk-older-needs');
  if (olderNeeds) {
    olderNeeds.hidden = !olderCards.length;
    olderNeedsExpanded = olderNeeds.open; // the native disclosure is authoritative, even before its toggle event
    $('#dk-older-needs-count').textContent = olderCards.length;
    // Lazy on first expansion; once mounted retain cards on collapse so unsent drafts survive.
    reconcile(olderCardsEl, olderNeedsExpanded || olderCardsEl.children.length ? olderCards.map(cardSpec) : []);
  }
  const dismissed = dismissedAttention();
  const dismissedSection = $('#dk-dismissed-section');
  const dismissedCount = $('#dk-dismissed-count');
  const dismissedToggle = $('#dk-dismissed-toggle');
  const dismissedRows = $('#dk-dismissed-rows');
  if (dismissedSection) dismissedSection.hidden = !dismissed.length;
  if (dismissedCount) dismissedCount.textContent = dismissed.length;
  if (dismissedToggle) {
    dismissedToggle.setAttribute('aria-expanded', dismissedExpanded ? 'true' : 'false');
    dismissedToggle.querySelector('[data-dk-dismissed-chevron]').textContent = dismissedExpanded ? '▾' : '▸';
  }
  if (dismissedRows) {
    dismissedRows.hidden = !dismissedExpanded;
    reconcile(dismissedRows, dismissed.map((s) => ({
      key: `dismissed:${s.id}`,
      html: `<div class="dk-dismissed-row" data-dk-dismissed-row data-sid="${esc(s.id)}">
        <a href="session?id=${esc(s.id)}"><span class="dk-dismissed-name">${esc(fullTitle(s))}</span><span class="dk-dismissed-msg">${esc((s.dismissed_report_text || s.question || s.summary || '').slice(0, 220))}</span></a>
        <span class="dk-dismissed-time">${fmtAgo(s.dismissed_at)} ago</span>
        <button data-dk-restore title="Put this unresolved report back in Needs you">Restore</button>
      </div>`,
    })));
  }
  const all = home.sessions || [];
  const row = (s) => `
    <a class="dk-row" href="session?id=${esc(s.id)}" data-dk-row data-sid="${esc(s.id)}">
      <i class="dk-dot ${sessionIndicator(s).dot}" role="img" aria-label="${esc(sessionIndicator(s).detail)}" title="${esc(sessionIndicator(s).detail)}"></i>${agentChip(s.tool,s.toolLabel)}
      <b class="dk-row-name">${esc(fullTitle(s))}</b>
      <span class="dk-row-task">${esc((s.summary || s.title || '').slice(0, 90))}</span>
      <span class="dk-status ${sessionIndicator(s).state}">${sessionIndicator(s).label}</span>
      <span class="dk-age">${fmtAgo(s.last_activity)}</span>
    </a>`;
  const rowsEl = $('#dk-rows');
  renderGroupedSessionList(rowsEl, all, { rowSpec: s => ({ html: row(s) }), mode: 'dashboard', stoppedExpanded,
    onStoppedToggle: () => { stoppedExpanded = !stoppedExpanded; renderInbox(getHome()); } });
  wireCards();
  const visible = filterReports(recentCards, olderCards);
  for (const session of [...recentCards, ...(olderNeedsExpanded ? olderCards : [])]) {
    if (visible.has(session.id)) ensureOptionQuestions(session, () => renderInbox(getHome()));
  }
}

async function answer(card, text) {
  const sid = card.dataset.sid;
  const reportId = Number(getHome().sessions?.find((s) => s.id === sid)?.last_key?.id) || null;
  try {
    await api(`api/session/${sid}/input`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, source: 'text' }) });
    if (!currentPrompt(card)) { toast('Sent — report changed'); return; }
    // The send succeeded, so clear this report from the shared queue immediately instead of leaving an
    // "answered" card behind until a later SSE event or the two-minute recovery poll.
    upsertSession({ id: sid, status: 'working', question: null, summary: null, category: null, unread: 0 });
    toast('Sent — session resumed');
    api('api/messages/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: sid, ...(reportId ? { through_id: reportId } : {}) }) }).catch(() => {});
  } catch (e) { toast('⚠ ' + (e.message || e)); }
}

async function dismiss(card) {
  const sid = card.dataset.sid;
  const reportId = Number(getHome().sessions?.find((s) => s.id === sid)?.last_key?.id) || null;
  const btn = card.querySelector('[data-dk-dismiss]');
  if (btn) { btn.disabled = true; btn.textContent = 'Dismissing…'; }
  try {
    const result = await api('api/messages/read', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: sid, dismiss: true, ...(reportId ? { through_id: reportId } : {}) }),
    });
    if (!currentPrompt(card)) { toast('Report changed — check the latest update'); return; }
    const wasDismissed = result?.dismissal?.dismissed !== false;
    // The session keeps running/waiting. Only its visible report boundary is marked read; if a newer
    // report raced the click, the API returns a nonzero count and the card correctly remains/reappears.
    upsertSession({
      id: sid,
      unread: Number(result?.unread) || 0,
      dismissed: wasDismissed,
      dismissed_at: wasDismissed ? (result?.dismissal?.dismissed_at || Date.now()) : null,
      dismissed_report_id: wasDismissed ? (result?.dismissal?.report_id || reportId) : null,
      dismissed_report_text: wasDismissed ? (result?.dismissal?.report_text || null) : null,
    });
    toast(wasDismissed ? 'Dismissed — it will return when there is a new report' : 'A newer report arrived — still in Needs you');
  } catch (e) {
    if (btn) { btn.disabled = !currentPrompt(card); btn.textContent = 'Dismiss'; }
    toast('⚠ ' + (e.message || e));
  }
}

async function restoreDismissed(row) {
  const sid = row.dataset.sid;
  const button = row.querySelector('[data-dk-restore]');
  if (button) { button.disabled = true; button.textContent = 'Restoring…'; }
  try {
    const result = await api(`api/attention/${sid}/restore`, { method: 'POST' });
    upsertSession({
      id: sid,
      unread: Number(result?.unread) || 0,
      dismissed: false,
      dismissed_at: null,
      dismissed_report_id: null,
      dismissed_report_text: null,
    });
    toast(result?.reopened ? 'Restored to Needs you' : 'Removed from Dismissed');
  } catch (e) {
    if (button) { button.disabled = false; button.textContent = 'Restore'; }
    toast('⚠ ' + (e.message || e));
  }
}

function paintChoices(card, questions, selections) {
  for (const button of card.querySelectorAll('[data-dk-choice]')) {
    const selected = selections.get(Number(button.dataset.question))?.has(Number(button.dataset.option)) || false;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', selected ? 'true' : 'false');
  }
  const submit = card.querySelector('[data-dk-choice-submit]');
  if (submit) submit.disabled = !choicesComplete(questions, selections);
}

async function submitChoices(card, session, questions) {
  const selections = selectionsFor(session, questions);
  if (!choicesComplete(questions, selections) || card.classList.contains('submitting')) return;
  card.classList.add('submitting');
  for (const button of card.querySelectorAll('button, [data-answer-field]')) button.disabled = true;
  const submit = card.querySelector('[data-dk-choice-submit]');
  if (submit) submit.textContent = 'Sending answers…';
  try {
    await api(`api/session/${session.id}/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: answersPayload(questions, selections) }),
    });
    if (!currentPrompt(card)) { toast('Answers sent — report changed'); return; }
    choiceSelections.delete(session.id);
    upsertSession({ id: session.id, status: 'working', question: null, summary: null, category: null, unread: 0 });
    toast('Answers sent');
  } catch (e) {
    card.classList.remove('submitting');
    if (!currentPrompt(card)) { toast('⚠ ' + (e.message || e)); return; }
    for (const button of card.querySelectorAll('button, [data-answer-field]')) button.disabled = false;
    paintChoices(card, questions, selections);
    if (submit) submit.textContent = 'Send answers';
    toast('⚠ ' + (e.message || e));
  }
}

function wireCards() {
  const hero = $('#dk-hero-start');
  if (hero) hero.onclick = () => openLaunch();
  const setupEl = host.querySelector('[data-dk-setupline]');
  if (setupEl) { paintSetupLine(setupEl); checkSetup(); }
  const dismissedToggle = $('#dk-dismissed-toggle');
  if (dismissedToggle) dismissedToggle.onclick = () => {
    dismissedExpanded = !dismissedExpanded;
    renderInbox(getHome());
  };
  for (const row of host.querySelectorAll('[data-dk-dismissed-row]')) {
    const restore = row.querySelector('[data-dk-restore]');
    if (restore) restore.onclick = () => restoreDismissed(row);
  }
  for (const card of host.querySelectorAll('[data-dk-card]')) {
    const session = getHome().sessions?.find((s) => s.id === card.dataset.sid);
    const questions = session ? optionQuestions(session) : [];
    if (!session) continue;
    const stale = card._prompt !== promptIdentity(session, questions);
    if (stale || card.querySelector('[data-latest-report]')) {
      if (!card.querySelector('[data-latest-report]')) {
        card.insertAdjacentHTML('beforeend', '<div class="dk-report-change" role="status">Report changed. Your draft is kept. <button type="button" data-latest-report>Review latest</button></div>');
      }
      for (const control of card.querySelectorAll('[data-answer-field], [data-dk-choice], [data-dk-choice-submit], [data-dk-send], [data-dk-dismiss]')) control.disabled = true;
      card.querySelector('[data-latest-report]').onclick = () => {
        card._refreshPrompt = true;
        const sid = card.dataset.sid;
        renderInbox(getHome());
        const fresh = [...host.querySelectorAll('[data-dk-card]')].find(el => el.dataset.sid === sid);
        fresh?.querySelector('.dk-card-title')?.focus();
      };
      continue;
    }
    const selections = selectionsFor(session, questions);
    wireAnswerFields(card, questions, selections, () => paintChoices(card, questions, selections));
    for (const button of card.querySelectorAll('[data-dk-choice]')) button.onclick = () => {
      const questionIndex = Number(button.dataset.question);
      const optionIndex = Number(button.dataset.option);
      const question = questions[questionIndex];
      if (!question) return;
      let selected = selections.get(questionIndex);
      if (!selected) { selected = new Set(); selections.set(questionIndex, selected); }
      if (question.multiSelect) {
        selected.has(optionIndex) ? selected.delete(optionIndex) : selected.add(optionIndex);
        if (!selected.size) selections.delete(questionIndex);
      } else {
        selections.set(questionIndex, new Set([optionIndex]));
      }
      paintChoices(card, questions, selections);
      if (!needsSubmit(questions) && choicesComplete(questions, selections)) submitChoices(card, session, questions);
    };
    const choiceSubmit = card.querySelector('[data-dk-choice-submit]');
    if (choiceSubmit) choiceSubmit.onclick = () => submitChoices(card, session, questions);
    const dismissBtn = card.querySelector('[data-dk-dismiss]');
    if (dismissBtn) dismissBtn.onclick = () => dismiss(card);
    const replyBtn = card.querySelector('[data-dk-reply]');
    const reply = card.querySelector('.dk-reply');
    const field = reply?.querySelector('textarea');
    const send = card.querySelector('[data-dk-send]');
    if (!replyBtn || !field || !send) continue;
    replyBtn.setAttribute('aria-expanded', String(!reply.hidden));
    replyBtn.onclick = () => {
      reply.hidden = !reply.hidden;
      replyBtn.setAttribute('aria-expanded', String(!reply.hidden));
      if (!reply.hidden) field.focus();
    };
    field.onkeydown = e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send.click(); }
      if (e.key === 'Escape') { e.preventDefault(); replyBtn.click(); replyBtn.focus(); }
    };
    send.onclick = async () => {
      const text = field.value.trim();
      if (!text || send.disabled) return;
      send.disabled = true;
      try { await answer(card, text); } finally { send.disabled = !currentPrompt(card); }
    };
  }
}

export function init(el, params = {}) {
  host = el;
  statusFilter = Object.hasOwn(STATUS_LABELS, params.status) ? params.status : '';
  stoppedExpanded = false;
  dismissedExpanded = false;
  if (statusFilter) {
    host.innerHTML = `<div class="dk-main">
      <div class="dk-page-head dk-status-head"><h1>${STATUS_LABELS[statusFilter]} sessions <span class="dk-status-count" id="dk-status-count"></span></h1><a class="dk-status-back" href="./">All sessions</a></div>
      <p class="dk-status-note">Includes older sessions and dismissed reports.</p>
      <div id="dk-status-results"></div>
    </div>`;
    unsub = subscribeHome(renderInbox);
    return;
  }
  host.innerHTML = `
    <div class="dk-main">
      <section id="dk-inbox" data-dk-inbox>
        <div class="dk-page-head">
          <h1>Needs you <span class="dk-badge warn" id="dk-needs-count" hidden></span></h1>
          <div class="dk-page-actions">
            <button class="dk-refresh" id="dk-needs-refresh" title="Refresh Needs you from the server">↻ Refresh</button>
            <button class="dk-voice" id="dk-voice" title="Talk to Omni about your project or review waiting updates">● Voice Assistant</button>
            <button class="dk-ongo" id="dk-on-the-go" type="button" aria-pressed="false" title="Automatically announce new Needs You updates"><span></span> Voice updates</button>
            <div class="dk-voice-style" id="dk-voice-style" role="group" aria-label="Voice update style" hidden>
              <button type="button" data-voice-update-style="call" aria-pressed="false">Call</button>
              <button type="button" data-voice-update-style="walkie" aria-pressed="false">Walkie-talkie</button>
            </div>
          </div>
        </div>
        <div class="dk-filters" id="dk-filters" hidden>
          <div role="group" aria-label="Filter reports. Counts cover the last 24 hours.">
            <button type="button" data-queue-filter="all">All <span></span></button>
            <button type="button" data-queue-filter="reply">Reply <span></span></button>
            <button type="button" data-queue-filter="review">Review <span></span></button>
            <button type="button" data-queue-filter="blocked">Blocked <span></span></button>
          </div>
          <input type="search" id="dk-filter-q" placeholder="Filter reports…" aria-label="Search reports by agent, project or text" autocomplete="off" />
        </div>
        <div id="dk-filter-empty" hidden role="status"><span></span> <button type="button">Clear filters</button></div>
        <div id="dk-cards" data-dk-cards></div>
        <details class="dk-older" id="dk-older-needs" hidden>
          <summary>Older reports <span id="dk-older-needs-count">0</span></summary>
          <div id="dk-older-cards"></div>
        </details>
        <section class="dk-dismissed" id="dk-dismissed-section" hidden>
          <button class="dk-dismissed-toggle" id="dk-dismissed-toggle" aria-expanded="false">
            <span data-dk-dismissed-chevron>▸</span> Dismissed <span id="dk-dismissed-count">0</span>
          </button>
          <div id="dk-dismissed-rows" hidden></div>
        </section>
        <div class="dk-sec-row dc-session-head">SESSIONS <div><button type="button" data-import-chat>Import session</button>
          <button type="button" data-new-session>New session</button></div></div>
        <div data-chatgpt-list class="dc-linked" hidden></div>
        <div id="dk-rows"></div>
      </section>
    </div>`;
  reportFilter = 'all';
  host.querySelector('[data-import-chat]').onclick=()=>openDesktopSetup({mode:'import'});
  host.querySelector('[data-new-session]').onclick=()=>openLaunch();
  desktopSection();
  window.addEventListener('aios:desktop-links',desktopSection);
  const query = $('#dk-filter-q');
  const filter = kind => {
    reportFilter = kind;
    const { recent, older } = splitSessionRecency(needsYou());
    const visible = filterReports(recent, older);
    for (const session of [...recent, ...(olderNeedsExpanded ? older : [])]) {
      if (visible.has(session.id)) ensureOptionQuestions(session, () => renderInbox(getHome()));
    }
  };
  query.oninput = () => filter(reportFilter);
  for (const button of host.querySelectorAll('[data-queue-filter]')) button.onclick = () => filter(button.dataset.queueFilter);
  $('#dk-filter-empty button').onclick = () => { query.value = ''; filter('all'); query.focus(); };
  const voice = $('#dk-voice');
  const olderNeeds = $('#dk-older-needs');
  if (olderNeeds) olderNeeds.open = olderNeedsExpanded;
  if (olderNeeds) olderNeeds.ontoggle = () => {
    if (olderNeedsExpanded === olderNeeds.open) return;
    olderNeedsExpanded = olderNeeds.open;
    renderInbox(getHome());
  };
  if (voice) voice.onclick = () => startVoiceMode({ source: 'manual' });
  const onTheGo = $('#dk-on-the-go');
  if (onTheGo) onTheGo.onclick = async () => {
    onTheGo.disabled = true;
    await toggleOnTheGo();
    if (host) onTheGo.disabled = false;
  };
  for (const button of host.querySelectorAll('[data-voice-update-style]')) {
    button.onclick = () => setVoiceUpdateStyle(button.dataset.voiceUpdateStyle);
  }
  unsubOnTheGo = subscribeOnTheGo((state) => {
    const button = $('#dk-on-the-go');
    if (!button) return;
    button.classList.toggle('on', state.enabled);
    button.setAttribute('aria-pressed', state.enabled ? 'true' : 'false');
    button.innerHTML = `<span></span> ${state.talking ? 'Talking…' : state.incoming ? 'Incoming update…' : state.enabled ? `Voice updates · ${state.style === 'call' ? 'Call' : 'Walkie-talkie'}` : 'Voice updates'}`;
    button.title = state.detail;
    const choices = $('#dk-voice-style');
    if (choices) choices.hidden = !state.enabled;
    for (const choice of host.querySelectorAll('[data-voice-update-style]')) {
      const active = choice.dataset.voiceUpdateStyle === state.style;
      choice.classList.toggle('active', active);
      choice.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  });
  const refresh = $('#dk-needs-refresh');
  if (refresh) refresh.onclick = async () => {
    refresh.disabled = true;
    refresh.textContent = '↻ Refreshing…';
    const ok = await refreshHome();
    if (host) {
      refresh.disabled = false;
      refresh.textContent = '↻ Refresh';
    }
    toast(ok ? 'Needs you refreshed' : 'Refresh failed — showing the last known list');
  };
  unsub = subscribeHome(renderInbox); // fires immediately with current home, then on every poll
}

export function teardown() {
  window.removeEventListener('aios:desktop-links',desktopSection);
  try { unsub?.(); } catch {}
  try { unsubOnTheGo?.(); } catch {}
  unsub = null; unsubOnTheGo = null; host = null; statusFilter = ''; choiceSelections.clear();
}
