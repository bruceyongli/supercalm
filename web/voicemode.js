import { unlockAudio } from './tts-player.js';

let assistant = null;

export function isVoiceModeActive() { return !!assistant; }
export function stopVoiceMode() { assistant?.abort(); }

// Unlock audio inside the enable tap. Walkie-talkie also checks for
// microphone permission. Call mode waits until the call is accepted.
export async function prepareVoiceMode({ requestMic = true } = {}) {
  unlockAudio();
  if (!requestMic) return { audio: true, mic: null };
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 1 } },
    });
    stream.getTracks().forEach((track) => track.stop());
    return { audio: true, mic: true };
  } catch (error) {
    return { audio: true, mic: false, error: error?.name || error?.message || 'microphone unavailable' };
  }
}

export async function prepareVoiceUpdate({ focusSessionId, reportId } = {}) {
  const ready = await fetch('api/voice/prepare', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ focusSessionId, reportId }), signal: AbortSignal.timeout(90000) });
  if (!ready.ok) throw Error('The voice update is unavailable');
  const prepared = await ready.json();
  const response = await fetch(prepared.audioUrl, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error('The voice update changed before it was ready');
  const audioBlob = await response.blob();
  if (!audioBlob.size) throw Error('The prepared voice update has no audio');
  return { ...prepared, audioBlob };
}

// Manual entry resolves on opening. The update coordinator owns its queue
// until this dialog closes, including while the operator switches topics.
export async function startVoiceMode({ focusSessionId = null, preparedUpdate, reportTs = null, signal } = {}) {
  if (assistant || signal?.aborted) return;
  unlockAudio();
  const controller = assistant = new AbortController();
  const leave = () => controller.abort();
  signal?.addEventListener('abort', leave, { once: true });
  const closed = new Promise(resolve => controller.signal.addEventListener('abort', () => {
    signal?.removeEventListener('abort', leave);
    if (assistant === controller) assistant = null;
    window.dispatchEvent(new CustomEvent('aios:voice-mode-end', { detail: { reason: 'closed' } }));
    resolve();
  }, { once: true }));
  try {
    const { openAssistant } = await import('./voice-assistant.js');
    if (!controller.signal.aborted) openAssistant({ focusSessionId, reportTs, preparedUpdate, controller });
    if (preparedUpdate) await closed;
  } catch (error) {
    leave();
    if (preparedUpdate) throw error;
    console.error('Voice assistant unavailable', error);
  }
}
