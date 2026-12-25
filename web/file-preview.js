import { glyph } from './workspace-ui.js';
import { escapeHtml, renderMarkdown } from './common.js';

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
  const textFile = !meta.binary && (Boolean(meta.renderUrl) || !['image', 'video', 'audio', 'pdf'].includes(meta.contentKind));
  const markdown = textFile && /\.(md|markdown)$/i.test(meta.path);
  const rendered = textFile && (meta.renderUrl ? meta.renderInline !== false : markdown);
  let mode = rendered ? 'rendered' : 'source', revision = 0, textPromise;
  const current = () => !signal?.aborted && isCurrent() && host.isConnected;
  const loadText = () => textPromise ||= fetch(meta.viewUrl, { signal }).then(r => {
    if (!r.ok) throw new Error(`Could not load source (HTTP ${r.status})`);
    return r.text();
  }).catch(error => { textPromise = null; throw error; });
  const openUrl = meta.renderUrl || meta.viewUrl;
  const control = (name, icon, attributes, link = false) => {
    const tag = link ? 'a' : 'button';
    const style = actions ? '' : ' class="btn ghost sm"';
    const label = actions ? (icon ? glyph(icon) : 'ZIP') : name;
    return `<${tag}${style} ${attributes} title="${name}" aria-label="${name}">${label}</${tag}>`;
  };
  const toolbar = document.createElement('div');
  toolbar.className = 'file-toolbar';
  toolbar.innerHTML = [
    rendered && control('Rendered', 'eye', 'type="button" data-file-mode="rendered"'),
    rendered && control('Source', 'code', 'type="button" data-file-mode="source"'),
    textFile && control('Copy source', 'copy', 'type="button" data-file-copy'),
    control(meta.renderUrl ? 'Open rendered' : 'Open tab', 'external',
      `data-file-open href="${escapeHtml(openUrl)}" target="_blank" rel="noopener noreferrer"`, true),
    control('Download', 'download', `href="${escapeHtml(meta.downloadUrl)}" download`, true),
    meta.renderUrl && /\.html?$/i.test(meta.path) && control('Download ZIP', null, `href="${escapeHtml(meta.renderUrl)}?zip=1" download`, true),
    '<span data-file-message role="status"></span>',
  ].filter(Boolean).join('');
  host.innerHTML = '<div class="asset-detail-body" data-file-body></div>';
  (actions || host).prepend(toolbar);
  const body = host.querySelector('[data-file-body]');
  const message = toolbar.querySelector('[data-file-message]');
  async function paint() {
    const rev = ++revision;
    for (const button of toolbar.querySelectorAll('[data-file-mode]')) {
      const on = button.dataset.fileMode === mode;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', String(on));
    }
    if (mode === 'rendered' && meta.renderUrl) {
      body.innerHTML = `<iframe class="file-render-frame" title="Rendered ${escapeHtml(meta.name || meta.path)}" ${markdown ? 'sandbox="allow-scripts allow-downloads allow-popups"' : 'sandbox="allow-scripts allow-popups"'} referrerpolicy="no-referrer" src="${escapeHtml(meta.renderUrl)}"></iframe>`;
      return;
    }
    if (meta.contentKind === 'image') { body.innerHTML = `<img class="asset-detail-image" src="${escapeHtml(meta.viewUrl)}" alt="${escapeHtml(meta.path)}">`; return; }
    if (meta.contentKind === 'video') { body.innerHTML = `<video class="asset-detail-video" controls playsinline preload="metadata" src="${escapeHtml(meta.viewUrl)}"></video>`; return; }
    if (meta.contentKind === 'audio') { body.innerHTML = `<audio class="asset-detail-audio" controls preload="metadata" aria-label="${escapeHtml(meta.name || meta.path)}" src="${escapeHtml(meta.viewUrl)}"></audio>`; return; }
    if (!textFile) { body.innerHTML = `<div class="asset-detail-file"><a href="${escapeHtml(openUrl)}" target="_blank" rel="noopener noreferrer">${meta.contentKind === 'pdf' ? 'Open PDF ↗' : 'Download file'}</a></div>`; return; }
    body.innerHTML = '<div class="workspace-empty">Loading source…</div>';
    try {
      const text = await loadText();
      if (!current() || rev !== revision) return;
      const note = meta.truncated ? '\n\n… Source truncated at 2 MB — download for the full file.' : '';
      body.innerHTML = mode === 'rendered' ? `<div class="md-view">${renderMarkdown(text)}</div>`
        : `<pre class="asset-detail-text">${escapeHtml(text + note)}</pre>`;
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
