// Keep relative paths native. Rebase root-relative asset and API references
// inside the one sandbox. CSP on the HTTP response is the security boundary.
function mountRuntime(prefix) {
  // A frame load event also fires for HTTP errors. Tell the viewer when
  // the actual entry document parsed, even if some assets are still loading.
  document.addEventListener('DOMContentLoaded', () => {
    if (parent !== window) parent.postMessage('supercalm:app-ready', '*');
  }, { once:true });
  const at = value => {
    if (typeof value !== 'string' && !(value instanceof URL)) return value;
    const url = new URL(value, location.href);
    if (url.origin !== location.origin || url.pathname.startsWith(prefix)) return value;
    return prefix + url.pathname.slice(1) + url.search + url.hash;
  };
  const send = window.fetch;
  window.fetch = (input, init) => {
    if (input instanceof Request) {
      const target = at(input.url);
      if (target !== input.url) input = new Request(target, input);
    } else input = at(input);
    return send(input, init);
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) { return open.call(this, method, at(url), ...rest); };
  if (window.EventSource) {
    window.EventSource = class extends EventSource {
      constructor(url, options) { super(at(url), options); }
    };
  }
  for (const method of ['pushState', 'replaceState']) {
    const change = history[method];
    history[method] = function (state, unused, url) {
      return change.call(this, state, unused, url == null ? url : at(url));
    };
  }
  for (const [kind, prop] of [[HTMLIFrameElement,'src'],[HTMLImageElement,'src'],[HTMLScriptElement,'src'],
    [HTMLAnchorElement,'href'],[HTMLLinkElement,'href'],[HTMLMediaElement,'src'],[HTMLSourceElement,'src']]) {
    const d = Object.getOwnPropertyDescriptor(kind.prototype, prop);
    if (d?.set && d.configurable) Object.defineProperty(kind.prototype, prop, {...d, set(value) { d.set.call(this, at(value)); }});
  }
  const set = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    return set.call(this, name, /^(src|href|poster)$/i.test(name) && String(value).startsWith('/') ? at(value) : value);
  };
}

export function mountStyles(css, prefix) {
  return css.replace(/(url\(\s*['"]?|@import\s+['"])\/(?!\/)/gi, (_, before) => before + prefix);
}

export function mountHtml(html, prefix) {
  // Keep relative imports under the mount while supporting root imports in
  // compiled ES modules. The longer prefix takes precedence in an import map.
  const imports = { '/':prefix, [prefix]:prefix };
  const runtime = '<script type="importmap">' + JSON.stringify({imports}) + '</script>' +
    '<script>(' + mountRuntime.toString() + ')(' + JSON.stringify(prefix) + ')</script>';
  // Skip script contents: rewriting arbitrary JS literals can change the app's data.
  const body = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<[a-z][^>]*>/gi, tag => {
    if (/^<style\b/i.test(tag)) return mountStyles(tag, prefix);
    const i = tag.indexOf('>') + 1;
    return tag.slice(0, i).replace(/(\s(?:src|href|poster|action)\s*=\s*["']?)\/(?!\/)/gi,
      (_, before) => before + prefix)
      .replace(/(\ssrcset\s*=\s*)(["'])(.*?)\2/gi, (_, attr, quote, list) =>
        attr + quote + list.replace(/(^|,\s*)\/(?!\/)/g, (_, sep) => sep + prefix) + quote) + tag.slice(i);
  });
  if (/<head(?:\s[^>]*)?>/i.test(body)) return body.replace(/<head(?:\s[^>]*)?>/i, head => head + runtime);
  return body.replace(/^(\s*<!doctype[^>]*>)?/i, first => first + runtime);
}
