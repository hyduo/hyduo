/* FAQ (/faq) — questions and answers from strings.json (faq.q1…faq.qN / faq.a1…faq.aN), in three groups: basics (q1–q9), risks
 * (q10–q14), the token (q15–). The rail links to the groups; the first question starts open. */
(() => {
  'use strict';
  const { $, S, esc } = PX;
  const GROUPS = [[1, 'basics', 'faq.group.basics', 'Basics'], [10, 'risks', 'faq.group.risks', 'Risks'], [15, 'token', 'faq.group.token', 'The token']];
  PX.chrome('faq');
  keep();
  PX.boot().then(() => { if (!$('#fq').children.length || PX.XH) draw(); toHash(); });
  addEventListener('px:strings', draw);
  // a question that ends with the $HYDUO coin: its last word and the coin never part (the coin alone on a line on phones)
  function keep() {
    document.querySelectorAll('#fq .faq__q').forEach((q) => {
      // a word joiner (U+2060) after the last word forbids the break before the coin; the ticker text stays one node next to its coin
      const tk = q.querySelector(':scope > .faq__tk'), tn = tk && tk.previousSibling; if (!tn || tn.nodeType !== 3) return;
      const t = tn.textContent.replace(/\s+$/, ''); if (!t.endsWith('\u2060')) tn.textContent = t + '\u2060';
    });
  }
  // a link to a group (/faq#token) lands on it after the list is redrawn (the redraw replaced the node the browser had scrolled to)
  function toHash() { const id = location.hash.slice(1); const el = id && document.getElementById(id); if (el && Math.abs(el.getBoundingClientRect().top - 32) > 2) el.scrollIntoView(); }
  function draw() {
    const out = [];
    for (let i = 1; i <= 40; i++) {
      const g = GROUPS.find((x) => x[0] === i); if (g) out.push(`<h2 class="t-label faq__grp" id="${g[1]}">${esc(S(g[2], g[3]))}</h2>`);
      const q = S('faq.q' + i, ''), a = S('faq.a' + i, '');
      if (!q || !a) continue;
      const ah = PX.XH ? esc(a).replace(new RegExp('@' + PX.XH + '\\b', 'g'), `<a class="lnk" href="${PX.xUrl()}" target="_blank" rel="noopener">@${PX.XH}</a>`) : esc(a);
      // «Where is the contract address?»: once the CA is out, the answer carries the full address with Copy (the only place it is posted)
      let it = PX.faqItem(q, ah, i === 1);
      if (i === 22 && PX.caOf()) it = it.replace(/<p class="ans t-body"( hidden)?>([\s\S]*?)<\/p><\/details>$/, (m, h, t) => `<div class="ans stack gap-16"${h || ''}><p class="t-body">${t}</p>${PX.caSlot(true)}</div></details>`);
      out.push(it);
    }
    $('#fq').innerHTML = out.join('') || `<p class="t-body">${esc(S('app.errors.generic', ''))}</p>`;
    $('#fqNav').innerHTML = GROUPS.map((g) => `<a class="t-ui" href="#${g[1]}">${esc(S(g[2], g[3]))}</a>`).join('');
    keep();
  }
})();
