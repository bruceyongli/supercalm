import { createPreview } from './common.js';
import { mountFilePreview } from './file-preview.js';

const parent = document.querySelector('.workbook-page');
const query = new URLSearchParams(location.search);
const id = query.get('session'), path = query.get('path');
try {
  if (!/^[\w-]+$/.test(id || '') || !/\.(xlsx|csv|tsv)$/i.test(path)) throw Error();
  const response = await fetch('api/session/' + id + '/file?path=' + encodeURIComponent(path));
  if (!response.ok) throw Error();
  const meta = await response.json();
  if (!/\.(xlsx|csv|tsv)$/i.test(meta.name)) throw Error();
  document.title = meta.name + ' · SuperCalm';
  parent.replaceChildren();
  const preview = createPreview(meta.name, { inline: true, parent });
  await mountFilePreview(preview.content, { ...meta, previewUrl: null }, preview);
} catch {
  parent.textContent = 'Could not open this spreadsheet. Check the file link and session access.';
}
