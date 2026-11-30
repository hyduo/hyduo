/* Hyduo app (/app, /app/<view>) — top bar with ⌘K, side menu (≥1024) or bottom tab bar (≤1023), main column, rail (ticket, Moving now,
 * activity, exchanges). Public data works signed out (/api/state, /api/alerts); signed-in routes go through PXW.call (Privy token).
 * The data, gating, auto-close, presets and Telegram logic is the proven layer carried over as is; every view is drawn on the ab-premium
 * system. One click: trade.js → /oneclick/both.js. */
(() => {
  'use strict';
  const { $, $$, S, esc, pct, usd, money, hrs, coin, dex, legs, label, venue, VN, api, poll, ic, pairUrl, tradeUrl, store, tag, steady, dot } = PX;
  const W = PXW;
  const VIEWS = ['alerts', 'positions', 'presets', 'telegram', 'settings', 'pairs'];
  const CLASSES = [['crypto', 'app.presets.coins.crypto', 'Crypto'], ['stock', 'app.presets.coins.stocks', 'Stocks'], ['commodity', 'app.presets.coins.commodities', 'Commodities'], ['fx', 'app.presets.coins.fx', 'Indices & FX']];

  let view = viewFromPath();
  let WS = W.state();
  let ST = null, AL = null, alertsSrc = 'public', wantSrc = 'me', topId = null;
  let ME = null, PRESETS = null, POS = null, TGS = null, sel = null, ED = null, ME_ERR = false, PR_ERR = false;
  let POS_ERR = null, POS_AT = 0, AL_AT = 0, skT = null, meTry = 0;
  // the venues missing from the last positions answer (['lt'], ['hl'], ['?'] = the whole read failed), null = a complete answer.
  // While it is set no row is called «Not hedged» and no one-leg close is offered: a missing leg may just be a venue that didn't answer.
  let POS_PART = null;
  let poShown = 50;
  let pairsCls = 'all', pairsQ = '', pairsLiquid = true, pairsAll = false, pairSel = null, pairsFollow = false;
  const params = new URLSearchParams(location.search);
  const narrow = () => innerWidth < 768;
  const roomy = () => ($('#main') ? $('#main').clientWidth : innerWidth) >= 900;
  const desk = () => innerWidth >= 1024;
  const wide = () => innerWidth >= 1440; // the rail (ticket) stands next to the board only from 1440

  if (/^\/app\/how\/?$/.test(location.pathname)) location.replace('/#how');
  function viewFromPath() { const m = location.pathname.match(/^\/app\/?([a-z]*)/); const v = m && m[1]; return VIEWS.includes(v) ? v : 'alerts'; }
  const signedIn = () => WS.status === 'in';
  const main = () => (PRESETS && PRESETS.find((p) => p.main)) || (PRESETS && PRESETS[0]) || null;
  const size = () => { const m = signedIn() && main(); return m && m.size_usd > 0 ? m.size_usd : PX.PUB; };
  const perH = (net, sz = size()) => (net == null ? null : (net / 100) * sz);
  const gate = () => (ME && ME.gate) || PX.token().gate || (ST && ST.token && ST.token.gate) || 'open';
  const tier = () => (ME && ME.tier) || 'free';
  const byKey = () => (ST ? Object.fromEntries(ST.pairs.map((p) => [p.key, p])) : {});
  const hb = (t) => PX.hbIn(t);
  // a market name breaks after its deployer prefix («XYZ100:» / «NVDA»), never inside a word
  const lbw = (m) => label(m).replace(':', ':<wbr>');
  const sizeTxt = () => money(size());
  const sizeSet = () => signedIn() && !!(PRESETS && PRESETS.length && PRESETS.some((p) => p.saved || (+p.size_usd && (+p.size_usd !== 1000 || p.name !== 'Main' || +p.leverage !== 2))));
  const steadyTxt = PX.steadyTxt;
  // the board's same-side bar: 24 hours as 2 px ticks with 1 px between them (71 px drawn 1:1 — no blurred sub-pixel ticks)
  const stBar = (sb, n = 24) => { const h = Math.min(n, +sb.hours || 0), held = Math.min(h, +sb.held || 0); let r = '';
    for (let i = 0; i < n; i++) r += `<rect x="${i * 3}" y="0" width="2" height="16"${i < held ? ' class="on"' : ''}${i >= h ? ' opacity=".35"' : ''}/>`;
    return `<svg class="steady" viewBox="0 0 ${n * 3 - 1} 16" preserveAspectRatio="none" data-chart role="img" aria-label="${esc(S('steady.full', 'Same side: {held} of the last {hours} h', { held, hours: h }))}">${r}</svg>`; };
  const nb = (t) => String(t).replace(/(\d)\s(h|s|min|%)(?=\b|$|\s)/g, '$1 $2').replace(/\s(ago|gap)\b/g, ' $1').replace(/(\d%?)\s\/\s(h)\b/g, '$1 / $2');
  const put = (el, html) => { if (el && el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; } };
  // live board rows: when the same rows come back (same ids, same order) only the cells that changed are rewritten — the row and cell
  // elements stay, so a tap that lands during a data refresh still hits a live row (and focus / selection stay put)
  const putRows = (el, html, key) => {
    if (!el || el.dataset.h === html) return;
    const t = document.createElement('tbody'); t.innerHTML = html;
    const a = [...el.children], b = [...t.children];
    const same = a.length && a.length === b.length && a.every((r, i) => r.dataset[key] != null && r.dataset[key] === b[i].dataset[key] && r.children.length === b[i].children.length);
    if (!same) { put(el, html); return; }
    a.forEach((r, i) => { const n = b[i];
      for (const at of n.attributes) if (r.getAttribute(at.name) !== at.value) r.setAttribute(at.name, at.value);
      [...r.children].forEach((c, j) => { const nc = n.children[j]; if (c.innerHTML !== nc.innerHTML) c.innerHTML = nc.innerHTML; for (const at of nc.attributes) if (c.getAttribute(at.name) !== at.value) c.setAttribute(at.name, at.value); }); });
    el.dataset.h = html;
  };
  const TH = (cols) => `<colgroup>${cols.map((c) => `<col${c.w ? ` class="${c.w}"` : ''}>`).join('')}</colgroup><thead><tr>${cols.map((c) => `<th data-col="${c.k}" data-align="${c.a || 'start'}"${c.x ? ' ' + c.x : ''}>${c.t || ''}</th>`).join('')}</tr></thead>`;
  const skRows = (cols, n = 5) => Array.from({ length: n }, () => `<tr>${cols.map((c) => `<td data-col="${c.k}"${c.a === 'end' ? ' class="r"' : ''}>${c.k === 'm' ? '<span class="mkt"><span class="sk sk--coin" data-skeleton></span><span class="sk" data-skeleton style="width:96px"></span></span>' : '<span class="sk" data-skeleton></span>'}</td>`).join('')}</tr>`).join('');

  // signed in already: the account and its presets are asked for with the first data, so the first painted frame carries them (no shift)
  let ME0 = W.state().status === 'in' ? { me: W.call('/api/me'), pr: W.call('/api/me/presets') } : null;
  let POS0 = ME0 && /^\/app\/positions\/?$/.test(location.pathname) ? W.call('/api/me/positions') : null;
  if (ME0) { ME0.me.catch(() => {}); ME0.pr.catch(() => {}); } if (POS0) POS0.catch(() => {});
  let CFG = { features: {} }, CFG_IN = false;
  const CFG0 = PX.config().then((c) => { CFG = c || CFG; CFG_IN = true; }).catch(() => {});
  PX.boot(Promise.all([CFG0, PX.prefetch('/api/state'), W.state().status === 'in' ? null : PX.prefetch('/api/alerts'), ME0 ? Promise.allSettled([ME0.me, ME0.pr, POS0]) : null]).then(() => {}), true).then(start);

  function start() {
    PX.config().then((c) => { CFG = c || CFG; CFG_IN = true; if (view === 'settings') fillSettings(); if (view === 'telegram') fillTelegram(); }).catch(() => {});
    PXT.init({ get tier() { return tier(); }, get gate() { return gate(); }, preset: () => PX.ticketPreset(main() || { size_usd: PX.PUB, leverage: 2 }),
      oneclick: () => !!(CFG.features && CFG.features.oneclick), live: (key) => byKey()[key] || null, onDone: () => { loadPositions(); },
      // u1-keys: the Lighter market ids of the person's Hyduo positions (the default whitelist of a fresh Lighter key, with the market being opened)
      held: () => { const bk = byKey(); return (POS || []).map((x) => { const q = bk[x.key]; return q && q.lt && q.lt.id != null ? +q.lt.id : x.lt && x.lt.id != null ? +x.lt.id : null; }).filter((v) => v != null); } });
    W.on((s) => {
      const was = WS.status, wasAddr = WS.address; WS = s;
      if ((was === 'in' && s.status !== 'in') || (wasAddr && s.address && wasAddr !== s.address)) PXT.signOut();
      renderAtop(); renderSide(); banners();
      if (s.status === 'in' && was !== 'in') { loadMe(); if (ss.get(autoKey()) === '1') setTimeout(() => autoSet(true), 3000); }
      if (s.status !== 'in' && was === 'in') { ME = PRESETS = POS = TGS = POS_PART = LQ = null; ME_ERR = PR_ERR = LQ_ERR = false; alertsSrc = 'public'; sel = ED = null; autoSet(false); renderView(); }
      if (s.status === 'unconfigured' && was !== 'unconfigured') toast(S('app.signin.unconfigured', "Sign-in isn't set up yet."));
    });
    $('#side').setAttribute('aria-label', S('a11y.nav.sidebar', 'App menu'));
    const rl = $('#rail'); rl.addEventListener('scroll', railHint, { passive: true }); addEventListener('resize', railHint, { passive: true });
    new MutationObserver(() => requestAnimationFrame(railHint)).observe(rl, { childList: true, subtree: true, characterData: true });
    $('#rail').setAttribute('aria-label', S('a11y.detail', 'Gap details'));
    renderAll();
    cmdkInit();
    if (params.has('cmdk')) setTimeout(() => cmdkOpen(params.get('cmdk') || ''), 600);
    if (signedIn()) { loadMe(); if (ss.get(autoKey()) === '1') setTimeout(() => autoSet(true), 3000); }
    PX.countdown('.cd');
    poll(loadState, 30e3);
    poll(loadAlerts, 15e3);
    // positions: on Live gaps and Positions, and in every other view while a leg with a liquidation price is known (u2-liq alerts)
    poll(() => (signedIn() && (view === 'alerts' || view === 'positions' || liqLegs().length) ? loadPositions() : null), 60e3);
    addEventListener('popstate', () => { view = viewFromPath(); renderAll(); setTitle(); });
    const lay = () => [narrow(), roomy(), desk(), innerWidth >= 1440].join(); let wasN = lay(), rzF = 0; addEventListener('resize', () => { cancelAnimationFrame(rzF); rzF = requestAnimationFrame(() => { if (lay() !== wasN) { wasN = lay(); renderAtop(); renderTabbar(); renderView(); } else fitAtop(); }); }, { passive: true });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitAtop);
    addEventListener('px:strings', () => { renderAll(); setTitle(); });
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-view]');
      if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); go(a.dataset.view); }
      const si = e.target.closest('[data-signin]'); if (si) { e.preventDefault(); signIn(); }
    });
  }
  function setTitle() {
    const t = view === 'alerts' ? S('meta.app.title', 'Live gaps · {brand}') : view === 'pairs' ? S('meta.pairs.title', 'All markets · {brand}')
      : S('meta.app.' + view + '.title', S(...TITLES[view]) + ' · ' + PX.brand());
    if (t && document.title !== t) document.title = t;
  }
  function go(v) {
    if (v === view) return;
    view = v; history.pushState(null, '', v === 'alerts' ? '/app' : '/app/' + v);
    renderAll(); setTitle(); scrollTo(0, 0);
    if (v === 'positions' && signedIn()) loadPositions();
    if (v === 'telegram' && signedIn()) loadTg();
  }
  function renderAll() { renderAtop(); renderSide(); renderTabbar(); renderView(); }
  async function signIn() { try { await W.signIn(); } catch { /* status says why */ } }

  // ---- data ---------------------------------------------------------------------------------------------------------------------------
  let ST_DOWN = false, stSeen = false;
  async function loadState() {
    try { ST = await PX.fresh('/api/state'); fetchedAt = Date.now() / 1000; WARM = false; ST_DOWN = false; } catch (e) {
      WARM = !!(e && e.body && e.body.warming); ST = null; ST_DOWN = !WARM; renderTop(); banners();
      if (view === 'pairs') fillPairs();
      setTimeout(loadState, 10e3); return;
    }
    renderTop(); renderSide(); banners();
    if (view === 'pairs') fillPairs();
    // positions drawn before the first /api/state get their markets' deployer chips (IO / XYZ / PARA) once it lands
    if (!stSeen && view === 'positions' && POS) fillPositions(); stSeen = true;
    fillAlerts(false);
    if (ED && !signedIn() && !ED._touched && view === 'presets') { ED = defaultPreset(); fillPresets(); }
    if (params.get('pair') && params.get('close') !== '1' && !openedFromLink) openFromLink();
  }
  let alP = null;
  function loadAlerts() { if (alP) return alP; alP = loadAlerts0().finally(() => { alP = null; }); return alP; }
  async function loadAlerts0() {
    let list = null;
    if (signedIn() && wantSrc === 'me') { try { list = await W.call('/api/me/alerts'); alertsSrc = 'me'; } catch { list = null; } }
    if (!list) { try { list = await PX.fresh('/api/alerts'); alertsSrc = 'public'; } catch (e) { if (e && e.body && e.body.warming) WARM = true; if (!AL) offlineAlerts(); return; } }
    if (!Array.isArray(list)) list = (list && (list.alerts || list.items)) || [];
    const newest = list.length ? Math.max(...list.map((a) => a.id || 0)) : null;
    const fresh = topId != null && newest != null && newest > topId;
    AL = list; topId = newest; AL_AT = Date.now() / 1000;
    fillAlerts(fresh);
    if (view === 'telegram' && $('#tgp .tgprev .sk')) fillTelegram();
    renderSide();
    if (fresh) { const nw = list.find((a) => a.id === newest); if (nw) { PX.say(S('a11y.alert_new', 'New gap on {sym}', { sym: PX.labelText(nw) })); if (alertsSrc === 'me') toast(S('app.alerts.new', 'New gap · {sym}', { sym: PX.labelText(nw) }), nw); } }
    if (params.get('pair') && params.get('close') !== '1' && !openedFromLink) openFromLink();
  }
  async function loadMe() {
    const pre = ME0; ME0 = null;
    try {
      ME = await (pre ? pre.me : W.call('/api/me')); meTry = 0; ME_ERR = false;
      if (ME && ME.address && WS.address && String(ME.address).toLowerCase() !== String(WS.address).toLowerCase()) toast(S('app.errors.address_mismatch', 'Signed in as {server}, but your wallet shows {wallet}.', { server: W.short(ME.address), wallet: W.short(WS.address) }));
    } catch (e) {
      ME = null; ME_ERR = e.status !== 401;
      if (e.status === 503 || e.status === 502 || e.status == null) { const d = Math.min(60, 5 * 2 ** meTry++); setTimeout(() => { if (signedIn()) loadMe(); }, d * 1000); }
      if (e.status === 401) {
        if (W.dev) toast(S('app.errors.dev_session', "This server doesn't accept the test sign-in."));
        else { toast(S('app.errors.session', 'You were signed out. Sign in again to carry on.')); W.signOut().catch(() => {}); }
      }
    }
    // presets that didn't load are an error with Retry, never a made-up «My preset» (Save there would create a stray preset)
    try { const p = await (pre ? pre.pr : W.call('/api/me/presets')); PRESETS = Array.isArray(p) ? p : (p && p.presets) || []; PR_ERR = false; } catch { PRESETS = null; PR_ERR = true; }
    sel = main() ? main().id : null; ED = null;
    renderAll(); if (alertsSrc !== 'me') loadAlerts(); if (!(posP || (POS_ADDR === WS.address && Date.now() - POS_T < 15e3))) loadPositions(); loadTg(); loadLiq();
  }
  let posP = null, POS_ADDR = null, POS_T = 0;
  function loadPositions() { if (posP) return posP; posP = loadPositions0().finally(() => { posP = null; }); return posP; }
  async function loadPositions0() {
    if (!signedIn()) return;
    POS_ADDR = WS.address; POS_T = Date.now();
    let posOk = false;
    try {
      const pre = POS0; POS0 = null;
      const r = await (pre || W.call('/api/me/positions')); POS = Array.isArray(r) ? r : (r && r.positions) || [];
      const bad = (r && Array.isArray(r.errors) ? r.errors : []).map((x) => (typeof x === 'string' ? x : x && (x.venue || x.name)) || '').filter(Boolean);
      POS_AT = (r && +r.at) || Date.now() / 1000;
      POS_ERR = bad.length ? { venues: bad } : null;
      POS_PART = bad.length ? bad : null; posOk = true;
    } catch (e) {
      if (e && e.status === 429) { const ra = Math.max(5, +(e.body && e.body.retry_after) || 30); setTimeout(() => { if (signedIn()) loadPositions(); }, ra * 1000); if (!POS) POS_ERR = { venues: [], busy: ra, until: Date.now() + ra * 1000 }; fillPositions(); return; }
      if (e && e.status === 503) { setTimeout(() => { if (signedIn()) loadPositions(); }, 15e3); }
      if (e && (e.status === 404 || e.status === 501)) { POS = POS || []; POS_ERR = null; POS_PART = null; }
      else { POS_ERR = { venues: [] }; POS_PART = ['?']; }
    }
    fillPositions(); fillStrips(); renderSide();
    closeFromLink();
    if (posOk) { try { liqCheck(); } catch { /* an alert never stands in the way of the page */ } }
  }
  let closedFromLink = false;
  function closeFromLink() {
    if (closedFromLink || params.get('close') !== '1' || !params.get('pair') || !POS) return;
    closedFromLink = true;
    const pos = POS.find((x) => x.key === params.get('pair') && hedged(x)) || POS.find((x) => x.key === params.get('pair'));
    if (pos && POS_PART && !hedged(pos)) banner('link', 'acc', posUnknownTxt());
    else if (pos) closeBoth(pos); else banner('link', 'acc', S('app.positions.none_for_link', 'No open position on this market in your accounts.'));
  }
  async function loadTg() {
    if (!signedIn()) return;
    try { TGS = await W.call('/api/me/telegram'); } catch { TGS = ME && ME.telegram ? ME.telegram : null; }
    fillTelegram(); fillStrips(); tgCard();
  }

  // ---- top bar, side menu, tab bar ----------------------------------------------------------------------------------------------------
  const hedged = (p) => p.paired !== false && p.legs !== 1 && p.hl && p.lt;
  // u1-guard: the pair's own ids for a close (a live pair, else the server's ref of it, which carries an integer Lighter id). Without one
  // trade.js h8 refuses the one-click close (oneclick/lighter.js reads +null as market 0, ETH) and shows the manual links.
  const refOk = (r) => !!(r && r.hl && r.hl.name && r.lt && Number.isInteger(r.lt.id));
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const keyHint = () => (isMac ? S('app2.nav.search_key', '⌘K') : S('app2.nav.search_key', '⌘K').replace('⌘', 'Ctrl '));
  // the tier chip: one in the top bar (short form «All open» below 1024) and one block in Settings — nowhere else
  const tierChip = (short, inBar) => { const g = gate() === 'open'; const t = g ? (short ? S('app.tier.chip.prelaunch_short', 'All open') : S('app.tier.chip.prelaunch', 'All open until launch')) : S('app.tier.chip.' + tier(), PX.TIER_NAME[tier()]);
    const aria = esc(S('app.tier.chip.aria', 'Your tier: {tier}. Open the token page.', { tier: g ? S('app.tier.chip.prelaunch', 'All open until launch') : t })), cls = 'tier ' + (g ? 'tier--open' : 'tier--' + tier());
    return inBar ? `<a class="${cls} tier--bar" data-btn="tier" href="/token" aria-label="${aria}" data-req="tier">${esc(t)}</a>` : `<a class="tierl" href="/token" aria-label="${aria}"><span class="${cls}">${esc(t)}</span></a>`; };
  function renderAtop() {
    const wallet = innerWidth < 768 ? '' : WS.status === 'in' ? `<a class="wchip t-num" data-btn="wallet" href="/app/settings" data-view="settings" aria-label="${esc(S('a11y.account', 'Your account and wallet') + ' · ' + W.short(WS.address))}">${W.short(WS.address)}</a>`
      : WS.status === 'unconfigured' ? '' : `<button class="btn btn--primary" type="button" data-btn="primary" data-signin ${WS.status === 'loading' ? 'disabled' : ''}>${esc(WS.status === 'loading' ? S('app.signin.waiting', 'Waiting for your wallet…') : S('app.signin.button', 'Sign in'))}</button>`;
    put($('#atop'), `<div class="wrap"><div class="g atop__in">
      <div class="atop__brand">${PX.brandLink('/')}</div>
      ${desk() ? `<div class="atop__q"><button class="qbtn" type="button" data-btn="search" data-cmdk aria-haspopup="dialog">${ic('search')}<span>${esc(innerWidth >= 1440 ? S('app2.cmdk.placeholder', 'Search markets, gaps and pages') : S('app2.nav.search', 'Search markets'))}</span><span class="kbd">${esc(keyHint())}</span></button></div>` : ''}
      <div class="atop__r">${desk() ? `<span class="atop__cd"><span class="t-small">${esc(S('landing2.stats.next', 'next funding'))}</span><span class="t-nums cd">${PX.mmss(PX.toFunding() % 3600)}</span></span>` : ''}${tierChip(innerWidth < 1440, true)}
        ${desk() ? '' : `<button class="btn btn--icon" type="button" data-btn="icon" data-cmdk aria-haspopup="dialog" aria-label="${esc(S('app2.nav.search', 'Search markets'))}">${ic('search')}</button>`}${wallet}</div></div></div>`);
    fitAtop();
  }
  // below 1024 the right cluster (tier chip · search · wallet) starts on the latest column it fits from: the chip sits on a column
  // start, search and wallet stay flush right, so the bar reads as one group instead of three far-apart pieces
  function fitAtop() {
    const r = $('.atop__r'); if (!r) return;
    if (desk()) { r.style.gridColumnStart = ''; return; }
    const g = r.parentElement, cs = getComputedStyle(g), gap = parseFloat(cs.columnGap) || 0, cols = cs.gridTemplateColumns.split(' ').length;
    const cw = (g.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - (cols - 1) * gap) / cols, kids = [...r.children];
    const need = kids.reduce((s, k) => s + k.getBoundingClientRect().width, 0) + (parseFloat(getComputedStyle(r).columnGap) || 0) * (kids.length - 1);
    const n = Math.max(1, Math.ceil((need + gap) / (cw + gap)));
    r.style.gridColumnStart = String(Math.max(3, cols - n + 1));
  }
  function item(v, id, fb, n, also) {
    const href = v === 'how' ? '/#how' : v === 'token' ? '/token' : v === 'faq' ? '/faq' : v === 'alerts' ? '/app' : '/app/' + v, on = view === v || (also && also.includes(view));
    const nm = S(id, fb) + (n != null ? ', ' + n : '');
    return `<a class="sitem t-ui" href="${href}"${VIEWS.includes(v) ? ` data-view="${v}"` : ''}${on ? ' aria-current="page"' : ''} aria-label="${esc(nm)}"><span class="lidot">${on ? dot('acc') : ''}</span><span class="lbl">${esc(S(id, fb))}</span>${n != null ? `<span class="t-nums">${n}</span>` : ''}</a>`;
  }
  function renderSide() {
    const open = AL ? AL.filter((a) => a.ended_at == null).length : null;
    // the count All markets opens with (Liquid only is on by default), so the menu and the page say one number
    const pairsN = ST && ST.pairs && ST.pairs.length ? ST.pairs.filter((p) => p.liquid).length || null : null;
    const posN = POS ? POS.filter((p) => hedged(p) || (POS_PART && !hedged(p))).length || null : null;
    put($('#side'), `<div class="sgrp"><span class="t-label">${esc(S('app2.nav.group.live', 'Live'))}</span>${item('alerts', 'app2.nav.alerts', 'Live gaps', open)}${item('pairs', 'app2.nav.pairs', 'All markets', pairsN)}</div>
      <div class="sgrp"><span class="t-label">${esc(S('app2.nav.group.mine', 'Yours'))}</span>${item('positions', 'app2.nav.positions', 'Positions', posN)}${item('presets', 'app.nav.presets', 'Presets')}${item('telegram', 'app.nav.telegram', 'Telegram')}${item('settings', 'app2.nav.settings', 'Settings')}</div>
      <div class="sgrp"><span class="t-label">${esc(S('app2.nav.group.help', 'Help'))}</span>${item('how', 'app2.nav.how', 'How it works')}${item('token', 'nav.token', 'Token')}${item('faq', 'nav.faq', 'FAQ')}</div>
      ${tierCard()}`);
    if (desk() && !$('#side [data-liq]')) liqBanner();
  }
  // the tier card under the menu: before launch the words only (the chip itself lives in the top bar); after launch tier, value, progress
  function tierCard() {
    const g = gate(), tr = tier();
    const btn = `<a class="t-ui lnk" href="/token">${esc(S('app.tier.card.cta', 'See tiers'))}<span class="ar" aria-hidden="true">→</span></a>`;
    if (g === 'open') return '';
    const val = ME && ME.value_usd != null ? usd(ME.value_usd) : '$0';
    const tu = (ST && ST.token && ST.token.tiers_usd) || { holder: 50, whale: 200 };
    const have = ME && ME.value_usd != null ? ME.value_usd : 0;
    // the next tier: from /api/me when signed in; signed out (or no «next» in the answer) it follows from the tier itself — only a
    // Whale is on the top tier (a signed-out Free reader never sees «top tier» and a full bar)
    const up = tr === 'whale' ? null : tr === 'holder' ? 'whale' : 'holder';
    const nx = ME && ME.next && ME.next.need_usd != null ? ME.next : up ? { tier: up, need_usd: Math.max(0, (tu[up] || 0) - have) } : null;
    const goal = nx ? tu[nx.tier] || 0 : 0;
    const w = nx ? (goal ? Math.max(0, Math.min(1, have / goal)) : 0) : 1;
    return `<div class="tcard" data-ctx="card"><div class="tcard__h">${PX.tokenIcon('card')}<span class="t-small c-2">${esc(S('app.tier.label', 'Tier · by $HYDUO held'))}</span></div>${PX.chipFor(tr)}${signedIn() ? `<span class="t-small">${esc(S('app.tier.value', '{value} held at the 7-day average', { value: val }))}</span>` : ''}
      ${w > 0 ? `<span class="pbarx" data-chart role="img" aria-label="${esc(nx ? S('app.tier.to_next', '{need} to {tier}', { need: usd(nx.need_usd), tier: PX.TIER_NAME[nx.tier] || '' }) : S('app.tier.top', "You're on the top tier."))}"><i style="transform:scaleX(${w.toFixed(3)})"></i></span>` : ''}
      <span class="t-small">${esc(nx ? S('app.tier.to_next', '{need} to {tier} →', { need: usd(nx.need_usd), tier: PX.TIER_NAME[nx.tier] || '' }) : S('app.tier.top', "You're on the top tier."))}</span>${btn}</div>`;
  }
  // phone / tablet: the tab bar is fixed to the bottom (64 + the safe area); the page keeps that room free at its end
  const TB = document.getElementById('tabbar');
  function renderTabbar() {
    if (desk()) { if (TB.isConnected) TB.remove(); return; }
    if (!TB.isConnected) document.querySelector('.ashell').before(TB);
    $('#tabbar').setAttribute('aria-label', S('a11y.nav.tabbar', 'App sections'));
    const t = (v, k, id, fb) => `<a class="titem" data-btn="tabbar" href="${v === 'alerts' ? '/app' : '/app/' + v}" data-view="${v}"${view === v ? ' aria-current="page"' : ''}>${ic(k)}<span class="t-small">${esc(S(id, fb))}</span></a>`;
    const moreOn = ['telegram', 'settings'].includes(view);
    put($('#tabbar'), '<div class="tabbar__in">' + t('alerts', 'alerts', 'app.tabbar.alerts', 'Gaps') + t('pairs', 'pairs', 'app.tabbar.pairs', 'Markets') + t('positions', 'pos', 'app.tabbar.positions', 'Positions')
      + t('presets', 'presets', 'app.tabbar.presets', 'Presets') + `<button class="titem" type="button" data-btn="tabbar" data-more aria-haspopup="dialog"${moreOn ? ' aria-current="page"' : ''}>${ic('more')}<span class="t-small">${esc(S('nav.menu', 'Menu'))}</span></button></div>`);
    const mb = $('[data-more]', $('#tabbar')); if (mb && !mb.dataset.b) { mb.dataset.b = 1; mb.addEventListener('click', moreSheet); }
  }
  function moreSheet() {
    const l = (href, id, fb, v) => `<a class="sitem t-h3" href="${href}"${v ? ` data-view="${v}"` : ''}>${esc(S(id, fb))}</a>`;
    const acct = WS.status === 'in' ? `<span class="wchip t-num">${esc(W.short(WS.address))}</span>` : WS.status === 'unconfigured' ? '' : `<button class="btn btn--primary btn--block" type="button" data-btn="primary" data-signin>${esc(S('app.signin.button', 'Sign in'))}</button>`;
    PXT.show(`<h2 class="t-h3">${esc(S('nav.menu', 'Menu'))}</h2>`, `<nav class="stack">${l('/app/telegram', 'app.nav.telegram', 'Telegram', 'telegram')}${l('/app/settings', 'app2.nav.settings', 'Settings', 'settings')}${l('/#how', 'app2.nav.how', 'How it works')}${l('/token', 'nav.token', 'Token')}${l('/faq', 'nav.faq', 'FAQ')}</nav>${acct}`);
    $$('#dlg a[data-view],#dlg [data-signin]').forEach((a) => a.addEventListener('click', () => $('#dlg').close()));
  }

  // ---- page head: title, the meta line, «Read live · N s ago» ------------------------------------------------------------------------
  const TITLES = { alerts: ['app2.top.title', 'Live gaps'], positions: ['app.positions.title', 'Positions'], presets: ['app.presets.title', 'Presets'], telegram: ['app.telegram.title', 'Telegram'], settings: ['app.settings.title', 'Settings'], pairs: ['pairs.title', 'All markets'] };
  let fetchedAt = 0, lastPairs = 0, WARM = false;
  function renderTop() {
    const tt = S(...TITLES[view]); if ($('#title').textContent !== tt) $('#title').textContent = tt;
    let line = '';
    if (view === 'alerts') {
      const c = (ST && ST.counts) || {}, n = AL ? AL.filter((a) => a.ended_at == null).length : (c.open ?? '—');
      if (ST && c.pairs > 0 && ST.data_ok !== false) lastPairs = c.pairs; else if (ST && ST.last_good && ST.last_good.pairs > 0) lastPairs = ST.last_good.pairs;
      line = ST ? S('app2.top.sub', '{open} gaps open · {alerts_24h} alerts in 24 h · {pairs} markets', { open: n, alerts_24h: c.alerts_24h ?? '—', pairs: c.pairs > 0 && ST.data_ok !== false ? c.pairs : lastPairs || '—' }) : WARM ? PX.startingTxt() : ' ';
    } else if (view === 'pairs') line = S('pairs.sub', '');
    else {
      const SUBS = { positions: 'Your hedged pairs, read from your own accounts', presets: 'Size, leverage, alert level and markets', telegram: 'Alerts from your main preset, in Telegram', settings: 'Wallet, one-click keys and funds' };
      line = S('app.top.sub.' + view, SUBS[view] || '');
    }
    // the line keeps its room while the counts are still on the way (an empty line would move the page when they land)
    if (!line.trim()) line = '\u00a0';
    if ($('#sub').textContent !== line) $('#sub').textContent = line;
    // phones, the boards: no description / counts line (All markets: Liquid only lives in the Filters sheet with its help line; Live gaps:
    // the board says the counts itself — the tab and «Open · N»), so four cards fit above the trade bar. «Starting up» still shows there.
    const subOff = boardView() && narrow() && !(view === 'alerts' && !ST && WARM); if ($('#sub').hidden !== subOff) $('#sub').hidden = subOff;
    freshPill();
  }
  const boardView = () => view === 'alerts' || view === 'pairs';
  function freshPill() {
    // the freshness line belongs to the boards (Live gaps, All markets); the other pages carry no market numbers in their head
    const vs = $('#vs'); if (vs.hidden !== !boardView()) vs.hidden = !boardView(); if (!boardView()) { put(vs, ''); return; }
    const v = ST && ST.venues;
    if (!v) { put($('#vs'), ST_DOWN ? `<span class="t-small c-warn">${esc(S('state.error.hero_badge', 'Live data paused · retrying'))}</span>` : ''); return; }
    const base = Math.max(+(v.hl && v.hl.age_s) || 0, +(v.lt && v.lt.age_s) || 0), age = Math.max(PX.vAge(v.hl, fetchedAt) || 0, PX.vAge(v.lt, fetchedAt) || 0);
    const down = ['hl', 'lt'].filter((k) => !v[k] || v[k].stale || PX.venueState(v[k], PX.vAge(v[k], fetchedAt)) !== 'live');
    const stall = PX.engineStall(ST, fetchedAt), part = PX.partialTxt(ST);
    const ok = !down.length && !stall && !part;
    // the hour's settle window is said here, in the line that always has its room (a banner landing with the data moved the page)
    const settle = ok && ST.settle && ST.settle.active && (!ST.settle.until || +ST.settle.until > PX.nowS()) ? S('app.alerts.settle', 'Rates are resetting after the funding hour.') : '';
    if (settle) { put($('#vs'), `<span class="t-small c-warn">${esc(settle)}</span>`); return; }
    const late = !!PX.delayNote(ST);
    const t = stall ? stall : !down.length && part ? part : ok ? (late ? S('app2.top.fresh', 'Updated {age_s} s ago', { age_s: age }) : S('app2.top.fresh_live', 'Live · updated {age_s} s ago', { age_s: age })) : down.length === 1 ? PX.venueDownTxt(down[0], v[down[0]], fetchedAt)
      : S('app2.top.stale', 'Retrying · last read {time} UTC', { time: PX.clock(fetchedAt - base).replace(' UTC', '') });
    // a warning is said in words and colour, without the live dot (it starts on the column like any text and may wrap)
    put($('#vs'), ok && !late ? `<span class="dotline t-small"><span class="lidot">${dot('')}</span><span>${esc(t)}</span></span>` : `<span class="t-small${ok ? '' : ' c-warn'}">${esc(t)}</span>`);
  }
  setInterval(() => { if (!ST) return; freshPill(); if (view === 'alerts' || view === 'pairs') fillExchanges(); }, 1000);

  // ---- banners: sign in, settle window, a venue / our engine paused, starting up, the Free delay, Telegram deep links -------------------
  const BAN = {};
  function banner(k, kind, text, action) { if (text) BAN[k] = { kind, text, action }; else delete BAN[k]; drawBanners(); }
  function banners() {
    const so = !signedIn() && WS.status !== 'unconfigured' && (view === 'alerts' || view === 'pairs');
    banner('signin', 'acc', so ? S('app.signin.title', 'Sign in with your wallet') : '', so ? { sub: S('app.signin.body', ''), btn: `<button class="btn btn--row" type="button" data-btn="row" data-signin ${WS.status === 'loading' ? 'disabled' : ''}>${esc(WS.status === 'loading' ? S('app.signin.waiting', 'Waiting for your wallet…') : S('app.signin.button', 'Sign in'))}</button>` } : null);
    // settle window, engine stall and «starting up» live in the page-head lines (#vs, #sub), which keep their room: no banner lands late
    banner('delay', 'warn', ST && boardView() ? PX.delayNote(ST) : '');
    banner('paused', 'warn', ME && ME.gate === 'on' && ST && ST.token && ST.token.price == null && PX.token().ca ? S('app.errors.price_paused', 'The $HYDUO price cannot be read right now, so tiers are paused.') : '');
    liqBanner();
  }
  // one thin line per banner (≤ 56 px on desktop): words on the left, the action on the right. Signed out with the Free delay = one
  // banner: the delay line carries the Sign in button (the sign-in plate and the Free-view plate were two tall plates before)
  function drawBanners() {
    const B = { ...BAN };
    if (B.signin && B.delay) { B.delay = { ...B.delay, action: { btn: B.signin.action && B.signin.action.btn } }; delete B.signin; }
    // phones: the delay in a few words (every row carries its own «−5 min» / «−30 min»), so the board starts higher
    if (B.delay && narrow()) B.delay = { ...B.delay, text: S('state.delayed_short', 'Free view · 5–30 min late') };
    const html = Object.entries(B).map(([k, b]) => `<div class="banner banner--line${b.kind === 'dn' ? ' banner--dn' : b.kind === 'acc' ? ' banner--acc' : ''}" role="status" data-ban="${k}"><p class="banner__t">${b.action && b.action.sub
      ? `<span class="t-ui">${esc(b.text)}</span> <span class="t-small">${esc(b.action.sub)}</span>` : `<span class="t-small">${esc(b.text)}</span>`}</p>${(b.action && b.action.btn) || ''}</div>`).join('');
    put($('#banners'), html);
    $('#banners').hidden = !html;
  }

  // ---- views ---------------------------------------------------------------------------------------------------------------------------
  // the right rail (ticket, widest gaps, activity, exchanges) belongs to Live gaps and All markets only; the other views use the full width
  const RAIL = { alerts: 1, pairs: 1 };
  function renderView() {
    $('#main').dataset.v = view;
    const rail = !!RAIL[view];
    $('.ashell__g').classList.toggle('norail', !rail); $('#rail').hidden = !rail;
    document.body.classList.toggle('has-tb', rail && !wide());
    renderTop();
    const el = $('#view');
    tbHide();
    if (view === 'alerts') {
      el.innerHTML = `<div class="strips" id="strips" hidden></div>${alertsBoard()}<section class="detail" id="detail" aria-label="${esc(S('a11y.detail', 'Gap details'))}"><div class="dbody"><span class="sk sk--fig" data-skeleton></span><span class="sk" data-skeleton></span><span class="sk" data-skeleton></span></div></section>`;
      railFor('alerts');
      fillStrips(); fillAlerts(false);
      clearTimeout(skT); skT = setTimeout(() => { if (!AL && view === 'alerts') alertsDown(); }, 12e3);
    } else if (view === 'positions') {
      el.innerHTML = `<section class="auto" id="auto" hidden></section><div id="poWrap" class="stack gap-32"></div>`; $('#rail').innerHTML = ''; fillAuto(); fillPositions();
    } else if (view === 'presets') {
      el.innerHTML = `<section class="boardp" id="prCase"><div id="prBody"></div></section><section class="rblock"><div class="rblock__h"><h2 class="t-h3">${esc(S('app.presets.live_title', 'Open on this preset now'))}</h2><span class="t-small">${esc(signedIn() ? S('app.presets.main_note', '') : S('app.presets.main_note_public', 'Sign in and this becomes your main preset for alerts and Telegram.'))}</span></div><div class="rbox rbox--4"><table class="tbl tbl--fixed" data-table data-live id="prLive"></table></div><div class="rblock__f">${pagerHtml('r')}</div></section>`;
      $('#rail').innerHTML = ''; fillPrLive(); fillPresets();
    } else if (view === 'telegram') {
      el.innerHTML = `<section class="panelx" id="tgp"></section>`; $('#rail').innerHTML = ''; fillTelegram();
    } else if (view === 'settings') {
      el.innerHTML = `<div class="stack gap-32" id="settings"></div>`; $('#rail').innerHTML = ''; fillSettings();
    } else if (view === 'pairs') {
      el.innerHTML = pairsHtml() + `<section class="detail" id="detail" hidden aria-label="${esc(S('a11y.detail', 'Gap details'))}"></section>`; railFor('pairs'); bindPairs(); fillPairs();
    }
    banners();
  }
  // ≥ 1440: the rail scrolls inside itself when the ticket is taller than the window — the side that has more fades (data-more t / b)
  function railHint() { const r = $('#rail'); if (!r) return; const m = [];
    if (wide() && !r.hidden) { if (r.scrollTop > 1) m.push('t'); if (r.scrollTop + r.clientHeight < r.scrollHeight - 1) m.push('b'); }
    const v = m.join(' '); if ((r.dataset.more || '') !== v) r.dataset.more = v; }
  function railFor(v) {
    const r = $('#rail');
    // the rail is the ticket alone (fits one screen); activity and the exchanges follow the detail
    r.innerHTML = `<div id="tkHost"></div>`;
    const more = document.createElement('div'); more.className = 'amore'; more.id = 'amore';
    more.innerHTML = `${v === 'alerts' ? `<section class="rblock"><div class="rblock__h"><h2 class="t-h3">${esc(S('app2.activity.title', 'Alert activity'))}</h2><span class="t-small">${esc(S('app2.activity.sub', ''))}</span></div><div class="rbox rbox--4"><table class="tbl tbl--fixed" data-table data-live id="actList" aria-label="${esc(S('app2.activity.title', 'Alert activity'))}"></table></div></section>` : ''}
      <section class="rblock"><div class="rblock__h"><h2 class="t-h3">${esc(S('app2.venues.title', 'Exchanges'))}</h2><span class="t-small">${esc(S('app2.venues.sub', ''))}</span></div><div id="exList"></div></section>`;
    const det = $('#detail'); if (det) $('#view').insertBefore(more, det); else $('#view').appendChild(more);
    PX.ticket($('#tkHost'), null, { preset: main(), tier: tier() });
    fillCases(); fillActivity(); fillExchanges();
  }

  // «Get set up» (Live gaps only), the main preset line, the positions line — one panel of strips
  function fillStrips() {
    const el = $('#strips'); if (!el) return;
    const rows = [];
    if (signedIn() && !store.get('px.getset.hide', 0)) {
      const sizeDone = sizeSet(), tgDone = !!(TGS && TGS.linked), ocDone = !!store.get('px.oc.ready.' + WS.address, 0);
      if (!(sizeDone && tgDone && ocDone)) {
        const nx = !sizeDone ? 'presets' : !tgDone ? 'telegram' : 'settings';
        const st = (d, v, k, fb) => `<a class="gs__i t-ui${d ? ' done' : ''}${v === nx ? ' next' : ''}" href="/app/${v}" data-view="${v}"><span class="gs__ring">${d ? ic('check') : ''}</span><span>${esc(S(k, fb))}</span></a>`;
        rows.push(`<div class="strip strip--gs"><div class="strip__h"><span class="t-label">${esc(S('app.getset.title', 'Get set up'))}</span><button class="btn btn--bare" type="button" data-btn="bare" data-gshide>${esc(S('app.getset.hide', 'Hide'))}</button></div><div class="gs">${st(sizeDone, 'presets', 'app.getset.size', 'Set your size')}${st(tgDone, 'telegram', 'app.getset.telegram', 'Get alerts in Telegram')}${st(ocDone, 'settings', 'app.getset.oneclick', 'Turn on one click')}</div></div>`);
      }
    }
    const m = signedIn() ? main() : null;
    if (m) {
      const th = m.threshold || { kind: 'pct', value: 0.005 }, sz = +m.size_usd || PX.PUB, usdh = th.kind === 'usd' ? +th.value : (th.value / 100) * sz;
      rows.push(`<div class="strip"><span class="grow t-body">${esc(S('app.presets.summary', '{name} · {size} a leg', { name: m.name || S('app.presets.default_name', 'My preset'), size: money(sz), lev: m.leverage || 2, usd_h: usd(usdh), payback_h: +m.max_payback_h || 12 }))}</span><a class="btn btn--row" data-btn="row" href="/app/presets" data-view="presets">${esc(S('app.presets.edit', 'Edit'))}</a></div>`);
    }
    const hp = POS ? POS.filter(hedged) : [];
    if (signedIn() && hp.length) {
      const total = hp.reduce((s, p) => s + result(p).total, 0);
      rows.push(`<div class="strip"><span class="t-label">${esc(S('app.positions.title', 'Positions'))}</span><span class="grow t-body">${esc(S('app.positions.strip', '{n} open · result so far {usd} · next funding {countdown}', { n: hp.length, usd: (total > 0 ? '+' : '') + usd(total), countdown: PX.cdWords() }))}</span><a class="btn btn--row" data-btn="row" href="/app/positions" data-view="positions">${esc(S('app.positions.open_count', 'Open', { n: hp.length }))}</a></div>`);
    }
    // phones: one strip at most (open positions first, then «Get set up», then the main preset), so the board starts high enough for
    // four cards above the trade bar; the size of the main preset is also in the ticket and the trade bar
    const shown = narrow() && rows.length > 1 ? [rows[rows.length - 1].includes('data-view="positions"') ? rows[rows.length - 1] : rows[0]] : rows;
    put(el, shown.join('')); el.hidden = !shown.length;
    const h = $('[data-gshide]', el); if (h && !h.dataset.b) { h.dataset.b = 1; h.addEventListener('click', () => { store.set('px.getset.hide', 1); fillStrips(); }); }
  }

  // ---- live alerts board: tabs (your main preset / public); open gaps ranked by $ / h (the pager counts open gaps only), the gaps that
  // ended in the last 24 h are their own list (Open · Ended switch); a row opens the detail ------------------------------------------------
  let selId = null, alWhich = 'open', pinKey = null;
  const P_PAGE = 10, O_PAGE = 6;
  const AL_PAGE = () => (innerWidth >= 1440 ? 8 : 6);
  const PG = { al: 0, p: 0, o: 0, r: 0 };
  const pagerHtml = (k) => `<span class="pager" id="pg-${k}"><button class="btn btn--icon" type="button" data-btn="icon" data-pg="${k}" data-d="-1" aria-label="${esc(S('a11y.pager.prev', 'Previous page'))}">${ic('left')}</button><span class="t-small" id="pgn-${k}">—</span><button class="btn btn--icon" type="button" data-btn="icon" data-pg="${k}" data-d="1" aria-label="${esc(S('a11y.pager.next', 'Next page'))}">${ic('right')}</button></span>`;
  // one page of a list: clamps the page, writes «1–10 / 32», enables ‹ ›
  // a short list never ends on a page of one row: then every page holds one row less (7 open gaps on pages of 6 → 5 + 2, not 6 + 1)
  function page(k, list, size) {
    const n = list.length; if (n > size && n < size * 4 && size > 2 && n % size === 1) size -= 1;
    const pages = Math.max(1, Math.ceil(n / size)); PG[k] = Math.min(Math.max(0, PG[k]), pages - 1);
    const a = PG[k] * size, b = Math.min(n, a + size);
    const c = $('#pgn-' + k); if (c) { const id = k === 'p' || k === 'r' ? 'app.pager.markets' : k === 'o' ? 'app.pager.positions' : alWhich === 'ended' ? 'app.pager.alerts' : 'app.pager.gaps'; const t = S(id, '{from}–{to} of {n}', { from: n ? a + 1 : 0, to: b, n }); if (c.textContent !== t) c.textContent = t; }
    $$(`[data-pg="${k}"]`).forEach((x) => { x.disabled = +x.dataset.d < 0 ? PG[k] === 0 : PG[k] >= pages - 1; });
    const pgE = $('#pg-' + k); if (pgE && pgE.hidden !== !n) pgE.hidden = !n;
    return list.slice(a, b);
  }
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-pg]'); if (!b) return; PG[b.dataset.pg] += +b.dataset.d; ({ al: () => fillAlerts(false), p: fillPairs, o: fillPositions, r: fillPrLive })[b.dataset.pg](); });
  const sortHead = (t) => `${t}<span class="sorted" aria-hidden="true">↓</span><span class="sr">${esc(S('a11y.sort.gap', 'Sorted by gap per hour, widest first'))}</span>`;
  const alCols = () => narrow()
    ? [{ k: 'm', t: esc(S('app.alerts.col.market', 'Market')) }, { k: 'g', t: sortHead(esc(S('app.alerts.col.net', 'Gap / h'))), a: 'end', w: 'w-fig', x: 'aria-sort="descending"' }]
    : [{ k: 'm', t: esc(S('app.alerts.col.market', 'Market')) }, { k: 'g', t: sortHead(esc(S('app.alerts.col.net', 'Gap / h'))), a: 'end', w: 'w-fig', x: 'aria-sort="descending"' }, { k: 'p', t: esc(S('app.alerts.col.payback', 'Fees covered')), a: 'end', w: 'w-pb' },
      { k: 's', t: esc(S('app.alerts.col.steady', 'Same side')), w: 'w-st' }];
  function alertsBoard() {
    // the note under the board is there from the first frame (it landed with the data and pushed the detail down)
    const note0 = signedIn() && wantSrc === 'me' ? '' : alertNote(ST && ST.view === 'free');
    return `<section class="boardp al${signedIn() ? '' : ' al--solo'}" id="alBoard"><div class="boardp__h"><div class="tabs" role="tablist" id="alTabs"></div><span class="t-small" id="alUnit"></span></div>
      <div class="board board--al" id="alBox" role="region" aria-label="${esc(S('app.alerts.table_title_public', 'Public alerts'))}"><table class="tbl tbl--fixed" data-table data-live id="alT" aria-label="${esc(S('app.alerts.table_title_public', 'Public alerts'))}">${TH(alCols())}<tbody id="alList">${skRows(alCols(), AL_PAGE())}</tbody></table></div>
      <div class="boardp__f"><div class="seg" role="group" id="alWhich" aria-label="${esc(S('app.alerts.view.aria', 'Open or ended gaps'))}"></div><span class="row gap-16"><span id="alOlder"></span>${pagerHtml('al')}</span></div>
      <p class="boardp__n t-small" id="alNote"${note0 ? '' : ' hidden'}>${esc(note0)}</p></section>`;
  }
  const alTabs = () => {
    if (!signedIn()) return `<button class="tab" type="button" data-btn="tab" role="tab" aria-selected="true">${esc(S('app.alerts.table_title_public', 'Public alerts'))}</button>`;
    const n = openSorted().length;
    return `<button class="tab" type="button" data-btn="tab" role="tab" data-src="me" aria-selected="${wantSrc === 'me'}">${esc(S('app.alerts.table_title', 'Your main preset'))}${wantSrc === 'me' && AL ? ` <span class="t-nums">${n}</span>` : ''}</button><button class="tab" type="button" data-btn="tab" role="tab" data-src="public" aria-selected="${wantSrc === 'public'}">${esc(S('app.alerts.table_title_public', 'Public alerts'))}${wantSrc === 'public' && AL ? ` <span class="t-nums">${n}</span>` : ''}</button>`;
  };
  // «Your main preset»: the list follows the preset — its classes, its alert level (in $ on its size) and its fees-covered limit
  const mineOk = (a) => { if (alertsSrc !== 'me') return true; const m = main(); if (!m) return true;
    const sz = +m.size_usd || PX.PUB, th = m.threshold || { kind: 'pct', value: 0.005 }, thUsd = th.kind === 'usd' ? +th.value : (th.value / 100) * sz;
    const net = alertNet(a), pb = a.ended_at == null ? (a.payback_h_now ?? a.payback_h) : a.payback_h;
    return (!m.classes || !a.cls || m.classes.includes(a.cls)) && (a.ended_at != null || ((net == null || (net / 100) * sz >= thUsd - 1e-9) && (pb == null || !(+m.max_payback_h > 0) || pb <= +m.max_payback_h))); };
  const openSorted = () => (AL || []).filter((a) => a.ended_at == null && mineOk(a)).sort((a, b) => (alertNet(b) ?? -1e9) - (alertNet(a) ?? -1e9) || b.fired_at - a.fired_at);
  const endedSorted = () => (AL || []).filter((a) => mineOk(a) && a.ended_at != null && PX.nowS() - a.ended_at < 86400).sort((a, b) => b.ended_at - a.ended_at);
  function fillAlerts(fresh) {
    fillCases(); fillActivity(); fillExchanges(); fillPrLive();
    const inn = $('#alList'); if (!inn) return;
    put($('#alTabs'), alTabs());
    $$('#alTabs [data-src]').forEach((b) => { if (b.dataset.b) return; b.dataset.b = 1; b.addEventListener('click', () => { if (wantSrc === b.dataset.src) return; wantSrc = b.dataset.src; AL = null; topId = null; put($('#alList'), skRows(alCols(), AL_PAGE())); fillAlerts(false); loadAlerts(); }); });
    $('#alUnit').textContent = S('app.alerts.unit_note', 'Gap per hour, in $ on {size} a leg', { size: sizeTxt() }) + ' · ' + S('app.alerts.sort_note', 'Widest gap first');
    if (!AL) return;
    const open = openSorted(), ended = endedSorted();
    if (alWhich === 'ended' && !ended.length) alWhich = 'open';
    put($('#alWhich'), `<button type="button" data-btn="seg" aria-pressed="${alWhich === 'open'}" data-which="open">${esc(S('app.alerts.view.open', 'Open · {n}', { n: open.length }))}</button><button type="button" data-btn="seg" aria-pressed="${alWhich === 'ended'}" data-which="ended" ${ended.length ? '' : 'disabled'}>${esc(S('app.alerts.view.ended', 'Ended in 24 h · {n}', { n: ended.length }))}</button>`);
    $$('#alWhich [data-which]').forEach((b) => { if (b.dataset.b) return; b.dataset.b = 1; b.addEventListener('click', () => { if (alWhich === b.dataset.which) return; alWhich = b.dataset.which; PG.al = 0; fillAlerts(false); }); });
    const P = byKey(), cols = alCols();
    if (selId == null || !AL.some((a) => a.id === selId)) selId = open[0] ? open[0].id : ended[0] ? ended[0].id : null;
    const thead = $('#alT thead'); const hh = TH(cols).replace(/^<colgroup>.*?<\/colgroup>/, ''); if (thead && thead.dataset.h !== hh) { $('#alT').innerHTML = TH(cols) + '<tbody id="alList"></tbody>'; $('#alT thead').dataset.h = hh; }
    const body = $('#alList');
    const list = alWhich === 'ended' ? ended : open;
    const all = page('al', list, AL_PAGE());
    const html = all.length ? all.map((a) => alertRow(a, P[a.key], cols)).join('')
      : `<tr><td data-col="m"><span class="t-small">${esc(alertsSrc === 'me' ? S('app.empty.alerts', 'No gap reaches your main preset right now.') : S('app.empty.alerts_public', 'No gap open right now.'))}</span></td>${cols.slice(1).map((c) => `<td data-col="${c.k}"></td>`).join('')}</tr>`;
    putRows(body, html, 'id');
    if (fresh && !PX.RM && body.firstElementChild && alWhich === 'open') body.firstElementChild.classList.add('is-new');
    const older = alWhich === 'ended' && moreEnded() ? `<button class="btn btn--row" type="button" data-btn="row" data-older>${esc(S('app.alerts.older', 'Show older alerts'))}</button>` : '';
    put($('#alOlder'), older); const ob = $('[data-older]'); if (ob && !ob.dataset.b) { ob.dataset.b = 1; ob.addEventListener('click', olderEnded); }
    const note = alertNote(ST && ST.view === 'free'); const ne = $('#alNote'); if (ne.textContent !== note) ne.textContent = note; ne.hidden = !note;
    // row taps: one delegated listener on the document (below), never re-bound per redraw
    $$('#alList [data-open]').forEach((b) => { if (b.dataset.b) return; b.dataset.b = 1; b.addEventListener('click', (e) => { e.stopPropagation(); openBoth(AL.find((a) => String(a.id) === b.dataset.open)); }); });
    markSel();
    showDetail(true);
    renderTop();
  }
  // board rows (Live gaps, All markets): one listener for every redraw — the gate of a fast redraw (data landing right after a sheet
  // closed) can't eat a tap
  document.addEventListener('click', (e) => {
    const t = e.target; if (!t || !t.closest) return;
    const ar = t.closest('#alList tr[data-id]');
    if (ar) { if (t.closest('a,button')) return; selId = +ar.dataset.id; pinKey = null; markSel(); showDetail(false); return; }
    const pr = t.closest('#pRows tr[data-key]');
    if (pr) { pairSel = pr.dataset.key; $$('#pRows tr[data-key]').forEach((x) => x.setAttribute('aria-current', String(x.dataset.key === pairSel))); pairDetail(false); }
  });
  const markSel = () => $$('#alList tr[data-id]').forEach((r) => r.setAttribute('aria-current', String(!pinKey && +r.dataset.id === selId)));
  const moreEnded = () => { if (alertsSrc !== 'public' || !AL) return false; const en = AL.filter((a) => a.ended_at != null); if (en.length < 200 || olderDone) return false;
    const last = en.slice().sort((a, b) => b.fired_at - a.fired_at || b.id - a.id).pop(); return !!last && PX.nowS() - last.ended_at < 86400; };
  let olderDone = false;
  async function olderEnded(e) {
    const b = e && e.currentTarget; if (b) b.disabled = true;
    const en = AL.filter((a) => a.ended_at != null).sort((a, b2) => b2.fired_at - a.fired_at || b2.id - a.id), last = en[en.length - 1];
    try {
      let pg = await api('/api/alerts?before=' + encodeURIComponent(last.fired_at) + '&before_id=' + encodeURIComponent(last.id) + '&limit=200');
      if (!Array.isArray(pg)) pg = (pg && pg.alerts) || [];
      const have = new Set(AL.map((a) => a.id)); const add = pg.filter((a) => !have.has(a.id));
      if (!add.length || add.every((a) => PX.nowS() - (a.ended_at || 0) >= 86400)) olderDone = true;
      AL = AL.concat(add); fillAlerts(false);
    } catch { if (b) b.disabled = false; }
  }
  const alertNet = (a) => (a.ended_at == null ? (a.net_now ?? a.last_net ?? a.net) : a.net);
  const alertUsd = (a) => perH(alertNet(a));
  const hasGap = (net) => net != null && net > 0 && Math.abs(net) >= 0.00005;
  const overLimit = (a) => { const m = signedIn() && main(); const pb = a.payback_h_now ?? a.payback_h; return !!(m && a.ended_at == null && pb != null && +m.max_payback_h > 0 && pb > +m.max_payback_h); };
  // $ / h colour: open rows by the money (accent only above $0.00), ended rows muted unless they ended below zero
  const usdCls = (a, v) => (a.ended_at == null ? PX.gc(v) : v != null && v < -0.005 ? 'c-dn' : 'c-2');
  // one-line gap figure: $ / h, then the % / h muted on the same line (both right-aligned: the right edges line up in every row; a long
  // value wraps the % under the $ instead of running into the next column)
  const gfig = (usdTxt, cls, pctTxt) => `<span class="fig fig--l"><span class="t-num ${cls}">${usdTxt}</span><span class="t-nums c-3">${esc(pctTxt)}</span></span>`;
  // Free view: the row's delay is a short badge («−30 min»); the full sentence is its tip and accessible name (focusable with a keyboard)
  const dlyTxt = (a) => S('app.alerts.delayed', 'Holders saw this {min} min earlier', { min: Math.round(a.delay_s / 60) });
  const dly = (a) => (a.delay_s ? `<span class="dly t-small" role="img" data-tip="${esc(dlyTxt(a))}" aria-label="${esc(dlyTxt(a))}"${narrow() ? '' : ' tabindex="0"'}>${esc(S('app.alerts.delayed_badge', '−{min} min', { min: Math.round(a.delay_s / 60) }))}</span>` : '');
  function alertRow(a, p, cols) {
    const isOpen = a.ended_at == null, net = alertNet(a), usdh = alertUsd(a), pb = isOpen ? (a.payback_h_now ?? a.payback_h) : a.payback_h;
    // the accessible name carries every figure of the row: same side and fees covered too (the bar's words were mouse-only)
    const stS = p && p.stab && p.stab.hours ? S('steady.full', 'Same side: {held} of the last {hours} h', { held: Math.min(+p.stab.held || 0, +p.stab.hours || 0), hours: Math.min(24, +p.stab.hours || 0) }) : '';
    const pbS = hasGap(net) && pb != null ? S('app.alerts.col.payback', 'Fees covered') + ' ' + hrs(pb) + (overLimit(a) ? ', ' + S('app.alerts.above_limit', 'above your limit') : '') : '';
    const nm = [S('a11y.alert_row', '{label}: {usd_h} / h on {size} a leg. Show details', { label: PX.labelText(a), usd_h: usd(usdh), size: sizeTxt() }), a.delay_s ? dlyTxt(a) : '', pbS, stS].filter(Boolean).map((x) => x.replace(/\.$/, '')).join('. ') + '.';
    // c9: an open row's deployer chip leads its second line (side tags) — beside a long name («XYZ100:NVDA») it pushed a third line on phones
    const cell = {
      m: `<td data-col="m"><span class="mkt">${coin(a)}<span class="nm"><span class="row gap-8"><span class="t-name${isOpen ? '' : ' c-2'}">${lbw(a)}</span>${isOpen ? '' : PX.bk(a, ST && ST.pairs)}</span><span class="row gap-8 nm__l2">${isOpen ? PX.bk(a, ST && ST.pairs) + (p && p.settle ? PX.settleChip(p, 1) : legs(a.long)) : `<span class="t-small">${esc(S('app.alerts.ended', 'Ended · {reason}', { reason: PX.reasonTxt(a.end_reason) }))}</span>`}${isOpen ? dly(a) : ''}</span></span></span></td>`,
      g: `<td data-col="g" class="r">${gfig(esc(S('app.alerts.usd_h', '{usd_h} / h', { usd_h: usd(usdh) })), usdCls(a, usdh), pct(net))}</td>`,
      p: `<td data-col="p" class="r">${overLimit(a) ? `<span class="t-num c-warn" data-tip="${esc(S('app.alerts.above_limit', 'above your limit'))}">${hasGap(net) ? hrs(pb) : '—'}</span><span class="sr">${esc(S('app.alerts.above_limit', 'above your limit'))}</span>` : `<span class="t-num${isOpen ? '' : ' c-2'}">${hasGap(net) ? hrs(pb) : '—'}</span>`}</td>`,
      s: `<td data-col="s">${steady(p && p.stab) ? `<span class="stcell" data-tip="${esc(S('steady.full', 'Same side: {held} of the last {hours} h', { held: p.stab.held, hours: p.stab.hours }))}">${stBar(p.stab)}<span class="t-nums stw" aria-hidden="true">${esc(steadyTxt(p.stab))}</span></span>` : '<span class="stcell"><span class="t-nums">—</span></span>'}</td>`,
      a: `<td data-col="a" class="r">${isOpen ? `<button class="btn btn--row" type="button" data-btn="row" data-open="${a.id}">${esc(S('app.alerts.open_both', 'Open both'))}</button>` : `<a class="btn btn--row" data-btn="row" href="${pairUrl(a.key)}">${esc(S('app.alerts.market_page', 'Market page'))}</a>`}</td>`,
    };
    return `<tr class="is-link${isOpen && a.stale ? ' is-stale' : ''}${isOpen ? '' : ' is-ended'}" data-id="${a.id}" tabindex="0" aria-current="${!pinKey && a.id === selId}" aria-label="${esc(nm)}">${cols.map((c) => cell[c.k]).join('')}</tr>`;
  }

  // ---- the detail of the selected alert / market: painting band, metrics, 24 settled hours, both exchanges, links --------------------
  const PCACHE = {};
  function pairData(key) {
    const c = PCACHE[key]; if (c && Date.now() - c.t < 60e3) return c.p;
    const p = api('/api/pair/' + encodeURIComponent(key)).then((d) => d).catch(() => null);
    PCACHE[key] = { t: Date.now(), p }; return p;
  }
  // the detail never repeats the ticket (it sits next to it on the rail ≥ 1024 and above it in the sheet): no legs, no rates, no
  // «gap per hour» here — those are the ticket's. The detail keeps what the ticket doesn't show: alert timing, fees covered at the
  // preset size, same side, the hours, both exchanges' stats and the links.
  function detailHtml(a, p, hours) {
    const live = a.ended_at == null;
    const net = a.id != null ? alertNet(a) : p.net, gap = hasGap(net);
    const pb = a.id != null ? (live ? (a.payback_h_now ?? a.payback_h) : a.payback_h) : p.payback_h;
    const metric = (lb, val, sub, cls = '') => `<div class="metric"><span class="t-small">${lb}</span><span class="t-numl ${cls}">${val}</span><span class="t-small">${sub || ' '}</span></div>`;
    const m = { ...p, ...a, hl: { ...(p.hl || {}), name: (p.hl && p.hl.name) || a.hl_name }, lt: { ...(p.lt || {}), name: (p.lt && p.lt.name) || a.lt_sym || a.sym } };
    const st = p.stab;
    return `<div class="dband"><span class="dband__paint"></span><div class="dband__in" data-ctx="hero">${coin(a, 'hero')}<div class="stack"><span class="dband__nm"><h2 class="t-h1">${label(a)}</h2>${PX.dex(a)}</span><span class="t-small">${esc(PX.CLSN(a.cls || p.cls))}</span></div></div></div>
      <div class="dbody cq">
        ${a.id != null ? tierLine(a) : ''}
        <div class="mgrid"><div class="mpair" data-cols>
          ${metric(esc(S('app.alerts.col.payback', 'Fees covered')), gap ? hrs(pb) : '—', overLimit(a) ? esc(S('app.alerts.above_limit', 'above your limit')) : '')}
          ${metric(esc(S('app.alerts.col.steady', 'Same side')), esc(steadyTxt(st)), '')}</div><div class="mpair" data-cols>
          ${metric(esc(a.id != null ? (live ? S('app.alerts.detail.fired', 'Opened {time}', { time: '' }).trim() : S('app.alerts.detail.ended_at', 'Ended {time}', { time: '' }).trim()) : S('pair.stats.next', 'Next funding')), a.id != null ? esc(PX.clock(live ? a.fired_at : a.ended_at)) : '<span class="cd">--:--</span>', a.id != null ? esc(S('app.alerts.detail.peak', 'Peak {net_pct_h}% / h', { net_pct_h: pct(a.peak_net ?? a.net).replace('%', '') })) : '')}
          </div></div>
        ${chartHtml(hours)}
        ${statsHtml(p)}
        <div class="dlinks"><a class="btn btn--secondary" data-btn="secondary" href="${tradeUrl('hl', m)}" target="_blank" rel="noopener">${venue('hl', 1)}<span>${esc(S('app.alerts.link.hl', 'See it on Hyperliquid'))}</span></a><a class="btn btn--secondary" data-btn="secondary" href="${tradeUrl('lt', m)}" target="_blank" rel="noopener">${venue('lt', 1)}<span>${esc(S('app.alerts.link.lt', 'See it on Lighter'))}</span></a><a class="btn btn--secondary" data-btn="secondary" href="${pairUrl(a.key)}">${esc(S('app.alerts.market_page', 'Market page'))}</a></div>
      </div>`;
  }
  const chartHtml = (h) => PX.chartHtml(h);
  const statsHtml = (p) => PX.statsHtml(p);
  let detKey = null;
  // a market handed over from /pair with no open gap: the same shape the All markets detail uses (no alert id)
  const pinA = () => { const p = pinKey && view === 'alerts' ? byKey()[pinKey] : null; return p ? { ...p, key: p.key, sym: p.sym, label: p.label, cls: p.cls, long: p.long, f_hl: p.hl.f, f_lt: p.lt.f, net: p.net, payback_h: p.payback_h, hl_venue: p.hl.venue, ended_at: null } : null; };
  function showDetail(quiet) {
    const a = pinA() || (AL && AL.find((x) => x.id === selId)); if (!a) { if (view === 'alerts' && AL && $('#detail')) put($('#detail'), `<div class="dbody"><p class="t-body c-2">${esc(S('app.empty.alerts_public', ''))}</p></div>`); tbHide(); return; }
    const p = byKey()[a.key] || {};
    const cached = PCACHE[a.key] && PCACHE[a.key].d;
    const drawDet = () => put($('#detail'), detailHtml(a, cached ? cached.pair || cached.last || p : p, cached ? cached.hours || [] : null));
    if ((wide() || quiet) && !($('#dlg') && $('#dlg').open)) drawDet();
    if (wide() || quiet) ticketFor(a, p); // phone / tablet tap: the sheet carries the ticket, the page's own one is not redrawn under it
    if (!wide() && quiet) sheetLive(a, p);
    tradebar(a, p);
    if (!wide() && !quiet) { openSheet(a, p, cached ? cached.hours || [] : null); const dd = $('#dlg'); if (dd) dd.addEventListener('close', drawDet, { once: true }); }
    if (detKey !== a.key || !cached) {
      detKey = a.key;
      pairData(a.key).then((d) => { if (!d) return; PCACHE[a.key].d = d; if ((pinKey && a.id == null && a.key === pinKey) || (AL && AL.find((x) => x.id === selId) === a)) { const html = detailHtml(a, d.pair || d.last || p, d.hours || []); if ($('#detail')) put($('#detail'), html); } });
    }
  }
  document.addEventListener('keydown', (e) => { if (e.key !== 'Enter' && e.key !== ' ') return; const r = e.target; if (!r || r.tagName !== 'TR' || !r.classList.contains('is-link')) return; e.preventDefault(); r.click(); });
  // phone / tablet: the detail and the ticket open together as a sheet from the trade bar or a row
  function openSheet(a, p, hours) {
    const from = document.activeElement && document.activeElement.closest ? document.activeElement.closest('tr[data-id],tr[data-key]') : null;
    const fromSel = from ? (from.dataset.id ? `tr[data-id="${from.dataset.id}"]` : `tr[data-key="${CSS.escape(from.dataset.key)}"]`) : null;
    PXT.show(`<h2 class="t-h3 dlg__ht">${coin(a, 'card')}<span>${lbw(a)}</span></h2>${PX.dex(a)}`, '<div id="tkSheet"></div>' + detailHtml(a, p, hours));
    const d = $('#dlg');
    if (fromSel) d.addEventListener('close', () => setTimeout(() => { const r = document.querySelector(fromSel); if (r) r.focus(); }, 0), { once: true }); d.setAttribute('aria-label', PX.labelText(a)); const band = $('.dband', d); if (band) band.remove();
    if (!hours) pairData(a.key).then((x) => { if (!x || !d.open) return; if (PCACHE[a.key]) PCACHE[a.key].d = x; const ch = $('.chart', d); if (ch) ch.outerHTML = PX.chartHtml(x.hours || []); });
    PX.ticket($('#tkSheet'), sheetQ(a, p), sheetO(a, d));
  }
  const sheetQ = (a, p) => ({ ...p, ...a, hl: { ...(p.hl || {}), f: a.last_f_hl ?? a.f_hl }, lt: { ...(p.lt || {}), f: a.last_f_lt ?? a.f_lt }, net: a.id != null ? alertNet(a) : p.net, payback_h: a.payback_h_now ?? a.payback_h });
  const sheetO = (a, d) => ({ preset: main(), tier: tier(), closed: a.ended_at != null, onOpen: (c) => { d.close(); openBoth(a, c); }, onChange: tbRedraw });
  // a poll while the sheet is open: its ticket's live numbers follow in place (same market only); the sheet is never redrawn under the visitor
  function sheetLive(a, p) { const d = $('#dlg'), h = d && d.open ? $('#tkSheet', d) : null; if (h && p && PX.ticketLive) PX.ticketLive(h, sheetQ(a, p), sheetO(a, d)); }
  function ticketFor(a, p) {
    const host = $('#tkHost'); if (!host) return;
    const q = { ...p, ...a, hl: { ...(p.hl || {}), f: a.ended_at == null ? (a.last_f_hl ?? a.f_hl) : a.f_hl }, lt: { ...(p.lt || {}), f: a.ended_at == null ? (a.last_f_lt ?? a.f_lt) : a.f_lt }, net: alertNet(a), payback_h: a.ended_at == null ? (a.payback_h_now ?? a.payback_h) : a.payback_h };
    const sig = JSON.stringify([a.id, q.net, q.hl.f, q.lt.f, gate(), tier(), PX.ticketPreset(main()), PX.levMax(q), !!(+q.hl.px > 0 && +q.lt.px > 0)]);
    if (host.dataset.sig === sig) return; host.dataset.sig = sig;
    PX.ticket(host, q, { preset: main(), tier: tier(), closed: a.ended_at != null, onOpen: (c) => openBoth(a, c), onChange: () => { host.dataset.sig = ''; tbRedraw(); } });
  }
  // the sticky trade bar (≤ 1023, above the tab bar): the selected gap — coin, name, $ / h, «Open both legs» opens the sheet
  function tbHide() { const tb = $('#tradebar'); if (tb) tb.hidden = true; }
  let TBL = null; const tbRedraw = () => { const tb = $('#tradebar'); if (TBL && tb && !tb.hidden) tradebar(...TBL); };
  // under 400 px a long figure drops the spaces around «/» («$308,586/h» fits the bar's 101 px); c10: a short one keeps «$3.99 / h», as the
  // ticket in the sheet over the bar says it (one number, one format on one screen)
  const tbTxt = (t) => (innerWidth < 400 && t.length > 10 ? t.replace(/\s*\/\s*/, '/') : t);
  function tradebar(a, p, onGo) {
    const tb = $('#tradebar'); if (!tb) return;
    if (wide() || !RAIL[view]) { tb.hidden = true; return; }
    TBL = [a, p, onGo];
    // the bar's $ / h is on the size the ticket shows (its last choice), never on a fixed $10,000 next to a ticket set to $1,000
    const live = a.ended_at == null, net = a.id != null ? alertNet(a) : p.net, v = perH(net, PX.ticketPreset(main() || { size_usd: size(), leverage: 2 }).size_usd), gap = hasGap(net);
    put(tb, `<div class="tbar__in" data-ctx="row">${coin(a)}<div class="tbar__t"><span class="t-name">${lbw(a)}</span><span class="t-num ${gap ? (live ? PX.gc(v) : 'c-2') : 'c-3'}">${gap ? esc(tbTxt(S('app.alerts.usd_h', '{usd_h} / h', { usd_h: usd(v) }))) : '—'}</span></div><button class="btn btn--primary" type="button" data-btn="primary" data-tbgo>${esc(PX.gateOpen() || tier() === 'whale' ? S('app2.steps.cta', 'Open both legs') : S('app.tbar.see_ticket', 'See both legs'))}</button></div>`);
    tb.hidden = false;
    const g = $('[data-tbgo]', tb);
    g.onclick = onGo || (() => { const cur = pinA() || (AL && AL.find((x) => x.id === selId)) || a; const pp = byKey()[cur.key] || p; openSheet(cur, pp, PCACHE[cur.key] && PCACHE[cur.key].d ? PCACHE[cur.key].d.hours || [] : null); });
  }
  function tierLine(a) {
    if (!a || !a.fired_at) return '';
    const d = PX.token().delay_s || { crypto: 300, rwa: 1800 }, sec = +(a.cls === 'crypto' ? d.crypto : d.rwa) || 0;
    if (!sec) return '';
    const hm = (t) => PX.clock(t).replace(' UTC', ''), freeAt = a.fired_at + sec, min = Math.round(sec / 60);
    const past = freeAt <= PX.nowS();
    const t = gate() === 'open' ? (past ? S('app.alerts.tier_line.prelaunch_past', 'After launch, Free would have seen this at {free_time} UTC', { free_time: hm(freeAt), min })
      : S('app.alerts.tier_line.prelaunch', 'After launch, Free sees this at {free_time} UTC', { free_time: hm(freeAt), min }))
      : S('app.alerts.tier_line.live', 'Holder {holder_time} · Free {free_time} UTC', { holder_time: hm(a.fired_at), free_time: hm(freeAt), min });
    // the line names the tier itself, so no chip beside it (it would say «Free» twice)
    return `<a class="dnote dnote--acc t-body" data-btn="note" href="/token">${esc(nb(t))}</a>`;
  }

  // ---- rail blocks: widest gaps now, alert activity, exchanges --------------------------------------------------------------------------
  const openAlerts = () => (AL || []).filter((a) => a.ended_at == null).sort((a, b) => alertNet(b) - alertNet(a));
  const miniCols = () => [{ k: 'm', t: esc(S('app.alerts.col.market', 'Market')) }, { k: 'g', t: esc(S('app.alerts.col.net', 'Gap / h')), a: 'end', w: 'w-fig' }];
  function fillCases() {
    const el = $('#cases'); if (!el) return;
    if (!AL) { put(el, TH(miniCols()) + `<tbody>${skRows(miniCols(), 4)}</tbody>`); return; }
    const P = byKey(), top = openAlerts().filter((a) => hasGap(alertNet(a))).slice(0, 4);
    put(el, TH(miniCols()) + `<tbody>${top.length ? top.map((a) => { const p = P[a.key] || {};
      return `<tr class="is-link" data-sel="${a.id}" tabindex="0"><td data-col="m"><span class="mkt">${coin(a)}<span class="nm"><span class="t-name">${label(a)}</span><span class="t-small">${esc(p.stab && p.stab.hours ? PX.steadyTxt(p.stab) : PX.CLSN(a.cls))}</span></span></span></td><td data-col="g" class="r"><span class="fig"><span class="t-num ${PX.gc(alertUsd(a))}">${esc(S('app2.cases.value', '{usd_h} / h', { usd_h: usd(alertUsd(a)) }))}</span><span class="t-nums">${esc(nb(pct(alertNet(a)) + ' / h'))}</span></span></td></tr>`; }).join('')
      : `<tr><td data-col="m"><span class="t-small">${esc(S('landing4.cases.empty', 'No gap open right now.'))}</span></td><td data-col="g"></td></tr>`}</tbody>`);
    $$('#cases tr[data-sel]').forEach((r) => { if (r.dataset.b) return; r.dataset.b = 1; r.addEventListener('click', () => { if (view !== 'alerts') { go('alerts'); } alWhich = 'open'; selId = +r.dataset.sel; pinKey = null; fillAlerts(false); showDetail(false); if (desk()) $('#detail').scrollIntoView({ block: 'start', behavior: PX.RM ? 'auto' : 'smooth' }); }); });
  }
  const agoTxt = (t) => { const m = Math.max(0, Math.round((PX.nowS() - t) / 60)); return m < 1 ? S('app2.activity.now', 'just now') : m < 60 ? S('app2.activity.ago', '{n} min ago', { n: m }) : S('app2.activity.ago_h', '{n} h ago', { n: Math.round(m / 60) }); };
  function fillActivity() {
    const el = $('#actList'); if (!el) return;
    const cols = [{ k: 'm', t: esc(S('app.alerts.col.market', 'Market')) }, { k: 'w', t: esc(S('pair.alerts.col.when', 'When')), a: 'end', w: 'w-pb' }];
    if (!AL) { put(el, TH(cols) + `<tbody>${skRows(cols, 4)}</tbody>`); return; }
    const ev = [];
    AL.forEach((a) => { ev.push({ t: a.fired_at, a, open: true }); if (a.ended_at) ev.push({ t: a.ended_at, a, open: false }); });
    ev.sort((x, y) => y.t - x.t);
    const recent = ev.filter((e) => PX.nowS() - e.t < 86400).slice(0, 4);
    // the status is said in words on the second line («gap opened» / «ended, faded»): no status chip next to the name
    put(el, TH(cols) + `<tbody>${recent.length ? recent.map((e) => { const a = e.a;
      const line = e.open ? S('app2.activity.opened', '{label} · gap opened', { label: '\u0001' }) : S('app2.activity.ended', '{label} · ended, {reason}', { label: '\u0001', reason: PX.reasonTxt(a.end_reason) });
      const rest = (line.split('\u0001')[1] || '').replace(/^[\s ]*·[\s ]*/, '');
      return `<tr><td data-col="m"><span class="mkt">${coin(a)}<span class="nm"><span class="t-name">${label(a)}</span><span class="dotline t-small"><span class="lidot">${dot(e.open ? 'acc' : 'off')}</span><span>${esc(rest)}</span></span></span></span></td><td data-col="w" class="r"><span class="t-small">${esc(agoTxt(e.t))}</span></td></tr>`; }).join('')
      : `<tr><td data-col="m"><span class="t-small">${esc(S('app2.activity.empty', 'No alerts in the last 24 h.'))}</span></td><td data-col="w"></td></tr>`}</tbody>`);
  }
  function fillExchanges() {
    const el = $('#exList'); if (!el || !ST) return;
    const V = ST.venues || {};
    const vrow = (v) => { const x = V[v] || {}, age = PX.vAge(x, fetchedAt), ok = !x.stale && PX.venueState(x, age) === 'live';
      return `<div class="vrow">${venue(v, 1, '24')}<div class="stack"><span class="t-name">${VN[v]}</span><span class="t-small">${esc(ok ? nb(S('app2.venues.read', '{n} markets here · read {age_s} s ago', { n: x.markets > 0 ? x.markets : '—', age_s: age })) : PX.engineStall(ST, fetchedAt) || PX.venueDownTxt(v, x, fetchedAt))}</span></div><span class="dotline t-small"><span class="lidot">${dot(ok ? '' : 'warn')}</span><span>${esc(ok ? S('app2.venues.live', 'Live') : S('app2.venues.retrying', 'Retrying'))}</span></span></div>`; };
    // the fees line is gone: one market's taker fee read as the general fee; the real entry fee is in the ticket and on /pair
    put(el, vrow('hl') + vrow('lt'));
  }
  // presets: the open gaps this preset would fire on now (a block under the editor)
  // the markets a preset fires on now: liquid, a real gap, its classes, its alert level on its size, its fees-covered limit
  const prMatch = (E) => { if (!ST) return []; const sz = +E.size_usd || PX.PUB, th = E.threshold || { kind: 'pct', value: 0.005 }, thUsd = th.kind === 'usd' ? +th.value : (th.value / 100) * sz;
    return ST.pairs.filter((q) => q.liquid && hasGap(q.net) && (E.classes || []).includes(q.cls) && (q.net / 100) * sz >= thUsd - 1e-9 && (q.payback_h == null || !(+E.max_payback_h > 0) || q.payback_h <= +E.max_payback_h)).sort((a, b) => b.net - a.net); };
  function fillPrLive() {
    const el = $('#prLive'); if (!el) return;
    const cols = miniCols();
    if (signedIn() && PR_ERR) { put(el, TH(cols) + `<tbody><tr><td data-col="m"><span class="t-small">${esc(S('app.presets.load_error', "Couldn't load your presets. Nothing was changed."))}</span></td><td data-col="g"></td></tr></tbody>`); const pg = $('#pg-r'); if (pg) pg.hidden = true; return; }
    if (!ST || (signedIn() && PRESETS == null)) { put(el, TH(cols) + `<tbody>${skRows(cols, 4)}</tbody>`); return; }
    const E = ED || main() || defaultPreset(), sz = +E.size_usd || PX.PUB;
    const all = prMatch(E), list = page('r', all, 4);
    put(el, TH(cols) + `<tbody>${list.length ? list.map((p) => `<tr><td data-col="m"><a class="mkt" href="${pairUrl(p.key)}">${coin(p)}<span class="nm"><span class="t-name">${label(p)}</span>${legs(p.long)}</span></a></td><td data-col="g" class="r"><span class="t-num ${PX.gc((p.net / 100) * sz)}">${esc(S('app.alerts.usd_h', '{usd_h} / h', { usd_h: usd((p.net / 100) * sz) }))}</span></td></tr>`).join('')
      : `<tr><td data-col="m"><span class="t-small">${esc(S('app.empty.alerts', 'No gap reaches this preset right now.'))}</span></td><td data-col="g"></td></tr>`}</tbody>`);
  }

  // ---- ⌘K palette: open alerts, markets, pages; ↑↓ move, Enter opens, Esc closes. Fixed size — opening or typing moves nothing --------
  // desktop: key hints in the footer and a right label on every result (Open / Page); phone: a close button, no key hints (no keyboard)
  const PAGES = [['alerts', 'app2.nav.alerts', 'Live gaps', 'app2.cmdk.page.alerts', 'Open gaps on your main preset', 'alerts'],
    ['pairs', 'app2.nav.pairs', 'All markets', 'app2.cmdk.page.pairs', 'All {pairs} markets on both exchanges', 'pairs'],
    ['positions', 'app2.nav.positions', 'Positions', 'app2.cmdk.page.positions', 'Your hedged pairs and single legs', 'pos'],
    ['presets', 'app2.nav.presets', 'Presets', 'app2.cmdk.page.presets', 'Size, leverage, alert level and markets', 'presets'],
    ['telegram', 'app.nav.telegram', 'Telegram', 'app2.cmdk.page.telegram', 'Alerts from your main preset, in Telegram', 'tg'],
    ['settings', 'app2.nav.settings', 'Settings', 'app2.cmdk.page.settings', 'Wallet, keys and funds', 'settings'],
    ['how', 'app2.nav.how', 'How it works', 'app2.cmdk.page.how', 'Steps, risks and FAQ', 'help', '/#how'],
    ['token', 'nav.token', 'Token', 'app2.cmdk.page.token', 'Tiers and the address', 'token', '/token']];
  let CK = null;
  const kbdOk = () => !matchMedia('(pointer: coarse)').matches && innerWidth >= 768;
  function cmdkInit() {
    const root = document.createElement('div'); root.className = 'ck'; root.hidden = true; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', S('a11y.cmdk.open', 'Search markets, gaps and pages'));
    root.innerHTML = `<div class="ck__scrim" data-ckx></div><div class="wrap"><div class="g"><div class="ck__p" style="--ct:2/8;--cd:4/10">
      <div class="ck__in" data-prox-group>${ic('search')}<input data-prox="control" id="ckQ" type="text" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-label="${esc(S('a11y.cmdk.input', 'Search'))}" autocomplete="off" spellcheck="false" placeholder="${esc(innerWidth < 768 ? S('app2.nav.search', 'Search markets') : S('app2.cmdk.placeholder', 'Search markets, gaps and pages'))}" aria-controls="ckL"><span class="sr" id="ckN" role="status"></span><span class="kbd ck__esc">${esc(S('app2.cmdk.esc', 'Esc'))}</span><button class="btn btn--icon ck__x" type="button" data-btn="icon" data-ckx aria-label="${esc(S('a11y.cmdk.close', 'Close search'))}">${ic('close')}</button></div>
      <div class="ck__l" id="ckL" data-table data-live role="listbox" aria-label="${esc(S('a11y.cmdk.list', 'Results'))}"></div>
      <div class="ck__f" aria-hidden="true" data-req="cmdk-hints"><span><span class="kbd">↑</span><span class="kbd">↓</span><span class="t-small">${esc(S('app2.cmdk.key.navigate', 'Navigate'))}</span></span><span><span class="kbd">↵</span><span class="t-small">${esc(S('app2.cmdk.key.open', 'Open'))}</span></span><span><span class="kbd">${esc(keyHint())}</span><span class="t-small">${esc(S('app2.cmdk.key.anywhere', 'Search from anywhere'))}</span></span></div>
</div></div></div>`;
    const q = $('#ckQ', root);
    CK = { root, q, items: [], i: 0 };
    q.addEventListener('input', () => { CK.i = 0; cmdkFill(); });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = CK.items.length; if (!n) return; CK.i = (CK.i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; cmdkSel(); }
      else if (e.key === 'Enter') { e.preventDefault(); cmdkGo(CK.items[CK.i]); }
    });
    root.addEventListener('keydown', (e) => { if (e.key !== 'Tab') return; const f = $$('input,button:not([hidden])', root).filter((x) => x.offsetParent); if (!f.length) return;
      const i = f.indexOf(document.activeElement); if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); } });
    root.addEventListener('click', (e) => { if (e.target.closest('[data-ckx]')) return cmdkClose(); const it = e.target.closest('[data-ck]'); if (it) cmdkGo(CK.items[+it.dataset.ck]); });
    root.addEventListener('mousemove', (e) => { const it = e.target.closest('[data-ck]'); if (it && +it.dataset.ck !== CK.i) { CK.i = +it.dataset.ck; cmdkSel(); } });
    addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); root.hidden ? cmdkOpen() : cmdkClose(); }
      else if (e.key === 'Escape' && !root.hidden) { e.preventDefault(); cmdkClose(); }
    });
    document.addEventListener('click', (e) => { const t = e.target.closest('[data-cmdk]'); if (t) { e.preventDefault(); CK.trig = t; cmdkOpen(); } });
  }
  const under = () => ['#atop', '.ashell', '#tabbar', '#tradebar'].map((q) => $(q)).filter(Boolean);
  function cmdkOpen(text) {
    if (!CK) return; if (CK.root.hidden) CK.from = document.activeElement;
    CK.root.classList.toggle('ck--kbd', kbdOk());
    if (!CK.root.isConnected) document.body.appendChild(CK.root);
    CK.root.hidden = false; PX.ovl(true); CK.q.value = text || ''; CK.i = 0; cmdkFill(); requestAnimationFrame(() => CK.q.focus());
    under().forEach((e) => { e.inert = true; });
  }
  function cmdkClose(keepFocus) {
    if (!CK || CK.root.hidden) return; CK.root.hidden = true; CK.root.remove(); PX.ovl(false);
    under().forEach((e) => { e.inert = false; });
    // back to what opened it (a tap does not always focus the button on phones: then the button itself)
    const back = CK.from && CK.from !== document.body && CK.from.isConnected ? CK.from : CK.trig; CK.from = null; CK.trig = null; if (!keepFocus && back && back.isConnected && back !== document.body) back.focus();
  }
  function cmdkFill() {
    const raw = CK.q.value.trim(), q = raw.toLowerCase();
    const hit = (t) => !q || String(t || '').toLowerCase().includes(q);
    const hi = (t) => { const s = String(t || ''); if (!q) return esc(s); const i = s.toLowerCase().indexOf(q); return i < 0 ? esc(s) : esc(s.slice(0, i)) + `<mark>${esc(s.slice(i, i + q.length))}</mark>` + esc(s.slice(i + q.length)); };
    const name = (m) => PX.labelText(m);
    // the section count is every open gap that matches, the list shows the widest few
    const alAll = openAlerts().filter((a) => hit(name(a)) || hit(a.sym) || hit(a.label)), al = alAll.slice(0, q ? 5 : 4);
    const pr = (ST ? ST.pairs : []).filter((p) => q && (hit(name(p)) || hit(p.sym) || hit(p.label))).sort((a, b) => (b.liquid - a.liquid) || (b.net - a.net)).slice(0, 6);
    const pg = PAGES.filter((x) => hit(S(x[1], x[2])) || (q.length > 2 && hit(S(x[3], x[4], { pairs: '' }))));
    const rl = (t) => `<span class="t-label ck__rl" data-req="cmdk-label" data-col="r">${esc(t)}</span>`;
    const items = [], sec = (title, list, row, total) => list.length ? `<div class="ck__sec" role="presentation"><span></span><span class="t-label" data-col="n" data-align="start">${esc(title)}</span><span class="t-nums" aria-hidden="true" data-col="r" data-align="end">${total ?? list.length}</span></div>` + list.map((x) => { items.push(x); return row(x, items.length - 1); }).join('') : '';
    const html = sec(S('app2.cmdk.section.alerts', 'Open gaps'), al.map((a) => ({ t: 'alert', a })), ({ a }, k) => `<div class="ck__it" id="ck-o${k}" data-ck="${k}" data-row role="option">${coin(a)}<span class="stack gap-12" data-col="n"><span class="row gap-12"><span class="t-name">${hi(name(a))}</span>${PX.dex(byKey()[a.key] || a)}${legs(a.long)}</span><span class="t-small">${esc(innerWidth < 768 ? nb(pct(alertNet(a)) + ' / h') + '\u00a0·\u00a0' + S('app.alerts.usd_h', '{usd_h} / h', { usd_h: usd(alertUsd(a)) }) : S('app2.cmdk.alert_line', 'gap {net}% / h · {usd_h} / h on {size} a leg', { net: pct(alertNet(a)).replace('%', ''), usd_h: usd(alertUsd(a)), size: sizeTxt() }).replace(/—%/g, '—').replace(/^\p{Ll}/u, (c) => c.toUpperCase()))}</span></span>${rl(S('app2.cmdk.key.open', 'Open'))}</div>`, alAll.length)
      + sec(S('app2.cmdk.section.pairs', 'Markets'), pr.map((p) => ({ t: 'pair', p })), ({ p }, k) => `<div class="ck__it" id="ck-o${k}" data-ck="${k}" data-row role="option">${coin(p)}<span class="stack gap-12" data-col="n"><span class="row gap-12"><span class="t-name">${hi(name(p))}</span>${PX.dex(p)}</span>${innerWidth < 768 ? (hasGap(p.net) ? legs(p.long) : '') : `<span class="t-small">${esc(S('app2.cmdk.pair_line', 'Hyperliquid {hl_rate}% / h · Lighter {lt_rate}% / h', { hl_rate: pct(p.hl.f).replace('%', ''), lt_rate: pct(p.lt.f).replace('%', '') }).replace(/—%/g, '—'))}</span>`}</span>${rl(S('app2.cmdk.key.open', 'Open'))}</div>`)
      + sec(S('app2.cmdk.section.pages', 'Pages'), pg.map((x) => ({ t: 'page', x })), ({ x }, k) => `<div class="ck__it" id="ck-o${k}" data-ck="${k}" data-row role="option">${x[0] === 'token' ? PX.tokenIcon() : `<span class="ck__pg">${ic(x[5])}</span>`}<span class="stack gap-12" data-col="n"><span class="t-name">${hi(S(x[1], x[2]))}</span><span class="t-small">${esc(x[0] === 'alerts' && !signedIn() ? S('app2.cmdk.page.alerts_public', 'Open public gaps') : S(x[3], x[4], { pairs: ST && ST.counts.pairs > 0 ? ST.counts.pairs : lastPairs || '' }))}</span></span>${rl(S('app2.cmdk.page_tag', 'Page'))}</div>`);
    CK.items = items;
    $('#ckN').textContent = S('a11y.cmdk.count', '{n} results', { n: items.length });
    $('#ckL').innerHTML = html || `<p class="ck__empty t-body c-2">${esc(S('app2.cmdk.empty', 'Nothing matches “{q}”.', { q: raw }))}</p>`;
    cmdkSel();
  }
  function cmdkSel() {
    let act = '';
    $$('.ck__it', CK.root).forEach((e) => { const on = +e.dataset.ck === CK.i; e.classList.toggle('sel', on); e.setAttribute('aria-selected', on); if (on) { act = e.id; e.scrollIntoView({ block: 'nearest' }); } });
    if (act) CK.q.setAttribute('aria-activedescendant', act); else CK.q.removeAttribute('aria-activedescendant');
  }
  function cmdkGo(it) {
    if (!it) return; cmdkClose(true);
    if (it.t === 'alert') { if (view !== 'alerts') go('alerts'); alWhich = 'open'; selId = it.a.id; pinKey = null; fillAlerts(false); showDetail(false); return; }
    if (it.t === 'pair') { location.href = pairUrl(it.p.key); return; }
    const x = it.x; if (x[6]) location.href = x[6]; else go(x[0]);
  }

  // one error block for a read that failed: what failed, the last good read, Retry (in the place of the rows — same height)
  function errBox(msg, at, what, busy) {
    const last = at ? S('state.error.last', 'Last data {ago}', { ago: PX.ago(at) }) : '';
    return `<div class="banner banner--dn" role="status"><div class="stack gap-4"><span class="t-body"${busy ? ' data-busy' : ''}>${esc(msg)}</span>${last ? `<span class="t-small">${esc(last)}</span>` : ''}</div><button class="btn btn--row" type="button" data-btn="row" data-retry="${what}"${busy ? ' disabled' : ''}>${esc(S('state.error.retry', 'Retry'))}</button></div>`;
  }
  function bindRetry(root) {
    $$('[data-retry]', root).forEach((b) => { if (b.dataset.b) return; b.dataset.b = 1; b.addEventListener('click', () => {
      b.disabled = true; const w = b.dataset.retry;
      (w === 'pos' ? loadPositions() : w === 'presets' ? retryPresets() : Promise.all([loadState(), loadAlerts()])).finally(() => { b.disabled = false; });
    }); });
  }
  function alertsDown() {
    const msg = WARM ? PX.startingTxt() : S('state.error.feed', "Live gaps aren't loading right now.");
    const cols = alCols();
    const inn = $('#alList'); if (inn && !AL) inn.innerHTML = `<tr><td data-col="m" colspan="${cols.length}">${errBox(msg, AL_AT, 'alerts')}</td></tr>`;
    bindRetry(document);
  }
  window.PXA = { stepsCard: () => '' };
  function offlineAlerts() { alertsDown(); setTimeout(loadAlerts, 10e3); }
  function alertNote(free) {
    const dn = PX.delayNote(ST); if (dn) return '';
    return free ? S('app.alerts.free_note', 'Free: crypto alerts come 5 min late, stocks and commodities 30 min late.')
      : alertsSrc === 'me' ? '' : S('app.alerts.public_note', '');
  }

  // ---- auto-close in this tab (Whale): carried over as is — off by default and per tab, acts only on the full live view ----------------
  const AUTO = { on: false, log: [], flips: {}, busy: {}, t: null, note: '' };
  const autoKey = () => 'px.auto.' + (WS.address || '');
  const ss = { get(k) { try { return sessionStorage.getItem(k); } catch { return null; } }, set(k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch { /* private */ } } };
  const autoAllowed = () => gate() === 'open' || tier() === 'whale';
  const AUTO_SETTLE_S = 30 * 60;               // u1-guard: auto-close closes both legs this long before an announced delist / settle time
  // the rules a preset gives auto-close, as this viewer may use them: with the gate on and a tier under Whale both are off (the presets
  // editor draws them locked and saves stop_on_flip off — savePreset's stopLocked), whatever a Whale-era preset still has stored
  const autoRules = (pr) => (autoAllowed() ? { stop: !!pr && pr.stop_on_flip !== false, hold_h: +(pr && pr.hold_h) || 0 } : { stop: false, hold_h: 0 });
  function autoLog(t, kind) { AUTO.log.unshift({ at: Date.now() / 1000, t, kind }); AUTO.log = AUTO.log.slice(0, 6); fillAuto(); }
  function autoSet(on) {
    AUTO.on = !!on && signedIn() && autoAllowed(); ss.set(autoKey(), AUTO.on ? '1' : null);
    clearInterval(AUTO.t); AUTO.t = null; AUTO.flips = {};
    if (AUTO.on && AUTO.broken !== false && !autoSelfTest()) AUTO.on = false; else if (AUTO.on) AUTO.broken = false;
    if (!AUTO.on) ss.set(autoKey(), null);
    if (AUTO.on) { AUTO.t = setInterval(autoTick, 30e3); autoTick(); }
    fillAuto();
  }
  function fillAuto() {
    const el = $('#auto'); if (!el) return;
    if (!signedIn()) { el.hidden = true; return; }
    el.hidden = false;
    const ar = autoRules(main() || {}), hh = ar.hold_h;
    const rules = [ar.stop ? S('app.positions.auto.stop', 'Closes both legs when the gap hits 0 or below') : null, hh ? S('app.positions.auto.time', 'Closes both legs after {h} h', { h: +hh.toFixed(2) }) : null,
      autoAllowed() ? S('app.positions.auto.settle_rule', 'Closes both legs {min} min before an exchange settles the market, while this tab is open', { min: AUTO_SETTLE_S / 60 }) : null].filter(Boolean);
    const log = AUTO.log.map((x) => `<li><span class="t-nums">${esc(PX.clock(x.at).replace(' UTC', ''))}</span><span class="t-small${x.kind === 'neg' ? ' c-dn' : ''}">${esc(x.t)}</span></li>`).join('');
    el.innerHTML = `<div class="auto__h"><div class="stack gap-8"><h2 class="t-h3 nw">${esc(S('app.positions.auto.toggle', 'Auto-close in this tab'))}</h2>${hb('whale')}</div>
        <button class="switch" type="button" data-btn="switch" role="switch" aria-checked="${AUTO.on}" data-auto ${autoAllowed() ? '' : 'disabled'} aria-label="${esc(S('app.positions.auto.toggle', 'Auto-close in this tab'))}"><span><i></i></span></button></div>
      <p class="t-body">${esc(AUTO.on ? S('app.positions.auto.on', 'Auto-close: on') : S('app.positions.auto.off', 'Auto-close: off'))}${rules.length ? ' · ' + esc(rules.join(' · ')) : ''}</p>
      ${autoAllowed() && dueTxt() ? `<p class="t-small">${esc(dueTxt())}</p>` : ''}
      <p class="t-small">${esc(AUTO.note || S('app.positions.auto.tab', ''))}</p>
      <ul class="auto__log" aria-live="polite">${log || `<li><span class="t-small">${esc(S('app.positions.auto.log_empty', ''))}</span></li>`}</ul>`;
    $('[data-auto]', el).addEventListener('click', () => (AUTO.on ? autoSet(false) : autoWarn()));
  }
  async function autoWarn() {
    if (!autoAllowed()) return;
    let ready = false; try { const k = await PXT.keys(WS.address); ready = !!(k && k.ready); } catch { ready = false; }
    if (!ready) { AUTO.note = W.dev ? S('app.errors.dev_wallet', '') : S('app.positions.auto.keys', ''); fillAuto(); return; }
    AUTO.note = '';
    const ar = autoRules(main() || {}), rules = [ar.stop ? S('app.positions.auto.stop', '') : null, ar.hold_h ? S('app.positions.auto.time', 'Closes both legs after {h} h', { h: +ar.hold_h.toFixed(2) }) : null].filter(Boolean);
    PXT.show(`<h2 class="t-h3">${esc(S('app.positions.auto.confirm_title', 'Turn on auto-close'))}</h2>`,
      `<p class="t-body">${esc(S('app.positions.auto.warn', ''))}</p>
      ${rules.length ? `<ul class="rsn">${rules.map((r) => `<li><span class="lidot">${dot('acc')}</span><span class="t-body">${esc(r)}</span></li>`).join('')}</ul>` : ''}
      <div class="acts"><button class="btn btn--secondary" type="button" data-btn="secondary" data-no>${esc(S('app.positions.auto.cancel', 'Cancel'))}</button><button class="btn btn--primary" type="button" data-btn="primary" data-go>${esc(S('app.positions.auto.confirm', 'Turn on'))}</button></div>`);
    $('#dlg [data-go]').addEventListener('click', () => { $('#dlg').close(); autoSet(true); autoLog(S('app.positions.auto.on', 'Auto-close: on')); });
    $('#dlg [data-no]').addEventListener('click', () => $('#dlg').close());
  }
  const dueTxt = () => { const now = PX.nowS(); const d = (AL || []).filter((a) => a.ended_at == null && a.hold_due_at && a.hold_due_at > now).map((a) => +a.hold_due_at).sort((x, y) => x - y)[0];
    return d ? S('app.positions.auto.due', 'Hold time ends {time}', { time: PX.clock(d) }) : ''; };
  const freshData = () => { const v = ST && ST.venues; if (!v || !(v.hl && v.hl.ok && v.lt && v.lt.ok) || v.hl.stale || v.lt.stale) return false;
    const a1 = PX.vAge(v.hl, fetchedAt), a2 = PX.vAge(v.lt, fetchedAt); return a1 != null && a2 != null && Math.max(a1, a2) < 120; };
  function holdDue(pos, pr) {
    const a = (AL || []).filter((x) => x.key === pos.key).sort((x, y) => y.fired_at - x.fired_at)[0];
    if (a && a.end_reason === 'hold') return +(a.hold_at || a.ended_at || a.hold_due_at) || PX.nowS();
    if (a && a.hold_due_at) return +a.hold_due_at;
    const hh = +(pr && pr.hold_h) || 0; if (!hh) return null;
    const t0 = (a && a.fired_at) || +pos.opened_at || null;
    return t0 ? t0 + hh * 3600 : null;
  }
  const num = (x) => (typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN);
  function autoGuard(st, pair, lastCycle) {
    if (!st || typeof st !== 'object') return 'state';
    if (st.view !== 'full') return 'view';
    if (st.data_ok !== true) return 'data';
    if (st.settle && st.settle.active) return 'settle';
    const v = st.venues; if (!v || !v.hl || !v.lt || v.hl.ok !== true || v.lt.ok !== true || v.hl.stale || v.lt.stale) return 'venues';
    const cy = num(st.cycle); if (!isFinite(cy) || (lastCycle != null && !(cy > lastCycle))) return 'cycle';
    if (pair === undefined) return null;
    if (!pair || typeof pair !== 'object' || pair.delayed || pair.stale !== false || pair.fresh !== true) return 'pair';
    if (!pair.hl || !pair.lt || !isFinite(num(pair.hl.f)) || !isFinite(num(pair.lt.f))) return 'rates';
    return null;
  }
  function autoSelfTest() {
    const ok = { view: 'full', data_ok: true, cycle: 10, settle: { active: false }, venues: { hl: { ok: true, stale: false }, lt: { ok: true, stale: false } } };
    const pr = { fresh: true, stale: false, hl: { f: 0.001 }, lt: { f: -0.002 } };
    const bad = [
      [{ ...ok, view: 'free' }, pr], [{ ...ok, view: undefined }, pr], [{ ...ok, data_ok: false }, pr], [{ ...ok, data_ok: undefined }, pr],
      [{ ...ok, settle: { active: true } }, pr], [{ ...ok, cycle: null }, pr], [{ ...ok, cycle: 9 }, pr, 9], [{ ...ok, venues: { hl: { ok: true }, lt: { ok: false } } }, pr],
      [ok, { ...pr, delayed: true }], [ok, { ...pr, stale: true }], [ok, { ...pr, fresh: undefined }], [ok, { ...pr, hl: { f: null } }],
      [ok, { ...pr, lt: { f: null } }], [ok, { ...pr, hl: { f: NaN } }], [ok, { ...pr, lt: { f: '' } }], [ok, { ...pr, hl: { f: 'x' } }], [ok, { ...pr, lt: {} }], [ok, null],
    ];
    const fails = bad.filter(([st, p, c]) => autoGuard(st, p, c) == null).length + (autoGuard(ok, pr, 9) == null ? 0 : 1);
    if (fails) { AUTO.broken = true; console.warn('auto-close guard self-check failed (' + fails + '); auto-close stays off'); }
    return !fails;
  }
  async function autoTick() {
    if (!AUTO.on) return;
    if (AUTO.broken) { autoSet(false); return; }
    if (!signedIn() || !autoAllowed()) { autoSet(false); return; }
    const waitFresh = () => { AUTO.note = S('app.positions.auto.wait', ''); fillAuto(); };
    let st; try { st = await PX.api('/api/state'); } catch { waitFresh(); return; }
    ST = st; fetchedAt = Date.now() / 1000;
    if (st && st.settle && st.settle.active) { AUTO.note = S('app.positions.auto.settle', ''); fillAuto(); return; }
    if (!freshData() || autoGuard(st, undefined, AUTO.cycle) != null) { waitFresh(); return; }
    AUTO.cycle = num(st.cycle);
    AUTO.note = '';
    let list; try { const r = await W.call('/api/me/positions'); list = Array.isArray(r) ? r : (r && r.positions) || []; } catch { return; }
    const P = byKey(), now = PX.nowS();
    for (const pos of list.filter(hedged)) {
      const pair = P[pos.key]; if (!pair || AUTO.busy[pos.key]) continue;
      if (autoGuard(st, pair) != null) { AUTO.flips[pos.key] = 0; continue; }
      const L = pos.hl.side === 'long' ? 'hl' : 'lt', Sx = L === 'hl' ? 'lt' : 'hl';
      const a = (AL || []).filter((x) => x.key === pos.key).sort((x, y) => y.fired_at - x.fired_at)[0];
      const pr = (a && PRESETS && PRESETS.find((x) => x.id === a.preset_id)) || main() || {}, ar = autoRules(pr);
      const dir = num(pair[Sx].f) - num(pair[L].f);
      let why = null;
      if (ar.stop && isFinite(dir) && dir <= 0) { AUTO.flips[pos.key] = (AUTO.flips[pos.key] || 0) + 1; if (AUTO.flips[pos.key] >= 2) why = S('app.positions.auto.why.flip', 'gap turned {net}% / h', { net: pct(dir).replace('%', '') }); }
      else AUTO.flips[pos.key] = 0;
      const due = autoAllowed() ? holdDue(pos, pr) : null; let isTime = false; if (!why && due && now >= due) { why = S('app.positions.auto.why.time', 'hold time is up'); isTime = true; }
      // u1-guard: a leg's venue settles within AUTO_SETTLE_S (announced time, engine settle.py): the same close as a manual Close both
      const sv = pair.settle; let isSettle = false;
      if (!why && sv && sv.at && sv.state !== 'settled' && now >= +sv.at - AUTO_SETTLE_S) { why = S('app.positions.auto.why.settle', '{venue} settles it {when}', { venue: PX.VN[sv.venue] || sv.venue, when: PX.settleWhen(sv.at) }); isSettle = true; }
      if (!why) continue;
      // the tier can change during this tick (the awaits above): a viewer no longer allowed never reaches a close
      if (!signedIn() || !autoAllowed()) { autoSet(false); return; }
      AUTO.busy[pos.key] = true;
      const name = PX.labelText(pair);
      autoLog(S('app.positions.auto.closing', 'Auto-close: closing both legs on {label}…', { label: name }) + ' · ' + why);
      const r = await PXT.autoClose({ ...pair, key: pos.key, long: L, sym: pos.sym || pair.sym, label: pos.label || pair.label, hl: { ...(pair.hl || {}), ...(pos.hl || {}) }, lt: { ...(pair.lt || {}), ...(pos.lt || {}) } });
      if (r && r.ok) autoLog(isSettle ? S('app.positions.auto.closed_settle', 'Auto-close closed both legs on {label} before {venue} settles it.', { label: name, venue: PX.VN[sv.venue] || sv.venue }) : isTime ? S('app.positions.auto.closed_time', 'Auto-close closed both legs on {label} after {h} h.', { label: name, h: +(+(pr.hold_h || 0)).toFixed(2) }) : S('app.positions.auto.closed_stop', 'Auto-close closed both legs on {label}: the gap flipped.', { label: name }), 'ok');
      else if (r && (r.code === 'other-tab' || r.code === 'busy')) { autoLog(S('app.oneclick.other_tab', '')); delete AUTO.busy[pos.key]; continue; }
      else autoLog(S('app.positions.auto.failed', "Auto-close couldn't close {label}: {reason}. Close it now.", { label: name, reason: ((r && r.text) || '').replace(/\.$/, '') })   /* the reason's own period: never «right now.. Close it now» */, 'neg');
      AUTO.flips[pos.key] = 0;
      setTimeout(() => { delete AUTO.busy[pos.key]; }, 5 * 60e3);
      loadPositions();
    }
  }

  // ---- positions: hedged pairs (result so far, paid hours, liquidation distance), other single legs ----------------------------------
  function result(p) {
    const P = byKey()[p.key] || {};
    const fh = p.hl && p.hl.funding_usd != null ? +p.hl.funding_usd : 0, fl = p.lt && p.lt.funding_usd != null ? +p.lt.funding_usd : 0;
    const drift = (p.hl ? +p.hl.upnl || 0 : 0) + (p.lt ? +p.lt.upnl || 0 : 0);
    const notional = +p.notional || Math.max(p.hl ? +p.hl.value || 0 : 0, p.lt ? +p.lt.value || 0 : 0);
    const fees = notional * (((P.hl && +P.hl.taker) || 0.045) + ((P.lt && +P.lt.taker) || 0)) / 100;
    return { fh, fl, drift, fees, notional, total: fh + fl + drift - fees };
  }
  const sign = (x) => (x > 0 ? '+' : '') + usd(x);
  const busyTxt = () => { const left = POS_ERR && POS_ERR.until ? Math.ceil((POS_ERR.until - Date.now()) / 1000) : (POS_ERR && POS_ERR.busy) || 30; return S('app.positions.busy', 'Too many reads from this browser. Next try in {s} s.', { s: Math.max(1, left) }); };
  setInterval(() => { const b = $('[data-busy]'); if (b && POS_ERR && POS_ERR.busy) { const t = busyTxt(); if (b.textContent !== t) b.textContent = t; } }, 1000);
  const empty = (h, b, act) => `<div class="panelx empty"><h2 class="t-h3">${esc(h)}</h2>${b ? `<p class="t-body c-2">${esc(b)}</p>` : ''}${act || ''}</div>`;
  function fillPositions() {
    const wrap = $('#poWrap'); if (!wrap) return;
    if (!signedIn()) { wrap.innerHTML = empty(S('app.empty.signed_out', 'Sign in to see your positions and presets.'), S('app.signin.why', ''), WS.status === 'unconfigured' ? '' : `<div class="acts"><button class="btn btn--primary" type="button" data-btn="primary" data-signin>${esc(S('app.signin.button', 'Sign in'))}</button></div>`); return; }
    // 768–1023: no Value column, so the market name keeps room for whole words next to the «Close both legs» column
    const hcols = narrow() ? [{ k: 'm', t: esc(S('app.positions.col.market', 'Market')) }, { k: 'r', t: esc(S('app.positions.result.title', 'Result so far')), a: 'end', w: 'w-fig' }]
      : [{ k: 'm', t: esc(S('app.positions.col.market', 'Market')) }, { k: 'n', t: esc(S('app.positions.col.net', 'Gap now')), a: 'end', w: 'w-fig' }, ...(desk() ? [{ k: 'v', t: esc(S('app.positions.col.value', 'Value')), a: 'end', w: 'w-pb' }] : []), { k: 'r', t: esc(S('app.positions.result.title', 'Result so far')), a: 'end', w: 'w-fig' }, { k: 'a', t: esc(S('app.positions.close_short', 'Close')), a: 'end', w: 'w-cb' }];
    const head = (n) => `<div class="boardp__h"><div class="tabs"><span class="tab" aria-selected="true">${esc(S('app.positions.pairs.title', 'Hedged pairs'))}${n != null ? ` <span class="t-nums">${n}</span>` : ''}</span></div></div>`;
    // loading: the shape of the most common answer (no hedged pairs yet: a heading line, a body of up to three lines, one button), so the block keeps its height
    if (!POS && !POS_ERR) { wrap.innerHTML = `<div class="panelx poempty" aria-busy="true"><span class="sr" role="status">${esc(S('app.empty.positions_loading', ''))}</span><h2 class="t-h3"><span class="sk sk--h" data-skeleton></span></h2><p class="t-body"><span class="sk sk--p" data-skeleton></span></p><div class="acts"><span class="sk sk--btn" data-skeleton></span></div></div>`; return; }
    const errCard = POS_ERR ? errBox(POS_ERR.busy ? busyTxt() : POS_ERR.venues.length ? posUnknownTxt()
      : S('state.error.positions', "Couldn't read your positions right now. Nothing changed on the exchanges."), POS_AT, 'pos', !!POS_ERR.busy) : '';
    if (!POS) { wrap.innerHTML = errCard; bindRetry(wrap); return; }
    // an incomplete answer: the rows without both legs are «unknown» and stay in Hedged pairs with no close button; no «Other positions»
    const hp = POS.filter(hedged), unk = POS_PART ? POS.filter((p) => !hedged(p)) : [], other = POS_PART ? [] : POS.filter((p) => !hedged(p));
    // u1-guard: every tier sees it (auto-close acts only for Whale / the open gate): a hedged pair whose leg is announced to delist / settle
    const stw = hp.map((p) => ({ ...(byKey()[p.key] || p.ref || {}), settle: p.settle || (byKey()[p.key] || {}).settle })).filter((m) => m.settle && m.settle.state !== 'settled')
      .map((m) => `<div class="banner" role="status"><span class="t-body">${esc(S('app.positions.settle_warn', '{event}. Close both legs before that: once one leg is settled, the other has no hedge. Auto-close works only while this tab is open.', { event: PX.settleTxt(m) }))}</span></div>`).join('');
    const rows = hp.map((p) => pairRow(p, hcols)).join('') + unk.map((p) => unkRow(p, hcols)).join('');
    const openRow = $('#poT tr.open'); const keep = openRow ? openRow.dataset.key : null;
    wrap.innerHTML = `${errCard}${stw}${hp.length || unk.length ? `<section class="boardp">${head(hp.length + unk.length)}<table class="tbl" data-table id="poT">${TH(hcols)}<tbody>${rows}</tbody></table></section>`
      : POS_ERR ? '' : empty(S('app.positions.pairs.empty', 'No open positions'), S('app.empty.positions', ''), `<div class="acts"><a class="btn btn--secondary" data-btn="secondary" href="/app" data-view="alerts">${esc(S('app.nav.alerts', 'Live gaps'))}</a></div>`).replace('class="panelx empty"', 'class="panelx empty poempty"')}
      ${other.length ? otherHtml(other) : ''}`;
    if (other.length) page('o', other, O_PAGE);
    bindRetry(wrap);
    $$('[data-close]', wrap).forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closeBoth(POS[+b.dataset.close]); }));
    $$('#poT tr[data-key]', wrap).forEach((r) => r.addEventListener('click', (e) => { if (e.target.closest('a,button')) return; togglePos(r); }));
    if (keep) { const r = $(`#poT tr[data-key="${CSS.escape(keep)}"]`); if (r) togglePos(r); }
    const mo = $('[data-more]', wrap); if (mo) mo.addEventListener('click', () => { poShown += 50; fillPositions(); });
  }
  function pairRow(p, cols) {
    const r = result(p), L = p.hl.side === 'long' ? 'hl' : 'lt', idx = POS.indexOf(p);
    const cell = {
      m: `<td data-col="m"><span class="mkt">${coin(p)}<span class="nm"><span class="row gap-8"><span class="t-name">${label(p)}</span>${dex(byKey()[p.key] || p)}</span>${legs(L)}</span></span></td>`,
      n: `<td data-col="n" class="r"><span class="fig"><span class="t-num ${p.net_now != null ? PX.gc((p.net_now / 100) * r.notional) : 'c-3'}">${p.net_now != null ? esc(usd((p.net_now / 100) * r.notional) + ' / h') : '—'}</span><span class="t-nums">${esc(nb(pct(p.net_now) + ' / h'))}</span></span></td>`,
      v: `<td data-col="v" class="r"><span class="t-num">${usd(r.notional)}</span></td>`,
      r: `<td data-col="r" class="r"><span class="fig"><span class="t-num ${PX.gc(r.total)}">${sign(r.total)}</span><span class="t-nums">${esc(sign(r.fh + r.fl))}</span></span></td>`,
      a: `<td data-col="a" class="r"><button class="btn btn--row" type="button" data-btn="row" data-close="${idx}">${esc(S('app.positions.close_both', 'Close both legs'))}</button></td>`,
    };
    return `<tr class="is-link" data-key="${esc(p.key)}" data-idx="${idx}" tabindex="0" aria-expanded="false">${cols.map((c) => cell[c.k]).join('')}</tr>`;
  }
  function posUnknownTxt() {
    const v = (POS_PART || []).filter((x) => x === 'hl' || x === 'lt');
    if (!v.length) return S('state.error.positions', "Couldn't read your positions right now. Nothing changed on the exchanges.");
    return S('app.positions.unknown', "{venue} didn't answer — positions unknown. Don't close one leg; try again in a moment.", { venue: v.length > 1 ? S('app.positions.unknown_both', 'Hyperliquid and Lighter') : VN[v[0]] });
  }
  function unkRow(p, cols) {
    const g = p.hl || p.lt || {}, val = (+(p.hl && p.hl.value) || 0) + (+(p.lt && p.lt.value) || 0);
    const cell = {
      m: `<td data-col="m"><span class="mkt">${coin(p)}<span class="nm"><span class="row gap-8"><span class="t-name">${label(p)}</span>${dex(byKey()[p.key] || p)}</span><span class="row gap-8">${g.side ? tag(g.side) : ''}<span class="dotline t-small">${dot('off')}<span>${esc(S('app.positions.unknown_row', 'Status unknown'))}</span></span></span></span></span></td>`,
      n: `<td data-col="n" class="r"><span class="t-num c-3">—</span></td>`,
      v: `<td data-col="v" class="r"><span class="t-num">${val ? usd(val) : '—'}</span></td>`,
      r: `<td data-col="r" class="r"><span class="t-num c-3">—</span></td>`,
      a: `<td data-col="a" class="r"><span class="t-num c-3">—</span></td>`,
    };
    return `<tr data-unk="1">${cols.map((c) => cell[c.k]).join('')}</tr>`;
  }
  // a row opens «Result so far» and «Paid hours» under it (an expansion row; the table's columns stay fixed)
  function togglePos(r) {
    const nx = r.nextElementSibling; const open = nx && nx.classList.contains('xrow');
    $$('#poT tr.xrow').forEach((x) => x.remove()); $$('#poT tr.open').forEach((x) => { x.classList.remove('open'); x.setAttribute('aria-expanded', 'false'); });
    if (open) return;
    const p = POS[+r.dataset.idx]; if (!p) return;
    const res = result(p), L = p.hl.side === 'long' ? 'hl' : 'lt', Sx = PX.other(L);
    // a liquidation price keeps its integer zeros ($41,000, never «$41»); 5 significant digits, trailing zeros trimmed only after the point
    const liqFmt = (x) => { x = +x; if (!isFinite(x)) return '—'; if (Math.abs(x) >= 1000) return x.toLocaleString('en-US', { maximumFractionDigits: 2 });
      let t = x.toPrecision(5); if (/e/i.test(t)) t = String(x); return t.includes('.') ? t.replace(/0+$/, '').replace(/\.$/, '') : t; };
    const lvA = lqLevels(), lvLo = Math.min(...lvA), lvHi = Math.max(...lvA);   // red under the lowest alert level, amber under the highest (default 5 / 10)
    const legLine = (v) => { const g = p[v], d = g.liq_dist_pct; const dc = d != null && isFinite(+d) ? (Math.abs(+d) <= lvLo ? ' c-dn' : Math.abs(+d) <= lvHi ? ' c-warn' : '') : ''; return `<div class="legline"><div class="row">${tag(g.side)}${PX.vname(v)}</div><span class="t-small${dc}">${g.liq ? esc(S('app.positions.liq_line', 'Liquidation price {price} · {pct}% away', { price: '$' + liqFmt(g.liq), pct: d != null ? Math.abs(+d).toFixed(1) : '—' })) : '—'}</span></div>`; };
    // the server sends the market's last 24 settled hours (engine/positions.py: a 24 h window, not «since open»): the summary sums that
    // window, capped at 24, and says so — «Last {n} h», never «All 24 h» over a pair held longer (the label = what is summed)
    const hrsAll = (p.hours_est || []).slice(-24).reverse(), hrsEst = hrsAll.slice(0, 6), hrsTot = hrsAll.reduce((t, h) => t + (+h.usd || 0), 0);
    const tr = document.createElement('tr'); tr.className = 'xrow';
    tr.innerHTML = `<td colspan="${r.children.length}"><div class="pexp">
      <div class="stack gap-16"><h3 class="t-h3">${esc(S('app.positions.result.title', 'Result so far'))}</h3><dl class="kv">
        <dt class="t-body">${esc(S('app.positions.result.funding_hl', 'Funding on Hyperliquid'))}</dt><dd class="t-num">${sign(res.fh)}</dd>
        <dt class="t-body">${esc(S('app.positions.result.funding_lt', 'Funding on Lighter'))}</dt><dd class="t-num">${sign(res.fl)}</dd>
        <dt class="t-body">${esc(S('app.positions.result.fees', 'Fees'))}</dt><dd class="t-num">${sign(-res.fees)}</dd>
        <dt class="t-body">${esc(S('app.positions.result.drift', 'Price drift'))}</dt><dd class="t-num">${sign(res.drift)}</dd></dl>${legLine(L)}${legLine(Sx)}</div>
      <div class="stack gap-16"><h3 class="t-h3">${esc(S('app.positions.hours.title', 'Paid hours'))}</h3><p class="t-small">${esc(S('app.positions.hours.est', ''))}</p>
        <dl class="kv">${hrsEst.length ? hrsEst.map((h) => `<dt class="t-body">${esc(S('app.positions.hours.row', '{time} UTC', { time: PX.clock(h.ts).replace(' UTC', '') }))}</dt><dd class="t-num${h.usd < 0 ? ' c-dn' : ''}">${sign(+h.usd)}</dd>`).join('') + (hrsAll.length > hrsEst.length ? `<dt class="t-body pexp__tot">${esc(S('app.positions.hours.last', 'Last {n} h', { n: hrsAll.length }))}</dt><dd class="t-num pexp__tot${hrsTot < 0 ? ' c-dn' : ''}">${sign(hrsTot)}</dd>` : '') : `<dt class="t-small">${esc(S('app.empty.history', ''))}</dt><dd></dd>`}</dl></div>
        ${r.querySelector('[data-close]') ? '' : `<div class="pexp__act"><button class="btn btn--secondary btn--block" type="button" data-btn="secondary" data-xclose="${r.dataset.idx}">${esc(S('app.positions.close_both', 'Close both legs'))}</button></div>`}</div></td>`;
    r.after(tr); r.classList.add('open'); r.setAttribute('aria-expanded', 'true');
    const xb = $('[data-xclose]', tr); if (xb) xb.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closeBoth(POS[+xb.dataset.xclose]); });
  }
  function otherHtml(other) {
    const cols = narrow() ? [{ k: 'm', t: esc(S('app.positions.col.market', 'Market')) }, { k: 'a', t: esc(S('app.positions.close_short', 'Close')), a: 'end', w: 'w-act' }]
      : [{ k: 'm', t: esc(S('app.positions.col.market', 'Market')) }, { k: 'v', t: esc(S('app.positions.col.value', 'Value')), a: 'end', w: 'w-pb' }, { k: 'f', t: esc(S('app.positions.col.funding', 'Funding since open')), a: 'end', w: 'w-fig' }, { k: 'a', t: esc(S('app.positions.close_short', 'Close')), a: 'end', w: 'w-act' }];
    const row = (p) => { const one = p.hl ? 'hl' : 'lt', g = p[one], idx = POS.indexOf(p);
      // u1-guard: the other leg was settled by its venue -> «One leg left» and «Close the other leg» (one-click with the server's ref of the pair)
      const left = !!(p.settle && p.settle.state === 'settled' && p.settle.venue !== one && refOk(p.ref));
      const full = esc(left ? S('app.positions.close_left', 'Close the other leg') : S('app.positions.close_' + one, one === 'hl' ? 'Close on Hyperliquid' : 'Close on Lighter')), inner = `${venue(one, 1)}<span>${esc(S('app.positions.close_short', 'Close'))}</span>`;
      const act = p.key && (byKey()[p.key] || left) ? `<button class="btn btn--row" type="button" data-btn="row" data-close="${idx}" aria-label="${full}" title="${full}">${inner}</button>`
        : `<a class="btn btn--row" data-btn="row" href="${tradeUrl(one, p)}" target="_blank" rel="noopener" aria-label="${full}" title="${full}">${inner}</a>`;
      const cell = { m: `<td data-col="m"><span class="mkt">${coin(p)}<span class="nm"><span class="row gap-8"><span class="t-name">${label(p)}</span>${dex((p.key && byKey()[p.key]) || p)}</span><span class="row gap-8">${tag(g.side)}<span class="dotline t-small">${dot(left ? 'dn' : 'warn')}<span>${esc(left ? S('app.positions.leg_left', 'One leg left') : S('app.positions.single', 'Not hedged'))}</span></span></span></span></span></td>`,
        v: `<td data-col="v" class="r"><span class="fig"><span class="t-num">${usd(+g.value || 0)}</span><span class="t-nums${(+g.upnl || 0) < 0 ? ' c-dn' : ''}">${sign(+g.upnl || 0)}</span></span></td>`,
        f: `<td data-col="f" class="r"><span class="t-num">${g.funding_usd != null ? sign(+g.funding_usd) : '—'}</span></td>`, a: `<td data-col="a" class="r">${act}</td>` };
      return `<tr>${cols.map((c) => cell[c.k]).join('')}</tr>`; };
    return `<section class="boardp"><div class="boardp__h"><div class="tabs"><span class="tab" aria-selected="true">${esc(S('app.positions.other.title', 'Other positions on these accounts · {n}', { n: '' }).replace(/[\s·]+$/, ''))} <span class="t-nums">${other.length}</span></span></div></div>
      <div class="boardp__f" style="box-shadow:none"><span class="t-small">${esc(S('app.positions.other.note', ''))}</span></div><div class="board${other.length > O_PAGE ? ' board--o' : ''}"><table class="tbl tbl--fixed" data-table>${TH(cols)}<tbody>${page('o', other, O_PAGE).map(row).join('')}</tbody></table></div>
      ${other.length > O_PAGE ? `<div class="boardp__f"><span></span>${pagerHtml('o')}</div>` : ''}</section>`;
  }

  // ---- presets: tabs of presets, the editor (every field a labelled group), save / make main / delete -------------------------------
  function defaultPreset() {
    const R = (ST && ST.rules) || {};
    // signed out the editor shows the public alerts' size ($10,000 a leg), the size the page head and Live gaps use for guests
    return { id: null, name: S('app.presets.default_name', 'My preset'), main: true, size_usd: signedIn() ? 1000 : PX.PUB, leverage: 2, threshold: { kind: 'pct', value: R.fire_net ?? 0.005 }, max_payback_h: R.max_payback_h ?? 12, stop_on_flip: true, hold_h: 0, classes: ['crypto', 'stock', 'commodity', 'fx'], coins: [] };
  }
  function fillPresets() {
    const el = $('#prBody'); if (!el) return;
    if (signedIn() && PR_ERR) { el.innerHTML = `<div class="banner banner--dn" role="status"><span class="t-body">${esc(S('app.presets.load_error', "Couldn't load your presets. Nothing was changed."))}</span><button class="btn btn--row" type="button" data-btn="row" data-retry="presets">${esc(S('state.error.retry', 'Retry'))}</button></div>`; bindRetry(el); return; }
    if (signedIn() && PRESETS == null) { el.innerHTML = `<div class="editor"><span class="sk sk--fig" data-skeleton></span><span class="sk" data-skeleton></span><span class="sk" data-skeleton></span><p class="t-small">${esc(S('app.empty.loading', ''))}</p></div>`; return; }
    const list = signedIn() ? PRESETS : [];
    if (!ED) {
      const cur = list.find((p) => p.id === sel) || main();
      ED = cur ? JSON.parse(JSON.stringify(cur)) : defaultPreset();
      if (!ED.threshold) ED.threshold = { kind: 'pct', value: 0.005 };
      sel = ED.id;
    }
    const n = list.length, max = (ME && ME.limits && ME.limits.presets) || 10;
    const newTier = n >= 5 ? 'whale' : n >= 1 ? 'holder' : null;
    const tabs = (list.length ? list : [ED]).map((p) => `<button class="tab" type="button" data-btn="tab" aria-selected="${p.id === ED.id}" data-sel="${esc(p.id ?? '')}">${p.main ? `<span class="lidot" title="${esc(S('app.presets.main', 'Main'))}">${dot('acc')}</span>` : ''}${esc(p.name || S('app.presets.default_name', 'My preset'))}${p.main && String(p.name || '').trim().toLowerCase() !== String(S('app.presets.main', 'Main')).toLowerCase() ? `<span class="t-label">${esc(S('app.presets.main', 'Main'))}</span>` : ''}</button>`).join('')
      + (ED.id == null && list.length ? `<button class="tab" type="button" data-btn="tab" aria-selected="true" data-draft>${esc(ED.name || S('app.presets.draft', 'New preset'))}</button>` : '')
      + (ED.id == null && list.length ? '' : `<button class="tab" type="button" data-btn="tab" data-new ${signedIn() && n >= max ? 'disabled' : ''}>${esc(S('app.presets.new', '+ New'))}${newTier && gate() !== 'open' ? hb(newTier) : ''}</button>`);
    const th = ED.threshold, sz = +ED.size_usd || 1000;
    const thHelp = th.kind === 'usd' ? S('app.presets.threshold.help_pct', '= {pct}% / h on {size}', { pct: ((th.value / sz) * 100).toFixed(4), size: money(sz) })
      : S('app.presets.threshold.help', '= {usd_h} / h on {size}', { usd_h: usd((th.value / 100) * sz), size: money(sz) });
    const lev = [1, 2, 3, 5].map((x) => `<button type="button" data-btn="seg" role="radio" id="lev-${x}" aria-labelledby="prl-lev lev-${x}" aria-checked="${+ED.leverage === x}" tabindex="${+ED.leverage === x ? 0 : -1}" data-lev="${x}">${x}×</button>`).join('');
    const chips = CLASSES.map(([k, id, fb]) => { const on = (ED.classes || []).includes(k); return `<button class="chip chip--pick" type="button" data-btn="chip" data-cls="${k}" aria-pressed="${on}"><span class="chip__ck">${on ? ic('check') : ''}</span>${esc(S(id, fb))}</button>`; }).join('');
    const lev0 = +ED.leverage || 2, margin = money(Math.round(sz / lev0));
    const thUsd = th.kind === 'usd' ? +th.value : (th.value / 100) * sz;
    const matchN = ST ? prMatch(ED).length : null;
    const ownGate = gate() !== 'open' && tier() === 'free', holdGate = gate() !== 'open' && tier() !== 'whale';
    const offK = (k) => (ownGate && (k === 'th' || k === 'max_payback_h')) || (holdGate && k === 'hold_h');
    const field = (k, lb, val, help, unit, ext = '') => `<div class="grp" data-prox-group><label class="glabel" for="pr-${k}" id="prl-${k}" data-prox="label">${esc(lb)}</label>
      <span class="field${offK(k) ? ' field--off' : ''}" data-prox="control"><input class="num" type="text" inputmode="decimal" autocomplete="off" id="pr-${k}" data-k="${k}" value="${esc(val)}" aria-describedby="prh-${k} pre-${k}"${offK(k) ? ' disabled' : ''}>${unit ? `<span class="unit">${unit}</span>` : ''}${ext}</span>
      ${help ? `<span class="hint" id="prh-${k}" data-prox="hint">${esc(help)}</span>` : ''}<span class="hint hint--err" id="pre-${k}" data-prox="hint" hidden></span></div>`;
    ED._bad = {};
    el.innerHTML = `<div class="ptabs" role="group" aria-label="${esc(S('a11y.presets.tabs', 'Your presets'))}">${tabs}</div>
      <div class="editor">
        <div class="erow">
          <div class="grp" data-prox-group><label class="glabel" for="pr-name" data-prox="label">${esc(S('app.presets.name.label', 'Name'))}</label><span class="field" data-prox="control"><input type="text" maxlength="24" data-k="name" id="pr-name" value="${esc(ED.name || '')}" placeholder="${esc(S('app.presets.name.placeholder', ''))}"></span></div>
          ${field('size_usd', S('app.presets.size.label', 'Size per leg'), fmtIn('size_usd', sz), S('app.presets.size.help', ''), '')}
        </div>
        <div class="stack gap-16"><span class="t-ui" id="prl-lev">${esc(S('app.presets.leverage.label', 'Leverage'))}</span><span class="seg" role="radiogroup" aria-labelledby="prl-lev" style="align-self:flex-start">${lev}</span><p class="t-small">${esc(S('app.presets.leg_explain', '', { size: money(sz), margin, lev: lev0 }))}</p></div>
        <div class="erow">
          <div class="stack gap-16">${field('th', S('app.presets.threshold.label', 'Alert me when the gap is at least'), fmtIn('th', th.value), thHelp, esc(th.kind === 'usd' ? S('app.presets.threshold.unit_usd', '$ / h') : S('app.presets.threshold.unit_pct', '% / h')))}<button class="btn btn--row" type="button" data-btn="row" data-unit style="align-self:flex-start"${ownGate ? ' disabled' : ''}>${esc(th.kind === 'usd' ? S('app.presets.threshold.switch_pct', 'Set in % / h') : S('app.presets.threshold.switch_usd', 'Set in $ / h'))}</button></div>
          ${field('max_payback_h', S('app.presets.payback.label', 'Max hours to cover fees'), fmtIn('max_payback_h', ED.max_payback_h), S('app.presets.payback.help', ''), esc(S('app.presets.unit_h', 'h')))}
        </div>
        ${ownGate ? `<p class="t-small row gap-12">${PX.badge('holder')}<span>${esc(S('app.presets.threshold.gate', ''))}</span></p>` : ''}
        <div class="tgl-row"><div class="stack gap-8"><span class="t-ui tgl__t">${esc(S('app.presets.stop.label', 'Stop when the gap flips'))}<span class="tgl__b">${hb('whale')}</span></span><span class="t-small">${esc(S('app.presets.stop.help', ''))}</span></div><button class="switch" type="button" data-btn="switch" role="switch" aria-checked="${!holdGate && !!ED.stop_on_flip}" data-stop${holdGate ? ' disabled' : ''} aria-label="${esc(S('app.presets.stop.label', 'Stop when the gap flips'))}"><span><i></i></span></button></div>
        ${field('hold_h', S('app.presets.hold.label', 'Hold time'), fmtIn('hold_h', ED.hold_h), S('app.presets.hold.help', ''), esc(S('app.presets.unit_h', 'h')))}
        ${holdGate ? `<p class="t-small row gap-12">${PX.badge('whale')}<span>${esc(S('app.presets.hold.gate', 'Hold time is a Whale feature: $200 of $HYDUO.'))}</span></p>` : ''}
        <div class="stack gap-16"><span class="t-ui">${esc(S('app.presets.coins.label', 'Markets'))}</span><span class="t-small">${esc(S('app.presets.coins.help', ''))}</span><div class="chips" role="group" aria-label="${esc(S('a11y.presets.markets', 'Markets in this preset'))}">${chips}</div>${(ED.classes || []).length ? '' : `<span class="hint hint--err" role="alert">${esc(S('app.presets.invalid.classes', 'Markets: pick at least one class.'))}</span>`}${matchN != null ? `<span class="t-small">${esc(S('app.presets.match', '{n} markets match now', { n: matchN }))}</span>` : ''}</div>
      </div>
      <div class="efoot${signedIn() ? '' : ' efoot--out'}">${signedIn() ? full2(n, max) : `<span class="t-small efoot__msg">${esc(WS.status === 'unconfigured' ? S('app.signin.unconfigured', '') : S('app.presets.signin_to_save', ''))}</span>`}<span class="efoot__sp"></span>
        ${signedIn() && ED.id && n > 1 ? `<button class="btn btn--bare" type="button" data-btn="bare" data-del>${esc(S('app.presets.delete', 'Delete preset'))}</button>` : ''}
        ${signedIn() && ED.id && !ED.main ? `<button class="btn btn--secondary" type="button" data-btn="secondary" data-main>${esc(S('app.presets.make_main', 'Make main'))}</button>` : ''}
        ${signedIn() ? `<button class="btn btn--primary" type="button" data-btn="primary" data-save>${esc(S('app.presets.save', 'Save preset'))}</button>` : WS.status === 'unconfigured' ? '' : `<button class="btn btn--primary" type="button" data-btn="primary" data-signin>${esc(S('app.signin.button', 'Sign in'))}</button>`}</div>
      <div class="boardp__f" id="prMsgRow" hidden><span class="t-small" id="prMsg" role="status">${esc('')}</span></div>`;
    bindPresets(el);
    const pt = $('.ptabs', el); if (pt) { const f = () => moreHint(pt); pt.addEventListener('scroll', f, { passive: true }); f(); }
    const sv1 = $('[data-save]', el); if (sv1) sv1.disabled = !(ED.classes || []).length;
    fillPrLive();
  }
  const full2 = (n, max) => (signedIn() ? `<span class="t-small">${esc(S('app.presets.count', '{n} of {max} presets', { n, max }))}${gate() === 'open' ? '' : ' · ' + esc(S('app.presets.limit_note', ''))}</span>` : '');
  const parseNum = (v) => { let t = String(v ?? '').trim().replace(/^\$/, ''); t = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t) ? t.replace(/,/g, '') : t.replace(',', '.'); return /^\d+(\.\d+)?$|^\.\d+$/.test(t) ? +t : NaN; };
  // the same bounds the server keeps (presets.clean): a value outside them is an error here, never a silent change there
  const valid = (k, n) => isFinite(n) && (k === 'size_usd' ? n >= 10 && n <= 1e6 : k === 'max_payback_h' ? n >= 0.5 && n <= 168 : k === 'hold_h' ? n >= 0 && n <= 720
    : k === 'th' ? (ED && ED.threshold && ED.threshold.kind === 'usd' ? n >= 0.001 && n <= 1e5 : n >= 0.0001 && n <= 5) : n >= 0);
  const fmtIn = (k, v) => { v = +v || 0; return k === 'size_usd' ? '$' + Math.round(v).toLocaleString('en-US') : k === 'th' ? (ED.threshold.kind === 'usd' ? v.toFixed(2) : v.toFixed(4)) : String(+v.toFixed(2)); };
  const badText = (k) => S('app.presets.invalid.' + k, S('app.presets.invalid.default', 'Enter a number, like 0.005.'));
  function bindPresets(el) {
    const touch = () => { ED._touched = true; };
    $$('input[data-k]', el).forEach((i) => i.addEventListener('input', () => {
      touch(); const k = i.dataset.k, v = i.value;
      if (k === 'name') { ED.name = v; if (v.trim()) { i.closest('.field').classList.remove('field--err'); i.removeAttribute('aria-invalid'); if ($('#prMsg') && $('#prMsg').classList.contains('c-dn')) prMsg(''); }
        const dt = $('#prBody [data-draft]'); if (dt) dt.textContent = v.trim() || S('app.presets.draft', 'New preset'); return; }
      const n = parseNum(v), bad = !valid(k, n);
      i.closest('.field').classList.toggle('field--err', bad); if (bad) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid');
      ED._bad = ED._bad || {}; if (bad) ED._bad[k] = true; else delete ED._bad[k];
      if (!bad) { if (k === 'th') ED.threshold.value = n; else ED[k] = n; }
      const fe = $('#pre-' + k); if (fe) { fe.textContent = bad ? badText(k) : ''; fe.hidden = !bad; }
      const sv0 = $('#prBody [data-save]'); if (sv0) sv0.disabled = !!Object.keys(ED._bad).length || !(ED.classes || []).length;
      if (k === 'th') { const h = $('#prh-th'); if (h) h.hidden = bad; }
      if (!bad && (k === 'th' || k === 'size_usd')) { const th = ED.threshold, sz = +ED.size_usd || 1000; const h = $('#prh-th'); if (h) h.textContent = th.kind === 'usd' ? S('app.presets.threshold.help_pct', '= {pct}% / h on {size}', { pct: ((th.value / sz) * 100).toFixed(4), size: money(sz) }) : S('app.presets.threshold.help', '= {usd_h} / h on {size}', { usd_h: usd((th.value / 100) * sz), size: money(sz) }); }
      fillPrLive();
    }));
    $$('[data-lev]', el).forEach((b) => b.addEventListener('click', () => { touch(); ED.leverage = +b.dataset.lev; fillPresets(); const nb2 = $('#prBody [data-lev="' + ED.leverage + '"]'); if (nb2) nb2.focus(); }));
    const segEl = $('.seg[role=radiogroup]', el); if (segEl) segEl.addEventListener('keydown', (e) => {
      const ks = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }; if (!(e.key in ks)) return; e.preventDefault();
      const L4 = [1, 2, 3, 5], i = Math.max(0, L4.indexOf(+ED.leverage)); touch(); ED.leverage = L4[(i + ks[e.key] + 4) % 4]; fillPresets(); const nb2 = $('#prBody [data-lev="' + ED.leverage + '"]'); if (nb2) nb2.focus(); });
    $$('[data-cls]', el).forEach((b) => b.addEventListener('click', () => { touch(); const c = b.dataset.cls; const s = new Set(ED.classes || []); s.has(c) ? s.delete(c) : s.add(c); ED.classes = CLASSES.map(([k]) => k).filter((k) => s.has(k)); fillPresets(); }));
    const st = $('[data-stop]', el); if (st) st.addEventListener('click', () => { touch(); ED.stop_on_flip = !ED.stop_on_flip; st.setAttribute('aria-checked', String(ED.stop_on_flip)); });
    const un = $('[data-unit]', el); if (un) un.addEventListener('click', () => {
      touch(); const sz = +ED.size_usd || 1000, th = ED.threshold;
      if (th.kind === 'usd') { th.kind = 'pct'; th.value = +((th.value / sz) * 100).toFixed(6); } else { th.kind = 'usd'; th.value = +((th.value / 100) * sz).toFixed(4); }
      fillPresets();
    });
    $$('[data-sel]', el).forEach((b) => b.addEventListener('click', () => { if (!signedIn()) return; sel = b.dataset.sel || null; ED = null; fillPresets(); }));
    const nw = $('[data-new]', el); if (nw) nw.addEventListener('click', () => { if (!signedIn()) { signIn(); return; } ED = { ...defaultPreset(), main: false, name: '' }; sel = null; fillPresets(); });
    const sv = $('[data-save]', el); if (sv) sv.addEventListener('click', savePreset);
    const mn = $('[data-main]', el); if (mn) mn.addEventListener('click', async () => { try { await W.call('/api/me/presets/' + encodeURIComponent(ED.id) + '/main', { method: 'POST' }); await reloadPresets(ED.id); } catch (e) { prMsg(errText(e), true); } });
    const dl = $('[data-del]', el); if (dl) dl.addEventListener('click', () => {
      PXT.show(`<h2 class="t-h3">${esc(S('app.presets.delete', 'Delete preset'))}</h2>`, `<p class="t-body">${esc(S('app.presets.delete_confirm', "Delete {name}? This can't be undone.", { name: ED.name || '' }))}</p>
        <div class="acts"><button class="btn btn--secondary" type="button" data-btn="secondary" data-no>${esc(S('app.positions.auto.cancel', 'Cancel'))}</button><button class="btn btn--danger" type="button" data-btn="danger" data-go>${esc(S('app.presets.delete', 'Delete preset'))}</button></div>`);
      $('#dlg [data-no]').addEventListener('click', () => $('#dlg').close());
      $('#dlg [data-go]').addEventListener('click', async () => { $('#dlg').close(); try { await W.call('/api/me/presets/' + encodeURIComponent(ED.id), { method: 'DELETE' }); await reloadPresets(null); } catch (e) { prMsg(errText(e), true); } });
    });
  }
  async function savePreset() {
    if (ED._bad && Object.keys(ED._bad).length) { prMsg(badText(Object.keys(ED._bad)[0]), true); return; }
    if (!(ED.classes || []).length) { prMsg(S('app.presets.invalid.classes', 'Markets: pick at least one class.'), true); return; }
    // a preset needs a name: the field says so (no silent «My preset»)
    const nmI = $('#pr-name'); if (!(ED.name || '').trim()) { if (nmI) { nmI.closest('.field').classList.add('field--err'); nmI.setAttribute('aria-invalid', 'true'); nmI.focus(); } prMsg(S('app.presets.invalid.name', 'Name: required.'), true); return; }
    if (nmI) { nmI.closest('.field').classList.remove('field--err'); nmI.removeAttribute('aria-invalid'); }
    // the auto-close switch locked by tier (gate on, not Whale) is drawn off: the save sends off too (never a hidden true, nor a Whale-era
    // stored true kept by a downgraded user editing other fields)
    const stopLocked = gate() !== 'open' && tier() !== 'whale';
    const body = { name: (ED.name || '').trim() || S('app.presets.default_name', 'My preset'), size_usd: +ED.size_usd, leverage: +ED.leverage, threshold: { kind: ED.threshold.kind, value: +ED.threshold.value },
      max_payback_h: +ED.max_payback_h, stop_on_flip: stopLocked ? false : !!ED.stop_on_flip, hold_h: +ED.hold_h || 0, classes: ED.classes || [], coins: ED.coins || [] };
    try {
      const r = ED.id ? await W.call('/api/me/presets/' + encodeURIComponent(ED.id), { method: 'PUT', body }) : await W.call('/api/me/presets', { method: 'POST', body });
      await reloadPresets((r && r.id) || ED.id);
      // the server keeps every value inside its bounds and may change the name: say what it saved (never a silent change)
      const sv = PRESETS && PRESETS.find((x) => x.id === ((r && r.id) || sel)); const ch = [];
      if (sv) {
        const df = (a, b) => Math.abs(+a - +b) > 1e-9;
        if (sv.name != null && sv.name !== body.name) ch.push(S('app.presets.name.label', 'Name') + ': ' + sv.name);
        if (df(sv.size_usd, body.size_usd)) ch.push(S('app.presets.size.label', 'Size per leg') + ': ' + money(+sv.size_usd));
        if (sv.threshold && df(sv.threshold.value, body.threshold.value)) ch.push(S('app.presets.threshold.label', 'Alert level') + ': ' + (sv.threshold.kind === 'usd' ? '$' + (+sv.threshold.value).toFixed(2) + ' / h' : (+sv.threshold.value).toFixed(4) + '% / h'));
        if (df(sv.max_payback_h, body.max_payback_h)) ch.push(S('app.presets.payback.label', 'Max hours to cover fees') + ': ' + (+sv.max_payback_h) + ' h');
        if (df(sv.hold_h || 0, body.hold_h)) ch.push(S('app.presets.hold.label', 'Hold time') + ': ' + (+sv.hold_h || 0) + ' h');
      }
      prMsg(ch.length ? S('app.presets.saved', 'Saved') + ' · ' + ch.join(' · ') : S('app.presets.saved', 'Saved'), false, true);
    } catch (e) { prMsg(errText(e), true); }
  }
  async function retryPresets() {
    try { const p = await W.call('/api/me/presets'); PRESETS = Array.isArray(p) ? p : (p && p.presets) || []; PR_ERR = false; } catch { PR_ERR = true; }
    sel = main() ? main().id : null; ED = null; fillPresets(); renderSide(); renderTop(); fillAlerts(false);
  }
  async function reloadPresets(keep) {
    try { const p = await W.call('/api/me/presets'); PRESETS = Array.isArray(p) ? p : (p && p.presets) || []; } catch { /* keep the old list */ }
    sel = keep && PRESETS.some((p) => p.id === keep) ? keep : main() ? main().id : null; ED = null;
    fillPresets(); renderSide(); renderTop(); fillAlerts(false);
  }
  function prMsg(t, err, ok) {
    const m = $('#prMsg'); if (!m) return;
    const row = $('#prMsgRow'); if (row) row.hidden = !t;
    m.textContent = t; m.className = 't-small' + (err ? ' c-dn' : ok ? ' c-up' : '');
    m.setAttribute('role', err ? 'alert' : 'status');
    if (ok) PX.say(S('a11y.presets.saved', 'Preset saved'));
  }
  function errText(e) {
    if (e && e.status === 403 && e.body && e.body.error === 'tier') return S('app.errors.tier_feature', 'This needs {tier}. See tiers.', { tier: PX.TIER_NAME[e.body.need] || 'Holder' });
    if (e && e.status === 401) return W.dev ? S('app.errors.dev_session', '') : S('app.errors.session', '');
    if (e && (e.status === 404 || e.status === 501 || e.status === 503)) return S('app.errors.soon', '');
    return S('app.errors.generic', 'Something went wrong. Try again.');
  }

  // ---- telegram: connect → open the bot → linked; a preview of an alert; Holder gate; the bot unavailable = a warn line, Connect off ---
  let tgLink = null, tgPoll = null;
  function fillTelegram() {
    const panel = $('#tgp'); if (!panel) return;
    const linked = TGS && TGS.linked;
    const off = !!(CFG.features && CFG.features.telegram === false);
    const stepN = off || !signedIn() ? 0 : linked ? 4 : tgLink ? 2 : 1;
    const step = (i, t) => `<div class="tstep${off ? ' off' : stepN > i ? ' done' : stepN === i ? ' now' : ''}"><span class="t-label">${String(i).padStart(2, '0')}</span><span class="t-ui">${esc(t)}</span></div>`;
    const bot = (tgLink && (tgLink.link.match(/t\.me\/([^?/]+)/) || [])[1]) || (TGS && TGS.bot) || (CFG && CFG.tg_bot) || '';
    let body = '';
    if (off) body = `<div class="banner" role="status"><div class="stack gap-8"><span class="t-ui">${esc(S('app.telegram.unavailable_title', 'Telegram alerts are paused'))}</span><span class="t-small">${esc(S('app.telegram.unavailable', "The Telegram bot can't be reached right now. Every alert still shows up here on the site."))}</span></div></div><div class="acts"><button class="btn btn--primary" type="button" data-btn="primary" disabled>${esc(S('app.telegram.connect', 'Connect'))}</button></div>`;
    else if (!signedIn()) body = `<p class="t-body c-2">${esc(WS.status === 'unconfigured' ? S('app.signin.unconfigured', '') : S('app.signin.why', ''))}</p>${WS.status === 'unconfigured' ? '' : `<div class="acts"><button class="btn btn--primary" type="button" data-btn="primary" data-signin>${esc(S('app.signin.button', 'Sign in'))}</button></div>`}`;
    else if (linked) body = `<div class="tgl-row"><span class="t-body">${esc(S('app.telegram.linked', 'Linked to @{username}', { username: TGS.username || '' }))}</span><button class="btn btn--row" type="button" data-btn="row" data-unlink>${esc(S('app.telegram.not_me', 'Not your chat · Unlink'))}</button></div><p class="t-small">${esc(S('app.telegram.one_chat', ''))}</p>`;
    else if (tgLink) body = `<p class="t-body">${esc(S('app.telegram.step', ''))}</p><div class="acts"><a class="btn btn--primary" data-btn="primary" href="${esc(tgLink.link)}" target="_blank" rel="noopener">${esc(bot ? S('app.telegram.open_bot', 'Open @{bot}', { bot }) : S('app.telegram.steps.2', 'Open the bot and press Start'))}</a><span class="dotline t-small"><span class="lidot">${dot('acc', true)}</span><span>${esc(S('app.telegram.waiting', 'Waiting for Telegram…'))}</span></span></div>`;
    else body = `<div class="acts"><button class="btn btn--primary" type="button" data-btn="primary" data-link>${esc(S('app.telegram.connect', 'Connect'))}</button></div>`;
    const top = openAlerts().find((a) => hasGap(alertNet(a)));
    const fP = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(+x || 0).toFixed(4);
    const fU = (x) => usd(+x || 0);
    const msg = (a) => { const pr = (signedIn() && main()) || defaultPreset(), pp = byKey()[a.key] || {}, st = pp.stab, net = alertNet(a), hv = a.hl_venue || (pp.hl && pp.hl.venue) || 'Hyperliquid';
      const vn = (v) => (v === 'lt' ? 'Lighter' : 'Hyperliquid'), pb = a.payback_h_now ?? a.payback_h;   // only the two exchanges, never a HIP-3 deployer
      return S('tg.alert', '{sym}', { sym: a.sym || PX.labelText(a), long_venue: vn(a.long), short_venue: vn(PX.other(a.long)), hl_rate: fP(a.last_f_hl ?? a.f_hl), lt_rate: fP(a.last_f_lt ?? a.f_lt), net_pct_h: fP(net),
        usd_h: fU((+pr.size_usd || PX.PUB) * net / 100), size: fU(+pr.size_usd || PX.PUB), payback_h: pb != null && isFinite(pb) ? (+pb).toFixed(1) : '\u0001', held: st && st.hours ? st.held : '\u0001', preset: pr.name || S('app.presets.default_name', 'My preset') }).split('\n').filter((l) => !l.includes('\u0001')).join('\n'); };
    const body3 = (a) => { const bl = msg(a).split(/\n\s*\n/), first = bl[0].split('\n');
      return `<div class="row gap-12">${coin(a, 'card')}<span class="t-name">${esc(first[0])}</span></div>${first.slice(1).map((l) => `<p class="t-body">${esc(l)}</p>`).join('')}${bl.slice(1).map((x) => `<p class="t-body">${x.split('\n').map(esc).join('<br>')}</p>`).join('')}
        <a class="btn btn--secondary" data-btn="secondary" href="${pairUrl(a.key)}">${esc(S('tg.alert.button', 'Trade it on Hyduo'))}</a>`; };
    const sk3 = `<div class="row gap-12"><span class="sk sk--card" data-skeleton></span><span class="t-name"><span class="sk sk--txt" data-skeleton>&nbsp;</span></span></div><p class="t-body"><span class="sk sk--txt" data-skeleton>&nbsp;</span></p><p class="t-body"><span class="sk sk--p" data-skeleton></span></p><p class="t-body"><span class="sk sk--p" data-skeleton></span></p>`;
    const prev = top || !AL ? `<div class="tgprev" data-ctx="card"><span class="t-small">${esc(S('app.telegram.preview', "Here's what an alert looks like"))}</span>
      <div class="tgmsg">${top ? body3(top) : sk3}</div></div>` : '';
    panel.innerHTML = `<div class="panelx__h"><p class="t-body c-2">${esc(S('app.telegram.sub', ''))}</p>${PX.badge('holder')}</div>
      <div class="tsteps${off || !signedIn() ? ' tsteps--off' : ''}">${step(1, signedIn() ? S('app.telegram.steps.1_in', 'Press Connect') : S('app.telegram.steps.1', 'Sign in and press Connect'))}${step(2, S('app.telegram.steps.2', 'Open the bot and press Start'))}${step(3, S('app.telegram.steps.3', 'Alerts land in your chat'))}</div>
      ${body}<p class="t-small" id="tgMsg" role="status" hidden></p>${prev}<p class="t-small">${esc(S('app.telegram.never_dm', ''))}</p>`;
    const lk = $('[data-link]', panel); if (lk) lk.addEventListener('click', linkTg);
    const ul = $('[data-unlink]', panel); if (ul) ul.addEventListener('click', async () => {
      try { await W.call('/api/me/telegram', { method: 'DELETE' }); TGS = { ...(TGS || {}), linked: false, username: null }; fillTelegram(); tgMsg(S('app.telegram.unlinked', 'Telegram unlinked.')); } catch (e) { tgMsg(errText(e), true); }
    });
  }
  function tgMsg(t, err) { const m = $('#tgMsg'); if (m) { m.textContent = t; m.hidden = !t; m.className = 't-small' + (err ? ' c-dn' : ''); } }
  async function linkTg() {
    try {
      tgLink = await W.call('/api/me/telegram', { method: 'POST' });
      if (!tgLink || !tgLink.link) throw Object.assign(new Error('no link'), { status: 500 });
      fillTelegram();
      const until = Date.now() + (tgLink.expires_in || 900) * 1000;
      clearInterval(tgPoll);
      tgPoll = setInterval(async () => {
        if (Date.now() > until) { clearInterval(tgPoll); tgLink = null; fillTelegram(); tgMsg(S('app.errors.tg_expired', ''), true); return; }
        try { const s = await W.call('/api/me/telegram'); if (s && s.linked) { clearInterval(tgPoll); tgLink = null; TGS = s; fillTelegram(); fillStrips(); } } catch { /* keep waiting */ }
      }, 4000);
    } catch (e) {
      tgLink = null; fillTelegram();
      if (e.status === 403 && e.body && e.body.error === 'tier') tgMsg(S('app.telegram.gate', ''), true);
      else if (e.status === 503 || e.status === 404 || e.status === 501) tgMsg(S('app.telegram.unavailable', ''), true);
      else tgMsg(errText(e), true);
    }
  }

  // ---- settings: wallet (the full address), one-click keys (status + what the keys can and can't do, once), funds, tier, telegram ---------
  function fillSettings() {
    const el = $('#settings'); if (!el) return;
    const g = gate(), tr = tier();
    const sec = (title, inner, id) => `<section class="panelx"${id ? ` id="${id}"` : ''}>${inner.startsWith('<h2') ? '' : `<h2 class="t-h3">${esc(title)}</h2>`}${inner}</section>`;
    const wallet = signedIn()
      ? `<div class="stack gap-8"><span class="t-small">${esc(S('app.settings.wallet.address', 'Signed in as {address}', { address: '' }).trim())}</span><span class="t-num addr--full">${esc(WS.address || '')}</span></div><div class="acts"><button class="btn btn--secondary" type="button" data-btn="secondary" data-out>${esc(S('app.settings.signout', 'Sign out'))}</button></div>`
      : WS.status === 'unconfigured' ? `<p class="t-body c-2">${esc(S('app.signin.unconfigured', ''))}</p>`
      : `<p class="t-body c-2">${esc(S('app.signin.why', ''))}</p><div class="acts"><button class="btn btn--primary" type="button" data-btn="primary" data-signin>${esc(S('app.signin.button', 'Sign in'))}</button></div>`;
    const tierRows = signedIn() && ME_ERR ? `<p class="t-body c-warn">${esc(S('app.tier.error', "Couldn't read your tier · retrying"))}</p>` : g === 'open' ? `<div class="row gap-12">${tierChip(false)}</div><p class="t-small">${esc(S('app.tier.open', ''))}</p>`
      : `<div class="row gap-12">${PX.chipFor(tr)}</div>` + (ME && ME.value_usd != null ? `<p class="t-body">${esc(S('app.tier.value', '{value} held at the 7-day average', { value: usd(ME.value_usd) }))}</p>` : '')
        + (ME && ME.next && ME.next.need_usd != null ? `<p class="t-small">${esc(S('app.tier.next', '{need} more to reach {tier}', { need: usd(ME.next.need_usd), tier: PX.TIER_NAME[ME.next.tier] || '' }))}</p>` : '');
    const linkRow = (v, id) => `<dt class="t-body">${venue(v, 1)}<span>${esc(S(id, VN[v]))}</span>${v === 'lt' ? '<span class="t-small" id="fLt" hidden></span>' : ''}</dt><dd><a class="btn btn--row" data-btn="row" href="${v === 'hl' ? 'https://app.hyperliquid.xyz/portfolio' : 'https://app.lighter.xyz/portfolio'}" target="_blank" rel="noopener" aria-label="${esc(S('a11y.funds.' + v, VN[v]))}">${ic('ext')}</a></dd>`;
    el.innerHTML = sec(S('app.settings.wallet.title', 'Wallet'), wallet)
      + (signedIn() && (!CFG_IN || (CFG.features && CFG.features.oneclick)) ? sec(S('app.settings.keys.title', 'One-click keys'), `<div class="panelx__h"><p class="t-body c-2">${esc(S('app.settings.keys.body', ''))}</p>${gate() === 'open' ? hb('whale') : PX.badge('whale')}</div>
        <dl class="kv kv--mid"><dt class="t-body">${venue('hl', 1)}<span>${esc(S('app.settings.keys.hl', 'Hyperliquid key'))}</span></dt><dd class="dotline t-small" id="kHl">…</dd><dt class="t-body">${venue('lt', 1)}<span>${esc(S('app.settings.keys.lt', 'Lighter key'))}</span></dt><dd class="dotline t-small" id="kLt">…</dd></dl>
        <ul class="rsn" id="kLim" hidden></ul>
        <ul class="rsn"><li><span class="lidot t-small">${dot('')}</span><span class="t-small">${esc(S('app.setup.can', ''))}</span></li><li><span class="lidot t-small">${dot('dn')}</span><span class="t-small">${esc(S('app.settings.keys.cant_hl', "Hyperliquid key can't withdraw or move funds"))}</span></li><li><span class="lidot t-small">${dot('dn')}</span><span class="t-small">${esc(S('app.settings.keys.cant_lt', "Lighter key can't send funds anywhere but your own wallet"))}</span></li></ul>
        <div class="acts"><button class="btn btn--primary" type="button" data-btn="primary" id="kOn" hidden>${esc(S('app.setup.title', 'Turn on one click'))}</button><button class="btn btn--secondary" type="button" data-btn="secondary" data-ext="hl" hidden></button><button class="btn btn--secondary" type="button" data-btn="secondary" data-ext="lt" hidden></button><button class="btn btn--bare" type="button" data-btn="bare" id="kRm">${esc(S('app.settings.keys.remove', 'Remove keys from this browser'))}</button></div><p class="t-small" id="kMsg"></p>`, 'keys') : '')
      + sec(S('app.settings.funds.title', 'Funds'), `<p class="t-body c-2">${esc(S('app.settings.funds.body', ''))}</p><dl class="kv kv--mid">${linkRow('hl', 'app.settings.funds.hl')}${linkRow('lt', 'app.settings.funds.lt')}</dl>`)
      + sec(S('app.settings.tier.title', 'Tier'), tierRows + `<a class="t-ui lnk" href="/token" style="align-self:flex-start">${esc(S('app.tier.cta', 'See tiers'))}<span class="ar" aria-hidden="true">→</span></a>`)
      + (signedIn() ? `<section class="panelx" id="setLiq">${liqSecHtml()}</section>` : '')
      + sec(S('app.settings.telegram.title', 'Telegram'), tgCardHtml(), 'setTg');
    const o = $('[data-out]', el); if (o) o.addEventListener('click', () => W.signOut());
    if ($('#keys')) keysBlock();
    bindLiq(); if (signedIn() && LQ) loadLiq();     // the Telegram row reads a fresh tg_ok (linked a moment ago on the Telegram page)
    ltAccount();
  }
  // the Telegram card of Settings: linked / not linked / signed out (Sign in, not a link to the Telegram page) / the bot paused
  function tgCardHtml() {
    const tgOff = !!(CFG.features && CFG.features.telegram === false), linked = !!(TGS && TGS.linked);
    const txt = tgOff ? S('app.telegram.unavailable', '') : !signedIn() ? S('app.telegram.card_signed_out', 'Sign in to send alerts from your main preset to Telegram.') : linked ? S('app.telegram.linked', '', { username: TGS.username || '' }) : S('app.telegram.card', '');
    const act = tgOff || !signedIn() ? ''
      : `<a class="btn btn--secondary" data-btn="secondary" href="/app/telegram" data-view="telegram" style="align-self:flex-start">${esc(linked ? S('app.settings.telegram.manage', 'Manage Telegram') : S('app.settings.telegram.cta', 'Link Telegram'))}</a>`;
    return `<h2 class="t-h3">${esc(S('app.settings.telegram.title', 'Telegram'))}</h2><p class="t-body c-2 tgname">${esc(txt)}</p>${act}`;
  }
  function tgCard() { const el = $('#setTg'); if (!el) return; const h = tgCardHtml(); if (el.dataset.h !== h) { el.innerHTML = h; el.dataset.h = h; } }
  async function ltAccount() {
    const el = $('#fLt'); if (!el || !signedIn() || W.dev) return;
    try {
      const r = await fetch('https://mainnet.zklighter.elliot.ai/api/v1/accountsByL1Address?l1_address=' + encodeURIComponent(WS.address), { signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined });
      const d = await r.json().catch(() => ({}));
      const none = d && (d.code === 21100 || (Array.isArray(d.sub_accounts) && !d.sub_accounts.length));
      if (none && $('#fLt')) { $('#fLt').textContent = S('app.settings.funds.lt_none', ''); $('#fLt').hidden = false; }
    } catch { /* unknown: stay quiet */ }
  }
  async function keysBlock() {
    const on = S('app.settings.keys.on', 'Active'), off = S('app.settings.keys.off', 'Not set');
    const unk = S('app.settings.keys.unreachable', 'Key stored · exchange not reachable');
    const st1 = (x) => { const ok = !!(x && x.ready), u = !ok && !!(x && x.unknown); return `${dot(ok ? '' : u ? 'off' : 'warn')}<span>${esc(ok ? on : u ? unk : off)}</span>`; };
    const put2 = (st) => { if (!$('#kHl')) return; $('#kHl').innerHTML = st1(st && st.hl); $('#kLt').innerHTML = st1(st && st.lt);
      const any = !!(st && (st.local || (st.hl && st.hl.ready) || (st.lt && st.lt.ready)));
      $('#kRm').disabled = !any;
      $('#kOn').hidden = !!(st && (st.ready || (st.local && ((st.hl && st.hl.unknown) || (st.lt && st.lt.unknown))))); $('#kRm').hidden = !any;
      if (st && st.ready) store.set('px.oc.ready.' + WS.address, 1); };
    $('#kOn').addEventListener('click', async () => {
      const b = $('#kOn'); b.disabled = true;
      try { const ok = await PXT.setup(); if (ok) { $('#dlg').close(); $('#kMsg').textContent = S('app.setup.done', ''); toast(S('app.setup.done', '')); } } finally { b.disabled = false; }
      put2(await PXT.keys(WS.address).catch(() => null)); fillStrips(); lims();   // u1-keys
    });
    try { put2(await PXT.keys(WS.address)); } catch { put2(null); }
    // u1-keys: what each key may do and until when, read from the exchanges (Lighter apikeys with the key's own auth token, Hyperliquid
    // extraAgents); «Extend» = one wallet signature per key, no order. «Remove keys from this browser» below stays the revoke path.
    const lims = async () => {
      const ul = $('#kLim'); if (!ul) return;
      let L0 = null; try { L0 = await PXT.keyLimits(WS.address); } catch { L0 = null; }
      if (!$('#kLim')) return;
      const li = (cls, t) => `<li><span class="lidot t-small">${dot(cls)}</span><span class="t-small">${esc(t)}</span></li>`, rows = [];
      const lt = L0 && L0.lt, hl = L0 && L0.hl, D = PXT.dateOf;
      // the same order as the rows above: Hyperliquid, then Lighter
      if (hl && (hl.ready || hl.expired)) rows.push(hl.expired ? li('dn', S('app.settings.keys.hl_expired', 'Hyperliquid key: expired on {date}', { date: D(hl.validUntil) }))
        : hl.validUntil ? li('', S('app.settings.keys.hl_exp', 'Hyperliquid key: expires {date}', { date: D(hl.validUntil) }))
        : li('off', S('app.settings.keys.hl_noexp', 'Hyperliquid key: no expiry, revoke it any time')));
      if (lt && lt.ready) {
        const n = (lt.markets || []).length, date = lt.validUntil ? D(lt.validUntil * 1000) : '';
        rows.push(lt.unknown ? li('off', S('app.settings.keys.lt_unread', "Lighter key: limits can't be read right now"))
          : lt.expired ? li('dn', date ? S('app.settings.keys.lt_expired', 'Lighter key: expired on {date}', { date }) : S('app.settings.keys.lt_expired_nodate', 'Lighter key: expired'))
          : lt.none ? li('warn', S('app.settings.keys.lt_none', 'Lighter key: no limits yet'))
          : li('', !lt.validUntil ? S('app.settings.keys.lt_noexp', 'Lighter key: no expiry · markets: {n}', { n })
            : n === 1 ? S('app.settings.keys.lt_one', 'Lighter key: 1 market, expires {date}', { date }) : n ? S('app.settings.keys.lt_n', 'Lighter key: {n} markets, expires {date}', { n, date })
            : S('app.settings.keys.lt_zero', 'Lighter key: no markets yet, expires {date}', { date })));
      }
      ul.innerHTML = rows.join(''); ul.hidden = !rows.length;
      const bL = $('[data-ext="lt"]'), bH = $('[data-ext="hl"]');
      if (bL) { bL.hidden = !(lt && lt.ready); bL.textContent = lt && (lt.none || lt.unknown) ? S('app.settings.keys.limit_lt', 'Set Lighter limits') : S('app.settings.keys.extend_lt', 'Extend Lighter key'); }
      if (bH) { bH.hidden = !(hl && hl.expiry && (hl.ready || hl.expired));   /* hidden while oneclick/hl.js HL_EXPIRY is off */ bH.textContent = S('app.settings.keys.extend_hl', 'Extend Hyperliquid key'); }
    };
    document.querySelectorAll('#keys [data-ext]').forEach((b) => b.addEventListener('click', async () => {
      if (b.disabled) return;
      const t0 = b.textContent; b.disabled = true; b.textContent = S('app.signin.waiting', 'Waiting for your wallet…');
      const r = await PXT.extend(b.dataset.ext);
      b.disabled = false; b.textContent = t0;
      if (r && r.ok) { $('#kMsg').textContent = S('app.settings.keys.extended', 'Done: the key is updated.'); $('#kMsg').className = 't-small'; }   // said once, next to the button
      else { $('#kMsg').textContent = PXT.codeText(r); $('#kMsg').className = 't-small c-dn'; }
      put2(await PXT.keys(WS.address).catch(() => null)); lims();
    }));
    lims();
    $('#kRm').addEventListener('click', () => {
      PXT.show(`<h2 class="t-h3">${esc(S('app.settings.keys.remove_title', 'Remove keys from this browser'))}</h2>`,
        `<p class="t-body">${esc(S('app.settings.keys.remove_body', ''))}</p><div class="acts"><button class="btn btn--secondary" type="button" data-btn="secondary" data-no>${esc(S('app.positions.auto.cancel', 'Cancel'))}</button><button class="btn btn--danger" type="button" data-btn="danger" data-go>${esc(S('app.settings.keys.remove_confirm', 'Remove keys'))}</button></div>`);
      $('#dlg [data-no]').addEventListener('click', () => $('#dlg').close());
      $('#dlg [data-go]').addEventListener('click', async () => {
        try { await PXT.forget(WS.address); $('#dlg').close();
          $('#kMsg').innerHTML = `${esc(S('app.settings.keys.removed', ''))} <a class="lnk" href="https://app.hyperliquid.xyz/API" target="_blank" rel="noopener">${esc(S('app.settings.keys.revoke_hl', ''))}</a> · <a class="lnk" href="https://app.lighter.xyz/" target="_blank" rel="noopener">${esc(S('app.settings.keys.revoke_lt', ''))}</a>`;
          toast(S('app.settings.keys.removed', '').split('.')[0] + '.');
          put2(await PXT.keys(WS.address).catch(() => null)); lims();   // u1-keys: the limit lines and Extend go with the keys
        } catch { $('#dlg').close(); $('#kMsg').textContent = S('app.errors.generic', ''); }
      });
    });
  }

  // ---- all markets: class filters with counts, «Liquid only», search (filters in place), fixed table, pager -----------------------------
  // the two rate columns carry the exchange's mark; the name is in the tip and the accessible name (hover / tap on the head)
  const vHead = (v) => { const t = S(v === 'hl' ? 'app.alerts.detail.hl' : 'app.alerts.detail.lt', VN[v] + ' 1h'); return `<span class="vhead" data-tip="${esc(t)}" role="img" aria-label="${esc(t)}">${venue(v, 1)}<span aria-hidden="true">1h</span></span>`; };
  const pairCols = () => narrow()
    ? [{ k: 'm', t: esc(S('pairs.col.market', 'Market')) }, { k: 'g', t: sortHead(esc(S('pairs.col.net', 'Gap / h'))), a: 'end', w: 'w-fig', x: 'aria-sort="descending"' }]
    : !roomy() ? [{ k: 'm', t: esc(S('pairs.col.market', 'Market')) }, { k: 'h', t: vHead('hl'), a: 'end', w: 'w-rate' }, { k: 'l', t: vHead('lt'), a: 'end', w: 'w-rate' }, { k: 'g', t: sortHead(esc(S('pairs.col.net', 'Gap / h'))), a: 'end', w: 'w-fig', x: 'aria-sort="descending"' }]
    : [{ k: 'm', t: esc(S('pairs.col.market', 'Market')) }, { k: 'x', t: esc(S('pairs.col.lev', 'Max ×')), a: 'end', w: 'w-lev' }, { k: 'h', t: vHead('hl'), a: 'end', w: 'w-rate' },
      { k: 'l', t: vHead('lt'), a: 'end', w: 'w-rate' }, { k: 'g', t: sortHead(esc(S('pairs.col.net', 'Gap / h'))), a: 'end', w: 'w-fig', x: 'aria-sort="descending"' }, { k: 'p', t: esc(S('pairs.col.payback', 'Fees covered')), a: 'end', w: 'w-pb' }];
  const PCLS = [['all', 'pairs.filter.all', 'All'], ['crypto', 'pairs.filter.crypto', 'Crypto'], ['stock', 'pairs.filter.stocks', 'Stocks'], ['commodity', 'pairs.filter.commodities', 'Commodities'], ['fx', 'pairs.filter.fx', 'Indices & FX']];
  function pairsHtml() {
    // every chip = class name · count, the count in mono t-3 (all counts are the same kind: markets of that class that pass Liquid only
    // and the search, so the classes add up to All); one row, scrolls sideways when it doesn't fit (a fade on the side that has more)
    const chips = pChips();
    // phones: one row — search + a «Filters» button that shows the class picked and its count; the classes and Liquid only open in
    // the sheet (two filter rows here left one market row above the trade bar at 375)
    if (narrow()) return `<section class="boardp pv"><div class="filters filters--ph">
        <div class="grp" data-prox-group><label class="field" data-prox="control">${ic('search')}<input type="search" id="pQ" placeholder="${esc(S('pairs.search', 'Search markets'))}" value="${esc(pairsQ)}" aria-label="${esc(S('pairs.search', 'Search markets'))}"></label></div>
        <button class="btn btn--row pfbtn" type="button" data-btn="picker" id="pF" aria-haspopup="dialog">${pfLabel()}</button></div>
      <div class="board board--p" id="pBox" role="region" aria-label="${esc(S('nav.pairs', 'All markets'))}"><table class="tbl tbl--fixed" data-table data-live id="pT" aria-label="${esc(S('nav.pairs', 'All markets'))}">${TH(pairCols())}<tbody id="pRows">${skRows(pairCols(), P_PAGE)}</tbody></table></div>
      <div class="boardp__f"><span class="t-small">${esc(S('pairs.filter.liquid_help', ''))}</span>${pagerHtml('p')}</div></section>`;
    return `<section class="boardp pv"><div class="filters"><div class="seg filters__cls" role="group">${chips}</div>
        <span class="liq"><button class="switch" type="button" data-btn="switch" role="switch" aria-checked="${pairsLiquid}" id="pLiq" aria-label="${esc(S('pairs.filter.liquid', 'Liquid only'))}"><span><i></i></span></button><span class="t-ui" data-tip="${esc(S('pairs.filter.liquid_help', ''))}">${esc(S('pairs.filter.liquid', 'Liquid only'))}</span></span>
        <div class="grp" data-prox-group><label class="field" data-prox="control">${ic('search')}<input type="search" id="pQ" placeholder="${esc(S('pairs.search', 'Search markets'))}" value="${esc(pairsQ)}" aria-label="${esc(S('pairs.search', 'Search markets'))}"></label></div></div>
      <div class="board board--p" id="pBox" role="region" aria-label="${esc(S('nav.pairs', 'All markets'))}"><table class="tbl tbl--fixed" data-table data-live id="pT" aria-label="${esc(S('nav.pairs', 'All markets'))}">${TH(pairCols())}<tbody id="pRows">${skRows(pairCols(), P_PAGE)}</tbody></table></div>
      <div class="boardp__f"><span class="t-small">${esc(S('pairs.filter.liquid_help', ''))}</span>${pagerHtml('p')}</div></section>`;
  }
  const pChips = () => PCLS.map(([k, id, fb]) => `<button type="button" data-btn="seg" aria-pressed="${pairsCls === k}" data-pc="${k}"><span data-pl="${k}">${esc(S(id, fb))}</span><span class="pc__d c-3" aria-hidden="true">·</span><span class="t-nums c-3" data-pn="${k}"></span></button>`).join('');
  const liqHtml = () => `<span class="liq"><button class="switch" type="button" data-btn="switch" role="switch" aria-checked="${pairsLiquid}" id="pLiq" aria-label="${esc(S('pairs.filter.liquid', 'Liquid only'))}"><span><i></i></span></button><span class="t-ui">${esc(S('pairs.filter.liquid', 'Liquid only'))}</span></span>`;
  // the phone «Filters» button: the class picked · its count (filled by fillPairs like the chips); «Filters:» and Liquid only for screen readers
  const pfLabel = () => { const c = PCLS.find((x) => x[0] === pairsCls) || PCLS[0];
    return `<span class="sr">${esc(S('pairs.filter.button', 'Filters'))}: </span><span>${esc(S(c[1], c[2]))}</span><span class="pc__d c-3" aria-hidden="true">·</span><span class="t-nums c-3" data-pn="${c[0]}"></span>${pairsLiquid ? '' : `<span class="sr">, ${esc(S('pairs.filter.liquid', 'Liquid only'))}: off</span>`}`; };
  function pfRedraw() { const b = $('#pF'); if (b) b.innerHTML = pfLabel(); }
  function pairsSheet() {
    const d = PXT.show(`<h2 class="t-h3">${esc(S('pairs.filter.button', 'Filters'))}</h2>`, `<div class="stack gap-24 pfs"><div class="seg filters__cls filters__cls--wrap" role="group" aria-label="${esc(S('pairs.filter.button', 'Filters'))}">${pChips()}</div>
      <div class="stack gap-16">${liqHtml()}<p class="t-small c-2">${esc(S('pairs.filter.liquid_help', ''))}</p></div></div>`);
    $$('[data-pc]', d).forEach((b) => b.addEventListener('click', () => { pairsCls = b.dataset.pc; $$('[data-pc]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.pc === pairsCls))); PG.p = 0; pairsFollow = true; pfRedraw(); fillPairs(); }));
    $('#pLiq', d).addEventListener('click', (e) => { pairsLiquid = !pairsLiquid; e.currentTarget.setAttribute('aria-checked', String(pairsLiquid)); pairsFollow = true; pfRedraw(); fillPairs(); });
    d.addEventListener('close', () => { const b = $('#pF'); if (b) b.focus(); }, { once: true });
    fillPairs();
  }
  // the class chips scroll sideways when they don't fit: the side with more chips fades (data-more = l / r), nothing else changes
  function moreHint(c) { if (!c) return; const m = []; if (c.scrollLeft > 1) m.push('l'); if (c.scrollLeft + c.clientWidth < c.scrollWidth - 1) m.push('r'); const v = m.join(' '); if ((c.dataset.more || '') !== v) c.dataset.more = v; }
  function clsHint() { moreHint($('.filters__cls')); }
  addEventListener('resize', () => { clsHint(); moreHint($('.ptabs')); }, { passive: true });
  function bindPairs() {
    const cc = $('.filters__cls'); if (cc) cc.addEventListener('scroll', clsHint, { passive: true });
    $$('[data-pc]').forEach((b) => b.addEventListener('click', () => { pairsCls = b.dataset.pc; $$('[data-pc]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); PG.p = 0; pairsFollow = true; fillPairs(); }));
    const lq = $('#pLiq'); if (lq) lq.addEventListener('click', (e) => { pairsLiquid = !pairsLiquid; e.currentTarget.setAttribute('aria-checked', String(pairsLiquid)); pairsFollow = true; fillPairs(); });
    const pf = $('#pF'); if (pf) pf.addEventListener('click', pairsSheet);
    $('#pQ').addEventListener('input', (e) => { pairsQ = e.target.value; PG.p = 0; fillPairs(); });
    $('#pQ').addEventListener('change', () => { pairsFollow = true; fillPairs(); });
  }
  function fillPairs() {
    const el = $('#pRows'); if (!el) return;
    const cols = pairCols();
    if (!ST) { if (ST_DOWN || WARM) put(el, `<tr><td data-col="m" colspan="${cols.length}">${errBox(WARM ? PX.startingTxt() : S('state.error.pairs', "Markets aren't loading right now."), fetchedAt, 'pairs')}</td></tr>`); bindRetry(el); return; }
    const q = pairsQ.trim().toLowerCase();
    if (!ST.pairs.length) {
      const V = ST.venues || {}, down = ['hl', 'lt'].filter((k) => V[k] && PX.venueState(V[k], PX.vAge(V[k], fetchedAt)) !== 'live');
      put(el, `<tr><td data-col="m"><span class="t-small">${esc(PX.engineStall(ST, fetchedAt) || (down.length === 1 ? PX.venueDownTxt(down[0], V[down[0]], fetchedAt) : S('state.error.pairs', '')))}</span></td>${cols.slice(1).map((c) => `<td data-col="${c.k}"></td>`).join('')}</tr>`);
      $$('[data-pn]').forEach((b) => { b.textContent = ''; }); return;
    }
    const base = ST.pairs.filter((p) => (!pairsLiquid || p.liquid) && (!q || (p.sym + ' ' + p.label).toLowerCase().includes(q)));
    $$('[data-pn]').forEach((b) => { const k = b.dataset.pn; const t = String(base.filter((p) => k === 'all' || p.cls === k).length); if (b.textContent !== t) b.textContent = t; });
    clsHint();
    const ps = base.filter((p) => pairsCls === 'all' || p.cls === pairsCls).sort((a, b) => b.net - a.net);
    const shown = page('p', ps, P_PAGE);
    const hot = esc(S('pairs.hot', 'Above the alert level'));
    // c9: the deployer chip leads the second line (with the side tags), as on Live gaps — beside a long name it pushed a third line on phones
    const row = (p) => { const gap = hasGap(p.net), lev = PX.levMax(p), v = perH(p.net), bk = PX.bk(p, ST.pairs);
      const cell = { m: `<td data-col="m"><span class="mkt">${coin(p)}<span class="nm"><span class="row gap-8"><span class="t-name">${lbw(p)}</span>${p.hot && p.liquid ? `<span class="lidot" data-tip="${hot}">${dot('acc')}</span>` : ''}</span>${gap || bk || p.settle ? `<span class="row gap-8 nm__l2">${bk}${gap && !p.settle ? legs(p.long) : ''}${PX.settleChip(p, 1)}</span>` : ''}</span></span></td>`,
        x: `<td data-col="x" class="r"><span class="t-num">${lev ? lev + '×' : '—'}</span></td>`, h: `<td data-col="h" class="r"><span class="t-num">${pct(p.hl.f)}</span></td>`, l: `<td data-col="l" class="r"><span class="t-num">${pct(p.lt.f)}</span></td>`,
        g: `<td data-col="g" class="r">${gfig(gap ? esc(S('app.alerts.usd_h', '{usd_h} / h', { usd_h: usd(v) })) : '—', gap ? PX.gc(v) : 'c-3', pct(p.net))}</td>`,
        p: `<td data-col="p" class="r"><span class="t-num">${gap ? hrs(p.payback_h) : '—'}</span></td>` };
      return `<tr class="is-link${p.stale ? ' is-stale' : ''}" data-key="${esc(p.key)}" tabindex="0" aria-current="${p.key === pairSel}">${cols.map((c) => cell[c.k]).join('')}</tr>`; };
    putRows(el, shown.length ? shown.map(row).join('') : `<tr><td data-col="m" colspan="${cols.length}"><span class="t-small">${esc(S('app.empty.pairs', 'No markets match this filter.'))}</span></td></tr>`, 'key');
    const pb = $('#pBox'); if (pb) pb.classList.toggle('is-empty', !shown.length);
    // row taps: delegated (below)
    const sig = pairsCls + '|' + pairsQ + '|' + pairsLiquid; if (fillPairs.sig != null && fillPairs.sig !== sig) PX.say(S('a11y.pairs.count', '{n} markets shown', { n: ps.length })); fillPairs.sig = sig;
    if (!pairSel && shown[0]) pairSel = shown[0].key;
    if (pairsFollow) { pairsFollow = false; if (shown[0] && !ps.some((q2) => q2.key === pairSel)) { pairSel = shown[0].key; $$('#pRows tr[data-key]').forEach((r) => r.setAttribute('aria-current', String(r.dataset.key === pairSel))); } }
    if (!shown.length) { tbHide(); return; }
    pairDetail(true);
  }
  function pairDetail(quiet) {
    if (!pairSel || !ST) return;
    const p = byKey()[pairSel]; if (!p) return;
    const a = { ...p, key: p.key, sym: p.sym, label: p.label, cls: p.cls, long: p.long, f_hl: p.hl.f, f_lt: p.lt.f, net: p.net, payback_h: p.payback_h, hl_venue: p.hl.venue };
    const c = PCACHE[p.key] && PCACHE[p.key].d;
    const det = $('#detail');
    const drawDet = () => { if (det) { det.hidden = false; put(det, detailHtml(a, c ? c.pair || p : p, c ? c.hours || [] : null)); } };
    if (wide() || quiet) drawDet();
    // phone / tablet opening the sheet: the ticket lives in the sheet; the page's own ticket is not redrawn under it (it follows on the next quiet pass)
    const host = wide() || quiet ? $('#tkHost') : null; if (host) { const sig = JSON.stringify([p.key, p.net, gate(), tier(), PX.ticketPreset(main())]); if (host.dataset.sig !== sig) { host.dataset.sig = sig; PX.ticket(host, p, { preset: main(), tier: tier(), onOpen: (c) => openBoth({ ...a, ended_at: null }, c), onChange: () => { host.dataset.sig = ''; tbRedraw(); } }); } }
    // phone / tablet: the trade bar carries the selected market; a row or the bar opens the detail + ticket sheet
    const sheet = () => { const cc = PCACHE[p.key] && PCACHE[p.key].d; openSheet({ ...a, ended_at: null }, cc ? cc.pair || p : p, cc ? cc.hours || [] : null); };
    tradebar({ ...a, ended_at: null }, p, sheet);
    if (!wide() && quiet) sheetLive({ ...a, ended_at: null }, p);
    if (!wide() && !quiet) { sheet(); const dd = $('#dlg'); if (dd) dd.addEventListener('close', drawDet, { once: true }); }
    if (!c) pairData(p.key).then((d) => { if (!d) return; PCACHE[p.key].d = d; if (pairSel === p.key && $('#detail')) put($('#detail'), detailHtml(a, d.pair || p, d.hours || [])); });
  }

  // ---- open both / close both (trade.js → /oneclick/both.js, loaded on the first press) --------------------------------------------
  function openBoth(a, chosen) {
    if (!a) return;
    const p = byKey()[a.key] || {};
    PXT.openBoth({ ...p, ...a, hl: { ...(p.hl || {}), name: (p.hl && p.hl.name) || a.hl_name }, lt: { ...(p.lt || {}), name: (p.lt && p.lt.name) || a.lt_sym || a.sym } }, chosen);
  }
  function closeBoth(pos) {
    if (!pos) return;
    const p = byKey()[pos.key] || (refOk(pos.ref) ? pos.ref : {});   // no live pair and no usable ref: trade.js (h8) shows the manual links
    const long = pos.hl && pos.hl.side === 'long' ? 'hl' : pos.lt && pos.lt.side === 'long' ? 'lt' : p.long;
    const single = pos.paired === false || pos.legs === 1 || !(pos.hl && pos.lt) ? (pos.hl ? 'hl' : 'lt') : null;
    PXT.closeBoth({ ...p, key: pos.key, sym: pos.sym || p.sym, label: pos.label || p.label, cls: p.cls, long, hours_est: pos.hours_est, hl: { ...(p.hl || {}), ...(pos.hl || {}) }, lt: { ...(p.lt || {}), ...(pos.lt || {}) } }, false, single);
  }
  let openedFromLink = false;
  function openFromLink() {
    const key = params.get('pair'); if (!key || !ST || !AL) return;
    openedFromLink = true;
    const a = AL.find((x) => x.key === key && x.ended_at == null);
    const p = byKey()[key];
    if (a) { selId = a.id; fillAlerts(false); openBoth(a); } else if (p) { pinKey = key; fillAlerts(false); } if (!a && p) openBoth({ key: p.key, sym: p.sym, label: p.label, cls: p.cls, long: p.long, net: p.net, payback_h: p.payback_h, hl_venue: p.hl.venue, ended_at: null });
  }

  // ---- liquidation alerts (u2-liq): engine/liq.py's rules on this tab's own /api/me/positions reads (the server computes liq_dist_pct
  // per leg with its own mark). A leg at or under an armed level fires once (the lowest level crossed; it and the higher ones disarm), a
  // level re-arms at level + max(1, 20 % of it), a crossing inside 30 min of that level's last alert waits. State per wallet in
  // localStorage, so a reload repeats nothing. Fire = a toast, plus a browser Notification while the tab is hidden (only after the person
  // turned it on in Settings: permission is asked on that click, never on load). The banner shows while any leg is under the highest level.
  const LQ_DEF = [10, 5], LQ_CD = 1800, LQ_MIN = 1, LQ_MAX = 50, LQ_STEP = 0.5;
  let LQ = null, LQ_ERR = false, LQ_ED = null;
  const lqLevels = () => { const l = LQ && Array.isArray(LQ.levels) && LQ.levels.length ? LQ.levels : LQ_DEF; return l.map(Number).filter((x) => isFinite(x) && x > 0).sort((a, b) => b - a); };
  const lqMargin = (L) => Math.max(1, L * 0.2);
  const lqKey = () => 'hd.liq.' + String(WS.address || '').toLowerCase();
  const lqNotifyOn = () => !!store.get('hd.liq.notify', false) && 'Notification' in window && Notification.permission === 'granted';
  async function loadLiq() {
    if (!signedIn()) return;
    try { LQ = await W.call('/api/me/liq'); LQ_ERR = false; } catch { LQ = null; LQ_ERR = true; }
    if (!(LQ_ED && LQ_ED._touched)) { LQ_ED = null; liqSec(); } else liqRows();
    liqCheck();
  }
  function liqLegs() {
    const out = [];
    (POS || []).forEach((p) => { if (!p || !p.key) return; ['hl', 'lt'].forEach((v) => { const g = p[v], d = g && +g.liq_dist_pct;
      if (g && g.side && +g.liq > 0 && g.liq_dist_pct != null && isFinite(d)) out.push({ id: `${p.key}|${v}|${g.side}`, p, v, side: g.side, d: Math.abs(d) }); }); });
    return out;
  }
  function lqCross(st, d, lv, now) {
    Object.keys(st).forEach((k) => { if (!lv.includes(+k)) delete st[k]; });
    const asc = [...lv].sort((a, b) => a - b);
    asc.forEach((L) => { const s = st[L] || (st[L] = { armed: true, at: null }); if (!s.armed && d >= L + lqMargin(L)) s.armed = true; });
    const due = asc.filter((L) => d <= L && st[L].armed && (st[L].at == null || now - st[L].at >= LQ_CD));
    if (!due.length) return null;
    asc.forEach((M) => { if (M >= due[0]) st[M] = { armed: false, at: now }; });
    return due[0];
  }
  const lqText = (g) => S('app.liq.near', '{sym} · {side} on {venue} is {pct}% from liquidation', { sym: PX.labelText(g.p), side: PX.sideWord(g.side), venue: VN[g.v], pct: g.d.toFixed(1) });
  function liqCheck() {
    if (!signedIn() || !POS || (LQ == null && !LQ_ERR)) return;      // levels not loaded yet: wait for them (never fire on the defaults by mistake)
    const all = store.get(lqKey(), {}) || {}, lv = lqLevels(), now = Date.now() / 1000, keep = {}, hits = [];
    const legs = liqLegs();
    legs.forEach((g) => { const st = all[g.id] && typeof all[g.id] === 'object' ? all[g.id] : {}; const L = lqCross(st, g.d, lv, now); if (L != null) hits.push({ ...g, L }); keep[g.id] = st; });
    if (POS_PART) Object.keys(all).forEach((id) => { if (!(id in keep)) keep[id] = all[id]; });   // a venue that didn't answer keeps its legs' state
    store.set(lqKey(), keep);
    if (hits.length) store.del(lqXKey());                            // a new crossing shows the closed strip again
    liqBanner();
    const shown = ((document.querySelector('[data-liq]') || {}).dataset || {}).leg;
    hits.forEach((g) => {
      if (g.id !== shown) toast(lqText(g), g.p);                      // the strip already says it for its own leg: no second line

      if (document.visibilityState !== 'visible' && lqNotifyOn()) {
        try {
          const n = new Notification(S('app.liq.notify_title', '{sym} · {pct}% from liquidation', { sym: PX.labelText(g.p), pct: g.d.toFixed(1) }),
            { body: S('app.liq.notify_body', '{side} on {venue}. Your alert level: {level}%.', { side: PX.sideWord(g.side), venue: VN[g.v], level: g.L }), tag: 'liq-' + g.id, icon: '/favicon-32.png' });
          n.onclick = () => { try { focus(); } catch { /* the browser decides */ } go('positions'); n.close(); };
        } catch { /* a browser that only shows notifications from a service worker: the toast and the banner stay */ }
      }
    });
  }
  // the strip. ≥ 1024: the last block of the side menu's column (in its own flow under the menu: it moves nothing in the page and covers
  // no menu item). < 1024: the last of the toasts' fixed stack (same offsets above the tab bar / trade bar), and while it shows the page
  // end gets its height as padding (#main --liq-h), so nothing stays under it; only the page end grows, nothing above moves.
  // On Positions it gives a count (each leg's distance is in its own row there); elsewhere the nearest leg. Closed with its ×: stays
  // closed until every leg is back above the highest level + its margin; a new crossing shows it again.
  const lqXKey = () => 'hd.liq.x.' + String(WS.address || '').toLowerCase();
  function lqReserve() {
    const m = $('#main'), el = $('#toasts [data-liq]'); if (!m) return;
    let h = 0;
    if (el && !desk()) { const r = el.getBoundingClientRect(), pb = parseFloat(getComputedStyle(document.body).paddingBottom) || 0; h = Math.max(0, Math.ceil(innerHeight - r.top + 16 - pb)); }
    const v = h + 'px'; if (m.style.getPropertyValue('--liq-h') !== v) m.style.setProperty('--liq-h', v);
  }
  // ≥ 1024 the toasts stand in the menu's column: their stack never reaches above the menu's last block (older ones are cut at the top)
  function toastRoom() {
    const box = $('#toasts'), sd = $('#side'); if (!box) return;
    if (!desk() || !sd) { box.style.maxHeight = ''; return; }
    const b = parseFloat(getComputedStyle(box).bottom) || 16, room = Math.max(0, Math.floor(innerHeight - b - sd.getBoundingClientRect().bottom - 16));
    box.style.maxHeight = (room < 72 ? 0 : room) + 'px';             // no room for one whole toast: none (never a cut sliver)
  }
  addEventListener('resize', () => requestAnimationFrame(() => { liqBanner(); toastRoom(); }), { passive: true });
  function liqBanner() {
    const box = $('#toasts'); if (!box) return;
    const host = desk() ? $('#side') : box; if (!host) return;
    let el = document.querySelector('[data-liq]');
    if (el && el.parentNode !== host) { el.remove(); el = null; }
    const lv = lqLevels(), hi = Math.max(...lv), lo = Math.min(...lv);
    const legs = signedIn() && POS && !(LQ == null && !LQ_ERR) ? liqLegs() : [];
    if (legs.length && legs.every((g) => g.d >= hi + lqMargin(hi))) store.del(lqXKey());
    const near = !store.get(lqXKey(), false) ? legs.filter((g) => g.d <= hi).sort((a, b) => a.d - b.d) : [];
    if (!near.length) { if (el) { el.remove(); lqReserve(); toastRoom(); } return; }
    const onPos = view === 'positions', x = `<button class="btn btn--bare" type="button" data-btn="bare" data-lqx aria-label="${esc(S('app.liq.close', 'Close this alert'))}">${ic('close')}</button>`;
    const head = onPos ? `<span class="lidot t-small">${dot(near[0].d <= lo ? 'dn' : 'warn')}</span><span class="t-small c-1 tlq__t">${esc(near.length === 1 ? S('app.liq.count_one', '1 leg near liquidation') : S('app.liq.count', '{n} legs near liquidation', { n: near.length }))}</span>`
      : `${coin(near[0].p)}<span class="t-small c-1 tlq__t">${esc(lqText(near[0]))}</span>`;
    const html = onPos ? `<div class="row gap-12 tlq__h">${head}${x}</div>`
      : `<div class="row gap-12 tlq__h">${head}</div><div class="row gap-12 tlq__f"><a class="t-ui lnk" href="/app/positions" data-view="positions">${esc(S('app.liq.see', 'See positions'))}</a>${x}</div>`;
    if (!el) { el = document.createElement('div'); el.dataset.liq = '1'; el.setAttribute('role', 'status'); host.appendChild(el); }
    el.dataset.leg = onPos ? '' : near[0].id;
    el.className = 'toast toast--liq on ' + (host === box ? '' : 'toast--side ') + (near[0].d <= lo ? 'is-dn' : 'is-warn');
    if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; const b = $('[data-lqx]', el); if (b) b.addEventListener('click', () => {
      store.set(lqXKey(), true); liqBanner();
      const h = $('#main h1') || $('#main'); if (h) { if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } }); }
    requestAnimationFrame(() => { lqReserve(); toastRoom(); });
  }
  // Settings: the levels (two fields; the second may be left empty), where the alerts go, Save
  function liqNotifRow() {
    const has = 'Notification' in window, perm = has ? Notification.permission : 'denied', on = lqNotifyOn();
    const st = !has ? S('app.settings.liq.browser_none', "This browser doesn't show notifications from websites.") : perm === 'denied' ? S('app.settings.liq.browser_blocked', 'Blocked for this site in your browser settings.')
      : on ? S('app.settings.liq.browser_on', 'On in this browser while Hyduo is open in a tab.') : S('app.settings.liq.browser_off', 'Off in this browser.');
    const btn = !has || perm === 'denied' ? '' : `<button class="btn btn--secondary" type="button" data-btn="secondary" data-lqn="${on ? 'off' : 'on'}">${esc(on ? S('app.settings.liq.browser_disable', 'Turn off') : S('app.settings.liq.browser_enable', 'Turn on'))}</button>`;
    return `<div class="stack gap-8"><span class="t-ui">${esc(S('app.settings.liq.browser', 'Browser notifications'))}</span><span class="t-small">${esc(st)}</span></div>${btn}`;
  }
  function liqTgRow() {
    const tgOff = !!(CFG.features && CFG.features.telegram === false), ok = !!(LQ && LQ.tg_ok), linked = !!(TGS && TGS.linked), on = LQ_ED ? !!LQ_ED.tg : !(LQ && LQ.tg === false);
    const free = gate() !== 'open' && tier() === 'free';
    const st = tgOff ? S('app.telegram.unavailable', "The Telegram bot can't be reached right now. Every alert still shows up here on the site.")
      : ok ? (on ? S('app.settings.liq.tg_on', 'When Hyduo is closed, the bot checks your legs every 1–2 minutes.') : S('app.settings.liq.tg_off', 'Off: these alerts stay on the site.'))
      : free ? S('app.settings.liq.tg_gate', 'Telegram needs Holder: $50 of $HYDUO.') : S('app.settings.liq.tg_link', 'Once Telegram is linked, the bot sends these when Hyduo is closed.');
    const act = tgOff ? '' : ok ? `<button class="switch" type="button" data-btn="switch" role="switch" aria-checked="${on}" data-lqtg aria-label="${esc(S('app.settings.liq.tg', 'Telegram'))}"><span><i></i></span></button>`
      : free || linked ? '' : `<a class="btn btn--secondary" data-btn="secondary" href="/app/telegram" data-view="telegram">${esc(S('app.settings.telegram.cta', 'Link Telegram'))}</a>`;
    return `<div class="stack gap-8"><span class="t-ui tgl__t">${esc(S('app.settings.liq.tg', 'Telegram'))}<span class="tgl__b">${hb('holder')}</span></span><span class="t-small">${esc(st)}</span></div>${act}`;
  }
  function liqSecHtml() {
    if (!LQ_ED) { const l = lqLevels(); LQ_ED = { v: [l[0] != null ? String(+l[0]) : '', l[1] != null ? String(+l[1]) : ''], tg: !(LQ && LQ.tg === false), _touched: false }; }
    const f = (i, id, fb) => `<div class="grp" data-prox-group><label class="glabel" for="lq-${i}" data-prox="label">${esc(S(id, fb))}</label>
      <span class="field" data-prox="control"><input class="num" type="text" inputmode="decimal" autocomplete="off" id="lq-${i}" data-lq="${i}" value="${esc(LQ_ED.v[i])}" aria-describedby="lqh lqe-${i}"><span class="unit">%</span></span>
      <span class="hint hint--err" id="lqe-${i}" data-prox="hint" hidden></span></div>`;
    return `<h2 class="t-h3">${esc(S('app.settings.liq.title', 'Liquidation alerts'))}</h2><p class="t-body c-2">${esc(S('app.settings.liq.body', 'A ping each time one of your legs gets this close to its liquidation price.'))}</p>
      <div class="erow">${f(0, 'app.settings.liq.first', 'First alert')}${f(1, 'app.settings.liq.second', 'Second alert')}</div>
      <p class="hint" id="lqh">${esc(S('app.settings.liq.help', 'From 1 to 50%. Leave the second field empty for one alert.'))}</p>
      <ul class="rsn"><li><span class="lidot t-small">${dot('')}</span><span class="t-small">${esc(S('app.settings.liq.page', 'On this page: a banner and a short note.'))}</span></li></ul>
      <div class="tgl-row" id="lqNr">${liqNotifRow()}</div>
      <div class="tgl-row" id="lqTr">${liqTgRow()}</div>
      <div class="acts"><button class="btn btn--primary" type="button" data-btn="primary" data-lqsave>${esc(S('app.settings.liq.save', 'Save alerts'))}</button></div><p class="t-small" id="lqMsg" role="status" hidden></p>`;
  }
  function liqSec() { const el = $('#setLiq'); if (!el) return; el.innerHTML = liqSecHtml(); bindLiq(); }
  // the two channel rows are redrawn whole (their buttons are new elements each time, so nothing is bound twice)
  function liqRows() {
    const nr = $('#lqNr'), tr = $('#lqTr'); if (!nr || !tr) return;
    nr.innerHTML = liqNotifRow(); tr.innerHTML = liqTgRow();
    const nb = $('[data-lqn]', nr); if (nb) nb.addEventListener('click', async () => {
      if (nb.dataset.lqn === 'off') store.set('hd.liq.notify', false);
      else { let p = Notification.permission; if (p === 'default') { try { p = await Notification.requestPermission(); } catch { p = Notification.permission; } } store.set('hd.liq.notify', p === 'granted'); }
      liqRows();
    });
    const tb = $('[data-lqtg]', tr); if (tb) tb.addEventListener('click', () => { LQ_ED._touched = true; LQ_ED.tg = !LQ_ED.tg; liqRows(); const t2 = $('#lqTr [data-lqtg]'); if (t2) t2.focus(); });
  }
  const lqBad = (t) => { const n = parseNum(t); return !(isFinite(n) && n >= LQ_MIN && n <= LQ_MAX); };
  function lqMsg(t, err, ok) { const m = $('#lqMsg'); if (!m) return; m.textContent = t; m.hidden = !t; m.className = 't-small' + (err ? ' c-dn' : ok ? ' c-up' : ''); m.setAttribute('role', err ? 'alert' : 'status'); }
  function bindLiq() {
    const el = $('#setLiq'); if (!el) return;
    $$('input[data-lq]', el).forEach((i) => i.addEventListener('input', () => {
      LQ_ED._touched = true; const k = +i.dataset.lq; LQ_ED.v[k] = i.value;
      const bad = i.value.trim() === '' ? k === 0 : lqBad(i.value);
      i.closest('.field').classList.toggle('field--err', bad); if (bad) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid');
      const e = $('#lqe-' + k); if (e) { e.textContent = bad ? S('app.settings.liq.invalid', 'Enter a number from 1 to 50.') : ''; e.hidden = !bad; }
      if ($('#lqMsg') && !$('#lqMsg').hidden) lqMsg('');
    }));
    liqRows();
    const sv = $('[data-lqsave]', el); if (sv) sv.addEventListener('click', async () => {
      const a = (LQ_ED.v[0] || '').trim(), b = (LQ_ED.v[1] || '').trim();
      // an error is said once, under its field (never again under Save)
      const mark = (k, t) => { const i = $('#lq-' + k), e = $('#lqe-' + k); if (!i) return; i.closest('.field').classList.toggle('field--err', !!t); if (t) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid'); if (e) { e.textContent = t || ''; e.hidden = !t; } };
      const bad0 = !a || lqBad(a), bad1 = !!b && lqBad(b), inv = S('app.settings.liq.invalid', 'Enter a number from 1 to 50.');
      lqMsg(''); mark(0, bad0 ? inv : ''); mark(1, bad1 ? inv : '');
      if (bad0 || bad1) { const f = $('#lq-' + (bad0 ? 0 : 1)); if (f) f.focus(); return; }
      const lv = [parseNum(a), ...(b ? [parseNum(b)] : [])];
      if (lv.length === 2 && Math.abs(lv[0] - lv[1]) < LQ_STEP) { mark(1, S('app.settings.liq.invalid_gap', 'Set the two alerts at least 0.5% apart.')); const f = $('#lq-1'); if (f) f.focus(); return; }
      sv.disabled = true;
      try {
        const r = await W.call('/api/me/liq', { method: 'PUT', body: { levels: lv, tg: !!LQ_ED.tg } });
        LQ = { ...(LQ || {}), ...r }; LQ_ED = null; liqSec();
        lqMsg(S('app.settings.liq.saved', 'Saved · alerts at {levels}', { levels: lqLevels().map((x) => x + '%').join(', ') }), false, true);
        const s3 = $('#setLiq [data-lqsave]'); if (s3) s3.focus({ preventScroll: true });
        liqCheck(); if (view === 'positions') fillPositions();
      } catch (e) { lqMsg(e && e.status === 422 ? S('app.settings.liq.invalid', 'Enter a number from 1 to 50.') : errText(e), true); } finally { const s2 = $('#setLiq [data-lqsave]'); if (s2) s2.disabled = false; }
    });
  }

  // ---- toasts: fixed stack (bottom-right; above the tab bar on phones) — never moves the page ------------------------------------------
  function toast(t, m) {
    const box = $('#toasts'); if (!box || !t) return;
    const el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status');
    el.innerHTML = `${m ? coin(m) : dot('acc')}<span class="t-small c-1">${esc(t)}</span>`;
    const lq = $('[data-liq]', box); if (lq) box.insertBefore(el, lq); else box.appendChild(el);
    let old; while (box.querySelectorAll('.toast:not([data-liq])').length > 3 && (old = box.querySelector('.toast:not([data-liq])'))) old.remove();
    toastRoom(); requestAnimationFrame(() => el.classList.add('on'));
    setTimeout(() => { el.classList.remove('on'); setTimeout(() => el.remove(), 400); }, 6000);
  }
  window.PXA.toast = toast;
})();
