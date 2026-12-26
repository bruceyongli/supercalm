// Runs only inside the controller's dedicated Chromium context. Its only HTTP
// destination is the same SuperCalm process that accepted the authenticated offer.
import { allowed, cleanDescription, directAddress, gather, newPeer, sendBytes, uploadLimit } from './direct-protocol.js';

async function selectedPair(pc) {
  const stats = await pc.getStats();
  const transport = [...stats.values()].find(row => row.type === 'transport' && row.selectedCandidatePairId);
  const pair = stats.get(transport?.selectedCandidatePairId);
  if (pair?.state !== 'succeeded') throw Error('No selected pair');
  const candidates = [stats.get(pair.localCandidateId), stats.get(pair.remoteCandidateId)];
  for (const c of candidates) {
    // Chromium conceals the IP of a remote peer-reflexive candidate when the
    // client uses mDNS. Its UDP packets arrived on our verified non-VPN socket.
    const maskedRemote = c === candidates[1] && c?.candidateType === 'prflx' && !c.address;
    if (c?.protocol !== 'udp' || !['host', 'prflx', 'srflx'].includes(c.candidateType) || (!maskedRemote && !directAddress(c.address)))
      throw Error('Unverified network path');
  }
  return candidates.map(c => c.candidateType).join(' / ');
}

function serve(channel, release) {
  const ctrl = new AbortController();
  let head, size = 0, running = false;
  const chunks = [];
  const timeout = setTimeout(() => channel.close(), 30000);
  channel.binaryType = 'arraybuffer';
  channel.onclose = () => { clearTimeout(timeout); ctrl.abort(); release(); };
  channel.onerror = () => channel.close();
  channel.onmessage = async ({ data }) => {
    try {
      if (running) throw Error();
      if (!head) {
        if (typeof data !== 'string' || data.length > 9000) throw Error();
        head = JSON.parse(data);
        if (!allowed(head.method, head.path) || !Number.isSafeInteger(head.size) || head.size < 0 || head.size > uploadLimit ||
          typeof head.type !== 'string' || head.type.length > 200 || /[\r\n]/.test(head.type)) throw Error();
        return;
      }
      if (data instanceof ArrayBuffer) {
        size += data.byteLength;
        if (!data.byteLength || data.byteLength > 16384 || size > head.size || chunks.length > 2048) throw Error();
        chunks.push(data);
        return;
      }
      if (data !== 'end' || size !== head.size) throw Error();
      running = true;
      clearTimeout(timeout);
      const response = await fetch(head.path, {
        method: head.method, signal: ctrl.signal, cache: 'no-store', credentials: 'omit', redirect: 'error',
        headers: { ...(head.type ? { 'content-type': head.type } : {}),
          ...(head.method === 'GET' ? {} : { 'x-supercalm-write': crypto.randomUUID() }) },
        body: size ? new Blob(chunks) : undefined,
      });
      chunks.length = 0;
      const headers = [...response.headers].filter(([k]) => /^(?:content-type|retry-after|x-aios-voice-resumable|x-aios-tts-source|x-tts-[\w-]+)$/.test(k));
      channel.send(JSON.stringify({ status: response.status, headers }));
      if (response.body) {
        const reader = response.body.getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          await sendBytes(channel, value);
        }
      }
      channel.send('end');
    } catch { channel.close(); }
  };
}

export async function accept(offer, proof) {
  const pc = newPeer();
  let ready = false, active = 0, control, closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    pc.close();
    window.peerFinished('');
  };
  const startup = setTimeout(close, 20000);
  pc.oniceconnectionstatechange = () => { if (pc.iceConnectionState === 'failed') close(); };
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed'].includes(pc.connectionState)) close();
  };
  pc.ondatachannel = ({ channel }) => {
    if (!control && channel.label === 'control') {
      control = channel;
      control.onclose = close;
      control.onmessage = async ({ data }) => {
        try {
          if (ready ? data !== 'ping' : data !== proof) return close();
          const path = await selectedPair(pc);
          ready = true; clearTimeout(startup);
          control.send(path);
        } catch { close(); }
      };
    } else if (ready && channel.label === 'request' && active < 16) {
      active++;
      serve(channel, () => active--);
    } else channel.close();
  };
  await pc.setRemoteDescription(cleanDescription({ type: 'offer', sdp: offer.sdp }));
  return gather(pc);
}
