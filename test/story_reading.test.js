import assert from 'node:assert/strict';
import { markdownChartValues, markdownCodeHtml } from '../web/markdown-inline.js';

assert.deepEqual(markdownChartValues(['1,240.5 s', '2.2s', '0 s']), [1240.5, 2.2, 0]);
assert.deepEqual(markdownChartValues(['1%', '90%']), [1, 90]);
for (const invalid of [
  ['4 s'], ['0', '0'], ['100 MB', '250 GB'], ['1 ms', '2 s'], ['2GB', '2Gb'],
  ['10', 'unknown'], ['1/2', '0.5'], ['1', '-1'], ['10', '10%'], ['1,20', '1,000'],
  ['1', '9'.repeat(400)], Array(21).fill('100'),
]) assert.equal(markdownChartValues(invalid), null, 'preserve a non-comparable table');

const html = markdownCodeHtml('const text = "<script>bad()</script>"; // 123', 'typescript');
assert.match(html, /class="code-keyword">const/);
assert.match(html, /class="code-comment">\/\/ 123/);
assert.match(html, /&lt;script&gt;bad\(\)&lt;\/script&gt;/);
assert.doesNotMatch(html, /<script>/);
assert.match(markdownCodeHtml('- old\n+ new', 'diff'), /code-delete.*\n.*code-add/);
assert.equal(markdownCodeHtml('a && b < c', 'unknown'), 'a &amp;&amp; b &lt; c');
assert.equal(markdownCodeHtml('const '.repeat(5000), 'js'), 'const '.repeat(5000));
console.log('Story chart and code rendering passed');
