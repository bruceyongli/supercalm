import assert from 'node:assert/strict';
import { parseDelimited, delimitedTable } from '../web/delimited.js';
import { themedHtml } from '../src/report_theme.js';

const csv = '\ufeff组,值,说明,空\r\n单路,0007,"中英文, ""hello""\r\n下一行",\r\n并发,-3.10%,<script>,';
const { rows, width, clipped } = parseDelimited(csv, 'Test.CSV');
assert.equal(width, 4);
assert.equal(clipped, false);
assert.deepEqual(rows, [['组','值','说明','空'], ['单路','0007','中英文, "hello"\r\n下一行',''], ['并发','-3.10%','<script>','']]);
assert.deepEqual(parseDelimited('x\ty\r1\t"2\t3"', 'x.tsv').rows, [['x','y'], ['1','2\t3']]);
assert.deepEqual(parseDelimited('sep=;\na;b\n1;2\n', 'x.csv').rows, [['a','b'], ['1','2']]);
assert.equal(parseDelimited('a\nb\ncut', 'x.csv', true).rows.length, 2);
assert.equal(parseDelimited('a\n'.repeat(510), 'x.csv').rows.length, 500);
assert.equal(parseDelimited(','.repeat(200), 'x.csv').width, 64);
assert.match(delimitedTable('a\n' + 'b'.repeat(5000), 'y.csv'), /Partial preview/);
assert.match(delimitedTable('a\n"oops', 'y.csv'), /Unclosed quote/);
assert.doesNotMatch(delimitedTable(csv, '"><img onerror=bad>.csv'), /<script>|<img/);

async function streamed(html) {
  const chunks = [];
  for await (const chunk of themedHtml([Buffer.from(html.slice(0, 2)), Buffer.from(html.slice(2))])) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}
const optOut = '<!doctype html><html data-supercalm-theme="original"><body style="background:white">Original';
assert.equal(await streamed(optOut), optOut);
const start = '<!doctype html><html lang="zh"><head>';
const end = '<title>测试</title></head><body>' + '正文'.repeat(10000);
const themed = await streamed(start + end);
assert.ok(themed.startsWith(start + '<meta name="color-scheme" content="dark">'));
assert.ok(themed.endsWith(end));
console.log('Delimited data, bounds, escaping, HTML streaming and original theme passed');
