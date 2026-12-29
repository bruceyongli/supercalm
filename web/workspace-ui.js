// Shared workspace controls. Icons have one weight and inherit their surrounding text color.
const paths = {
  eye: 'M2 12Q12 -3 22 12Q12 27 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  copy: 'M8 8h13v13H8zM4 16H3V3h13v1',
  external: 'M13 4h7v7M20 4 10 14M9 5H4v15h15v-5',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  file: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h4',
  folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  canvas: 'M5 2v20M19 2v20M2 5h20M2 19h20',
  edit: 'M5 15 16 4l4 4L9 19l-5 1zM13 7l4 4',
  pulse: 'M1 12h5l3-8 4.5 16 3.3-11 2.2 3H23',
  plus: 'M5 12h14M12 5v14',
  device: 'M3 4h18v13H3zM12 17v4m-4 0h8',
  story: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 6v14',
  terminal: 'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  split: 'M3 4h18v16H3zM12 4v16',
  search: 'M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0ZM15 15l6 6',
  tools: 'M4 4h6v6H4zM4 14h6v6H4zM14 4h6v6h-6zM14 17h6m-3-3v6',
  keyboard: 'M2 5h20v14H2zM6 9h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M6 12h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M8 15h8',
  draft: 'M4 5h16v12H9l-5 4zM8 9h8m-8 4h5',
  shield: 'M12 3l8 3v6q0 5-8 9-8-4-8-9V6zM9 12l2 2 4-4',
  down: 'M6 9l6 6 6-6',
  attach: 'M20 11l-9 9A6 6 0 0 1 3 12l10-10a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9',
  code: 'M8 6l-6 6 6 6M16 6l6 6-6 6m-3-14-2 16',
  branch: 'M5 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M5 19a2 2 0 1 0 4 0 2 2 0 1 0-4 0M15 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 7v10m0-1c0-6 10-1 10-9',
  check: 'M21 12a9 9 0 1 0-18 0 9 9 0 1 0 18 0ZM8 12l3 3 5-6',
  handoff: 'M5 20V5m-4 4 4-4 4 4m-4 9c1-7 14-3 14-12m-4 3 4-4 4 4',
  quote: 'M4 6h6v6l-4 6H4l2-6H4zM14 6h6v6l-4 6h-2l2-6h-2z',
};
export function glyph(name) {
  return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}

function quoteAuthor(name) {
  return /^[\p{L}\p{N} ._-]{1,60}$/u.test(name || '') ? name : 'Agent';
}

export function quotedPrompt(quote, draft) {
  if (!quote?.text) return draft;
  const author = quoteAuthor(quote.author);
  return `> **${author}**\n> ${quote.text.replace(/\r?\n/g, '\n> ')}\n\n${draft}`;
}

// The quote is separate from the editable draft and scoped to one session in this tab.
export function installQuote(root, id, input, storage) {
  const key = () => 'aios_quote_' + (typeof id === 'function' ? id() : id);
  const preview = root.querySelector('[data-quote-text]');
  let value;
  function set(next) {
    value = next?.text ? { text: String(next.text), author: quoteAuthor(next.author) } : null;
    root.hidden = !value;
    preview.textContent = value ? value.author + ': ' + value.text : '';
    preview.setAttribute('aria-expanded', 'false');
    try {
      if (value) (storage || sessionStorage).setItem(key(), JSON.stringify(value));
      else (storage || sessionStorage).removeItem(key());
    } catch { /* In-memory drafts still work with storage disabled. */ }
  }
  function restore() {
    try { set(JSON.parse((storage || sessionStorage).getItem(key()))); } catch { set(null); }
  }
  restore();
  preview.onclick = () => preview.setAttribute('aria-expanded', String(preview.getAttribute('aria-expanded') !== 'true'));
  root.querySelector('[data-unquote]').onclick = () => { set(null); input.focus(); };
  return { set, restore, get: () => value, format: draft => quotedPrompt(value, draft) };
}

export function installTemplates(root, select, fileInput, triggers, signal, closeSettings, custom) {
  const close = () => {
    root.hidden = true;
    triggers.forEach(btn => btn.setAttribute('aria-expanded', 'false'));
  };
  const icons = custom ? custom.map(([, , icon]) => icon) : ['search', 'code', 'branch', 'check', 'handoff'];
  const options = Array.from(select.options).slice(1);
  for (const option of custom ? options : [...options.filter(o => o.value !== '1'), ...options.filter(o => o.value === '1')]) {
    if (!custom && option.value === '1') {
      const more = document.createElement('details');
      more.innerHTML = '<summary>More templates</summary>';
      root.append(more);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = glyph(icons[Number(option.value)] || 'draft');
    button.append(option.textContent);
    button.onclick = () => {
      close();
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    };
    (!custom && option.value === '1' ? root.lastElementChild : root).append(button);
  }
  root.querySelector('[data-choose-files]').onclick = () => { close(); fileInput.click(); };
  triggers.forEach(btn => {
    btn.setAttribute('aria-label', 'Add files or insert a task template');
    btn.setAttribute('aria-controls', root.id);
    btn.onclick = () => {
      closeSettings();
      if (!root.hidden) return close();
      root.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
    };
  });
  document.addEventListener('click', e => {
    if (!root.contains(e.target) && !triggers.some(b => b.contains(e.target))) close();
  }, { signal, capture: true });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !root.hidden) {
      triggers.find(b => b.getAttribute('aria-expanded') === 'true')?.focus();
      close();
    }
  }, { signal });
  close();
}

// Use capture for feedback, then let an existing file or reference target handle its own drop first.
export function installPageDrop(shell, signal, hasFiles, receive, reveal) {
  const clear = () => shell.classList.remove('dropping-files');
  const over = event => {
    if (!hasFiles(event)) return;
    shell.classList.add('dropping-files');
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  document.addEventListener('dragenter', over, { signal });
  document.addEventListener('dragover', over, { signal });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) clear(); }, { signal });
  window.addEventListener('blur', clear, { signal });
  document.addEventListener('dragend', clear, { signal });
  document.addEventListener('drop', e => {
    clear();
    if (hasFiles(e)) reveal();
  }, { signal, capture: true });
  document.addEventListener('drop', e => {
    if (e.defaultPrevented || !hasFiles(e)) return;
    e.preventDefault();
    receive(e.dataTransfer);
  }, { signal });
}

export function installDivider(handle, main, shell, signal, initial=50) {
  let ratio = initial;
  const paint = value => {
    ratio = Math.max(32, Math.min(68, Math.round(value)));
    main.style.setProperty('--story-share', ratio + '%');
    handle.setAttribute('aria-valuenow', String(ratio));
  };
  if(initial!==50)paint(initial);
  handle.addEventListener('pointerdown', e => {
    if (e.button === 0) handle.setPointerCapture(e.pointerId);
  }, { signal });
  handle.addEventListener('pointermove', e => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    const box = main.getBoundingClientRect();
    const share = shell.classList.contains('stacked') ? (e.clientY-box.top)/box.height : (e.clientX-box.left)/box.width;
    paint(share * 100);
  }, { signal });
  handle.ondblclick = () => paint(initial);
  handle.onkeydown = e => {
    const delta = { ArrowLeft:-3, ArrowUp:-3, ArrowRight:3, ArrowDown:3 }[e.key];
    if (!delta && e.key !== 'Home') return;
    e.preventDefault();
    paint(delta ? ratio + delta : initial);
  };
}
