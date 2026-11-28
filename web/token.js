/* Token page (/token) — tiers by the dollar value of $HYDUO held at the 7-day average price (GET /api/token: ca, gate, tiers_usd,
 * delay_s). While the gate is "open" everything is open to everyone and the page says so. No buy link; the CA appears only at launch.
 * «Your tier» reads /api/me only for someone signed in (the Privy bundle loads on the Sign in press or for a returning signer). */
(() => {
  'use strict';
  const { $, S, esc, usd } = PX;
  let T = null, WS = PXW.state(), ME = null;
  PX.chrome('token');
  addEventListener('px:strings', () => { if (T) render(); });
  const DEF = { ca: null, gate: 'open', tiers_usd: { holder: 50, whale: 200 }, delay_s: { crypto: 300, rwa: 1800 } };
  let got = false;
  const first = PX.tokenP.then((t) => { T = t; got = true; }).catch(() => {});
  PX.boot(first).then(async () => {
    if (!got) { T = DEF; render(); }
    await first;
    if (!T) T = DEF;
    render();
    PXW.on((s) => { const was = WS.status; WS = s; if (s.status === 'in' && (was !== 'in' || !ME)) loadMe(); else your(); });
  });
  async function loadMe() { try { ME = await PXW.call('/api/me'); } catch { ME = null; } your(); }

  function render() {
    const open = T.gate === 'open', ca = PX.caOf();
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
    // ≤ 767 the same rows as three cards, one per tier
    $('#tcards').innerHTML = ['free', 'holder', 'whale'].map((k, i) => `<div class="tcard2${k === 'whale' ? ' tcard2--whale' : ''}"><div class="tcard2__h">${PX.chipFor(k)}${price[k] ? `<span class="t-small">${esc(price[k])}</span>` : ''}</div>
      <dl class="kv">${rows.map((r) => `<dt class="t-small">${PX.nbh(esc(S(r[0], '')))}</dt><dd>${r[i + 1]}</dd>`).join('')}</dl></div>`).join('');
    $('#ca').innerHTML = PX.caSlot(true);
    $('#caN').textContent = ca ? S('token.ca.posted', '') : S('token.ca.pending', '');
    $('#tkCta').innerHTML = ca ? '' : PX.XH ? `<a class="btn btn--secondary" data-btn="secondary" href="${PX.xUrl()}" target="_blank" rel="noopener">${PX.XMARK}<span>${esc(innerWidth < 420 ? S('tiers.cta.prelaunch_short', 'Follow on X') : S('tiers.cta.prelaunch', ''))}</span></a>` : '';
    // where $HYDUO lives: the Elysium badge as the kicker, the title, chain / gas / pool (the pool row says where it launches), where the trades run
    const kv = (l, v) => `<dt class="t-body">${esc(S('token.where.' + l + '.label', ''))}</dt><dd class="t-body">${v}</dd>`;
    $('#where').innerHTML = `<span class="badge t-small">${PX.built('token.where.built')}</span><div class="row gap-16" data-ctx="card">${PX.tokenIcon('card')}<h2 class="t-h2">${esc(S('token.where.title', ''))}</h2></div>
      <dl class="kv kv--mid">${kv('chain', esc(S('token.where.chain.value', '')))}${kv('gas', `${PX.coin({ sym: 'HYPE' }, 'card')}<span>${esc(S('token.where.gas.value', ''))}</span>`)}${kv('pool', `${PX.tokenIcon('card')}<span>${esc(S('token.where.pool.value', ''))}</span>`)}</dl>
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
    el.innerHTML = `<div class="stack gap-8"><span class="t-num addr--full">${esc(WS.address || '')}</span>${T.gate === 'open' ? `<span class="tier tier--open">${esc(S('app.tier.chip.prelaunch', 'All open until launch'))}</span>` : PX.chipFor(t)}</div>`
      + (ME && ME.value_usd != null ? `<p class="t-body">${esc(S('token.your.value', '{value} at the 7-day average price', { value: usd(ME.value_usd) }))}</p>` : '')
      + (ME && ME.next && ME.next.need_usd != null ? `<p class="t-body">${esc(S('token.your.next', '{need} more to reach {tier}', { need: usd(ME.next.need_usd), tier: PX.TIER_NAME[ME.next.tier] || '' }))}</p>`
        : ME && t === 'whale' && T.gate !== 'open' ? `<p class="t-body">${esc(S('token.your.top', ''))}</p>` : '');
  }
})();
