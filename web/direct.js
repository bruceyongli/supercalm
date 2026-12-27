import { allowed, gather, newPeer, sendBytes, uploadLimit } from './direct-protocol.js';

function exchange(link, request, path) {
  return new Promise((resolve, reject) => {
    const channel = link.pc.createDataChannel('request');
    channel.binaryType = 'arraybuffer';
    let stream, ended = false, submitted = false;
    const timeout = setTimeout(() => fail(Error('Direct channel timeout')), 8000);
    const close = () => {
      ended = true;
      clearTimeout(timeout);
      request.signal.removeEventListener('abort', abort);
      link.signal.removeEventListener('abort', lost);
      channel.close();
    };
    const fail = error => {
      if (ended) return;
      close();
      if (stream) stream.error(error);
      else if (request.signal.aborted) reject(error);
      else reject(Object.assign(new TypeError('Direct request failed', { cause: error }), { submitted }));
    };
    const abort = () => fail(request.signal.reason || new DOMException('Aborted', 'AbortError'));
    const lost = () => fail(Error('Direct connection lost'));
    channel.onerror = channel.onclose = lost;
    link.signal.addEventListener('abort', lost, { once: true });
    request.signal.addEventListener('abort', abort, { once: true });
    if (request.signal.aborted) return abort();
    channel.onopen = async () => {
      clearTimeout(timeout);
      try {
        const bytes = new Uint8Array(await request.arrayBuffer());
        if (bytes.length > uploadLimit) return fail(Error('Use HTTPS for large uploads'));
        channel.send(JSON.stringify({ method: request.method, path, type: request.headers.get('content-type') || '', size: bytes.length }));
        await sendBytes(channel, bytes);
        channel.send('end');
        submitted = true;
      } catch (error) { fail(error); }
    };
    channel.onmessage = ({ data }) => {
      if (ended) return;
      try {
        if (!stream) {
          const options = JSON.parse(data);
          const body = new ReadableStream({ start(c) { stream = c; }, cancel: close });
          const response = new Response([204, 205, 304].includes(options.status) ? null : body, options);
          // Mark the actual response. A workspace can finish negotiating a
          // different connection while this particular stream is still open.
          response.headers.set('x-supercalm-transport', 'webrtc');
          resolve(response);
        } else if (data === 'end') { stream.close(); close(); }
        else stream.enqueue(new Uint8Array(data));
      } catch (error) { fail(error); }
    };
  });
}

// Keep listeners while switching existing Story, terminal and dashboard streams.
// These feeds send a fresh snapshot / update on every open.
function workspaceEvents(Native, changes) {
  return class extends EventTarget {
    constructor(url, options) {
      super();
      const dest = new URL(url, document.baseURI);
      if (dest.origin !== location.origin || !allowed('GET', dest.pathname + dest.search)) return new Native(url, options);
      this.url = dest.href;
      this.restart = () => { this.stop(); this.read(); };
      changes.addEventListener('change', this.restart);
      this.read();
    }
    stop() { clearTimeout(this.retry); this.ctrl?.abort(); }
    close() {
      changes.removeEventListener('change', this.restart);
      this.stop(); this.readyState = 2;
    }
    emit(event) { this.dispatchEvent(event); this['on' + event.type]?.(event); }
    async read() {
      this.readyState = 0;
      this.ctrl = new AbortController();
      const { signal } = this.ctrl;
      try {
        const response = await fetch(this.url, { cache: 'no-store', signal });
        if (!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream')) throw Error();
        if (signal.aborted) return;
        this.readyState = 1;
        this.emit(new Event('open'));
        const reader = response.body.getReader(), decoder = new TextDecoder();
        let text = '';
        while (!signal.aborted) {
          const { value, done } = await reader.read();
          if (done || signal.aborted) break;
          text += decoder.decode(value, { stream: true }).replace(/\r/g, '');
          let end;
          while (!signal.aborted && (end = text.indexOf('\n\n')) !== -1) {
            const lines = text.slice(0, end).split('\n');
            text = text.slice(end + 2);
            const type = lines.find(line => line.startsWith('event:'))?.slice(6).trim() || 'message';
            const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, ''));
            if (data.length) this.emit(new MessageEvent(type, { data: data.join('\n'), origin: location.origin }));
          }
          if (text.length > 8 * 1024 * 1024) { await reader.cancel(); break; }
        }
      } catch { /* same reconnect semantics as the existing EventSource feeds */ }
      if (signal.aborted) return;
      this.readyState = 0;
      this.retry = setTimeout(() => this.read(), 2000);
      this.emit(new Event('error'));
    }
  };
}

export function connectWorkspace() {
  const https = window.fetch.bind(window);
  const changes = new EventTarget();
  let link, current, retry, failures = 0, paused = false;
  window.supercalmDirectRtt = async () => {
    const active = link;
    if (!active || active.signal.aborted) return null;
    const stats = await active.pc.getStats();
    if (active !== link || active.signal.aborted) return null;
    const transport = [...stats.values()].find(row => row.type === 'transport' && row.selectedCandidatePairId);
    const pair = stats.get(transport?.selectedCandidatePairId);
    return pair?.state === 'succeeded' && Number.isFinite(pair.currentRoundTripTime)
      ? pair.currentRoundTripTime * 1000 : null;
  };
  const status = message => {
    window.supercalmTransport = message;
    window.dispatchEvent(new Event('supercalm-transport'));
  };
  const select = next => {
    link = next;
    changes.dispatchEvent(new Event('change'));
  };
  window.fetch = async (input, init) => {
    const active = link;
    if (!active || active.signal.aborted) return https(input, init);
    const url = new URL(input instanceof Request ? input.url : input, document.baseURI);
    const path = url.pathname + url.search;
    const method = (init?.method || input?.method || 'GET').toUpperCase();
    if (url.origin !== location.origin || !allowed(method, path) || init?.body instanceof ReadableStream
      || init?.body?.size > uploadLimit || init?.body?.byteLength > uploadLimit || init?.body?.length > uploadLimit)
      return https(input, init);
    const request = new Request(input, init);
    if ([...request.headers.keys()].some(key => !['accept', 'content-type', 'cache-control'].includes(key))) return https(request);
    try { return await exchange(active, request.clone(), path); }
    catch (error) {
      // After the final upload packet a write may have committed even if its ACK
      // was lost. The existing receipt / request-id logic owns recovery.
      if (request.signal.aborted || (method !== 'GET' && error.submitted !== false)) throw error;
      return https(request);
    }
  };
  window.EventSource = workspaceEvents(window.EventSource, changes);
  // Warm the immutable voice modules while the bootstrap origin is reachable.
  // This neither requests microphone permission nor creates an AudioContext.
  if (location.protocol === 'https:') {
    Promise.allSettled([import('./voicemode.js'), import('./voice-network.js'), import('./voice-stream.js'),
      import('./report-player.js'), import('./omni-input.js'), import('./dictation.js'), import('./voice-assistant.js'), https(new URL('./voice-assistant.css', import.meta.url)),
      https(new URL('./vendor/omni/capture-worklet.js', import.meta.url))]);
  }
  async function start() {
    if (paused || current || document.hidden) return;
    clearTimeout(retry);
    status('Connecting WebRTC · using HTTPS');
    const ctrl = new AbortController();
    let pc, heartbeat, disconnected, last = Date.now(), phase = 'WebRTC setup failed';
    const udpIssue = () => link ? 'UDP connection lost' : phase;
    const close = (reason = 'direct path unavailable') => {
      if (ctrl.signal.aborted) return;
      clearTimeout(deadline); clearInterval(heartbeat); clearTimeout(disconnected);
      ctrl.abort(); pc?.close(); current = null;
      if (link) select(null);
      status('HTTPS fallback · ' + reason);
      if (!paused && !document.hidden) {
        const delay = Math.min(60000, 3000 * 2 ** Math.min(failures++, 5));
        retry = setTimeout(start, delay);
      }
    };
    const deadline = setTimeout(() => close(phase), 16000);
    current = close;
    try {
      pc = newPeer();
      const control = pc.createDataChannel('control');
      control.onclose = () => close(udpIssue());
      pc.onconnectionstatechange = () => {
        clearTimeout(disconnected);
        if (pc.connectionState === 'disconnected') {
          // A brief Wi-Fi handoff can recover on the same authenticated pair.
          disconnected = setTimeout(() => close(udpIssue()), 3000);
        } else if (['failed', 'closed'].includes(pc.connectionState)) close(udpIssue());
      };
      const offer = await gather(pc);
      phase = 'Signaling unavailable';
      const response = await https('/aios/api/direct/offer', {
        method: 'POST', headers: { 'content-type': 'application/json', 'X-AIOS-Pairing': '1', 'X-Supercalm-Direct': '1' },
        body: JSON.stringify(offer), signal: ctrl.signal, redirect: 'error', cache: 'no-store',
      });
      if (!response.ok) return close('setup ' + response.status);
      const { proof, answer } = await response.json();
      // Do not publish addresses. Only distinguish discovery from a failed
      // connectivity check. A LAN path can work without a public mapping.
      phase = / typ srflx\b/.test(answer.sdp) ? 'UDP connection failed' : 'No public UDP mapping on host';
      control.onopen = () => { phase = 'Direct path verification failed'; control.send(proof); };
      control.onmessage = ({ data }) => {
        if (ctrl.signal.aborted) return;
        last = Date.now();
        if (link) return;
        clearTimeout(deadline);
        failures = 0;
        select({ pc, signal: ctrl.signal });
        status('WebRTC direct · UDP · ' + data);
        heartbeat = setInterval(() => {
          if (Date.now() - last > 25000 || control.readyState !== 'open') close('No direct heartbeat');
          else control.send('ping');
        }, 8000);
      };
      await pc.setRemoteDescription(answer);
    } catch { close(phase); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) start(); });
  window.addEventListener('pagehide', () => { paused = true; clearTimeout(retry); current?.(); });
  window.addEventListener('pageshow', () => { paused = false; start(); });
  window.addEventListener('online', start);
  window.addEventListener('supercalm-reconnect', start);
  start();
}

if (location.protocol === 'https:' && location.hostname.endsWith('.ts.net') && window.RTCPeerConnection) connectWorkspace();
