// Rich-text helpers for notes. Notes store the HTML produced by the editor. sanitize() keeps only
// the formatting the editor can create, so stored or pasted content cannot run scripts or load
// remote resources. toText() gives the plain text used for excerpts and search.
window.OrvianRichText = (function () {
  const ALLOWED = { B: 1, STRONG: 1, I: 1, EM: 1, U: 1, S: 1, STRIKE: 1, P: 1, DIV: 1, BR: 1,
    H1: 1, H2: 1, H3: 1, UL: 1, OL: 1, LI: 1, A: 1, SPAN: 1, FONT: 1 };
  // Removed together with their content.
  const DROP = { SCRIPT: 1, STYLE: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, TEMPLATE: 1, NOSCRIPT: 1,
    SVG: 1, MATH: 1, TEXTAREA: 1, SELECT: 1, BUTTON: 1, INPUT: 1, IMG: 1 };
  const ALIGN_RE = /^(left|center|right|justify)$/;
  const COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i;
  const SAFE_URL_RE = /^(https?:|mailto:)/i;
  const BLOCK_SELECTOR = 'p,div,li,h1,h2,h3,br';

  function parse(html) {
    return new DOMParser().parseFromString('<!DOCTYPE html><body>' + String(html == null ? '' : html), 'text/html');
  }

  // Returns the cleaned URL for http, https and mailto links, or null for anything else.
  function safeHref(value) {
    const s = String(value == null ? '' : value).replace(/[\u0000-\u0020\u007f]/g, '');
    return SAFE_URL_RE.test(s) ? s : null;
  }

  // Keeps only text-align and color. Reads the style attribute, legacy align and color attributes.
  function styleOf(node) {
    const css = node.getAttribute('style') || '';
    const out = [];
    const align = ((/text-align\s*:\s*([a-z]+)/i.exec(css) || [])[1] || node.getAttribute('align') || '').toLowerCase();
    if (ALIGN_RE.test(align)) out.push('text-align:' + align);
    const color = ((/(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(css) || [])[1] || node.getAttribute('color') || '').trim();
    if (COLOR_RE.test(color)) out.push('color:' + color);
    return out.join(';');
  }

  function copyChildren(src, dst, doc) {
    Array.prototype.forEach.call(src.childNodes, function (node) {
      if (node.nodeType === 3) { dst.appendChild(doc.createTextNode(node.nodeValue)); return; }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toUpperCase();
      if (DROP[tag]) return;
      if (!ALLOWED[tag]) { copyChildren(node, dst, doc); return; } // unknown wrapper: keep its content only
      const el = doc.createElement(tag === 'FONT' ? 'span' : tag.toLowerCase());
      if (tag === 'A') {
        const href = safeHref(node.getAttribute('href'));
        if (!href) { copyChildren(node, dst, doc); return; } // unsafe link: keep the text, drop the link
        el.setAttribute('href', href);
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      }
      const style = styleOf(node);
      if (style) el.setAttribute('style', style);
      copyChildren(node, el, doc);
      dst.appendChild(el);
    });
  }

  function sanitize(html) {
    const doc = parse(html);
    const out = doc.createElement('div');
    copyChildren(doc.body, out, doc);
    return out.innerHTML;
  }

  // Plain text with block boundaries kept as spaces, so words in separate lines do not run together.
  function toText(html) {
    const doc = parse(html);
    Array.prototype.forEach.call(doc.body.querySelectorAll(BLOCK_SELECTOR), function (el) {
      el.parentNode.insertBefore(doc.createTextNode(' '), el.nextSibling);
    });
    return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
  }

  return { sanitize: sanitize, toText: toText, safeHref: safeHref };
})();
