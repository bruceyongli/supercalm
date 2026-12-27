import { wave, ensureVoiceStyle } from './voice-surface.js';
import { createPreview, mediaPager } from './common.js';
import { isPlaybackEcho, extractVoiceInterruption } from './voice-interruption.js';
import { assistantIntent, invalidAgentPrompt } from './assistant-intent.js';
import { listenOmni } from './omni-input.js';
import { speechTextRange, unlockAudio, voiceAudioContext, newPlayback, speakConversation, speakSmart, stopAllPlayback } from './tts-player.js';
import { voiceTranscriptDisposition } from './voice-input.js';

const icon = paths => '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
const mic = icon('<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6"/>');
const film = icon('<rect x="2" y="5" width="13" height="14" rx="3"/><path d="m15 10 7-4v12l-7-4"/>');
const placeholder = glyph => 'data:image/svg+xml,' + encodeURIComponent(glyph
  .replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
  .replace('currentColor', '#9dd3c6').replace('0 0 24 24', '-34 -16 92 78'));
const arrow = icon('<path d="M12 20V4m-7 7 7-7 7 7"/>');
const layout = '<header><strong>' + wave + 'Voice Assistant</strong>'
  + '<button data-back hidden aria-label="Previous topic" title="Previous topic">←</button><span data-position hidden></span><button data-next hidden aria-label="Next topic" title="Next topic">→</button><button data-clear title="Clear this conversation">Clear</button>'
  + '<button data-close aria-label="End conversation" title="End conversation">' + icon('<path d="m6 6 12 12M18 6 6 18"/>') + '</button></header>'
  + '<div class="va-scope"><select aria-label="Conversation and project" id="va-thread" disabled><option>Loading conversations…</option></select>'
  + '<span data-priority></span></div><small data-receipt hidden role="status"></small>'
  + '<div class="va-feed" role="log" aria-label="Conversation"><div class="va-empty"><strong>What should we focus on?</strong>'
  + '<p>Ask about an earlier decision or choose a different project.</p>'
  + '<button data-sample>What did we decide last time? ↗</button></div></div>'
  + '<div class="va-decide" hidden><b></b><textarea aria-label="Agent prompt" maxlength="4000" rows="3"></textarea><small></small>'
  + '<div><button data-cancel>Cancel</button><button data-confirm></button></div></div>'
  + '<div class="va-tools"><button data-prompt>Draft prompt</button><button data-dismiss>Dismiss</button><button data-visual>Preview</button></div>'
  + '<section class="va-controls"><div class="va-orbit">' + mic + '</div>'
  + '<div class="va-state"><h2 aria-live="polite">Connecting…</h2><p data-status role="status"></p></div>'
  + '<button data-start hidden></button><button data-now hidden>Finish</button><button data-stop hidden>Mute mic</button>'
  + '<div class="va-level"><i></i></div></section>'
  + '<form><textarea rows="1" aria-label="Message Omni" placeholder="Or type a question…" maxlength="1000"></textarea>'
  + '<button type="submit" aria-label="Send question" disabled>' + arrow + '</button></form>'
  + '<details class="va-info"><summary title="Voice details"><span data-link></span><span data-delay></span><span data-buffer></span></summary>'
  + '<div class="va-network"><span data-network></span><button data-reconnect hidden>Retry direct</button></div>'
  + '<div class="va-network"><span>Reply via <b data-route>—</b></span><span>Reconnects <b data-retries>0</b></span><span>Gaps <b data-gaps>—</b></span></div>'
  + '<div class="va-metrics"><span>Context <b>—</b></span><span>First text <b>—</b></span><span>First audio <b>—</b></span></div>'
  + '<footer><button data-history>History</button><span>Local only</span><b data-hear>Nano</b><b data-think>Omni</b><b data-speak>Ming</b></footer></details>';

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

// Workspace connectivity and the route of an in-flight reply can differ.
// Sample only while this dialog is visible. No audio or transcript is logged.
function voiceDetails(root, signal) {
  const $ = name => root.querySelector('[data-' + name + ']');
  const link = $('link'), delay = $('delay'), buffer = $('buffer'), gaps = $('gaps');
  const route = $('route'), retries = $('retries'), reconnect = $('reconnect');
  const http = location.protocol === 'https:' ? 'HTTPS' : 'HTTP';
  let generation = 0, timer, playback, audioTimer, stats, path, retrying;
  async function measure() {
    const token = ++generation;
    clearTimeout(timer);
    if (signal.aborted || document.hidden) return;
    const status = window.supercalmTransport || http;
    const direct = status.startsWith('WebRTC direct');
    const fallback = status.startsWith('HTTPS fallback');
    link.textContent = direct ? 'WebRTC' : fallback ? 'HTTPS fallback' : http;
    link.dataset.state = direct ? 'direct' : fallback ? 'fallback' : 'http';
    reconnect.hidden = !fallback;
    $('network').textContent = direct ? 'Direct UDP · round-trip time'
      : status.startsWith('Connecting') ? 'Connecting WebRTC · HTTPS request time'
      : fallback ? status.split(' · ')[1] || 'Direct unavailable' : http + ' request time';
    let ms;
    try {
      if (direct) ms = await window.supercalmDirectRtt?.();
      else {
        const start = performance.now();
        const response = await fetch('api/version', { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
        if (response.ok && !response.headers.has('x-supercalm-transport')) {
          await response.text();
          ms = performance.now() - start;
        }
      }
    } catch { /* Missing stats are not zero latency. */ }
    if (token !== generation || signal.aborted || document.hidden) return;
    delay.textContent = Number.isFinite(ms) ? (ms < 1 ? '<1 ms' : formatTime(ms)) : '—';
    timer = setTimeout(measure, direct ? 2500 : 6000);
  }
  function refresh() { delay.textContent = '—'; void measure(); }
  reconnect.onclick = () => window.dispatchEvent(new Event('supercalm-reconnect'));
  window.addEventListener('supercalm-transport', refresh, { signal });
  document.addEventListener('visibilitychange', refresh, { signal });
  signal.addEventListener('abort', () => { clearTimeout(timer); clearInterval(audioTimer); }, { once: true });
  refresh();

  function draw() {
    stats = playback?.audioStats?.() || stats;
    const waiting = playback && stats?.waiting;
    const issue = retrying || waiting || stats?.gaps;
    buffer.classList.toggle('warn', !!issue);
    const label = retrying ? 'Reconnecting…' : waiting ? 'Buffering…'
      : playback && stats?.paused ? 'Audio paused'
      : playback && stats ? 'Buffer ' + formatTime(stats.bufferedMs)
      : playback ? 'Waiting for audio' : stats?.gaps ? stats.gaps + (stats.gaps === 1 ? ' gap' : ' gaps') : stats ? 'No gaps' : 'Buffer —';
    const count = !stats ? '—' : stats.gaps ? stats.gaps + ' · max ' + formatTime(stats.longestMs) : '0';
    if (buffer.textContent !== label) buffer.textContent = label;
    if (gaps.textContent !== count) gaps.textContent = count;
  }
  function reset(next) {
    clearInterval(audioTimer);
    playback = next; stats = null; path = ''; retrying = false;
    route.textContent = '—'; retries.textContent = '0';
    draw();
    if (next) audioTimer = setInterval(draw, 250);
  }
  reset();
  return { reset,
    connected(name) {
      retrying = false;
      if (name !== path) route.textContent = path ? path + ' → ' + name : name;
      path = name; draw();
    },
    reconnecting() { retrying = true; retries.textContent = String(Number(retries.textContent) + 1); draw(); },
    finish() {
      clearInterval(audioTimer);
      stats = playback?.audioStats?.() || stats;
      playback = null; retrying = false; draw();
    },
  };
}

export function openAssistant({ focusSessionId, reportTs, preparedUpdate, controller }) {
  ensureVoiceStyle();
  const root = document.createElement('dialog');
  root.className = 'va'; root.setAttribute('aria-label', 'Voice Assistant');
  root.innerHTML = layout;
  document.body.append(root);
  const $ = selector => root.querySelector(selector);
  const thread = $('#va-thread'), feed = $('.va-feed'), empty = $('.va-empty'), input = $('form textarea');
  const decision = $('.va-decide'), editor = $('.va-decide textarea'), nextTopic = $('[data-next]');
  let pending = '', agenda = [], acted = false, applying = false, draftLine;
  const visited = new Set(), parked = new Map(), route = [];
  const position = $('[data-position]'), back = $('[data-back]');
  let index = -1;
  const topicKey = (id, ts) => JSON.stringify([id, ts || null]);
  const historyKey = 'supercalm.voice.tab.v1';
  let log = [];
  try { log = JSON.parse(sessionStorage.getItem(historyKey) || '[]'); } catch {}
  function record(author, text) {
    if (!text) return;
    // Allow a full 14k Story report plus its spoken introduction.
    log.push({ title: thread.selectedOptions[0]?.textContent, author, text: text.slice(0, 14500), time: Date.now() });
    log = log.slice(-100);
    try { sessionStorage.setItem(historyKey, JSON.stringify(log)); } catch {}
  }
  $('[data-history]').onclick = () => {
    if (capture || handle || media) stopTurn();
    const sheet = node(root, 'dialog', '');
    sheet.className = 'va-history';
    const close = node(sheet, 'button', 'Close');
    close.onclick = () => sheet.close();
    const clear = node(sheet, 'button', 'Clear history');
    clear.onclick = () => { log = []; try { sessionStorage.removeItem(historyKey); } catch {} sheet.close(); };
    node(sheet, 'small', 'Last 100 messages in this tab · no audio saved');
    for (const entry of [...log].reverse()) {
      node(sheet, 'b', entry.author + ' · ' + entry.title);
      node(sheet, 'p', entry.text);
    }
    sheet.onclose = () => sheet.remove();
    sheet.showModal();
  };
  const start = $('[data-start]'), stop = $('[data-stop]'), send = $('form button'), now = $('[data-now]');
  const metrics = root.querySelectorAll('.va-metrics b');
  const { signal } = controller;
  const details = voiceDetails(root, signal);
  let session, revision = 0, step = 0, capture, handle, commit, handsFree = false, busy = false;
  let micBusy = false;
  let currentMessage, retry, media, pausedVoice, lastSpoken = '', selected = focusSessionId, historical = reportTs;
  const phase = (state, title, detail = '') => {
    root.dataset.phase = state;
    $('h2').textContent = title;
    $('[data-status]').textContent = detail;
    $('.va-level i').style.transform = 'scaleX(0)';
  };
  const showBusyMic = () => phase('error', 'Voice input busy', 'Try again and repeat your question, or type it here.');
  const ready = () => {
    if (micBusy) return showBusyMic();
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
    nextTopic.disabled = back.disabled = busy;
    $('[data-prompt]').hidden = !selected || acted || !!pending;
    $('[data-dismiss]').hidden = !session?.current?.reportId || acted || !!pending;
    $('.va-tools').hidden = !selected || acted || !!pending;
    $('[data-prompt]').disabled = $('[data-dismiss]').disabled = busy || !session || working;
    const invalid = pending === 'send' && invalidAgentPrompt(editor.value.trim());
    editor.setCustomValidity(invalid ? 'Describe the work for the agent.' : '');
    $('[data-confirm]').disabled = busy || working || invalid || (pending === 'send' && !editor.value.trim());
    $('[data-cancel]').disabled = applying;
    editor.readOnly = applying || working;
    input.placeholder = pending ? 'Confirm, cancel or keep discussing…' : 'Or type a question…';
    start.hidden = busy || (listening && !working) || (session && !session.streamInput);
    start.textContent = working ? 'Interrupt' : !session ? 'Reconnect' : micBusy ? 'Retry mic' : 'Unmute mic';
    stop.hidden = !listening && !working && !media;
    stop.textContent = listening && !working ? 'Mute mic' : 'Stop';
    now.hidden = !commit || working || !currentMessage?.textContent || currentMessage.parentNode.dataset.author !== 'You';
    send.disabled = busy || !session || listening || working || !input.value.trim();
    $('[data-sample]').disabled = busy || !session || working;
    $('[data-clear]').disabled = busy;
    if (retry) retry.disabled = busy || working || !session;
  };
  const follow = () => { feed.scrollTop = feed.scrollHeight; };
  function message(author, text) {
    empty.hidden = true;
    if (feed.children.length > 80) feed.children[1].remove();
    record(author, text);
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
    if (!data.threads || !data.sources?.length) return;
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
  function showArtifacts(line, files) {
    if (!files?.length || !selected || !line.isConnected) return;
    feed.querySelector('.va-files')?.remove();
    const strip = node(line.parentNode, 'div', '');
    strip.className = 'va-files';
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', 'Report files');
    const slides = [];
    for (const { kind, path } of files) {
      const card = node(strip, 'div', '');
      if (kind === 'image' || kind === 'video') {
        card.hidden = slides.length > 0;
        card.dataset.slide = kind;
        slides.push(card);
      }
      const base = 'api/session/' + encodeURIComponent(selected) + '/file?path=' + encodeURIComponent(path) + '&';
      const name = path.split('/').pop();
      const link = node(card, 'a', '');
      link.href = base + 'open=1'; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.title = name;
      const preview = node(link, 'span', '');
      if (kind === 'image') {
        const img = node(preview, 'img', '');
        img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; img.fetchPriority = 'low';
        img.onerror = () => { preview.textContent = 'Preview unavailable'; };
        // The raw route serves SVG as text. Use the authorized rendered preview.
        img.src = /\.svg$/i.test(path) ? link.href : base + 'raw=1';
      } else if (kind === 'audio' || kind === 'video') {
        preview.remove();
        const player = document.createElement(kind);
        card.prepend(player);
        player.controls = true; player.playsInline = true; player.preload = 'none';
        if (kind === 'video') player.poster = placeholder(film);

        player.setAttribute('aria-label', name);
        player.onplay = () => {
          if (signal.aborted || busy || document.hidden || !card.isConnected) { player.pause(); return; }
          if (player.paused || media === player) return;
          if (media) media.pause();
          // Keep the stream and its queued speech intact while a clip plays.
          if (handle && root.dataset.phase === 'speaking') {
            endCapture();
            handle.mediaPaused = true;
            pausedVoice = handle.preparedPlayer || voiceAudioContext();
            pausedVoice.suspend().catch(() => { if (media === player) player.pause(); });
          } else if (!pausedVoice) {
            const resume = handsFree;
            halt(); handsFree = resume;
          }
          media = player;
          phase('media', 'Playing ' + kind, 'Microphone paused'); controls();
        };
        player.onpause = player.onended = () => {
          if (media !== player || !player.paused) return;
          media = null;
          if (pausedVoice) {
            const active = handle;
            pausedVoice.resume().then(() => {
              if (active && !pausedVoice) active.mediaPaused = false;
            }).catch(() => { if (active && handle === active) stopTurn(); });
            pausedVoice = null;
            if (handle) { speaking(); return; }
          }
          ready(); controls();
          if (handsFree) void listen();
        };
        player.onerror = () => {
          player.pause(); player.replaceWith(preview); preview.textContent = 'Preview unavailable';
        };
        player.src = base + 'raw=1';
      } else preview.remove();
      node(link, 'span', name);
    }
    mediaPager(strip, slides.length, 0, index => slides.forEach((slide, i) => {
      if (i !== index) slide.querySelector('video')?.pause();
      slide.hidden = i !== index;
    }));
  }
  function endCapture() {
    capture?.abort(); capture = null; commit = null;
  }
  function speaking() {
    phase('speaking', 'Speaking', handsFree ? 'Speak to interrupt' : 'Microphone paused');
    if (handsFree) void listen();
    controls();
  }
  function halt() {
    micBusy = false;
    step++; handsFree = false;
    media?.pause(); media = null;
    endCapture();
    details.finish();
    // Opening History, switching topics and tapping Stop all halt playback.
    // Prepared recordings already saved their text when the card appeared.
    if (handle && !handle.preparedPlayer && currentMessage?.parentNode.dataset.author === 'Omni')
      record('Omni (stopped)', currentMessage.textContent);
    handle?.stop(); handle = null;
    pausedVoice?.resume().catch(() => {}); pausedVoice = null;
    if (currentMessage) {
      if (currentMessage.textContent || currentMessage.parentNode.querySelector('.va-files')) node(currentMessage.parentNode, 'small', 'Stopped');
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
    endCapture();
    handsFree = false;
    phase('error', 'Paused', error?.name === 'NotAllowedError' ? 'Microphone access is off. You can type instead.' : String(error.message || error).slice(0, 170));
    if (action) {
      retry?.remove();
      retry = node(feed, 'button', 'Retry this question');
      retry.onclick = () => { const resume = handsFree; unlockAudio(); halt(); handsFree = resume; action(); };
      follow();
    }
    controls();
  }
  function progress() {
    back.hidden = index < 1;
    const more = agenda.filter(item => !visited.has(item.sessionId) && item.sessionId !== selected).length;
    const total = route.length + more;
    position.hidden = total < 2;
    position.textContent = (index + 1) + ' / ' + total;
    nextTopic.hidden = index + 1 >= total;
  }
  async function switchTopic(id, ts, resume, at = -1) {
    const previous = topicKey(selected, historical);
    halt();
    if (session) {
      const parkedCall = api('park', { voiceId: session.voiceId }).catch(() => {});
      parked.set(previous, { session, acted, pending, draftLine, edit: editor.value, input: input.value,
        lines: [...feed.children].filter(el => el !== empty && el !== retry), parkedCall });
      session = null; pending = ''; draftLine = null;
    }
    selected = id; historical = ts;
    if (![...thread.options].some(o => o.value === id)) thread.append(new Option(id, id));
    thread.value = id;
    if (at < 0) {
      route.splice(index + 1);
      index = route.push({ id, ts }) - 1;
    } else index = at;
    const key = topicKey(id, ts), saved = parked.get(key);
    if (!saved) return reset(!!selected, resume);
    parked.delete(key);
    revision++; details.reset();
    busy = true; controls();
    await saved.parkedCall;
    if (signal.aborted) { api('stop', { voiceId: saved.session.voiceId }).catch(() => {}); return; }
    session = saved.session; acted = saved.acted;
    retry = null; lastSpoken = '';
    dismissCard();
    feed.replaceChildren(empty, ...saved.lines); empty.hidden = !!saved.lines.length;
    input.value = saved.input;
    draftLine = saved.draftLine;
    if (saved.pending) showCard(saved.pending, saved.edit);
    $('[data-priority]').textContent = historical ? 'Story report' : session.priority || (selected ? 'Project' : 'General');
    for (const metric of metrics) metric.textContent = '—';
    busy = false; progress(); ready(); controls(); follow();
    handsFree = resume && session.streamInput && !document.hidden && !input.value;
    if (handsFree) {
      const title = thread.selectedOptions[0].textContent;
      if (await speakCue(title)) void resumeListening();
    }
  }
  async function reset(opening = false, resume = handsFree, prepared) {
    const token = ++revision;
    halt(); release(); lastSpoken = ''; acted = false;
    details.reset();
    dismissCard();
    $('[data-priority]').textContent = selected ? 'Project' : 'General';
    progress();
    feed.replaceChildren(empty); empty.hidden = false; retry = null;
    input.value = ''; input.style.height = '';
    for (const metric of metrics) metric.textContent = '—';
    busy = true; controls();
    phase('loading', 'Connecting…');
    try {
      const next = await api('start', { source: 'project-assistant', focusSessionId: selected, reportTs: historical,
        preparationId: prepared?.preparationId }, signal);
      if (signal.aborted || revision !== token) { api('stop', { voiceId: next.voiceId }).catch(() => {}); return; }
      if (!next.confirmationRequired || !next.voiceId) throw Error('Refresh to use the new assistant.');
      session = next;
      if (selected) visited.add(selected);
      if (next.priority) $('[data-priority]').textContent = next.priority;
      if (historical) $('[data-priority]').textContent = 'Story report';
      busy = false;
      ready(); controls();
      if (!next.streamInput) phase('idle', 'Type to talk', 'Streaming microphone input is unavailable.');
      handsFree = resume && next.streamInput && !document.hidden && !input.value;
      if (prepared) void playUpdate(prepared);
      else if (opening) void ask('', true);
      else if (handsFree) void listen();
    } catch (error) {
      if (signal.aborted || revision !== token) return;
      busy = false; failure(error);
      start.textContent = 'Reconnect'; start.hidden = false;
    }
  }
  async function playUpdate(prepared) {
    const text = session.say;
    if (!text || !prepared.audioBlob || session.preparationId !== prepared.preparationId) {
      failure(Error('The update changed. Reopen the current report.'));
      return;
    }
    const token = ++step, playback = handle = newPlayback();
    const line = currentMessage = message('Omni', text);
    lastSpoken = text;
    playback.generationDone = true;
    showArtifacts(line, session.artifacts);
    let offset = 0;
    details.connected('Prepared audio');
    speaking();
    try {
      await speakSmart(text, playback, {
        preparedAudio: prepared.audioBlob, preparedNative: prepared.nativeSpeech, preparedSegments: prepared.segments,
        onSegment({ text: phrase, total }) {
          if (signal.aborted || token !== step || total < 2) return;
          const range = speechTextRange(text, phrase, offset);
          if (!range) return;
          offset = range.end;
          const mark = document.createElement('mark');
          mark.textContent = text.slice(range.start, offset);
          line.replaceChildren(text.slice(0, range.start), mark, text.slice(offset));
        },
      });
    } catch (error) {
      if (step === token && !signal.aborted) failure(error);
    } finally {
      line.textContent = text;
      if (step === token && !signal.aborted) {
        playback.stop(); handle = currentMessage = null;
        if (handsFree) void listen();
        else if (root.dataset.phase !== 'error') ready();
        controls();
      }
    }
  }
  function dismissCard() {
    if (draftLine) {
      draftLine.hidden = false;
      draftLine.querySelector('p').textContent = editor.value.trim() || 'Draft cancelled';
      draftLine = null;
    }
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
    controls(); follow();
  }
  async function confirm() {
    if (!pending || !session || busy || handle || $('[data-confirm]').disabled) return;
    const action = pending, resume = handsFree, chinese = /[\p{Script=Han}]/u.test(feed.lastElementChild?.innerText || '');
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
      if (action === 'send') record(title, body.text);
      phase('idle', title, nextTopic.hidden ? 'You can keep discussing this topic.' : 'Ready for the next topic.');
      if (action === 'dismiss') session.current.reportId = null;
    } catch (error) {
      if (signal.aborted) return;
      failure(error);
    } finally { applying = busy = false; controls(); }
    if (acted && !signal.aborted && !document.hidden && resume) {
      const title = $('h2').textContent;
      const cue = chinese ? ({ 'Sent to agent': '已发给当前会话。', 'Queued for agent': '已加入发送队列。', 'Report dismissed': '已移除这条报告。' })[title] : title;
      const notice = $('[data-receipt]');
      notice.textContent = title + ' · ' + thread.selectedOptions[0].textContent;
      handsFree = true;
      if (!await speakCue(cue)) return;
      if (!nextTopic.hidden) { notice.hidden = false; await advance(); }
      else void listen();
    }
  }
  async function advance() {
    if (busy) return;
    const resume = handsFree;
    if (index + 1 < route.length) {
      const next = route[index + 1];
      return switchTopic(next.id, next.ts, resume, index + 1);
    }
    halt();
    busy = true; controls();
    try {
      const data = await api('threads', null, signal);
      if (signal.aborted) return;
      agenda = data.agenda || [];
      const item = agenda.find(item => !visited.has(item.sessionId));
      if (!item) {
        progress();
        handsFree = resume;
        phase('idle', 'Caught up', 'No more recent topics. Skipped reports stay in Needs You.');
        if (handsFree && await speakCue('Caught up. Skipped reports are still available.')) void listen();
        return;
      }
      await switchTopic(item.sessionId, null, resume);
    } catch (error) { if (!signal.aborted) failure(error); }
    finally { busy = false; controls(); }
  }
  async function speakCue(cue) {
    const token = ++step, playback = handle = newPlayback();
    if (capture) capture.previous = lastSpoken;
    lastSpoken = cue; speaking();
    try { await speakSmart(cue, playback, { ttsExtra: { backend: 'spark' } }); }
    catch { /* The action and its receipt remain visible. */ }
    finally { playback.stop(); }
    if (signal.aborted || step !== token) return false;
    handle = null; controls();
    return handsFree && !document.hidden;
  }
  async function resumeListening() {
    if (!handsFree || media || document.hidden || signal.aborted) return;
    if (pending) {
      // A fixed cue never reads a confirmation command back into the microphone.
      const zh = /[\p{Script=Han}]/u.test(feed.querySelector('article[data-author=You]:last-of-type p')?.textContent || lastSpoken);
      const cue = pending === 'send'
        ? (zh ? '这是草稿，还没发。现在提交还是继续修改？' : 'Draft ready. Should I submit or revise?')
        : (zh ? '只从待办移除这条报告，不会停止任务。确定吗？' : 'Remove only this report from Needs You and keep the agent running?');
      if (!await speakCue(cue)) return;
    }
    if (handsFree && !document.hidden) void listen();
  }
  async function acknowledge(line) {
    message('SuperCalm', line);
    ready(); controls();
    if (handsFree && await speakCue(line)) void listen();
  }
  async function cancelReview(zh, replaceWithDismiss = false) {
    const action = pending;
    if (!action) return acknowledge(zh ? '当前没有待确认的操作。' : 'There’s nothing pending to cancel.');
    // Clear the card immediately. No old confirmation or retry can be used
    // while the server invalidates this exact draft and its revision history.
    busy = true;
    retry?.remove(); retry = null;
    draftLine?.remove(); draftLine = null;
    dismissCard();
    try {
      if (action === 'send') {
        const result = await api('discard-draft', { voiceId: session.voiceId, sessionId: selected, requestId: session.actionKey }, signal);
        if (signal.aborted) return;
        session.actionKey = result.actionKey;
      }
    } catch {
      if (!signal.aborted) {
        release();
        failure(Error('Could not verify cancellation. Reconnect to review this session.'));
      }
      return;
    } finally { busy = false; controls(); }
    const line = action === 'send'
      ? (zh ? '已丢弃草稿，没有发送。' : 'Draft discarded. Nothing was sent.')
      : (zh ? '已取消移除，报告仍在待办中。' : 'Dismissal cancelled. The report stays in Needs You.');
    if (!replaceWithDismiss) return acknowledge(line);
    message('SuperCalm', line);
    showCard('dismiss'); phase('idle', 'Confirm dismissal');
    void resumeListening();
  }
  function respond(text, existing) {
    const intent = assistantIntent(text, pending);
    if (!intent) return ask(text, false, existing);
    if (intent === 'incomplete') {
      ready(); controls();
      if (handsFree) void listen();
      return;
    }
    if (!existing) message('You', text);
    const zh = /[\p{Script=Han}]/u.test(text);
    if (intent === 'clarify') {
      if (!pending) return acknowledge(zh ? '当前没有待确认的操作。' : 'There’s no pending action to confirm.');
      message('SuperCalm', zh ? '没有进行更改，请核对当前操作。' : 'Nothing changed. Please review the current action.');
      ready(); controls(); return resumeListening();
    }
    if (intent === 'confirm') return confirm();
    if (intent === 'end') return controller.abort();
    if (intent === 'wait') { ready(); if (handsFree) void listen(); return; }
    if (intent === 'pause') return stopTurn();
    if (intent === 'back') {
      if (index > 0) return back.onclick();
      if (handsFree) void listen();
      return;
    }
    if (intent === 'next') return advance();
    if (intent === 'cancel') return cancelReview(zh);
    if (intent === 'dismiss') {
      if (!session.current?.reportId || acted) return acknowledge(zh ? '没有可移除的报告。' : 'There’s no current report to dismiss.');
      if (pending === 'send') return cancelReview(zh, true);
      showCard('dismiss'); phase('idle', 'Confirm dismissal');
    } else if (intent === 'draft') {
      if (selected && !acted) return ask(text, false, true, true);
      phase('idle', 'Choose an agent session', 'Nothing was sent.');
    }
    void resumeListening();
  }
  async function ask(text, opening = false, existing, draft = false) {
    if (!session || capture || handle || (!text && !opening)) return;
    micBusy = false;
    const token = ++step, began = performance.now();
    const valid = () => !signal.aborted && step === token;
    retry?.remove(); retry = null;
    if (!opening && !existing) message('You', text);
    const edit = pending === 'send' ? editor.value.trim() : '';
    const answer = currentMessage = message('Omni', '');
    for (const metric of metrics) metric.textContent = '—';
    phase('working', draft ? 'Drafting…' : opening ? 'Preparing briefing…' : 'Thinking…');
    const playback = handle = newPlayback();
    details.reset(playback);
    controls();
    let partial, files, reportPreview = session.reportPreview;
    try {
      const result = await speakConversation(playback, { voiceId: session.voiceId, userText: text, opening, draft, edit,
        onStage: data => {
          if (!valid()) return;
          if (data.stage === 'searching') phase('working', 'Searching history…');
          if (data.stage === 'reconnecting_reply') phase('working', 'Reconnecting…', 'The local model is unavailable. Your words are kept.');
          if (data.stage === 'reading_source') phase('working', 'Reading source', 'Local reasoning is unavailable.');
        },
        onContext: data => {
          if (!valid()) return;
          files = data.artifacts;
          reportPreview = data.reportPreview ?? reportPreview;
          if (data.threads) metrics[0].textContent = formatTime(performance.now() - began);
          context(answer, data); phase('working', 'Thinking…');
        },
        onText: delta => {
          if (!valid() || !delta) return;
          const pinned = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 68;
          if (!answer.textContent) metrics[1].textContent = formatTime(performance.now() - began);
          answer.append(document.createTextNode(delta));
          if (pinned && !opening) follow();
        },
        onStarted: () => {
          if (!valid()) return;
          metrics[2].textContent = formatTime(performance.now() - began);
          speaking();
          // Start low-priority previews only after the first audio frame.
          showArtifacts(answer, files); files = null;
        },
        onTransport: name => {
          if (!valid()) return;
          details.connected(name);
          if (!media && root.dataset.phase === 'working' && metrics[2].textContent !== '—')
            speaking();
        },
        onReconnecting: () => {
          if (!valid()) return;
          details.reconnecting();
          if (!media) phase('working', 'Reconnecting…', 'Keeping your place.');
        },
        onPartial: error => { partial = error; },
      });
      if (!valid()) return;
      if (!result) throw partial || Error('Reply interrupted. Your words are preserved.');
      if (opening && answer.textContent.length > result.text.length && answer.textContent.startsWith(result.text))
        throw Error('Incomplete briefing. The text was kept.');
      if (answer.textContent !== result.text) answer.textContent = result.text;
      draft = !result.blocked && (draft || !!result.proposal);
      if (draft && result.model !== 'Manual draft' && invalidAgentPrompt(result.proposal || result.text)) {
        answer.textContent = '';
        throw Error('No agent instruction found. Describe the work to send.');
      }
      record(draft ? 'Draft' : 'Omni', result.proposal || result.text);
      lastSpoken = result.text;
      session.actionKey = result.actionKey;
      if (draft) {
        const manual = result.model === 'Manual draft';
        dismissCard();
        showCard('send', manual ? edit || (text.startsWith('Draft a prompt for the agent from our discussion.') ? '' : text) : result.proposal || result.text);
        if (!manual) { draftLine = answer.parentNode; draftLine.hidden = true; }
        if (manual) { handsFree = false; editor.placeholder = 'Write the instruction to send…'; }
        follow();
      }
      if (result.model === 'Source only') node(answer.parentNode, 'small', 'Source only · local reasoning unavailable');
      $('[data-think]').textContent = result.model || 'Omni';
      $('[data-think]').title = result.model || '';
      currentMessage = null;
      if (!handsFree) endCapture();
      if (result.model === 'Manual draft') phase('idle', 'Manual draft', 'Local reasoning is unavailable. Nothing sent yet.');
      else if (result.model === 'Source only') phase('idle', 'Source only', 'Local reasoning is unavailable. You can still review this report.');
      else if (draft) phase('idle', 'Review prompt', 'Nothing sent yet.');
      else ready();
    } catch (error) {
      if (!valid()) return;
      currentMessage = null;
      const resume = handsFree && opening && session.streamInput;
      if (opening) record('Briefing (interrupted)', answer.textContent || reportPreview);
      if (opening && !answer.textContent) {
        answer.parentNode.querySelector('b').textContent = 'SuperCalm';
        answer.textContent = reportPreview || 'The spoken briefing was interrupted. You can still ask a question or choose another topic.';
      } else if (!answer.textContent && !answer.parentNode.querySelector('details')) answer.parentNode.remove();
      else if (!answer.textContent) node(answer.parentNode, 'small', 'No reply · sources preserved');
      else node(answer.parentNode, 'small', 'Speech interrupted · text preserved');
      failure(error, opening || !answer.textContent ? () => ask(text, opening, true, draft) : null);
      if (opening) retry.textContent = 'Retry briefing';
      if (resume) handsFree = true;
    } finally {
      playback.stop();
      if (valid()) { details.finish(); handle = null; controls(); void resumeListening(); showArtifacts(answer, files); }
    }
  }
  async function listen() {
    if (!session?.streamInput || media || signal.aborted || document.hidden || !handsFree) return;
    if (!handle) phase('listening', 'Listening…', pending ? 'Confirm, revise or cancel.' : 'Pause to finish your thought.');
    // One capture stays open through the end of narration and any confirmation
    // cue. Its lifetime is independent of the generation it may interrupt.
    if (capture) return;
    const ctrl = capture = new AbortController();
    const valid = () => capture === ctrl && !ctrl.signal.aborted && !signal.aborted;
    let draft, interrupted = false, echo = '', heardDuringSpeech = false;
    function interruptPlayback() {
      interrupted = true;
      step++;
      const playback = handle; handle = null;
      playback.stop(); details.finish();
      if (currentMessage) {
        if (!playback.preparedPlayer) record('Omni (interrupted)', currentMessage.textContent);
        node(currentMessage.parentNode, 'small', 'Interrupted');
        currentMessage = null;
      }
      phase('listening', 'Listening…', 'Go ahead.');
      controls();
    }
    async function beforeRecognition() {
      if (!handle || !valid()) return;
      const playback = handle;
      echo = currentMessage?.textContent || lastSpoken;
      heardDuringSpeech = true;
      // Once generation has finished, playback is entirely local. We can
      // inspect actual transcripts for echo before cutting off buffered audio.
      if (playback.generationDone) return;
      // During generation the gateway admits only ONE turn. Cancel precisely
      // this reply and buffer the microphone through cancellation + release.
      interruptPlayback();
      if (playback.cancellation) await Promise.race([playback.cancellation, new Promise(resolve => setTimeout(resolve, 1200))]);
      await new Promise(resolve => setTimeout(resolve, 420));
    }
    const filter = (text, final) => {
      const spoken = handle ? currentMessage?.textContent || lastSpoken : lastSpoken;
      if (handle) {
        echo = spoken;
        heardDuringSpeech = true;
      }
      const reference = echo || spoken;
      if (isPlaybackEcho(text, reference)) return '';
      const direct = extractVoiceInterruption(text, reference);
      // Strip a prefix only when it really is playback. A correction or
      // negation in the owner's own words must survive transcription.
      const prefix = direct && text.slice(0, text.lastIndexOf(direct)).trim();
      const words = prefix && !assistantIntent(text, pending) && isPlaybackEcho(prefix, reference) ? direct : text;
      const intent = assistantIntent(words, pending);
      // Neither a quoted command nor the tail of the preceding narration
      // may confirm a card, including across the switch to a fixed cue.
      if (intent === 'confirm' && (heardDuringSpeech || isPlaybackEcho(text, ctrl.previous))) return '';
      if (handle && !direct && !intent && !final) return '';
      if (!voiceTranscriptDisposition(words, { spoken: reference }).accepted) return '';
      if (handle) interruptPlayback();
      return words;
    };
    controls();
    try {
      const result = await listenOmni({ voiceId: session.voiceId, context: voiceAudioContext(), signal: ctrl.signal,
        idleMs: 60000, beforeRecognition,
        onPartial: text => {
          if (!valid() || !text) return;
          text = filter(text, false);
          if (!text) return;
          draft ||= currentMessage = message('You', '');
          draft.textContent = text; now.hidden = !commit; follow();
          $('[data-status]').textContent = selected && !assistantIntent(text, pending) ? 'Checking project history…' : 'Listening';
        },
        onLevel: rms => { if (valid()) $('.va-level i').style.transform = 'scaleX(' + Math.min(1, rms * 7) + ')'; },
        installCommit: fn => { if (valid()) { commit = fn; controls(); } },
        onConnection: data => { if (valid() && !handle) $('[data-status]').textContent = data.state === 'reconnecting' ? 'Reconnecting…' : 'Listening'; },
      });
      if (!valid()) return;
      const words = result.text && filter(result.text, true);
      if (draft) currentMessage = null;
      capture = null; commit = null;
      if (words && assistantIntent(words, pending) === 'incomplete') {
        draft?.parentNode.remove(); empty.hidden = feed.children.length > 1;
        controls(); void listen(); return;
      }
      if (!words) {
        draft?.parentNode.remove(); empty.hidden = feed.children.length > 1;
        if ((result.text || handle || interrupted) && handsFree && !document.hidden) {
          void listen(); return;
        }
        handsFree = false; phase('idle', 'Mic paused', 'No speech detected for a minute.'); controls(); return;
      }
      draft ||= message('You', '');
      draft.textContent = words;
      record('You', words);
      controls(); void respond(words, draft);
    } catch (error) {
      if (!valid()) return;
      if (error.status === 429) {
        // Admission was denied. Do not replay captured audio or treat a
        // partial transcript as an instruction, even during a confirmation.
        handsFree = false;
        micBusy = true;
        if (draft) {
          if (currentMessage === draft) currentMessage = null;
          if (draft.textContent) node(draft.parentNode, 'small', 'Not sent');
          else draft.parentNode.remove();
        }
        if (handle) phase('speaking', 'Speaking', 'Voice input busy. Retry the mic after this reply.');
        else showBusyMic();
        return;
      }
      if (handle) {
        handsFree = false;
        phase('speaking', 'Speaking', 'Microphone unavailable. Tap Interrupt to retry.');
        return;
      }
      currentMessage = null;
      if (error.finalText) { draft ||= message('You', ''); draft.textContent = error.finalText; }
      if (draft?.textContent) node(draft.parentNode, 'small', 'Not sent');
      else draft?.parentNode.remove();
      if (['NotAllowedError','NotFoundError','NotReadableError'].includes(error.name) || !navigator.mediaDevices?.getUserMedia) {
        handsFree = false;
        phase('idle', 'Type to reply', error.name === 'NotAllowedError' ? 'Microphone access is off.' : 'Microphone unavailable.');
        return;
      }
      failure(error, error.finalText ? () => respond(error.finalText, draft) : null);
    } finally {
      if (valid()) { capture = null; commit = null; controls(); }
    }
  }
  function stopTurn() {
    halt();
    empty.hidden = feed.children.length > 1;
    if (session) phase('idle', 'Mic muted', 'Microphone and playback are off.');
  }
  start.onclick = () => {
    unlockAudio();
    if (!session) return void reset(true, true);
    halt(); lastSpoken = ''; handsFree = true; void listen();
  };
  stop.onclick = stopTurn;
  back.onclick = () => {
    if (busy || index <= 0) return;
    const prior = route[index - 1];
    return switchTopic(prior.id, prior.ts, handsFree, index - 1);
  };
  nextTopic.onclick = () => { unlockAudio(); void advance(); };
  $('[data-confirm]').onclick = confirm;
  $('[data-cancel]').onclick = () => {
    const resume = handsFree;
    halt(); handsFree = resume;
    void cancelReview(/[\p{Script=Han}]/u.test(feed.lastElementChild?.innerText || ''));
  };
  $('[data-visual]').onclick = async () => {
    const id = selected;
    const preview = createPreview('Visual check', { parent: root, signal });
    preview.content.textContent = 'Looking for screenshots…';
    for (let attempt = 0; attempt < 10 && !preview.signal.aborted; attempt++) {
      try {
        const result = await fetch('api/session/' + encodeURIComponent(id) + '/voice-preview' + (attempt ? '' : '?prepare=1'), { signal: preview.signal });
        if (!result.ok) throw Error();
        const manifest = await result.json();
        if (preview.signal.aborted || id !== selected) return preview.close();
        const shots = [...manifest.viewports.map(v => ({ label: v.key, url: v.url + '?t=' + v.ts })), ...manifest.logImages];
        if (shots.length) {
          const img = new Image();
          img.className = 'asset-detail-image';
          preview.content.replaceChildren(img);
          const display = i => {
            img.alt = preview.label.textContent = shots[i].label;
            img.src = shots[i].url;
          };
          display(0);
          mediaPager(preview.surface, shots.length, 0, display);
          return;
        }
        if (!manifest.preparing || attempt === 9) { preview.content.textContent = 'No session screenshots available yet.'; return; }
        await new Promise(resolve => setTimeout(resolve, 1800));
      } catch { preview.content.textContent = 'Could not load session screenshots.'; return; }
    }
  };
  $('[data-dismiss]').onclick = () => {
    const resume = handsFree;
    halt(); showCard('dismiss'); phase('idle', 'Confirm dismissal');
    if (resume) { handsFree = true; void listen(); }
  };
  $('[data-prompt]').onclick = () => {
    const resume = handsFree;
    unlockAudio(); halt(); handsFree = resume;
    void ask('Draft a prompt for the agent from our discussion. Use the language of my last request.', false, true, true);
  };
  function typing() {
    if (capture || handle || media) { halt(); phase('idle', 'Mic muted', 'Type your reply below.'); }
    handsFree = false;
  }
  editor.oninput = () => { typing(); controls(); };
  now.onclick = () => { if (commit) { const sendNow = commit; commit = null; controls(); phase('working', 'Transcribing…'); void sendNow(); } };
  $('[data-close]').onclick = () => controller.abort();
  $('[data-clear]').onclick = () => { $('[data-receipt]').hidden = true; void reset(); };
  $('[data-sample]').onclick = () => { typing(); input.value = 'What did we decide last time?'; controls(); input.focus(); };
  $('form').onsubmit = event => {
    event.preventDefault();
    if (send.disabled) return;
    if (media) halt();
    unlockAudio();
    const text = input.value.trim();
    input.value = ''; input.style.height = '';
    void respond(text);
  };
  input.oninput = () => { typing(); input.style.height = 'auto'; input.style.height = Math.min(100, input.scrollHeight) + 'px'; controls(); };
  input.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing && !e.shiftKey) { e.preventDefault(); $('form').requestSubmit(); }
  };
  thread.onchange = () => {
    $('[data-receipt]').hidden = true;
    void switchTopic(thread.value, null, handsFree);
  };
  root.oncancel = event => { event.preventDefault(); controller.abort(); };
  root.onclick = event => {
    if (event.target !== root) return;
    const r = root.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) controller.abort();
  };
  root.addEventListener('keydown', e => e.stopPropagation());
  document.addEventListener('visibilitychange', () => { if (document.hidden && (capture || handle || media)) stopTurn(); }, { signal });
  window.addEventListener('pagehide', () => controller.abort(), { signal });
  signal.addEventListener('abort', () => { revision++; halt(); release();
    for (const entry of parked.values()) api('stop', { voiceId: entry.session.voiceId }).catch(() => {});
    parked.clear(); root.close(); root.remove(); }, { once: true });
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
    index = route.push({ id: selected, ts: historical }) - 1;
    void reset(true, true, preparedUpdate);
    preparedUpdate = null;
  }).catch(error => {
    if (signal.aborted) return;
    thread.replaceChildren(new Option(selected || 'General · No project', selected || ''));
    failure(error);
  });
}
