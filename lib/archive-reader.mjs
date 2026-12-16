// Reading tools for archived snapshots (/a/<id>): a small floating panel to
// switch light/dark/sepia, set your own text, background and link colours,
// change the text size and typeface, and open the pictures in a lightbox.
//
// Snapshots are someone else's HTML served from our domain, so they run
// under a sandboxing CSP (next.config.mjs). That policy now lets scripts run
// only if their SHA-256 matches READER_SCRIPT's: the page's own scripts
// (already stripped by lib/archive-freeze.ts), inline handlers and
// javascript: links stay blocked. The sandbox still has no allow-same-origin,
// so even this script gets an opaque origin — no cookies, no storage, no API
// — and `default-src 'none'` keeps it off the network.
//
// It's injected when a snapshot is served (app/a/[id]/route.ts), not when
// it's stored, so every snapshot, old ones included, gets the current tools.
//
// Plain .mjs so next.config.mjs can import it to compute the hash. The script
// is a string, not a function's source, so no bundler or minifier can alter
// the bytes and break the hash. Keep it free of backticks, "${" and
// "</script".

import { createHash } from 'crypto';

export const READER_SCRIPT = String.raw`
(function () {
  'use strict';
  // The page's markup can shadow document properties by name (an
  // <img name="body"> makes document.body that image), so DOM entry points
  // are taken from the prototypes rather than the document itself.
  var D = document;
  var get = function (proto, name) { return Object.getOwnPropertyDescriptor(proto, name).get.call(D); };
  var body = get(Document.prototype, 'body');
  var root = get(Document.prototype, 'documentElement');
  var head = get(Document.prototype, 'head') || root;
  var make = function (tag) { return Document.prototype.createElement.call(D, tag); };
  var text = function (t) { return Document.prototype.createTextNode.call(D, t); };
  var on = function (target, type, fn, opts) { EventTarget.prototype.addEventListener.call(target, type, fn, opts); };
  var all = function (sel, el) { return Array.prototype.slice.call(Element.prototype.querySelectorAll.call(el || root, sel)); };
  if (!body || !root) return;

  // --- Preferences. Storage is off-limits to an opaque origin, so this
  // normally lasts only for the visit; it persists where a browser allows it.
  var KEY = 'broadside-reader';
  var prefs = { theme: 'original', fg: '#1c1917', bg: '#fafaf9', link: '#1d4ed8', size: 100, font: 'original', lightbox: true };
  try { var saved = JSON.parse(localStorage.getItem(KEY) || 'null'); if (saved) for (var k in prefs) if (k in saved) prefs[k] = saved[k]; } catch (e) { /* opaque origin */ }
  var save = function () { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch (e) { /* opaque origin */ } };

  var THEMES = {
    light: { fg: '#1c1917', bg: '#ffffff', link: '#1d4ed8', border: '#d6d3d1' },
    sepia: { fg: '#433422', bg: '#f4ecd8', link: '#8a4b0f', border: '#d8c9a8' },
    dark: { fg: '#e7e5e4', bg: '#18181b', link: '#93c5fd', border: '#3f3f46' },
  };

  // --- Page overrides, in one <style> we rewrite on every change.
  var pageStyle = make('style');
  pageStyle.setAttribute('data-broadside-reader', '');
  head.appendChild(pageStyle);

  var NOT_OURS = ':not([data-broadside-archive]):not([data-broadside-archive] *):not([data-broadside-reader])';
  var MEDIA = ':not(img):not(svg):not(svg *):not(video):not(canvas):not(picture)';
  function themeCss() {
    var t = prefs.theme === 'custom' ? { fg: prefs.fg, bg: prefs.bg, link: prefs.link, border: mix(prefs.fg, prefs.bg) } : THEMES[prefs.theme];
    if (!t) return '';
    return (
      'html, body { background: ' + t.bg + ' !important; color: ' + t.fg + ' !important; }\n' +
      'body *' + MEDIA + NOT_OURS + ' { background-color: transparent !important; color: inherit !important;' +
      ' border-color: ' + t.border + ' !important; text-shadow: none !important; box-shadow: none !important; }\n' +
      'body a' + NOT_OURS + ', body a *' + MEDIA + NOT_OURS + ' { color: ' + t.link + ' !important; }\n' +
      'body ::selection { background: ' + t.link + '; color: ' + t.bg + '; }\n'
    );
  }
  function fontCss() {
    var fam = prefs.font === 'serif' ? 'Georgia, "Iowan Old Style", "Times New Roman", serif'
      : prefs.font === 'sans' ? 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif'
      : prefs.font === 'mono' ? 'ui-monospace, "Cascadia Mono", Consolas, monospace' : '';
    if (!fam) return '';
    // Icon fonts are left alone, or their glyphs turn into letters.
    return 'body *:not(code):not(pre):not(pre *):not(kbd):not(samp):not(svg *):not(i):not([class*="icon" i])' + NOT_OURS +
      ' { font-family: ' + fam + ' !important; }\n';
  }
  // The page's own colours, for the pickers to start from in Original.
  function pageColors() {
    var hex = function (c, fallback) {
      var m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(c || '');
      if (!m || m[4] === '0') return fallback;
      return '#' + [m[1], m[2], m[3]].map(function (n) { return ('0' + Number(n).toString(16)).slice(-2); }).join('');
    };
    var bs = getComputedStyle(body), rs = getComputedStyle(root);
    var a = Element.prototype.querySelector.call(body, 'a[href]');
    return {
      fg: hex(bs.color, prefs.fg),
      bg: hex(bs.backgroundColor, hex(rs.backgroundColor, '#ffffff')),
      link: hex(a && getComputedStyle(a).color, prefs.link),
    };
  }
  function mix(a, b) {
    var p = function (h, i) { return parseInt(h.slice(1 + i * 2, 3 + i * 2), 16); };
    var out = '#';
    for (var i = 0; i < 3; i++) out += ('0' + Math.round((p(a, i) + p(b, i) * 3) / 4).toString(16)).slice(-2);
    return out;
  }

  // Text size scales each element's own font size (and pixel line height),
  // so pictures and layout stay put — unlike page zoom.
  var base = null;
  function applySize() {
    var f = prefs.size / 100;
    if (f === 1 && !base) return;
    if (!base) {
      base = [];
      all('body *').forEach(function (el) {
        if (el.closest('[data-broadside-archive], svg') || /^(IMG|SVG|VIDEO|CANVAS|PICTURE|STYLE|BR|HR)$/i.test(el.tagName)) return;
        var cs = getComputedStyle(el);
        var lh = parseFloat(cs.lineHeight);
        base.push([el, parseFloat(cs.fontSize), cs.lineHeight.slice(-2) === 'px' ? lh : null, el.style.getPropertyValue('font-size'), el.style.getPropertyValue('line-height')]);
      });
    }
    base.forEach(function (b) {
      var el = b[0];
      if (f === 1) {
        el.style.removeProperty('font-size');
        el.style.removeProperty('line-height');
        if (b[3]) el.style.setProperty('font-size', b[3]);
        if (b[4]) el.style.setProperty('line-height', b[4]);
        return;
      }
      el.style.setProperty('font-size', (b[1] * f).toFixed(2) + 'px', 'important');
      if (b[2] != null) el.style.setProperty('line-height', (b[2] * f).toFixed(2) + 'px', 'important');
    });
  }

  function apply() {
    pageStyle.textContent = themeCss() + fontCss() +
      (prefs.lightbox ? 'img[data-broadside-zoom] { cursor: zoom-in !important; }\n' : '') +
      '@media print { [data-broadside-reader] { display: none !important; } }\n';
    applySize();
    render();
    save();
  }

  // --- Pictures worth enlarging: big enough to be content, not icons.
  function zoomable(img) {
    return img.tagName === 'IMG' && !!img.currentSrc && img.naturalWidth >= 120 && img.naturalHeight >= 90 &&
      !img.closest('[data-broadside-archive]');
  }
  function markZoomable() {
    all('img').forEach(function (img) {
      var go = function () { if (zoomable(img)) img.setAttribute('data-broadside-zoom', ''); };
      if (img.complete) go(); else img.addEventListener('load', go, { once: true });
    });
  }
  function pictures() { return all('img').filter(zoomable); }

  on(D, 'click', function (e) {
    if (!prefs.lightbox || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    var t = e.target;
    var img = t && t.closest ? t.closest('img') : null;
    if (!img || !zoomable(img)) return;
    e.preventDefault();
    e.stopPropagation();
    var list = pictures();
    openBox(list, Math.max(0, list.indexOf(img)));
  }, true);

  // --- Our UI lives in a closed shadow root, out of the page CSS's reach.
  var host = make('div');
  host.setAttribute('data-broadside-reader', '');
  host.style.cssText = 'all: initial !important; position: fixed !important; z-index: 2147483647 !important; inset: auto 0 0 auto !important;';
  var shadow = host.attachShadow({ mode: 'closed' });
  body.appendChild(host);

  var css = make('style');
  css.textContent = [
    ':host { all: initial; }',
    '* { box-sizing: border-box; font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }',
    '.fab { position: fixed; right: 16px; bottom: 16px; width: 44px; height: 44px; border-radius: 22px; border: 2px solid #a16207;',
    '  background: #1c1917; color: #fbbf24; font-size: 16px; font-weight: 700; cursor: pointer; box-shadow: 0 4px 14px rgba(0,0,0,.35); }',
    '.fab:hover, .fab[aria-expanded="true"] { background: #292524; }',
    '.panel { position: fixed; right: 16px; bottom: 70px; width: 288px; max-height: calc(100vh - 90px); overflow: auto; padding: 12px 14px 14px;',
    '  background: #1c1917; color: #f5f5f4; border: 1px solid #44403c; border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,.45); }',
    '.panel[hidden] { display: none; }',
    'h2 { margin: 0 0 8px; font-size: 13px; font-weight: 700; color: #fbbf24; }',
    '.row { margin: 10px 0 0; }',
    '.label { display: block; margin-bottom: 5px; color: #a8a29e; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; }',
    '.seg { display: flex; flex-wrap: wrap; gap: 4px; }',
    'button { cursor: pointer; color: inherit; }',
    '.seg button, .step button { flex: 1 1 auto; min-width: 0; padding: 6px 8px; border: 1px solid #44403c; border-radius: 7px; background: #292524; }',
    '.seg button:hover, .step button:hover { border-color: #78716c; }',
    '.seg button[aria-pressed="true"] { background: #a16207; border-color: #ca8a04; color: #fff; }',
    '.swatch { display: inline-block; width: 10px; height: 10px; margin-right: 5px; border-radius: 50%; border: 1px solid #78716c; vertical-align: -1px; }',
    '.colors { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }',
    '.colors label { display: flex; flex-direction: column; align-items: center; gap: 3px; color: #d6d3d1; font-size: 11px; }',
    'input[type="color"] { width: 100%; height: 28px; padding: 0 2px; border: 1px solid #44403c; border-radius: 6px; background: #292524; cursor: pointer; }',
    '.step { display: flex; align-items: center; gap: 4px; }',
    '.step output { flex: 0 0 52px; text-align: center; font-variant-numeric: tabular-nums; }',
    '.check { display: flex; align-items: center; gap: 8px; cursor: pointer; }',
    '.wide { width: 100%; margin-top: 6px; padding: 7px 8px; border: 1px solid #44403c; border-radius: 7px; background: #292524; }',
    '.wide:disabled { opacity: .45; cursor: default; }',
    '.note { margin-top: 10px; color: #78716c; font-size: 11px; }',
    // Lightbox
    '.box { position: fixed; inset: 0; display: flex; flex-direction: column; background: rgba(12,10,9,.97); color: #f5f5f4; }',
    '.box[hidden] { display: none; }',
    '.bar { display: flex; align-items: center; gap: 6px; padding: 8px 10px; }',
    '.bar .count { flex: 1; color: #a8a29e; font-variant-numeric: tabular-nums; }',
    '.bar button, .nav { border: 1px solid #57534e; border-radius: 8px; background: rgba(41,37,36,.9); padding: 6px 10px; }',
    '.bar button:hover, .nav:hover { border-color: #a8a29e; }',
    '.stage { position: relative; flex: 1; overflow: auto; display: flex; }',
    '.stage img { margin: auto; display: block; max-width: none; cursor: zoom-in; user-select: none; }',
    // Fit fills the screen, enlarging small pictures too.
    '.stage.fit img { width: calc(100vw - 112px); height: calc(100vh - 120px); object-fit: contain; }',
    '.stage.zoomed img { cursor: zoom-out; }',
    '.nav { position: fixed; top: 50%; transform: translateY(-50%); width: 44px; height: 64px; font-size: 22px; }',
    '.nav.prev { left: 10px; } .nav.next { right: 10px; }',
    '.nav[hidden] { display: none; }',
    '.caption { padding: 8px 16px 12px; text-align: center; color: #d6d3d1; max-height: 20vh; overflow: auto; }',
    '.caption:empty { display: none; }',
  ].join('\n');
  shadow.appendChild(css);

  var fab = make('button');
  fab.className = 'fab';
  fab.type = 'button';
  fab.textContent = 'Aa';
  fab.title = 'Reading tools';
  fab.setAttribute('aria-label', 'Reading tools');
  fab.setAttribute('aria-expanded', 'false');
  shadow.appendChild(fab);

  var panel = make('div');
  panel.className = 'panel';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Reading tools');
  shadow.appendChild(panel);

  fab.addEventListener('click', function () {
    panel.hidden = !panel.hidden;
    fab.setAttribute('aria-expanded', String(!panel.hidden));
  });

  function el(tag, cls, text) {
    var n = make(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function seg(label, key, options) {
    var row = el('div', 'row');
    row.appendChild(el('span', 'label', label));
    var box = el('div', 'seg');
    options.forEach(function (o) {
      var b = el('button', '', '');
      b.type = 'button';
      if (o.swatch) { var s = el('span', 'swatch'); s.style.background = o.swatch; b.appendChild(s); }
      b.appendChild(text(o.label));
      b.setAttribute('aria-pressed', String(prefs[key] === o.value));
      b.addEventListener('click', function () { prefs[key] = o.value; apply(); });
      box.appendChild(b);
    });
    row.appendChild(box);
    return row;
  }

  function render() {
    panel.textContent = '';
    panel.appendChild(el('h2', '', 'Reading tools'));
    panel.appendChild(seg('Colours', 'theme', [
      { value: 'original', label: 'Original' },
      { value: 'light', label: 'Light', swatch: THEMES.light.bg },
      { value: 'sepia', label: 'Sepia', swatch: THEMES.sepia.bg },
      { value: 'dark', label: 'Dark', swatch: THEMES.dark.bg },
      { value: 'custom', label: 'Custom', swatch: prefs.bg },
    ]));

    // Picking any colour switches to Custom, starting from what's showing.
    var colors = el('div', 'row');
    colors.appendChild(el('span', 'label', 'Your colours'));
    var grid = el('div', 'colors');
    [['fg', 'Text'], ['bg', 'Background'], ['link', 'Links']].forEach(function (c) {
      var lab = el('label', '', c[1]);
      var input = make('input');
      input.type = 'color';
      var shown = THEMES[prefs.theme];
      input.value = prefs.theme === 'custom' ? prefs[c[0]] : shown ? shown[c[0]] : pageColors()[c[0]];
      input.addEventListener('input', function () {
        if (prefs.theme !== 'custom') {
          var from = THEMES[prefs.theme] || pageColors();
          if (from) { prefs.fg = from.fg; prefs.bg = from.bg; prefs.link = from.link; }
          prefs.theme = 'custom';
        }
        prefs[c[0]] = input.value;
        pageStyle.textContent = themeCss() + fontCss() + (prefs.lightbox ? 'img[data-broadside-zoom] { cursor: zoom-in !important; }\n' : '');
        save();
      });
      input.addEventListener('change', apply);
      lab.insertBefore(input, lab.firstChild);
      grid.appendChild(lab);
    });
    colors.appendChild(grid);
    panel.appendChild(colors);

    var size = el('div', 'row');
    size.appendChild(el('span', 'label', 'Text size'));
    var step = el('div', 'step');
    var minus = el('button', '', 'A−'); minus.type = 'button'; minus.title = 'Smaller text';
    var out = el('output', '', prefs.size + '%');
    var plus = el('button', '', 'A+'); plus.type = 'button'; plus.title = 'Larger text';
    var reset = el('button', '', 'Reset'); reset.type = 'button';
    minus.addEventListener('click', function () { prefs.size = Math.max(70, prefs.size - 10); apply(); });
    plus.addEventListener('click', function () { prefs.size = Math.min(250, prefs.size + 10); apply(); });
    reset.addEventListener('click', function () { prefs.size = 100; apply(); });
    [minus, out, plus, reset].forEach(function (n) { step.appendChild(n); });
    size.appendChild(step);
    panel.appendChild(size);

    panel.appendChild(seg('Typeface', 'font', [
      { value: 'original', label: 'Original' },
      { value: 'serif', label: 'Serif' },
      { value: 'sans', label: 'Sans' },
      { value: 'mono', label: 'Mono' },
    ]));

    var pics = el('div', 'row');
    pics.appendChild(el('span', 'label', 'Pictures'));
    var check = el('label', 'check');
    var cb = make('input');
    cb.type = 'checkbox';
    cb.checked = !!prefs.lightbox;
    cb.addEventListener('change', function () { prefs.lightbox = cb.checked; apply(); });
    check.appendChild(cb);
    check.appendChild(text('Click a picture to enlarge it'));
    pics.appendChild(check);
    var count = pictures().length;
    var view = el('button', 'wide', count ? 'View all ' + count + ' picture' + (count === 1 ? '' : 's') : 'No pictures in this snapshot');
    view.type = 'button';
    view.disabled = !count;
    view.addEventListener('click', function () { var l = pictures(); if (l.length) openBox(l, 0); });
    pics.appendChild(view);
    panel.appendChild(pics);

    var reset2 = el('button', 'wide', 'Back to the original page');
    reset2.type = 'button';
    reset2.addEventListener('click', function () { prefs.theme = 'original'; prefs.size = 100; prefs.font = 'original'; apply(); });
    panel.appendChild(reset2);
  }

  // --- Lightbox
  var box = el('div', 'box');
  box.hidden = true;
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'Picture viewer');
  var bar = el('div', 'bar');
  var counter = el('span', 'count');
  var zoomBtn = el('button', '', 'Actual size'); zoomBtn.type = 'button';
  var closeBtn = el('button', '', 'Close ✕'); closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close');
  bar.appendChild(counter); bar.appendChild(zoomBtn); bar.appendChild(closeBtn);
  var stage = el('div', 'stage fit');
  var big = make('img');
  big.alt = '';
  stage.appendChild(big);
  var prev = el('button', 'nav prev', '‹'); prev.type = 'button'; prev.setAttribute('aria-label', 'Previous picture');
  var next = el('button', 'nav next', '›'); next.type = 'button'; next.setAttribute('aria-label', 'Next picture');
  var caption = el('div', 'caption');
  box.appendChild(bar); box.appendChild(stage); box.appendChild(caption); box.appendChild(prev); box.appendChild(next);
  shadow.appendChild(box);

  var list = [], at = 0, zoomed = false, lastFocus = null, overflow = '';
  function captionFor(img) {
    var fig = img.closest('figure');
    var cap = fig && Element.prototype.querySelector.call(fig, 'figcaption');
    return ((cap && cap.textContent) || img.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
  }
  function show() {
    var img = list[at];
    big.src = img.currentSrc || img.src;
    big.alt = img.getAttribute('alt') || '';
    caption.textContent = captionFor(img);
    counter.textContent = list.length > 1 ? (at + 1) + ' / ' + list.length : '';
    prev.hidden = next.hidden = list.length < 2;
    setZoom(false);
  }
  function setZoom(on) {
    zoomed = on;
    stage.className = 'stage ' + (on ? 'zoomed' : 'fit');
    // Zoomed: twice the fitted size, or full resolution if that's bigger.
    var img = list[at];
    var w = img ? img.naturalWidth : 0, h = img ? img.naturalHeight : 1;
    var fitW = Math.min(innerWidth - 112, (innerHeight - 120) * (w / h));
    big.style.width = on ? Math.round(Math.max(w, fitW * 2)) + 'px' : '';
    zoomBtn.textContent = on ? 'Fit to screen' : 'Zoom in';
    stage.scrollTop = stage.scrollLeft = 0;
  }
  function openBox(l, i) {
    list = l; at = i;
    lastFocus = get(Document.prototype, 'activeElement');
    overflow = root.style.overflow;
    root.style.overflow = 'hidden';
    box.hidden = false;
    show();
    closeBtn.focus();
  }
  function closeBox() {
    box.hidden = true;
    big.removeAttribute('src');
    root.style.overflow = overflow;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function go(d) { if (list.length > 1) { at = (at + d + list.length) % list.length; show(); } }

  zoomBtn.addEventListener('click', function () { setZoom(!zoomed); });
  big.addEventListener('click', function (e) {
    var r = big.getBoundingClientRect();
    var fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    setZoom(!zoomed);
    // Keep the point that was clicked under the pointer.
    if (zoomed) {
      stage.scrollLeft = fx * stage.scrollWidth - stage.clientWidth / 2;
      stage.scrollTop = fy * stage.scrollHeight - stage.clientHeight / 2;
    }
  });
  stage.addEventListener('click', function (e) { if (e.target === stage) closeBox(); });
  closeBtn.addEventListener('click', closeBox);
  prev.addEventListener('click', function () { go(-1); });
  next.addEventListener('click', function () { go(1); });
  on(D, 'keydown', function (e) {
    if (!box.hidden) {
      if (e.key === 'Escape') closeBox();
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '0') setZoom(e.key === '+' || e.key === '=');
      else return;
      e.preventDefault();
    } else if (e.key === 'Escape' && !panel.hidden) {
      panel.hidden = true;
      fab.setAttribute('aria-expanded', 'false');
      fab.focus();
    }
  });

  markZoomable();
  apply();
})();
`;

/** CSP source for READER_SCRIPT, e.g. 'sha256-…'. */
export const READER_SCRIPT_HASH = `'sha256-${createHash('sha256').update(READER_SCRIPT, 'utf8').digest('base64')}'`;

/** Adds the reading tools to a snapshot's HTML, just before </body>. */
export function injectReaderTools(html) {
  const tag = '<script>' + READER_SCRIPT + '</script>';
  const i = html.toLowerCase().lastIndexOf('</body>');
  return i === -1 ? html + tag : html.slice(0, i) + tag + html.slice(i);
}
