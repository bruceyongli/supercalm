import { startSpeechTake, wireMic } from '../web/common.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sessionViewportLayout } from '../web/session-viewport.js';

assert.deepEqual(
  sessionViewportLayout({
    visualHeight: 480,
    offsetTop: 394,
    baselineHeight: 874,
    inputFocused: true,
  }),
  { keyboardOpen: true, height: 480, top: 394, left: 0 },
  'the keyboard-open shell follows the panned visual viewport',
);

assert.equal(
  sessionViewportLayout({
    visualHeight: 480,
    offsetTop: 394,
    baselineHeight: 874,
    inputFocused: false,
  }).keyboardOpen,
  false,
  'blur releases a stale keyboard-sized viewport instead of leaving a short page',
);

assert.equal(
  sessionViewportLayout({
    visualHeight: 810,
    baselineHeight: 874,
    inputFocused: true,
  }).keyboardOpen,
  false,
  'a small browser-toolbar height change is not mistaken for the keyboard',
);

const session = readFileSync(new URL('../web/session-composer.js', import.meta.url), 'utf8');
{
  const file='session.js';
  const source=readFileSync(new URL('../web/'+file,import.meta.url),'utf8');
  assert.match(source, /mountComposer\(\{/);
  assert.match(source, /\$\{composerMarkup\}/);
  assert.doesNotMatch(source, /id="message-box"/);
}
const canvas = readFileSync(new URL('../web/canvas-workspace.js',import.meta.url),'utf8');
assert.doesNotMatch(canvas,/mountComposer|id="message-box"|session-actions-menu/);
const styles = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
assert.match(session, /installSessionViewportSync\(\{/);
assert.doesNotMatch(session, /shell\.style\.height = Math\.round\(vv\.height\)/,
  'the stale height-only iOS workaround is removed');
assert.match(styles, /\.message-box textarea \{[^}]*font-size: 16px/s,
  'the phone composer prevents iOS input auto-zoom');
assert.match(styles, /\.message-box textarea \{[^}]*max-height: min\(22dvh, 180px\)[^}]*overflow-y: auto/s,
  'long phone replies scroll inside a bounded editor instead of burying Send');
assert.match(session, /function replyHeightCap\(\)[\s\S]*viewportHeight \* 0\.22[\s\S]*Math\.min\(desired, cap\)/,
  'the live auto-grow path caps the reply against the visible viewport');
assert.match(styles, /grid-template-columns: 40px minmax\(0, 1fr\) 40px 40px/,
  'the phone composer keeps attach, one settings summary, mic, and send on one compact row');
assert.doesNotMatch(styles, /agent-dock-rail/,
  'no bottom/side workspace dock exists to double the keyboard-open bottom bar — the agent menu is a header strip');
assert.match(styles, /\.agent-tab-strip \{/, 'the agent tab strip has its header styles');
assert.match(styles, /\.session-shell\.keyboard-open \.footer-composer \{ padding-bottom: 0; \}/,
  'the keyboard-open composer does not retain a second iPhone safe-area gap');
assert.match(session, /composer-settings-toggle/,
  'run configuration stays available from the compact composer instead of repeating in the header');
assert.match(session, /wireMic\(micBtn, reply,[\s\S]*hint:/, 'the shared session composer owns mobile dictation');
assert.doesNotMatch(session, /wireMic\(micBtn, reply,[^\n]*hold:\s*true/,
  'mobile dictation is tap-to-start/tap-to-stop instead of an undiscoverable hold gesture');
// Exercise the actual composer. A failed take must preserve the exact selection
// and any edits made while recognition was in progress.
globalThis.document = new EventTarget();
globalThis.window = {};
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null } });
Object.defineProperty(navigator, 'mediaDevices', { value: {
  getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
} });
globalThis.MediaRecorder = class {
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive';
    this.ondataavailable({data:new Blob([new Uint8Array(1600)])});
    this.onstop();
  }
};
globalThis.fetch = async () => Response.json({error:'fixture offline'}, {status:503});
const button = Object.assign(new EventTarget(), {classList:{toggle(){}}});
const editor = {value:'Line one.\nKeep this phrase.  ',selectionStart:10,selectionEnd:15};
const mic = wireMic(button,editor,{});
const alerts = [];
globalThis.alert = message => alerts.push({message,...editor});
for (const extra of ['', 'Typed while recording']) {
  button.dispatchEvent(new Event('click',{cancelable:true}));
  await new Promise(resolve=>setImmediate(resolve));
  editor.value += extra;
  const wanted = {...editor};
  await mic.stop();
  assert.deepEqual(editor,wanted);
  assert.deepEqual(alerts.at(-1),{message:'Transcription failed: fixture offline',...wanted});
}
assert.equal(alerts.length,2);

let confirmed = false, displayed;
window.SpeechRecognition = class {
  start() {
    this.onstart();
    this.onresult({results:[Object.assign([{transcript:'嗯'}],{isFinal:confirmed}), [{transcript:'重启'}]]});
  }
  stop() { this.onend(); }
};
const record = () => startSpeechTake({signal:new AbortController().signal, preview:text=>{displayed=text;}});
let finish = await record();
assert.equal(displayed, '嗯重启');
await assert.rejects(finish(), /fixture offline/, 'never insert a tentative preview');
confirmed = true;
finish = await record();
assert.equal((await finish()).text,'嗯', 'recover only confirmed speech on failure');
window.SpeechRecognition = class extends window.SpeechRecognition {
  stop() {
    setImmediate(() => {
      this.onresult({results:[Object.assign([{transcript:'不要重启'}],{isFinal:true})]});
      this.onend();
    });
  }
};
finish = await record();
assert.equal((await finish()).text,'不要重启', 'wait for delayed browser confirmation on failure');
globalThis.fetch = async () => Response.json({text:'',raw_text:'嗯',processing:'dictation'});
finish = await record();
assert.equal((await finish()).text,'', 'an empty edit supersedes even confirmed speech');

console.log('session_viewport.test ok');
