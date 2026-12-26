import { escapeHtml } from './common.js';

const MAX_ROWS = 500, MAX_COLUMNS = 64, MAX_CELL = 4096;

// A quoted field may contain delimiters, escaped quotes and entire lines.
// Keep identifiers, percentages and leading zeros exactly as written.
export function parseDelimited(text, name, truncated = false) {
  text = text.replace(/^\uFEFF/, '');
  const sep = /^sep=([,;\t])(?:\r\n?|\n)/i.exec(text);
  if (sep) text = text.slice(sep[0].length);
  const delimiter = sep?.[1] || (/\.tsv$/i.test(name) ? '\t' : ',');
  const rows = [];
  let row = [], field = '', quoted = false, clipped = truncated, width = 0;
  function append(ch) {
    if (field.length < MAX_CELL) field += ch;
    else if (field.length === MAX_CELL) { field += '…'; clipped = true; }
  }
  function endField() {
    if (row.length < MAX_COLUMNS) row.push(field);
    else clipped = true;
    field = '';
  }
  function endRow() {
    endField();
    width = Math.max(width, row.length);
    rows.push(row);
    row = [];
  }
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (rows.length >= MAX_ROWS) { clipped = true; break; }
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') append(ch);
      else if (text[i + 1] === '"') { append('"'); i++; }
      else quoted = false;
    } else if (ch === '"' && !field) quoted = true;
    else if (ch === delimiter) endField();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
      start = i + 1;
    } else append(ch);
  }
  // A bounded source read can end anywhere inside a record.
  if (start < text.length && rows.length < MAX_ROWS && !truncated) endRow();
  return { rows, width, clipped, malformed: quoted && !truncated };
}

export function delimitedTable(text, name, truncated) {
  const { rows, width, clipped, malformed } = parseDelimited(text, name, truncated);
  const note = malformed ? 'Unclosed quote. Check Raw for the original data.'
    : clipped ? 'Partial preview · Up to 500 rows and 64 columns. Download for all data.' : '';
  const tr = (row, i) => {
    let html = '<tr><th scope="row">' + (i || '') + '</th>';
    for (let col = 0; col < width; col++) {
      const value = row[col] || '';
      const number = /^[+\-−]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(value);
      const cell = escapeHtml(value);
      html += !i ? '<th scope="col">' + cell + '</th>'
        : (number ? '<td class="numeric">' : '<td>') + cell + '</td>';
    }
    return html + '</tr>';
  };
  const table = rows.length ? '<table aria-label="' + escapeHtml(name) + '"><thead>' + tr(rows[0], 0)
    + '</thead><tbody>' + rows.slice(1).map((row, i) => tr(row, i + 1)).join('') + '</tbody></table>'
    : clipped ? 'No complete rows in preview.' : 'Empty file';
  return '<div class="workbook delimited"><div class="sheet-grid" tabindex="0">' + table
    + '</div><div class="sheet-note" role="status">' + note + '</div></div>';
}
