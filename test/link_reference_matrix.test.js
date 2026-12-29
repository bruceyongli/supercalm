import assert from 'node:assert/strict';
import { fileReferences, isFileReference, localFilePath, sessionFileLink } from '../web/file-reference.js';
import { renderMarkdown, renderLinkedText } from '../web/common.js';
import { safeLinkHref } from '../web/markdown-inline.js';

const host = 'box.example.test';
const sid = 's_report';
const output = '/Users/example/data/session-artifacts/s_report/报告 + 100%20/index.html';
const endpoint = 'api/session/s_report/file?path=' + encodeURIComponent(output);
for (const prefix of ['', './', '/', '/aios/', 'https://' + host + '/aios/', '//' + host + '/aios/']) {
  for (const query of ['', '&raw=1', '&open=1', '&amp;raw=1&amp;download=1']) {
    const href = prefix + endpoint + query;
    assert.deepEqual(sessionFileLink(href, sid, host), { path: output, download: query.includes('download') });
    assert.equal(isFileReference(href, host), false, 'requires a session match before unwrapping');
    assert.deepEqual(fileReferences('See ' + href).map(ref => ref.text), [href], 'one token including the query string');
  }
}
for (const bad of ['https://elsewhere.test/' + endpoint, 'https://' + host + ':444/' + endpoint,
  'https://user@' + host + '/' + endpoint, 'https://' + host + '/other/' + endpoint,
  endpoint.replace(sid, 's_other'), endpoint + '&path=x', endpoint + '&sharedFile=1',
  'api/session/s_report/render/token/page.html', 'api/session/s_report/file?path=',
  ...['../a.md','//remote/a.md','file:///a.md','api/session/s_other/file?path=a.md','/tmp/a\x00.md']
    .map(path => 'api/session/s_report/file?path=' + encodeURIComponent(path))]) {
  assert.equal(sessionFileLink(bad, sid, host), null, bad);
}
for (const [reference, path] of [
  ['sandbox:/Users/apple/单题复测/qwen.json', '/Users/apple/单题复测/qwen.json'],
  ['sandbox:/tmp/报告%20(最终).html#summary', '/tmp/报告 (最终).html'],
  ['sandbox:/tmp/100%2520.zip', '/tmp/100%20.zip'],
  ['/tmp/report.md:12:3', '/tmp/report.md'], ['docs/a.md#L20C4', 'docs/a.md'],
  ['./review.html?v=2#results', './review.html'],
  ['\u200c/Users/ann/saved-maps/Morph.html', '/Users/ann/saved-maps/Morph.html'],
  ['%E2%80%8C/Users/ann/saved-maps/Morph.html', '/Users/ann/saved-maps/Morph.html'],
  ['./a\u200cb.html', './a\u200cb.html'],
  ['docs/My%20report.md', 'docs/My report.md'], ['file:///tmp/My%20report.md', '/tmp/My report.md'],
  ['~/资料/报告.md', '~/资料/报告.md'], ['/tmp/report(final).html', '/tmp/report(final).html'],
  ['https://box.example.test/tmp/report.html', '/tmp/report.html'],
  ['https://box.example.test/Users/bb1/morph/report.html', '/Users/bb1/morph/report.html'],
  ['//box.example.test/private/tmp/report.wav', '/private/tmp/report.wav'],
  ['https://box.example.test/var/folders/ab/temporary/report.md', '/var/folders/ab/temporary/report.md'],
  ['https://box.example.test/home/operator/report.csv', '/home/operator/report.csv'],
  ['https://box.example.test/Volumes/Work/report.pdf', '/Volumes/Work/report.pdf'],
]) {
  assert.equal(localFilePath(reference, host), path);
  assert.ok(isFileReference(reference, host), reference);
}
// Sharing an AIOS hostname does not make a web route a path on disk. In
// particular, Tailscale can serve other projects alongside /aios. Keep unknown
// mounts as web links, regardless of file suffix, query, fragment or encoding.
for (const path of ['/morph-data/it41/report.html', '/docs/report.md', '/files/sample.wav',
  '/media/preview.mp4', '/reports/chart.svg', '/download/data.csv', '/unknown/report.html',
  '/tmp-reports/report.html', '/Users-guide/report.md', '/morph-data/报告%20最终.html?view=1#summary']) {
  for (const scheme of ['https://', 'http://', '//']) {
    const reference = `${scheme}${host}${path}`;
    assert.equal(localFilePath(reference, host), '', reference);
    assert.equal(isFileReference(reference, host), false, reference);
    assert.equal(fileReferences(`Open: ${reference}`)[0]?.text, reference, 'web URLs still linkify');
    assert.ok(renderMarkdown(`[Report](${reference})`).includes(`href="${reference}"`), 'preserve the original URL');
  }
}
for (const reference of ['https://box.example.test/aios/api/session/s/render/token/report.html',
  '/aios/api/session/s/file?path=docs/report.md&raw=1', 'api/session/s/render/token/report.html',
  'https://elsewhere.test/report.html', '#section', 'javascript:/tmp/evil.md:12']) {
  assert.equal(isFileReference(reference, host), false, reference);
}
for (const reference of ['/tmp/报告.md', '/tmp/report(final).html', 'docs/code.js:12', 'README',
  'https://example.test/a_(b)?x=1&y=2']) {
  assert.equal(fileReferences(`Result: (${reference}).`)[0]?.text, reference, reference);
}
assert.deepEqual(fileReferences('"/tmp/My report (final).md"').map(r => r.text), ['/tmp/My report (final).md']);
assert.equal(fileReferences('See $AIOS_SESSION_ARTIFACTS/folder/fix.patch')[0].text, '$AIOS_SESSION_ARTIFACTS/folder/fix.patch');
assert.doesNotMatch(renderMarkdown('A license on `feature/branch`.'), /<a /);
assert.deepEqual(fileReferences('v0.3.318 completed.')[0], undefined, 'versions are not file links');
for (const label of ['下载', '下載', 'Downloads']) {
  const path = label + ' → 小进 讲题 → 试卷 → 打开看前后对比.html';
  const body = '已放在「' + path + '」。';
  const target = '~/Downloads/小进 讲题/试卷/打开看前后对比.html';
  assert.deepEqual(fileReferences(body), [{ index: 4, text: path, target }]);
  assert.ok(renderMarkdown(body).includes('href="' + target + '"'));
}
for (const part of ['..', '.ssh', 'a/b', '%2e%2e', '']) {
  assert.ok(!fileReferences('「下载 → ' + part + ' → report.html」').some(ref => ref.target));
}

const examples = [
  ['[查看](sandbox:/Users/apple/单题复测.html)', '/Users/apple/单题复测.html'],
  ['[下载][archive]\n\n[archive]: sandbox:/tmp/我的%20报告.zip', '/tmp/我的%20报告.zip'],
  ['[Open](/tmp/report.html)', '/tmp/report.html'],
  ['[Open](</tmp/My report (final).html>)', '/tmp/My report (final).html'],
  ['[Open](/tmp/report(final).html "Report")', '/tmp/report(final).html'],
  ['[**Open**](/tmp/报告.md)', '/tmp/报告.md'],
  ['`/tmp/My report.md`', '/tmp/My report.md'],
  ['[Open][report]\n\n[report]: /tmp/report.html', '/tmp/report.html'],
  ['[report][]\n\n[report]: /tmp/report.html', '/tmp/report.html'],
  ['[report]\n\n[report]: /tmp/report.html', '/tmp/report.html'],
  ['<https://example.test/a_(b)>', 'https://example.test/a_(b)'],
];
for (const [markdown, href] of examples) {
  assert.ok(renderMarkdown(markdown).includes(`href="${href}"`), markdown);
}
const table = renderMarkdown('| Link | Notes |\n|---|---|\n| [Open](</tmp/My report.md>) | `a|b` and c\\|d |');
assert.match(table, /<td><a href="\/tmp\/My report.md"/);
assert.match(table, /<td><code>a\|b<\/code> and c\|d<\/td>/, 'literal pipes do not destroy table cells');
assert.equal((table.match(/<td>/g) || []).length, 2);
assert.match(renderMarkdown('- [Open](/tmp/report.md)\n\n> [Open](/tmp/report.md)'), /<blockquote>.*href=/s);
assert.match(renderLinkedText('Here: /tmp/report.md'), /href="\/tmp\/report.md"/);
for (const separator of [' ', '\n']) {
  const sample = `data/speech-eval-2026-10-01/samples/${separator}mandarin-voxcpm2.wav`;
  assert.match(renderLinkedText(sample), /href="data\/speech-eval-2026-10-01\/samples\/mandarin-voxcpm2\.wav"/);
}
assert.match(renderLinkedText('"/tmp/ leading-space.wav"'), /href="\/tmp\/ leading-space\.wav"/);
for (const extension of ['wav', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'aiff']) {
  assert.equal(fileReferences(`Listen: data/samples/mandarin.${extension}`)[0]?.text, `data/samples/mandarin.${extension}`);
}
assert.match(renderMarkdown('```html\n<a href="javascript:alert(1)">example</a>\n```'), /&lt;a href=/);
assert.match(renderLinkedText('Result: sandbox:/tmp/单题复测.zip'), /href="\/tmp\/单题复测.zip"/);
for (const href of ['sandbox://remote/file.md', 'sandbox:/%2Fremote/file.md', 'sandbox:/%5chost/file.md',
  'sandbox:/api/file.md', 'sandbox:/aios/api/file.md', 'sandbox:/tmp/%2e%2e/api/file.md', 'sandbox:/tmp/bad%00.zip',
  'sandbox:https://example.com/file.md', 'sandbox:relative.md', 'sandbox:/https://example.com/file.md']) {
  assert.equal(isFileReference(href), false, href);
  assert.equal(safeLinkHref(href), null, href);
  assert.doesNotMatch(renderMarkdown(`[bad](${href})`), /<a /, href);
}
for (const href of ['javascript:alert(1)', 'javascript:/tmp/evil.md:12', 'data:text/html,x', 'vbscript:msgbox(1)', 'java\nscript:alert(1)', 'file://elsewhere/tmp/a.md']) {
  assert.equal(safeLinkHref(href), null, href);
  assert.doesNotMatch(renderMarkdown(`[bad](${href})`), /<a /, href);
}
const unsafe = renderMarkdown('[<img src=x onerror=alert(1)>](/tmp/report.md) <script>alert(1)</script>');
assert.doesNotMatch(unsafe, /<img|<script|href="javascript:/);
assert.equal((renderMarkdown('[Open `docs/a.md`](/tmp/b.md)').match(/<a /g) || []).length, 1, 'no nested anchors');
console.log('link_reference_matrix: paths, Markdown structures, web routes, and unsafe schemes passed');
