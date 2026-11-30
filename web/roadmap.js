/* Roadmap (/roadmap) — two groups from strings.json: Live (roadmap.live.1…13, done: filled check disc) and Next (roadmap.next.N.title /
 * .body, dashed ring with an arrow). The words are baked into the HTML (build-strings-js); this script adds, per item, from an explicit
 * map (not from the words): the tier the feature needs (Holder / Whale chip under the words, same rule as FAQ «What does $HYDUO give me?») and the marks of
 * what it runs on — Hyperliquid and Lighter, Telegram, GitHub, Elysium and the $HYDUO coin. Every mark is one size and one treatment:
 * a 32 px disc (the coin is its own 32 px disc). An item whose copy is missing is dropped. Runs before the render marker (#pe), so the
 * first frame already has the marks; it redraws on a copy change (px:strings, also sent when the token facts land: tier chip wording). */
(() => {
  'use strict';
  const { $$, S, ic, tokenIcon, hbIn } = PX;
  const disc = (inner) => `<span class="rm__m">${inner}</span>`;
  const M = {
    hl: disc('<img src="/img/hyperliquid.svg" alt="" width="20" height="20">'),
    lt: disc('<img src="/img/lighter.svg" alt="" width="20" height="20">'),
    tg: disc(ic('tg')),
    gh: disc(PX.GHMARK),
    ely: disc('<img src="/img/elysium.svg" alt="" width="20" height="20">'),
    hyduo: tokenIcon('row'),
    // Ask AI: the same spark as its button in the ticket; the open API: a code mark
    ai: disc('<svg class="ui" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18"/></svg>'),
    api: disc('<svg class="ui" viewBox="0 0 20 20" aria-hidden="true"><path d="M7 6 3 10l4 4M13 6l4 4-4 4"/></svg>'),
  };
  // item → [tier it needs or null, marks]. Tier facts: faq.a14 / faq.a16 (one click on both legs and auto-close = Whale, Telegram = Holder)
  const MAP = {
    'roadmap.live.1': [null, ['hl', 'lt']],
    'roadmap.live.2': ['whale', ['hl', 'lt']],
    'roadmap.live.3': ['whale', ['hl', 'lt']],
    'roadmap.live.4': ['holder', ['tg']],
    'roadmap.live.5': [null, ['hyduo', 'ely']],
    'roadmap.live.6': [null, ['hl', 'lt']],
    'roadmap.live.7': [null, ['gh']],
    'roadmap.live.8': [null, ['ai']],   // every tier asks (3 / 20 / 200 a day: the /token table)
    'roadmap.live.9': [null, ['api']],
    'roadmap.live.10': ['whale', ['lt', 'hl']],   // keys on a leash: one click = Whale
    'roadmap.live.11': [null, ['lt', 'hl', 'tg']],   // delisting guard: chips for everyone, Telegram for Holder+, auto-close for Whale
    'roadmap.live.12': [null, ['hl', 'lt']],   // auto-listing: every Hyperliquid market that also trades on Lighter, after a check
    'roadmap.live.13': [null, ['hl', 'lt', 'tg']],   // liquidation alerts: page and browser for everyone, Telegram for Holder+
    'roadmap.next.1.title': [null, ['tg']],   // trade from Telegram
    'roadmap.next.2.title': [null, ['hl']],   // spot vs perp, both on Hyperliquid
    'roadmap.next.3.title': [null, ['hl', 'lt']],   // next-hour funding rate
    'roadmap.next.4.title': [null, ['tg']],   // daily earnings report in Telegram
  };
  PX.chrome('roadmap');
  draw();
  PX.boot();
  addEventListener('px:strings', draw);
  PX.tokenP.then(draw);   // the tier chip says «Whale after launch» while the gate is open (no px:strings is sent for that state)
  function draw() {
    $$('[data-rm]').forEach((li) => {
      const id = li.dataset.rm, t = S(id, '');
      li.hidden = !t || t === id;
      const [tier, mk] = MAP[id] || [null, []];
      const h = mk.map((k) => M[k] || '').join(''), th = tier ? hbIn(tier) : '';
      const bm = li.querySelector('.rm__bm');
      if (bm && bm.dataset.h !== h) { bm.innerHTML = h; bm.dataset.h = h; }
      // the tier chip sits under the item's words (its wording changes with the gate: it must not resize the marks column)
      const tx = li.querySelector('.rm__tx'); let tc = tx && tx.querySelector('.rm__tier');
      if (tx && th && !tc) { tc = document.createElement('span'); tc.className = 'rm__tier'; tx.appendChild(tc); }
      if (tc && tc.dataset.h !== th) { tc.innerHTML = th; tc.dataset.h = th; tc.hidden = !th; }
    });
    const n = document.querySelector('.rm__note'); if (n) n.hidden = !S('roadmap.note', '');
  }
})();
