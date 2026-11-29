/* One-click on both legs, in the cabinet. The trading layer is oneclick/ (served at /oneclick/) — imported only on the first trade intent (the Lighter signer is 7.6 MB). Rules:
 *  • Whale gate: tier must be whale unless gate is "open"; otherwise the WHALE badge and /token instead of trading.
 *  • First use: setup({wallet, plan:true}).asks shown in a confirm step (what the wallet signs and why), then setup({wallet}).
 *  • Before sending: preflight(pair, preset) → reasons in plain words and the plan; only the final Confirm press calls openBoth.
 *    openBoth / closeBoth never run without a direct click.
 *  • navigator.locks 'hyduo-trade' so only one tab trades at a time; 'busy' = ignore double clicks.
 *  • 'unwind-failed' → a loud banner that stays (also across reloads) with the open leg and a Close button (closeBoth).
 *  • Sign-out or wallet change → OneClick.signOut(). */
(() => {
  'use strict';
  const { $, $$, S, esc, pct, usd, money, coin, venue, VN, badge, api, tag, dot } = PX;
  let OC = null, ctx = null;   // ctx: {tier, gate, preset, pairOf, onDone, oneclick}
  const BANNER_KEY = 'px.openleg';

  const load = async () => { if (!OC) OC = await import('/oneclick/both.js'); return OC; };
  // Lighter market id comes with every pair from the engine (/api/state, /api/pair: lt.id)
  const ltId = (p) => (p.lt && p.lt.id != null ? +p.lt.id : null);
  async function ocPair(p) {
    return { key: p.key, long: p.long, hl: { name: (p.hl && p.hl.name) || p.hl_name || p.sym, vol: p.hl && p.hl.vol }, lt: { id: ltId(p), vol: p.lt && p.lt.vol } };
  }
  const allowed = () => ctx.gate === 'open' || ctx.tier === 'whale';
  const vname = (v) => VN[v] || v || '';
  const codeText = (e) => {
    if (!e) return S('app.errors.generic', 'Something went wrong. Try again.');
    if (e.code === 'user-rejected') return S('app.errors.wallet_rejected', 'Signature declined in your wallet.');
    if (e.code === 'margin') return S('app.errors.margin', 'Not enough margin on {venue}. Deposit, or lower the size or raise leverage.', { venue: vname(e.venue) });
    if (e.code === 'setup') return S('app.errors.keys_setup', "Turn on one click first: approve a trading key on each exchange and set the Lighter key's limits. Three signatures.");   // u1-keys: + the Lighter limits signature
    if (e.code === 'key') return S('app.errors.keys_missing', "One-click keys aren't in this browser any more. Approve new ones to trade from here.");
    if (e.code === 'key-expired' || e.code === 'market-not-allowed') return keyText(e, null);   // u1-keys
    if (e.code === 'markets-unknown') return S('app.keys.markets_unknown', "This browser can't read your expired Lighter key's markets. Open the market you trade and extend the key there.");
    if (e.code === 'too-many-markets') return S('app.keys.too_many', 'Your Lighter key already names 16 markets, each with an open position. Close one of them to allow this market.');
    const base = (OC && OC.CODES && OC.CODES[e.code]) || e.reason || e.message || e.code;
    return (e.venue ? vname(e.venue) + ': ' : '') + base + (e.detail && typeof e.detail === 'string' && !base.includes(e.detail) ? ' (' + e.detail + ')' : '');
  };

  // ---- u1-keys: the keys' limits in words, and the one-signature fixes («Allow this market», «Extend» in Settings) ----------------------
  const dateOf = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  // the Lighter markets the fresh key is limited to: the market being opened first, then the markets of the person's Hyduo positions
  const held = () => { try { return ((ctx && ctx.held && ctx.held()) || []).map(Number).filter((x) => Number.isSafeInteger(x)); } catch { return []; } };
  const scope = (p) => [...new Set([p ? ltId(p) : null, ...held()].filter((x) => x != null))];
  function keyText(r, p) {
    if (r.code === 'key-expired') return S('app.keys.expired', 'Your {venue} key expired. Extend it in Settings.', { venue: vname(r.venue) });
    return p ? S('app.keys.not_allowed', "Your Lighter key can't trade {market} yet. Allow it with one signature.", { market: PX.labelText(p) })
      : S('app.keys.not_allowed_here', "Your Lighter key can't trade this market yet.");
  }
  const isKey = (r) => r && (r.code === 'key-expired' || r.code === 'market-not-allowed');
  function keyActs(rs) {
    const ex = rs.some((r) => r.code === 'key-expired'), na = rs.find((r) => r.code === 'market-not-allowed' && r.market != null);
    if (!ex && !na) return '';
    // an expired key gets «Extend key» right here (one signature, this market in hand) next to Settings; «Allow this market» also renews it
    const exv = !na && rs.find((r) => r.code === 'key-expired' && r.venue === 'lt');
    return `<div class="acts">${na ? `<button class="btn btn--secondary" type="button" data-btn="secondary" data-allow="${+na.market}">${esc(S('app.keys.allow', 'Allow this market'))}</button>` : ''}${exv ? `<button class="btn btn--secondary" type="button" data-btn="secondary" data-renew="lt">${esc(S('app.keys.renew', 'Extend key'))}</button>` : ''}${ex ? `<a class="btn btn--secondary" data-btn="secondary" href="/app/settings" data-view="settings">${esc(S('app.keys.extend_cta', 'Open Settings'))}</a>` : ''}</div><p class="t-small" id="kaMsg" role="status"></p>`;
  }
  // «Allow this market» / «Renew key»: one wallet signature (oneclick allowMarket / extendKeys → Lighter setApiKeyRestrictions, or a new
  // Hyperliquid agent when HL_EXPIRY is on), no order; then `again()` redraws (the same window, preflight re-run)
  function bindKeyActs(again, ids) {   // ids: the Lighter markets in hand (the pair's first) for a renew whose list can't be read
    const d = $('#dlg'), a = $('[data-allow],[data-renew]', d), l = $('a[data-view="settings"]', d);
    if (l) l.addEventListener('click', () => d.close());
    if (!a) return;
    const t0 = a.textContent, renew = a.dataset.renew;
    a.addEventListener('click', async () => {
      if (a.disabled) return;
      a.disabled = true; a.textContent = S('app.signin.waiting', 'Waiting for your wallet…'); lock(true);
      let r;
      try { const wallet = await PXW.wallet(), OCm = await load(); r = await exclusive(() => (renew ? OCm.extendKeys({ wallet, venue: renew, held: ids || held() }) : OCm.allowMarket({ wallet, id: +a.dataset.allow }))); }
      catch (e) { r = { ok: false, code: e.code || 'rejected', reason: e.message }; }
      lock(false);
      if (r && r.ok) { if (window.PXA && PXA.toast) PXA.toast(renew ? S('app.keys.renewed', 'Key extended for 30 days.') : S('app.keys.allowed', 'Market allowed for your Lighter key.')); again(); return; }
      a.disabled = false; a.textContent = t0;
      const m = $('#kaMsg', d); if (m) { m.textContent = codeText(r); m.className = 't-small c-dn'; }
    });
  }

  // ---- the window ------------------------------------------------------------------------------------------------------------------
  function show(head, body) {
    let d = $('#dlg');
    if (!d.open) { const n = d.cloneNode(false); d.replaceWith(n); d = n; }
    const had = d.open && d.contains(document.activeElement);
    d.innerHTML = `<div class="dlg__p"><div class="dlg__h" data-ctx="card">${head}<button class="btn btn--icon" type="button" data-btn="icon" data-x aria-label="${esc(S('nav.close', 'Close'))}">${PX.ic('close')}</button></div><div class="dlg__b">${body}</div></div>`;
    // a11y S10: the window is named by its heading; a redraw never drops the focus to <body>
    const h2 = d.querySelector('.dlg__h h2'); if (h2) { h2.id = 'dlgT'; d.setAttribute('aria-labelledby', 'dlgT'); } else d.removeAttribute('aria-labelledby');
    d.querySelectorAll('[data-st],.legp').forEach((e) => e.setAttribute('aria-live', 'polite'));
    d.querySelectorAll('a[target=_blank]:not([aria-label])').forEach((e) => e.setAttribute('aria-label', e.textContent.trim() + ' ' + S('a11y.new_tab', '(opens in a new tab)')));
    if (had || d.open) setTimeout(() => { if (!d.open || d.contains(document.activeElement)) return; const f = d.querySelector('[data-x]'); if (f) f.focus(); /* never a trade button: Enter must not confirm by accident */ }, 0);
    $('[data-x]', d).addEventListener('click', () => { if (!d.dataset.locked) d.close(); });
    d.onclick = (e) => { if (e.target === d && !d.dataset.locked) d.close(); };
    d.oncancel = (e) => { if (d.dataset.locked) e.preventDefault(); };
    if (!d.open) { if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', ''); PX.ovl(true); d.addEventListener('close', () => PX.ovl(false), { once: true }); }
    return d;
  }
  const lock = (on) => { const d = $('#dlg'); if (on) d.dataset.locked = '1'; else delete d.dataset.locked; };
  const H = (p, t) => `${p ? coin(p, 'card') : ''}<h2 class="t-h3">${esc(t)}</h2>`;
  const wait = (p, t) => show(H(p, t), `<div class="row gap-12"><span class="spin" aria-hidden="true"></span><span class="t-body">${esc(S('app.oneclick.loading', 'One moment…'))}</span></div><span class="sk" data-skeleton></span><span class="sk" data-skeleton></span>`);
  const P = (t, cls = '') => `<p class="t-body${cls ? ' ' + cls : ''}">${esc(t)}</p>`;
  const ONE = (inner) => `<div class="acts">${inner}</div>`;
  const manualLinks = (p) => `<div class="acts acts--duo"><a class="btn btn--secondary" data-btn="secondary" href="${PX.tradeUrl('hl', p)}" target="_blank" rel="noopener">${venue('hl', 1)}<span>${esc(S('app.alerts.link.hl', 'See it on Hyperliquid'))}</span></a><a class="btn btn--secondary" data-btn="secondary" href="${PX.tradeUrl('lt', p)}" target="_blank" rel="noopener">${venue('lt', 1)}<span>${esc(S('app.alerts.link.lt', 'See it on Lighter'))}</span></a></div>`;
  const gateBox = (t) => `<div class="tk__gate stack gap-12"><div class="row gap-12">${PX.ic('lock')}${PX.hbIn('whale')}</div><p class="t-body">${esc(t)}</p></div>`;

  function gateWindow(p, title) {
    show(H(p, title), `${gateBox(S('app.open.gate', 'One click on both legs needs Whale.'))}
      ${P(S('app.open.manual', 'Open each leg on its exchange: long on {long_venue}, short on {short_venue}, {size} each.', { long_venue: vname(p.long), short_venue: vname(p.long === 'hl' ? 'lt' : 'hl'), size: money(ctx.preset().size_usd) }))}
      ${manualLinks(p)}${ONE(`<a class="btn btn--secondary" data-btn="secondary" href="/token">${esc(S('app.tier.cta', 'See tiers'))}</a>`)}`);
  }

  // before launch a signed-out press on a Whale action shows what the tier is first, then Privy on «Sign in»
  function signInNote(p, title) {
    show(H(p, title), `${gateBox(S('app.tier.gate.whale_prelaunch', 'One click on both legs is a Whale feature after launch. Open to everyone until then.'))}
      ${ONE(`<button class="btn btn--primary btn--block" type="button" data-btn="primary" data-si>${esc(S('app.signin.button', 'Sign in'))}</button>`)}${manualLinks(p)}`);
    $('#dlg [data-si]').addEventListener('click', () => { $('#dlg').close(); PXW.signIn().catch(() => {}); });
  }

  // setup: two key blocks with Can / Can't, stored-in-this-browser, and a status line per signature
  async function ensureSetup(p, title) {
    const W = PXW, OCm = await load();
    const st = await OCm.status(W.state().address);
    if (st.ready) { try { localStorage.setItem('px.oc.ready.' + W.state().address, '1'); } catch { /* private window */ } return true; }
    let wallet;
    try { wallet = await W.wallet(); } catch (e) {
      const why = W.state().status !== 'in' ? S('app.errors.session', 'You were signed out. Sign in again to carry on.')
        : W.dev ? S('app.errors.dev_wallet', 'Test sign-in has no wallet to sign with, so one click is off here.')
        : S('app.errors.wallet_unreachable', "Your wallet didn't answer.");
      show(H(p, title), `${P(why)}${p ? manualLinks(p) : ''}`); return false;
    }
    const plan = await OCm.setup({ wallet, plan: true, markets: scope(p) });   // u1-keys: the Lighter key's markets
    const noAcct = [plan.hl, plan.lt].filter((x) => x && x.code === 'no-account');
    const asks = plan.asks || [];
    const need = (v) => asks.some((a) => a.venue === v);
    // u1-keys: what each key will be limited to (the Lighter limits ask names the markets and the date; the Hyperliquid ask the date)
    const limLine = (v) => {
      const l = asks.find((x) => x.venue === v && (v === 'hl' || x.kind === 'limits')); if (!l) return '';
      // HL_EXPIRY off (oneclick/hl.js): the Hyperliquid agent has no expiry, said as it is
      if (v === 'hl' && !l.validUntil) return `<p class="t-small">${esc(S('app.settings.keys.hl_noexp', 'Hyperliquid key: no expiry, revoke it any time'))}</p>`;
      const date = dateOf(v === 'hl' ? l.validUntil : l.validUntil * 1000), n = (l.markets || []).length;
      return `<p class="t-small">${esc(v === 'hl' ? S('app.setup.limits_hl', 'Expires {date}', { date })
        : n === 1 ? S('app.setup.limits_lt_one', 'Trades one market only, until {date}', { date }) : n ? S('app.setup.limits_lt', 'Trades {n} markets only, until {date}', { n, date })
        : S('app.setup.limits_lt_none', 'Expires {date}. The first market you open asks one more signature.', { date }))}</p>`;
    };
    const block = (v) => {
      const a = asks.find((x) => x.venue === v), done = !need(v) && !noAcct.some((x) => x.venue === v);
      return `<div class="keyb"><div class="row gap-12">${venue(v, 1, '24')}<span class="t-name" style="flex:1">${esc(S('app.setup.key_' + v, v === 'hl' ? 'Hyperliquid key' : 'Lighter key'))}</span><span class="t-small" data-st="${v}">${esc(done ? S('app.setup.status.ok', 'Signed') : '')}</span></div>
        <ul class="rsn"><li><span class="lidot">${dot('')}</span><span class="t-small">${esc(S('app.setup.can', 'Can: place and close orders'))}</span></li><li><span class="lidot">${dot('dn')}</span><span class="t-small">${esc(S('app.setup.cant_' + v, ''))}</span></li></ul>
        ${v === 'hl' && st.hl && st.hl.expired ? `<p class="t-small c-warn">${esc(S('app.setup.hl_expired', 'Your Hyperliquid key expired. Approve a new one with one signature.'))}</p>` : ''}${limLine(v)}${a && a.replaces ? `<p class="t-small c-warn">${esc(a.replaces)}</p>` : ''}</div>`;
    };
    const noHtml = noAcct.map((x) => `<p class="t-small c-dn">${esc(vname(x.venue))}: ${esc(OCm.CODES['no-account'])} <a class="lnk" href="${x.venue === 'hl' ? 'https://app.hyperliquid.xyz/portfolio' : 'https://app.lighter.xyz/portfolio'}" target="_blank" rel="noopener">${esc(x.venue === 'hl' ? S('app.settings.funds.hl', 'Hyperliquid account') : S('app.settings.funds.lt', 'Lighter account'))}</a></p>`).join('');
    return new Promise((done) => {
      show(H(p, S('app.setup.title', 'Turn on one click')),
        `${P(S('app.setup.body', ''))}${block('hl')}${block('lt')}<p class="t-small">${esc(S('app.setup.stored', ''))}</p>${noHtml}
        ${ONE(`<button class="btn btn--primary btn--block" type="button" data-btn="primary" data-ok ${noAcct.length || !asks.length ? 'disabled' : ''}>${esc(S('app.oneclick.approve', 'Approve in your wallet'))}</button>`)}<p class="t-small" id="suMsg" role="status"></p>`);
      const ok = $('#dlg [data-ok]');
      if (!ok) return done(false);
      ok.addEventListener('click', async () => {
        ok.disabled = true; ok.textContent = S('app.signin.waiting', 'Waiting for your wallet…'); lock(true);
        ['hl', 'lt'].forEach((v) => { const e = $(`#dlg [data-st="${v}"]`); if (e && need(v)) e.textContent = S('app.setup.status.wait', 'Waiting for your signature'); });
        try {
          const r = await OCm.setup({ wallet, markets: scope(p) });   // u1-keys
          lock(false);
          ['hl', 'lt'].forEach((v) => { const e = $(`#dlg [data-st="${v}"]`); if (e && r[v]) { e.textContent = r[v].ready ? S('app.setup.status.ok', 'Signed') : codeText(r[v]); e.classList.toggle('c-dn', !r[v].ready); } });
          if (r.ready) {
            try { localStorage.setItem('px.oc.ready.' + W.state().address, '1'); } catch { /* private window */ }
            $('#suMsg').textContent = S('app.setup.done', 'One click is on in this browser.');
            // u1-keys: a clean setup is said once (#suMsg above, as before minus the repeated toast); a key whose limits were not set
            // (declined or refused) gets one toast, since this window closes now — Settings has «Set Lighter limits»
            const nolim = r.lt && r.lt.limits && !r.lt.limits.ok;
            if (nolim && window.PXA && PXA.toast) PXA.toast(S('app.setup.limits_failed', 'Your Lighter key has no limits yet: set them in Settings.'));
            done(true); return;
          }
          const bad = [r.hl, r.lt].find((x) => x && !x.ready && x.code);
          $('#suMsg').textContent = codeText(bad); $('#suMsg').className = 't-small c-dn'; ok.disabled = false; ok.textContent = S('app.oneclick.approve', 'Approve in your wallet');
        } catch (e) { lock(false); $('#suMsg').textContent = codeText(e); $('#suMsg').className = 't-small c-dn'; ok.disabled = false; ok.textContent = S('app.oneclick.approve', 'Approve in your wallet'); }
      });
      $('#dlg').addEventListener('close', () => done(false), { once: true });
    });
  }

  // one tab at a time
  async function exclusive(fn) {
    if (!navigator.locks || !navigator.locks.request) return fn();
    return navigator.locks.request('hyduo-trade', { ifAvailable: true }, async (l) => (l ? fn() : { ok: false, code: 'other-tab' }));
  }

  // free margin on each venue, read from the user's own accounts (public reads in oneclick/hl.js and oneclick/lighter.js)
  async function freeMargins(address, hlName) {
    const out = { hl: null, lt: null };
    const dexName = String(hlName || '').includes(':') ? String(hlName).split(':')[0] : '';
    try { const Hm = await import('/oneclick/hl.js'); const fm = await Hm.freeMargin(address, dexName); out.hl = fm ? +fm.free : null; } catch { /* unknown */ }
    try { const L = await import('/oneclick/lighter.js'); const i = await L.accountIndex(address); if (i != null) { const s = await L.snapshot(i); out.lt = s ? +s.available : null; } } catch { /* unknown */ }
    return out;
  }
  // c10: a fill price keeps at least two decimals ($101.10 next to $101.23, never $101.1); under $100 up to four, trailing zeros past two cut
  const px = (v) => (v == null || !isFinite(v) ? '—' : '$' + (v >= 1000 ? (+v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v >= 100 ? (+v).toFixed(2) : v >= 1 ? (+v).toFixed(4).replace(/(\.\d{2}\d*?)0+$/, '$1') : (+v).toPrecision(4)));
  const takers = (p) => ((p.hl && +p.hl.taker) || 0.045) + ((p.lt && +p.lt.taker) || 0);
  // c9: dt / dd of the confirm window; dtc / ddc add classes (a leg row puts its size on its own line under ≤ 767, a word is never mono)
  const kvRow = (dt, dd, cls = '', dtc = '', ddc = 't-num') => `<dt class="t-body${dtc ? ' ' + dtc : ''}">${dt}</dt><dd class="${ddc}${cls ? ' ' + cls : ''}">${dd}</dd>`;
  const legHead = (v, side) => `<span class="row gap-12">${tag(side)}${venue(v, 1)}<span>${esc(VN[v])}</span></span>`;
  // a preflight reason already sits next to its venue's mark: «Lighter: …» / «Hyperliquid already holds …» lose the repeated name. c10 (display
  // only): every line starts with a capital, the exchange's internal market name («para:DRV») is the market's label, «3x» is «3×» and
  // dollar sums read like the rest of the window ($200,000.00)
  const noVenue = (t, v, p, hlName) => {
    let s1 = String(t || '');
    if (v && VN[v]) s1 = s1.replace(new RegExp('^' + VN[v] + '(?::\\s*|\\s+(?=\\p{Ll}))', 'u'), '');
    if (p && hlName && String(hlName).includes(':')) s1 = s1.split(String(hlName)).join(PX.labelText(p));
    s1 = s1.replace(/(\d)x\b/g, '$1×').replace(/\$(\d+(?:\.\d+)?)/g, (m0, n) => '$' + (+n).toLocaleString('en-US', { minimumFractionDigits: n.includes('.') ? 2 : 0, maximumFractionDigits: 2 }));
    return s1.charAt(0).toUpperCase() + s1.slice(1);
  };
  // c10: a coin size with thousands separators, digit for digit as the plan has it (a string: no float rounding)
  const coinSize = (s0) => { const [i, f] = String(s0).split('.'); return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f ? '.' + f : ''); };
  // c10: margin sums for the free-margin rows and the shortfall banner: whole dollars, or cents whenever a whole-dollar rounding could make
  // a shortfall read as «$5,000 needed, $5,000 available»
  const usdC = (v) => '$' + (+v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // ---- safety net: never open a closed alert, never open against the side the live rates pay now ------------------------------------
  // long goes where funding is lower: the live pair from /api/state (ctx.live) decides; null = no gap or unknown
  const liveLong = (q) => {
    if (!q) return null;
    const a = q.hl && q.hl.f != null && q.hl.f !== '' ? +q.hl.f : NaN, b = q.lt && q.lt.f != null && q.lt.f !== '' ? +q.lt.f : NaN;
    if (isFinite(a) && isFinite(b)) return a < b ? 'hl' : b < a ? 'lt' : null;
    return q.long === 'hl' || q.long === 'lt' ? q.long : null;
  };
  const sideStale = (p) => { if (!p || p.ended_at != null) return true; const L = liveLong((ctx.live && ctx.live(p.key)) || p); return !L || L !== p.long; };
  const changed = (p, title) => show(H(p, title), `${P(S('app.open.gap_changed', 'The gap changed — check the side again.'), 'c-dn')}${ONE(`<a class="btn btn--secondary" data-btn="secondary" href="${PX.pairUrl(p.key)}">${esc(S('app.open.gap_changed_cta', 'See the market now'))}</a>`)}`);

  // ---- open both: confirm with every dollar shown, two-line progress, receipt --------------------------------------------------------
  // chosen = what the ticket shows ({size_usd, leverage}); without it the stored ticket (ctx.preset). The leverage is the ticket's step,
  // never above the market's max (PX.tkLev), so the window and the orders carry the number the card showed.
  async function openBoth(p, chosen) {
    const title = S('app.open.title', 'Open both legs on {label}', { label: PX.labelText(p) });
    if (sideStale(p)) return changed(p, title);
    if (!allowed()) return gateWindow(p, title);
    if (PXW.state().status !== 'in') return ctx.gate === 'open' && ctx.tier !== 'whale' ? signInNote(p, title) : PXW.signIn().catch(() => {});
    if (!ctx.oneclick()) return show(H(p, title), `${P(S('app.open.manual', '', { long_venue: vname(p.long), short_venue: vname(p.long === 'hl' ? 'lt' : 'hl'), size: money(ctx.preset().size_usd) }))}${manualLinks(p)}`);
    wait(p, title);
    let OCm;
    try { OCm = await load(); } catch { return show(H(p, title), `${P(OC && OC.CODES ? OC.CODES.signer : S('app.errors.generic', ''))}${manualLinks(p)}`); }
    if (!(await ensureSetup(p, title))) return;
    wait(p, title);
    const pair = await ocPair(p), pre = chosen && +chosen.size_usd > 0 ? chosen : ctx.preset();
    if (pair.lt.id == null) return show(H(p, title), `${P(S('pair.missing', ''))}${manualLinks(p)}`);
    const preset = { size_usd: +pre.size_usd || 1000, leverage: PX.tkLev(+pre.leverage || 2, p) };
    let pf, fm;
    try { [pf, fm] = await Promise.all([OCm.preflight(pair, preset), freeMargins(PXW.state().address, pair.hl.name)]); } catch (e) { return show(H(p, title), `${P(codeText(e), 'c-dn')}${manualLinks(p)}`); }
    const pl = pf.plan || {}, sym = p.sym || '';
    const warns = (pf.warnings || []).map((w) => `<li>${w.venue ? venue(w.venue) : ''}<span class="t-small c-warn">${esc(noVenue(w.text, w.venue, p, pair.hl.name))}</span></li>`).join('');
    const net = p.ended_at == null ? (p.net_now ?? p.last_net ?? p.net) : p.net;
    const fees = preset.size_usd * takers(p) / 100;
    const gap = pl.hl && pl.lt && pl.hl.mark > 0 && pl.lt.mark > 0 ? (pl.hl.mark / pl.lt.mark - 1) * 100 : null;
    const need = pl.needUsd || preset.size_usd / preset.leverage;
    const shortOf = ['hl', 'lt'].filter((v) => fm[v] != null && fm[v] < need);
    // c10 (display only — need / shortOf / the button stay as they were): the banner below says every short exchange, so the preflight's own
    // margin line for that exchange is not said a second time; sums in cents when a dollar rounding would hide the shortfall
    const reasons = (pf.reasons || []).filter((r) => !(r.code === 'margin' && shortOf.includes(r.venue))).map((r) => `<li>${r.venue ? venue(r.venue) : ''}<span class="t-small c-dn">${esc(isKey(r) ? keyText(r, p) : noVenue(r.text, r.venue, p, pair.hl.name))}</span></li>`).join('');   // u1-keys: key reasons in the page's words
    const near = ['hl', 'lt'].some((v) => fm[v] != null && Math.abs(fm[v] - need) < 1);
    const mUsd = (v) => (near ? usdC(v) : usd(v));
    const shortLines = shortOf.map((v) => `<span class="t-body">${esc(S('app.trade.margin_short', 'Not enough margin on {venue}: {need} needed, {avail} available.', { venue: VN[v], need: mUsd(need), avail: mUsd(fm[v]) }))}</span>`).join('');
    // c9: the margin a leg needs is said once («Margin per leg»); each exchange row is only what is free there (red when short)
    const mrow = (v) => { const av = fm[v], short = av != null && av < need; return kvRow(`${venue(v, 1)}<span>${esc(S('app.trade.avail', 'Available on {venue}', { venue: VN[v] }))}</span>`, esc(av == null ? '—' : mUsd(av)), short ? 'c-dn' : ''); };
    // the legs in the site's order (Hyperliquid, then Lighter), each with its side tag; the coin size of a leg under its venue on phones
    const legRow = (v) => kvRow(legHead(v, v === p.long ? 'long' : 'short'), esc(pl.size ? coinSize(pl.size) + ' ' + sym : ''), '', 'cf__leg', 't-num cf__sz');
    const pb = p.ended_at == null ? (p.payback_h_now ?? p.payback_h) : p.payback_h;
    show(H(p, title), `<div class="tk__well"><span class="t-small">${esc(S('app.oneclick.size', 'Size per leg'))}</span><span class="t-figxl">${money(preset.size_usd)}</span></div>
      <dl class="kv">
        ${legRow('hl')}${legRow('lt')}
        ${kvRow(esc(S('calc.leverage', 'Leverage')), esc(preset.leverage + '×'))}
        ${kvRow(esc(S('calc.margin', 'Margin per leg')), esc(mUsd(need)))}
        ${mrow('hl')}${mrow('lt')}
        ${kvRow(esc(S('app.trade.fees', 'Entry fees, both legs')), usd(fees))}
        ${gap != null ? kvRow(esc(S('app.trade.price_gap', 'Price gap')), (gap > 0 ? '+' : gap < 0 ? '−' : '') + Math.abs(gap).toFixed(2) + '%') : ''}
        ${net != null ? kvRow(esc(S('calc.per_h', 'The gap now')), esc(S('calc.per_h_val', '{usd_h} / h', { usd_h: usd((net / 100) * preset.size_usd) })), 'c-acc') : ''}
        ${pb != null ? kvRow(esc(S('calc.payback', 'Fees covered in')), (+pb).toFixed(1) + ' h') : ''}
        ${pl.first ? kvRow(esc(S('app.oneclick.first', 'Opens first')), `${esc(vname(pl.first))}`, '', '', 't-body') : ''}
      </dl>
      ${shortOf.length ? `<div class="banner banner--dn"><div class="stack gap-8">${shortLines}<span class="t-body">${esc(S('app.errors.margin', '', { venue: VN[shortOf[0]] }).split('. ').slice(1).join('. '))}</span></div></div>` : ''}
      ${reasons ? `<ul class="rsn">${reasons}</ul>` : ''}${keyActs(pf.reasons || [])}${warns ? `<ul class="rsn">${warns}</ul>` : ''}
      <p class="t-small">${esc(S('app.trade.fallback', ''))} ${esc(S('app.open.risk', ''))}</p>
      ${ONE(`<button class="btn btn--primary btn--block" type="button" data-btn="primary" data-go ${pf.ok && !shortOf.length ? '' : 'disabled'}>${esc(S('app.open.confirm', 'Open both legs'))}</button>`)}<p class="t-small" id="trMsg" role="status"></p>`);
    bindKeyActs(() => openBoth(p, chosen), scope(p));                 // u1-keys: «Allow this market» → the same window again, preflight re-run
    const go = $('#dlg [data-go]');
    if (!go || !pf.ok) return;
    go.addEventListener('click', async () => {
      if (go.disabled) return;
      if (sideStale(p)) return changed(p, title);
      go.disabled = true; lock(true);
      const first = pl.first || p.long, second = first === 'hl' ? 'lt' : 'hl';
      progress(p, title, [[first, 'opening'], [second, 'waiting']]);
      let r;
      try { r = await exclusive(() => OCm.openBoth(pair, preset)); } catch (e) { r = { ok: false, code: e.code || 'unknown', reason: e.message }; }
      lock(false);
      if (r.code === 'busy') return;
      result(p, pair, r, preset, { first, second, fees });
      ctx.onDone();
    });
  }
  // one row per leg: «1 · ↗ Long · [mark] Lighter …… Filled $556.43»; a failed leg's reason is its own line under the row (c9)
  function legLine(p, n, v, st, priceV) {
    const side = p.long === v ? 'long' : 'short';
    const t = { opening: S('app.trade.leg.opening', 'opening…'), waiting: S('app.trade.leg.waiting', 'waiting'), filled: S('app.trade.leg.filled', 'filled at {price}', { price: px(priceV) }),
      closing: S('app.trade.leg.closing', 'closing…'), closed: S('app.trade.leg.closed', 'closed at {price}', { price: px(priceV) }), failed: S('app.trade.leg.failed', 'failed: {reason}', { reason: priceV || '' }), not_sent: S('app.trade.leg.not_sent', 'not sent') }[st] || st;
    const KIND = { waiting: '', opening: 'run', closing: 'run', filled: 'ok', closed: '', closed_back: '', failed: 'fail', not_sent: '' };
    const WORD = { waiting: 'Waiting', opening: 'Opening', filled: 'Filled', failed: 'Failed', closing: 'Closing', closed: 'Closed', closed_back: 'Closed back', not_sent: 'Not sent' };
    const detail = st === 'failed' ? (priceV || '') : priceV != null && priceV !== '' && (st === 'filled' || st === 'closed' || st === 'closed_back') ? px(priceV) : '';
    const chip = `<span class="lst${KIND[st] ? ' lst--' + KIND[st] : ''}"${st === 'closed_back' ? ` data-tip="${esc(S('app2.leg.closed_back_help', ''))}"` : ''}>${st === 'opening' || st === 'closing' ? '<span class="spin" aria-hidden="true"></span>' : ''}<span>${esc(S('app2.leg.' + st, WORD[st] || st))}</span></span>`;
    return `<li aria-label="${esc(S('app.trade.leg', '{n} · {side} on {venue}', { n, side: S('app.positions.side.' + side, side === 'long' ? 'Long' : 'Short'), venue: VN[v] }))} · ${esc(t)}"><span class="t-nums">${n}</span><span class="row gap-12">${tag(side)}<span class="row gap-12 legp__vn">${venue(v, 1)}<span class="t-body">${esc(VN[v])}</span></span></span><span class="stack gap-4" style="align-items:flex-end">${chip}${detail && st !== 'failed' ? `<span class="t-small">${esc(detail)}</span>` : ''}</span>${detail && st === 'failed' ? `<span class="t-small legp__why">${esc(detail)}</span>` : ''}</li>`;
  }
  function progress(p, title, legs) {
    show(H(p, title), `<ul class="legp">${legs.map(([v, st, x], i) => legLine(p, i + 1, v, st, x)).join('')}</ul>`);
  }

  function result(p, pair, r, preset, o) {
    const title = S('app.open.title', 'Open both legs on {label}', { label: PX.labelText(p) });
    const head = H(p, title);
    if (r.code === 'other-tab') return show(head, P(S('app.oneclick.other_tab', '')));
    const pxOf = (x) => (x && x.avgPx != null ? +x.avgPx : null);
    if (r.ok) {
      const net = p.ended_at == null ? (p.net_now ?? p.last_net ?? p.net) : p.net;
      const d = show(H(p, S('app.trade.receipt.title', 'Both legs are open')), `<ul class="legp">${legLine(p, 1, o.first, 'filled', pxOf(r[o.first]))}${legLine(p, 2, o.second, 'filled', pxOf(r[o.second]))}</ul>
        ${net != null ? `<div class="stack gap-8"><span class="t-small">${esc(S('calc.per_h', 'The gap now'))}</span><span class="t-figxl c-acc">${esc(S('calc.per_h_val', '{usd_h} / h', { usd_h: usd((net / 100) * preset.size_usd) }))}</span></div>` : ''}
        <dl class="kv">${kvRow(esc(S('app.trade.receipt.size', 'Size per leg')), money(preset.size_usd))}${kvRow(esc(S('app.trade.receipt.fees', 'Entry fees')), usd(o.fees))}${kvRow(esc(S('app.trade.receipt.next', 'Next funding')), esc(PX.cdWords()))}</dl>
        ${r.code === 'partial' ? `<div class="banner"><span class="t-body">${esc(S('app.oneclick.partial', ''))}</span></div>` : ''}
        ${ONE(`<a class="btn btn--primary btn--block" data-btn="primary" href="/app/positions" data-view="positions">${esc(S('app.trade.receipt.cta', 'See position'))}</a>`)}`);
      const cta = $('a[data-view]', d); if (cta) cta.addEventListener('click', () => d.close());
      return;
    }
    if (r.code === 'unwind-failed') { banner({ key: p.key, label: PX.labelText(p), sym: p.sym, long: p.long, hl_name: pair.hl.name, lt_name: (p.lt && p.lt.name) || p.sym, lt_id: pair.lt.id, venue: r.open && r.open.venue, size: r.open && r.open.size }); $('#dlg').close(); return; }
    if (r.code === 'leg2-failed') {
      const v2 = r.venue || o.second, v1 = v2 === 'hl' ? 'lt' : 'hl';
      const side = (v) => (p.long === v ? S('app.open.side.long', 'long') : S('app.open.side.short', 'short'));
      const reason = OC.CODES[r.cause] || r.detail || r.cause || 'refused';
      return show(head, `<ul class="legp">${legLine(p, 1, v1, 'closed_back', pxOf(r.unwind))}${legLine(p, 2, v2, 'failed', reason)}</ul>
        <div class="banner banner--dn"><div class="stack gap-8"><span class="t-ui">${esc(S('app.errors.second_leg.title', 'Second leg failed. First leg closed.'))}</span>
        <span class="t-body">${esc(S('app.errors.second_leg.body', '', { side: side(v2), venue: vname(v2), reason, first_side: side(v1), first_venue: vname(v1), label: PX.labelText(p) }))}</span></div></div>`);
    }
    if (r.stage === 'preflight' && r.reasons) { show(head, `<ul class="rsn">${r.reasons.map((x) => `<li>${x.venue ? venue(x.venue) : ''}<span class="t-small c-dn">${esc(isKey(x) ? keyText(x, p) : noVenue(x.text, x.venue, p, pair.hl.name))}</span></li>`).join('')}</ul>${keyActs(r.reasons)}`); bindKeyActs(() => openBoth(p, preset), scope(p)); return; }   // u1-keys
    if (r.code === 'leg1-failed' || r.stage === 'leg1' || r.stage === 'leverage') {
      const v = r.venue || o.first, reason = OC.CODES[r.cause] || r.reason || r.code;
      return show(head, `<ul class="legp">${legLine(p, 1, v, 'failed', reason)}${legLine(p, 2, v === 'hl' ? 'lt' : 'hl', 'not_sent')}</ul>
        ${P(S('app.errors.first_leg', '', { side: p.long === v ? 'long' : 'short', venue: vname(v), reason }))}`);
    }
    return show(head, P(codeText(r), 'c-dn'));
  }

  // ---- close both: expected result before, receipt after; single = 'hl' | 'lt' for a one-leg position ---------------------------------
  async function closeBoth(p, fromBanner, single) {
    const title = single ? S('app.positions.close_' + single, single === 'hl' ? 'Close on Hyperliquid' : 'Close on Lighter') + ' · ' + (PX.labelText(p)) : S('app.positions.close.title', 'Close both legs on {label}', { label: PX.labelText(p) });
    if (!fromBanner && !allowed()) return gateWindow(p, title);
    if (PXW.state().status !== 'in') return !fromBanner && ctx.gate === 'open' && ctx.tier !== 'whale' ? signInNote(p, title) : PXW.signIn().catch(() => {});
    if (!ctx.oneclick()) return show(H(p, title), manualLinks(p));
    wait(p, title);
    let OCm; try { OCm = await load(); } catch { return show(H(p, title), manualLinks(p)); }
    if (!(await ensureSetup(p, title))) return;
    const pair = await ocPair(p);
    // h8: a pair that is no longer live has no Lighter market id; one-click reads +null as market 0 and would close a different position — close it on the exchanges instead
    if (pair.lt.id == null) return show(H(p, title), `${P(S('pair.missing', ''))}${manualLinks(p)}`);
    const L = p.long || (p.hl && p.hl.side === 'long' ? 'hl' : 'lt'), Sx = L === 'hl' ? 'lt' : 'hl';
    const body = single ? S('app.positions.single_line', '', { venue: vname(single) })
      : S('app.positions.close.body', 'Both legs close at market on {long_venue} and {short_venue}.', { long_venue: vname(L), short_venue: vname(Sx) });
    const btn = single ? S('app.positions.close_' + single, single === 'hl' ? 'Close on Hyperliquid' : 'Close on Lighter') : S('app.positions.close.confirm', 'Close both legs');
    const g = (v) => (p[v] && typeof p[v] === 'object' && p[v].side ? p[v] : null);
    const funding = (g('hl') ? +g('hl').funding_usd || 0 : 0) + (g('lt') ? +g('lt').funding_usd || 0 : 0);
    const drift = (g('hl') ? +g('hl').upnl || 0 : 0) + (g('lt') ? +g('lt').upnl || 0 : 0);
    const notional = Math.max(g('hl') ? +g('hl').value || 0 : 0, g('lt') ? +g('lt').value || 0 : 0);
    const exitFees = notional * takers(p) / 100, res = funding + drift - exitFees;
    const sg = (x) => (x > 0 ? '+' : '') + usd(x);
    const expected = !single && (g('hl') || g('lt')) ? `<dl class="kv">${kvRow(esc(S('app.positions.result.funding_hl', 'Funding').replace(/ on .*/, '')), sg(funding), 'c-acc')}${kvRow(esc(S('app.positions.result.fees', 'Fees')), sg(-exitFees))}${kvRow(esc(S('app.positions.result.drift', 'Price drift')), sg(drift), drift < 0 ? 'c-dn' : '')}${kvRow(esc(S('app.positions.result.title', 'Result so far')), sg(res), res < 0 ? 'c-dn' : 'c-acc')}</dl>` : '';
    show(H(p, title), `${P(body)}${expected}
      <div class="acts"><button class="btn btn--secondary" type="button" data-btn="secondary" data-x2>${esc(S('app.open.cancel', 'Cancel'))}</button><button class="btn btn--primary" type="button" data-btn="primary" data-go>${esc(btn)}</button></div><p class="t-small" id="trMsg" role="status"></p>`);
    $('#dlg [data-x2]').addEventListener('click', () => $('#dlg').close());
    const go = $('#dlg [data-go]');
    go.addEventListener('click', async () => {
      if (go.disabled) return;
      go.disabled = true; lock(true);
      const vs = single ? [single] : [L, Sx];
      progress(p, title, vs.map((v) => [v, 'closing']));
      let r;
      try { r = await exclusive(() => OCm.closeBoth(pair)); } catch (e) { r = { ok: false, code: e.code || 'unknown', reason: e.message }; }
      lock(false);
      if (r.code === 'busy') return;
      if (r.code === 'other-tab') { show(H(p, title), P(S('app.oneclick.other_tab', ''))); return; }
      // u1-keys: a key limit stopped the close before anything was sent (both legs still open, as they were)
      // never stuck: ONE fix with one signature that re-opens this close, and the two exchanges to close by hand
      if (r.stage === 'preflight' && isKey(r)) {
        const fix = r.code === 'key-expired' ? `<button class="btn btn--primary btn--block" type="button" data-btn="primary" data-renew="${esc(r.venue || 'lt')}">${esc(S('app.keys.renew', 'Extend key'))}</button>`
          : r.market != null ? `<button class="btn btn--primary btn--block" type="button" data-btn="primary" data-allow="${+r.market}">${esc(S('app.keys.allow', 'Allow this market'))}</button>` : '';
        const why = r.code === 'key-expired' ? S('app.keys.expired_close', 'Your {venue} key expired, so nothing was closed and both legs are still open. Extend it with one signature or close each leg on its exchange.', { venue: vname(r.venue) })
          : S('app.keys.not_allowed_close', "Your Lighter key can't trade {market}, so nothing was closed and both legs are still open. Allow it with one signature or close each leg on its exchange.", { market: PX.labelText(p) });
        show(H(p, title), `${P(why, 'c-dn')}${fix ? ONE(fix) : ''}<p class="t-small" id="kaMsg" role="status"></p>${manualLinks(p)}`);
        bindKeyActs(() => closeBoth(p, fromBanner, single), scope(p)); return;
      }
      const lines = vs.map((v, i) => { const x = r[v] || {}; return legLine(p, i + 1, v, x.ok === false ? 'failed' : 'closed', x.ok === false ? codeText(x) : (x.avgPx != null ? +x.avgPx : null)); }).join('');
      if (r.ok) {
        if (fromBanner) banner(null);
        show(H(p, single ? title : S('app.close.receipt.title', 'Both legs are closed')), `<ul class="legp">${lines}</ul>
          ${r.code === 'no-position' ? P(OC.CODES['no-position']) : !single ? `<p class="t-body">${esc(S('app.close.receipt.line', '', { h: (p.hours_est || []).length || '—', funding: sg(funding), fees: sg(-exitFees), drift: sg(drift) }))}</p><div class="stack gap-8"><span class="t-small">${esc(S('app.close.receipt.result', 'Result {result}', { result: '' }).trim())}</span><span class="t-figxl ${res < 0 ? 'c-dn' : 'c-acc'}">${sg(res)}</span></div>` : ''}
          <div class="acts"><a class="btn btn--secondary" data-btn="secondary" href="https://app.hyperliquid.xyz/portfolio" target="_blank" rel="noopener">${venue('hl', 1)}<span>${esc(S('app.close.receipt.hl', 'See trades on Hyperliquid'))}</span></a><a class="btn btn--secondary" data-btn="secondary" href="https://app.lighter.xyz/portfolio" target="_blank" rel="noopener">${venue('lt', 1)}<span>${esc(S('app.close.receipt.lt', 'See trades on Lighter'))}</span></a></div>`);
        ctx.onDone(); return;
      }
      const bad = r.hl && !r.hl.ok ? r.hl : r.lt;
      show(H(p, title), `<ul class="legp">${lines}</ul>${P(S('app.errors.close_partial', '', { venue: vname(bad && bad.venue), side: (bad && bad.venue) === L ? 'long' : 'short', reason: codeText(bad) }), 'c-dn')}`);
      ctx.onDone();
    });
  }

  // ---- the open-leg banner (unwind-failed): loud, persistent (also across reloads), with Close -----------------------------------------
  function banner(info) {
    try { if (info) localStorage.setItem(BANNER_KEY, JSON.stringify(info)); else localStorage.removeItem(BANNER_KEY); } catch { /* private window */ }
    drawBanner();
  }
  function drawBanner() {
    let info = null; try { info = JSON.parse(localStorage.getItem(BANNER_KEY) || 'null'); } catch { info = null; }
    let el = $('#openleg');
    if (!info) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'openleg'; el.className = 'banner banner--dn'; el.setAttribute('role', 'alert'); const host = $('#banners') || $('#view'); if (host) host.before(el); }
    const v = info.venue;
    el.innerHTML = `<div class="stack gap-8"><span class="t-ui">${esc(S('app.errors.second_leg_close_failed.title', 'Second leg failed. First leg is still open.'))}</span>
      <span class="t-body">${esc(S('app.oneclick.open_leg', '{size} {sym} is still open on {venue} with no hedge. Close it now.', { size: info.size || '', sym: info.sym || '', venue: vname(v) }))}</span></div>
      <button class="btn btn--danger" type="button" data-btn="danger" data-closeleg>${esc(S('app.errors.second_leg_close_failed.cta', 'Close on {first_venue}', { first_venue: vname(v) }))}</button>`;
    $('[data-closeleg]', el).addEventListener('click', () => {
      const p = { key: info.key, sym: info.sym, label: info.label, long: info.long, hl: { name: info.hl_name }, lt: { name: info.lt_name, id: info.lt_id } };
      closeBoth(p, true);
    });
  }

  function signOut() { if (OC) { try { OC.signOut(); } catch { /* nothing to reset */ } } }

  // C8: auto-close (Whale, only while the tab is open and the person turned the toggle on in Positions). No window, no click: the page's
  // own rule called it. Same one-click layer as Close both (oneclick/both.js closeBoth: reduce-only IOC on both legs), same tab lock.
  // NOT verified with real funds yet.
  async function autoClose(p) {
    if (!allowed()) return { ok: false, code: 'tier' };
    const W = PXW; if (W.state().status !== 'in') return { ok: false, code: 'setup' };
    let OCm; try { OCm = await load(); } catch { return { ok: false, code: 'signer' }; }
    const st = await OCm.status(W.state().address).catch(() => ({ ready: false }));
    if (!st.ready) return { ok: false, code: 'setup' };
    const pair = await ocPair(p);
    if (pair.lt.id == null) return { ok: false, code: 'closed', text: S('pair.missing', '') };   // h8: never a one-click close without the Lighter market id
    let r; try { r = await exclusive(() => OCm.closeBoth(pair)); } catch (e) { r = { ok: false, code: e.code || 'unknown', reason: e.message }; }
    if (r && !r.ok && r.code !== 'other-tab' && r.code !== 'busy') {
      const bad = r.hl && r.hl.ok === false ? r.hl : r.lt && r.lt.ok === false ? r.lt : null;
      if (bad) banner({ venue: bad.venue, size: bad.left || '', sym: p.sym, label: p.label, key: p.key, long: p.long, hl_name: p.hl && p.hl.name, lt_name: p.lt && p.lt.name, lt_id: ltId(p) });
    }
    if (r) r.text = r.ok ? '' : codeText(r.hl && r.hl.ok === false ? r.hl : r.lt && r.lt.ok === false ? r.lt : r);
    // u1-keys: a key limit stopped the auto-close before anything was sent → {ok:false, code:'key-expired'|'market-not-allowed', venue, text}
    // (for the later server step: Telegram «auto-close blocked by the key»)
    return r;
  }
  const allowedNow = () => !!ctx && allowed();

  // Settings → keys block: what this browser holds, and removing it (OneClick.forgetKeys)
  // prod-14-11-app C-5: Settings starts the same setup as the first «Open both» (three signatures since u1-keys: the two keys and the Lighter limits), no trade.
  // Same gates as openBoth: Whale (or the open gate), signed in, one tab at a time. Resolves true once both keys are in this browser.
  async function setupOnly() {
    const title = S('app.setup.title', 'Turn on one click');
    if (!allowed()) { show(H(null, title), `${gateBox(S('app.open.gate', ''))}${ONE(`<a class="btn btn--secondary" data-btn="secondary" href="/token">${esc(S('app.tier.cta', 'See tiers'))}</a>`)}`); return false; }
    if (PXW.state().status !== 'in') { PXW.signIn().catch(() => {}); return false; }
    try {
      const r = await exclusive(async () => { wait(null, title); return ensureSetup(null, title); });
      if (r && r.code === 'other-tab') { show(H(null, title), P(codeText({ code: 'other-tab' }))); return false; }
      return r === true;
    } catch (e) { show(H(null, title), P(codeText(e), 'c-dn')); return false; }
  }
  // Settings: whether a key is in this browser is read from its own storage (IndexedDB via /oneclick/common.js), never inferred from an
  // exchange answer. hl-agent / lt-seed are the record kinds of oneclick/hl.js and oneclick/lighter.js. unknown = a key is here but the
  // exchange didn't answer (or answered with an error), so whether it is approved can't be told now.
  async function keys(address) {
    let st = null; try { const O = await load(); st = await O.status(address); } catch { st = null; }
    let C = null; try { C = await import('/oneclick/common.js'); } catch { C = null; }
    const here = async (kind) => { try { return !!(C && address && (await C.secret(kind, address, false))); } catch { return false; } };
    const [lh, ll] = await Promise.all([here('hl-agent'), here('lt-seed')]);
    const one = (x, local) => { const ready = !!(x && x.ready); return { ...(x || {}), ready, local, unknown: !ready && local && (!x || !!x.code || x.account === false) }; };
    const hl = one(st && st.hl, lh), lt = one(st && st.lt, ll);
    return { ready: !!(hl.ready && lt.ready), hl, lt, local: lh || ll };
  }
  async function forget(address) { const O = await load(); return O.forgetKeys(address); }
  // u1-keys: Settings → the keys' limits, and «Extend» per key (one wallet signature, no order; one tab at a time)
  async function keyLimits(address) { const O = await load(); return O.limits(address); }
  async function extend(venueId) {
    try {
      const wallet = await PXW.wallet(), O = await load();
      const r = await exclusive(() => O.extendKeys({ wallet, venue: venueId, held: held() }));
      return r || { ok: false, code: 'rejected' };
    } catch (e) { return { ok: false, code: e.code || 'rejected', reason: e.message }; }
  }

  window.PXT = { init(c) { ctx = c; drawBanner(); }, openBoth, closeBoth, signOut, keys, forget, setup: setupOnly, show, lock, autoClose, allowed: allowedNow, codeText, keyLimits, extend, dateOf };
})();
