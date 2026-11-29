/* Developers (/developers) — the open API docs. The words are in the HTML (data-s, from strings.json); this script draws the copy glyphs,
 * code marks and ticker marks inside the field lines, the «On this page» current link, wires the Copy buttons (the text of the code block
 * they name), drops a line whose copy is missing and marks code blocks that scroll sideways (data-more: a fade on the right edge).
 * It runs before the render marker (#pe), so the first frame already has the glyphs; it redraws on a copy change (px:strings). */
(() => {
  'use strict';
  const { $$, S, ic, coin, copyText } = PX;
  // what in a field line is code: /api paths, arrays (pairs[]), dotted or snake names (hl.f, read_at), hl / lt, JSON values
  const CODE_RE = /\/api\/[\w/{}.-]*[\w}]|\b[a-z]\w*\[\]|\b[a-z][a-z0-9]*(?:[._][a-z0-9]+)+\b|\b(?:hl|lt|null|true|faded|flipped)\b/;
  PX.chrome('developers');
  draw();
  PX.boot();
  addEventListener('px:strings', draw);
  function draw() {
    $$('[data-ic]').forEach((s) => { const h = ic(s.dataset.ic); if (s.dataset.h !== h) { s.outerHTML = h; } });
    $$('[data-gh]').forEach((s) => { s.outerHTML = PX.GHMARK; });
    // field lines: names, paths and values inside the copy are set as code (mono, kept whole: «lt» never reads «It»), and ticker marks sit
    // right before each ticker a line names («like [₿] BTC or [·] IREN»). The copy stays one string; only markup is drawn in.
    $$('.fd dd[data-s], .fdg__h p[data-s]').forEach((s) => {
      const t = S(s.dataset.s, s.textContent);
      const mk = s.dataset.mk ? s.dataset.mk.split(' ').map((m) => m.replace(/[^A-Za-z0-9]/g, '')).filter(Boolean) : [];
      const re = new RegExp((mk.length ? '\\b(?:' + mk.join('|') + ')\\b|' : '') + CODE_RE.source, 'g');
      let h = '', i = 0, m;
      while ((m = re.exec(t))) {
        const w = m[0];
        h += PX.esc(t.slice(i, m.index)) + (mk.includes(w) ? '<span class="fd__tk">' + coin({ sym: w }, 'row') + w + '</span>' : '<code translate="no">' + PX.esc(w) + '</code>');
        i = m.index + w.length;
      }
      h += PX.esc(t.slice(i));
      if (s.dataset.h !== h) { s.innerHTML = h; s.dataset.h = h; }
    });
    $$('[data-ep],[data-ln],[data-fd]').forEach((el) => { const id = el.dataset.ep || el.dataset.ln || el.dataset.fd; const t = S(id, ''); el.hidden = !t || t === id; });
    $$('[data-fg]').forEach((g) => { g.hidden = !g.querySelector('.fd__i:not([hidden])'); });
    more();
  }
  // «On this page»: the link of the last section whose top has passed the upper third of the screen is aria-current
  const navA = $$('.dv__nav > a'); const secs = navA.map((a) => document.getElementById(a.getAttribute('href').slice(1)));
  function here() {
    let k = 0; secs.forEach((x, j) => { if (x && x.getBoundingClientRect().top < innerHeight / 3) k = j; });
    navA.forEach((a, j) => { const on = j === k; if (on !== a.hasAttribute('aria-current')) { if (on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); } });
  }
  addEventListener('scroll', here, { passive: true });
  here();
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
