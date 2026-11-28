/* Roadmap (/roadmap) — two groups from strings.json: Live (roadmap.live.1…7, done: filled check disc) and Next (roadmap.next.N.title /
 * .body, dashed ring with an arrow). The words are baked into the HTML (build-strings-js); this script only adds the marks of what an item
 * names (Hyperliquid / Lighter marks, the Telegram glyph, the Elysium mark, the $HYDUO coin) and drops an item whose copy is missing.
 * It runs before the render marker (#pe), so the first frame already has the marks; it redraws on a copy change (px:strings). */
(() => {
  'use strict';
  const { $$, S, venue, ic, tokenIcon } = PX;
  const ELY = '<img class="netmark" src="/img/elysium.svg" alt="" width="24" height="24">';
  const TG = `<span class="rm__tg">${ic('tg')}</span>`;
  // the marks of what the line names, in reading order of the product: venues, Telegram, the network, the token. A venue mark whose name
  // is printed in the line is decoration (alt ""); a mark the line only implies (HIP-3 → Hyperliquid) keeps its name as alt
  const marks = (t) => {
    const out = [];
    if (/Hyperliquid|HIP-3/.test(t)) out.push(venue('hl', /Hyperliquid/.test(t), '24'));
    if (/Lighter/.test(t)) out.push(venue('lt', 1, '24'));
    if (/Telegram/.test(t)) out.push(TG);
    if (/GitHub/.test(t)) out.push(`<span class="rm__tg">${PX.GHMARK}</span>`);
    if (/Elysium/.test(t)) out.push(ELY);
    if (/\$HYDUO/.test(t)) out.push(tokenIcon('row'));
    return out.join('');
  };
  PX.chrome('roadmap');
  draw();
  PX.boot();
  addEventListener('px:strings', draw);
  function draw() {
    $$('[data-rm]').forEach((li) => {
      const id = li.dataset.rm, t = S(id, '');
      const body = id.endsWith('.title') ? S(id.replace(/\.title$/, '.body'), '') : '';
      li.hidden = !t || t === id;
      const bm = li.querySelector('.rm__bm'); const h = marks(t + ' ' + body);
      if (bm && bm.dataset.h !== h) { bm.innerHTML = h; bm.dataset.h = h; }
    });
    const n = document.querySelector('.rm__note'); if (n) n.hidden = !S('roadmap.note', '');
  }
})();
