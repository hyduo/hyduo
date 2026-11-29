/* Hyduo landing (/) — live from the engine: /api/state every 30 s, /api/alerts every 30 s, /api/pair/<key> once for the widest gaps'
 * settled hours. Every block stands at its final size from the first frame (skeletons of the same size), values fill in place (CLS 0).
 * Order (PLAN round 2): hero → live proof (widest gaps + counters) → stocks / commodities / indices → how it works → what can go wrong →
 * tiers → sources and trust → FAQ teaser → final. Money is $ per hour on $10,000 a leg (the public size). */
(() => {
  'use strict';
  const { $, $$, S, esc, pct, usd, money, coin, venue, tag, legs, label, labelText, pairUrl, steady, spark, ic, dot } = PX;
  const REF = PX.PUB;
  const FAQ_TEASER = [4, 1, 2, 19]; // the open one first: «Is the price risk gone?» (the funding definition is already the intro of «How it works»)
  let ST = null, AL = null, ST_AT = 0, DOWN = false;
  const HOURS = {};
  PX.chrome('home');
  PX.prefetch('/api/state'); PX.prefetch('/api/alerts');
  PX.boot().then(() => {
    statics();
    PX.countdown('.cd');
    PX.poll(loadState, 30e3);
    PX.poll(loadAlerts, 30e3);
    how();
  });
  addEventListener('px:strings', () => { statics(); how(); if (ST) { hero(); proof(); rail(); markets(); sceneData(); } });

  // ---- text that does not depend on data --------------------------------------------------------------------------------------------
  function statics() {
    const h1 = S('landing.hero.title', ''), lines = h1.match(/[^.!?]+[.!?]+/g) || [h1];
    // the page arrives with these words already in place (baked at build); they are written again only if the copy changed
    const h1m = lines.map((l) => `<span class="mask"><span>${esc(l.trim())}</span></span>`).join('');
    if ($('#hH1').textContent.replace(/\s+/g, ' ').trim() !== lines.map((l) => l.trim()).join('').replace(/\s+/g, ' ').trim()) $('#hH1').innerHTML = h1m;
    const lead = (S('landing3.hero.c.title_dim', '') + ' ' + S('landing3.hero.c.sub', '')).trim(); if ($('#hLead').textContent !== lead) $('#hLead').textContent = lead;
    if (!$('#hBuilt .net')) $('#hBuilt').innerHTML = PX.built('hero.built');
    // the card head: «Live gap now» · «next funding 02:33» (the countdown is a live span inside the line)
    const nx = S('landing.hero.next', 'next funding {countdown}').split('{countdown}');
    $('#duoNext').innerHTML = `${esc(nx[0] || '')}<span class="t-nums cd">${PX.mmss(PX.toFunding() % 3600)}</span>${esc(nx[1] || '')}`;
    // a venue mark and its name are one unit: «[mark] Hyperliquid» never breaks between the two
    // (the mark and a no-break space are one nowrap unit, and no line can break after a no-break space, so the name stays with it;
    // the name itself stays the heading's own text)
    const fh = S('landing4.h2.final.head', '').split(/(\[HL\]\s*Hyperliquid|\[L\]\s*Lighter)/)
      .map((x) => (/^\[HL\]/.test(x) ? `<span class="nw">${venue('hl', 1)}&nbsp;</span>Hyperliquid` : /^\[L\]/.test(x) ? `<span class="nw">${venue('lt', 1)}&nbsp;</span>Lighter` : PX.marksH(x))).join('');
    $('#fnH').innerHTML = fh + ' ' + esc(S('landing4.h2.final.tail', ''));
    $('#riskL').innerHTML = [1, 2, 3, 4].map((i) => `<li><span class="t-label risks__n">${String(i).padStart(2, '0')}</span><p class="t-body">${esc(S('landing.risk.item' + i, ''))}</p></li>`).join('');
    trust();
    tiers();
    let n = 0; for (let i = 1; i <= 40; i++) if (S('faq.q' + i, '') && S('faq.a' + i, '')) n++;
    $('#fqAll').textContent = S('landing.faq.all', 'All {n} questions', { n });
    $('#faqList').innerHTML = FAQ_TEASER.map((i, k) => PX.faqItem(S('faq.q' + i, ''), esc(S('faq.a' + i, '')), k === 0)).join('');
  }
  // sources and trust: the data comes from Hyperliquid and Lighter (your own accounts, one leg each), Hyduo reads both and sends one
  // click; Elysium holds only the token and your tier. Then three cells: funds, keys, fees — one icon system (40 px discs)
  function trust() {
    const node = (icon, t, sub, cls = '', tk) => `<div class="dia__n${cls}"><span class="dia__ic">${icon}</span><span class="stack gap-12"><span class="t-name">${esc(S(t, ''))}</span>${tk ? `<span class="row gap-8"><span class="t-small">${esc(S(sub, ''))}</span>${PX.tokenIcon('card')}</span>` : `<span class="t-small">${esc(S(sub, ''))}</span>`}</span></div>`;
    const mark = `<span class="dia__mk">${PX.MARK}</span>`;
    $('#dia').innerHTML = `<div class="dia__row">${node(venue('hl', 1, '24'), 'landing4.diagram.hl', 'landing4.diagram.hl_sub')}<span class="dia__w" aria-hidden="true"></span>${node(mark, 'landing4.diagram.center', 'landing4.diagram.center_sub', ' dia__n--c')}<span class="dia__w" aria-hidden="true"></span>${node(venue('lt', 1, '24'), 'landing4.diagram.lt', 'landing4.diagram.lt_sub')}</div>
      <div class="dia__ely"><span class="dia__v" aria-hidden="true"></span>${node('<img class="netmark" src="/img/elysium.svg" alt="" width="24" height="24">', 'landing4.diagram.ely', 'landing4.diagram.ely_sub', ' dia__n--e', true)}</div>`;
    const cell = (k, icon, st) => `<div class="cell rv" data-ctx="card" data-st="${st}"><span class="cell__ic">${icon}</span><h3 class="t-h3">${esc(S('landing.trust.' + k + '.title', ''))}</h3><p class="t-body c-2">${esc(S('landing.trust.' + k + '.body', ''))}</p></div>`;
    $('#trustCells').innerHTML = cell('funds', coin({ sym: 'USDC' }, 'card'), 0) + cell('keys', ic('lock'), 1) + cell('fees', ic('check'), 2);
  }
  function tiers() {
    const T = PX.token(), open = T.gate === 'open';
    $('#tiIcon').innerHTML = PX.tokenIcon('card');
    $('#tiOpen').hidden = !open; $('#tiOpenT').textContent = S('landing2.tiers.open', '');
    $('#tiCols').innerHTML = ['free', 'holder', 'whale'].map((k, i) => `<div class="tcol${k === 'whale' ? ' tcol--whale' : ''} rv" data-st="${i}">
      ${PX.chipFor(k)}<div class="tcol__v"><span class="t-figl">${esc(S('landing2.tiers.' + k + '.value', ''))}</span><p class="t-small">${esc(S('landing2.tiers.' + k + '.unit', ''))}</p></div>
      <ul class="t-body">${k !== 'free' ? li(S('tiers.includes.' + k, ''), true) : ''}${li(S('landing2.tiers.' + k + '.item1', ''))}${li(S('landing2.tiers.' + k + '.item2', ''))}</ul>
      ${k === 'whale' ? `<p class="t-small">${esc(S('tiers.whale.note', ''))}</p>` : ''}</div>`).join('');
    // the contract address is shown once on the landing: in the footer (the tiers block does not repeat it)
    $('#tiCa').hidden = true; $('#tiCa').innerHTML = '';
    $('#tiCta').innerHTML = `<a class="t-ui lnk live__cta" href="/token">${PX.withToken(`${esc(S('landing2.tiers.cta', ''))}<span class="ar" aria-hidden="true">→</span>`)}</a>`;
  }
  const li = (t, muted) => `<li><span class="lidot">${dot('off')}</span><span class="${muted ? 'c-2' : ''}">${esc(t)}</span></li>`;
  PX.tokenP.then(() => tiers());

  // ---- data -------------------------------------------------------------------------------------------------------------------------
  async function loadState() {
    try { ST = await PX.fresh('/api/state'); ST_AT = Date.now() / 1000; } catch (e) { DOWN = true; stateDown(e); return; }
    DOWN = false; $('#duo').classList.remove('is-down');
    hero(); proof(); rail(); markets(); sceneData();
  }
  async function loadAlerts() {
    try { const r = await PX.fresh('/api/alerts'); AL = Array.isArray(r) ? r : (r && r.alerts) || []; } catch { if (!AL) AL = null; return; }
    badge();
  }
  // the first read failed: every live block says so in words (no skeleton that never resolves); with data already on screen the
  // blocks keep it and the counters line turns to «last read … · retrying» by itself
  function stateDown(e) {
    const warm = !!(e && e.body && e.body.warming);
    const msg = warm ? PX.startingTxt() : S('state.error.hero_badge', 'Data paused · retrying');
    line($('#hBadge'), msg); hDot(false); $('#duo').classList.add('is-down');
    if (ST) return;
    const retry = esc(S('state.error.retrying', 'Retrying…'));
    put($('#duoA'), PX.vname('hl', '24')); put($('#duoB'), PX.vname('lt', '24'));
    const core = $('#duoC'); delete core.dataset.key; put(core, `<span class="t-body">${esc(warm ? PX.startingTxt() : S('state.error.feed', "Live gaps aren't loading right now."))}</span>`);
    put($('#duoF'), `<span class="t-small">${retry}</span>`);
    put($('#rail'), `<div class="banner gaps__err"><span class="t-body">${esc(warm ? PX.startingTxt() : S('state.error.feed', "Live gaps aren't loading right now."))} ${retry}</span></div>`);
    $('#mkCounts').hidden = true; delete $('#mkClasses').dataset.sig;
    put($('#mkClasses'), `<div class="banner mk__err"><span class="t-body">${esc(warm ? PX.startingTxt() : S('state.error.pairs', "Markets aren't loading right now."))} ${retry}</span></div>`);
    const el = $('#nFresh'); if (el.textContent !== msg) el.textContent = msg;
    $('#nDot').classList.add('dot--warn'); $('#nDot').classList.remove('pulse');
    ['1', '2', '3'].forEach((k) => put($(`#scene [data-s="${k}"]`), `<span class="t-body">${esc(warm ? PX.startingTxt() : S('state.error.feed', "Live gaps aren't loading right now."))} ${retry}</span>`));
  }
  // the hero line's dot: accent pulse while the counters are read, a warn ring while they are not
  const hDot = (ok) => { const d = $('#hBadge .dot'); if (!d) return; d.classList.toggle('dot--acc', ok); d.classList.toggle('pulse', ok); d.classList.toggle('dot--warn', !ok); };
  // a status line whose dot is part of the line (the dot sits on the column line, the words follow it): only the words change
  function line(el, t) { el.querySelectorAll('[data-skeleton]').forEach((x) => x.remove()); const n = [...el.childNodes].filter((x) => x.nodeType === 3); if (!n.length) el.append(t); else if (n[0].data !== t) { n[0].data = t; n.slice(1).forEach((x) => x.remove()); } }
  const perH = (net) => (net == null ? null : (net / 100) * REF);
  // the public lists show money you could collect: liquid markets whose gap is above $0.00 / h on $10,000 a leg
  // one row per ticker (the widest of its deployers), so IREN never shows twice with two numbers
  const liquid = () => { if (!ST) return []; const seen = new Set();
    return ST.pairs.filter((p) => p.liquid && p.net > 0 && perH(p.net) >= 0.005).sort((a, b) => b.net - a.net).filter((p) => (seen.has(p.sym) ? false : (seen.add(p.sym), true))); };
  // Free view (guests once tiers are on): the numbers are 5–30 min old, so nothing on the page says «live» or «read N s ago»
  const delayed = () => !!(ST && (ST.view === 'free' || ST.pairs.some((p) => p && p.delayed)));
  const openAl = () => (AL || []).filter((a) => a.ended_at == null);
  // one ticker is shown once on the page: the hero takes the widest gap (#1), the tiles the next four (numbered 02–05), the how-it-works
  // scene the next one after them, and the class tables skip all of those (liquid() already keeps one deployer per ticker)
  const tilesOf = () => liquid().slice(1, 5);
  const sceneOf = () => { const L = liquid(); return L[5] || L[L.length - 1]; };

  // the live line is written only over a good state read: while /api/state is down the pause words and the warn dot stay (an alerts
  // poll never brings back the accent pulse or a half-filled «— alerts» line)
  function badge() {
    if (!ST || DOWN) return;
    const c = ST.counts || {};
    hDot(true); line($('#hBadge'), nb(S('landing2.hero.badge', '', { open: th(AL ? openAl().length : (c.open ?? '—')), alerts_24h: th(c.alerts_24h ?? '—') })));
  }
  // counts read with a thousands separator («14,100 alerts», «1,193 markets»)
  const th = (n) => (typeof n === 'number' && isFinite(n) ? n.toLocaleString('en-US') : n);
  // the confluence object: the widest live gap — Hyperliquid's rate on top, Lighter's below, both flowing into the pair
  function hero() {
    badge();
    const p = liquid()[0]; if (!p) return;
    // the head: «Widest gap» for real-time viewers, «Widest gap as of 15:46 UTC» over delayed numbers
    const head = p.delayed && p.as_of ? S('landing.hero.as_of', 'Widest gap as of {time} UTC', { time: PX.clock(p.as_of).replace(' UTC', '') }) : S('landing.hero.live', 'Widest gap');
    if ($('#duoL').textContent !== head) $('#duoL').textContent = head;
    // «Trade the gap» opens this market (the widest gap is not always an open alert on /app)
    const cta = $('#hero .hero__ctas .btn--primary'); if (cta && cta.getAttribute('href') !== pairUrl(p.key)) cta.setAttribute('href', pairUrl(p.key));
    const ven = (v) => { const side = p.long === v ? 'long' : 'short';
      return `${PX.vname(v, '24')}<span class="t-num">${esc(S('landing4.hero.leg_rate', '{rate}% / h', { rate: pct(p[v].f).replace('%', '') }))}</span>${tag(side).replace('<span class="tag', '<span data-req="hero-' + side + '" class="tag')}`; };
    put($('#duoA'), ven('hl')); put($('#duoB'), ven('lt'));
    const fig = S('landing4.hero.figure', '{usd_h} / h', { usd_h: usd(perH(p.net)) });
    const core = $('#duoC');
    if (!core.dataset.key || core.dataset.key !== p.key) {
      core.dataset.key = p.key;
      core.innerHTML = `<a class="duo__who" href="${pairUrl(p.key)}">${coin(p, 'hero')}<span class="t-name">${label(p)}</span></a>
        <span class="duo__fig"><span class="flash"></span><span class="t-figxl ${PX.gc(perH(p.net))}" id="duoFig">${esc(fig)}</span></span>
        <span class="t-small" id="duoCap"></span>`;
    } else if ($('#duoFig').dataset.val !== fig) { const f = $('.duo__fig'); f.classList.remove('tick'); void f.offsetWidth; f.classList.add('tick'); }
    PX.rollSet($('#duoFig'), fig);
    $('#duoCap').textContent = S('landing4.hero.figure_caption', '', { payback_h: pbTxt(p) });
    put($('#duoF'), `<span class="t-small">${esc(S('steady.full', '', { held: (p.stab && p.stab.held) || 0, hours: (p.stab && p.stab.hours) || 0 }))}</span>${steady(p.stab) || ''}`);
  }
  // «fees covered in {payback_h} h»: <0.1 under six minutes, whole hours from 100, one decimal between (as everywhere on the site)
  const pbTxt = (p) => { const h = p && p.payback_h != null ? +p.payback_h : NaN; return !isFinite(h) ? '—' : h < 0.1 ? '<0.1' : h >= 100 ? Math.round(h).toLocaleString('en-US') : h.toFixed(1); };
  const put = (el, html) => { if (el && el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; } };

  // the counters line under the tiles: «193 markets on both exchanges · read 12 s ago» (or «last read 12:03 UTC · retrying»)
  function proof() {
    const c = ST.counts || {}, pairs = th(c.pairs > 0 ? c.pairs : (ST.last_good && ST.last_good.pairs) || '—');
    const v = ST.venues || {}, age = Math.max(PX.vAge(v.hl, ST_AT) || 0, PX.vAge(v.lt, ST_AT) || 0), live = PX.venuesLive(ST, ST_AT);
    const base = Math.max(+(v.hl && v.hl.age_s) || 0, +(v.lt && v.lt.age_s) || 0);
    const late = delayed();
    const t = !live ? S('landing.proof.stale', '{pairs} markets on both exchanges · last read {time} UTC · retrying', { pairs, time: PX.clock(ST_AT - base).replace(' UTC', '') })
      : late ? S('landing.proof.fresh', '{pairs} markets on both exchanges · Free view runs 5 to 30 min late', { pairs })
      : S('landing.proof.fresh_live', '{pairs} markets on both exchanges · read {age_s} s ago', { pairs, age_s: age });
    const el = $('#nFresh'), tt = nb(t); if (el.textContent !== tt) el.textContent = tt;
    // green pulse only over real-time numbers; a grey dot over the Free view, a warn ring while the exchanges are not read
    const d = $('#nDot'); d.classList.toggle('dot--warn', !live); d.classList.toggle('dot--off', live && late); d.classList.toggle('pulse', live && !late);
  }
  setInterval(() => { if (ST) proof(); }, 1000);

  // the widest gaps: one tile per market, the coin as the hero of the tile, each tile its own crop of the painting
  // «$12.35 / h» as two unbreakable parts: the amount and the unit; a phone tile sets the unit on its own line in every tile of the row
  const figParts = (v) => { const u = usd(v), t = S('landing4.cases.best.value', '{usd_h} / h', { usd_h: u }), i = t.indexOf(u);
    if (i < 0) return `<span class="tile__n">${esc(t)}</span>`;
    const rest = t.slice(i + u.length).trim(); return `<span class="tile__n">${esc(t.slice(0, i + u.length))}</span>${rest ? ` <span>${esc(rest)}</span>` : ''}`; };
  const CROPS = [['8% 38%', '300%'], ['30% 62%', '360%'], ['52% 30%', '320%'], ['74% 58%', '380%'], ['96% 42%', '300%'], ['18% 72%', '340%'], ['64% 22%', '360%'], ['86% 66%', '320%']];
  function rail() {
    const top = tilesOf(); const el = $('#rail'); if (!top.length) return;
    const html = top.map((p, i) => { const [pos, sz] = CROPS[i % CROPS.length];
      return `<a class="tile" href="${pairUrl(p.key)}" aria-label="${esc(labelText(p) + ': ' + S('landing4.cases.best.value', '{usd_h} / h', { usd_h: usd(perH(p.net)) }))}">
        <span class="tile__art"><span class="tile__paint" style="--pos:${pos};--sz:${sz}"></span><span class="tile__rk t-label">${String(i + 2).padStart(2, '0')}</span>
          <span class="tile__who" data-ctx="hero">${coin(p, 'hero')}<span class="t-name">${label(p).replace(/:(?![^<]*>)/g, ':<wbr>')}</span></span>
          <span class="tile__fig"><span class="t-figl ${PX.gc(perH(p.net))}">${figParts(perH(p.net))}</span><span class="tile__sp" data-k="${esc(p.key)}">${HOURS[p.key] ? spark(HOURS[p.key]) : ''}</span></span></span>
        <span class="tile__meta"><span class="tile__nm"><span class="t-label">${esc(PX.CLSN(p.cls))}</span><span class="t-nums">${esc(pct(p.net) + ' / h')}</span></span>
          <span class="t-small">${esc(S('landing4.cases.steady', '', { held: (p.stab && p.stab.held) || 0, hours: (p.stab && p.stab.hours) || 0 }))}</span>${legs(p.long)}</span></a>`; }).join('');
    put(el, html);
    top.forEach((p) => { if (!(p.key in HOURS)) { HOURS[p.key] = null; PX.api('/api/pair/' + encodeURIComponent(p.key)).then((d) => { HOURS[p.key] = (d && d.hours ? d.hours.slice(-24) : []); const sp = el.querySelector(`.tile__sp[data-k="${CSS.escape(p.key)}"]`); if (sp) sp.innerHTML = spark(HOURS[p.key]); const sp0 = sceneOf(); if (sp0 && p.key === sp0.key) sceneBars(); }).catch(() => {}); } });
  }

  // stocks, commodities, indices & FX: the widest gaps per class (crypto is the tiles above), only rows that pay above $0.00 / h
  // the panels show one number of rows each (the fewest any class has, up to 4; a class with a single row is left to All markets), so the
  // cards stand at one height with no hole under a short one; each card ends with the way to the rest
  function markets() {
    const c = (ST.counts && ST.counts.by_cls) || {};
    $('#mkCounts').hidden = false;
    // «81 stocks · 8 commodities · 5 indices & FX»: each count is one unbreakable part; a narrow screen wraps between parts (the «·» is
    // then dropped for the gap, so no line starts or ends with it)
    const cnt = S(c.fx ? 'landing2.markets.counts_fx' : 'landing2.markets.counts', '', { stocks: th(c.stock || 0), commodities: th(c.commodity || 0), fx: th(c.fx || 0) });
    put($('#mkCounts'), cnt.split(/\s*·\s*/).map((x, i) => `${i ? '<span class="mk__dot" aria-hidden="true">·</span>' : ''}<span class="nw">${esc(x.replace(/\s+/g, '\u00a0'))}</span>`).join(''));
    const CL = [['stock', 'pairs.filter.stocks', 'Stocks'], ['commodity', 'pairs.filter.commodities', 'Commodities'], ['fx', 'pairs.filter.fx', 'Indices & FX']];
    const shown = new Set([liquid()[0], ...tilesOf(), sceneOf()].filter(Boolean).map((p) => p.sym));
    const L = liquid().filter((p) => !shown.has(p.sym));
    let panels = CL.map(([k, id, fb]) => [k, id, fb, L.filter((p) => p.cls === k)]).filter((x) => x[3].length >= 2);
    const n = Math.min(4, ...panels.map((x) => x[3].length));
    panels = panels.map(([k, id, fb, ps]) => [k, id, fb, ps.slice(0, n)]);
    const span = panels.length ? 12 / panels.length : 12, rest = S('landing2.markets.rest', '');
    const row = (p) => `<tr class="is-link" data-key="${esc(p.key)}" data-href="${pairUrl(p.key)}"><td data-col="m"><a class="mkt" href="${pairUrl(p.key)}">${coin(p)}<span class="t-name">${label(p)}</span></a></td><td data-col="g" class="r"><span class="t-num ${PX.gc(perH(p.net))}">${esc(S('landing4.cases.best.value', '{usd_h} / h', { usd_h: usd(perH(p.net)) }))}</span></td></tr>`;
    // the frame (cards, heads, row count) is rebuilt only when it changes; on a refresh the rows keep their elements and only the cells
    // whose text changed are rewritten (hover, focus and selection survive the 30 s poll)
    const box = $('#mkClasses'), sig = panels.map((x) => x[0] + ':' + x[3].length).join('|') + '|' + rest + '|' + n;
    if (box.dataset.sig !== sig) {
      put(box, panels.map(([k, id, fb, ps], i) => `<div class="mk__cls" style="--ct:1/-1;--cd:${1 + i * span}/${1 + (i + 1) * span}"><table class="tbl" data-table aria-label="${esc(S(id, fb))}"><colgroup><col><col class="w-fig"></colgroup><thead><tr><th data-col="m" data-align="start">${esc(S(id, fb))}</th><th data-col="g" data-align="end">${esc(S('app.alerts.col.net', 'Gap / h'))}</th></tr></thead>
        <tbody data-k="${k}">${ps.map(row).join('')}</tbody></table>${rest && (c[k] || 0) > ps.length ? `<a class="t-small lnk mk__rest" href="/app/pairs">${esc(rest)}</a>` : ''}</div>`).join(''));
      box.dataset.sig = sig;
    }
    panels.forEach(([k, , , ps]) => putRows(box.querySelector(`tbody[data-k="${k}"]`), ps.map(row).join(''), 'key'));
  }
  const putRows = (el, html, key) => {
    if (!el || el.dataset.h === html) return;
    const t = document.createElement('tbody'); t.innerHTML = html;
    const a = [...el.children], b = [...t.children];
    const same = a.length && a.length === b.length && a.every((r, i) => r.dataset[key] != null && r.dataset[key] === b[i].dataset[key] && r.children.length === b[i].children.length);
    if (!same) { el.innerHTML = html; el.dataset.h = html; return; }
    a.forEach((r, i) => { const m = b[i];
      for (const at of m.attributes) if (r.getAttribute(at.name) !== at.value) r.setAttribute(at.name, at.value);
      [...r.children].forEach((x, j) => { const y = m.children[j]; if (x.innerHTML !== y.innerHTML) x.innerHTML = y.innerHTML; }); });
    el.dataset.h = html;
  };
  // a number never ends a line apart from its word («5 / to 30 min late»)
  const nb = (t) => String(t).replace(/(\d)\s+(?=\S)/g, '$1\u00a0').replace(/\s(to)\s(?=\d)/g, '\u00a0$1\u00a0');
  document.addEventListener('click', (e) => { const r = e.target.closest('tr[data-href]'); if (r && !e.target.closest('a')) location.href = r.dataset.href; });

  // ---- how it works: four steps, one scene state per step (switches when a step crosses the viewport's middle). The four states share
  // one grid cell, so the scene is as tall as its tallest state and switching never moves anything
  function how() {
    // the four <li> are made once and stay (the step observer watches them); a copy refresh (px:strings after /api/token) rewrites only
    // what is inside each step, never the steps themselves
    const inner = (i) => `<span class="t-label">${String(i).padStart(2, '0')}</span><h3 class="t-h3">${esc(S('landing2.steps.' + i + '.title', ''))}</h3><p class="t-body c-2">${esc(S('landing2.steps.' + i + '.line', ''))}</p>${badgeOf(i)}`;
    const li = $$('#steps > .how__step');
    if (li.length !== 4) $('#steps').innerHTML = [1, 2, 3, 4].map((i) => `<li class="how__step${i === 1 ? ' on' : ''}" data-i="${i - 1}">${inner(i)}</li>`).join('');
    else li.forEach((el, k) => { const h = inner(k + 1); if (el.innerHTML !== h) el.innerHTML = h; });
    if (!$('#scene .sc')) $('#scene').innerHTML = `<div class="sc on" data-s="0"></div><div class="sc" data-s="1"></div><div class="sc" data-s="2"></div><div class="sc" data-s="3"></div>`;
    sceneSize(); sceneSkel();
    if (how.on) return; how.on = 1;
    const steps = () => $$('.how__step'); let cur = 0;
    const set = (i) => { if (i === cur) return; cur = i; steps().forEach((s, k) => s.classList.toggle('on', k === i)); $$('#scene .sc').forEach((s, k) => s.classList.toggle('on', k === i));
      $('#howN').textContent = String(i + 1).padStart(2, '0') + ' / 04'; $('#howBar').style.transform = `scaleX(${(i + 1) / 4})`; };
    if (innerWidth >= 1024 && 'IntersectionObserver' in window) {
      const io = new IntersectionObserver((es) => es.forEach((x) => { if (x.isIntersecting) set(+x.target.dataset.i); }), { rootMargin: '-50% 0px -50% 0px' });
      steps().forEach((s) => io.observe(s));
    } else if (!PX.RM && 'IntersectionObserver' in window) {
      // phones and tablets: the scene sits under the steps and walks through the four states while it is on screen
      let t = null; const io = new IntersectionObserver((es) => es.forEach((x) => { clearInterval(t); if (x.isIntersecting) t = setInterval(() => set((cur + 1) % 4), 3200); }));
      io.observe($('#scene'));
    }
  }
  // the tier a step needs: 02 Telegram is Holder, 03 one click is Whale (the tiers below say the same)
  const badgeOf = (i) => { const k = { 2: 'holder', 3: 'whale' }[i], t = k ? S('landing2.steps.' + i + '.badge', '') : ''; return t ? `<span class="tier tier--${k}">${esc(t)}</span>` : ''; };
  // the size demo answers a tap: the picked size fills the well (a picture of the ticket's size control that works like it, outside the tab order)
  let DEMO = REF;
  function sceneSize() {
    $('#scene [data-s="0"]').innerHTML = `<div class="sc__well"><span class="t-small">${esc(S('app.oneclick.size', 'Size per leg'))}</span><span class="t-figxl" id="scSz">${money(DEMO)}</span><span class="t-small" id="scSzN">${esc(S('calc.position_note', '', { size: money(DEMO) }))}</span></div>
      <div class="seg seg--fill" role="presentation" style="--n:4">${[1000, 5000, 10000, 25000].map((x) => `<button type="button" data-btn="seg" tabindex="-1" data-sz="${x}" aria-pressed="${x === DEMO}">${PX.kmoney(x)}</button>`).join('')}</div>`;
  }
  document.addEventListener('click', (e) => { const b = e.target.closest('#scene [data-sz]'); if (!b) return; DEMO = +b.dataset.sz;
    $$('#scene [data-sz]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('#scSz').textContent = money(DEMO); $('#scSzN').textContent = S('calc.position_note', '', { size: money(DEMO) }); });
  // before the data lands each state has its final shape in skeletons (the scene keeps its height)
  function sceneSkel() {
    const s1 = $('#scene [data-s="1"]'), s2 = $('#scene [data-s="2"]'), s3 = $('#scene [data-s="3"]');
    if (s1 && !s1.innerHTML) s1.innerHTML = `<div class="sc__pick"><span class="sk sk--coin" data-skeleton></span><span class="sk" data-skeleton style="width:60%"></span></div>`;
    if (s2 && !s2.innerHTML) s2.innerHTML = `<span class="sk" data-skeleton style="height:64px"></span><span class="sk" data-skeleton style="height:64px"></span>`;
    if (s3 && !s3.innerHTML) s3.innerHTML = `<span class="t-small">${esc(S('landing2.steps.4.chart', ''))}</span><span class="sk" data-skeleton style="height:160px"></span>`;
  }
  function sceneData() {
    const p = sceneOf(); if (!p) return;
    // state 2 «catch the gap»: one market, picked (the next gap after the tiles), not a second list of the tiles above
    if (!(p.key in HOURS)) { HOURS[p.key] = null; PX.api('/api/pair/' + encodeURIComponent(p.key)).then((d) => { HOURS[p.key] = (d && d.hours ? d.hours.slice(-24) : []); sceneBars(); }).catch(() => {}); }
    put($('#scene [data-s="1"]'), `<div class="sc__pick" data-ctx="card">${coin(p, 'card')}<span class="stack gap-12"><span class="t-name">${label(p)}</span>${legs(p.long)}</span><span class="t-figl ${PX.gc(perH(p.net))}">${esc(S('landing4.cases.best.value', '{usd_h} / h', { usd_h: usd(perH(p.net)) }))}</span></div>
      <span class="t-small">${esc(S('landing4.hero.figure_caption', '', { payback_h: pbTxt(p) }))}</span>`);
    const leg = (v) => { const side = p.long === v ? 'long' : 'short'; return `<div class="sc__leg">${tag(side)}${PX.vname(v, '24')}<span class="st">${esc(S('app2.leg.filled', 'Filled'))}</span></div>`; };
    put($('#scene [data-s="2"]'), `<div class="row gap-12" data-ctx="card">${coin(p, 'card')}<div class="stack gap-12"><span class="t-name">${label(p)}</span><span class="t-small">${esc(S('calc.position_note', '', { size: money(REF) }))}</span></div></div>${leg(p.long)}${leg(PX.other(p.long))}`);
    sceneBars();
  }
  function sceneBars() {
    const p = sceneOf(); if (!p) return; const h = HOURS[p.key];
    const el = $('#scene [data-s="3"]'); if (!el || !h || !h.length) return;
    const mx = Math.max(...h.map((x) => Math.abs(+x.net || 0)), 1e-9);
    put(el, `<div class="row gap-12">${coin(p, 'card')}<span class="t-name">${label(p)}</span></div><span class="t-small">${esc(S('landing2.steps.4.chart', ''))}</span>
      <div class="bars" data-chart role="img" aria-label="${esc(S('landing2.steps.4.chart', ''))}">${h.map((x, i) => `<i class="${i === h.length - 1 ? 'now' : ''}${x.net < 0 ? ' neg' : ''}" style="--h:${Math.max(0.04, Math.abs(+x.net || 0) / mx).toFixed(3)}"></i>`).join('')}</div>
      <span class="t-small">${esc(S('steady.full', '', { held: h.filter((x) => x.net > 0).length, hours: h.length }))}</span>`);
  }
})();
