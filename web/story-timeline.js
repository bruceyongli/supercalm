// The margin owns its own scroller. Only an explicit jump or a request for
// older turns can bring the preview page into the conversation.
const excerpt = text => String(text || '').slice(0, 420)
  .replace(/!?\[([^\]]*)\]\([^)]+\)/g,'$1').replace(/^(?:#+|>)\s*/gm,'')
  .replace(/\*\*|__|`/g,'').replace(/\s+/g,' ').trim();
const gap = ms => ms >= 86400000 ? 14 : ms >= 3600000 ? 8 : ms >= 600000 ? 4 : 0;

export function installTimeline({ panel, feed, sessionId, signal, key, state, outline, older, jump }) {
  const nav = document.createElement('nav');
  nav.className = 'story-timeline';
  nav.setAttribute('aria-label','Conversation history');
  nav.setAttribute('aria-live','off');
  nav.hidden = true;
  nav.innerHTML = `
    <div class="story-bars"><button type="button" class="story-more" aria-label="Load earlier turns"></button></div>
    <div class="story-peek" hidden>
      <button type="button" class="story-go"><strong></strong><span></span></button>
      <button type="button" class="story-save" aria-label="Bookmark this turn">
        <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" fill="none"><path d="M5 5q0-2 2-2h10q2 0 2 2v15q0 1-1 .5L12 17l-6 3.5Q5 21 5 20Z"/></svg>
      </button>
    </div>`;
  panel.append(nav);
  const bars = nav.querySelector('.story-bars'), more = bars.firstElementChild;
  const card = nav.querySelector('.story-peek'), go = card.querySelector('.story-go'), save = card.querySelector('.story-save');
  const storage = 'aios_story_marks_' + sessionId;
  let marks = new Set();
  try { marks = new Set(JSON.parse(localStorage.getItem(storage) || '[]')); } catch {}
  let buttons = new Map(), loaded = [], active, current, preview, source, loading, expanding = false;
  let timer, frame, initial = true, touch, pointer, clicked, lastWheel = 0, selection = 0;
  const valid = () => !signal.aborted && nav.isConnected && panel.contains(feed);
  const visible = () => valid() && !document.hidden && !panel.hidden && feed.clientHeight > 0;
  const close = () => {
    active?.removeAttribute('data-hover');
    active = null;
    card.hidden = true;
    for (const b of bars.querySelectorAll('[data-near]')) b.removeAttribute('data-near');
  };
  function peek(button) {
    if (button && !bars.contains(button)) return;
    const item = button?.turn;
    if (!item) { close(); return; }
    if (active !== button) {
      close();
      active = button;
      button.toggleAttribute('data-hover',true);
      for (const direction of ['previousElementSibling','nextElementSibling']) {
        let sibling = button;
        for (let i=1; i<=3; i++) {
          sibling = sibling[direction];
          if (!sibling?.turn) break;
          sibling.dataset.near = i;
        }
      }
    }
    go.querySelector('strong').textContent = item.title;
    go.querySelector('span').textContent = item.reply || '';
    save.setAttribute('aria-pressed',String(marks.has(item.mark)));
    save.title = marks.has(item.mark) ? 'Remove bookmark' : 'Bookmark this turn';
    card.hidden = false;
    const rect = button.getBoundingClientRect(), top = nav.getBoundingClientRect().top;
    const bounds = panel.getBoundingClientRect();
    const y = Math.min(bounds.bottom - card.offsetHeight - 6,
      Math.max(bounds.top + 6,rect.top + rect.height/2 - card.offsetHeight/2));
    card.style.top = Math.round(y - top) + 'px';
  }
  save.onclick = () => {
    if (!active) return;
    const id = active.turn.mark;
    if (!marks.delete(id)) marks.add(id);
    try { localStorage.setItem(storage, JSON.stringify([...marks])); } catch {}
    active.toggleAttribute('data-saved',marks.has(id));
    peek(active);
  };
  function position() {
    if (frame || nav.hidden) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!visible()) return;
      const top = feed.getBoundingClientRect().top + Math.min(100, feed.clientHeight / 4);
      // Binary search the request rows, which are in document order.
      let lo = 0, hi = loaded.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (loaded[mid].turn.row.getBoundingClientRect().top <= top) lo = mid + 1;
        else hi = mid;
      }
      const next = loaded[Math.max(0,lo-1)];
      if (!next) return;
      if (current !== next) {
        current?.removeAttribute('aria-current');
        current = next;
        next.setAttribute('aria-current','location');
        if (!active && !nav.matches(':focus-within,:hover')) {
          const y = next.offsetTop - bars.scrollTop;
          if (y < 0 || y + next.offsetHeight > bars.clientHeight) bars.scrollTop += y - bars.clientHeight/2;
        }
      }
    });
  }
  function label() {
    const {loading:busy,error} = state();
    more.toggleAttribute('data-wait',!!loading || busy || expanding);
    more.title = error || (more.hasAttribute('data-wait') ? 'Loading history…' : 'Load earlier turns');
    more.setAttribute('aria-label',more.title);
  }
  async function readPreview() {
    clearTimeout(timer);
    const { cursor, identity, loading:busy } = state();
    if (!visible() || !cursor || busy || preview || loading) return;
    initial = false;
    const token = loading = {};
    label();
    try {
      const page = await outline(cursor);
      if (!valid() || !page || token !== loading || identity !== state().identity) return;
      preview = { cursor, items:page.events, next:page.meta?.cursor || null };
      refresh();
    } catch { /* The earlier-turn button still loads a normal page on demand. */ }
    finally {
      if (loading === token) {
        loading = null;
        if (valid()) label();
      }
    }
  }
  async function expand() {
    if (!visible() || expanding || state().loading || !state().cursor) return;
    expanding = true;
    try { await older(); }
    finally { expanding = false; if (valid()) label(); }
  }
  async function earlier() {
    if (more.hidden || expanding || state().loading) return;
    if (preview) await expand();
    if (valid() && !state().error) await readPreview();
  }
  async function visit(button) {
    const id = button?.turn?.id;
    if (!id) return;
    const ticket = ++selection;
    if (!button.turn.row) {
      go.querySelector('span').textContent = 'Loading conversation…';
      await expand();
    }
    if (!visible() || ticket !== selection) return;
    const row = buttons.get(id)?.turn.row;
    if (!row) { go.querySelector('span').textContent = 'Could not load this turn. Try again.'; return; }
    clicked = pointer;
    pointer = null;
    close();
    jump(row);
    row.focus({preventScroll:true});
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
      row.querySelector('.story-main')?.animate([{boxShadow:'0 0 0 2px #83c5b7aa'},{boxShadow:'0 0 0 2px transparent'}],{duration:1050});
  }
  function refresh() {
    const { identity, cursor } = state();
    if (identity !== source) {
      close(); selection++; preview = loading = null; initial = true; source = identity;
    }
    // A normal prepend advances one round while the outline spans twenty.
    // Keep the unmaterialized turns until their actual rows replace them.
    if (preview && (!cursor || cursor === preview.next)) {
      preview = null;
      initial = !expanding;
    }
    const turns = new Map();
    function add(e,row) {
      const id = key(e);
      // Store just a timestamp and native identity for bookmarks, never prompt text.
      const mark = [e.ts,e.inputMessageId || e.messageId || ''].join('|');
      const item = { id, row, mark, ts:e.ts, title:excerpt(e.body || e.text || e.title) || 'Attachment', reply:excerpt(e.reply) };
      turns.set(id,item);
      return item;
    }
    const outlined = new Map();
    for (const e of preview?.items || []) if (e.kind === 'you' && !e.indent) {
      const item = add(e,null);
      if (e.messageId) outlined.set(e.messageId,item.id);
    }
    let turn;
    for (const row of feed.children) {
      const e = row._storyEvent;
      if (!e || e.indent) continue;
      if (e.kind === 'you' && !/^\s*\[supervisor\]/i.test(e.body || e.text || e.title || '')) {
        const previous = outlined.get(e.messageId);
        if (previous && previous !== key(e)) turns.delete(previous);
        turn = add(e,row);
      }
      else if (turn && (e.kind === 'report' || e.kind === 'note' && !turn.reply)) turn.reply = excerpt(e.body || e.text || e.title);
    }
    if (preview && preview.cursor !== cursor && ![...turns.values()].some(item => !item.row)) {
      preview = null;
      initial = !expanding;
    }
    const oldHeight = bars.scrollHeight, oldTop = bars.scrollTop;
    const first = buttons.values().next().value, offset = first?.offsetTop;
    const next = new Map();
    more.hidden = !cursor || (preview && !preview.next && preview.items.length > 0);
    nav.hidden = !cursor && turns.size < 2;
    let prev = more;
    for (const item of [...turns.values()].sort((a,b) => a.ts - b.ts)) {
      let b = buttons.get(item.id);
      if (!b) {
        b = document.createElement('button');
        b.type = 'button';
        b.className = 'story-tick';
        b.tabIndex = -1;
      }
      b.turn = item;
      b.style.marginTop = gap(item.ts - prev.turn?.ts) + 'px';
      b.setAttribute('aria-label',item.title.slice(0,100));
      b.toggleAttribute('data-saved',marks.has(item.mark));
      if (prev.nextElementSibling !== b) prev.after(b);
      next.set(item.id,b);
      prev = b;
    }
    for (const [id,b] of buttons) if (!next.has(id)) b.remove();
    buttons = next;
    loaded = [...buttons.values()].filter(b => b.turn.row);
    if (first?.isConnected && oldHeight) bars.scrollTop = oldTop + first.offsetTop - offset;
    else bars.scrollTop = bars.scrollHeight;
    const last = prev.turn ? prev : null;
    if (last && !bars.querySelector('.story-tick[tabindex="0"]')) last.tabIndex = 0;
    if (active) active.isConnected ? peek(active) : close();
    label();
    position();
    if (initial && cursor && visible()) {
      clearTimeout(timer);
      timer = setTimeout(readPreview,750);
    }
  }

  more.onclick = earlier;
  go.onclick = () => visit(active);
  bars.onpointermove = e => {
    if (e.pointerType === 'touch') return;
    if (clicked && Math.hypot(clicked.x-e.clientX,clicked.y-e.clientY) < 2) return;
    clicked = null;
    pointer = {x:e.clientX,y:e.clientY};
    peek(e.target.closest('.story-tick'));
  };
  nav.onpointerenter = e => { if (e.pointerType !== 'touch' && initial) void readPreview(); };
  nav.onpointerleave = e => { clicked = pointer = null; if (e.pointerType !== 'touch') close(); };
  let pullY;
  bars.onpointerdown = e => { touch = e.pointerType === 'touch'; };
  bars.addEventListener('touchstart', e => { pullY = e.touches.length === 1 ? e.touches[0].clientY : null; }, {passive:true});
  bars.addEventListener('touchmove', e => {
    if (pullY == null || bars.scrollTop > 2 || e.touches.length !== 1 || e.touches[0].clientY - pullY < 24) return;
    pullY = null;
    void earlier();
  }, {passive:true});
  bars.onclick = e => {
    const b = e.target.closest('.story-tick');
    if (!b) return;
    if (touch && e.detail && active !== b) peek(b);
    else void visit(b);
  };
  bars.onwheel = e => {
    if (e.deltaY >= 0 || bars.scrollTop > 2 || more.hidden) return;
    const time = performance.now();
    if (lastWheel && time - lastWheel <= 350) return;
    lastWheel = time;
    void earlier();
  };
  bars.onscroll = () => {
    if (pointer) peek(document.elementFromPoint(pointer.x,pointer.y)?.closest('.story-tick'));
    else if (touch) close();
  };
  bars.onfocusin = e => {
    if (!touch && e.target.matches('.story-tick:focus-visible')) peek(e.target);
  };
  nav.onfocusout = e => { if (!nav.contains(e.relatedTarget)) close(); };
  nav.onkeydown = e => {
    if (e.key === 'Escape') { close(); return; }
    const b = e.target.closest('.story-tick');
    if (!b) return;
    const next = { ArrowUp:b.previousElementSibling, ArrowDown:b.nextElementSibling,
      Home:bars.querySelector('.story-tick'), End:bars.lastElementChild }[e.key];
    if (!next || next.hidden) return;
    e.preventDefault();
    touch = false;
    if (next !== more) {
      b.tabIndex = -1;
      next.tabIndex = 0;
    }
    next.focus();
  };
  panel.addEventListener('pointerdown',e => { if (!nav.contains(e.target)) close(); },{signal});
  document.addEventListener('visibilitychange',() => {
    if (document.hidden) close();
    else if (initial && visible()) refresh();
  },{signal});
  signal.addEventListener('abort',() => { clearTimeout(timer); cancelAnimationFrame(frame); nav.remove(); },{once:true});
  return { refresh, position };
}
