/* 404 — the site's header and footer around one message (strings notfound.*), on the painting stage (no frieze under it).
 * The engine serves this page for every unknown address. A market address (/pair/…) says the market is not on both exchanges and leads to
 * All markets; the title names the market when the copy has notfound.pair.title. An /app/… typo leads back into the app. Runs before the
 * render marker (#pe), so the first frame already has the right words. */
(() => {
  'use strict';
  const { $, S } = PX;
  PX.chrome('notfound');
  const path = location.pathname;
  // swap the copy id (applyStrings keeps redrawing by data-s), or drop it where the text carries a value from the address
  const swap = (sel, id, fb) => { const e = $(sel); if (!e) return null; const t = S(id, fb || ''); if (!t || t === id) return null; e.dataset.s = id; if (e.textContent !== t) e.textContent = t; return e; };
  if (/^\/pair\//i.test(path)) {
    let raw = ''; try { raw = decodeURIComponent(path.replace(/^\/pair\//i, '')); } catch { raw = ''; }
    const m = raw.match(/^(?:[a-z0-9]+_)?([A-Za-z0-9]{1,16})(?:--|$)/);
    const tt = m ? S('notfound.pair.title', '', { label: m[1].toUpperCase() }) : '', h1 = $('h1[data-s="notfound.title"]');
    if (h1 && tt && tt !== 'notfound.pair.title') { h1.removeAttribute('data-s'); h1.textContent = tt; document.title = tt + ' · ' + PX.brand(); }
    swap('p[data-s="notfound.body"]', 'pair.missing');
    const c = swap('[data-s="notfound.cta"]', 'pair.back', 'All markets'); if (c) c.href = '/app/pairs';
  } else if (/^\/app\//i.test(path)) { const c = $('[data-s="notfound.cta"]'); if (c) c.href = '/app'; }
  PX.boot();
})();
