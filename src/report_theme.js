import { escapeHtml } from '../web/common.js';

export function reportPage(title, content) {
  return `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="dark"><meta name="theme-color" content="#171a1f">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>
    :root,body{color-scheme:dark;color:#e7e9ec;background:#171a1f}
    body{font:16px/1.65 system-ui,sans-serif;max-width:880px;margin:28px auto;padding:0 20px;overflow-wrap:anywhere}
    pre{overflow:auto;padding:16px;border-radius:10px;background:#0e1014}
    code{font:.88em/1.65 ui-monospace,monospace}
    :not(pre)>code{background:#8882;padding:.1em .35em;border-radius:5px}
    table{border-collapse:collapse;display:block;overflow:auto}
    th,td{padding:8px 12px;border:1px solid #343c45;text-align:left}
    th{background:#233738;color:#c2e6df;font-weight:600}
    td.numeric{text-align:right;font-variant-numeric:tabular-nums}
    img,video{max-width:100%}a{color:#93baff;text-underline-offset:3px}
    footer{margin-top:2rem;padding-top:1rem;border-top:1px solid #8884;font-size:14px}
    </style>${content}`;
}

// Run inside the existing opaque report sandbox. Read colors before writing
// styles so a light card and its text are adjusted together. Leave media alone.
function darkReport() {
  const root = document.documentElement;
  if (root.dataset.supercalmTheme === 'original') return;
  const brightness = color => {
    const rgb = color.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
    if (!rgb || Number(rgb[4]) < .5) return null;
    return .213 * rgb[1] + .715 * rgb[2] + .072 * rgb[3];
  };
  function adapt() {
    if (!document.body) return;
    const changes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let count = 0;
    do {
      const el = walker.currentNode;
      if (!(el instanceof HTMLElement) || /^(SCRIPT|STYLE|META|LINK|IMG|VIDEO|CANVAS)$/.test(el.tagName)) continue;
      const style = getComputedStyle(el);
      const bg = brightness(style.backgroundColor), fg = brightness(style.color);
      const gradient = style.backgroundImage;
      if (gradient.includes('gradient(') && !gradient.includes('url(') &&
          (gradient.match(/rgba?\([^)]+\)/g) || []).some(stop => brightness(stop) > 155)) {
        changes.push([el, 'background-image', 'none']);
      }
      if (bg > 155) changes.push([el, 'background-color', el === root || el === document.body ? '#171a1f' : '#222930']);
      if (fg !== null && fg < 115) changes.push([el, 'color', el.tagName === 'A' ? '#93baff' : '#e2e8f1']);
    } while (++count < 12000 && walker.nextNode());
    for (const [el, key, value] of changes) el.style.setProperty(key, value, 'important');
  }
  // Cover authored light styles while the browser is still parsing them.
  root.setAttribute('data-sc-loading', '');
  document.addEventListener('DOMContentLoaded', () => {
    root.removeAttribute('data-sc-loading');
    try { adapt(); }
    finally { if (parent !== window) parent.postMessage('supercalm:report-ready', '*'); }
  }, { once: true });
  window.addEventListener('load', adapt, { once: true });
}

const previewHead = Buffer.from(
  '<meta name="color-scheme" content="dark"><meta name="theme-color" content="#171a1f">' +
  '<style media="screen">html[data-sc-loading]{background:#171a1f!important}html[data-sc-loading] body{opacity:0!important}' +
  ':where(html){color-scheme:dark;background-color:#171a1f;color:#e7e9ec}' +
  ':where(a){color:#93baff}</style>' +
  '<script>(' + darkReport.toString() + ')()</script>'
);

// Preserve standards mode and document attributes. Buffer only the prologue,
// even for reports containing many megabytes of embedded audio or video.
export async function* themedHtml(stream) {
  let start = Buffer.alloc(0), inserted = false;
  function* insert() {
    const prefix = start.subarray(0, 4096).toString('latin1');
    const prologue = /^(?:\xef\xbb\xbf)?\s*(?:(?:<!--[\s\S]*?-->|<!doctype\s[^>]*>|<html\b[^>]*>|<head\b[^>]*>)\s*)*/i.exec(prefix)[0];
    yield start.subarray(0, prologue.length);
    if (!/<html\b[^>]*\bdata-supercalm-theme\s*=\s*["']?original\b/i.test(prologue)) yield previewHead;
    yield start.subarray(prologue.length);
    start = null;
  }
  for await (const chunk of stream) {
    if (inserted) { yield chunk; continue; }
    start = Buffer.concat([start, chunk]);
    if (start.length >= 4096) { yield* insert(); inserted = true; }
  }
  if (!inserted) yield* insert();
}
