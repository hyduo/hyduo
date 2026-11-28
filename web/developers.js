/* Developers (/developers) — the open API docs. The words are in the HTML (data-s, from strings.json); this script draws the copy glyphs,
 * the ticker marks next to «sym», wires the Copy buttons (the text of the code block they name) and drops a line whose copy is missing.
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
    $$('[data-mk]').forEach((s) => { const h = s.dataset.mk.split(' ').map((m) => coin({ sym: m }, 'row')).join(''); if (s.dataset.h !== h) { s.innerHTML = h; s.dataset.h = h; } });
    $$('[data-ep],[data-ln],[data-fd]').forEach((el) => { const id = el.dataset.ep || el.dataset.ln || el.dataset.fd; const t = S(id, ''); el.hidden = !t || t === id; });
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-copy]'); if (!b) return;
    const src = document.getElementById(b.dataset.copy); if (!src) return;
    e.preventDefault();
    copyText(src.textContent.trim() + '\n', b, S('tiers.ca.copied', 'Copied'), S('tiers.ca.copied', 'Copied'));
  });
})();
