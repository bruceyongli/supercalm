// Some WebKit views advertise PDF support but leave embedded pages blank.
// Render only the requested page and keep the document on this device.
import { getDocument, GlobalWorkerOptions } from './vendor/pdfjs-6.5.438/pdf.mjs';
import { mediaPager } from './common.js';

const library = 'vendor/pdfjs-6.5.438/';
GlobalWorkerOptions.workerSrc = new URL('./' + library + 'pdf.worker.mjs', import.meta.url).href;
const resources = new URL(library, document.baseURI);

export async function showPdf(host, url, name, signal, fallback) {
  if (!host.isConnected || signal?.aborted) return;
  const task = getDocument({
    url: new URL(url, document.baseURI).href,
    cMapUrl: resources + 'cmaps/', standardFontDataUrl: resources + 'standard_fonts/',
    iccUrl: resources + 'iccs/', wasmUrl: resources + 'wasm/',
    isEvalSupported: false, maxImageSize: 32 * 1024 * 1024,
  });
  let active, revision = 0;
  const close = () => {
    revision++;
    active?.cancel();
    void task.destroy().catch(() => {});
  };
  signal?.addEventListener('abort', close, { once: true });
  const fail = () => {
    signal?.removeEventListener('abort', close);
    close();
    if (host.isConnected) host.replaceWith(fallback);
  };
  try {
    const pdf = await task.promise;
    if (signal?.aborted || !host.isConnected) return;
    const frame = document.createElement('div');
    frame.className = 'pdf-page';
    host.replaceChildren(frame);
    async function paint(index) {
      const token = ++revision;
      active?.cancel();
      frame.setAttribute('aria-busy', 'true');
      frame.textContent = 'Loading PDF…';
      try {
        const page = await pdf.getPage(index + 1);
        if (token !== revision) return;
        const size = page.getViewport({ scale: 1 });
        const scale = Math.min(2000 / size.width, 4096 / size.height, Math.sqrt(5000000 / (size.width * size.height)));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.setAttribute('aria-label', name + ' · ' + (index + 1) + ' / ' + pdf.numPages);
        active = page.render({ canvas, viewport });
        await active.promise;
        if (token !== revision) return;
        active = null;
        page.cleanup();
        frame.replaceChildren(canvas);
        frame.removeAttribute('aria-busy');
      } catch { if (token === revision) fail(); }
    }
    mediaPager(host, pdf.numPages, 0, paint, 'page');
    await paint(0);
  } catch { if (!signal?.aborted) fail(); }
}
