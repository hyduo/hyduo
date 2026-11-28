/* FAQ (/faq) — questions and answers from strings.json (faq.q1…faq.qN / faq.a1…faq.aN), in three groups: basics (q1–q9), risks
 * (q10–q14), the token (q15–). The rail links to the groups; the first question starts open. */
(() => {
  'use strict';
  const { $, S, esc } = PX;
  const GROUPS = [[1, 'basics', 'faq.group.basics', 'Basics'], [10, 'risks', 'faq.group.risks', 'Risks'], [15, 'token', 'faq.group.token', 'The token']];
  PX.chrome('faq');
  PX.boot().then(() => { if (!$('#fq').children.length || PX.XH) draw(); });
  addEventListener('px:strings', draw);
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
  }
})();
