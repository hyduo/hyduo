/* Token page (/token) — tiers by the dollar value of $HYDUO held at the 7-day average price (GET /api/token: ca, gate, tiers_usd,
 * delay_s). While the gate is "open" everything is open to everyone and the page says so. No buy link; the CA appears only at launch.
 * «Your tier» reads /api/me only for someone signed in (the Privy bundle loads on the Sign in press or for a returning signer). */
(() => {
  'use strict';
  const { $, S, esc, usd } = PX;
  let T = null, WS = PXW.state(), ME = null;
  PX.chrome('token');
  addEventListener('px:strings', () => { if (T) render(); });
  // until /api/token answers, the launch-state bits (CA, its note, the «open until launch» banner, the X button) are skeletons — never the
  // pre-launch copy drawn over a live token. If it never answers (core keeps its defaults: no «price» key), the CA slot says so.
  let got = false, failed = false;
  const first = PX.tokenP.then((t) => { T = t; got = true; failed = !t || !('price' in t); }).catch(() => { got = true; failed = true; });
  PX.boot(first).then(async () => {
    if (!got) { T = PX.token(); render(true); }
    await first;
    if (!T) T = PX.token();
    render();
    PXW.on((s) => { const was = WS.status; WS = s; if (s.status === 'in' && (was !== 'in' || !ME)) loadMe(); else your(); });
  });
  async function loadMe() { try { ME = await PXW.call('/api/me'); } catch { ME = null; } your(); }

  function render(pending) {
    const open = !pending && !failed && T.gate === 'open', ca = PX.caOf();
    const kk = S('token.kicker', ''); const kl = $('#tkKick .t-label'); if (!kl || kl.textContent !== kk) $('#tkKick').innerHTML = `${PX.tokenIcon('card')}<span class="t-label">${esc(kk)}</span>`;
    $('#open').hidden = !open; if ($('#openT').textContent !== S('token.open', '')) $('#openT').textContent = S('token.open', '');
    const h = T.tiers_usd || { holder: 50, whale: 200 }, d = T.delay_s || { crypto: 300, rwa: 1800 };
    const late = (s, id) => (Math.round(s / 60) === (id.endsWith('crypto') ? 5 : 30) ? S(id, '') : Math.round(s / 60) + ' min');
    const Y = (k) => `<span class="t-body tcell">${PX.nbh(esc(S(k, '')))}</span>`, N = `<span class="t-body tcell c-2">${esc(S('token.cell.no', '—'))}</span>`;
    const rows = [
      ['token.row.feed', Y('token.cell.live'), Y('token.cell.live'), Y('token.cell.live')],
      ['token.row.crypto', `<span class="t-body tcell c-2">${esc(late(d.crypto, 'token.cell.late_crypto'))}</span>`, Y('token.cell.realtime'), Y('token.cell.realtime')],
      ['token.row.rwa', `<span class="t-body tcell c-2">${esc(late(d.rwa, 'token.cell.late_rwa'))}</span>`, Y('token.cell.realtime'), Y('token.cell.realtime')],
      ['token.row.telegram', N, Y('token.cell.yes'), Y('token.cell.yes')],
      ['token.row.presets', `<span class="t-body tcell">${esc(S('token.cell.presets_free', '1'))}</span>`, Y('token.cell.presets_holder'), Y('token.cell.presets_whale')],
      // Ask AI quota per UTC day (engine ai.limit: 3 / 20 / 200) — the AI's limit line sends people here («See tiers»)
      ['token.row.ai', `<span class="t-body tcell">${esc(S('token.cell.ai_free', '3'))}</span>`, `<span class="t-body tcell">${esc(S('token.cell.ai_holder', '20'))}</span>`, `<span class="t-body tcell">${esc(S('token.cell.ai_whale', '200'))}</span>`],
      ['token.row.threshold', N, Y('token.cell.yes'), Y('token.cell.yes')],
      ['token.row.oneclick', N, N, Y('token.cell.yes')],
      ['token.row.autoclose', N, N, Y('token.cell.yes')],
      ['token.row.early', N, N, Y('token.cell.yes')],
    ];
    const price = { free: S('token.table.free_price', ''), holder: h.holder === 50 ? S('token.table.holder_price', 'From $50') : 'From ' + usd(h.holder), whale: h.whale === 200 ? S('token.table.whale_price', 'From $200') : 'From ' + usd(h.whale) };
    // the price stands next to its chip in the column head — no legend row above the table repeating the chips
    const head = (k) => `<span class="thd">${PX.chipFor(k)}${price[k] ? `<span class="t-small">${esc(price[k])}</span>` : ''}</span>`;
    $('#tt').innerHTML = PX.TH([{ k: 'f', t: esc(S('token.table.feature', 'What you get')) }, { k: 'a', t: head('free'), w: 'w-tier' }, { k: 'b', t: head('holder'), w: 'w-tier' }, { k: 'c', t: head('whale'), w: 'w-tier' }])
      + `<tbody>${rows.map(([k, a, b, c]) => `<tr><td data-col="f"><span class="t-body">${PX.nbh(esc(S(k, '')))}</span></td><td data-col="a">${a}</td><td data-col="b">${b}</td><td data-col="c">${c}</td></tr>`).join('')}</tbody>`;
    // ≤ 1023 the same rows as three cards, one per tier: each feature over its value (a feature line can run long; a two-column list
    // squeezed it into three lines beside a short «Yes»)
    $('#tcards').innerHTML = ['free', 'holder', 'whale'].map((k, i) => `<div class="tcard2${k === 'whale' ? ' tcard2--whale' : ''}"><div class="tcard2__h">${PX.chipFor(k)}${price[k] ? `<span class="t-small">${esc(price[k])}</span>` : ''}</div>
      <div class="tcl">${rows.map((r) => `<div class="tcl__i"><span class="t-small c-2">${PX.nbh(esc(S(r[0], '')))}</span>${r[i + 1]}</div>`).join('')}</div></div>`).join('');
    // pending: the panel keeps the shape of its default state (no CA yet), but its words stay invisible until /api/token says which
    // state is true — no pre-launch copy flashes over a live token, and nothing in the rail moves when the answer lands
    $('#caP').classList.toggle('is-pending', !!pending);
    if (failed && !ca && !pending) { $('#ca').innerHTML = `<p class="t-body c-2">${esc(S('app.errors.generic', 'Something went wrong. Try again.'))}</p>`; $('#caN').innerHTML = '&nbsp;'; $('#tkCta').innerHTML = ''; }
    else {
    $('#ca').innerHTML = PX.caSlot(true);
    // the last two words stay together (a lone «fake.» on phones, r6)
    $('#caN').textContent = (ca ? S('token.ca.posted', '') : S('token.ca.pending', '')).replace(/ (\S+)$/, '\u00a0$1');
    // the next step once the token is out: where to get it (Montra, the pool's venue) — a quiet secondary link, no price talk
    $('#tkCta').innerHTML = ca ? `<a class="t-ui lnk tkbuy" href="https://montramarkets.xyz/token/${esc(ca)}" target="_blank" rel="noopener">${PX.tokenIcon('row')}<span data-s="token.buy" data-fb>${esc(S('token.buy', 'Get $HYDUO on Montra'))}</span></a>` : PX.XH ? `<a class="btn btn--secondary" data-btn="secondary" href="${PX.xUrl()}" target="_blank" rel="noopener">${PX.XMARK}<span>${esc(innerWidth < 420 ? S('tiers.cta.prelaunch_short', 'Follow on X') : S('tiers.cta.prelaunch', ''))}</span></a>` : '';
    }
    // where $HYDUO lives: the Elysium badge as the kicker, the title, chain / gas / pool (the pool row says where it launches), where the trades run
    const kv = (l, v) => `<dt class="t-body">${esc(S('token.where.' + l + '.label', ''))}</dt><dd class="t-body">${v}</dd>`;
    $('#where').innerHTML = `<div class="row gap-16" data-ctx="card">${PX.tokenIcon('card')}<h2 class="t-h3">${esc(S('token.where.title', ''))}</h2></div>
      <dl class="kv kv--mid">${kv('chain', esc(S('token.where.chain.value', '')))}${kv('gas', `${PX.coin({ sym: 'HYPE' }, 'card')}<span>${esc(S('token.where.gas.value', ''))}</span>`)}${kv('pool', `<span class="wh__pair">${PX.tokenIcon('card')}${PX.coin({ sym: 'HYPE' }, 'card')}</span><span>${esc(S('token.where.pool.value', ''))}</span>`)}</dl>
      <p class="t-small">${esc(S('token.where.trades', ''))}</p>`;
    your();
  }
  function your() {
    const el = $('#your'); if (!el || !T) return;
    if (WS.status !== 'in') {
      el.innerHTML = `<p class="t-body c-2">${esc(S('token.your.signin', 'Sign in to see your tier.'))}</p>`
        + (WS.status === 'unconfigured' ? `<p class="t-small">${esc(S('app.signin.unconfigured', ''))}</p>`
          : `<button class="btn btn--primary" type="button" data-btn="primary" id="si" ${WS.status === 'loading' ? 'disabled' : ''}>${esc(WS.status === 'loading' ? S('app.signin.waiting', 'Waiting for your wallet…') : S('app.signin.button', 'Sign in'))}</button>`);
      const si = $('#si'); if (si) si.addEventListener('click', () => PXW.signIn().catch(() => {}));
      return;
    }
    const t = (ME && ME.tier) || 'free';
    el.innerHTML = `<div class="stack gap-8">${WS.address ? PX.addrHtml(WS.address) : ''}${T.gate === 'open' ? `<span class="tier tier--open">${esc(S('app.tier.chip.prelaunch', 'All open until launch'))}</span>` : PX.chipFor(t)}</div>`
      + (ME && ME.value_usd != null ? `<p class="t-body">${esc(S('token.your.value', '{value} at the 7-day average price', { value: usd(ME.value_usd) }))}</p>` : '')
      + (ME && ME.next && ME.next.need_usd != null ? `<p class="t-body">${esc(S('token.your.next', '{need} more to reach {tier}', { need: usd(ME.next.need_usd), tier: PX.TIER_NAME[ME.next.tier] || '' }))}</p>`
        : ME && t === 'whale' && T.gate !== 'open' ? `<p class="t-body">${esc(S('token.your.top', ''))}</p>` : '');
  }
})();
