import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { documentLimit, launchLimit, projectDocument, projectGuidance } from '../web/project-guidance.js';

const plain = '\n\n# Existing notes\r\n\r\n## Working agreements\r\n\r\nKeep `special` whitespace.  \r\n';
const defaults = {
  practices: 'Keep tasks small.\n\nReview each change.',
  test: 'npm test',
  branch: 'One branch per task',
  acceptance: 'Preserve the original scores.\nCheck the launch time.',
  evidence: 'Test log',
};
assert.deepEqual(projectGuidance(plain), { context: plain });
for (const context of ['', plain, 'Only one line', '## Development\n\n\n']) {
  const source = { context, ...defaults };
  const doc = projectDocument(source);
  assert.deepEqual(projectGuidance(doc), source);
  assert.equal(projectDocument({ context: projectGuidance(doc).context }), context);
  assert.equal(projectDocument(projectGuidance(doc)), doc);
  assert.equal(projectGuidance(projectDocument({ ...source, practices: '' })).test, defaults.test);
  for (const damaged of [doc + '\nUnmanaged notes', doc.slice(0, -4), doc + doc, doc.replace('## Test command', '## Edited')]) {
    assert.deepEqual(projectGuidance(damaged), { context: damaged, raw: true });
    assert.equal(projectDocument(projectGuidance(damaged)), damaged);
  }
}
assert.throws(() => projectDocument({ ...defaults, practices: '<!-- supercalm:defaults -->' }), /reserved/);
assert.throws(() => projectDocument({ ...defaults, context: '<!-- \/supercalm:defaults -->' }), /reserved/);

const data = mkdtempSync(join(tmpdir(), 'supercalm-project-guidance-'));
process.env.AIOS_DATA = data;
try {
  const { getContext, saveContextEdit, contextBlock, generateContext } = await import('../src/context_doc.js');
  const project = 'p_fixture';
  const doc = projectDocument({ context: plain, ...defaults });
  saveContextEdit(project, { doc }, '');
  assert.equal(getContext(project).doc, doc);
  assert.match(contextBlock(project), /npm test/);
  assert.doesNotMatch(contextBlock(project), /supercalm:defaults/);
  assert.throws(() => saveContextEdit(project, { doc: 'overwrite' }, ''), { status: 409 });
  await assert.rejects(generateContext({ id: project }, { expectedDoc: '' }), { status: 409 });
  assert.throws(() => saveContextEdit(project, { doc: 'a'.repeat(documentLimit + 1) }, doc), { status: 413 });
  assert.equal(getContext(project).doc, doc);
  saveContextEdit(project, { enabled: false }, doc);
  assert.equal(contextBlock(project), null);
  const long = 'a'.repeat(launchLimit) + 'beyond';
  saveContextEdit(project, { doc: long, enabled: true }, doc);
  assert.ok(!contextBlock(project).includes('beyond'));
  assert.equal(getContext(project).doc, long);
  saveContextEdit(project, { doc: plain }); // legacy clients can still save without an expected value
  assert.equal(getContext(project).doc, plain);
} finally {
  rmSync(data, { recursive: true, force: true });
}
console.log('project_guidance.test ok');
