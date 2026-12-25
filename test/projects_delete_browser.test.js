import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.on('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    server.close(() => resolve(port));
  });
});

const port = await freePort();
const data = await mkdtemp(join(tmpdir(), 'aios-projects-browser-data-'));
const projectRoot = await mkdtemp(join(tmpdir(), 'aios-projects-browser-folders-'));
const child = spawn(process.execPath, ['src/server.js'], {
  cwd: new URL('../', import.meta.url),
  env: { ...process.env, AIOS_DATA: data, AIOS_PORT: String(port), AIOS_HOST: '127.0.0.1' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
let stderr = '';
child.stderr.on('data', (chunk) => { stderr += chunk; });
const base = `http://127.0.0.1:${port}`;

async function waitReady() {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(base + '/readyz');
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error('test server not ready: ' + stderr.slice(-1000));
}

let browser;
try {
  await waitReady();
  const path = join(projectRoot, 'delete-me');
  const created = await fetch(base + '/api/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Disposable browser fixture', path }),
  }).then((response) => response.json());

  // Exercise the real routes before deletion, using only the disposable registry.
  const other = await fetch(base + '/api/projects', {
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({name:'Destination',path:join(projectRoot,'destination')}),
  }).then(r=>r.json());
  const organize = body => fetch(base+'/api/projects/'+created.id+'/organize',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  });
  for (const mode of ['merge','undo']) {
    const args = {mode,target:other.id};
    const plan = await (await organize({...args,preview:true})).json();
    assert.equal(plan.source.id,created.id);
    assert.equal((await organize(args)).status,409);
    const applied = await (await organize({...args,token:plan.token})).json();
    assert.equal(applied.ok,true);
    const options = await fetch(base+'/api/launch-options').then(r=>r.json());
    assert.equal(options.projects.some(p=>p.id===created.id),mode==='undo');
    assert.equal((await fetch(base+'/api/projects/'+other.id+'/sessions')).status,200);
    assert((await stat(path)).isDirectory());
  }

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(base + '/projects');
  const row = `[data-pj-row="${created.id}"]`;
  await page.waitForSelector(row, { timeout: 25_000 });
  // The catalog and the sidebar use this same project deep link. Navigate through all five tabs
  // and save on the last one, verifying that earlier fields survive both tab switches and a reload.
  await page.click(`${row} a.pj-btn`);
  await page.waitForSelector('[name=context]');
  assert.equal(new URL(page.url()).searchParams.get('project'), created.id);
  assert.equal(await page.locator('[role=tab]').count(), 5);
  const tab = name => page.getByRole('tab', { name, exact: true }).click();
  await page.fill('[name=context]', 'Read the existing project notes first.');
  await page.check('[name=context_inject]');
  await tab('Directory');
  assert.equal(await page.inputValue('[name=alternate_path]'), created.path);
  assert.equal(await page.isEditable('[name=alternate_path]'), true);
  assert.equal(await page.locator('[name=launch_device]').count(), 1);
  await page.check('[name=isolation]');
  await tab('Development');
  await page.fill('[name=practices]', 'Keep changes focused.');
  await page.fill('[name=test]', 'npm test');
  await tab('Release');
  assert.equal(await page.isDisabled('[name=auto_publish]'), true);
  await page.fill('[name=source_dir]', created.path);
  assert.equal(await page.isDisabled('[data-pj-save]'), true);
  await page.fill('[name=source_branch]', 'main');
  await tab('Acceptance');
  await page.fill('[name=acceptance]', 'Check the desktop and mobile layouts.');
  const acceptance = 'Check the desktop and mobile layouts.';
  await page.fill('[name=acceptance]', 'x'.repeat(2600) + acceptance);
  await page.click('.pj-launch-preview summary');
  assert.equal((await page.textContent('[data-pj-included]')).length, 2400);
  assert.ok((await page.textContent('[data-pj-omitted]')).includes(acceptance));
  await page.fill('[name=acceptance]', acceptance);
  assert.equal(await page.textContent('[data-pj-omitted]'), '');
  await page.click('[data-pj-save]');
  await page.getByText('Changes saved', { exact: true }).waitFor();
  const read = name => fetch(base + '/api/project/' + created.id + '/' + name).then(response => response.json());
  const { helpers } = await read('helpers');
  assert.ok(helpers.isolation && helpers.context_inject);
  assert.equal((await read('release')).target.source_branch, 'main');
  const { context } = await read('context');
  assert.match(context.doc, /Keep changes focused/);
  assert.match(context.doc, /Check the desktop and mobile layouts/);
  await page.reload();
  await page.waitForSelector('[name=context]');
  assert.equal(await page.inputValue('[name=context]'), 'Read the existing project notes first.');
  await tab('Development');
  assert.equal(await page.inputValue('[name=test]'), 'npm test');
  await tab('Acceptance');
  assert.equal(await page.inputValue('[name=acceptance]'), 'Check the desktop and mobile layouts.');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow on mobile');

  // A stale tab must keep the draft visible without replacing newer saved text.
  await fetch(base + '/api/project/' + created.id + '/context', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ doc: 'Another editor saved this.', expectedDoc: context.doc }),
  });
  await page.fill('[name=acceptance]', 'Unsaved draft');
  await page.click('[data-pj-save]');
  await page.getByText(/Project context changed elsewhere/).waitFor();
  assert.equal(await page.inputValue('[name=acceptance]'), 'Unsaved draft');
  assert.equal((await read('context')).context.doc, 'Another editor saved this.');
  await page.click('[data-pj-reset]');
  await page.click('.pj-back');
  await page.click(`${row} [data-pj-delete]`);
  await page.waitForSelector('.pj-delete-card');
  assert.match(await page.textContent('.pj-delete-card'), /Existing session records stay/);
  await page.check('[data-pj-delete-folder]');
  assert.equal(await page.textContent('[data-pj-delete-confirm]'), 'Delete folder + project');
  await page.click('[data-pj-delete-confirm]');
  await page.waitForSelector(row, { state: 'detached' });
  await assert.rejects(stat(path), (error) => error?.code === 'ENOENT',
    'the checked browser action deletes the registered folder as well as its project row');
} finally {
  await browser?.close();
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 2000)),
  ]);
  if (child.exitCode == null) child.kill('SIGKILL');
  await rm(projectRoot, { recursive: true, force: true });
  await rm(data, { recursive: true, force: true });
}

console.log('projects_delete_browser.test ok');
