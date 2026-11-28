/* Developers (/developers) — the open API docs. The words are in the HTML (data-s, from strings.json); this script draws the copy glyphs,
 * the ticker marks next to «sym», wires the Copy buttons (the text of the code block they name), drops a line whose copy is missing
 * and marks code blocks that scroll sideways (data-more: a fade on the right edge).
 * It runs before the render marker (#pe), so the first frame already has the glyphs; it redraws on a copy change (px:strings). */
(() => {
  'use strict';
  const { $$, S, ic, coin, copyText } = PX;
  PX.chrome('developers');
  draw();
  PX.boot();
  addEventListener('px:strings', draw);
  function draw() {
    $$('[data-ic]').forEach((s) => { const h = ic(s.dataset.ic); if (s.dataset.h !== h) { s.outerHTML = h; } });
    $$('[data-gh]').forEach((s) => { s.outerHTML = PX.GHMARK; });
    // ticker marks sit right before each ticker the line names («like [₿] BTC or [·] IREN»): the copy stays one string, the marks are drawn in
    $$('[data-mk]').forEach((s) => {
      if (s.dataset.t0 == null) s.dataset.t0 = s.textContent;
      const t = s.dataset.s ? S(s.dataset.s, s.dataset.t0) : s.dataset.t0;
      const re = new RegExp('\\b(' + s.dataset.mk.split(' ').map((m) => m.replace(/[^A-Za-z0-9]/g, '')).join('|') + ')\\b', 'g');
      const h = PX.esc(t).replace(re, (m) => '<span class="fd__tk">' + coin({ sym: m }, 'row') + m + '</span>');
      if (s.dataset.h !== h) { s.innerHTML = h; s.dataset.h = h; }
    });
    $$('[data-ep],[data-ln],[data-fd]').forEach((el) => { const id = el.dataset.ep || el.dataset.ln || el.dataset.fd; const t = S(id, ''); el.hidden = !t || t === id; });
    $$('[data-fg]').forEach((g) => { g.hidden = !g.querySelector('.fd__i:not([hidden])'); });
    more();
  }
  // on a phone the example blocks wrap: the last 8 characters of each line stay together, so a wrap never leaves «);» or «},» alone
  $$('[data-cbw] > pre:not(.cb__pre--wrap) > code').forEach((c) => {
    c.innerHTML = c.textContent.split('\n').map((l) => (l.length > 12 ? PX.esc(l.slice(0, -8)) + '<span class="cb__nw">' + PX.esc(l.slice(-8)) + '</span>' : PX.esc(l))).join('\n');
  });
  // a code block with lines past its right edge fades out on the right until it is scrolled to the end (the hint that it scrolls)
  function more() { $$('[data-cbw] > pre').forEach((p) => { const m = p.scrollWidth - p.clientWidth - p.scrollLeft > 1; if (m !== p.hasAttribute('data-more')) p.toggleAttribute('data-more', m); }); }
  $$('[data-cbw] > pre').forEach((p) => p.addEventListener('scroll', more, { passive: true }));
  addEventListener('resize', more, { passive: true });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(more);
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-copy]'); if (!b) return;
    const src = document.getElementById(b.dataset.copy); if (!src) return;
    e.preventDefault();
    copyText(src.textContent.trim() + '\n', b, S('tiers.ca.copied', 'Copied'), S('tiers.ca.copied', 'Copied'));
  });
})();
