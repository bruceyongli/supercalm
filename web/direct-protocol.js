// Both endpoints enforce this list. Only same-origin workspace and speech traffic
// can use the connection. Never accept caller-supplied origins or arbitrary headers.
const sessionRead = /^session\/s_[\w-]+(?:\/(?:story(?:\/updates)?|stream|log|timeline|usage|files|input-receipt\/[\w-]+))?$/;
const sessionWrite = /^session\/s_[\w-]+\/(?:input|type|typing|key|answers|resize|voice-report|brief|upload)$/;
const voiceRead = /^voice\/(?:state|profile|dictation|threads|prepared\/[\w-]+\/audio|input\/sessions\/[\w-]+\/events)$/;
const voiceWrite = /^voice\/(?:prepare|start|turn|action|converse|conversation\/(?:progress|cancel)|dismiss|continue|stop|keepalive|input\/sessions(?:\/[\w-]+\/(?:audio|commit))?)$/;
export const uploadLimit = 16 * 1024 * 1024;
export function allowed(method, path) {
  if (typeof path !== 'string' || path.length > 8192 || !path.startsWith('/aios/api/') || /[#\\\s\x00-\x1f]/.test(path)) return false;
  const route = path.slice('/aios/api/'.length).split('?')[0];
  if (method === 'GET') return sessionRead.test(route) || voiceRead.test(route) ||
    ['events', 'version', 'state', 'projects', 'phone/home', 'tts/health', 'spark/health'].includes(route);
  if (method === 'POST') return sessionWrite.test(route) || voiceWrite.test(route) ||
    ['messages/read', 'tts', 'tts/stream', 'transcribe'].includes(route);
  return method === 'DELETE' && /^voice\/input\/sessions\/[\w-]+$/.test(route);
}

// STUN discovers a public mapping only. Never supply TURN credentials or accept
// a relay, VPN or TCP candidate, even if it is the only working network.
export function newPeer() {
  return new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
}
export function directAddress(ip) {
  return typeof ip === 'string' && (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) || /^[\da-f]+:[\da-f:]+$/i.test(ip))
    && !/^(?:0\.|127\.|169\.254\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|fd7a:115c:a1e0:|fe[89ab][\da-f]:|0+:|ff[\da-f]{2}:)/i.test(ip);
}
export function cleanDescription({ type, sdp }) {
  if (typeof sdp !== 'string' || sdp.length > 24000 || !/^a=fingerprint:sha-256 (?:[\da-f]{2}:){31}[\da-f]{2}\r?$/im.test(sdp)
    || !/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel\r?$/m.test(sdp) || sdp.match(/^m=/gm)?.length !== 1)
    throw Error('Expected a data-only offer');
  const lines = sdp.split(/\r?\n/).filter(line => {
    if (/^a=(?:end-of-candidates|remote-candidates:)/i.test(line)) return false;
    if (!/^a=candidate:/i.test(line)) return true;
    const fields = line.split(/\s+/);
    return fields[2]?.toLowerCase() === 'udp' && directAddress(fields[4]) && ['host', 'srflx'].includes(fields[7]);
  });
  // ICE can discover a peer-reflexive client when host addresses are mDNS masked.
  return { type, sdp: lines.map(line => /^c=IN /.test(line) ? 'c=IN IP4 0.0.0.0' : line).join('\r\n') };
}
export async function gatherDescription(pc) {
  await pc.setLocalDescription();
  if (pc.iceGatheringState !== 'complete') await new Promise(resolve => {
    const finish = () => { clearTimeout(timer); pc.onicegatheringstatechange = null; resolve(); };
    const timer = setTimeout(finish, 1500);
    pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') finish(); };
  });
  return pc.localDescription;
}
export async function gather(pc) {
  return cleanDescription(await gatherDescription(pc));
}
export async function sendBytes(channel, bytes) {
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    while (channel.bufferedAmount > 256 * 1024) {
      if (channel.readyState !== 'open') throw Error('Channel closed');
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    channel.send(bytes.subarray(offset, offset + 16384));
  }
}
