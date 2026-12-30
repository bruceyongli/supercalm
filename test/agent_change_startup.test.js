import assert from 'node:assert/strict';
import { classify } from '../src/detect_classify.js';
import { waitForAgentStartup } from '../src/agent_change_startup.js';
import { pendingComposerDraft } from '../src/agent_input_ready.js';

const cwd = process.cwd();
const menu = `  Folder access
  ${cwd}

  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.
› 1. Trust and continue
  2. Back to Agent Command Center

  enter continue · esc back · ⌃c quit`;
const ready = '› Ask Codex to do anything\n\n  GPT-6.3 Astra xhigh · ~/project\n  ← for agents · ? for shortcuts';
const draft = ready.replace('Ask Codex to do anything','my unfinished request');
assert.equal(pendingComposerDraft(ready,{requireFooter:true}),null);
assert.equal(pendingComposerDraft(draft,{requireFooter:true}).text,'my unfinished request');
const pane = 'staged|%8|123|codex|' + cwd;
async function probe({ autonomy='full', frame=()=>menu, info=()=>pane, error, cancel=false, expect=[] }={}) {
  let time=0, reads=0, ids=0;
  const keys=[];
  const run=()=>waitForAgentStartup({
    cwd, autonomy, target:{tmux:'staged',tool:'codex'},
    guard() { if (cancel && ids>1) throw Error('Stopped'); },
    now:()=>time, pause:async ms=>{time+=ms;},
    readScreen:async()=>frame(++reads,keys),
    async tmux(op,...args) {
      if (op==='display-message') return info(++ids);
      assert.equal(op,'send-keys');
      assert.deepEqual(args.slice(0,2),['-t','%8']);
      keys.push(args[2]);
    },
  });
  if (error) await assert.rejects(run,error);
  else await run();
  assert.deepEqual(keys,expect);
}
await probe({frame:(_,keys)=>keys.length ? ready : menu, expect:['Enter']});
await probe({autonomy:'auto',frame:(n,keys)=>n===1 ? ready : keys.length ? ready :
  menu.replace(cwd,cwd.slice(0,4)+'\n  '+cwd.slice(4)),expect:['Enter']});
await probe({autonomy:'ask',error:/Review and trust/});
await probe({frame:()=>ready});
await probe({frame:()=>draft,error:/idle input/});
await probe({frame:()=>menu.replace(cwd,cwd+'other'),error:/unverified folder/});
await probe({frame:n=>n===3 ? menu.replace(cwd,cwd+'other') : menu,error:/unverified folder/});
await probe({frame:n=>n===3 ? ready : menu,error:/menu changed/});
await probe({info:()=>pane+'other',error:/verify the new/});
await probe({info:()=>pane.replace('codex','bash'),error:/verify the new/});
await probe({info:n=>n===1 ? pane : pane.replace('%8','%9'),error:/terminal changed/});
const declined=menu.replace('› 1.', '  1.').replace('  2.', '› 2.');
await probe({frame:(_,keys)=>keys.length===0 ? declined : keys.length===1 ? menu : ready,expect:['Up','Enter']});
await probe({frame:n=>n===4 ? declined : menu,error:/selection changed/});
await probe({frame:()=>menu.replace('  2.', '  3. Accept a different permission\n  2.'),error:/verify the Codex folder trust menu/});
await probe({cancel:true,error:/Stopped/});
await probe({error:/still pending/,expect:['Enter']});
await probe({frame:()=>menu.replace('Back to Agent Command Center','Something else'),error:/idle input|startup choice/});
await probe({frame:()=> 'Sign in with ChatGPT',error:/Sign in/});
await probe({frame:()=>ready+'\nResume paused goal?\n› 1. Resume goal\n  2. Leave paused\nenter select · esc back',error:/idle input|startup choice/});

const welcome = extra => classify({session:{id:'s_staged',tool:'codex',agent_since:1},
  snap:`  >_ OpenAI Codex (v0.180.0)\n   ~/project\n    ⢀⣀⣀⣀⣀\n   ⣾⣿⣿⠋ ⢀⣤⣶⣿⣿⣿⠿⠋⠁\n${extra}\n${ready}`,idleMs:6000});
assert.deepEqual(welcome(''),{status:'waiting',question:null});
for (const progress of ['⣾ Working','Working (1s · esc to interrupt)','2 background terminals running'])
  assert.equal(welcome(progress).status,'working');
console.log('Agent startup passed for folder trust, pane identity, cancellation, drafts, unrelated prompts and idle status.');
