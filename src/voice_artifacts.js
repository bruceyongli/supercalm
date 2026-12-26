// Collect Story destinations only. No directory walks, probes, or media reads
// before speech. Session file authorization stays with the existing file route.
import { renderMarkdown } from '../web/common.js';
import { isFileReference, localFilePath } from '../web/file-reference.js';

const kinds = [
  ['image', /\.(?:png|jpe?g|gif|webp|svg)$/i],
  ['audio', /\.(?:wav|wave|mp3|m4a|aac|ogg|oga|opus|flac|aiff?)$/i],
  ['video', /\.(?:mp4|m4v|mov|webm|ogv)$/i],
  ['document', /\.(?:pdf|html?|md|markdown)$/i],
];

export function briefingArtifacts(report, sessionId) {
  const cards = new Map();
  if (!report || !sessionId) return [];
  try {
    renderMarkdown(report.slice(0, 14000), { linkHref(href, { explicit, sandbox }) {
      if (cards.size >= 8 || !isFileReference(href)) return href;
      const path = localFilePath(href).replace(/^\.\//, '');
      if (!explicit && !sandbox && !/(^|\/)(?:session-artifacts|artifacts)\//.test(path)) return href;
      if (path.length > 1024 || /[\\:\x00-\x1f\x7f]|^\/\/|(?:^|\/)\.\.(?:\/|$)/.test(path)) return href;
      const owner = path.match(/\/(?:local-continuations|session-artifacts|attachments)\/(s_[\w-]+)\//);
      if (owner && owner[1] !== sessionId) return href;
      const kind = kinds.find(([, pattern]) => pattern.test(path))?.[0];
      if (kind) cards.set(path, { kind, path });
      return href;
    } });
  } catch { return []; } // A malformed report must never block the briefing.
  return [...cards.values()];
}

// The source-only fallback is read verbatim by Ming. Leave links on screen.
export function spokenReport(report) {
  return String(report || '').replace(/!?\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/g, ' ')
    .replace(/(?:^|\s|`)(?:sandbox:|file:\/\/)?(?:~?\/|\.\.?\/|\$AIOS_SESSION_ARTIFACTS\/)[^\s`]+/g, ' ');
}
