// A seekable Story clip. Keep only this part's received frames, never synthesize
// again for a seek or replay. The shared Omni queue owns decoding and timing.
import { speechEvents, voiceAudioContext } from './tts-player.js';
import { createPcmQueue } from './voice-stream.js';

const clock = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

export async function streamReportPart(text, hints, row, { signal, onStarted, onEnded, onError }) {
  if (signal.aborted) return;
  const context = voiceAudioContext();
  const toggle = row.querySelector('button'), seek = row.querySelector('input'), time = row.querySelector('span');
  const frames = [];
  const cancel = new AbortController();
  let queue, timer, next = 0, base = 0, received = 0, position = 0;
  let paused = false, complete = false, ended = false, started = false, failed = false;
  function stop() {
    clearInterval(timer);
    queue?.stop();
    queue = null;
  }
  function dispose() {
    stop();
    signal.removeEventListener('abort', dispose);
    toggle.onclick = seek.oninput = seek.onchange = null;
    row.hidden = true;
  }
  function fail(error) {
    if (failed || signal.aborted) return;
    failed = true;
    cancel.abort();
    dispose();
    onError(error);
  }
  function draw() {
    const label = ended ? 'Replay' : paused ? 'Play' : 'Pause';
    if (toggle.textContent !== label) toggle.textContent = label;
    seek.max = received;
    seek.value = position;
    const stamp = clock(position) + ' / ' + (complete ? clock(received) : '…');
    if (time.textContent !== stamp) time.textContent = stamp;
  }
  function cursor() {
    return queue && next > base
      ? Math.max(position, frames[next - 1].end - queue.stats().bufferedMs / 1000)
      : position;
  }
  function pump() {
    if (!queue || signal.aborted) return;
    try {
      position = cursor();
      // Leave room below the SDK's 60s scheduling limit on long reports.
      while (next < frames.length && queue.stats().bufferedMs < 55000) {
        const { packet, start } = frames[next];
        let audio = packet.audio;
        if (next === base && position > start) {
          // Seek to the requested whole PCM16 sample inside the first frame.
          audio = btoa(atob(audio).slice(2 * Math.floor((position - start) * packet.sample_rate)));
        }
        queue.push({ ...packet, audio, index: next - base });
        next++;
      }
      if (complete && next === frames.length) queue.seal();
      draw();
    } catch (error) { fail(error); }
  }
  function resume() {
    if (signal.aborted || failed) return;
    if (ended) position = 0;
    paused = ended = false;
    next = base = frames.findIndex(frame => frame.end > position);
    if (base < 0) next = base = frames.length;
    queue = createPcmQueue(context, {
      onStarted() { if (!started) { started = true; onStarted(); } },
      onEmpty() {
        stop();
        ended = true;
        position = received;
        draw();
        if (onEnded()) dispose();
      },
    });
    timer = setInterval(pump, 100);
    pump();
  }
  signal.addEventListener('abort', dispose, { once: true });
  toggle.onclick = () => {
    if (paused || ended) {
      if (context.state === 'running') resume();
      else context.resume().then(() => { if (!queue) resume(); }).catch(fail);
    } else {
      position = cursor();
      stop(); // never suspend the shared microphone / assistant clock
      paused = true;
      draw();
    }
  };
  seek.oninput = () => {
    stop();
    if (ended) paused = true;
    ended = false;
    position = seek.valueAsNumber;
    draw();
  };
  seek.onchange = () => { if (!paused && !queue) resume(); };
  try {
    const transfer = AbortSignal.any([signal, cancel.signal, AbortSignal.timeout(245000)]);
    for await (const { event, data } of speechEvents(text, hints, transfer)) {
      if (signal.aborted || failed) return;
      if (event === 'metadata') continue;
      if (event === 'done' && frames.length && data.frames === frames.length) {
        complete = true;
        draw();
        pump();
        return true;
      }
      if (event !== 'audio' || data.streaming !== 'ming-pcm16' || data.index !== frames.length ||
          data.sample_rate !== 44100 || data.audio.length > 117600) throw Error('Incomplete speech');
      const bytes = atob(data.audio).length;
      if (!bytes || bytes % 2) throw Error('Invalid audio frame');
      const start = received;
      received += bytes / (2 * data.sample_rate);
      frames.push({ packet: data, start, end: received });
      if (frames.length === 1) {
        row.hidden = false;
        if (context.state === 'running') resume();
        else { paused = true; draw(); }
      } else if (queue) pump();
      else draw();
    }
    throw Error('Speech ended before completion');
  } catch (error) {
    if (signal.aborted) return;
    // Only an explicitly configured non-streaming provider gets a file request.
    if (!frames.length && error.status === 409 && !error.noFallback) { dispose(); return false; }
    fail(error);
  }
}
