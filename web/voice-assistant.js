import { assistantIntent } from './assistant-intent.js';
import { listenOmni } from './omni-input.js';
import { unlockAudio, voiceAudioContext, newPlayback, speakConversation, speakSmart, stopAllPlayback } from './tts-player.js';
import { voiceTranscriptDisposition } from './voice-input.js';

const icon = paths => '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
const mic = icon('<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/>');
const wave = icon('<path d="M3 10v4m4-9v14m5-17v20m5-15v10m4-7v4"/>');
const arrow = icon('<path d="M12 20V4m-7 7 7-7 7 7"/>');
const layout = '<header><strong>' + wave + 'Voice Assistant</strong><button data-review>Review &amp; reply</button>'
  + '<button data-close aria-label="Close Voice Assistant">' + icon('<path d="m6 6 12 12M18 6 6 18"/>') + '</button></header>'
  + '<div class="va-scope"><label for="va-thread">Context</label><select id="va-thread" disabled><option>Loading conversations…</option></select>'
  + '<span>Local only</span></div>'
  + '<div class="va-topic"><b data-priority></b><span data-topic></span><button data-next hidden>Next topic →</button></div>'
  + '<div class="va-grid"><section class="va-controls"><div class="va-orbit"><div>' + mic + '</div></div>'
  + '<div class="va-state"><h2 aria-live="polite">Connecting…</h2><p data-status role="status"></p><div class="va-level"><i></i></div></div>'
  + '<div class="va-actions"><button data-start disabled>Speak</button>'
  + '<button data-now disabled>Send now</button><button data-stop disabled>Stop</button></div>'
  + '<small>Pause for 1.1 seconds to send. The mic pauses while Omni answers.</small></section>'
  + '<section class="va-chat"><div class="va-bar"><b>Conversation</b><button data-clear>Clear</button></div>'
  + '<div class="va-feed" role="log" aria-label="Conversation"><div class="va-empty"><strong>What should we focus on?</strong>'
  + '<p>Ask in English or Chinese. Omni can look up earlier conversations in this project.</p>'
  + '<button data-sample>What did we decide last time? ↗</button></div></div>'
  + '<div class="va-decide" hidden><b></b><textarea aria-label="Agent prompt" maxlength="4000" rows="3"></textarea><small></small>'
  + '<div><button data-cancel>Cancel</button><button data-confirm></button></div></div>'
  + '<div class="va-tools"><button data-prompt>Draft prompt</button><button data-dismiss>Dismiss</button></div>'
  + '<div class="va-metrics"><span>Context <b>—</b></span><span>First text <b>—</b></span><span>First audio <b>—</b></span></div>'
  + '<form><textarea rows="1" aria-label="Message Omni" placeholder="Or type a question…" maxlength="1000"></textarea>'
  + '<button type="submit" aria-label="Send question" disabled>' + arrow + '</button></form></section></div>'
  + '<footer><span>Hear <b data-hear>Nano</b></span><span>Think <b data-think>Omni</b></span><span>Speak <b data-speak>Ming</b></span></footer>';

async function api(path, body, signal) {
  const response = await fetch('api/voice/' + path, { signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]),
    ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Voice service unavailable');
  return result;
}
function node(parent, tag, text) {
  const child = document.createElement(tag);
  child.textContent = text;
  parent.append(child);
  return child;
}
const formatTime = ms => ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s';

export function openAssistant({ focusSessionId, reportTs, controller, review }) {
  if (!document.getElementById('va-style')) {
    const css = document.createElement('link');
    css.id = 'va-style'; css.rel = 'stylesheet'; css.href = new URL('./voice-assistant.css', import.meta.url);
    document.head.append(css);
  }
  const root = document.createElement('dialog');
  root.className = 'va'; root.setAttribute('aria-label', 'Voice Assistant');
  root.innerHTML = layout;
  document.body.append(root);
  const $ = selector => root.querySelector(selector);
  const thread = $('#va-thread'), feed = $('.va-feed'), empty = $('.va-empty'), input = $('form textarea');
  const decision = $('.va-decide'), editor = $('.va-decide textarea'), nextTopic = $('[data-next]');
  let pending = '', agenda = [], acted = false, applying = false;
  const visited = new Set();
  const start = $('[data-start]'), stop = $('[data-stop]'), send = $('form button'), now = $('[data-now]');
  const metrics = root.querySelectorAll('.va-metrics b');
  const { signal } = controller;
  let session, revision = 0, step = 0, capture, handle, commit, handsFree = false, busy = false;
  let currentMessage, retry, lastSpoken = '', selected = focusSessionId, historical = reportTs;
  const phase = (state, title, detail = '') => {
    root.dataset.phase = state;
    $('h2').textContent = title;
    $('[data-status]').textContent = detail;
    $('.va-level i').style.transform = 'scaleX(0)';
  };
  const ready = () => {
    phase('idle', 'Ready when you are', historical ? 'Using the selected report and earlier history.'
      : selected ? 'Search is limited to this project.' : 'General conversation without project history.');
    $('.va-empty p').textContent = selected
      ? 'Ask in English or Chinese. Omni can look up earlier conversations in this project.'
      : 'Ask in English or Chinese, or choose a session above to include project history.';
    $('[data-sample]').hidden = !selected;
  };
  const controls = () => {
    const listening = !!capture, working = !!handle;
    thread.disabled = applying || busy || !thread.options.length;
    $('[data-review]').disabled = applying;
    nextTopic.disabled = busy;
    $('[data-prompt]').hidden = !selected || acted || !!pending;
    $('[data-dismiss]').hidden = !session?.current?.reportId || acted || !!pending;
    $('.va-tools').hidden = !selected || acted || !!pending;
    $('[data-prompt]').disabled = $('[data-dismiss]').disabled = busy || !session || working;
    $('[data-confirm]').disabled = busy || working || (pending === 'send' && !editor.value.trim());
    $('[data-cancel]').disabled = applying;
    editor.readOnly = applying;
    input.placeholder = pending ? 'Confirm, cancel or keep discussing…' : 'Or type a question…';
    start.disabled = busy || listening || !!(session && !session.streamInput);
    start.textContent = working ? 'Interrupt & speak' : session || busy ? 'Speak' : 'Reconnect';
    stop.disabled = !listening && !working;
    now.disabled = !commit;
    send.disabled = busy || !session || listening || working || !input.value.trim();
    $('[data-sample]').disabled = busy || !session || listening || working;
    $('[data-clear]').disabled = busy;
    if (retry) retry.disabled = busy || listening || working || !session;
  };
  const follow = () => { feed.scrollTop = feed.scrollHeight; };
  function message(author, text) {
    empty.hidden = true;
    if (feed.children.length > 80) feed.children[1].remove();
    const article = node(feed, 'article', '');
    article.dataset.author = author;
    node(article, 'b', author);
    const line = node(article, 'p', text);
    follow();
    return line;
  }
  function context(line, data) {
    if (data.incomplete) node(line.parentNode, 'small', 'Live Story unavailable · using synced messages');
    if (data.unavailable) { node(line.parentNode, 'small', 'Project search unavailable · using this session'); return; }
    if (!data.threads) return;
    const count = data.sources.length;
    const details = node(line.parentNode, 'details', '');
    node(details, 'summary', count + ' match' + (count === 1 ? '' : 'es') + ' · ' + data.threads
      + ' session' + (data.threads === 1 ? '' : 's') + (data.limited ? ' · partial history' : ''));
    for (const source of data.sources) {
      const link = node(details, 'a', source.title + ' ↗');
      link.href = 'session?id=' + encodeURIComponent(source.sessionId);
      link.target = '_blank'; link.rel = 'noopener';
      node(details, 'small', new Date(source.ts).toLocaleDateString() + ' · ' + source.role);
      node(details, 'p', source.excerpt);
    }
  }
  function halt() {
    step++; handsFree = false;
    capture?.abort(); capture = null; commit = null;
    handle?.stop(); handle = null;
    if (currentMessage) {
      if (currentMessage.textContent) node(currentMessage.parentNode, 'small', 'Stopped');
      else currentMessage.parentNode.remove();
      currentMessage = null;
    }
    controls();
  }
  function release() {
    if (session) api('stop', { voiceId: session.voiceId }).catch(() => {});
    session = null;
  }
  function failure(error, action) {
    handsFree = false;
    phase('error', 'Paused', error?.name === 'NotAllowedError' ? 'Microphone access is off. You can type instead.' : String(error.message || error).slice(0, 170));
    if (action) {
      retry?.remove();
      retry = node(feed, 'button', 'Retry this question');
      retry.onclick = () => { unlockAudio(); action(); };
      follow();
    }
    controls();
  }
  async function reset(opening = false, resume = false) {
    const token = ++revision;
    halt(); release(); lastSpoken = ''; acted = false;
    dismissCard();
    $('[data-topic]').textContent = thread.selectedOptions[0]?.textContent.split(' / ').slice(1).join(' / ') || '';
    $('[data-priority]').textContent = selected ? 'Project' : 'General';
    nextTopic.hidden = !agenda.some(item => !visited.has(item.sessionId) && item.sessionId !== selected);
    feed.replaceChildren(empty); empty.hidden = false; retry = null;
    input.value = ''; input.style.height = '';
    for (const metric of metrics) metric.textContent = '—';
    busy = true; controls();
    phase('loading', 'Connecting…');
    try {
      const next = await api('start', { source: 'project-assistant', focusSessionId: selected, reportTs: historical });
      if (signal.aborted || revision !== token) { api('stop', { voiceId: next.voiceId }).catch(() => {}); return; }
      if (!next.confirmationRequired || !next.voiceId) throw Error('Refresh to use the new assistant.');
      session = next;
      if (selected) visited.add(selected);
      if (next.priority) $('[data-priority]').textContent = next.priority;
      if (historical) $('[data-priority]').textContent = 'Story report';
      busy = false;
      ready(); controls();
      if (!next.streamInput) phase('idle', 'Type to talk', 'Streaming microphone input is unavailable.');
      handsFree = resume && next.streamInput;
      if (opening) void ask('', true);
    } catch (error) {
      if (signal.aborted || revision !== token) return;
      busy = false; failure(error);
      start.textContent = 'Reconnect'; start.disabled = false;
    }
  }
  function dismissCard() {
    pending = ''; decision.hidden = true; editor.value = '';
    controls();
  }
  function showCard(action, text = '') {
    pending = action;
    decision.hidden = false;
    const isSend = action === 'send';
    $('.va-decide b').textContent = (isSend ? 'Agent prompt · ' : 'Dismiss this report? · ') + thread.selectedOptions[0].textContent;
    editor.hidden = !isSend; editor.value = text;
    $('.va-decide small').textContent = isSend ? 'Edit before sending. Say “confirm send” or “确认发送”.'
      : 'Only removes this report from Needs You. Say “confirm dismiss” or “确认忽略”.';
    $('[data-confirm]').textContent = isSend ? 'Confirm send' : 'Confirm dismiss';
    controls();
  }
  async function confirm() {
    if (!pending || !session || busy || handle || $('[data-confirm]').disabled) return;
    const action = pending;
    const body = { voiceId: session.voiceId, sessionId: selected, reportId: session.current.reportId,
      confirmed: true, action, requestId: session.actionKey, text: editor.value.trim() };
    halt(); applying = busy = true; controls();
    phase('working', action === 'send' ? 'Sending…' : 'Dismissing…');
    try {
      const result = await api('action', body);
      if (signal.aborted) return;
      acted = true;
      dismissCard();
      const title = { sent: 'Sent to agent', queued: 'Queued for agent', dismissed: 'Report dismissed' }[result.status];
      message('SuperCalm', title);
      phase('idle', title, nextTopic.hidden ? 'You can keep discussing this topic.' : 'Ready for the next topic.');
      if (action === 'dismiss') session.current.reportId = null;
    } catch (error) {
      if (signal.aborted) return;
      failure(error);
    } finally { applying = busy = false; controls(); }
  }
  async function advance() {
    if (busy) return;
    const resume = handsFree;
    halt();
    busy = true; controls();
    try {
      const data = await api('threads', null, signal);
      if (signal.aborted) return;
      agenda = data.agenda || [];
      const item = agenda.find(item => !visited.has(item.sessionId));
      if (!item) {
        nextTopic.hidden = true;
        phase('idle', 'Caught up', 'No more recent topics. Skipped reports stay in Needs You.');
        return;
      }
      selected = item.sessionId; historical = null;
      if (![...thread.options].some(o => o.value === selected)) thread.append(new Option(selected, selected));
      thread.value = selected;
      await reset(true, resume);
    } catch (error) { if (!signal.aborted) failure(error); }
    finally { busy = false; controls(); }
  }
  async function resumeListening() {
    if (!handsFree || document.hidden || signal.aborted) return;
    if (pending) {
      // A fixed cue never reads a confirmation command back into the microphone.
      const zh = /[\p{Script=Han}]/u.test(feed.querySelector('article[data-author=You]:last-of-type p')?.textContent || lastSpoken);
      const cue = pending === 'send'
        ? (zh ? '这是草稿，还没发。要发给当前会话，还是继续修改？' : 'This is a draft. Send it to this agent, or revise it?')
        : (zh ? '只从待办移除这条报告，不会停止任务。确定吗？' : 'Remove only this report from Needs You and keep the agent running?');
      const token = ++step;
      const playback = handle = newPlayback();
      lastSpoken = cue; controls();
      try { await speakSmart(cue, playback, { ttsExtra: { backend: 'spark' } }); }
      catch { /* The prompt and the confirmation controls remain visible. */ }
      finally { playback.stop(); }
      if (signal.aborted || step !== token) return;
      handle = null; controls();
    }
    if (handsFree && !document.hidden) void listen();
  }
  function respond(text, existing) {
    const intent = assistantIntent(text, pending);
    if (!intent) { dismissCard(); return ask(text, false, existing); }
    if (!existing) message('You', text);
    if (intent === 'confirm') return confirm();
    if (intent === 'next') return advance();
    if (intent === 'cancel') {
      dismissCard(); phase('idle', 'Cancelled', 'Nothing was sent or dismissed.');
    } else if (intent === 'dismiss') {
      if (session.current.reportId && !acted) { showCard('dismiss'); phase('idle', 'Confirm dismissal'); }
      else phase('idle', 'No pending report', 'Nothing was dismissed.');
    } else if (intent === 'draft') {
      if (selected && !acted) { dismissCard(); return ask(text, false, true, true); }
      phase('idle', 'Choose an agent session', 'Nothing was sent.');
    }
    void resumeListening();
  }
  async function ask(text, opening = false, existing, draft = false) {
    if (!session || capture || handle || (!text && !opening)) return;
    const token = ++step, began = performance.now();
    const valid = () => !signal.aborted && step === token;
    retry?.remove(); retry = null;
    if (!opening && !existing) message('You', text);
    const answer = currentMessage = message('Omni', '');
    for (const metric of metrics) metric.textContent = '—';
    phase('working', draft ? 'Drafting…' : opening ? 'Preparing briefing…' : 'Thinking…');
    const playback = handle = newPlayback();
    controls();
    let partial;
    try {
      const result = await speakConversation(playback, { voiceId: session.voiceId, userText: text, opening, draft,
        onStage: data => {
          if (!valid()) return;
          if (data.stage === 'searching') phase('working', 'Searching history…');
          if (data.stage === 'reconnecting_reply') phase('working', 'Reconnecting…', 'The local model is unavailable. Your words are kept.');
          if (data.stage === 'reading_source') phase('working', 'Reading source', 'Local reasoning is unavailable.');
        },
        onContext: data => {
          if (!valid()) return;
          if (data.threads) metrics[0].textContent = formatTime(performance.now() - began);
          context(answer, data); phase('working', 'Thinking…');
        },
        onText: delta => {
          if (!valid() || !delta) return;
          const pinned = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 68;
          if (!answer.textContent) metrics[1].textContent = formatTime(performance.now() - began);
          answer.append(document.createTextNode(delta));
          if (pinned) follow();
        },
        onStarted: () => {
          if (!valid()) return;
          metrics[2].textContent = formatTime(performance.now() - began);
          phase('speaking', 'Speaking', 'Microphone paused');
        },
        onReconnecting: () => { if (valid()) phase('working', 'Reconnecting…', 'Keeping your place.'); },
        onPartial: error => { partial = error; },
      });
      if (!valid()) return;
      if (!result) throw partial || Error('Reply interrupted. Your words are preserved.');
      answer.textContent = result.text;
      lastSpoken = result.text;
      session.actionKey = result.actionKey;
      if (draft) {
        const manual = result.model === 'Manual draft';
        showCard('send', manual ? (text.startsWith('Draft a prompt for the agent from our discussion.') ? '' : text) : result.text);
        if (manual) { handsFree = false; editor.placeholder = 'Write the instruction to send…'; }
        follow();
      }
      node(answer.parentNode, 'small', [result.model, result.voice].filter(Boolean).join(' · '));
      $('[data-think]').textContent = result.model?.startsWith('qwen') ? 'Qwen' : result.model || 'Omni';
      $('[data-think]').title = result.model || '';
      currentMessage = null;
      if (result.model === 'Manual draft') phase('idle', 'Manual draft', 'Local reasoning is unavailable. Nothing sent yet.');
      else if (result.model === 'Source only') phase('idle', 'Source only', 'Local reasoning is unavailable. You can still review this report.');
      else if (draft) phase('idle', 'Review prompt', 'Nothing sent yet.');
      else ready();
    } catch (error) {
      if (!valid()) return;
      currentMessage = null;
      if (!answer.textContent && !answer.parentNode.querySelector('details')) answer.parentNode.remove();
      else if (!answer.textContent) node(answer.parentNode, 'small', 'No reply · sources preserved');
      else node(answer.parentNode, 'small', 'Speech interrupted · text preserved');
      failure(error, !answer.textContent ? () => ask(text, opening, true, draft) : null);
    } finally {
      playback.stop();
      if (valid()) { handle = null; controls(); void resumeListening(); }
    }
  }
  async function listen() {
    if (!session || !session.streamInput || capture || handle || signal.aborted) return;
    const token = ++step, ctrl = capture = new AbortController();
    const valid = () => step === token && !signal.aborted;
    const draft = currentMessage = message('You', '');
    phase('listening', 'Listening…', 'Speak when you’re ready.'); controls();
    try {
      const result = await listenOmni({ voiceId: session.voiceId, context: voiceAudioContext(), signal: ctrl.signal,
        onPartial: text => {
          if (!valid()) return;
          draft.textContent = text; follow();
          if (text && selected) $('[data-status]').textContent = 'Checking project history…';
        },
        onLevel: rms => { if (valid()) $('.va-level i').style.transform = 'scaleX(' + Math.min(1, rms * 7) + ')'; },
        installCommit: fn => { if (valid()) { commit = fn; controls(); } },
        onConnection: data => { if (valid()) $('[data-status]').textContent = data.state === 'reconnecting' ? 'Reconnecting…' : 'Listening'; },
      });
      if (!valid()) return;
      const words = voiceTranscriptDisposition(result.text, { spoken: lastSpoken });
      currentMessage = null;
      if (!words.accepted) {
        draft.parentNode.remove(); empty.hidden = feed.children.length > 1;
        handsFree = false; phase('idle', 'Mic paused', 'No clear speech detected. Tap Start to continue.'); return;
      }
      draft.textContent = words.text;
      capture = null; commit = null;
      controls(); void respond(words.text, draft);
    } catch (error) {
      if (!valid()) return;
      currentMessage = null;
      if (error.finalText) draft.textContent = error.finalText;
      if (!draft.textContent) draft.parentNode.remove();
      else node(draft.parentNode, 'small', 'Not sent');
      failure(error, error.finalText ? () => respond(error.finalText, draft) : null);
    } finally {
      if (valid()) { capture = null; commit = null; controls(); }
    }
  }
  function stopTurn() {
    halt();
    empty.hidden = feed.children.length > 1;
    if (session) phase('idle', 'Stopped', 'Microphone and playback are off.');
  }
  start.onclick = () => {
    unlockAudio();
    if (!session) return void reset();
    halt(); lastSpoken = ''; handsFree = true; void listen();
  };
  stop.onclick = stopTurn;
  nextTopic.onclick = () => { unlockAudio(); void advance(); };
  $('[data-confirm]').onclick = confirm;
  $('[data-cancel]').onclick = () => { halt(); dismissCard(); ready(); };
  $('[data-dismiss]').onclick = () => { halt(); showCard('dismiss'); phase('idle', 'Confirm dismissal'); };
  $('[data-prompt]').onclick = () => {
    unlockAudio(); halt();
    void ask('Draft a prompt for the agent from our discussion. Use the language of my last request.', false, true, true);
  };
  editor.oninput = controls;
  now.onclick = () => { if (commit) { const sendNow = commit; commit = null; controls(); phase('working', 'Transcribing…'); void sendNow(); } };
  $('[data-close]').onclick = () => controller.abort();
  $('[data-clear]').onclick = () => reset();
  $('[data-review]').textContent = focusSessionId ? 'Review & reply' : 'Review Needs You';
  $('[data-review]').onclick = () => review(selected, historical);
  $('[data-sample]').onclick = () => { input.value = 'What did we decide last time?'; controls(); input.focus(); };
  $('form').onsubmit = event => {
    event.preventDefault();
    if (send.disabled) return;
    unlockAudio();
    const text = input.value.trim();
    input.value = ''; input.style.height = '';
    void respond(text);
  };
  input.oninput = () => { input.style.height = 'auto'; input.style.height = Math.min(100, input.scrollHeight) + 'px'; controls(); };
  input.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing && !e.shiftKey) { e.preventDefault(); $('form').requestSubmit(); }
  };
  thread.onchange = () => {
    selected = thread.value; historical = null;
    $('[data-review]').textContent = focusSessionId && selected ? 'Review & reply' : 'Review Needs You';
    void reset(!!selected);
  };
  root.oncancel = event => { event.preventDefault(); controller.abort(); };
  root.onclick = event => {
    if (event.target !== root) return;
    const r = root.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) controller.abort();
  };
  root.addEventListener('keydown', e => e.stopPropagation());
  document.addEventListener('visibilitychange', () => { if (document.hidden && (capture || handle)) stopTurn(); }, { signal });
  window.addEventListener('pagehide', () => controller.abort(), { signal });
  signal.addEventListener('abort', () => { revision++; halt(); release(); root.close(); root.remove(); }, { once: true });
  root.showModal();
  stopAllPlayback();
  api('profile', null, signal).then(profile => {
    $('[data-hear]').textContent = profile.asr?.ready ? 'Fun-ASR Nano' : 'Offline';
    $('[data-speak]').textContent = profile.tts?.ready ? 'Ming 3.0' : 'Offline';
    $('[data-think]').textContent = profile.llm?.ready ? 'Omni' : 'Offline';
  }).catch(() => {});
  api('threads', null, signal).then(({ threads, agenda: topics }) => {
    if (signal.aborted) return;
    agenda = topics || [];
    selected ||= agenda[0]?.sessionId || '';
    thread.replaceChildren(new Option('General · No project', ''));
    const groups = new Map();
    for (const item of threads) {
      const project = item.project || 'Ad hoc';
      if (!groups.has(item.projectId)) {
        const group = node(thread, 'optgroup', ''); group.label = project; groups.set(item.projectId, group);
      }
      groups.get(item.projectId).append(new Option(project + ' / ' + (item.title || item.id), item.id));
    }
    if (selected && !threads.some(item => item.id === selected)) thread.append(new Option(selected, selected));
    thread.value = selected; thread.disabled = false;
    void reset(true);
  }).catch(error => {
    if (signal.aborted) return;
    thread.replaceChildren(new Option(selected || 'General · No project', selected || ''));
    failure(error);
  });
}
