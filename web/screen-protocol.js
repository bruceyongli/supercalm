import {directAddress} from './direct-protocol.js';

// Separate from the workspace data channel. One send-only video track, DTLS
// and direct UDP only. No audio, input channel, TURN or trickled candidates.
export function screenDescription(description,type,lan=[]) {
  const sdp=description?.sdp;
  if(description?.type!==type || typeof sdp!=='string' || sdp.length>24000 ||
    /\r(?!\n)|\0/.test(sdp))throw Error('Invalid screen description');
  const lines=sdp.split(/\r?\n/);
  const media=lines.filter(l=>/^m=/i.test(l));
  const direction=lines.filter(l=>/^a=(?:sendrecv|sendonly|recvonly|inactive)$/i.test(l));
  if(media.length!==1 || !/^m=video \d+ UDP\/TLS\/RTP\/SAVPF(?: \d+)+$/.test(media[0]) ||
    direction.length!==1 || direction[0]!==('a='+(type==='offer'?'sendonly':'recvonly')) ||
    !lines.some(l=>/^a=fingerprint:sha-256 (?:[a-f\d]{2}:){31}[a-f\d]{2}$/i.test(l)))
    throw Error('Only one-way screen video is allowed');
  const clean=[];
  for(const line of lines){
    if(/^a=(?:end-of-candidates|remote-candidates:)/i.test(line))continue;
    if(/^c=IN /i.test(line)){clean.push('c=IN IP4 0.0.0.0');continue;}
    if(!/^a=candidate:/i.test(line)){clean.push(line);continue;}
    const fields=line.split(/\s+/);
    if(fields[2]?.toLowerCase()!=='udp' || fields[6]!=='typ' || !['host','srflx'].includes(fields[7]))continue;
    if(directAddress(fields[4]))clean.push(line);
    // For the authenticated host only, advertise its physical LAN address
    // on the offered UDP ports when the browser uses opaque mDNS names.
    else if(type==='offer' && fields[7]==='host' && /^[\w-]+\.local$/i.test(fields[4]))
      for(const ip of lan.filter(directAddress)){fields[4]=ip;clean.push(fields.join(' '));}
  }
  return {type,sdp:clean.join('\r\n')};
}

export async function checkScreenPath(pc) {
  const stats=await pc.getStats();
  const transport=[...stats.values()].find(r=>r.type==='transport' && r.selectedCandidatePairId);
  const pair=stats.get(transport?.selectedCandidatePairId);
  if(pair?.state!=='succeeded')throw Error('No direct video path');
  for(const id of [pair.localCandidateId,pair.remoteCandidateId]){
    const c=stats.get(id);
    // Chromium can hide a local host address or a discovered peer behind
    // mDNS. Check every disclosed IP, including peer-reflexive updates.
    const masked=(!c?.address || c.address.endsWith('.local')) &&
      (c?.candidateType==='prflx' || (id===pair.localCandidateId && c?.candidateType==='host'));
    if(c?.protocol!=='udp' || !['host','srflx','prflx'].includes(c.candidateType) ||
       (!masked && !directAddress(c.address)))throw Error('A direct UDP path is required');
  }
}
