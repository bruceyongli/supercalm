import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FILE_REFERENCE_RX, localFilePath } from '../web/file-reference.js';
import { renderMarkdown } from '../web/common.js';
import { chromium, webkit } from 'playwright';

// Full URLs printed by an agent on this host map back to their local absolute path. Other hosts never
// do, and the terminal matcher keeps the full URL as one link instead of dropping the "https:" prefix.
{
  const host = 'bb1.taileabe0b.ts.net';
  const full = `https://${host}/tmp/mo-journey/prod-workflows.png`;
  assert.equal(localFilePath(full, host), '/tmp/mo-journey/prod-workflows.png');
  assert.equal(localFilePath('//bb1.taileabe0b.ts.net/tmp/report.md', host), '/tmp/report.md');
  assert.equal(localFilePath('docs/report.md', host), 'docs/report.md');
  assert.equal(localFilePath('file:///Users/bb1/project/report.md', host), '/Users/bb1/project/report.md');
  assert.equal(localFilePath('file://localhost/Users/bb1/project/report.md%3A42', host), '/Users/bb1/project/report.md');
  assert.equal(localFilePath('~/project/report.md:42:7', host), '~/project/report.md');
  assert.equal(localFilePath('/Users/bb1/project/report.md#L18C4', host), '/Users/bb1/project/report.md');
  assert.equal(localFilePath('https://elsewhere.test/tmp/secret.txt', host), '');
  assert.equal(localFilePath('file://elsewhere.test/tmp/secret.txt', host), '');
  FILE_REFERENCE_RX.lastIndex = 0;
  assert.equal(FILE_REFERENCE_RX.exec(`result: ${full}`)?.[0], full);
  FILE_REFERENCE_RX.lastIndex = 0;
  assert.equal(FILE_REFERENCE_RX.exec('result: file:///Users/bb1/project/report.md:42')?.[0],
    'file:///Users/bb1/project/report.md:42');
}

// Story reports autolink ordinary bare URLs into safe new-tab anchors without nesting an existing
// markdown link or turning inline code into a link.
{
  const html = renderMarkdown('Docs: https://example.com/guide?q=one&x=two. [Status](https://status.example.com) `https://code.example.com`');
  assert.match(html, /href="https:\/\/example\.com\/guide\?q=one&amp;x=two" target="_blank" rel="noopener noreferrer">https:\/\/example\.com\/guide\?q=one&amp;x=two<\/a>\./);
  assert.equal((html.match(/<a /g) || []).length, 2, 'bare URL plus markdown link, with no nested/double link');
  assert.match(html, /<code>https:\/\/code\.example\.com<\/code>/, 'inline-code URLs stay code');
  const files = renderMarkdown('[local](file:///Users/bb1/project/report.md) [home](~/project/report.md:42)');
  assert.match(files, /href="file:\/\/\/Users\/bb1\/project\/report\.md"/);
  assert.match(files, /href="~\/project\/report\.md:42"/);
}

const scratch = await realpath(await mkdtemp(join(tmpdir(), 'aios-session-files-')));
const projectRoot = join(scratch, 'project');
const artifactRoot = join(scratch, 'artifacts');
await mkdir(join(process.cwd(), 'test-results'), { recursive: true });
const linkedParent = await mkdtemp(join(process.cwd(), 'test-results/session-file-worktree-'));
const linkedRoot = join(linkedParent, 'linked');
// Keep this fixture in dedicated test storage outside the host temp root. Temp
// artifacts intentionally have a separate exact-mention authorization policy.
const testRoot = join(homedir(), '.local', 'share', 'aios', 'test-tmp');
await mkdir(testRoot, { recursive: true });
const externalParent = await mkdtemp(join(testRoot, 'session-file-external-'));
const externalRoot = join(externalParent, 'standalone-repo');
const otherRoot = join(externalParent, 'mentioned-only-repo');
const writtenRoot = join(externalParent, 'written-output');
await mkdir(projectRoot);
await mkdir(artifactRoot);
await mkdir(join(externalRoot, 'research'), { recursive: true });
await mkdir(otherRoot);
await mkdir(writtenRoot);
await writeFile(join(projectRoot, 'report.md'), '# Project report\n');
await mkdir(join(projectRoot, 'dashboard', 'nested'), { recursive: true });
const dashboard = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><h1>Rendered dashboard</h1><p id="data"></p><a href="nested/REPORT.md">Read report</a><script src="app.js"></script>';
await writeFile(join(projectRoot, 'dashboard', 'index.html'), dashboard);
await writeFile(join(projectRoot, 'dashboard', 'app.js'), `
fetch('data.json').then(r => r.json()).then(data => document.querySelector('#data').textContent = data.status);
try { parent.document.title = 'UNSAFE'; window.parentAccessible = true; } catch { window.parentAccessible = false; }
try { localStorage.setItem('unsafe', 'yes'); window.storageAccessible = true; } catch { window.storageAccessible = false; }
fetch('/api/state').then(() => window.apiAccessible = true).catch(() => window.apiAccessible = false);
`);
await writeFile(join(projectRoot, 'dashboard', 'data.json'), '{"status":"Scripts and relative data loaded"}');
await writeFile(join(projectRoot, 'dashboard', 'nested', 'REPORT.md'), '# Nested report\n\n**Rendered**, not source.');
await writeFile(join(projectRoot, 'dashboard', '.private.json'), '{"secret":true}');
await writeFile(join(projectRoot, 'dashboard', 'private.db'), 'not a web asset');
await symlink(join(projectRoot, 'report.md'), join(projectRoot, 'dashboard', 'escape.md'));
const largeHtml = '<!doctype html><h1>Large dashboard</h1><!--' + 'x'.repeat(2 * 1024 * 1024) + '--><p>FULL FILE END</p>';
await writeFile(join(projectRoot, 'dashboard', 'large.html'), largeHtml);
await writeFile(join(projectRoot, 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><text x="10" y="20">Diagram</text></svg>');
const projectVideo = join(projectRoot, 'preview.mp4');
const videoBytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
await writeFile(projectVideo, videoBytes);
// Valid PCM WAV beyond the text viewer limit: audio must stream every sample.
const audioBytes = Buffer.alloc(44 + 2 * 1024 * 1024 + 128);
audioBytes.write('RIFF'); audioBytes.writeUInt32LE(audioBytes.length - 8, 4);
audioBytes.write('WAVEfmt ', 8); audioBytes.writeUInt32LE(16, 16);
audioBytes.writeUInt16LE(1, 20); audioBytes.writeUInt16LE(1, 22);
audioBytes.writeUInt32LE(48000, 24); audioBytes.writeUInt32LE(96000, 28);
audioBytes.writeUInt16LE(2, 32); audioBytes.writeUInt16LE(16, 34);
audioBytes.write('data', 36); audioBytes.writeUInt32LE(audioBytes.length - 44, 40);
await writeFile(join(projectRoot, 'preview.wav'), audioBytes);
const artifact = join(artifactRoot, 'result.png');
const privateArtifact = join(artifactRoot, 'private.txt');
await writeFile(artifact, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
await writeFile(privateArtifact, 'not mentioned by this session');
await symlink(privateArtifact, join(projectRoot, 'escape.txt'));
const git = promisify(execFile);
const runGit = (...args) => git('git', ['-C', projectRoot, ...args], { encoding: 'utf8' });
const runExternalGit = (...args) => git('git', ['-C', externalRoot, ...args], { encoding: 'utf8' });
await runGit('init', '-b', 'main');
await runGit('add', 'report.md', 'preview.mp4');
await runGit('-c', 'user.name=AIOS Test', '-c', 'user.email=aios-test@example.invalid', 'commit', '-m', 'fixture');
await runGit('worktree', 'add', '-b', 'linked-artifacts', linkedRoot);
await mkdir(join(linkedRoot, 'docs'));
const linkedReport = join(linkedRoot, 'docs', 'secondary-report.md');
const linkedPrivate = join(linkedRoot, 'docs', 'unmentioned.md');
const transcriptReport = join(linkedRoot, 'docs', 'transcript-report.md');
await writeFile(linkedReport, '# Secondary worktree report\n');
await writeFile(linkedPrivate, '# Not granted\n');
await writeFile(transcriptReport, '# Transcript-only report\n');
const externalReport = join(externalRoot, 'research', 'result.md');
const externalRelativeReport = join(externalRoot, 'research', 'relative.md');
const externalPrivate = join(externalRoot, 'research', 'unmentioned.md');
const externalMissing = join(externalRoot, 'research', 'moved.md');
const mentionedOnly = join(otherRoot, 'not-operated.md');
const writtenOutput = join(writtenRoot, 'patch-result.json');
const unwrittenOutput = join(writtenRoot, 'private.json');
await writeFile(externalReport, '# Standalone repository result\n');
await writeFile(externalRelativeReport, '# Relative standalone result\n');
await writeFile(externalPrivate, '# Not mentioned\n');
await writeFile(mentionedOnly, '# Mention alone is insufficient\n');
await writeFile(writtenOutput, '{"passed":true}\n');
await writeFile(unwrittenOutput, '{"private":true}\n');
await runExternalGit('init', '-b', 'main');
await runExternalGit('add', 'research');
await runExternalGit('-c', 'user.name=AIOS Test', '-c', 'user.email=aios-test@example.invalid',
  'commit', '-m', 'standalone fixture');
const codexUuid = '12345678-1234-1234-1234-123456789abc';
const codexSessions = join(scratch, 'codex-sessions', '2026', '07', '27');
await mkdir(codexSessions, { recursive: true });
await writeFile(
  join(codexSessions, `rollout-2026-07-27T10-00-00-${codexUuid}.jsonl`),
  [
    {
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'git status --short', workdir: externalRoot }),
      },
    },
    {
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'pwd', workdir: '/etc' }),
      },
    },
    {
      type: 'event_msg',
      payload: {
        type: 'patch_apply_end',
        success: true,
        changes: { [writtenOutput]: { type: 'add' } },
      },
    },
    {
      type: 'response_item',
      payload: {
        role: 'assistant',
        content: [{
          type: 'output_text',
          text: [
            `Transcript artifact: ${transcriptReport}`,
            `Standalone artifact: ${externalReport}`,
            'Relative standalone artifact: research/relative.md',
            `Moved standalone artifact: ${externalMissing}`,
            'Moved relative artifact: research/moved.md',
            `Mentioned but never operated: ${mentionedOnly}`,
            `Exact patch receipt: ${writtenOutput}`,
            'Sensitive mention: /etc/passwd',
          ].join('\n'),
        }],
      },
    },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n',
);

process.env.AIOS_DATA = join(scratch, 'data');
process.env.AIOS_CODEX_SESSIONS_DIR = join(scratch, 'codex-sessions');
// Force this small fixture through the same streaming Full History fallback used by 32+ MB rollouts.
process.env.AIOS_SESSION_FILE_EVIDENCE_TAIL_BYTES = '1024';
const port = 31000 + Math.floor(Math.random() * 7000);
process.env.AIOS_PORT = String(port);

const store = await import('../src/store.js');
const { prepareSessionStorage } = await import('../src/session_storage.js');
store.createProject({ id: 'p_files', name: 'files', path: projectRoot });
store.createSession({ id: 's_files', project_id: 'p_files', tool: 'codex', tmux: 'tmx_files', status: 'exited' });
store.updateSession('s_files', { codex_uuid: codexUuid });
store.addMessage('s_files', 'out', 'reply', `Generated image: ${artifact}`);
const managedStorage = await prepareSessionStorage('s_files');
const managedArtifact = join(managedStorage.artifacts, 'durable-report.md');
await writeFile(managedArtifact, '# Durable session report\n');
store.addMessage('s_files', 'out', 'reply', `Durable report: ${managedArtifact}`);
const managedCsv = join(managedStorage.artifacts, 'g5a-practice-hints', '字词提示全量核对.csv');
const csvText = '类型,字词,释义\n单字,兰,一种花卉\n词组,权利,依法享有的资格\n';
await mkdir(join(managedStorage.artifacts, 'g5a-practice-hints'));
await writeFile(managedCsv, csvText);
store.addMessage('s_files', 'out', 'reply', `[全量核对表](${managedCsv})`);
const { featureReady } = await import('../src/server.js');
await featureReady;

const base = `http://127.0.0.1:${port}`;
async function fileRequest(path, suffix = '') {
  return fetch(`${base}/api/session/s_files/file?path=${encodeURIComponent(path)}${suffix}`);
}
async function waitForRoutes() {
  for (let i = 0; i < 100; i++) {
    const response = await fileRequest('report.md').catch(() => null);
    if (response?.headers.get('content-type')?.includes('application/json')) return response;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error('session file route did not load');
}

// Project files retain the original viewer behavior.
{
  const response = await waitForRoutes();
  assert.equal(response.status, 200);
  const meta = await response.json();
  assert.equal(meta.path, 'report.md');
  assert.equal(meta.contentKind, 'text');
}

// A report can use ordinary relative links even when saved outside its worktree.
{
  const outputs = managedStorage.artifacts;
  const report = '# Launch review\n\n[Example](./example.html) and [external](https://example.invalid/a).';
  const html = '<h1>Example</h1><link href="assets/view.css" rel="stylesheet"><script src="assets/run.js"></script><img src="escape.png"><img src=".hidden.png">';
  await mkdir(join(outputs, 'assets'));
  await writeFile(join(outputs, 'launch-review.md'), report);
  await writeFile(join(outputs, 'example.html'), html);
  await writeFile(join(outputs, 'assets', 'run.js'), "fetch('./local.json')");
  await writeFile(join(outputs, 'assets', 'local.json'), '{}');
  await writeFile(join(outputs, 'assets', 'view.css'), 'a{background:url(./图.png)}');
  await writeFile(join(outputs, 'assets', '图.png'), 'image');
  await writeFile(join(outputs, '.hidden.png'), 'private');
  await symlink(privateArtifact, join(outputs, 'escape.png'));
  await writeFile(join(outputs, 'another.md'), '# private');
  await writeFile(join(outputs, 'report.md'), '# Shadowed');
  await writeFile(join(outputs, 'nested-only.txt'), 'top');
  await writeFile(join(outputs, 'assets', '测试 data.txt'), 'nested');
  await writeFile(join(outputs, 'assets', 'unique.txt'), 'only');
  await writeFile(join(outputs, 'assets', 'same.txt'), 'first');
  await writeFile(join(outputs, 'g5a-practice-hints', 'same.txt'), 'second');
  store.addMessage('s_files', 'out', 'reply', '[Review](./launch-review.md) [HTML](./example.html) [File](./assets/测试%20data.txt) `unique.txt` `same.txt` `$AIOS_SESSION_ARTIFACTS/nested-only.txt` /other/another.md');
  const review = await fileRequest('./launch-review.md', '&open=1');
  assert.equal(review.status, 200);
  assert.equal((await fileRequest('\u200c' + join(outputs, 'launch-review.md'))).status, 200);
  assert.notEqual((await fileRequest('\u200c' + join(outputs, 'another.md'))).status, 200);
  const rendered = await review.text();
  assert.match(rendered, /<h1>Launch review<\/h1>/);
  assert.match(rendered, /Download ZIP/);
  assert.equal(await (await fetch(new URL('example.html', review.url))).text(), html);
  assert.equal(await (await fileRequest('example.html', '&raw=1&download=1')).text(), html);
  assert.equal(await (await fileRequest('./assets/测试 data.txt', '&raw=1')).text(), 'nested');
  assert.equal(await (await fileRequest('$AIOS_SESSION_ARTIFACTS/nested-only.txt', '&raw=1')).text(), 'top');
  assert.equal(await (await fileRequest('unique.txt', '&raw=1')).text(), 'only');
  assert.notEqual((await fileRequest('same.txt')).status, 200);
  store.addMessage('s_files', 'out', 'reply', '`$AIOS_SESSION_ARTIFACTS/assets/` contains `same.txt`');
  assert.equal(await (await fileRequest('same.txt', '&raw=1')).text(), 'first');
  const folder = await (await fileRequest('$AIOS_SESSION_ARTIFACTS/assets/')).json();
  assert.equal(folder.contentKind, 'directory');
  assert.ok(folder.links.some(link => link.name === 'same.txt'));
  assert.ok(!folder.links.some(link => link.name === 'local.json'));
  assert.equal(await (await fileRequest('./report.md', '&raw=1')).text(), '# Project report\n');
  for (const denied of ['another.md','./escape.png','./.hidden.png','../another.md','$AIOS_SESSION_ARTIFACTS/../other/file.txt']) {
    assert.notEqual((await fileRequest(denied)).status, 200, denied);
  }
  const archive = await fetch(review.url + '?zip=1');
  assert.equal(archive.status, 200);
  assert.equal(archive.headers.get('content-type'), 'application/zip');
  const path = join(scratch, 'export.zip');
  await writeFile(path, Buffer.from(await archive.arrayBuffer()));
  await git('python3', ['-c', `
import zipfile, sys
with zipfile.ZipFile(sys.argv[1]) as z:
 assert z.testzip() is None
 assert set(z.namelist()) == {'index.html','files/1/launch-review.md','files/1/launch-review.md.html','files/1/example.html','files/1/assets/view.css','files/1/assets/run.js','files/1/assets/local.json','files/1/assets/图.png'}, z.namelist()
 assert b'https://example.invalid/a' in z.read('files/1/launch-review.md.html')
 assert b'href="example.html"' in z.read('files/1/launch-review.md.html')
`, path]);
}

// Story used to send just the last component of a localized Finder path.
// Only this session's saved export may satisfy it, including after a redirect.
{
  const dir = '小进-讲题与重做-1219', leaf = '打开看前后对比.html';
  const exports = join(managedStorage.artifacts, 'Downloads');
  const folder = join(exports, dir);
  await mkdir(folder, { recursive: true });
  const html = '<!doctype html><video src="验证.mp4"></video>';
  await writeFile(join(folder, leaf), html);
  await writeFile(join(folder, '验证.mp4'), 'fixture video');
  await writeFile(join(folder, '未交付.html'), 'not mentioned');
  await symlink(join(projectRoot, 'report.md'), join(folder, 'escape.html'));
  store.addMessage('s_files', 'out', 'reply', '已放到「下载 → ' + dir + ' → ' + leaf + '」。');
  const alias = '~/Downloads/' + dir + '/' + leaf;
  const first = await fileRequest(leaf, '&open=1');
  assert.equal(first.status, 200);
  assert.equal(await first.text(), html);
  assert.equal(await (await fetch(new URL('验证.mp4', first.url))).text(), 'fixture video');
  assert.equal((await fileRequest(alias, '&open=1')).url, first.url);
  assert.equal(await (await fileRequest(leaf, '&raw=1&download=1')).text(), html);
  assert.notEqual((await fileRequest('未交付.html')).status, 200);
  assert.notEqual((await fileRequest('escape.html')).status, 200);
  await mkdir(join(exports, 'other'));
  await writeFile(join(exports, 'other', leaf), 'ambiguous');
  assert.equal((await fileRequest(leaf)).status, 404);
  assert.equal((await fileRequest(alias, '&open=1')).url, first.url);
}

// Chinese filenames used to return JSON metadata 200, then a false 404 when Node rejected the raw
// Content-Disposition header. Cover raw preview and full downloads through real HTTP routes.
{
  const metaResponse = await fileRequest(managedCsv);
  assert.equal(metaResponse.status, 200);
  const meta = await metaResponse.json();
  for (const path of [meta.viewUrl, meta.downloadUrl]) {
    const response = await fetch(`${base}/${path}`);
    assert.equal(response.status, 200, 'Unicode CSV preview/download must not turn a header error into file-not-found');
    assert.equal(await response.text(), csvText);
    assert.ok(response.headers.get('content-disposition').includes(`filename*=UTF-8''${encodeURIComponent('字词提示全量核对.csv')}`));
  }
  const unicodeAudio = '语音说明🎧.wav';
  await writeFile(join(projectRoot, unicodeAudio), audioBytes);
  const audioMeta = await (await fileRequest(unicodeAudio)).json();
  const range = await fetch(`${base}/${audioMeta.viewUrl}`, { headers: { range: 'bytes=0-43' } });
  assert.equal(range.status, 206, 'Unicode media names retain working range streaming');
  assert.equal((await range.arrayBuffer()).byteLength, 44);
  assert.ok(range.headers.get('content-disposition').includes(`filename*=UTF-8''${encodeURIComponent(unicodeAudio)}`));
  const listing = await (await fetch(`${base}/api/session/s_files/files`)).json();
  assert.ok(listing.files.some(file => file.path === managedCsv && file.status === 'artifact'), 'Preview lists session outputs outside the project/worktree');
  const otherStorage = await prepareSessionStorage('s_other_files');
  const otherCsv = join(otherStorage.artifacts, 'other-session.csv');
  await writeFile(otherCsv, 'private');
  assert.ok(!(await (await fetch(`${base}/api/session/s_files/files`)).json()).files.some(file => file.path === otherCsv), 'other sessions’ artifacts never enter this list');
  assert.equal((await fileRequest(otherCsv)).status, 403);
  const src = readFileSync(new URL('../web/session.js', import.meta.url), 'utf8');
  assert.match(src.slice(src.indexOf('function workspacePreviewable'), src.indexOf('function workspaceStatusLabel')), /csv\|tsv\|txt\|json/);
}

// An isolated worktree still owns its uploads in the canonical project's upload
// folder. Resolve exact per-turn paths and unique bare names, never another
// session, ambiguous repeat uploads, or a symlink outside that upload folder.
{
  store.createSession({ id: 's_uploads', project_id: 'p_files', tool: 'claude', tmux: 'tmx_uploads', status: 'exited' });
  store.updateSession('s_uploads', { worktree_path: linkedRoot });
  const dir = join(projectRoot, '.aios', 'attachments', 's_uploads');
  const otherDir = join(projectRoot, '.aios', 'attachments', 's_someone_else');
  await mkdir(dir, { recursive: true }); await mkdir(otherDir, { recursive: true });
  const uploaded = join(dir, '123-u_abc-iteration-49-brief.md');
  const contents = '# Iteration 49 brief\n\nThe original uploaded document.\n';
  await writeFile(uploaded, contents);
  await writeFile(join(otherDir, 'private.md'), '# Another session');
  await symlink(privateArtifact, join(dir, '123-u_abc-escape.md'));
  const uploadRequest = (path, suffix = '') => fetch(`${base}/aios/api/session/s_uploads/file?path=${encodeURIComponent(path)}${suffix}`);
  for (const path of [uploaded, 'iteration-49-brief.md']) {
    const response = await uploadRequest(path, '&open=1');
    assert.equal(response.status, 200);
    assert.match(response.url, /\/aios\/api\/session\/s_uploads\/render\//);
    assert.match(await response.text(), /<h1>Iteration 49 brief<\/h1>/);
  }
  assert.equal((await uploadRequest(join(otherDir, 'private.md'))).status, 403);
  assert.equal((await uploadRequest(join(dir, '123-u_abc-escape.md'))).status, 403);
  await writeFile(join(dir, '456-u_def-iteration-49-brief.md'), '# Later revision');
  assert.equal((await uploadRequest('iteration-49-brief.md')).status, 404, 'ambiguous name must not silently pick a different upload');
  assert.equal(await (await uploadRequest(uploaded, '&raw=1')).text(), contents, 'exact old upload remains stable');
  await writeFile(join(linkedRoot, 'iteration-49-brief.md'), '# Project file');
  assert.equal(await (await uploadRequest('iteration-49-brief.md', '&raw=1')).text(), '# Project file', 'ordinary project paths retain precedence');
}

// Rendered URLs work directly and under /aios, preserve relative resources, stream
// full dashboards, and cannot expose other folders or hidden/unsupported files.
{
  await writeFile(join(projectRoot, 'dashboard', 'My report (最终).md'), '# Space and Unicode report\n');
  const hostedReport = `${base}/morph-data/it41/report.html?view=1#summary`;
  await writeFile(join(projectRoot, 'dashboard', 'nested', 'LINKS.md'), `# Links\n\n| Kind | Open |\n|---|---|\n| HTML | [Dashboard](<${join(projectRoot, 'dashboard', 'index.html')}>) |\n| Markdown | [Spaced](../My%20report%20(%E6%9C%80%E7%BB%88).md) |\n| Private | [Denied](<${privateArtifact}>) |\n| Hosted | [Hosted report](${hostedReport}) |`);
  const clip = Buffer.from(audioBytes.subarray(0, 44 + 96000));
  clip.writeUInt32LE(clip.length - 8, 4);
  clip.writeUInt32LE(clip.length - 44, 40);
  // Silent MPEG-1 Layer III frames, 32 kbps at 48 kHz. No external codec or user recording needed.
  const frame = Buffer.alloc(96);
  frame.set([0xff, 0xfb, 0x14, 0xc0]);
  const mp3 = Buffer.concat(Array(100).fill(frame));
  await writeFile(join(projectRoot, 'dashboard', 'nested', '示例 1.mp3'), mp3);
  await writeFile(join(projectRoot, 'dashboard', 'nested', 'long.WAVE'), audioBytes);
  await writeFile(join(projectRoot, 'dashboard', 'listen.html'), `
    <audio id="embedded" controls preload="none" src="data:audio/wav;base64,${clip.toString('base64')}"></audio>
    <audio id="speech" controls preload="none" src="data:audio/mpeg;base64,${mp3.toString('base64')}"></audio>
    <audio id="relative" controls preload="none"><source src="nested/示例%201.mp3" type="audio/mpeg"></audio>
    <audio id="long" controls preload="none" src="nested/long.WAVE"></audio>
    <audio id="blob" controls preload="none"></audio>
    <script>
      const bytes = Uint8Array.from(atob(document.querySelector('#embedded').src.split(',')[1]), c => c.charCodeAt(0));
      document.querySelector('#blob').src = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    </script>`);
  const meta = await (await fileRequest('dashboard/index.html')).json();
  assert.equal(meta.renderInline, true);
  assert.match(meta.openUrl, /&open=1$/);
  assert.equal((await (await fileRequest('dashboard/index.html')).json()).renderUrl, meta.renderUrl, 'stable rendered URL');
  const url = `${base}/${meta.renderUrl}`;
  const rendered = await fetch(url);
  assert.equal(rendered.status, 200);
  assert.match(rendered.headers.get('content-security-policy'), /sandbox allow-scripts allow-popups;/);
  assert.doesNotMatch(rendered.headers.get('content-security-policy'), /allow-same-origin|allow-top-navigation/);
  const policy = rendered.headers.get('content-security-policy');
  assert.match(policy, /media-src data: blob: /);
  assert.doesNotMatch(policy, /(?:script|connect|frame)-src [^;]*data:/);
  assert.equal(await rendered.text(), dashboard);
  assert.equal(await (await fetch(`${base}/aios/${meta.renderUrl}`)).text(), dashboard);
  assert.equal((await fetch(new URL('data.json', url))).status, 200);
  assert.match(await (await fetch(new URL('nested/REPORT.md', url))).text(), /<h1>Nested report<\/h1>/);
  for (const [name, status] of [['.private.json', 403], ['escape.md', 403], ['private.db', 415], ['%2e%2e%2freport.md', 403], ['%5c..%5creport.md', 403]]) {
    assert.equal((await fetch(new URL(name, url))).status, status, name);
  }
  assert.equal((await fetch(url.replace(/\/render\/[^/]+\//, '/render/unknown/'))).status, 404);
  assert.equal((await fetch(url.replace('/s_files/', '/s_missing/'))).status, 404);
  assert.match((await fetch(`${base}/${meta.viewUrl}`)).headers.get('content-type'), /^text\/plain/, 'Source must not execute HTML');
  const large = await (await fileRequest('dashboard/large.html')).json();
  assert.equal(large.truncated, true, 'source preview is bounded');
  assert.equal(await (await fetch(`${base}/${large.renderUrl}`)).text(), largeHtml, 'rendered HTML is never truncated');
  assert.equal(await (await fetch(`${base}/${large.downloadUrl}`)).text(), largeHtml, 'Download really returns the entire file');

  const listeningRoom = await (await fileRequest('dashboard/listen.html')).json();
  const audioUrl = new URL('nested/示例%201.mp3', `${base}/aios/${listeningRoom.renderUrl}`);
  for (const [range, start, end] of [['0-1', 0, 1], ['96-191', 96, 191], ['-96', mp3.length-96, mp3.length-1], ['960-', 960, mp3.length-1]]) {
    const response = await fetch(audioUrl, { headers: { range: 'bytes=' + range } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/${mp3.length}`);
    assert.equal(response.headers.get('content-type'), 'audio/mpeg');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.match(response.headers.get('content-security-policy'), /sandbox allow-scripts/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), mp3.subarray(start, end + 1));
  }
  // MIME routing is independent of each browser's installed decoders.
  for (const [ext, mime] of Object.entries({ m4a: 'mp4', aac: 'aac', oga: 'ogg', opus: 'ogg', flac: 'flac', aiff: 'aiff' })) {
    const name = 'sample.' + ext;
    await writeFile(join(projectRoot, 'dashboard', name), Buffer.alloc(2));
    const standalone = await (await fileRequest('dashboard/' + name)).json();
    assert.equal(standalone.contentKind, 'audio');
    for (const location of [new URL(name, url), `${base}/${standalone.viewUrl}`]) {
      const probe = await fetch(location, { headers: { range: 'bytes=0-1' } });
      assert.equal(probe.status, 206, name);
      assert.equal(probe.headers.get('content-type'), 'audio/' + mime);
      await probe.arrayBuffer();
    }
  }
  const beyondEnd = await fetch(audioUrl, { headers: { range: `bytes=${mp3.length}-` } });
  assert.equal(beyondEnd.status, 416);
  assert.equal(beyondEnd.headers.get('content-range'), `bytes */${mp3.length}`);

  const checkPlayers = async root => {
    for (const id of ['embedded', 'speech', 'relative', 'long', 'blob']) {
      const player = root.locator('audio#' + id);
      const ok = await player.evaluate(async audio => {
        audio.muted = true;
        await audio.play();
        const seek = audio.id === 'long' ? 10 : 0;
        if (seek) audio.currentTime = seek;
        for (let i = 0; i < 100 && (audio.seeking || audio.currentTime <= seek); i++) {
          await new Promise(r => setTimeout(r, 50));
        }
        audio.pause();
        return !audio.error && !audio.seeking && audio.currentTime > seek;
      });
      assert.ok(ok, id + ' must advance playback in a sandboxed report');
    }
  };
  // Run the same controls through the direct URL and the real sandboxed preview
  // in both engines, including WebKit's initial two-byte media probe.
  // A real ZIP32 workbook larger than the source-view limit. Mix compressed
  // and stored parts, inline and shared strings, sparse rows and formulas.
  const workbookName = '预算 2026.XLSX';
  await git('python3', ['-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as z:
 z.writestr('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="预算" r:id="b"/><sheet name="Notes" r:id="a"/><sheet name="Hidden" state="hidden" r:id="a"/></sheets></workbook>')
 z.writestr('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="a" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/a.xml"/><Relationship Id="b" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/b.xml"/></Relationships>')
 z.writestr('xl/styles.xml', '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/></cellXfs></styleSheet>')
 z.writestr('xl/sharedStrings.xml', '<sst><si><r><t>预算</t></r><r><t>总额</t></r></si></sst>', zipfile.ZIP_STORED)
 z.writestr('xl/worksheets/b.xml', '<worksheet><sheetData><row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2" s="1"><v>45292</v></c><c r="D2" s="2"><f>1/4</f><v>0.25</v></c><c r="E2" t="b"><v>1</v></c><c r="F2"><f>2+3</f></c></row></sheetData></worksheet>')
 z.writestr('xl/worksheets/a.xml', '<worksheet><sheetData><row r="4"><c r="AA4" t="inlineStr"><is><t>&lt;img src=x onerror=alert(1)&gt;</t></is></c><c r="XFD4"><v>99</v></c></row></sheetData></worksheet>')
 z.writestr('xl/media/padding.bin', bytes(2*1024*1024), zipfile.ZIP_STORED)
`, join(projectRoot, workbookName)]);
  const book = await (await fileRequest(workbookName)).json();
  assert.equal(book.contentKind, 'spreadsheet');
  const rawBook = await fileRequest(workbookName, '&raw=1');
  assert.match(rawBook.headers.get('content-type'), /spreadsheetml/);
  assert.equal((await rawBook.arrayBuffer()).byteLength, book.bytes);
  assert.ok(book.bytes > 2 * 1024 * 1024);
  // Put a real PDF cross-reference table beyond the 2 MiB text preview cap.
  const pdfName = '季度报告.PDF';
  const commands = '0.1 0.2 0.23 rg 0 0 500 640 re f 0.5 0.85 0.78 rg BT /F1 26 Tf 32 562 Td (Quarterly report) Tj ET\n';
  const offsets = [];
  let pdf = '%PDF-1.4\n' + ('%' + ' '.repeat(120) + '\n').repeat(18000);
  for (const obj of ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Count 2/Kids [3 0 R 6 0 R]>>',
    '<</Type/Page/Parent 2 0 R/MediaBox [0 0 500 640]/Resources <</Font <</F1 4 0 R>>>>/Contents 5 0 R>>',
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>', `<</Length ${commands.length}>>\nstream\n${commands}endstream`,
    '<</Type/Page/Parent 2 0 R/MediaBox [0 0 500 640]/Resources <<>>>>']) {
    offsets.push(pdf.length);
    pdf += offsets.length + ' 0 obj\n' + obj + '\nendobj\n';
  }
  pdf += 'xref\n0 7\n0000000000 65535 f \n' + offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<</Size 7/Root 1 0 R>>\nstartxref\n' + pdf.length + '\n%%EOF\n';
  await writeFile(join(projectRoot, pdfName), pdf);
  const pdfMeta = await (await fileRequest(pdfName)).json();
  assert.equal(pdfMeta.contentKind, 'pdf');
  const rawPdf = await fileRequest(pdfName, '&raw=1');
  assert.equal(rawPdf.headers.get('content-type'), 'application/pdf');
  assert.match(rawPdf.headers.get('content-disposition'), /^inline/);
  assert.equal((await rawPdf.text()).length, pdf.length);
  const tail = await fetch(base + '/' + pdfMeta.viewUrl, { headers: { Range: 'bytes=-16' } });
  assert.equal(tail.status, 206);
  assert.equal(await tail.text(), pdf.slice(-16));
  const checkWorkbook = async page => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.evaluate(meta => window.openPreview(meta), book);
    const dialog = page.locator('dialog[open]');
    assert.deepEqual(await dialog.locator('.sheet-list button').allTextContents(), ['预算', 'Notes']);
    assert.deepEqual(await dialog.locator('tbody td').allTextContents(), ['预算总额', '', '2024-01-01', '25.00%', 'TRUE', '=2+3']);
    assert.equal(await dialog.locator('[data-file-open]').getAttribute('href'), book.previewUrl);
    assert.equal(await dialog.locator('a[download]').getAttribute('href'), book.downloadUrl);
    await dialog.getByRole('button', { name: 'Notes' }).click();
    await dialog.locator('table[aria-label=Notes]').waitFor();
    assert.equal(await dialog.locator('thead th').last().textContent(), 'AA');
    assert.equal(await dialog.locator('tbody td').last().textContent(), '<img src=x onerror=alert(1)>');
    assert.equal(await dialog.locator('img').count(), 0);
    assert.match(await dialog.locator('.sheet-note').textContent(), /Partial preview/);
    assert.ok(await dialog.locator('.sheet-grid').evaluate(el => el.scrollWidth > el.clientWidth && el.getBoundingClientRect().right <= 390));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    const tab = await page.context().browser().newPage();
    await tab.goto(base + '/aios/api/session/s_files/file?path=' + encodeURIComponent(workbookName) + '&open=1');
    await tab.locator('table[aria-label="预算"]').waitFor({ timeout: 6000 });
    assert.equal(await tab.locator('.workbook').evaluate(el => el.clientHeight === innerHeight), true);
    await tab.close();
    for (const bad of [{ bytes: 17 * 1024 ** 2 }, { downloadUrl: 'data:application/octet-stream,broken' }]) {
      await page.evaluate(meta => window.openPreview(meta), { ...book, ...bad });
      assert.match(await dialog.locator('[data-file-body]').textContent(), /Download the original/);
      assert.equal(await dialog.locator('a[download]').count(), 1);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    }
  };
  const checkAudioViews = async page => {
    page.setDefaultTimeout(15000);
    await page.goto(`${base}/aios/${listeningRoom.renderUrl}`);
    await checkPlayers(page);
    const fixture = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="styles.css"><div id="preview" class="file-preview-host"></div>
      <script type="module">
        import {mountFilePreview} from "./file-preview.js";
        import {createPreview} from "./common.js";
        window.openPreview = meta => {
          const preview = createPreview(meta.path);
          return mountFilePreview(preview.content, meta, preview);
        };
        window.mountPreview = meta => mountFilePreview(document.querySelector("#preview"), meta);
      </script>`;
    await page.route('**/__file-preview-test', route => route.fulfill({ contentType: 'text/html', body: fixture }));
    await page.goto(`${base}/aios/__file-preview-test`);
    await page.waitForFunction(() => window.mountPreview);
    await page.evaluate(meta => window.openPreview(meta), pdfMeta);
    const pdfDialog = page.getByRole('dialog', { name: pdfName });
    assert.equal(await pdfDialog.locator('[data-file-open]').getAttribute('href'), pdfMeta.viewUrl);
    assert.equal(await pdfDialog.locator('a[download]').getAttribute('href'), pdfMeta.downloadUrl);
    if (await pdfDialog.locator('object').count()) {
      const viewer = pdfDialog.locator('object[type="application/pdf"]');
      assert.equal(await viewer.getAttribute('data'), pdfMeta.viewUrl);
      assert.ok((await viewer.boundingBox()).height > 300);
    } else {
      const canvas = pdfDialog.locator('.pdf-page canvas');
      assert.equal(await canvas.evaluate(el => el.getContext('2d').getImageData(10, 10, 1, 1).data[1]), 51);
      await pdfDialog.getByRole('button', { name: 'Next page' }).click();
      await pdfDialog.locator('canvas[aria-label$="2 / 2"]').waitFor();
      await pdfDialog.getByRole('button', { name: 'Previous page' }).click();
      await pdfDialog.locator('canvas[aria-label$="1 / 2"]').waitFor();
    }
    if (process.env.AIOS_PDF_VISUAL_DIR) {
      await page.waitForTimeout(1600);
      await page.screenshot({ path: join(process.env.AIOS_PDF_VISUAL_DIR, page.context().browser().browserType().name() + '.png') });
    }
    await page.mouse.click(3, 3);
    await pdfDialog.waitFor({ state: 'detached' });
    await page.evaluate(meta => window.mountPreview(meta), listeningRoom);
    await checkPlayers(page.frameLocator('.file-render-frame'));
    await page.emulateMedia({ colorScheme: 'light' });
    const csvMeta = await (await fileRequest(managedCsv)).json();
    await page.evaluate(meta => window.mountPreview(meta), csvMeta);
    const host = page.locator('#preview');
    assert.deepEqual(await host.locator('th[scope=col]').allTextContents(), ['类型', '字词', '释义']);
    assert.equal(await host.locator('td').last().textContent(), '依法享有的资格');
    assert.equal(await host.locator('[data-file-open]').getAttribute('href'), csvMeta.previewUrl);
    await host.getByRole('button', { name: 'Raw', exact: true }).click();
    assert.equal(await host.locator('pre').textContent(), csvText);
    await host.getByRole('button', { name: 'Table', exact: true }).click();
    await host.locator('.sheet-grid').waitFor();
    assert.equal(await host.locator('.workbook').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(23, 26, 31)');
    const lightHtml = '<!doctype html><html><head><style>body{background:white;color:black}main{background:#eee}</style></head><body><main>Example</main></body></html>';
    await writeFile(join(projectRoot, 'dashboard', 'light.html'), lightHtml);
    const light = await (await fileRequest('dashboard/light.html')).json();
    const gate = Promise.withResolvers();
    await page.route('**/render/*/light.html', async route => { await gate.promise; await route.continue(); });
    await page.evaluate(meta => window.openPreview(meta), light);
    const loading = page.locator('dialog iframe');
    assert.equal(await loading.evaluate(el => getComputedStyle(el).opacity), '0');
    assert.equal(await page.locator('dialog .preview-content').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(23, 26, 31)');
    gate.resolve();
    await page.waitForSelector('dialog iframe:not([aria-busy])');
    const doc = page.frameLocator('dialog iframe');
    assert.deepEqual(await doc.locator('body').evaluate(el => [document.documentElement, el, el.firstElementChild]
      .map(node => getComputedStyle(node).backgroundColor)), ['rgb(23, 26, 31)', 'rgb(23, 26, 31)', 'rgb(34, 41, 48)']);
    assert.equal(await (await fetch(base + '/' + light.downloadUrl)).text(), lightHtml);
    await page.keyboard.press('Escape');
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    await checkWorkbook(page);
  };
  const webkitBrowser = await webkit.launch({ headless: true });
  try { await checkAudioViews(await webkitBrowser.newPage()); }
  finally { await webkitBrowser.close(); }

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await checkAudioViews(page);
    for (const width of [1440, 820, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(meta => window.mountPreview(meta), meta);
      const frame = page.frameLocator('.file-render-frame');
      await frame.locator('#data').filter({ hasText: 'Scripts and relative data loaded' }).waitFor();
      assert.equal(await frame.locator('h1').textContent(), 'Rendered dashboard');
      assert.equal(await frame.locator('body').evaluate(() => window.parentAccessible), false, 'sandbox cannot read/write AIOS parent');
      assert.equal(await frame.locator('body').evaluate(() => window.storageAccessible), false, 'sandbox cannot access AIOS local storage');
      await frame.locator('body').evaluate(() => new Promise(resolve => {
        const check = () => typeof window.apiAccessible === 'boolean' ? resolve() : setTimeout(check, 10); check();
      }));
      assert.equal(await frame.locator('body').evaluate(() => window.apiAccessible), false, 'preview scripts cannot call AIOS API');
      const box = await page.locator('.file-render-frame').boundingBox();
      assert.ok(box.width > 100 && box.x >= 0 && box.x + box.width <= width + 1, 'preview fits viewport');
      await page.locator('[data-file-mode="source"]').click();
      await page.locator('pre.asset-detail-text').waitFor();
      assert.equal(await page.locator('pre.asset-detail-text').textContent(), dashboard);
      assert.equal(await page.locator('.file-render-frame').count(), 0);
      await page.locator('[data-file-mode="rendered"]').click();
      await frame.locator('#data').filter({ hasText: 'Scripts and relative data loaded' }).waitFor();
    }
    // Exercise the exact same shared controls used in the real overlay. The
    // sandbox must keep its browsing context across native and fallback resize.
    await page.setViewportSize({ width: 1120, height: 760 });
    await page.mouse.move(1, 1);
    for (const native of [true, false]) {
      if (!native) await page.evaluate(() => { Element.prototype.requestFullscreen = undefined; });
      await page.evaluate(meta => window.openPreview(meta), meta);
      const dialog = page.locator('dialog[open]');
      const frame = dialog.locator('iframe');
      await dialog.frameLocator('iframe').locator('#data').filter({hasText:'Scripts and relative data loaded'}).waitFor();
      await frame.evaluate(el => { window.originalDocument = el.contentWindow; });
      const initial = await frame.boundingBox();
      await frame.hover();
      const toggle = dialog.locator('[data-file-full]');
      await toggle.click();
      await page.waitForFunction(() => document.querySelector('dialog .full'));
      assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), native);
      assert.deepEqual(await frame.boundingBox(), {x:0,y:0,width:1120,height:760});
      await page.mouse.move(1110, 4);
      await toggle.click();
      await page.waitForFunction(() => !document.querySelector('dialog .full'));
      assert.deepEqual(await frame.boundingBox(), initial);
      assert.ok(await frame.evaluate(el => window.originalDocument === el.contentWindow));
      await page.mouse.click(2, 2);
      assert.equal(await dialog.count(), 0);
    }
    const audioMeta = await (await fileRequest('preview.wav')).json();
    assert.equal(audioMeta.contentKind, 'audio');
    assert.equal(audioMeta.truncated, false);
    const fullAudio = await fetch(`${base}/${audioMeta.viewUrl}`);
    assert.equal(fullAudio.headers.get('content-type'), 'audio/wav');
    assert.equal(fullAudio.headers.get('x-aios-truncated'), null);
    assert.deepEqual(Buffer.from(await fullAudio.arrayBuffer()), audioBytes);
    const audioRange = await fetch(`${base}/${audioMeta.viewUrl}`, { headers: { range: 'bytes=0-43' } });
    assert.equal(audioRange.status, 206);
    assert.equal(audioRange.headers.get('content-range'), `bytes 0-43/${audioBytes.length}`);
    assert.deepEqual(Buffer.from(await audioRange.arrayBuffer()), audioBytes.subarray(0, 44));
    for (const width of [1440, 820, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(meta => window.mountPreview(meta), audioMeta);
      await page.waitForFunction(() => document.querySelector('audio')?.readyState >= 1);
      const player = page.locator('audio.asset-detail-audio');
      assert.equal(await player.getAttribute('controls'), '');
      assert.equal(await page.locator('[data-file-copy], [data-file-mode]').count(), 0, 'audio never exposes binary source as text');
      await player.evaluate(async audio => { await audio.play(); audio.currentTime = 2; });
      await page.waitForFunction(() => { const audio = document.querySelector('audio'); return !audio.paused && !audio.seeking && audio.currentTime >= 2; });
      const box = await player.boundingBox();
      assert.ok(box.width > 100 && box.x >= 0 && box.x + box.width <= width + 1, 'audio controls fit desktop, tablet, and phone');
      await player.evaluate(audio => audio.pause());
    }
    const tab = await browser.newPage();
    await tab.goto(`${base}/aios/${meta.renderUrl}`);
    await tab.waitForFunction(() => document.querySelector('#data').textContent.includes('loaded'));
    assert.equal(await tab.evaluate(() => window.storageAccessible), false, 'new-tab rendering retains CSP sandbox');
    const markdown = await (await fileRequest('report.md')).json();
    await page.evaluate(meta => window.mountPreview(meta), markdown);
    await page.frameLocator('.file-render-frame').locator('h1').filter({ hasText: 'Project report' }).waitFor();
    const linked = await (await fileRequest('dashboard/nested/LINKS.md')).json();
    await page.evaluate(meta => window.mountPreview(meta), linked);
    const documentFrame = page.frameLocator('.file-render-frame');
    await documentFrame.getByRole('link', { name: 'Dashboard', exact: true }).waitFor();
    assert.equal(await documentFrame.getByRole('link', { name: 'Hosted report', exact: true }).getAttribute('href'),
      hostedReport, 'rendered Markdown also preserves same-host web routes instead of mapping them to disk');
    for (const [name, expectedHeading] of [['Dashboard', 'Rendered dashboard'], ['Spaced', 'Space and Unicode report']]) {
      const popupPromise = page.waitForEvent('popup');
      await documentFrame.getByRole('link', { name, exact: true }).click();
      const popup = await popupPromise;
      await popup.locator('h1').filter({ hasText: expectedHeading }).waitFor();
      await popup.close();
    }
    const deniedHref = await documentFrame.getByRole('link', { name: 'Denied', exact: true }).getAttribute('href');
    assert.equal((await fetch(new URL(deniedHref, base))).status, 403, 'document links never bypass session file scope');
    const openResponse = await fileRequest('dashboard/index.html', '&open=1');
    assert.equal(openResponse.status, 200);
    assert.equal(await openResponse.text(), dashboard, 'direct open redirects through authorized rendered hosting');
    const legacy = await tab.goto(base + '/aios/' + meta.viewUrl);
    assert.equal(legacy.url(), base + '/aios/' + meta.renderUrl, 'old raw link opens the sandbox when navigated to');
    assert.match(legacy.headers()['content-security-policy'], /sandbox allow-scripts/);
    await tab.getByRole('heading', { name: 'Rendered dashboard' }).waitFor();
    const svg = await (await fileRequest('diagram.svg')).json();
    await page.evaluate(meta => window.mountPreview(meta), svg);
    await page.frameLocator('.file-render-frame').locator('svg text').waitFor();
    assert.equal(await page.locator('[data-file-mode="source"]').count(), 1, 'SVG supports rendered/source switching');
    await page.evaluate(meta => window.mountPreview({ ...meta, renderInline: false }), markdown);
    await page.locator('pre.asset-detail-text').waitFor();
    assert.equal(await page.locator('[data-file-open]').getAttribute('href'), markdown.renderUrl, 'unsupported inline renderer still offers rendered new tab');
  } finally { await browser.close(); }
}

// Videos are identified as previewable media and streamed with byte-range support. Range responses
// are essential for Safari/iOS seeking and avoid buffering a large generated movie in server memory.
{
  const response = await fileRequest('preview.mp4');
  assert.equal(response.status, 200);
  const meta = await response.json();
  assert.equal(meta.contentKind, 'video');
  assert.equal(meta.binary, false);
  assert.equal(meta.truncated, false);
  const rawUrl = `${base}/${meta.viewUrl}`;
  const range = await fetch(rawUrl, { headers: { range: 'bytes=2-5' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-type'), 'video/mp4');
  assert.equal(range.headers.get('accept-ranges'), 'bytes');
  assert.equal(range.headers.get('content-range'), `bytes 2-5/${videoBytes.length}`);
  assert.equal(range.headers.get('content-length'), '4');
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), videoBytes.subarray(2, 6));
  const suffix = await fetch(rawUrl, { headers: { range: 'bytes=-3' } });
  assert.equal(suffix.status, 206);
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), videoBytes.subarray(-3));
  const invalid = await fetch(rawUrl, { headers: { range: 'bytes=99-' } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), `bytes */${videoBytes.length}`);
}

// A session-mentioned temp artifact can be previewed and served raw.
{
  const response = await fileRequest(artifact);
  assert.equal(response.status, 200);
  const meta = await response.json();
  assert.equal(meta.path, artifact);
  assert.equal(meta.contentKind, 'image');
  const raw = await fetch(`${base}/${meta.viewUrl}`);
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('content-type'), 'image/png');
  assert.equal((await raw.arrayBuffer()).byteLength, 8);
  const missing = join(artifactRoot, 'not-written-yet.md');
  store.addMessage('s_files', 'out', 'reply', `Pending report: ${missing}`);
  assert.equal((await fileRequest(missing)).status, 404);
}

// AIOS-managed durable artifacts are scoped to their owning session and remain openable after its
// disposable scratch directory has been cleaned.
{
  const response = await fileRequest(managedArtifact);
  assert.equal(response.status, 200);
  const meta = await response.json();
  assert.equal(meta.path, managedArtifact);
  assert.equal(meta.contentKind, 'text');
}

// A full path explicitly reported by this session can be read from another Git-registered worktree of
// the same project. Merely being in that sibling worktree is insufficient without the exact mention.
{
  store.addMessage('s_files', 'out', 'reply', `Documentation: [secondary report](${linkedReport})`);
  const response = await fileRequest(linkedReport);
  assert.equal(response.status, 200);
  const meta = await response.json();
  assert.equal(meta.path, linkedReport);
  assert.equal(meta.contentKind, 'text');
  assert.equal((await fileRequest(linkedPrivate)).status, 403,
    'unmentioned files in a same-project sibling worktree remain private');
  const transcriptResponse = await fileRequest(transcriptReport);
  assert.equal(transcriptResponse.status, 200,
    'a path in this session’s bound native transcript is accepted even when absent from compact messages');
  assert.equal((await transcriptResponse.json()).path, transcriptReport);
}

// A bound native transcript can prove that the session operated in a separate standalone repository.
// Exact absolute and relative report links work; mention alone, an unmentioned sibling, or a broad
// sensitive workdir remains insufficient. The fixture stays outside the test checkout so a promotion
// subject materialized below the host temp root exercises the same standalone-repository policy.
{
  const response = await fileRequest(externalReport);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).path, externalReport);
  assert.equal((await fileRequest('research/relative.md')).status, 200);
  assert.equal((await fileRequest(externalPrivate)).status, 403);
  assert.equal((await fileRequest(mentionedOnly)).status, 403);
  assert.equal((await fileRequest('/etc/passwd')).status, 403);
  assert.equal((await fileRequest(externalMissing)).status, 404);
  assert.equal((await fileRequest('research/moved.md')).status, 404);

  const fileUrl = `file://${externalReport}`;
  assert.equal((await fileRequest(fileUrl)).status, 200);
  const homePath = `~/${relative(homedir(), externalReport)}`;
  assert.equal((await fileRequest(homePath)).status, 200);
  assert.equal((await fileRequest(`${externalReport}:42:7`)).status, 200);
}

// A successful structured patch receipt grants only that exact safe output, not its directory.
{
  assert.equal((await fileRequest(writtenOutput)).status, 200);
  assert.equal((await fileRequest(unwrittenOutput)).status, 403);
}

// Temp files not present in session evidence stay private. Project symlinks cannot escape the project
// root into that temp area either.
{
  store.addMessage('s_files', 'out', 'reply', `Different artifact: ${privateArtifact}.backup`);
  assert.equal((await fileRequest(privateArtifact)).status, 403);
  assert.equal((await fileRequest('escape.txt')).status, 403);
}

// Story markdown links are delegated into the same viewer instead of opening the host root in a tab.
{
  const src = readFileSync(new URL('../web/session.js', import.meta.url), 'utf8');
  assert.match(src, /story-body a\[href\]/);
  assert.match(src, /const href = link\.getAttribute\('href'\)/);
  assert.match(src, /const path = localFilePath\(href\)/);
  assert.match(src, /shouldUseFileViewer\(href, path\)/);
  assert.match(src, /openFileViewer\(path\)/);
  const preview = readFileSync(new URL('../web/file-preview.js', import.meta.url), 'utf8');
  assert.match(src, /mountFilePreview\(/, 'all viewers use the shared rendered/source controls');
  assert.match(preview, /meta\.contentKind === 'video'/);
  assert.match(preview, /<video class="asset-detail-video" controls playsinline preload="metadata"/);
  assert.match(src, /data-story-file/);
  assert.match(src, /window\.open\(url, '_blank', 'noopener,noreferrer'\)/, 'terminal web URLs open in a safe new tab');
  assert.match(preview, /target="_blank" rel="noopener noreferrer"/, 'file viewer offers a safe new-tab action');
}

console.log('session_file_viewer.test ok');
await runGit('worktree', 'remove', '--force', linkedRoot).catch(() => {});
await rm(linkedParent, { recursive: true, force: true });
await rm(externalParent, { recursive: true, force: true });
process.exit(0);
