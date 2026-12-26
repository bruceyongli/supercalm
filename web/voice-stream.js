// Thin UI adapter over Omni's UNMODIFIED paired output package. No local PCM
// decoder, buffer policy, segmentation, pitch/speed or silence corrections.
import { OmniAudioPlayer, decodeSpeechPCM } from './vendor/omni/omni-speech.mjs';

export function nativePcmSamples(encoded) {
  return decodeSpeechPCM(encoded, { createBuffer(_channels, length) {
    const samples = new Float32Array(length);
    return { getChannelData: () => samples };
  } }).getChannelData(0);
}

export function createPcmQueue(context, { voice, onSegment, onStarted, onEmpty, isPaused } = {}) {
  let player, base = 0, stopped = false, sealed = false;
  let start = 0, gaps = 0, longestMs = 0;
  const seen = new Set(), markers = new Set();
  const announce = marker => {
    if (stopped || marker.announced) return;
    // Reading highlights follow the audio clock, including iOS suspension.
    if (context.state !== 'running' || context.currentTime < marker.when) {
      marker.timer = setTimeout(() => announce(marker), 30); return;
    }
    marker.announced = true; markers.delete(marker); onStarted?.();
    if (marker.data.text) onSegment?.({ text: marker.data.text,
      index: marker.data.segmentIndex ?? marker.data.phrase_index ?? marker.data.index });
  };
  const queue = {
    // Read the SDK's audio clock without changing its scheduling policy.
    // Neither initial lookahead nor time spent listening to a clip is audio.
    stats() {
      const now = context.currentTime, until = player?.until || 0;
      const paused = !!isPaused?.() || context.state !== 'running';
      return { gaps, longestMs, paused,
        bufferedMs: stopped ? 0 : Math.round(Math.max(0, until - Math.max(start, now)) * 1000),
        waiting: !stopped && !sealed && !paused && !!until && now - until >= .08 };
    },
    async write(data) {
      if (seen.has(data.index)) return;
      if (data.pageStart && player) {
        await player.drained();
        player = null; base = data.index;
      }
      // Omni rejects enqueue on a suspended audio clock. Keep the next frame
      // in order while the listener plays a report clip.
      while (!stopped && (isPaused?.() || (player && player.until - context.currentTime > 55)))
        await new Promise(resolve => setTimeout(resolve, 100));
      if (!stopped) queue.push(data);
    },
    push(data) {
      if (stopped || sealed) throw new Error('Speech queue is closed');
      if (seen.has(data.index)) return; // a resumed journal must not replay heard audio
      player ||= new OmniAudioPlayer(context, data.streaming === 'ming-pcm16' ? {} : { voice: !voice || voice === 'auto' ? data.voice : voice });
      const previous = player.until;
      const when = player.enqueue(base ? { ...data, index: data.index - base } : data);
      if (!previous || when > previous) start = when;
      // Count a gap only when another frame follows. The natural end of
      // speech, page boundaries and duplicate replay packets do not count.
      if (previous && when - previous >= .08) {
        gaps++;
        longestMs = Math.max(longestMs, Math.round((when - previous) * 1000));
      }
      seen.add(data.index);
      const marker = { data, when, announced: false }; markers.add(marker);
      marker.timer = setTimeout(() => announce(marker), Math.max(0, (when - context.currentTime) * 1000));
    },
    seal() {
      if (sealed || stopped) return;
      sealed = true;
      (player?.drained() || Promise.resolve()).then(() => {
        if (stopped) return;
        for (const marker of markers) { clearTimeout(marker.timer); announce(marker); }
        onEmpty?.();
      });
    },
    setRate() {}, // native playback is fixed at 1x by Omni
    drained() { return player?.drained() || Promise.resolve(); },
    stop() {
      stopped = true; player?.stop();
      for (const marker of markers) clearTimeout(marker.timer);
      markers.clear();
    },
  };
  queue.enqueue = queue.push;
  return queue;
}
