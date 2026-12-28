// Rebuild a narrow subset from an inert template. Source code is never mounted
// into the app. Even the exported standalone file has no network or form access.
const tags = new Set(('section article header footer main nav aside div h1 h2 h3 h4 h5 h6 p small strong b i em span pre code kbd mark time br hr ' +
  'ul ol li dl dt dd table thead tbody tfoot tr th td figure figcaption blockquote details summary label input textarea select option button').split(' '));
const attrs = new Set('class style placeholder aria-label checked selected open value disabled'.split(' '));
const behavior = `
const screens = [...document.querySelectorAll('[data-screen]')];
const displays = screens.map(item => [item.style.display, item.style.getPropertyPriority('display')]);
function show(screen) {
  screens.forEach((item, i) => {
    item.hidden = item !== screen;
    item.classList.toggle('active', item === screen);
    if (item.hidden) item.style.setProperty('display', 'none', 'important');
    else item.style.setProperty('display', ...displays[i]);
  });
  if (getComputedStyle(screen).display === 'none') screen.style.setProperty('display', 'block', 'important');
  scrollTo(0, 0);
  document.dispatchEvent(new Event('prototype-screen'));
}
show(screens[0]);
if (parent !== window) document.addEventListener('keydown', e => {
  if (e.key === 'Escape') parent.postMessage('studio:preview-close', '*');
});
document.addEventListener('click', e => {
  const button = e.target.closest('button[data-go]');
  if (!button) return;
  const target = screens.find(el => el.dataset.screen === button.dataset.go);
  if (target) { show(target); target.tabIndex = -1; target.focus({preventScroll:true}); }
});`;

export function cleanPrototype({html, css}) {
  const template = document.createElement('template');
  template.innerHTML = html;
  // Build in the inert template document to avoid even transient URL fetches.
  const doc = template.content.ownerDocument;
  const out = doc.createElement('div');
  function copy(from, to, depth = 0) {
    if (depth > 40) return;
    for (const el of from.childNodes) {
      if (el.nodeType === 3) { to.append(el.data); continue; }
      if (el.nodeType !== 1 || el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !tags.has(el.localName)) continue;
      const clean = doc.createElement(el.localName);
      for (const {name,value} of el.attributes) {
        if (attrs.has(name) ||
          (name === 'data-screen' && el.localName === 'section' && to === out) ||
          (name === 'data-go' && el.localName === 'button') ||
          (name === 'type' && el.localName === 'input' && /^(text|checkbox|radio|number|search|range)$/.test(value))) clean.setAttribute(name,value);
      }
      copy(el, clean, depth + 1);
      to.append(clean);
    }
  }
  copy(template.content, out);
  const screens = [...out.querySelectorAll('[data-screen]')];
  if (!screens.length) throw Error('No usable screens in this version.');
  screens.slice(1).forEach(el => { el.hidden = true; });
  return {html:out.innerHTML, css:css.replaceAll('<','\\3c ')};
}
// Only the session editor opts into the bridge. Generated markup cannot
// provide script, selectors, message handlers, URLs or editor attributes.
const bridge = `
const nodes = [...document.body.querySelectorAll('*:not(script)')];
const send = (type, detail) => parent.postMessage({type:'prototype:'+type,...detail},'*');
const screenInfo = () => send('screen',{screen:screens.findIndex(el=>!el.hidden)});
let selected, editing=false, cue;
function select(el) {
  selected?.removeAttribute('data-picked');
  selected=el;
  if (!el) return;
  el.setAttribute('data-picked','');
  const {color,backgroundColor,fontSize,borderRadius,paddingTop}=getComputedStyle(el);
  send('selected',{index:nodes.indexOf(el),color,backgroundColor,fontSize,borderRadius,paddingTop});
}
function stopCue(){cue?.removeAttribute('data-cue');cue=null;}
document.addEventListener('prototype-screen',()=>{stopCue();select(null);screenInfo();});
document.addEventListener('click',e=>{
  if (!editing) { if(e.isTrusted)send('manual',{}); return; }
  e.preventDefault(); e.stopImmediatePropagation();
  if (e.target.closest('[data-screen]'))select(e.target);
},true);
document.addEventListener('pointerdown',e=>{if(editing)e.preventDefault();},true);
window.addEventListener('message',e=>{
  if (e.source!==parent || e.data?.type!=='canvas')return;
  const {action,index,patch}=e.data;
  const target=screens[index];
  if (action==='screen' && target) show(target);
  if (action==='mode') {
    editing=!!e.data.edit;
    document.body.toggleAttribute('data-editing',editing);
    select(null);
  }
  if (action==='select' && editing)select(nodes[index]);
  if (action==='patch' && nodes[index] && patch) applyPatch(nodes[index],patch);
  if (action==='cue') {
    stopCue();
    if(!target)return;
    const source=screens.find(el=>!el.hidden);
    cue=[...source.querySelectorAll('button[data-go]:not(:disabled)')].find(el=>el.dataset.go===target.dataset.screen);
    if(cue){cue.setAttribute('data-cue','');cue.scrollIntoView({block:'nearest'});}
  }
  if (action==='follow' && cue) cue.click();
});
send('ready',{});
`;

export function applyPatch(el, {key,value,offset}) {
  if (key==='text') {
    const node=el.childNodes[offset];
    if (node?.nodeType===3) node.data=value;
    else if (!el.childNodes.length && offset===0) el.append(value);
  } else if(key==='destination' && el.localName==='button') {
    el.setAttribute('data-go',value);
  } else if (key==='placeholder' || key==='value') {
    el.setAttribute(key,value);
    if (key==='value') el.value=value;
  } else if (['color','background-color','font-size','border-radius','padding'].includes(key)) {
    el.style.setProperty(key,value,'important');
  }
}
const editStyles=`body[data-editing] [data-screen]:hover,body[data-editing] [data-screen] *:hover{cursor:crosshair!important}
body[data-editing] :hover:not(:has(:hover)){outline:1px dashed #74decb!important;outline-offset:1px!important}
body[data-editing] [data-picked],body [data-cue]{outline:2px solid #74decb!important;outline-offset:2px!important;box-shadow:0 0 0 5px #19484199!important}`;

export function designDocument(design,{editor=false}={}) {
  const {html,css} = cleanPrototype(design);
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
  const policy = "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" + nonce + "'; base-uri 'none'; form-action 'none'";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Design preview</title>
<style>html{color-scheme:dark;background:#111515;color:#e1ece9;font:15px/1.5 system-ui,sans-serif}*{box-sizing:border-box}body{margin:0;min-height:100vh;overflow-wrap:anywhere}button,input,textarea,select{font:inherit}button,summary{cursor:pointer}
${css}
html body section[data-screen][hidden]{display:none!important}section[data-screen]:focus{outline:none}button:focus-visible{outline:2px solid currentColor;outline-offset:2px}${editor?editStyles:''}</style></head>
<body>${html}<script nonce="${nonce}">${behavior}${editor?applyPatch.toString()+bridge:''}</script></body></html>`;
}
