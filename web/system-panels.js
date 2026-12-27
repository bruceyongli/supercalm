// Keep a single mounted copy of each section. Switching between them must not
// reset forms, selections, progress, or the position of the session rail.
export function systemPanels(page, { initial, onSelect } = {}) {
  const panels = [...page.querySelectorAll('[data-panel]')];
  const nav = page.querySelector('.sys-nav');
  const select = document.createElement('select');
  select.className = 'sys-picker';
  select.setAttribute('aria-label', nav.getAttribute('aria-label'));
  const links = panels.map(panel => {
    const link = document.createElement('a');
    link.setAttribute('href', '#' + panel.id);
    link.textContent = panel.dataset.panel;
    link.setAttribute('aria-controls', panel.id);
    nav.append(link);
    select.add(new Option(panel.dataset.panel, panel.id));
    return link;
  });
  nav.after(select);
  const scroller = page.closest('#view');
  function show(id, save = true) {
    const active = panels.find(p => p.id === id) || panels[0];
    for (const [index, panel] of panels.entries()) {
      panel.hidden = panel !== active;
      if (panel === active) links[index].setAttribute('aria-current', 'page');
      else links[index].removeAttribute('aria-current');
    }
    select.value = active.id;
    if (save) history.replaceState(history.state, '', location.pathname + location.search + '#' + active.id);
    if (scroller) scroller.scrollTop = 0;
    onSelect?.(active);
  }
  page.addEventListener('click', e => {
    const link = e.target.closest('a[href^="#"]');
    if (!link || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.button !== 0) return;
    const id = link.getAttribute('href').slice(1);
    if (!panels.some(p => p.id === id)) return;
    e.preventDefault();
    show(id);
  });
  select.onchange = () => show(select.value);
  show(location.hash.slice(1) || initial, false);
  return { show, panels, links, select };
}
