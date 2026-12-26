import { zipDirectory } from './zip-directory.js';

const MiB = 1024 * 1024, maxFile = 16 * MiB, maxRows = 500, maxColumns = 64;
const elements = (node, tag) => node.getElementsByTagNameNS('*', tag);
const first = (node, tag) => elements(node, tag)[0];
const invalid = () => { throw Error('Unsupported workbook'); };

// Check actual output too. Neither HTTP Content-Length nor ZIP sizes are trusted.
async function readBytes(stream, limit, signal) {
  const reader = stream.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) invalid();
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
  return data;
}

async function openArchive(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok || Number(response.headers.get('content-length')) > maxFile) {
    await response.body?.cancel();
    invalid();
  }
  const bytes = await readBytes(response.body, maxFile, signal);
  const view = new DataView(bytes.buffer);
  const directory = zipDirectory(view, 0, 2048);
  if (!directory || directory.entries.length !== directory.count) invalid();
  const entries = new Map(directory.entries.map(entry => [entry.name, entry]));
  if (entries.size !== directory.count) invalid();

  // Only internal XML parts are read. Sheet targets are archive keys, never URLs.
  return async function xml(path, optional = false) {
    const entry = entries.get(path);
    if (!entry && optional) return null;
    if (!entry || entry.flags & 1 || entry.size > 6 * MiB) invalid();
    const { offset, compressed, size, method } = entry;
    if (view.getUint32(offset, true) !== 0x04034b50 || view.getUint16(offset + 8, true) !== method) invalid();
    const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    if (start + compressed > bytes.length) invalid();
    let data = bytes.subarray(start, start + compressed);
    if (method === 8) {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      data = await readBytes(stream, size, signal);
    } else if (method !== 0) invalid();
    if (data.length !== size) invalid();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) invalid();
    let tags = 0;
    for (let i = text.indexOf('<'); i !== -1; i = text.indexOf('<', i + 1)) {
      if (++tags > 300000) invalid();
    }
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (first(doc, 'parsererror')) invalid();
    return doc;
  };
}

function richText(node) {
  return Array.from(elements(node, 't'), t => t.parentNode.localName === 'rPh' ? '' : t.textContent).join('');
}

function numberFormats(styles, date1904) {
  const xfs = styles && first(styles, 'cellXfs');
  if (!xfs) return [];
  if (xfs.children.length > 4096) invalid();
  const custom = new Map(Array.from(elements(styles, 'numFmt'), el =>
    [Number(el.getAttribute('numFmtId')), el.getAttribute('formatCode') || '']));
  return Array.from(xfs.children, xf => {
    const id = Number(xf.getAttribute('numFmtId'));
    const code = (custom.get(id) || '').split(';')[0].replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
    const date = (id >= 14 && id <= 17) || id === 22 || /[yd]/i.test(code);
    const time = (id >= 18 && id <= 22) || /[hs]/i.test(code);
    if (date || time) return n => {
      if (n < 0 || n > 2958465) return String(n);
      // Excel's 1900 calendar includes a fictitious leap day.
      const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, n < 60 ? 31 : 30);
      const stamp = new Date(epoch + Math.round(n * 86400) * 1000).toISOString();
      const day = !date1904 && Math.floor(n) === 60 ? '1900-02-29' : stamp.slice(0, 10);
      return [date && day, time && stamp.slice(11, 19)].filter(Boolean).join(' ');
    };
    const percent = id === 9 || id === 10 || code.includes('%');
    if (!percent && ![1,2,3,4].includes(id) && !/^(?:#,##)?0(?:\.0+)?$/.test(code)) return null;
    const digits = [2,4,10].includes(id) ? 2 : Math.min(12, code.match(/\.(0+)/)?.[1].length || 0);
    return new Intl.NumberFormat('en-US', {
      style: percent ? 'percent' : 'decimal', useGrouping: [3,4].includes(id) || code.includes(','),
      minimumFractionDigits: digits, maximumFractionDigits: digits,
    }).format;
  });
}

function cellValue(cell, strings, formats) {
  const type = cell.getAttribute('t');
  if (type === 'inlineStr') return richText(cell);
  const value = first(cell, 'v')?.textContent || '';
  const formula = first(cell, 'f')?.textContent;
  if (!value) return formula ? '=' + formula : '';
  if (type === 's') return strings[Number(value)] ?? invalid();
  if (type === 'b') return value === '1' ? 'TRUE' : 'FALSE';
  if (type && type !== 'n') return value;
  const format = formats[Number(cell.getAttribute('s'))];
  return format && Number.isFinite(Number(value)) ? format(Number(value)) : value;
}

function columnName(index) {
  return (index >= 26 ? columnName(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + index % 26);
}

function sheetTable(doc, name, strings, formats) {
  const data = first(doc, 'sheetData');
  if (!data) invalid();
  const rows = [];
  let width = 0, truncated = false, rowNumber = 0, textBudget = MiB;
  for (const row of data.children) {
    if (row.localName !== 'row') continue;
    rowNumber = Number(row.getAttribute('r')) || rowNumber + 1;
    if (rows.length === maxRows) { truncated = true; break; }
    const cells = [];
    let col = 0;
    for (const cell of row.children) {
      if (cell.localName !== 'c') continue;
      const ref = cell.getAttribute('r');
      if (ref) {
        const letters = /^([A-Z]{1,3})\d+$/.exec(ref)?.[1];
        if (!letters) invalid();
        col = [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
      }
      if (col >= maxColumns) { truncated = true; continue; }
      const value = cellValue(cell, strings, formats);
      if (value) {
        const limit = Math.min(4096, textBudget);
        const clipped = value.length > limit;
        if (clipped) truncated = true;
        textBudget -= Math.min(limit, value.length);
        const numeric = !cell.hasAttribute('t') || cell.getAttribute('t') === 'n';
        cells[col] = { text: clipped ? value.slice(0, limit) + '…' : value, numeric };
      }
      col++;
    }
    if (cells.length) rows.push({ rowNumber, cells });
    width = Math.max(width, cells.length);
    if (!textBudget) { truncated = true; break; }
  }
  const table = document.createElement('table');
  table.setAttribute('aria-label', name);
  const header = table.createTHead().insertRow();
  header.append(document.createElement('th'));
  for (let col = 0; col < width; col++) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = columnName(col);
    header.append(th);
  }
  const body = table.createTBody();
  for (const { rowNumber, cells } of rows) {
    const tr = body.insertRow(), th = document.createElement('th');
    th.scope = 'row';
    th.textContent = rowNumber;
    tr.append(th);
    for (let i = 0; i < width; i++) {
      const td = tr.insertCell(), cell = cells[i];
      if (!cell) continue;
      td.textContent = cell.text;
      if (cell.numeric) td.className = 'numeric';
    }
  }
  return { table: width ? table : null, truncated };
}

export async function showWorkbook(host, url, bytes, signal, current) {
  if (bytes > maxFile) {
    host.firstChild.textContent = 'Preview supports workbooks up to 16 MB. Download the original to see all sheets.';
    return;
  }
  const xml = await openArchive(url, signal);
  const book = await xml('xl/workbook.xml'), rels = await xml('xl/_rels/workbook.xml.rels');
  const paths = new Map();
  for (const rel of elements(rels, 'Relationship')) {
    if (rel.getAttribute('TargetMode') === 'External' || !rel.getAttribute('Type')?.endsWith('/worksheet')) continue;
    const target = rel.getAttribute('Target') || '';
    paths.set(rel.getAttribute('Id'), target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, ''));
  }
  const sheets = [];
  for (const sheet of elements(book, 'sheet')) {
    if (sheet.hasAttribute('state') && sheet.getAttribute('state') !== 'visible') continue;
    const id = Array.from(sheet.attributes).find(attr => attr.localName === 'id')?.value;
    if (paths.has(id)) sheets.push({ name: sheet.getAttribute('name'), path: paths.get(id) });
  }
  if (!sheets.length || sheets.length > 256) invalid();
  const shared = await xml('xl/sharedStrings.xml', true);
  const strings = shared ? Array.from(elements(shared, 'si'), richText) : [];
  const date1904 = ['1', 'true'].includes(first(book, 'workbookPr')?.getAttribute('date1904'));
  const formats = numberFormats(await xml('xl/styles.xml', true), date1904);
  if (!current()) return;
  host.innerHTML = '<div class="workbook"><div class="sheet-grid" tabindex="0"></div><div class="sheet-note" role="status"></div><div class="sheet-list" role="group" aria-label="Worksheets"></div></div>';
  const [grid, note, list] = host.firstChild.children;
  let turn = 0;
  async function select(sheet, button) {
    const revision = ++turn;
    for (const item of list.children) item.setAttribute('aria-pressed', String(item === button));
    grid.textContent = 'Reading sheet…';
    note.textContent = '';
    try {
      const doc = await xml(sheet.path);
      if (!current() || revision !== turn) return;
      const { table, truncated } = sheetTable(doc, sheet.name, strings, formats);
      grid.replaceChildren(table || (truncated ? 'No cells in the preview range.' : 'This sheet is empty.'));
      grid.scrollTo(0, 0);
      if (truncated) note.textContent = 'Partial preview · Up to 500 rows and 64 columns. Download for all data.';
    } catch {
      if (current() && revision === turn) grid.textContent = 'Cannot preview this sheet. Download the workbook to view it in Excel.';
    }
  }
  for (const sheet of sheets) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = sheet.name;
    button.onclick = () => select(sheet, button);
    list.append(button);
  }
  await select(sheets[0], list.firstChild);
}
