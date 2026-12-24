// The settings editor and the Knowledge panel share one CONTEXT.md. Keep its free-form body
// verbatim. Only decode a trailing section that we can losslessly re-encode, never arbitrary headings.
const marker = '<!-- supercalm:defaults';
const start = marker + ' -->\n';
const end = '<!-- /supercalm:defaults -->';
const fields = {
  practices: 'Working agreements',
  test: 'Test command',
  branch: 'Branch convention',
  acceptance: 'Acceptance criteria',
  evidence: 'Requested evidence',
};
export const launchLimit = 2400;
export const documentLimit = 20000;

export function projectDocument({ context = '', ...values }) {
  const entries = Object.entries(fields).filter(([field]) => values[field]);
  if (!entries.length) return context;
  const sections = entries.map(([key, title]) => {
    const value = values[key];
    if (value.includes(marker) || value.includes(end)) throw new Error('Remove the reserved Supercalm comment from the project defaults.');
    return marker + ':' + key + ' -->\n## ' + title + '\n' + value;
  });
  if (context.includes(marker) || context.includes(end)) throw new Error('Remove the reserved Supercalm comment from the context.');
  return context + (context ? '\n\n' : '') + start + sections.join('\n\n') + '\n' + end;
}

export function projectGuidance(doc = '') {
  if (!doc.includes(marker) && !doc.includes(end)) return { context: doc };
  const offset = doc.indexOf(start);
  const unrecognized = { context: doc, raw: true };
  if (offset < 0 || !doc.endsWith('\n' + end)) return unrecognized;
  const values = { context: doc.slice(0, Math.max(0, offset - 2)) };
  const body = doc.slice(offset + start.length, -end.length - 1);
  for (const section of body.split(/\n\n(?=<!-- supercalm:defaults:)/)) {
    const key = Object.keys(fields).find(k => section.startsWith(marker + ':' + k + ' -->\n'));
    if (!key) return unrecognized;
    values[key] = section.split('\n').slice(2).join('\n');
    if (['test', 'branch', 'evidence'].includes(key) && /[\r\n]/.test(values[key])) return unrecognized;
  }
  try { return projectDocument(values) === doc ? values : unrecognized; }
  catch { return unrecognized; }
}

// The storage markers are editor metadata. Exclude them from the bounded launch context so
// headings and values get the full character budget.
export function launchDocument(doc) {
  const values = projectGuidance(doc);
  if (values.raw) return doc.trim();
  return [values.context, ...Object.entries(fields).filter(([k]) => values[k])
    .map(([key, title]) => '## ' + title + '\n' + values[key])].filter(Boolean).join('\n\n').trim();
}
