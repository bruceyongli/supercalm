import assert from 'node:assert/strict';
import { quotedPrompt, installPageDrop, installDivider } from '../web/workspace-ui.js';
import { selectionBrief } from '../web/studio-review.js';
import { voiceSpeakerControl } from '../web/voice-controls.js';

assert.equal(quotedPrompt(null, 'unchanged'), 'unchanged');
assert.equal(quotedPrompt({ author: 'You', text: 'First\r\n\nSecond' }, 'Why?'), '> **You**\n> First\n> \n> Second\n\nWhy?');
assert.equal(quotedPrompt({ text: '**markup**\n> message' }, 'Continue'), '> **Agent**\n> **markup**\n> > message\n\nContinue');
const selected = {sessionId:'s1', question:'What changed?', text:'Keep this excerpt\nAuthorization: private\nNo extra context.'};
const brief = selectionBrief({id:'s1'}, selected);
assert.match(brief, /What changed\?/);
assert.match(brief, /Keep this excerpt/);
assert.doesNotMatch(brief, /Authorization|private/);
assert.throws(() => selectionBrief({id:'s2'}, selected), /Session changed/);
assert.throws(() => selectionBrief({id:'s1'}, {...selected,text:'password=unavailable'}), /No shareable text/);
assert.equal(voiceSpeakerControl('Use Vivian').voice, 'Vivian');

const root = new EventTarget();
globalThis.document = root;
globalThis.window = new EventTarget();
const classes = new Set();
const shell = { classList:{add:name=>classes.add(name),remove:name=>classes.delete(name),contains:name=>classes.has(name)} };
const controller = new AbortController();
const received = [];
installPageDrop(shell, controller.signal, e => e.dataTransfer?.types.includes('Files'), dt => received.push(dt), () => {});
function transfer(type, types, handled = false) {
  const event = Object.assign(new Event(type, {cancelable:true}), {dataTransfer:{types}});
  if (handled) event.preventDefault();
  root.dispatchEvent(event);
  return event;
}
assert.equal(transfer('dragover',['text/plain']).defaultPrevented,false);
assert(transfer('dragenter',['Files']).defaultPrevented && classes.has('dropping-files'));
assert(transfer('drop',['Files']).defaultPrevented);
assert.equal(classes.size,0);
transfer('drop',['Files'],true);
assert.equal(received.length,1,'a local drop handler must not upload twice');
const main = { style: { setProperty(name, value) { this[name] = value; } } };
const handle = Object.assign(new EventTarget(), {setAttribute(key,val){this[key]=val;}});
installDivider(handle, main, shell, controller.signal);
for (let i = 0; i < 10; i++) handle.onkeydown({key:'ArrowRight',preventDefault(){}});
assert.equal(main.style['--story-share'],'68%');
handle.ondblclick();
assert.equal(handle['aria-valuenow'],'50');
controller.abort();
transfer('drop',['Files']);
assert.equal(received.length,1,'a closed session must not receive files');
console.log('workspace_controls.test ok');
