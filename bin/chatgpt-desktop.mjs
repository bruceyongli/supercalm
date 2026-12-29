#!/usr/bin/env node
// Private stdio for an agent on the GUI Mac. Example:
// echo '{"action":"list"}' | node bin/chatgpt-desktop.mjs
// Messages/URLs stay out of argv. A file action writes raw bytes to stdout.
import { chatGPT } from '../src/desktop/sessions.js';
import { history } from '../web/desktop-history.js';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';

try {
  let json='';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    json+=chunk;
    if (Buffer.byteLength(json)>100000) throw Error('Invalid request');
  }
  const body=JSON.parse(json);
  const watching=body?.action==='watch';
  if (watching) body.action='read';
  let last;
  do {
    const result=body?.action==='history'?await history(body,chatGPT):await chatGPT({requestId:randomUUID(),...body});
    if (result.bytes) {process.stdout.write(result.bytes);break;}
    // Scope single-chat output to that chat. Only list requests need the
    // unrelated titles in the device sidebar.
    if(result.session || result.away) {
      for(const field of ['chats','links','projects','currentTitle','active','canStart']) delete result[field];
    }
    const tag=JSON.stringify([result.away,result.session?.revision,result.session?.status]);
    if (tag!==last) process.stdout.write(JSON.stringify(result)+'\n');
    last=tag;
    if (!watching || result.away)break;
    await delay(result.session?.status==='working'?2500:6500);
  } while (true);
} catch(error) {
  console.error(JSON.stringify({error:error.code==='desktop-chatgpt'?error.message:'Check the request and desktop connection.'}));
  process.exitCode=1;
}
