/* Hyduo — shared helpers for every page (landing, app, pair, token, faq, 404).
 * Logic (strings, API, polling, formatting, venue health, tiers, CA, calculator maths) is the proven layer carried over as is;
 * the markup helpers draw the ab-premium system (design/directions/ab-premium/SPEC.md). Data: only the engine's API (site/API.md).
 * Rates are % per hour, money is $ per hour on a leg size; no annualised number anywhere. Text: /strings.json only. */
(() => {
  'use strict';
  const RM = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  // ---- strings ------------------------------------------------------------------------------------------------------------------------
  let STR = {};
  try { if (window.PX_STR && typeof window.PX_STR === 'object') STR = flat(window.PX_STR); } catch { STR = {}; }
  const metaOf = (n) => { const m = document.querySelector('meta[name="' + n + '"]'); const v = m && m.content ? m.content.trim() : ''; return v && !/^__[A-Z_]+__$/.test(v) ? v : ''; };
  const BRAND_FB = metaOf('px:brand') || 'Hyduo';
  const brand = () => { const v = STR['brand.name']; return typeof v === 'string' && v.trim() && !/__/.test(v) ? v.trim() : BRAND_FB; };
  const handleOf = (v) => { if (/__[A-Z_]+__/.test(String(v || ''))) return ''; const m = String(v || '').trim().replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, '').replace(/^@/, '').replace(/[/?#].*$/, ''); return /^[A-Za-z0-9_]{1,15}$/.test(m) ? m : ''; };
  let XH = handleOf(metaOf('px:x'));
  const xUrl = () => 'https://x.com/' + XH;
  const liveOpen = () => { try { return TOK.gate === 'open' && typeof TOK.ca === 'string' && /^0x[0-9a-fA-F]{40}$/.test(TOK.ca.trim()); } catch { return false; } };
  // S('id', 'fallback', {n: 3}) — {name} placeholders filled from vars; «<id>.live» twins while the CA is out and the gate still open
  const S = (id, fb, vars) => {
    const lv = liveOpen() ? STR[id + '.live'] : null;
    let s = typeof lv === 'string' && lv.trim() ? lv : typeof STR[id] === 'string' && STR[id].trim() ? STR[id] : fb;
    if (s == null) s = id;
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
    return typeof s === 'string' ? s.replace(/\{brand\}|__BRAND__/g, brand()).replace(/@?__X_HANDLE__/g, XH ? '@' + XH : 'X').replace(/ · /g, '\u00a0·\u00a0').replace(/ \/ h\b/g, '\u00a0/\u00a0h').replace(/(\d) (h|min|s|UTC)\b/g, '$1\u00a0$2').replace(/ (\d{1,2}:\d{2})/g, '\u00a0$1').replace(/ a leg\b/g, '\u00a0a\u00a0leg') : s;
  };
  function applyStrings(root = document) {
    root.querySelectorAll('[data-s]').forEach((el) => { const v = STR[el.dataset.s]; if (typeof v === 'string' && v.trim()) { const t = S(el.dataset.s, v) + (el.dataset.s2 && STR[el.dataset.s2] ? ' ' + S(el.dataset.s2, '') : ''); if (el.textContent !== t) el.textContent = t; } });
    root.querySelectorAll('[data-s-aria]').forEach((el) => { const v = STR[el.dataset.sAria]; if (typeof v === 'string' && v.trim()) el.setAttribute('aria-label', S(el.dataset.sAria, v)); });
  }
  function unbrand(root) {
    if (!root) return;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) if (/__BRAND__|__X_HANDLE__/.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace(/__BRAND__/g, brand()).replace(/__X_HANDLE__/g, XH ? '@' + XH : '');
  }
  // token facts (GET /api/token: ca, gate, tiers_usd, delay_s) — read once per page before reveal, so badges are drawn in their launch state
  let TOK = { ca: null, gate: 'on', tiers_usd: { holder: 50, whale: 200 }, delay_s: { crypto: 300, rwa: 1800 } };
  const tokenP = fetch('/api/token', { headers: { accept: 'application/json' } }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    .then((t) => { if (t && typeof t === 'object') TOK = { ...TOK, ...t }; if (booted && (liveOpen() || caOf())) applyStrings(); return TOK; });   // CA known (gate on or open): redraw launch-state copy
  const token = () => TOK;
  const gateOpen = () => TOK.gate === 'open';
  const CA_RE = /^0x[0-9a-fA-F]{40}$/;
  const caOf = () => (typeof TOK.ca === 'string' && CA_RE.test(TOK.ca.trim()) ? TOK.ca.trim() : null);
  const openLine = () => S('landing2.tiers.open', '');
  const timeout = (ms) => new Promise((r) => setTimeout(r, ms));
  let booted = null;
  // boot(): the copy came with the page (strings.js, render-blocking like the CSS), so the first paint already has every word; data never
  // holds the page — every list shows skeletons of its final size and fills in place. /strings.json is still read once in the background:
  // if strings.js was left stale, the page redraws with the current copy (event px:strings).
  let bootDone; const whenBooted = new Promise((r) => { bootDone = r; });
  function boot() {
    if (booted) return booted;
    applyStrings();
    if (/__BRAND__|\{brand\}/.test(document.title)) document.title = document.title.replace(/__BRAND__|\{brand\}/g, brand());
    if (CH != null) chrome(CH);
    unbrand(document.body);
    booted = Promise.resolve();
    motion();
    bootDone();
    const pl = document.querySelector('link[rel=preload][href*="/strings.json"]');
    fetch(pl ? pl.href : '/strings.json').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => {
      if (!j || typeof j !== 'object') return;
      const f = flat(j); if (JSON.stringify(f) === JSON.stringify(STR)) return;
      STR = f; applyStrings(); if (CH != null) chrome(CH); unbrand(document.body); dispatchEvent(new Event('px:strings'));
    });
    tokenP.then(() => { if (liveOpen() || caOf() || TOK.gate !== 'open') { applyStrings(); if (CH != null) chrome(CH); unbrand(document.body); dispatchEvent(new Event('px:strings')); } });   // /api/token landed: every page redraws its launch-state bits (footer CA, tier chips, «until launch» copy)
    return booted;
  }
  function flat(o, pre = '', out = {}) {
    for (const [k, v] of Object.entries(o)) { const id = pre ? pre + '.' + k : k; if (v && typeof v === 'object' && !Array.isArray(v)) flat(v, id, out); else out[id] = v; }
    return out;
  }

  // ---- formatting ---------------------------------------------------------------------------------------------------------------------
  // a figure that rounds to zero carries no sign (never «−0.0000%», «−$0.00»); minus is always U+2212
  const pct = (x, d = 4) => { if (x == null || !isFinite(x)) return '—'; const t = Math.abs(x).toFixed(d); return (/^0\.?0*$/.test(t) ? '' : x > 0 ? '+' : '−') + t + '%'; };
  const usd = (x) => {
    if (x == null || !isFinite(x)) return '—';
    const a = Math.abs(x); const s = a >= 1000 ? Math.round(a).toLocaleString('en-US') : a >= 100 ? a.toFixed(0) : a.toFixed(2);
    return (x < 0 && !/^0\.?0*$/.test(s) ? '−$' : '$') + s;
  };
  // the colour of a money figure: accent only for money you collect (> $0.00), a loss in dn, zero in t-3 — never accent for ≤ 0
  const gc = (x) => (x == null || !isFinite(x) ? 'c-3' : Math.abs(x) < 0.005 ? 'c-3' : x > 0 ? 'c-acc' : 'c-dn');
  // the public size: every public page and /app signed out show $ / h on $10,000 a leg (SPEC §11); signed in = the main preset's size
  const PUB = 10000;
  const money = (n) => '$' + Number(n).toLocaleString('en-US');
  const kmoney = (n) => (n >= 1000 && n % 1000 === 0 ? '$' + n / 1000 + 'k' : money(n));
  // words inside a figure («over», «under») are set in sans (mono carries figures only)
  const wordsSans = (t) => esc(t).replace(/([A-Za-z]{3,})/g, (w) => (w === 'UTC' ? w : '<span class="sw">' + w + '</span>'));
  // hours as one figure in one role (no «over» / «under» words in another face on another baseline): 466 h, 12.5 h, <0.1 h
  const hrs = (h) => (h == null || !isFinite(h) ? '—' : h < 0.1 ? '<0.1\u00a0h' : (h >= 100 ? Math.round(h).toLocaleString('en-US') : h.toFixed(1)) + '\u00a0h');
  const mmss = (s) => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  const big = (x) => (x >= 1e9 ? '$' + (x / 1e9).toFixed(1) + 'B' : x >= 1e6 ? '$' + (x / 1e6).toFixed(1) + 'M' : x >= 1e3 ? '$' + (x / 1e3).toFixed(0) + 'K' : '$' + Math.round(x));
  let SKEW = 0;
  const nowS = () => Date.now() / 1000 + SKEW;
  const hmTxt = (sec, round = Math.round) => { const t = Math.max(0, round(sec / 60)), h = Math.floor(t / 60), m = t % 60;
    return h ? (m ? h + ' h ' + m + ' min' : h + ' h') : Math.max(1, m) + ' min'; };
  const ago = (t) => { const s = Math.max(0, nowS() - t); return s < 60 ? S('time.now', 'just now') : s < 86400 ? hmTxt(s, Math.floor) + ' ago' : Math.floor(s / 86400) + ' d ago'; };
  const dur = (s) => hmTxt(s);
  const clock = (t) => new Date(t * 1000).toISOString().slice(11, 16) + ' UTC';
  const REASON = { flipped: 'flipped', faded: 'faded', 'market gone': 'market closed', hold: 'hold time reached', 'not matched': 'markets no longer match', unmatched: 'markets no longer match' };
  const REASON_ID = { faded: ['app.alerts.reason.faded', 'faded'], flipped: ['app.alerts.reason.flipped', 'flipped'], 'market gone': ['app.alerts.reason.gone', 'market closed'],
    'not matched': ['app.alerts.reason.unmatched', 'markets no longer match'], unmatched: ['app.alerts.reason.unmatched', 'markets no longer match'] };
  const reasonTxt = (r) => (REASON_ID[r] ? S(...REASON_ID[r]) : (r || ''));
  const delayNote = (st) => {
    const p = st && Array.isArray(st.pairs) ? st.pairs.find((x) => x && x.delayed) : null; if (!p) return '';
    // the whole board: crypto runs 5 min behind, the other markets 30 — one number would be wrong for half the rows
    const ds = new Set(st.pairs.filter((x) => x && x.delayed).map((x) => +x.delay_s || 0)); if (ds.size > 1) return S('state.delayed_mixed', 'Free view · crypto 5 min late, all other markets 30 min late · real-time for holders');
    const min = Math.round((+p.delay_s || 0) / 60);
    return p.as_of ? S('state.delayed', 'Free view · numbers as of {time} UTC ({min} min delay)', { time: clock(p.as_of).replace(' UTC', ''), min })
      : S('state.delayed_wait', 'Free view · numbers appear {min} min after a restart', { min });
  };
  const venueState = (x, age) => (!x ? 'unknown' : x.read_ever === false || age == null || !isFinite(age) ? 'down'
    : x.ok && !x.stale && age < 90 ? 'live' : age < 90 ? 'retrying' : 'down');
  const vAge = (x, fetchedAt) => (!x || x.age_s == null || !isFinite(+x.age_s) ? null : Math.round(+x.age_s + Math.max(0, Date.now() / 1000 - (fetchedAt || Date.now() / 1000))));
  const venueDownTxt = (k, x, fetchedAt, name) => {
    const vn = name || VN[k];
    if (x && x.read_ever === false) return S('state.venue.not_read', '{venue} not read yet', { venue: vn });
    const at = x && (x.as_of || x.read_at) ? +(x.as_of || x.read_at) : x && x.age_s != null && isFinite(+x.age_s) && fetchedAt ? fetchedAt - +x.age_s : null;
    if (at && x && x.age_s != null && +x.age_s < 90) return vn + ' · ' + S('app2.top.stale', 'Retrying · last read {time} UTC', { time: clock(at).replace(' UTC', '') });
    return at ? S('app.top.venue_stale', "{venue} isn't responding · last data {time} UTC · retrying", { venue: vn, time: clock(at).replace(' UTC', '') })
      : S('state.error.venue', "{venue} isn't responding. Its numbers are paused until it's back.", { venue: vn });
  };
  const venuesLive = (st, fetchedAt) => { if (st && typeof st.data_ok === 'boolean') return st.data_ok; const v = st && st.venues; if (!v) return false; return ['hl', 'lt'].every((k) => v[k] && !v[k].stale && venueState(v[k], vAge(v[k], fetchedAt)) === 'live'); };
  const pairStaleTxt = (p) => { const d = p && (p.hl_venue || (p.hl && p.hl.venue)); const name = d && d !== 'Hyperliquid' ? d : null;
    const hlBad = p && p.hl && p.hl.read_at && p.lt && p.lt.read_at ? +p.hl.read_at <= +p.lt.read_at : true;
    return venueDownTxt(hlBad ? 'hl' : 'lt', { read_at: p && p.read_at, age_s: p && p.age_s }, null, hlBad && name ? name : null); };
  const engineStall = (st, fetchedAt) => {
    if (!st) return '';
    const lastAt = () => nowS() - (+st.cycle_age_s || 0) - Math.max(0, Date.now() / 1000 - (fetchedAt || Date.now() / 1000));
    if (typeof st.engine_paused === 'boolean') return st.engine_paused ? S('state.engine_paused', 'Our data stopped updating · last update {ago}.', { ago: ago(lastAt()) }) : '';
    if (st.cycle_age_s == null || !isFinite(+st.cycle_age_s)) return '';
    const lim = (st.rules && +st.rules.live_age_s) || 90, age = +st.cycle_age_s + Math.max(0, Date.now() / 1000 - (fetchedAt || Date.now() / 1000));
    if (age <= lim) return '';
    const v = st.venues || {}; if (['hl', 'lt'].some((k) => v[k] && v[k].err)) return '';
    return S('state.engine_paused', 'Our data stopped updating · last update {ago}.', { ago: ago(nowS() - age) });
  };
  const partialTxt = (st) => { const h = st && st.venues && st.venues.hl; return h && Array.isArray(h.down_dexes) && h.down_dexes.length ? VN.hl + ' · ' + S('app.top.venue_partial', 'some markets not responding') : ''; };
  const startingTxt = () => S('state.starting', 'Starting up · live data in a few seconds');

  // ---- the API ------------------------------------------------------------------------------------------------------------------------
  const PUBLIC_VIEW = /^\/api\/(state|alerts|pair\/)/;
  async function api(path, opt = {}) {
    let auth = {};
    if (PUBLIC_VIEW.test(path) && window.PXW && PXW.authHeaders && !(opt.headers && (opt.headers.authorization || opt.headers['x-dev-wallet']))) { try { auth = (await PXW.authHeaders()) || {}; } catch { auth = {}; } }
    const signal = opt.signal || (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15e3) : undefined);
    const r = await fetch(path, { ...opt, signal, headers: { accept: 'application/json', ...auth, ...(opt.headers || {}) } });
    let body = null; try { body = await r.json(); } catch { /* empty or not JSON */ }
    if (body && typeof body === 'object' && +body.served_at > 1e9) SKEW = +body.served_at - Date.now() / 1000;
    if (!r.ok) throw Object.assign(new Error('http ' + r.status), { status: r.status, body });
    return body;
  }
  const pre = {};
  let cfgP = null;
  const config = () => cfgP || (cfgP = api('/api/config').catch((e) => { cfgP = null; throw e; }));
  const prefetch = (path) => { const p = api(path); p.catch(() => {}); return (pre[path] = p); };
  const fresh = (path) => { const p = pre[path]; if (p) { delete pre[path]; return p; } return api(path); };
  function poll(fn, ms) {
    let t = null;
    const run = async () => { clearTimeout(t); try { await fn(); } catch { /* the page shows its own calm state */ } t = setTimeout(run, ms); };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) run(); });
    run();
    return run;
  }

  // ---- icons: coin (logo on an ink disc, or the ticker on the same disc — the slot always exists), venues, the network, UI glyphs -----
  const INI = { XCU: 'Cu', XAU: 'Au', XAG: 'Ag', XPT: 'Pt', XPD: 'Pd', NATGAS: 'NG', BRENTOIL: 'BR', WTI: 'WTI', PAXG: 'PAX', EURUSD: '€', GBPUSD: '£', USDJPY: '¥', US500: '500', US100: '100' };
  const DEX = { XYZ: 'xyz', EntropyIO: 'io', Paragon: 'para' };
  const LIGHT = new Set(['MEGA', 'FARTCOIN', 'ANTHROPIC', 'NEAR', 'ONDO', 'SPCX']);
  const FIT = new Set(['IREN', 'INTC', 'WLFI', 'HYPE']);   // wordmark logos: the whole mark inside the disc (never cropped by the circle)
  const EXTRA = { USDC: '/icons/USDC.svg', HYDUO: '/icons/HYDUO.svg' };
  // coin(m, size) — size: 'row' (32) · 'card' (40 / 48) · 'hero' (48 / 56 / 64); the context marker sits on the card / hero container
  function coin(m, size = 'row') {
    const sym = String((m && m.sym) || m || '');
    const f = EXTRA[sym] || ((window.PX_ICONS || {})[sym] ? '/icons/' + window.PX_ICONS[sym] : null);
    const cls = 'coin' + (size === 'card' ? ' coin--card' : size === 'hero' ? ' coin--hero' : '') + (LIGHT.has(sym) ? ' coin--light' : '') + (FIT.has(sym) ? ' coin--fit' : '');
    if (f) return `<span class="${cls}" data-ticker-icon><img src="${f}" alt="" width="64" height="64" loading="lazy" decoding="async"></span>`;
    const ini = INI[sym] || sym.replace(/^1000|^k(?=[A-Z])/, '').replace(/USD$/, '').slice(0, 3) || '?';
    return `<span class="${cls}" data-ticker-icon><span class="ini" aria-hidden="true" data-ini="${esc(ini)}"></span></span>`;
  }
  const tokenIcon = (size = 'row') => coin({ sym: 'HYDUO' }, size);
  // the deployer's short name as perpDexs publishes it (the «xyz» of «xyz:NVDA», any HIP-3 dex); the tip carries its full name (hl.venue).
  // Rows without the market name read it from the pair key («xyz_NVDA--NVDA»), then from the full name (DEX).
  const dexOf = (m) => { const n = String((m && ((m.hl && m.hl.name) || m.hl_name)) || ''), i = n.indexOf(':');
    const d = i > 0 ? n.slice(0, i) : n ? '' : ((/^([a-z0-9]{1,16})_[A-Za-z0-9]+--/.exec(String((m && m.key) || '')) || [])[1] || '');
    return /^[a-z0-9]{1,16}$/.test(d) ? d : (m && DEX[m.hl_venue || (m.hl && m.hl.venue)]) || null; };
  // a HIP-3 dex chip shows only where it tells two markets with the same name apart (pairs given, else the list bk last saw)
  const dex = (m, pairs) => { const d = dexOf(m); if (!d) return '';
    const ps = pairs || DUPS.src; if (!ps || !dupSet(ps).has(labelText(m))) return '';
    const t = S('tip.dex', 'Hyperliquid lists this market more than once. This label tells the two apart.', { dex: m.hl_venue || (m.hl && m.hl.venue) || d }).replace(/HIP-(\d)/g, 'HIP\u2011$1');
    // a chip shows at most 5 characters (perpDexs names today are 2–4); a longer one is cut to 4 + «…», whole in the tip and label
    return `<span class="dex" data-tip="${esc(t)}" role="img" aria-label="${esc(d + ' (' + t + ')')}">${esc(d.length > 5 ? d.slice(0, 4) + '\u2026' : d)}</span>`; };
  const VN = { hl: 'Hyperliquid', lt: 'Lighter' };
  const VSRC = { hl: '/img/hyperliquid.svg', lt: '/img/lighter.svg' };
  // the exchange's official white mark; named = its name is printed right after it (then the mark is decoration)
  const venue = (v, named, size = '') => `<span class="vm${size ? ' vm--' + size : ''}"><img src="${VSRC[v]}" alt="${named ? '' : VN[v]}" width="20" height="20"></span>`;
  const vname = (v, size = '') => `<span class="row gap-8">${venue(v, 1, size)}<span>${VN[v]}</span></span>`;
  const NET = `<img class="netmark" src="/img/elysium.svg" alt="" width="24" height="24">`;
  // «Built on [Elysium mark] Elysium»: the words are the copy (hero.built / footer.built / token.where.built); the mark sits before «Elysium»
  const built = (id, cls = '') => { const t = S(id, 'Built on Elysium'); const i = t.lastIndexOf('Elysium');
    return i < 0 ? `<span${cls ? ` class="${cls}"` : ''}>${esc(t)}</span>` : `<span class="net row gap-8${cls ? ' ' + cls : ''}"><span>${esc(t.slice(0, i).trim())}</span>${NET}<span>${esc(t.slice(i))}</span></span>`; };
  // a marketer line with [HL] / [L] where the exchange's mark goes
  // (a mark followed by its name is one nowrap unit: «[HL]» never ends a line with «Hyperliquid» on the next)
  const marksH = (t) => esc(t).replace(/\[HL\](\s*)Hyperliquid/g, (m, sp) => `<span class="nw">${venue('hl', 1)}${sp}Hyperliquid</span>`).replace(/\[L\](\s*)Lighter/g, (m, sp) => `<span class="nw">${venue('lt', 1)}${sp}Lighter</span>`).replace(/\[HL\]/g, venue('hl')).replace(/\[L\]/g, venue('lt'));
  const marks = (t) => String(t).split(/(\[HL\]|\[L\])/).map((x, i, a) => (x === '[HL]' ? venue('hl', /^\s*Hyperliquid/.test(a[i + 1] || '')) : x === '[L]' ? venue('lt', /^\s*Lighter/.test(a[i + 1] || '')) : x ? `<span>${esc(x)}</span>` : '')).join('');
  const IC = {
    search: '<circle cx="9" cy="9" r="5.5"/><path d="m13.2 13.2 3.8 3.8"/>',
    close: '<path d="M5 5l10 10M15 5 5 15"/>',
    menu: '<path d="M3 7h14M3 13h14"/>',
    plus: '<path d="M10 4v12M4 10h12"/>',
    left: '<path d="M12 4 6 10l6 6"/>', right: '<path d="m8 4 6 6-6 6"/>',
    arrow: '<path d="M4 10h12M11 5l5 5-5 5"/>',
    ext: '<path d="M8 4H4v12h12v-4M11 4h5v5M16 4 9 11"/>',
    copy: '<rect x="7" y="7" width="9" height="9" rx="1"/><path d="M4 13V4h9"/>',
    lock: '<rect x="4.5" y="9" width="11" height="8" rx="1"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/>',
    check: '<path d="m5 10.5 3.2 3.2L15 7"/>',
    alerts: '<path d="M10 3a5 5 0 0 0-5 5v3.5L3.5 14h13L15 11.5V8a5 5 0 0 0-5-5zM8 16.5a2 2 0 0 0 4 0"/>',
    pairs: '<rect x="3" y="3" width="14" height="14" rx="1"/><path d="M3 8h14M8 8v9"/>',
    pos: '<path d="M3 14l4-4 3 3 7-7"/><path d="M13 6h4v4"/>',
    presets: '<path d="M4 6h12M4 10h12M4 14h12"/><circle cx="7" cy="6" r="1.6"/><circle cx="13" cy="10" r="1.6"/><circle cx="9" cy="14" r="1.6"/>',
    more: '<circle cx="5" cy="10" r="1.2"/><circle cx="10" cy="10" r="1.2"/><circle cx="15" cy="10" r="1.2"/>',
    tg: '<path d="M17 3.5 2.5 9.2l5.2 1.8 1.8 5.5 2.9-3.1 3.6 2.6z"/><path d="M7.7 11 17 3.5"/>',
    settings: '<circle cx="10" cy="10" r="2.6"/><path d="M10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M4.7 15.3l1.6-1.6M13.7 6.3l1.6-1.6"/>',
    token: '<circle cx="10" cy="10" r="7"/><path d="M10 6v8M7.8 8h3.6a1.5 1.5 0 0 1 0 3H8.6a1.5 1.5 0 0 0 0 3h3.6"/>',
    help: '<circle cx="10" cy="10" r="7"/><path d="M8 8a2 2 0 1 1 2.6 1.9c-.6.2-.6.7-.6 1.3M10 14v.01"/>',
    wallet: '<rect x="2.5" y="5" width="15" height="11" rx="1"/><path d="M2.5 8h15M13 11.5h1.5"/>',
  };
  const ic = (k, cls = 'ui') => `<svg class="${cls}" viewBox="0 0 20 20" aria-hidden="true">${IC[k] || ''}</svg>`;
  const GHMARK = '<svg class="ui" viewBox="0 0 24 24" aria-hidden="true" style="fill:currentColor;stroke:none"><path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.19-3.08-.12-.29-.52-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.58.23 2.75.11 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.38-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5z"/></svg>';
  const GHURL = 'https://github.com/hyduo/hyduo';
  const XMARK = '<svg class="ui" viewBox="0 0 24 24" aria-hidden="true" style="fill:currentColor;stroke:none"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>';
  const MARK = '<svg viewBox="0 0 32 32" aria-hidden="true"><path class="mk-l" d="M14 4a12 12 0 0 0 0 24z"/><rect class="mk-gap" x="15" y="8" width="2" height="16"/><path class="mk-r" d="M18 8a12 12 0 0 1 0 24z"/></svg>';
  const brandLink = (href = '/') => `<a class="brand" href="${href}" aria-label="${esc(S('a11y.brand_home', '{brand}, home'))}">${MARK}<span class="t-brand" aria-hidden="true"><span class="hy">hy</span>duo</span></a>`;
  const dot = (kind = '', pulse = false) => `<span class="dot${kind ? ' dot--' + kind : ''}${pulse ? ' pulse loop' : ''}" data-dot aria-hidden="true"></span>`;

  // ---- Long / Short: a tag (word + ↗/↘ shape, never colour alone) and the compact pair «L [mark] S [mark]» -----------------------------
  const sideWord = (dir) => S('app.positions.side.' + dir, dir === 'long' ? 'Long' : 'Short');
  const tag = (dir) => `<span class="tag tag--${dir}"><span aria-hidden="true">${dir === 'long' ? '↗' : '↘'}</span><span>${esc(sideWord(dir))}</span></span>`;
  const other = (v) => (v === 'hl' ? 'lt' : 'hl');
  const legsWords = (long) => S('app.alerts.legs_aria', 'Long on {long_venue}, short on {short_venue}', { long_venue: VN[long], short_venue: VN[other(long)] });
  // the compact pair «↗ Long [mark] · ↘ Short [mark]» (app.alerts.legs_short = «Long {long} · Short {short}»): the side words carry the
  // arrow shape (never colour alone), each mark follows its side
  const legs = (long) => {
    const parts = S('app.alerts.legs_short', 'Long {long} · Short {short}').split(/(\{long\}|\{short\})/);
    let w = 0;
    const word = (t) => { const dir = w++ === 0 ? 'long' : 'short'; return `<span class="legs__w legs__w--${dir}"><span aria-hidden="true">${dir === 'long' ? '↗' : '↘'}</span><span class="legs__t">${esc(t)}</span></span>`; };
    const html = parts.map((x) => (x === '{long}' ? venue(long) + '</span>' : x === '{short}' ? venue(other(long)) + '</span>' : x.split('·').map((t) => (t.trim() ? '<span class="legs__g">' + word(t.trim()) : '')).join(''))).join('');
    return `<span class="legs t-label" role="img" aria-label="${esc(legsWords(long))}" data-tip="${esc(legsWords(long))}">${html}</span>`;
  };
  // the tip for marks and short tags: hover on a mouse, tap on touch — a fixed layer above the element, never moves the page
  (function tips() {
    let tip = null, t = null, cur = null;
    const place = (el) => { const r = el.getBoundingClientRect();
      tip.style.left = Math.round(Math.min(Math.max(16, r.left + r.width / 2 - 140), innerWidth - 296)) + 'px'; tip.style.top = Math.round(r.top - 8) + 'px'; };
    const show = (el, timed) => {
      if (!tip) { tip = document.createElement('div'); tip.className = 'tipl t-small'; tip.setAttribute('role', 'tooltip'); document.body.appendChild(tip); }
      cur = el; tip.textContent = el.dataset.tip; place(el); tip.classList.add('on'); clearTimeout(t); if (timed) t = setTimeout(hide, 2600);
    };
    const hide = () => { clearTimeout(t); cur = null; if (tip) tip.classList.remove('on'); };
    document.addEventListener('pointerover', (e) => { if (e.pointerType !== 'mouse') return; const el = e.target.closest && e.target.closest('[data-tip]'); if (el) show(el, false); }, { passive: true });
    document.addEventListener('pointerout', (e) => { if (e.pointerType === 'mouse' && e.target.closest && e.target.closest('[data-tip]')) hide(); }, { passive: true });
    document.addEventListener('pointerdown', (e) => { const el = e.target.closest && e.target.closest('[data-tip]'); if (el && e.pointerType !== 'mouse') show(el, true); else hide(); }, { passive: true });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cur) hide(); });
    // keyboard: a focusable element with a tip shows it while it has the focus
    document.addEventListener('focusin', (e) => { const el = e.target; if (el && el.dataset && el.dataset.tip && el.matches(':focus-visible')) show(el, false); });
    document.addEventListener('focusout', (e) => { if (cur && e.target === cur) hide(); });
    addEventListener('scroll', () => { if (cur) hide(); }, { passive: true });
  })();
  // a11y: every link that opens a new tab says so (one hidden note referenced by aria-describedby)
  (function newTabs() {
    let note = null;
    const pass = () => document.querySelectorAll('a[target="_blank"]:not([data-nt])').forEach((a) => {
      a.dataset.nt = '1'; if (a.closest('#privy-root')) return;
      const t = S('a11y.new_tab', '(opens in a new tab)');
      if (!note) { note = document.createElement('span'); note.id = 'nt-note'; note.className = 'sr'; note.hidden = true; document.body.appendChild(note); }
      note.textContent = t;
      a.setAttribute('aria-describedby', ((a.getAttribute('aria-describedby') || '') + ' nt-note').trim());
    });
    let q = 0; new MutationObserver(() => { if (!q) q = requestAnimationFrame(() => { q = 0; pass(); }); }).observe(document.documentElement, { childList: true, subtree: true });
  })();
  const labelText = (m) => { const k = 'labels.short.' + String(m.sym || '').toLowerCase(); return typeof STR[k] === 'string' && STR[k].trim() ? STR[k] : (m.label || m.sym || ''); };
  const label = (m) => esc(labelText(m));
  const pairUrl = (key) => '/pair/' + encodeURIComponent(key);
  const tradeUrl = (v, m) => v === 'hl'
    ? 'https://app.hyperliquid.xyz/trade/' + encodeURIComponent((m.hl && m.hl.name) || m.hl_name || m.sym)
    : 'https://app.lighter.xyz/trade/' + encodeURIComponent((m.lt && m.lt.name) || m.lt_sym || m.sym);
  // the class name; with the market's symbol an fx-class market is named singly: an index (US500, US100) or FX (EURUSD, USDJPY)
  const CLSN = (c, sym) => (c === 'fx' && sym ? (/^[A-Z]{6}$/.test(String(sym)) ? S('landing4.tag.fx_one', 'FX') : S('landing4.tag.index', 'Index'))
    : S('landing4.tag.' + c, { crypto: 'Crypto', stock: 'Stock', commodity: 'Commodity', fx: 'Indices & FX' }[c] || c || ''));

  // steady: 24 ticks, one per settled hour; the lit ones paid in the current direction (stab = {hours, held})
  function steady(sb, n = 24) {
    if (!sb || !sb.hours) return '';
    const h = Math.min(n, +sb.hours || 0), held = Math.min(h, +sb.held || 0);
    let r = ''; for (let i = 0; i < n; i++) r += `<rect x="${i * 4}" y="0" width="2" height="16"${i < held ? ' class="on"' : ''}${i >= h ? ' opacity=".35"' : ''}/>`;
    return `<svg class="steady" viewBox="0 0 ${n * 4 - 2} 16" preserveAspectRatio="none" data-chart role="img" aria-label="${esc(S('steady.full', 'Same side: {held} of the last {hours} h', { held, hours: h }))}">${r}</svg>`;
  }
  // the cell form is a figure in the num role: «20/24 h» (a mono «of» read as letter-spaced; r4 pages #12); the full sentence stays in aria
  const steadyTxt = (sb) => (sb && sb.hours ? sb.held + '/' + sb.hours + '\u00a0h' : '—');
  // a thin sparkline of the gap over settled hours (hours = [{ts, net}])
  function spark(hours, w = 120, h = 32) {
    const v = (hours || []).map((x) => +x.net).filter(isFinite); if (v.length < 2) return '';
    const mn = Math.min(0, ...v), mx = Math.max(...v), rg = mx - mn || 1;
    const pts = v.map((y, i) => [(i / (v.length - 1)) * w, h - 2 - ((y - mn) / rg) * (h - 4)]);
    const d = 'M' + pts.map((p) => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L');
    return `<svg class="spark" data-chart viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${d} L${w} ${h} L0 ${h}Z" fill="var(--acc-tint)" stroke="none"/><path d="${d}" fill="none" stroke="var(--acc)" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
  }

  // ---- tiers: what each feature needs; the chip says the launch state (before launch: «Whale after launch», accent edge) ---------------
  const NEED = { realtime: 'holder', telegram: 'holder', preset2: 'holder', threshold: 'holder', preset6: 'whale', oneclick: 'whale', autoclose: 'whale', holdtime: 'whale' };
  const TIER_NAME = { free: 'Free', holder: 'Holder', whale: 'Whale' };
  const tierName = (t) => S('tier.' + t, TIER_NAME[t] || t);
  const badgeTitle = (tier) => (gateOpen() ? S('tier.badge.prelaunch_title', 'Open to everyone now. After launch, it is a {tier} feature.', { tier: tierName(tier) })
    : S('tier.badge.title', '{tier} feature · see the token page', { tier: tierName(tier) }));
  const badgeText = (tier) => (gateOpen() ? S('tier.badge.prelaunch', '{tier} after launch', { tier: tierName(tier) }) : tierName(tier));
  // a tier chip that is a link to /token (rows, panels) and the same chip as a plain span (inside a button or a link)
  const badge = (tier) => `<a class="tierl" href="/token" data-tip="${esc(badgeTitle(tier))}"><span class="tier ${gateOpen() ? 'tier--open' : 'tier--' + tier}">${esc(badgeText(tier))}</span></a>`;
  const hbIn = (tier) => `<span class="tier ${gateOpen() ? 'tier--open' : 'tier--' + tier}">${esc(badgeText(tier))}</span>`;
  const chipFor = (tier) => `<span class="tier tier--${tier}">${esc(tierName(tier))}</span>`;

  // ---- rolling digits: on change each digit slides to its value (600 ms, 40 ms apart); at rest the figure is plain text ---------------
  function roll(el, text, delay = 0) {
    if (!el) return;
    const prev = el.dataset.val; el.dataset.val = text;
    if (RM || prev == null || document.visibilityState !== 'visible' || typeof Element.prototype.animate !== 'function' || !/\d/.test(text)) { el.textContent = text; return; }
    el.innerHTML = `<span class="sr">${esc(text)}</span>` + [...text].map((ch) => /\d/.test(ch)
      ? `<span class="roll__c" aria-hidden="true"><span class="roll__w">${ch}</span><span class="roll__s">${'0123456789'.split('').map((d) => `<span>${d}</span>`).join('')}</span></span>`
      : `<span aria-hidden="true">${esc(ch)}</span>`).join('');
    el.classList.add('roll');
    const strips = $$('.roll__s', el); let left = strips.length;
    const done = () => { if (el.dataset.val === text) { el.textContent = text; el.classList.remove('roll'); } };
    strips.forEach((s, i) => {
      const d = +s.parentElement.firstChild.textContent;
      try { const a = s.animate([{ transform: 'translateY(0)' }, { transform: `translateY(-${d * 10}%)` }], { duration: 600, delay: delay + i * 40, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'forwards' });
        a.onfinish = () => { if (--left <= 0) done(); }; } catch { done(); }
    });
    setTimeout(done, delay + strips.length * 40 + 900);
  }
  const rollSet = (el, text, delay) => { if (el && el.dataset.val !== text) roll(el, text, delay); };

  // ---- the hourly payment: both exchanges pay at the top of each hour (UTC), on the server's clock ------------------------------------
  const toFunding = () => 3600 - (Math.floor(nowS()) % 3600);
  // a freshly drawn «--:--» gets the real mm:ss before the frame is painted (a MutationObserver runs before rendering): the markup stays
  // stable for put()'s compare (no redraw every second), and nobody ever sees the placeholder
  new MutationObserver(() => { for (const e of document.querySelectorAll('.cd')) if (e.textContent === '--:--') e.textContent = mmss(toFunding() % 3600); }).observe(document.documentElement, { childList: true, subtree: true });
  function countdown(sel) { const put = () => $$(sel).forEach((e) => { const t = mmss(toFunding() % 3600); if (e.textContent !== t) e.textContent = t; }); put(); setInterval(put, 1000); }
  const cdWords = () => { const s = toFunding() % 3600; return (s < 60 ? S('app.countdown.soon', 'in under a minute') : S('app.countdown.min', 'in {n} min', { n: Math.ceil(s / 60) })).replace(/ /g, ' '); };
  setInterval(() => $$('.cdw').forEach((e) => { const t = cdWords(); if (e.textContent !== t) e.textContent = t; }), 1000);

  // ---- motion: reveals once in view; loops pause off-screen; reduced motion = everything at rest --------------------------------------
  let revIO = null, loopIO = null;
  function motion(root = document) {
    const rv = $$('.rv:not(.in)', root);
    if (RM || !('IntersectionObserver' in window)) rv.forEach((e) => e.classList.add('in'));
    else {
      revIO = revIO || new IntersectionObserver((es) => es.forEach((x) => { if (x.isIntersecting) { x.target.classList.add('in'); revIO.unobserve(x.target); } }), { rootMargin: '0px 0px -10% 0px' });
      rv.forEach((e) => { if (e.dataset.st) e.style.transitionDelay = (+e.dataset.st * 80) + 'ms'; revIO.observe(e); });
    }
    loops(root);
  }
  // every element with an infinite CSS loop carries .loop; off-screen it gets .is-off (animation-play-state: paused)
  function loops(root = document) {
    if (!('IntersectionObserver' in window)) return;
    // a small loop (a 48 px flow channel) runs only while it is wholly on screen — half in view, its moving parts would run off-screen;
    // a big one (a painting layer, larger than any screen) runs while any of it shows
    loopIO = loopIO || new IntersectionObserver((es) => es.forEach((x) => { const r = x.boundingClientRect, big = r.height > innerHeight / 2 || r.width > innerWidth;
      x.target.classList.toggle('is-off', !(x.isIntersecting && (big || x.intersectionRatio >= 0.99))); }), { rootMargin: '0px', threshold: [0, 0.99] });
    $$('.loop:not([data-lo])', root).forEach((e) => { e.dataset.lo = '1'; e.classList.add('is-off'); loopIO.observe(e); });
  }
  const mo = new MutationObserver(() => { if (mo.q) return; mo.q = requestAnimationFrame(() => { mo.q = 0; loops(); if (booted) $$('.rv:not(.in):not([data-ro])').forEach((e) => { e.dataset.ro = '1'; motion(e.parentElement || document); }); }); });
  mo.observe(document.documentElement, { childList: true, subtree: true });

  // ---- live region, copy, CA slot -------------------------------------------------------------------------------------------------------
  let liveEl = null, sayT = null;
  function say(t) {
    if (!liveEl) { liveEl = document.createElement('div'); liveEl.className = 'sr sr--fixed'; liveEl.setAttribute('role', 'status'); liveEl.setAttribute('aria-live', 'polite'); document.body.appendChild(liveEl); }
    clearTimeout(sayT); liveEl.textContent = ''; sayT = setTimeout(() => { liveEl.textContent = t; }, 60);
  }
  async function copyText(t, btn, done, spoken) {
    try { await navigator.clipboard.writeText(t); } catch { return; }
    say(spoken || done);
    if (!btn) return; const lb = btn.querySelector('[data-cl]') || btn; const was = lb.textContent; lb.textContent = done; setTimeout(() => { lb.textContent = was; }, 1600);
  }
  // the contract address is always shown in full (42 characters, never «0x2684…a790af»): it breaks after 22 characters where the line is narrow
  const addrHtml = (a) => `<span class="addr addr--ca t-num" translate="no">${esc(a.slice(0, 22))}<wbr>${esc(a.slice(22))}</span>`;
  // CA slot: before launch «Posted at launch» (never an invented address) + a disabled Copy; after launch the address + Copy
  function caSlot(noLabel) {
    const ca = caOf();
    return `<div class="ca"><div class="stack gap-8">${noLabel ? '' : `<span class="t-label">${esc(S('tiers.ca.label', 'Contract address'))}</span>`}
      ${ca ? addrHtml(ca) : `<span class="t-ui">${esc(S('tiers.ca.placeholder', 'Posted at launch'))}</span>`}</div>
      <button class="btn btn--row" type="button" data-btn="row" data-copyca ${ca ? '' : 'disabled'} aria-label="${esc(S('a11y.ca.copy', 'Copy the contract address'))}">${ic('copy')}<span data-cl>${esc(S('tiers.ca.copy', 'Copy'))}</span></button></div>`;
  }
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-copyca]'); if (b && caOf()) { e.preventDefault(); copyText(caOf(), b, S('tiers.ca.copied', 'Copied'), S('a11y.ca.copied', 'Contract address copied')); } });
  const nbh = (html) => String(html).replace(/(^|[\s(>])([A-Za-z0-9]+-[A-Za-z0-9]+)(?=[\s.,;:)<]|$)/g, '$1<span class="nw">$2</span>');
  // «$HYDUO» in a short line stands next to its icon (where there is a ticker there is an icon)
  const withToken = (html, size = 'row') => `<span class="row gap-12">${tokenIcon(size)}<span>${html}</span></span>`;

  // ---- the public shell: header (transparent, over the painting), phone menu sheet, footer with the painted frieze ---------------------
  let CH = null;
  function chrome(here) {
    const first = CH == null; CH = here;
    const home = here === 'home';
    const h = $('header.pbar');
    const nav = [['/#how', 'nav.how', 'How it works', 'how'], ['/app/pairs', 'nav.pairs', 'All markets', 'pairs'], ['/token', 'nav.token', 'Token', 'token'], ['/faq', 'nav.faq', 'FAQ', 'faq'], ['/roadmap', 'nav.roadmap', 'Roadmap', 'roadmap'], ['/developers', 'nav.developers', 'Developers', 'developers']];
    const link = ([href, id, fb, k], cls) => `<a class="${cls}" href="${home && href === '/#how' ? '#how' : href}"${here === k ? ' aria-current="page"' : ''}>${esc(S(id, fb))}</a>`;
    if (h) h.innerHTML = `<div class="wrap pbar__in">${brandLink('/')}
      <nav class="pbar__nav" aria-label="${esc(S('a11y.nav.main', 'Main'))}">${nav.map((n) => link(n, 'pbar__a t-ui')).join('')}</nav>
      <span class="pbar__sp"></span>
      ${XH ? `<a class="btn btn--icon pbar__x" data-btn="icon" href="${xUrl()}" target="_blank" rel="noopener" aria-label="${esc(S('foot.x', 'Follow on X'))}">${XMARK}</a>` : ''}
      <a class="btn btn--primary pbar__open" data-btn="primary" href="/app">${esc(S('nav.open_app', 'Open app'))}</a>
      <button class="btn btn--icon pbar__menu" type="button" data-btn="icon" aria-expanded="false" aria-controls="msheet" aria-haspopup="dialog" aria-label="${esc(S('nav.menu', 'Menu'))}">${ic('menu')}</button></div>`;
    if (h) menu(h, nav, link);
    const f = $('footer.foot');
    const ca = caOf();
    // c9: /pair's ticket says «Funding resets every hour and can flip. Each leg liquidates on its own exchange.» (pair.risk); its footer keeps only the rest
    // brand + one line + «Built on Elysium» (nothing under the badge saying the same) · two link columns of four (App · All markets · Token · FAQ · Roadmap | Developers · GitHub · Telegram bot · X) · the CA · legal (the network line is the badge)
    if (f) f.innerHTML = `${here === 'notfound' ? '' : '<div class="frieze" aria-hidden="true"></div>'}
      <div class="wrap"><div class="g foot__cols">
        <div class="stack gap-16" style="--ct:1/5;--cd:1/5">${brandLink('/')}<p class="t-small">${esc(S('footer.tagline', ''))}</p>${built('footer.built', 't-small')}</div>
        <nav class="foot__links" style="--c:1/3;--ct:5/7;--cd:6/8" aria-label="${esc(S('a11y.nav.footer', 'Site links'))}"><a class="t-ui" href="/app">${esc(S('footer.links.app', 'App'))}</a><a class="t-ui" href="/app/pairs">${esc(S('footer.links.pairs', 'All markets'))}</a><a class="t-ui" href="/token">${esc(S('footer.links.token', 'Token'))}</a><a class="t-ui" href="/faq">${esc(S('footer.links.faq', 'FAQ'))}</a><a class="t-ui" href="/roadmap">${esc(S('footer.links.roadmap', 'Roadmap'))}</a></nav>
        <nav class="foot__links" style="--c:3/5;--ct:7/9;--cd:8/10" aria-label="${esc(S('a11y.nav.footer_dev', 'Developers and community'))}"><a class="t-ui" href="/developers">${esc(S('footer.links.developers', 'Developers'))}</a><a class="t-ui foot__gh" href="${GHURL}" target="_blank" rel="noopener"><span>${esc(S('footer.links.github', 'GitHub'))}</span>${GHMARK}</a><span class="tgbot"></span>${XH ? `<a class="t-ui" href="${xUrl()}" target="_blank" rel="noopener">${esc(S('footer.links.x', 'X'))}</a>` : ''}</nav>
        ${here === 'token' ? '' : `<div class="stack gap-16" style="--ct:1/9;--cd:10/13">${withToken(ca ? `<span class="t-small">${esc(S('foot.ca_live', 'Contract address'))}</span>` : `<a class="t-small lnk foot__ca" href="/token">${esc(S('foot.ca', 'Contract address: at launch'))}</a>`)}${ca ? `<div class="foot__addr">${addrHtml(ca)}<button class="btn btn--row" type="button" data-btn="row" data-copyca aria-label="${esc(S('a11y.ca.copy', 'Copy the contract address'))}">${ic('copy')}<span data-cl>${esc(S('tiers.ca.copy', 'Copy'))}</span></button></div>` : ''}</div>`}
      </div>
      <div class="foot__legal stack gap-12"><p class="t-small">${esc(S('footer.facts', ''))} ${esc(S('footer.data', ''))}</p><p class="t-small">${esc(S('footer.independent', ''))}</p><p class="t-small">${esc(here === 'pair' ? S('footer.risk_pair', 'Not financial advice. The two prices can drift apart.') : S('footer.risk', ''))}</p><p class="t-small c-3">${esc(S('footer.credit', ''))}</p><p class="t-small c-3">${esc(S('footer.copyright', '© 2026 {brand}'))}</p></div></div>`;
    const tg = (c) => {
      const bot = c && c.tg_bot; const slot = f && f.querySelector('.tgbot');
      if (bot && slot) slot.outerHTML = `<a class="t-ui" href="https://t.me/${encodeURIComponent(bot)}" rel="noopener" target="_blank">${esc(S('footer.links.telegram', 'Telegram bot'))}</a>`;
      else if (slot) slot.remove();
    };
    if (first) chrome.cfg = config().catch(() => null).then((c) => { const x = c && handleOf(c.x_url || c.x_handle); if (x && x !== XH) { XH = x; PX.XH = x; if (CH != null) chrome(CH); } return c; });
    chrome.cfg.then(tg);
  }
  // the phone / tablet menu: a full-screen sheet (links in h3, Open app at the bottom); Esc, a link or the close button close it
  function menu(h, nav, link) {
    const b = h.querySelector('.pbar__menu'); if (!b) return;
    const old = document.getElementById('msheet'); if (old) old.remove();
    const sh = document.createElement('div'); sh.className = 'msheet'; sh.id = 'msheet'; sh.setAttribute('role', 'dialog'); sh.setAttribute('aria-modal', 'true'); sh.setAttribute('aria-label', S('nav.menu', 'Menu')); sh.hidden = true;
    sh.innerHTML = `<div class="wrap msheet__top">${brandLink('/')}<button class="btn btn--icon" type="button" data-btn="icon" data-x aria-label="${esc(S('nav.close', 'Close'))}">${ic('close')}</button></div>
      <nav class="wrap msheet__nav" aria-label="${esc(S('nav.menu', 'Menu'))}">${nav.map((n) => link(n, 'msheet__a t-h3')).join('')}${XH ? `<a class="msheet__a t-h3" href="${xUrl()}" target="_blank" rel="noopener">${esc(S('foot.x', 'Follow on X'))}</a>` : ''}</nav>
      <div class="wrap msheet__foot"><a class="btn btn--primary btn--block" data-btn="primary" href="/app">${esc(S('nav.open_app', 'Open app'))}</a></div>`;
    document.body.appendChild(sh);
    const under = () => [document.querySelector('.skip'), document.querySelector('main'), document.querySelector('footer.foot'), h].filter(Boolean);
    const set = (on, back) => {
      if (on === !sh.hidden) return;
      b.setAttribute('aria-expanded', on ? 'true' : 'false'); sh.hidden = !on;
      requestAnimationFrame(() => sh.classList.toggle('open', on));
      ovl(on);
      under().forEach((e) => { e.inert = on; });
      if (on) { const f = sh.querySelector('a'); if (f) setTimeout(() => f.focus(), 30); } else if (back) b.focus();
    };
    b.addEventListener('click', () => set(true));
    sh.addEventListener('click', (e) => { if (e.target.closest('[data-x]')) set(false, true); else if (e.target.closest('a')) set(false); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sh.hidden) set(false, true); });
    addEventListener('resize', () => { if (innerWidth >= 1024) set(false); }, { passive: true });
  }

  // an open overlay lies over the live page and the page does not scroll under it. The lock never touches overflow or the
  // scrollbar (no layout change on any platform): wheel / touch / scroll keys are refused unless they scroll a box inside the layer.
  const canScroll = (el, dy) => { for (let e = el && el.nodeType === 1 ? el : el && el.parentElement; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
    const oy = getComputedStyle(e).overflowY; if ((oy === 'auto' || oy === 'scroll') && e.scrollHeight > e.clientHeight + 1 && (dy < 0 ? e.scrollTop > 0 : dy > 0 ? e.scrollTop + e.clientHeight < e.scrollHeight - 1 : true)) return true; } return false; };
  let touchY = 0;
  const lockWheel = (e) => { if (!canScroll(e.target, e.deltaY)) e.preventDefault(); };
  const lockTs = (e) => { touchY = e.touches && e.touches[0] ? e.touches[0].clientY : 0; };
  const lockTm = (e) => { const y = e.touches && e.touches[0] ? e.touches[0].clientY : touchY; if (!canScroll(e.target, touchY - y)) e.preventDefault(); touchY = y; };
  const SCROLL_KEYS = { PageUp: -1, PageDown: 1, Home: -1, End: 1, ArrowUp: -1, ArrowDown: 1, ' ': 1 };
  const lockKey = (e) => { if (!(e.key in SCROLL_KEYS) || e.defaultPrevented) return; const a = document.activeElement;
    if (a && a !== document.body && (/^(INPUT|TEXTAREA|SELECT|BUTTON|A|SUMMARY)$/.test(a.tagName) || a.isContentEditable || a.hasAttribute('role'))) return;
    if (!canScroll(a, SCROLL_KEYS[e.key])) e.preventDefault(); };
  const ovl = (on) => {
    const h = document.documentElement; if (h.classList.contains('ovl') === !!on) return; h.classList.toggle('ovl', !!on);
    const f = on ? addEventListener : removeEventListener;
    f('wheel', lockWheel, { passive: false }); f('touchstart', lockTs, { passive: true }); f('touchmove', lockTm, { passive: false }); f('keydown', lockKey);
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* same */ } },
  };

  // ---- max leverage: the lower of the two exchanges' limits (0 = unknown) ---------------------------------------------------------------
  const levMax = (p) => { const a = +(p && p.hl && p.hl.maxlev) || 0, b = +(p && p.lt && p.lt.maxlev) || 0; return a && b ? Math.min(a, b) : a || b || 0; };
  const takers = (p) => ((p && p.hl && +p.hl.taker) || 0.045) + ((p && p.lt && +p.lt.taker) || 0);
  // a ticker on two Hyperliquid books keeps a quiet book name in rows; every other row has none
  let DUPS = { src: null, set: new Set() };
  const dupSet = (pairs) => { if (DUPS.src !== pairs) { const n = {}; (pairs || []).forEach((p) => { const k = labelText(p); n[k] = (n[k] || 0) + 1; }); DUPS = { src: pairs, set: new Set(Object.keys(n).filter((k) => n[k] > 1)) }; } return DUPS.set; };
  const bk = (m, pairs) => { const d = dexOf(m); return d && dupSet(pairs).has(labelText(m)) ? dex(m) : ''; };
  // u1-guard: a pair's delist / settle event (engine/settle.py, the pair's `settle`) as one line, «Lighter settles OURA · Nov 30 13:00 UTC»
  // (or «… · time not announced»); settleChip = that line as a warn chip (row = the compact one for table rows), full text in its tip
  const settleWhen = (at) => (at ? new Date(at * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) + ' ' + clock(at) : S('settle.when_unknown', 'time not announced'));
  const settleTxt = (m) => {
    const s = m && m.settle; if (!s) return '';
    const v = { venue: VN[s.venue] || s.venue, sym: labelText(m), when: settleWhen(s.at) };
    if (s.state === 'settled') return S('settle.badge.settled', '{venue} settled {sym}', v);
    if (s.state === 'settling' || s.state === 'due') return S('settle.badge.settling', '{venue} is settling {sym}', v);
    if (s.kind === 'reduce_only') return S('settle.badge.reduce_only', '{venue}: {sym} is close-only · {when}', v);
    return S('settle.badge.' + (s.kind === 'settle' ? 'settle' : 'delist'), '{venue} settles {sym} · {when}', v);
  };
  // row: a table row's chip is short (the full line is its tip / accessible name) so a name + deployer chip + it stay on one line:
  // «Nov 30» (the settle date), «Settling», «Settled», «Close-only», «Delisting» (time not announced)
  const settleRow = (s) => {
    if (s.state === 'settled') return esc(S('settle.row.settled', 'Settled'));
    if (s.state === 'settling' || s.state === 'due') return esc(S('settle.row.settling', 'Settling'));
    if (s.kind === 'reduce_only') return esc(S('settle.row.reduce_only', 'Close-only'));
    if (!s.at) return esc(S('settle.row.unknown', 'Delisting'));
    return esc(S('settle.row.date', '{date}', { date: new Date(s.at * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) }));
  };
  const settleChip = (m, row) => { const t0 = settleTxt(m); if (!t0) return '';
    // the tip says it plainly: nothing closes from the server
    const t = m.settle.state === 'settled' ? t0 : t0 + '. ' + S('settle.tip.auto', 'Auto-close works only while this site is open in your browser.');
    return `<span class="stl${row ? ' stl--row' : ''}${m.settle.state === 'settled' ? ' stl--dn' : ''}" role="img" data-tip="${esc(t)}" aria-label="${esc(t)}"><span>${row ? settleRow(m.settle) : esc(t0)}</span></span>`; };

  // ---- the ticket (rail on desktop, sheet on the phone): size per leg, quick sizes, both legs, leverage, what the gap pays now,
  // service rows, one white «Open both legs». The maths is the site's formula: $/h = size × net / 100; margin = size / leverage;
  // entry fees = size × (taker HL + taker Lighter) / 100. The size and leverage chosen here are what «Open both legs» sends.
  const TK_K = 'px.ticket';
  const SIZES = [1000, 5000, 10000, 25000];
  const TK_M = 'px.ticket.mode', TK_G = 'px.ticket.margin';
  // the leverage the ticket shows (and «Open both legs» sends): one of the four steps, never above the market's max
  const TK_LEVS = [1, 2, 3, 5];
  const tkLev = (lv, p) => { const mx = levMax(p) || 0, ok = TK_LEVS.filter((x) => !mx || x <= mx); return ok.includes(+lv) ? +lv : ok[ok.length - 1] || 1; };
  const cents = (x) => Math.round(+x * 100) / 100;
  const ticketPreset = (def) => { const t = store.get(TK_K, null); const d = def || { size_usd: PUB, leverage: 2 }; return { size_usd: t && +t.size_usd > 0 ? +t.size_usd : +d.size_usd || PUB, leverage: t && +t.leverage > 0 ? +t.leverage : +d.leverage || 2 }; };
  // the ticket's «Details» (numbers, the size line, the risk line): one open / closed state for every ticket on the page
  let TK_MORE = false;
  const gateShort = () => { const t = S('app.open.gate_short', ''); if (t) return t; const g = S('app.open.gate', 'One click on both legs needs Whale.'), m = g.match(/Whale:\s*(.+?)\.?$/);
    return m ? 'Whale only · ' + m[1] : g; };
  // a data poll never re-creates a ticket the visitor is working in: while a field inside it has focus (or holds a value not yet
  // valid, its hint on screen), or the keyboard is on one of its controls, a poll on the same market patches only the live numbers
  // in place (rates, you get / pay, the gap's $ / h, fees, price gap, fees covered); a change that needs another layout (the gap
  // gone, sides flipped, caps) waits until the visitor leaves the ticket. Another market always redraws it.
  const tkNet = (p) => (p ? (p.net_now ?? p.net) : null), tkGap = (n) => n != null && n > 0 && Math.abs(n) >= 0.00005;
  const tkF = (p, v) => (p && p[v] && p[v].f != null ? +p[v].f : !p ? null : v === 'hl' ? p.f_hl : p.f_lt);
  const tkKey = (p) => (p ? String(p.key) + '|' + (p.id ?? '') : '');
  const tkShape = (p, o) => JSON.stringify([tkKey(p), !!p, tkGap(tkNet(p)), p && p.long ? p.long : 'hl', !gateOpen() && o.tier !== 'whale', gateOpen(), !!o.closed, levMax(p) || 0,
    !!(p && p.hl && p.lt && +p.hl.px > 0 && +p.lt.px > 0), !!(p && p.delayed && p.as_of)]);
  const tkEditing = (host) => { const a = document.activeElement;
    if (a && a !== document.body && host.contains(a) && (a.tagName === 'INPUT' || a.matches(':focus-visible'))) return true;
    const f = $('#tkMg', host); return !!(f && f.closest('.field') && f.closest('.field').classList.contains('field--err')); };
  // what a leg gets or pays per hour: a rate that rounds to 0.0000 % is «≈ 0» (never «you pay 0.0000%» — r5 ticket #10)
  const tkYou = (gets) => (Math.abs(gets) < 0.00005 ? S('app.alerts.detail.zero', '≈ 0% / h') : gets > 0 ? S('app.alerts.detail.receive', 'you get {r}% / h', { r: Math.abs(gets).toFixed(4) }) : S('app.alerts.detail.pay', 'you pay {r}% / h', { r: Math.abs(gets).toFixed(4) }));
  function ticket(host, p, o = {}) {
    if (!host) return;
    const st = host._tk;
    if (st && st.key === tkKey(p) && host.querySelector('.tk') && tkEditing(host)) {
      tkPatch(host, p, o);
      if (st.shape !== tkShape(p, o)) { st.next = [p, o]; tkWait(host); } else st.next = null;
      return;
    }
    tkRender(host, p, o);
  }
  // the layout change a poll brought while the visitor was in the ticket: drawn once focus leaves it (and the field is valid again)
  function tkWait(host) {
    if (host._tkw) return; host._tkw = true;
    host.addEventListener('focusout', () => setTimeout(() => { const st = host._tk; if (!st || !st.next || tkEditing(host)) return; const [p, o] = st.next; st.next = null; tkRender(host, p, o); }, 0));
  }
  // patch the live numbers of a drawn ticket in place (same market): no node with focus or a typed value is touched. The phone /
  // tablet sheet uses it on every poll (it never redraws under the visitor); the rail uses it while the visitor is editing.
  function tkPatch(host, p, o = {}) {
    const st = host._tk; if (!st || st.key !== tkKey(p)) return;
    st.p = p; st.o = o; st.net = tkNet(p); st.gap = tkGap(st.net); st.pb = p ? (p.payback_h_now ?? p.payback_h) : null;
    const set = (k, t) => $$(`[data-tk="${k}"]`, host).forEach((e) => { if (e.textContent !== t) e.textContent = t; }); // c9: «max» is drawn twice in the cabinet
    const net = st.net, gap = st.gap, pb = st.pb, sz = st.bad ? null : st.sz;
    ['hl', 'lt'].forEach((v) => { const f = tkF(p, v); set('r-' + v, pct(f));
      const y = $(`[data-tk="you-${v}"]`, host); if (!y || f == null) return; const gets = v === st.long ? -f : f;
      const t = tkYou(gets); if (y.textContent !== t) y.textContent = t; y.classList.toggle('c-dn', gets <= -0.00005); });
    set('usdl', p && p.delayed && p.as_of ? S('calc.per_h_asof', 'Gap at {time} UTC', { time: clock(p.as_of).replace(' UTC', '') }) : S('calc.per_h', 'The gap now'));
    const ue = $('[data-tk="usd"]', host);
    if (ue) { const v = gap && sz != null ? (net / 100) * sz : null, t = v != null ? S('calc.per_h_val', '{usd_h} / h', { usd_h: usd(v) }) : '—', c = 't-numl ' + (gap ? (v != null ? gc(v) : 'c-3') : 'c-3');
      if (ue.textContent !== t) ue.textContent = t; if (ue.className !== c) ue.className = c; }
    if (sz != null) set('fees', usd(sz * takers(p) / 100));
    set('pb', !st.bad && gap && pb != null && isFinite(pb) ? hrs(+pb) : '—');
    const pgap = p && p.hl && p.lt && +p.hl.px > 0 && +p.lt.px > 0 ? (p.hl.px / p.lt.px - 1) * 100 : null; if (pgap != null) set('pgap', pct(pgap, 2));
    if (levMax(p)) set('max', S('calc.max', 'Max leverage: Hyperliquid {hl}× · Lighter {lt}×', { hl: (p.hl && p.hl.maxlev) || '—', lt: (p.lt && p.lt.maxlev) || '—' }));
    const gb = $('[data-tkgo]', host); if (gb) { const d = !(!st.bad && p && gap && !o.closed); if (gb.disabled !== d) gb.disabled = d; }
  }
  function tkRender(host, p, o = {}) {
    if (!host) return;
    // a control that had the focus gets it back after the redraw (a chip, a leverage step, the mode switch, «Details»)
    const af = document.activeElement, fsel = af && host.contains(af) ? (af.id ? '#' + af.id : ['data-sz', 'data-lv', 'data-md'].map((k) => (af.hasAttribute(k) ? `[${k}="${af.getAttribute(k)}"]` : null)).find(Boolean) || (af.hasAttribute('data-tkgo') ? '[data-tkgo]' : af.classList.contains('tk__mbtn') ? '.tk__mbtn' : null)) : null;
    // «Details» folds only in the cabinet (its rail must fit one screen); /pair keeps every line of the ticket open as before. c9: in the
    // ≥ 1440 rail the max-leverage line, the fallback note and the Whale lock's how-to move into Details (copies drawn there, base.css
    // shows one or the other), so the ticket fits a 900 px window with the 16 px button clearance the gate asks for
    const fold = document.body.dataset.page === 'app';
    const pr = ticketPreset(o.preset);
    // always the same four steps (no jump when the market's caps land); a step above the pair's max is shown disabled, never offered
    const mx = levMax(p) || 0, levs = TK_LEVS, levOk = (x) => !mx || x <= mx;
    pr.leverage = tkLev(pr.leverage, p);
    const net = p ? (p.net_now ?? p.net) : null, gap = net != null && net > 0 && Math.abs(net) >= 0.00005;
    const pb = p ? (p.payback_h_now ?? p.payback_h) : null;
    const long = p && p.long ? p.long : 'hl', short = other(long);
    const fr = (v) => tkF(p, v);
    const legRow = (v, side) => { const f = fr(v), gets = f == null ? null : side === 'long' ? -f : f;
      // no gap: neither leg is a long or a short yet, and there is nothing to get or pay — the rate only
      if (p && !gap) return `<div class="tk__leg tk__leg--flat">${vname(v, '24')}<span class="t-num tk__rate" data-tk="r-${v}">${pct(f)}</span></div>`;
      return `<div class="tk__leg">${tag(side)}${vname(v, '24')}<span class="t-num tk__rate" data-tk="r-${v}">${pct(f)}</span><span class="t-small tk__you ${gets != null && gets <= -0.00005 ? 'c-dn' : ''}"${gets == null ? '' : ` data-tk="you-${v}"`}>${gets == null ? (p ? '' : '<span class="sk sk--txt" data-skeleton>&nbsp;</span>') : esc(tkYou(gets))}</span></div>`; };
    const mode = store.get(TK_M, 'size') === 'margin' ? 'margin' : 'size', lev = pr.leverage;
    const mg = mode === 'margin' ? cents(Math.max(10, +store.get(TK_G, 0) || Math.round(pr.size_usd / lev))) : null;
    const sz = mode === 'margin' ? cents(mg * lev) : pr.size_usd, fees = sz * takers(p) / 100;
    const pgap = p && p.hl && p.lt && +p.hl.px > 0 && +p.lt.px > 0 ? (p.hl.px / p.lt.px - 1) * 100 : null;
    const gated = !gateOpen() && o.tier !== 'whale';
    const perh = gap ? (net / 100) * sz : null;
    host.innerHTML = `<div class="tk" data-ctx="card">
      <div class="tk__mk">${p ? coin(p, 'card') : '<span class="sk sk--card" data-skeleton></span>'}<span class="stack gap-12">${p ? `<span class="row gap-8"><span class="t-name">${label(p)}</span>${dex(p)}</span><span class="t-small">${esc(CLSN(p.cls, p.sym))}</span>` : '<span class="sk sk--txt" data-skeleton>&nbsp;</span>'}</span></div>
      <div class="tk__well">
        <div class="seg seg--fill" role="radiogroup" aria-label="${esc(S('calc.title', 'Leverage calculator'))}" style="--n:2"><button type="button" data-btn="seg" role="radio" aria-checked="${mode === 'size'}" data-md="size">${esc(S('calc.by_size', 'By size'))}</button><button type="button" data-btn="seg" role="radio" aria-checked="${mode === 'margin'}" data-md="margin">${esc(S('calc.by_margin', 'By margin'))}</button></div>
        ${mode === 'margin' ? `<div class="grp" data-prox-group><label class="glabel" for="tkMg" data-prox="label">${esc(S('calc.margin', 'Margin per leg'))}</label><span class="field" data-prox="control"><input class="num" id="tkMg" type="text" inputmode="decimal" autocomplete="off" value="${esc(money(mg))}" aria-label="${esc(S('calc.a11y_margin', 'Margin on each leg, in dollars'))}" aria-describedby="tkMgErr"></span><p class="hint hint--err" id="tkMgErr" data-prox="hint" role="alert" hidden></p></div>` : ''}
        <span class="t-small">${esc(S('app.oneclick.size', 'Size per leg'))}</span>
        <span class="t-figxl" data-tk="size">${money(sz)}</span>
      </div>
      ${mode === 'size' ? `<div class="seg seg--fill tk__sz" role="radiogroup" aria-label="${esc(S('app.oneclick.size', 'Size per leg'))}" style="--n:${SIZES.length}">${SIZES.map((x) => `<button type="button" data-btn="seg" role="radio" aria-checked="${x === sz}" data-sz="${x}">${kmoney(x)}</button>`).join('')}</div>` : ''}
      <div class="tk__legs">${['hl', 'lt'].map((v) => legRow(v, v === long ? 'long' : 'short')).join('')}</div>
      <div class="tk__lev"><div class="tk__levh"><span class="t-ui">${esc(S('calc.leverage', 'Leverage'))}</span>${mx || !p ? `<span class="t-small"${mx ? ' data-tk="max"' : ''}>${esc(S('calc.max', 'Max leverage: Hyperliquid {hl}× · Lighter {lt}×', { hl: (p && p.hl && p.hl.maxlev) || '—', lt: (p && p.lt && p.lt.maxlev) || '—' }))}</span>` : ''}</div>
        <div class="seg seg--fill" role="radiogroup" aria-label="${esc(S('calc.leverage', 'Leverage'))}" style="--n:${levs.length}">${levs.map((x) => `<button type="button" data-btn="seg" role="radio" aria-checked="${x === lev}" data-lv="${x}"${levOk(x) ? '' : ' disabled'}>${x}×</button>`).join('')}</div></div>
      ${p && !gap ? '' : `<div class="tk__collect"><span class="t-ui" data-tk="usdl">${esc(p && p.delayed && p.as_of ? S('calc.per_h_asof', 'Gap at {time} UTC', { time: clock(p.as_of).replace(' UTC', '') }) : S('calc.per_h', 'The gap now'))}</span><span class="t-numl ${gap ? gc(perh) : 'c-3'}" data-tk="usd">${gap ? esc(S('calc.per_h_val', '{usd_h} / h', { usd_h: usd(perh) })) : '—'}</span></div>`}
      ${gap ? '' : `<p class="t-small">${esc(p ? S('calc.no_gap', 'No gap on this market right now.') : S('app.empty.loading', 'Reading Hyperliquid and Lighter…'))}</p>`}

      ${gated ? `<div class="tk__gate stack gap-16"><div class="tk__gh">${ic('lock')}<div class="stack gap-8"><span class="t-ui">${esc(gateShort())}${fold ? ` <a class="lnk tk__tl" href="/token">${esc(S('app.tier.cta', 'See tiers'))}<span class="ar" aria-hidden="true">→</span></a>` : ''}</span>
          <p class="t-small">${esc(S('app.open.manual', 'Open each leg on its exchange: long on {long_venue}, short on {short_venue}, {size} each.', { long_venue: VN[long], short_venue: VN[short], size: money(sz) }))}</p></div></div>
          <div class="row gap-12 tk__manual">${['hl', 'lt'].map((v) => `<a class="btn btn--secondary" data-btn="secondary" href="${p ? tradeUrl(v, p) : '#'}" target="_blank" rel="noopener" aria-label="${esc(S('app.alerts.link.' + v, v === 'hl' ? 'See it on Hyperliquid' : 'See it on Lighter'))}">${venue(v, 1)}<span>${esc(VN[v])}</span></a>`).join('')}</div>
          <a class="t-ui lnk tk__tlink" href="/token">${esc(S('app.tier.cta', 'See tiers'))}<span class="ar" aria-hidden="true">→</span></a></div>`
        : `<button class="btn btn--primary btn--block" type="button" data-btn="primary" data-tkgo ${p && gap && !o.closed ? '' : 'disabled'}>${esc(S('app2.steps.cta', 'Open both legs'))}</button>
          <div class="tk__note"><span class="t-small">${esc(S('app.trade.fallback', 'If the second leg fails, the first closes right away.'))}</span>${gateOpen() ? hbIn('whale') : ''}</div>`}

      ${fold ? `<div class="tk__more"><button class="tk__mbtn t-ui" type="button" data-btn="disclosure" aria-expanded="${TK_MORE}" aria-controls="${host.id || 'tk'}More">${esc(S('calc.details', 'Details'))}</button>` : '<div class="tk__flat" style="display:contents">'}<div class="tk__morein" id="${host.id || 'tk'}More"${fold ? (TK_MORE ? '' : ' hidden') : ' style="display:contents"'}>
      ${fold ? `${mx ? `<span class="t-small tk__maxl" data-tk="max">${esc(S('calc.max', 'Max leverage: Hyperliquid {hl}× · Lighter {lt}×', { hl: (p && p.hl && p.hl.maxlev) || '—', lt: (p && p.lt && p.lt.maxlev) || '—' }))}</span>` : ''}${gated ? `<p class="t-small tk__manl">${esc(S('app.open.manual', 'Open each leg on its exchange: long on {long_venue}, short on {short_venue}, {size} each.', { long_venue: VN[long], short_venue: VN[short], size: money(sz) }))}</p>` : `<div class="tk__note tk__note--more"><span class="t-small">${esc(S('app.trade.fallback', 'If the second leg fails, the first closes right away.'))}</span>${gateOpen() ? hbIn('whale') : ''}</div>`}` : ''}
      <span class="t-small" data-tk="sizen">${esc(S('calc.position_note', '{size} long + {size} short.', { size: money(sz) }))}</span>
      <dl class="kv tk__kv">
        ${mode === 'margin' ? '' : `<dt class="t-body">${esc(S('calc.margin', 'Margin per leg'))}</dt><dd class="t-num" data-tk="margin">${usd(sz / lev)}</dd>`}
        <dt class="t-body">${esc(S('app.trade.fees', 'Entry fees, both legs'))}</dt><dd class="t-num" data-tk="fees">${usd(fees)}</dd>
        ${pgap != null ? `<dt class="t-body">${esc(S('app.trade.price_gap', 'Price gap'))}</dt><dd class="t-num" data-tk="pgap">${pct(pgap, 2)}</dd>` : p ? '' : `<dt class="t-body">${esc(S('app.trade.price_gap', 'Price gap'))}</dt><dd class="t-num"><span class="sk sk--txt" data-skeleton>&nbsp;</span></dd>`}
        <dt class="t-body">${esc(S('calc.payback', 'Fees covered in'))}</dt><dd class="t-num" data-tk="pb">${gap && pb != null && isFinite(pb) ? hrs(+pb) : '—'}</dd>
      </dl>
      <p class="t-small tk__risk">${esc(S('pair.risk', 'Funding resets every hour and can flip. Each leg liquidates on its own exchange.'))}</p></div></div>
    </div>`;
    // the ticket's live state: a poll that patches in place (tkPatch) updates it, so typing after a poll computes from the fresh numbers
    const st = host._tk = { key: tkKey(p), shape: tkShape(p, o), p, o, net, gap, pb, long, sz, bad: false, next: null };
    if (fsel) { const n = $(fsel, host); if (n && !n.disabled) n.focus({ preventScroll: true }); }
    const put = (sz2, lv2) => { store.set(TK_K, { size_usd: sz2, leverage: lv2 }); if (mode === 'margin') store.set(TK_G, cents(sz2 / lv2)); tkRender(host, st.p, st.o); if (st.o.onChange) st.o.onChange({ size_usd: sz2, leverage: lv2 }); };
    $$('.tk__mbtn', host).forEach((b) => b.addEventListener('click', () => { TK_MORE = !TK_MORE; b.setAttribute('aria-expanded', String(TK_MORE)); const r = document.getElementById(b.getAttribute('aria-controls')); if (r) r.hidden = !TK_MORE; }));
    $$('[data-md]', host).forEach((b) => b.addEventListener('click', () => { if (b.dataset.md === mode) return; store.set(TK_M, b.dataset.md); if (b.dataset.md === 'margin') store.set(TK_G, cents(sz / lev)); put(sz, lev); }));
    // by margin: the size of a leg = margin × leverage, written in place while typing (the field keeps its focus)
    // a margin that is not a number or under $10: the field says so under it, every figure computed from it shows «—» (never the last
    // value or one computed from the bad input) and «Open both legs» waits until the field is valid again
    const mi = $('#tkMg', host); if (mi) mi.addEventListener('input', () => {
      const raw = String(mi.value).replace(/[$,\s]/g, ''), n = /^\d+(\.\d+)?$|^\.\d+$/.test(raw) ? +raw : NaN; const ok = isFinite(n) && n >= 10;
      mi.closest('.field').classList.toggle('field--err', !ok); if (ok) mi.removeAttribute('aria-invalid'); else mi.setAttribute('aria-invalid', 'true');
      const er = $('#tkMgErr', host); if (er) { const t = ok ? '' : S('calc.invalid.margin', 'Margin per leg: a number, $10 or more, like 500.'); if (er.textContent !== t) er.textContent = t; er.hidden = ok; }
      const set = (k, t) => { const e = $(`[data-tk="${k}"]`, host); if (e) e.textContent = t; };
      const gb = $('[data-tkgo]', host); if (gb) gb.disabled = !(ok && st.p && st.gap && !st.o.closed);
      st.bad = !ok;
      if (!ok) { ['size', 'fees', 'pb'].forEach((k) => set(k, '—')); set('sizen', '\u00a0'); if (st.gap) set('usd', '—'); return; }
      const s2 = cents(n * lev); st.sz = s2; store.set(TK_G, n); store.set(TK_K, { size_usd: s2, leverage: lev });
      set('size', money(s2)); set('sizen', S('calc.position_note', '{size} long + {size} short.', { size: money(s2) })); set('fees', usd(s2 * takers(st.p) / 100));
      if (st.gap) { const ue = $('[data-tk="usd"]', host), v = (st.net / 100) * s2; set('usd', S('calc.per_h_val', '{usd_h} / h', { usd_h: usd(v) })); if (ue) ue.className = 't-numl ' + gc(v); set('pb', st.pb != null && isFinite(st.pb) ? hrs(+st.pb) : '—'); }
      if (st.o.onChange) st.o.onChange({ size_usd: s2, leverage: lev });
    });
    if (mi) mi.addEventListener('change', () => { const raw = String(mi.value).replace(/[$,\s]/g, ''), n = +raw; if (/^\d+(\.\d+)?$|^\.\d+$/.test(raw) && n >= 10) mi.value = money(cents(n)); });
    $$('[data-sz]', host).forEach((b) => b.addEventListener('click', () => put(+b.dataset.sz, lev)));
    // by margin the margin stays (the last valid one typed) and the size follows it: size = margin × leverage; by size the size stays
    $$('[data-lv]', host).forEach((b) => b.addEventListener('click', () => { const lv2 = +b.dataset.lv;
      if (mode === 'margin') { const m = cents(Math.max(10, +store.get(TK_G, 0) || mg)); store.set(TK_G, m); put(cents(m * lv2), lv2); } else put(sz, lv2); }));
    // «Open both legs» opens what the ticket shows now (a margin typed after the render counts, never the size of the first render);
    // the shown size and leverage are written to the store first, so a page that hands over to /app (pair.js) sends the same
    const go = $('[data-tkgo]', host); if (go && o.onOpen) go.addEventListener('click', () => { const t = store.get(TK_K, null);
      const c = mode === 'margin' && t && +t.leverage === lev && +t.size_usd > 0 ? { size_usd: +t.size_usd, leverage: lev } : { size_usd: sz, leverage: lev };
      store.set(TK_K, c); (st.o.onOpen || o.onOpen)(c); });
    if (window.PXAI && p && p.key) window.PXAI.mount(host, p, o);   // «Ask AI» (ai.js): its block in the ticket
  }

  // ---- the 24 settled hours chart and the two-exchange stats table (the /app detail and the /pair page share them) ------------------
  const TH = (cols) => `<colgroup>${cols.map((c) => `<col${c.w ? ` class="${c.w}"` : ''}>`).join('')}</colgroup><thead><tr>${cols.map((c) => `<th data-col="${c.k}" data-align="${c.a || 'start'}">${c.t || ''}</th>`).join('')}</tr></thead>`;
  // an earlier UTC day than `ref` carries its weekday («Thu 19:00 UTC»), as on the /pair alert list
  // a value-scale label: two significant figures, % («+0.0031%», «−0.033%», «+1,200%»); 0 is «0%»
  const sig2 = (v) => { if (!v) return '0%'; const a = Math.abs(v), d = a >= 10 ? 0 : Math.min(6, 1 - Math.floor(Math.log10(a))); return (v > 0 ? '+' : '−') + (d ? a.toFixed(d) : Math.round(a).toLocaleString('en-US')) + '%'; };
  const dayOf = (t, ref) => (new Date(t * 1000).toISOString().slice(0, 10) === new Date(ref * 1000).toISOString().slice(0, 10) ? '' : new Date(t * 1000).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }) + '\u00a0');
  // the plot has a value scale on its left (the highest and the lowest value drawn, % / h) and one time format on both ends of its axis;
  // scale and drawing share one framed area (its bottom rule is the chart's baseline) that spans the chart's full width, on the grid
  function chartHtml(hours) {
    const head = `<div class="chart__h"><h3 class="t-h3">${esc(S('pair.chart.title', 'Last 24 settled hours'))}</h3><div class="legend"><span class="lg t-small"><i></i><span>${esc(S('pair.chart.hl', 'Hyperliquid'))}</span></span><span class="lg lg--lt t-small"><i></i><span>${esc(S('pair.chart.lt', 'Lighter'))}</span></span><span class="lg lg--gap t-small"><i></i><span>${esc(S('pair.chart.net', 'Gap in this direction'))}</span></span></div></div>`;
    if (!hours) return `<div class="chart">${head}<div class="chart__plot"><span class="sk" data-skeleton style="height:200px"></span><div class="chart__ax"><span class="t-small">&nbsp;</span></div></div></div>`;
    if (!hours.length) return `<div class="chart">${head}<p class="t-small">${esc(S('app.empty.history', ''))}</p></div>`;
    const h = hours.slice(-24), Wd = 640, Hh = 200, n = h.length, bw = Wd / n;
    const vals = h.flatMap((x) => [+x.net || 0, +x.f_hl || 0, +x.f_lt || 0]); let mx = Math.max(...vals, 0), mn = Math.min(...vals, 0); if (mx === mn) mx = mn + 0.001;
    // the scale's two labels sit level with the top and the bottom of the drawing (8 px inset), so nothing is padded beyond them
    const y = (v) => 8 + ((mx - v) / (mx - mn)) * (Hh - 16);
    const bars = h.map((x, i) => { const y0 = y(0), y1 = y(+x.net || 0); return `<rect class="gbar${i === n - 1 ? ' now' : ''}${x.net < 0 ? ' neg' : ''}" x="${(i * bw + bw * 0.2).toFixed(1)}" y="${Math.min(y0, y1).toFixed(1)}" width="${(bw * 0.6).toFixed(1)}" height="${Math.max(1, Math.abs(y1 - y0)).toFixed(1)}"/>`; }).join('');
    const line = (k) => h.map((x, i) => (i ? 'L' : 'M') + (i * bw + bw / 2).toFixed(1) + ' ' + y(+x[k] || 0).toFixed(1)).join(' ');
    const title = S('pair.chart.title_n', 'Last {n} settled hours', { n });
    return `<div class="chart">${head}<div class="chart__plot"><div class="chart__area"><span class="chart__y" aria-hidden="true"><span class="t-nums">${esc(sig2(mx))}</span><span class="t-nums">${esc(sig2(mn))}</span></span><svg class="chart__svg" data-chart viewBox="0 0 ${Wd} ${Hh}" preserveAspectRatio="none" role="img" aria-label="${esc(title + ' · ' + sig2(mn) + ' … ' + sig2(mx) + ' / h')}"><line class="zero" x1="0" x2="${Wd}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" vector-effect="non-scaling-stroke"/>${bars}<path class="lhl" d="${line('f_hl')}" vector-effect="non-scaling-stroke"/><path class="llt" d="${line('f_lt')}" vector-effect="non-scaling-stroke"/></svg></div>
      <div class="chart__ax"><span class="t-small">${esc(dayOf(h[0].ts, h[n - 1].ts) + clock(h[0].ts).replace(' UTC', ''))}<span class="chart__tz">${esc('\u00a0UTC')}</span></span><span class="t-small">${esc(clock(h[n - 1].ts))}</span></div></div></div>`;
  }
  const bigv = (v) => (v ? big(+v) : '—');
  const takerv = (v) => (+v ? (+v).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') : '0') + '%';
  const pxv = (v) => (v == null || !+v ? '—' : '$' + (v >= 1000 ? Math.round(v).toLocaleString('en-US') : v >= 1 ? (+v).toFixed(2) : (+v).toPrecision(3)));
  function statsHtml(p) {
    if (!p || !p.hl) return '';
    const cols = [{ k: 'k', t: '' }, { k: 'h', t: `${venue('hl')}`, a: 'end', w: 'w-rate' }, { k: 'l', t: `${venue('lt')}`, a: 'end', w: 'w-rate' }];
    const r = (lb, a, b) => `<tr><td data-col="k"><span class="t-body">${esc(lb)}</span></td><td data-col="h" class="r"><span class="t-num">${a}</span></td><td data-col="l" class="r"><span class="t-num">${b}</span></td></tr>`;
    return `<table class="tbl tbl--ink2 statst" data-table>${TH(cols)}<tbody>${r(S('pair.stats.mark', 'Mark price'), pxv(p.hl.px), pxv(p.lt.px))}${r(S('pair.stats.oi', 'Open interest'), bigv(p.hl.oi), bigv(p.lt.oi))}${r(S('pair.stats.vol', '24 h volume'), bigv(p.hl.vol), bigv(p.lt.vol))}${r(S('pair.stats.maxlev', 'Max leverage'), (p.hl.maxlev || '—') + '×', (p.lt.maxlev || '—') + '×')}${r(S('pair.stats.taker', 'Taker fee'), takerv(p.hl.taker), takerv(p.lt.taker))}</tbody></table>`;
  }

  // a FAQ entry: closed answers are not rendered at all (hidden), so nothing of them is laid out under the next question;
  // a question naming $HYDUO carries the token icon beside it, glued to the last word by a word joiner (U+2060: no line break before
  // the icon, so it never starts a line alone; the text stays one node, the icon stays beside it)
  const faqItem = (q0, aHtml, open, q = String(q0).trim()) => `<details${open ? ' open' : ''}><summary class="t-h3">${/\$HYDUO/.test(q) ? `<span class="faq__q">${esc(q)}\u2060<span class="faq__tk">${tokenIcon()}</span></span>` : `<span>${esc(q)}</span>`}${ic('plus')}</summary><p class="ans t-body"${open ? '' : ' hidden'}>${aHtml}</p></details>`;
  document.addEventListener('toggle', (e) => { const d = e.target; if (d && d.tagName === 'DETAILS') { const a = d.querySelector(':scope > .ans'); if (a) a.hidden = !d.open; } }, true);
  window.PX = { gc, PUB, config, engineStall, partialTxt, delayNote, venueState, vAge, venueDownTxt, venuesLive, pairStaleTxt, startingTxt, reasonTxt, nowS, say, brand, XH, xUrl, XMARK, GHMARK, GHURL, token, tokenP, gateOpen, caOf, caSlot, addrHtml, copyText, openLine, nbh, hbIn, badge, chipFor, tierName, badgeText, RM, esc, $, $$, S, boot, prefetch, fresh, applyStrings, pct, usd, money, kmoney, hrs, mmss, big, ago, dur, clock, REASON, api, poll,
    coin, tokenIcon, withToken, dex, dexOf, venue, vname, built, marks, marksH, legs, tag, label, labelText, pairUrl, tradeUrl, VN, CLSN, MARK, brandLink, dot, IC, ic, NEED, TIER_NAME, roll, rollSet, toFunding, countdown, cdWords, motion, loops, store, levMax, takers, dupSet, bk, settleTxt, settleChip, settleWhen, steady, steadyTxt, spark, chrome, ticket, ticketLive: tkPatch, ticketPreset, tkLev, other, sideWord, chartHtml, statsHtml, TH, faqItem, ovl, whenBooted };
})();
