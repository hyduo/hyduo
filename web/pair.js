/* Market page (/pair/<key>) — live funding on both exchanges, the last 24 settled hours (GET /api/pair/<key>, every 30 s), the
 * market's alerts, the widest gaps of the same class and the ticket. Money is $ per hour on $10,000 a leg (the public size); the
 * ticket's size is the visitor's own, and the ≤ 1023 trade bar (sticky, carries the market) follows the ticket's size. */
(() => {
  'use strict';
  const { $, $$, S, esc, pct, usd, coin, venue, api, poll, pairUrl, clock, ago, dur, tag, legs } = PX;
  const REF = PX.PUB;
  const key = decodeURIComponent(location.pathname.replace(/^\/pair\//, '').replace(/\/$/, ''));
  let D = null, STALE = null, ST = null, AT = 0, STF = false;

  PX.chrome('pair');
  const PATH = '/api/pair/' + encodeURIComponent(key);
  PX.prefetch(PATH); PX.prefetch('/api/state');
  PX.boot().then(() => { skel(); PX.countdown('.cd'); poll(load, 30e3); PX.fresh('/api/state').then((s) => { ST = s; similar(); const p = D && (D.pair || D.last); if (p) head(p); }).catch(() => { STF = true; similar(); }); });
  // the head's status line ticks («Live · read 7 s ago»); the delayed (Free view) and stale lines do not change by the second
  setInterval(() => { const p = D && D.pair; if (p && !STALE && !p.delayed && !document.hidden) note(p); }, 1000);
  addEventListener('px:strings', () => { if (D) load(); similar(); });

  function skel() {
    // the key names the market on both books (xyz_GOLD--XAU): the first side with an icon draws the coin until the market's own symbol lands
    const m = key.match(/^(?:([a-z0-9]+)_)?([^-]+)--(.+)$/i) || [], I = window.PX_ICONS || {};
    const sym = [m[2], m[3], m[2] && '1000' + m[2].replace(/^k(?=[A-Z])/, '')].find((x) => x && I[x]) || m[2] || key;
    drawCoin(sym);
    $('#chart').innerHTML = PX.chartHtml(null);
    $('#pal').innerHTML = alertsTable(null);
  }
  async function load() {
    try { D = await PX.fresh(PATH); AT = Date.now() / 1000; }
    catch (e) { if (D) return; if (e.status === 404) missing(await bothLive()); else missing(false); return; }
    let p = D.pair; STALE = null;
    settleNote(p || D.last, !p && !(D.reason === 'venue_down' && D.last));   // u1-guard: the settle banner, also over a market that left the feed
    if (!p && D.reason === 'venue_down' && D.last) { p = D.last; STALE = staleLine(p); }
    else if (!p) { missing(D.reason === 'not_paired' ? true : D.reason === 'venue_down' ? false : await bothLive()); return; }
    else if (p.stale) STALE = staleLine(p);
    ['#rates', '#chart', '#stats', '#palP', '#tkHost'].forEach((q) => { const el = $(q); if (el) el.hidden = false; });
    head(p); rates(p);
    put($('#chart'), PX.chartHtml(D.hours || []));
    put($('#stats'), `<h2 class="t-h3">${esc(S('pair.stats.title', 'On each exchange'))}</h2>${PX.statsHtml(p)}`);
    // why this market sends no alert although it may show a gap — said where the alerts are (thin books, or a gap under the alert line)
    // shown only while no alert is open on this market (an empty list or only ended ones): over an open alert it would contradict the list
    const openA = (D.alerts || []).some((a) => a.ended_at == null);
    const why = openA || p.settle ? '' : !p.liquid ? S('pair.rates.thin', '') : hasGap(p) && !p.hot ? S('pair.rates.small', '') : '', pw = $('#palWhy');   // a settling market: the banner says why
    if (pw) { const ok = why && !/^pair\.rates\./.test(why); if (pw.textContent !== (ok ? why : '')) pw.textContent = ok ? why : ''; pw.hidden = !ok; }
    pal();
    pageTk(p);
    // the sheet (≤ 1023) never redraws under the visitor: its ticket's live numbers follow in place (HOTFIX-5; core.js ticketLive)
    const dl = $('#dlg'), ts = dl && dl.open ? $('#tkSheet', dl) : null; if (ts && PX.ticketLive) PX.ticketLive(ts, STALE ? { ...p, net: null } : p, sheetO(p));
    tradebar(p);
  }
  function drawCoin(sym) { const c = $('#phdCoin'); if (!c || c.dataset.sym === sym) return; c.outerHTML = coin({ sym }, 'hero').replace('class="coin', `id="phdCoin" data-sym="${esc(sym)}" class="coin`); }
  const put = (el, html) => { if (el && el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; } };
  function staleLine(p) {
    const es = PX.engineStall(D, Date.now() / 1000); if (es) return es;
    const V = (D && D.venues) || {}, dex = p.hl && p.hl.venue && p.hl.venue !== 'Hyperliquid' ? p.hl.venue : null;
    const dk = dex && V.hl && V.hl.dexes ? Object.keys(V.hl.dexes).find((k) => V.hl.dexes[k].name === dex) : null;
    if (V.hl && (!V.hl.ok || V.hl.read_ever === false)) return PX.venueDownTxt('hl', V.hl, Date.now() / 1000);
    if (dk && !V.hl.dexes[dk].ok) return PX.venueDownTxt('hl', V.hl.dexes[dk], Date.now() / 1000, dex);
    if (V.lt && (!V.lt.ok || V.lt.read_ever === false)) return PX.venueDownTxt('lt', V.lt, Date.now() / 1000);
    return PX.pairStaleTxt(p);
  }
  async function bothLive() { try { const st = await api('/api/state'); return PX.venuesLive(st, Date.now() / 1000); } catch { return false; } }
  // u1-guard: one banner above the rates while a leg is announced to delist / settle (or already settled): no new alerts here, and why
  function settleNote(p, title) {   // title: the event line too, when the head (and its chip) is not drawn
    let el = $('#pSettle'); const t = p && p.settle ? PX.settleTxt(p) : '';
    if (!t) { if (el) el.remove(); return; }
    const s = p.settle, other = s.venue === 'lt' ? 'hl' : 'lt';
    const body = s.state === 'settled' ? S('settle.pair.settled', "No new alerts on this market. If you still hold the {other} leg, it has no hedge now: close it in Positions.", { other: PX.VN[other] })
      : S('settle.pair.note', 'No new alerts on this market. Positions still open then close at the mark price, and once one leg is settled the other has no hedge. Close both legs before that: auto-close works only while this site is open in your browser.');
    if (!el) { el = document.createElement('div'); el.id = 'pSettle'; el.className = 'banner'; el.setAttribute('role', 'status'); const r = $('#rates'); if (r) r.before(el); }
    put(el, `<div class="stack gap-8">${title ? `<span class="t-ui">${esc(t)}</span>` : ''}<span class="t-body">${esc(body)}</span></div>`);
  }
  function missing(notFound) {
    const t = notFound ? S('pair.missing', "This market isn't on both exchanges right now.") : S('app.errors.offline', '');
    const p = $('#phdNote'); if (p) { p.innerHTML = `<span class="c-warn">${esc(t)}</span>`; p.dataset.h = ''; }
    $('#rates').innerHTML = `<div class="banner"><span class="t-body">${esc(t)}</span></div>`;
    ['#chart', '#stats', '#tkHost'].forEach((q) => { const el = $(q); if (el) el.hidden = true; });
    $('#pal').innerHTML = alertsTable([]);
    const tb = $('#tradebar'); if (tb) tb.hidden = true; document.body.classList.remove('has-tb');
  }
  const hasGap = (p) => p && p.net > 0 && (p.net / 100) * REF >= 0.005;
  function head(p) {
    const name = PX.labelText(p);
    const h1 = $('#phd h1'); if (h1 && h1.textContent.trim() !== name) h1.innerHTML = esc(name).replace(/:/g, ':<wbr>');
    const sub = $('#phd p'); const st = S('pair.sub', '{label} on Hyperliquid and Lighter', { label: name }); if (sub && sub.textContent !== st) sub.textContent = st;
    drawCoin(p.sym);
    // the class and (on a HIP-3 book) the deployer with its tip; max leverage lives in the stats table and the ticket
    // on the underlying market's weekend a «Market closed» chip joins the class chip; its tip says what that means (the perp still trades)
    const cl = closed(p);
    put($('#phdTags'), `<span class="tier">${esc(PX.CLSN(p.cls))}</span>${PX.dex(p, ST && ST.pairs)}${PX.settleChip(p)}${cl ? `<span class="tier tier--cl" data-tip="${esc(cl)}" role="img" aria-label="${esc(S('pair.closed.tag', 'Weekend') + '. ' + cl)}">${esc(S('pair.closed.tag', 'Weekend'))}</span>` : ''}`);
    note(p);
  }
  // the head's status line: what the numbers on this page are. Free view = the delay of THIS market (30 min stocks / commodities /
  // indices / FX, 5 min crypto) with the time they are from and the holders' real-time hook; full view = how fresh the read is; a stale
  // read or a paused exchange = the warning. (The weekend «Market closed» chip sits in the tags row: a line here grew the head when the data landed.)
  function note(p) {
    const el = $('#phdNote'); if (!el) return;
    let h;
    if (STALE) h = `<span class="c-warn">${esc(STALE)}</span>`;
    // a figure and its unit / «late» never part at a line end («5 min / late», r6)
    else if (p.delayed) { const t = PX.delayNote({ pairs: [p] }).replace(/(\d) (min|h|s)\b/g, '$1\u00a0$2').replace(/\b(min|h) late\b/g, '$1\u00a0late'), m = [...t.matchAll(/\s·\s/g)].pop(), i = m ? m.index + m[0].length : 0;
      h = i ? `<span>${esc(t.slice(0, i))}<a class="lnk" href="/token">${esc(t.slice(i))}</a></span>` : `<span>${esc(t)}</span>`; }
    else h = `<span>${esc(S('app2.top.fresh_live', 'Live · updated {age_s} s ago', { age_s: Math.max(0, Math.round((+p.age_s || 0) + Date.now() / 1000 - (AT || Date.now() / 1000))) }))}</span>`;
    if (el.dataset.h !== h) { el.innerHTML = h; el.dataset.h = h; }
  }
  // the underlying market's weekend (New York time): US stocks Fri 16:00 → Mon 09:30, commodities / indices / FX Fri 17:00 → Sun 18:00.
  // The perps keep trading; only the copy says what that means. Holidays are not known here, so the line speaks of the weekend only.
  function closed(p) {
    if (!p || p.cls === 'crypto' || !p.cls) return '';
    const t = S('pair.closed.' + p.cls, ''); if (!t || t === 'pair.closed.' + p.cls) return '';
    const ny = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })), d = ny.getDay(), m = ny.getHours() * 60 + ny.getMinutes();
    const shut = p.cls === 'stock' ? d === 6 || d === 0 || (d === 5 && m >= 960) || (d === 1 && m < 570) : d === 6 || (d === 5 && m >= 1020) || (d === 0 && m < 1080);
    return shut ? t : '';
  }
  // funding now, per hour: each exchange's rate with the side it takes (Hyperliquid, then Lighter — the page's one order), the gap in % / h and how long it held the same side;
  // the next funding in the head line. Money ($ / h, fees covered) lives in the ticket right beside it (rail >= 1024, next block below),
  // so no fact is printed twice on one screen.
  function rates(p) {
    const gap = hasGap(p), v = (p.net / 100) * REF, first = 'hl', second = 'lt';
    // sub = null: no third line (an empty line under every value made the cells a line taller than their words)
    const metric = (lb, val, sub, cls = '') => `<div class="metric"><span class="t-small">${lb}</span><span class="t-numl ${cls}">${val}</span>${sub === null ? '' : `<span class="t-small">${sub || '\u00a0'}</span>`}</div>`;
    // why this market sends no alert although it shows a gap: thin books (under $100k open interest or volume) or a gap under the alert line
    const vm = (vv) => metric(`${venue(vv, 1)}<span>${esc(S('app.alerts.detail.' + vv, vv === 'hl' ? 'Hyperliquid 1h' : 'Lighter 1h'))}</span>`, `<span class="nw">${esc(pct(p[vv].f))}</span>`, gap ? tag(p.long === vv ? 'long' : 'short') : null);   // no gap: no side, so no (empty) side line
    // a stale read / paused exchange is said once, in the head's status line (a banner here as well grew this panel when it landed)
    put($('#rates'), `<div class="rates__h"><h2 class="t-h3">${esc(S('pair.rates.title', 'Funding now, per hour'))}</h2><span class="rates__nx"><span class="t-small">${esc(S('pair.stats.next', 'Next funding'))}</span><span class="t-num cd">--:--</span></span></div>
      ${gap ? '' : `<p class="t-body c-2">${esc(S('pair.rates.none', 'No gap right now: both exchanges pay about the same.'))}</p>`}

      <div class="mgrid"><div class="mpair" data-cols>${vm(first)}${vm(second)}</div><div class="mpair" data-cols>
        ${metric(esc(S('pair.rates.net', 'Gap per hour')), gap ? `<span class="nw">${esc(pct(p.net))}</span>` : '—', null, gap && p.hot ? PX.gc(v) : gap ? 'c-1' : 'c-3')}
        ${metric(esc(S('app.alerts.col.steady', 'Same side')), esc(PX.steadyTxt(p.stab)), null)}</div>
      </div>`);
    const t = PX.mmss(PX.toFunding() % 3600); $$('#rates .cd').forEach((e) => { if (e.textContent !== t) e.textContent = t; });
  }
  // ≤ 1023: the trade bar (fixed above the page end) — coin, name, $ / h, «Open both legs» goes to the ticket (the risk line is in the
  // ticket and the footer; a third copy in the bar made it two lines tall). The $ / h is on the ticket's size (its chips / By margin),
  // like the cabinet's bar: the bar never says a different sum than the ticket over it (r6). With one click locked (Whale gate closed)
  // the button says what it opens: the ticket, not both legs.
  const tbNow = () => { const q = D && (D.pair || D.last); if (q) tradebar(q); };
  function tradebar(p) {
    const tb = $('#tradebar'); if (!tb) return;
    const gap = hasGap(p), v = (p.net / 100) * (+PX.ticketPreset().size_usd || REF);
    const cta = PX.gateOpen() ? S('app2.steps.cta', 'Open both legs') : S('app.tbar.see_ticket', 'See both legs');
    put(tb, `<div class="tbar__in" data-ctx="row"><div class="tbar__r">${coin(p)}<div class="tbar__t"><span class="t-name">${PX.label(p)}</span><span class="t-num ${gap && !STALE ? (p.hot ? PX.gc(v) : 'c-1') : 'c-3'}">${gap && !STALE ? esc(innerWidth < 400 && usd(v).length > 6 ? usd(v) + '/h' : S('app.alerts.usd_h', '{usd_h} / h', { usd_h: usd(v) })) : '—'}</span></div><a class="btn btn--primary" data-btn="primary" href="#tkHost" data-tbgo>${esc(cta)}</a></div></div>`);
    tb.hidden = false; document.body.classList.add('has-tb');
    const g = $('[data-tbgo]', tb); if (g && !g.dataset.b) { g.dataset.b = 1; g.addEventListener('click', (e) => { e.preventDefault(); sheet(); }); }
    const ro = tradebar.ro || (tradebar.ro = new ResizeObserver(() => document.body.style.setProperty('--tbh', tb.offsetHeight + 'px'))); ro.observe(tb);
  }
  // the sheet ticket's options — the same on its first draw and on every live patch (a patch replaces them: the onChange must stay):
  // a new size redraws the trade bar and the in-page ticket
  const sheetO = (p) => ({ onOpen: () => { location.href = '/app?pair=' + encodeURIComponent(p.key); }, onChange: () => { const q = D && (D.pair || D.last); if (q) pageTk(q, true); tbNow(); } });
  // the in-page ticket: redrawn when its numbers or the stored size change; `force` (a change made in the sheet) redraws it at once,
  // so after the sheet closes the page ticket already says the sheet's size / mode and $ / h (never the old ones until the next poll)
  function pageTk(p, force) {
    const host = $('#tkHost'); if (!host || !p || !p.hl || !p.lt) return;
    const sig = JSON.stringify([p.net, p.hl.f, p.lt.f, PX.ticketPreset()]);
    if (!force && host.dataset.sig === sig) return;
    host.dataset.sig = sig; PX.ticket(host, STALE ? { ...p, net: null } : p, { onOpen: () => { location.href = '/app?pair=' + encodeURIComponent(p.key); }, onChange: () => { host.dataset.sig = ''; tbNow(); } });
  }
  // ≤ 1023 the trade bar opens the ticket as a sheet: a modal dialog over the live page (scrim, the page stays, inert)
  function sheet() {
    let d = $('#dlg'); const p = D && (D.pair || D.last); if (!d || !p) return;
    if (!d.open) { const n = d.cloneNode(false); d.replaceWith(n); d = n; }
    d.innerHTML = `<div class="dlg__p"><div class="dlg__h" data-ctx="card"><h2 class="t-h3 dlg__ht" id="dlgT">${coin(p, 'card')}<span>${PX.label(p)}</span></h2><button class="btn btn--icon" type="button" data-btn="icon" data-x aria-label="${esc(S('nav.close', 'Close'))}">${PX.ic('close')}</button></div><div class="dlg__b"><div id="tkSheet"></div></div></div>`;
    d.setAttribute('aria-labelledby', 'dlgT');
    PX.ticket($('#tkSheet'), STALE ? { ...p, net: null } : p, sheetO(p));
    $('[data-x]', d).addEventListener('click', () => d.close());
    d.onclick = (e) => { if (e.target === d) d.close(); };
    if (!d.open) { d.showModal(); PX.ovl(true); d.addEventListener('close', () => PX.ovl(false), { once: true }); }
  }
  // the market's alerts: when (time · how long it lasted), the gap at the alert, the peak, how it ended
  let APG = 0; const APS = 4;
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-apg]'); if (!b) return; APG += +b.dataset.apg; pal(); });
  addEventListener('resize', () => { const el = $('#pal'); if (el && D) { el.style.removeProperty('--pbh'); pal(); } });
  function pal() { const el = $('#pal'); put(el, alertsTable(D && D.alerts || []));
    const bx = el && $('.pbox', el), n = bx ? bx.querySelectorAll('tbody tr').length : 0;
    if (bx && n === APS) { const h = bx.offsetHeight + 'px'; if (el.style.getPropertyValue('--pbh') !== h) el.style.setProperty('--pbh', h); } }
  // the list spans 3 days: a time from an earlier UTC day carries its weekday («Thu 22:21 UTC»; 3 days never repeat a weekday), today's stands alone
  const day = (t) => { const d = new Date(t * 1000), n = new Date(PX.nowS() * 1000);
    return d.toISOString().slice(0, 10) === n.toISOString().slice(0, 10) ? '' : d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }) + '\u00a0'; };
  function alertsTable(list) {
    const cols = [{ k: 'w', t: esc(S('pair.alerts.col.when', 'When')) }, { k: 'g', t: esc(innerWidth < 768 ? S('app.alerts.col.net', 'Gap / h') : S('pair.alerts.col.net', 'Gap at the alert')), a: 'end', w: 'w-wide' }];
    if (list == null) return `<div class="pbox"><table class="tbl tbl--ink2 tbl--fixed" data-table>${PX.TH(cols)}<tbody>${[1, 2, 3, 4].map(() => `<tr><td data-col="w"><span class="stack gap-12"><span class="sk" data-skeleton></span><span class="sk" data-skeleton></span></span></td><td data-col="g"><span class="stack gap-12"><span class="sk" data-skeleton></span><span class="sk" data-skeleton></span></span></td></tr>`).join('')}</tbody></table></div>`;
    if (!list.length) return `<p class="t-body c-2">${esc(S('app.empty.pair_alerts', 'No alerts on this market in the last 3 days.'))}</p>`;
    const pages = Math.ceil(list.length / APS); APG = Math.min(Math.max(0, APG), pages - 1);
    const rows = list.slice(APG * APS, APG * APS + APS);
    const settle = D && D.settle && D.settle.active && (!D.settle.until || +D.settle.until > PX.nowS()) ? `<div class="banner"><span class="t-body">${esc(S('app.alerts.settle', ''))}</span></div>` : '';
    const from = APG * APS + 1, to = APG * APS + rows.length;
    const pager = pages > 1 ? `<div class="row gap-12 pal__pg"><button class="btn btn--icon" type="button" data-btn="icon" data-apg="-1" aria-label="${esc(S('a11y.pager.prev', 'Previous page'))}" ${APG === 0 ? 'disabled' : ''}>${PX.ic('left')}</button><span class="t-small">${esc(S('app.pager.alerts', '{from}–{to} of {n}', { from, to, n: list.length }))}</span><button class="btn btn--icon" type="button" data-btn="icon" data-apg="1" aria-label="${esc(S('a11y.pager.next', 'Next page'))}" ${APG >= pages - 1 ? 'disabled' : ''}>${PX.ic('right')}</button></div>` : '';
    return settle + `<div class="pbox"><table class="tbl tbl--ink2 tbl--fixed" data-table>${PX.TH(cols)}<tbody>${rows.map((a) => { const open = a.ended_at == null;
      // ≤ 767 the narrow «When» column says status + time only (no «N h ago», no duration): a cell with a figure never wraps (rule 28)
      const dy = day(a.fired_at), when = [dy + clock(a.fired_at), open || innerWidth < 768 ? null : dur(a.ended_at - a.fired_at)].filter(Boolean).join(' · ').replace(/(\d) (h|min|s|UTC)\b/g, '$1 $2');
      return `<tr><td data-col="w"><span class="stack gap-12"><span class="${innerWidth < 768 ? 't-small c-1' : 't-ui'}${open ? ' c-acc' : ''}">${esc(open ? S('app.alerts.detail.fired', 'Opened {time}', { time: innerWidth < 768 ? '' : ago(a.fired_at) }).trim() : S('app.alerts.ended', 'Ended · {reason}', { reason: PX.reasonTxt(a.end_reason) }))}</span><span class="t-small" data-req="alert-time">${esc(when)}</span></span></td>
        <td data-col="g" class="r"><span class="fig"><span class="t-num">${esc(pct(a.net) + ' / h')}</span><span class="t-small">${(a.peak_net ?? a.net) === a.net ? '\u00a0' : esc(innerWidth < 768 ? S('app.alerts.detail.peak', 'Peak {net_pct_h}% / h', { net_pct_h: pct(a.peak_net ?? a.net).replace('%', '') }).replace(/\u00a0\/\u00a0h$/, '') : S('app.alerts.detail.peak', 'Peak {net_pct_h}% / h', { net_pct_h: pct(a.peak_net ?? a.net).replace('%', '') }))}</span></span></td></tr>`; }).join('')}</tbody></table></div>${pager}`;
  }
  // the widest live gaps of the same class («Stocks: widest gaps now»)
  const PLURAL = { crypto: ['pairs.filter.crypto', 'Crypto'], stock: ['pairs.filter.stocks', 'Stocks'], commodity: ['pairs.filter.commodities', 'Commodities'], fx: ['pairs.filter.fx', 'Indices & FX'] };
  function similar() {
    const el = $('#sim'); if (!el) return;
    const me = ST && ST.pairs.find((p) => p.key === key);
    const list = ST ? ST.pairs.filter((p) => p.key !== key && (!me || p.sym !== me.sym) && p.liquid && hasGap(p) && (!me || p.cls === me.cls)).sort((a, b) => b.net - a.net).slice(0, 4) : [];
    if (!ST && !STF) return;
    $('#simP').hidden = !list.length; if (!list.length) return;
    const cls = me ? me.cls : list[0].cls;
    $('#simH').textContent = S('pair.similar', '{class}: widest gaps now', { class: S(...(PLURAL[cls] || ['pairs.filter.all', 'All'])) });
    el.innerHTML = list.map((p) => `<a class="simc" href="${pairUrl(p.key)}" data-ctx="card">${coin(p, 'card')}<span class="stack gap-12"><span class="t-name">${PX.label(p)}</span><span class="t-num ${PX.gc((p.net / 100) * REF)}">${esc(S('landing4.cases.best.value', '{usd_h} / h', { usd_h: usd((p.net / 100) * REF) }))}</span>${legs(p.long)}</span></a>`).join('');
  }
})();
