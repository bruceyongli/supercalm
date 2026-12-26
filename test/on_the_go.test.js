import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nextOnTheGoAttention, onTheGoAttentionKey } from '../web/on-the-go-state.js';

const report = (id, reportId, activity = reportId) => ({
  id,
  status: 'waiting',
  unread: 1,
  category: 'decision',
  last_activity: Date.now() + activity,
  last_key: { id: reportId },
});

const first = report('s_one', 11);
const second = report('s_two', 21);
assert.equal(onTheGoAttentionKey(first), 's_one:11', 'the durable report id identifies one attention episode');
assert.equal(nextOnTheGoAttention([first, second], new Set())?.id, 's_one', 'the first unseen report is announced');
assert.equal(nextOnTheGoAttention([first, second], new Set(['s_one:11']))?.id, 's_two', 'an announced report is skipped');
assert.equal(nextOnTheGoAttention([first], new Set(['s_one:11'])), null, 'an unchanged report never speaks twice');
assert.equal(nextOnTheGoAttention([{ ...first, last_key: { id: 12 } }], new Set(['s_one:11']))?.id, 's_one',
  'a genuinely new work-status report for the same session speaks again');
assert.equal(
  onTheGoAttentionKey({ ...first, last_key: null, summary: 'Still waiting for the same choice', last_activity: 99 }),
  onTheGoAttentionKey({ ...first, last_key: null, summary: 'Still waiting for the same choice', last_activity: 999 }),
  'heartbeat activity cannot turn one report into repeated interruptions',
);

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const onTheGo = read('web/on-the-go.js');
const voice = read('web/voicemode.js');
const assistant = read('web/voice-assistant.js');
const voiceServer = read('src/voice.js');
const push = read('src/push.js');
const sw = read('web/sw.js');
const dashboard = read('web/views/dashboard.js');
const phone = read('web/phone.js');
const styles = read('web/styles.css');
const player = read('web/tts-player.js');

assert.match(onTheGo, /enablePush\(\{ onTheGo: true, voiceStyle: style \}\)/,
  'Voice updates enables push with this device\'s chosen communication style');
assert.match(onTheGo, /markAnnounced\(currentNeeds\)/, 'one spoken queue pass deduplicates its complete snapshot');
assert.match(onTheGo, /if \(!enabled && !pendingFocus\) markAnnounced\(currentNeeds\)/,
  'a normal launch baselines old work, while an enabled device can discover an unseen report after reload');
assert.match(onTheGo, /document\.hidden/, 'foreground speech never pretends to run from a suspended page');
assert.match(voice, /prepareVoiceMode[\s\S]*getUserMedia/, 'the enable tap primes microphone permission');
assert.match(assistant, /source: 'project-assistant', focusSessionId: selected/, 'the focused on-the-go report reaches the voice start API');
assert.match(voiceServer, /a\.id === focusSessionId/, 'the newly announced project is presented before the older queue');
assert.match(push, /sub\.aios\?\.onTheGo/, 'push delivery honors each device preference');
assert.match(push, /onTheGoUrl: `\.\/\?on-the-go=1&focus=/, 'background notifications deep-link back to focused voice');
assert.match(push, /voiceCallUrl: `\.\/\?voice-call=1&focus=/,
  'call-style notifications open an incoming update instead of beginning audio');
assert.match(push, /voiceAcceptUrl: `\.\/\?voice-call=accept&focus=/,
  'an explicit notification Answer action begins the accepted conversation');
assert.match(sw, /action: 'talk'/, 'supporting browsers expose a Voice Assistant notification action');
assert.match(sw, /action: 'answer'[\s\S]*action: 'later'/,
  'call-style notifications offer Answer and Not now without dismissing Needs You');
assert.match(sw, /silent: false/, 'the background notification asks the OS to use an audible alert');
assert.match(dashboard, /id="dk-on-the-go"/, 'the canonical Needs You dashboard exposes the on-the-go switch');
assert.match(dashboard, /data-voice-update-style="call"[\s\S]*data-voice-update-style="walkie"/,
  'desktop offers both Call and Walkie-talkie update styles');
assert.match(phone, /id="on-the-go-mode"/, 'the phone companion exposes the same on-the-go switch');
assert.match(phone, /data-voice-update-style="call"[\s\S]*data-voice-update-style="walkie"/,
  'phone and PWA offer the same two styles');
assert.match(phone, /observeOnTheGoNeeds\(phoneNeeds\(\)\)/, 'phone SSE/home updates feed the on-the-go coordinator');
assert.match(phone, /setOnTheGoVoiceAdapter[\s\S]*startVoiceMode\(options\)/,
  'iPhone and PWA capture use the shared Voice Assistant, not a second recorder');
assert.match(read('web/omni-input.js'), /noiseSuppression: true/);
assert.match(voice, /openAssistant\(\{ focusSessionId, reportTs, preparedUpdate, controller \}\)/);
assert.doesNotMatch(voice, /buildOverlay|recordUntilSilence|SpeechRecognition|vm-ongo/);
assert.doesNotMatch(phone, /voiceLoop|paintVoiceSegment|phoneVoiceConstraints/);
assert.match(assistant, /listenOmni\([\s\S]*beforeRecognition/);
assert.match(assistant, /voiceTranscriptDisposition\(words/);
assert.match(assistant, /onSegment\([\s\S]*speechTextRange/);
assert.match(assistant, /data-start[\s\S]*'Interrupt'/);
assert.match(assistant, /Sent to agent/);
assert.match(assistant, /feed\.replaceChildren\(empty, \.\.\.saved.lines\)/);
assert.match(assistant, /showArtifacts\(line, session.artifacts\)/);
assert.match(assistant, /preparationId: prepared\?\.preparationId/);
assert.match(player, /seenChunkIds/, 'a repeated streaming chunk cannot replay the report opening');
assert.doesNotMatch(styles, /\.vm-ongo|\.ongo-report|\.voice-update-call/);
assert.match(voiceServer, /isNeedsYouSession/, 'the spoken count uses the same unread and undismissed Needs You rule');
assert.match(voiceServer, /originalRequest/, 'spoken items retain the operator’s original request');
assert.match(voiceServer, /latestReport/, 'spoken items retain the latest curated report');
assert.match(voiceServer, /storyFor\(it\.sessionId, \{ rounds: 4 \}\)/,
  'briefing and follow-up answers use recent session conversation, not only the thin status card');
assert.match(voiceServer, /getContext\(project\.id\)/,
  'follow-up questions can use maintained project knowledge when the owner asks for it');
assert.match(voiceServer, /taskCard\(runtime\.active_task_id\)/,
  'briefing knows the current task contract and verification criteria');
assert.match(voiceServer, /buildVoiceSourcePack[\s\S]*sessions\.resolveSessionFile/,
  'linked report documents reuse the session file viewer authorization boundary');
assert.match(voiceServer, /LINKED REPORT SOURCES/,
  'interactive answers receive the relevant approved source sections');
assert.match(voiceServer, /evidence\.requestContext \|\| it\.originalRequest[\s\S]*evidence\.reportContext \|\| it\.latestReport/,
  'the deadline fallback uses the same full current request and report instead of a thin status card');
assert.doesNotMatch(voice, /cur\.tool\].*join/, 'the UI no longer repeats the provider beside the human work context');
assert.match(voiceServer, /voiceTranscriptDisposition\(rawUserText[\s\S]*normalizeVoiceAddress\(disposition\.text\)/,
  'proactive and manual speech enter the same validated conversation path');
assert.match(voiceServer, /voiceChain\(process.env.AIOS_VOICE_CONVERSATION_CHAIN[\s\S]*SPARK_VOICE_ENTRY[\s\S]*gpt-5\.6-luna[\s\S]*claude-opus-5/,
  'follow-up reasoning uses the Qwen voice lane with provider-diverse fallbacks');
assert.doesNotMatch(voice, /Preparing a clear update/, 'no cold-generation placeholder is shown to an interrupted operator');
assert.doesNotMatch(voiceServer, /ON_THE_GO_SYS/,
  'Voice updates does not maintain a separate lower-quality assistant prompt');
assert.doesNotMatch(voiceServer, /onTheGoImmediateReply/,
  'no transcript bypasses contextual intent reasoning into immediate delivery');
assert.match(voiceServer, /current: currentBeforeTurn/, 'delivery confirmation remains labeled with the session that received it');
for (const content of [onTheGo, dashboard, phone, push, sw]) {
  assert.doesNotMatch(content, /\bRide mode\b/i, 'the bicycle example is not used as the feature name');
}
for (const content of [dashboard, phone, voice]) {
  assert.doesNotMatch(content, />\s*ON THE GO\s*</i, 'the old activity-specific label is no longer user-facing');
}
assert.match(dashboard, /Voice updates/, 'the proactive control is named for what it does');
assert.match(dashboard, /Voice Assistant/, 'the manual and proactive paths share one assistant identity');
assert.match(onTheGo, /declineVoiceUpdate[\s\S]*markAnnounced\(currentNeeds\)/,
  'Not now silences the offered snapshot without changing its Needs You state');
assert.match(read("web/voice-assistant.css"), /\.va-call[\s\S]*safe-area-inset-bottom/,
  'the incoming-call surface fits installed iPhone and iPad PWAs');

console.log('on_the_go.test ok');
