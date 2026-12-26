import { delimitedTable } from './delimited.js';
import { zipDirectory } from './zip-directory.js';
import { glyph } from './workspace-ui.js';
import { escapeHtml, renderMarkdown } from './common.js';

// Read only a bounded tail of a ZIP. Never extract entries or navigate to
// names supplied by the archive. Large directories and ZIP64 fall back to save.
async function zipListing(meta, signal) {
  const start = Math.max(0, meta.bytes - 512 * 1024);
  const response = await fetch(meta.downloadUrl, { signal, headers: { Range: `bytes=${start}-${meta.bytes - 1}` } });
  if (!response.ok || (start && response.status !== 206) || Number(response.headers.get('content-length')) !== meta.bytes - start) {
    await response.body?.cancel();
    return null;
  }
  const data = new DataView(await response.arrayBuffer());
  const directory = zipDirectory(data, start, 200);
  if (!directory) return null;
  const { count, entries } = directory;
  const names = entries.map(entry => entry.name);
  if (count > names.length) names.push(`… ${count - names.length} more`);
  return [`ZIP · ${count} ${count === 1 ? 'entry' : 'entries'}`, '', ...names].join('\n');
}

export async function previewWorkbook(body, url, bytes, signal, current) {
  body.innerHTML = '<div class="asset-detail-file" role="status">Reading workbook…</div>';
  try {
    const { showWorkbook } = await import('./workbook-preview.js');
    if (current()) await showWorkbook(body, url, bytes, signal, current);
  } catch {
    if (current()) body.firstChild.textContent = 'Workbook preview unavailable. Download the original to open it in Excel.';
  }
}

export function previewPdf(body, url, name, signal) {
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'Open PDF ↗';
  const fallback = document.createElement('div');
  fallback.className = 'asset-detail-file';
  fallback.append(link);
  if (navigator.pdfViewerEnabled === false || (navigator.userAgent.includes('AppleWebKit') && !/Chrome\/|Chromium\//.test(navigator.userAgent))) {
    const host = document.createElement('div');
    host.className = 'pdf-reader';
    host.tabIndex = 0;
    host.textContent = 'Loading PDF…';
    body.replaceChildren(host);
    return import('./pdf-preview.js').then(({ showPdf }) => showPdf(host, url, name, signal, fallback))
      .catch(() => host.replaceWith(fallback));
  }
  const viewer = document.createElement('object');
  viewer.className = 'attachment-pdf';
  viewer.type = 'application/pdf';
  viewer.setAttribute('aria-label', name);
  viewer.data = url;
  viewer.append(fallback);
  body.replaceChildren(viewer);
}

// Shared by clicked report/terminal links and the Files/Preview workspaces.
export function mountFilePreview(host, meta, { signal, isCurrent = () => true, actions } = {}) {
  const stopMedia = () => host.querySelectorAll('audio, video').forEach(media => media.pause());
  stopMedia();
  signal?.addEventListener('abort', stopMedia, { once: true });
  if (meta.contentKind === 'directory') {
    host.innerHTML = '<div class="asset-detail-body md-view">' + (meta.links.map(link =>
      '<p><a target="_blank" rel="noopener noreferrer" href="' + escapeHtml(link.url) + '">' + escapeHtml(link.name) + '</a></p>'
    ).join('') || 'No shared files in this folder.') + '</div>';
    return;
  }
  const workbook = /\.xlsx$/i.test(meta.name || meta.path);
  const textFile = !workbook && !meta.binary && (Boolean(meta.renderUrl) || !['image', 'video', 'audio', 'pdf'].includes(meta.contentKind));
  const delimited = textFile && /\.(csv|tsv)$/i.test(meta.name || meta.path);
  const markdown = textFile && /\.(md|markdown)$/i.test(meta.path);
  const rendered = textFile && (meta.renderUrl ? meta.renderInline !== false : markdown || delimited);
  let mode = rendered ? 'rendered' : 'source', revision = 0, textPromise;
  const current = () => !signal?.aborted && isCurrent() && host.isConnected;
  const loadText = () => meta.previewText ?? (textPromise ||= fetch(meta.viewUrl, { signal }).then(r => {
    if (!r.ok) throw new Error(`Could not load source (HTTP ${r.status})`);
    return r.text();
  }).catch(error => { textPromise = null; throw error; }));
  const openUrl = meta.previewUrl || meta.renderUrl || meta.viewUrl;
  const control = (name, icon, attributes, link = false) => {
    const tag = link ? 'a' : 'button';
    const style = actions ? '' : ' class="btn ghost sm"';
    const label = actions && icon ? glyph(icon) : actions && name === 'Download ZIP' ? 'ZIP' : name;
    return `<${tag}${style} ${attributes} title="${name}" aria-label="${name}">${label}</${tag}>`;
  };
  const toolbar = document.createElement('div');
  toolbar.className = delimited ? 'file-toolbar delimited-tools' : 'file-toolbar';
  toolbar.innerHTML = [
    rendered && control(delimited ? 'Table' : 'Rendered', delimited ? null : 'eye', 'type="button" data-file-mode="rendered"'),
    rendered && control(delimited ? 'Raw' : 'Source', delimited ? null : 'code', 'type="button" data-file-mode="source"'),
    textFile && control('Copy source', 'copy', 'type="button" data-file-copy'),
    openUrl && (!(workbook || delimited) || meta.previewUrl) && control(meta.renderUrl ? 'Open rendered' : 'Open tab', 'external',
      `data-file-open href="${escapeHtml(openUrl)}" target="_blank" rel="noopener noreferrer"`, true),
    meta.downloadUrl && control('Download', 'download', `href="${escapeHtml(meta.downloadUrl)}" download`, true),
    meta.renderUrl && /\.html?$/i.test(meta.path) && control('Download ZIP', null, `href="${escapeHtml(meta.renderUrl)}?zip=1" download`, true),
    '<span data-file-message role="status"></span>',
  ].filter(Boolean).join('');
  host.innerHTML = '<div class="asset-detail-body" data-file-body></div>';
  (actions || host).prepend(toolbar);
  const body = host.querySelector('[data-file-body]');
  const message = toolbar.querySelector('[data-file-message]');
  let pendingFrame;
  async function paint() {
    pendingFrame?.abort();
    const rev = ++revision;
    for (const button of toolbar.querySelectorAll('[data-file-mode]')) {
      const on = button.dataset.fileMode === mode;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', String(on));
    }
    if (mode === 'rendered' && meta.renderUrl) {
      body.innerHTML = `<iframe class="file-render-frame" aria-busy="true" title="Rendered ${escapeHtml(meta.name || meta.path)}" ${markdown ? 'sandbox="allow-scripts allow-downloads allow-popups"' : 'sandbox="allow-scripts allow-popups"'} referrerpolicy="no-referrer" src="${escapeHtml(meta.renderUrl)}"></iframe>`;
      // WebKit paints an opaque white about:blank even on a dark iframe.
      // Reveal on DOM readiness, without waiting for embedded media to finish.
      const frame = body.firstElementChild;
      const pending = pendingFrame = new AbortController();
      const lifetime = signal ? AbortSignal.any([signal, pending.signal]) : pending.signal;
      const reveal = () => {
        pending.abort();
        if (current() && rev === revision) frame.removeAttribute('aria-busy');
      };
      frame.addEventListener('load', reveal, { signal: lifetime });
      window.addEventListener('message', event => {
        if (event.source === frame.contentWindow && event.data === 'supercalm:report-ready') reveal();
      }, { signal: lifetime });
      return;
    }
    if (meta.contentKind === 'image') { body.innerHTML = `<img class="asset-detail-image" src="${escapeHtml(meta.viewUrl)}" alt="${escapeHtml(meta.path)}">`; return; }
    if (meta.contentKind === 'video') { body.innerHTML = `<video class="asset-detail-video" controls playsinline preload="metadata" src="${escapeHtml(meta.viewUrl)}"></video>`; return; }
    if (meta.contentKind === 'audio') { body.innerHTML = `<audio class="asset-detail-audio" controls preload="metadata" aria-label="${escapeHtml(meta.name || meta.path)}" src="${escapeHtml(meta.viewUrl)}"></audio>`; return; }
    if (meta.contentKind === 'pdf') return previewPdf(body, meta.viewUrl, meta.name || meta.path, signal);
    if (workbook) return previewWorkbook(body, meta.downloadUrl, meta.bytes, signal, current);
    if (meta.binary && /\.zip$/i.test(meta.path)) {
      body.innerHTML = '<div class="workspace-empty">Reading ZIP contents…</div>';
      const listing = await zipListing(meta, signal).catch(() => null);
      if (!current() || rev !== revision) return;
      if (listing) {
        const pre = document.createElement('pre');
        pre.className = 'asset-detail-text';
        pre.textContent = listing;
        body.replaceChildren(pre);
        return;
      }
      body.innerHTML = `<div class="asset-detail-file">ZIP preview unavailable. <a href="${escapeHtml(meta.downloadUrl)}" download>Download ZIP</a></div>`;
      return;
    }
    if (!textFile) { body.innerHTML = `<div class="asset-detail-file"><a href="${escapeHtml(openUrl)}" target="_blank" rel="noopener noreferrer">Download file</a></div>`; return; }
    if (!textPromise && meta.previewText == null) body.innerHTML = '<div class="workspace-empty">Loading…</div>';
    try {
      const text = await loadText();
      if (!current() || rev !== revision) return;
      if (mode === 'rendered') {
        body.innerHTML = delimited ? delimitedTable(text, meta.name || meta.path, meta.truncated)
          : '<div class="md-view">' + renderMarkdown(text) + '</div>';
      } else {
        const pre = document.createElement('pre');
        pre.className = 'asset-detail-text';
        pre.textContent = text;
        body.replaceChildren(pre);
        if (meta.truncated) {
          const note = document.createElement('div');
          note.className = 'sheet-note';
          note.textContent = 'Partial source. Download for the full file.';
          body.append(note);
        }
      }
      host.scrollTop = 0;
    } catch (error) {
      if (current() && rev === revision) body.innerHTML = `<div class="workspace-empty">${escapeHtml(error.message)}</div>`;
    }
  }
  toolbar.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button || !current()) return;
    if (button.dataset.fileMode) { mode = button.dataset.fileMode; void paint(); }
    else if (button.hasAttribute('data-file-copy')) {
      try { const text = await loadText(); if (!current()) return; await navigator.clipboard.writeText(text); message.textContent = 'Copied'; }
      catch { if (current()) message.textContent = 'Copy failed — select source manually'; }
      clearTimeout(message.timer);
      message.timer = setTimeout(() => { message.textContent = ''; }, 2200);
    }
  }, { signal });
  return paint();
}
