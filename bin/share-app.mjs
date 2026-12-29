#!/usr/bin/env node
import { shareLiveApp } from '../src/live_preview.js';

const [url, duration] = process.argv.slice(2);
if (!url || url === '--help') {
  console.log('Usage: node bin/share-app.mjs http://127.0.0.1:PORT/path [minutes up to 120]');
  process.exitCode = url ? 0 : 1;
} else {
  const view = await shareLiveApp({url, minutes:duration === undefined ? 120 : Number(duration)});
  for (const sig of ['SIGHUP','SIGINT','SIGTERM']) process.once(sig, view.close);
  console.log(JSON.stringify({href:view.href, expiresAt:new Date(view.expiresAt).toISOString()}));
  await view.closed;
}
