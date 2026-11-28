/* Market page (/pair/<key>) — live funding on both exchanges, the last 24 settled hours (GET /api/pair/<key>, every 30 s), the
 * market's alerts, the widest gaps of the same class and the ticket. Money is $ per hour on $10,000 a leg (the public size); the
 * ticket's size is the visitor's own. ≤ 1023: the ticket follows the metrics and a sticky trade bar carries the market. */
(() => {
  'use strict';
  const { $, S, esc, pct, usd, hrs, coin, venue, api, poll, pairUrl, clock, ago, dur, tag, legs } = PX;
  const REF = PX.PUB;
  const key = decodeURIComponent(location.pathname.replace(/^\/pair\//, '').replace(/\/$/, ''));
  let D = null, STALE = null, ST = null;

  PX.chrome('pair');
  const PATH = '/api/pair/' + encodeURIComponent(key);
  PX.prefetch(PATH); PX.prefetch('/api/state');
  PX.boot().then(() => { skel(); PX.countdown('.cd'); poll(load, 30e3); PX.fresh('/api/state').then((s) => { ST = s; similar(); }).catch(() => similar()); });
  addEventListener('px:strings', () => { if (D) load(); similar(); });

  function skel() {
    const m = key.match(/^(?:([a-z0-9]+)_)?([^-]+)--(.+)$/i) || [];
    $('#phdCoin').outerHTML = coin({ sym: m[2] || key }, 'hero').replace('class="coin', 'id="phdCoin" class="coin');
    $('#chart').innerHTML = PX.chartHtml(null);
    $('#pal').innerHTML = alertsTable(null);
  }
  async function load() {
    try { D = await PX.fresh(PATH); }
    catch (e) { if (D) return; if (e.status === 404) missing(await bothLive()); else missing(false); return; }
    let p = D.pair; STALE = null;
    if (!p && D.reason === 'venue_down' && D.last) { p = D.last; STALE = staleLine(p); }
    else if (!p) { missing(D.reason === 'not_paired' ? true : D.reason === 'venue_down' ? false : await bothLive()); return; }
    else if (p.stale) STALE = staleLine(p);
    ['#rates', '#chart', '#stats', '#palP', '#tkHost'].forEach((q) => { const el = $(q); if (el) el.hidden = false; });
    head(p); rates(p);
    put($('#chart'), PX.chartHtml(D.hours || []));
    put($('#stats'), PX.statsHtml(p));
    put($('#pal'), alertsTable(D.alerts || []));
    const host = $('#tkHost'), sig = JSON.stringify([p.net, p.hl.f, p.lt.f, PX.ticketPreset()]);
    if (host.dataset.sig !== sig) { host.dataset.sig = sig; PX.ticket(host, STALE ? { ...p, net: null } : p, { onOpen: () => { location.href = '/app?pair=' + encodeURIComponent(p.key); }, onChange: () => { host.dataset.sig = ''; } }); }
    tradebar(p);
  }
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
  function missing(notFound) {
    const t = notFound ? S('pair.missing', "This market isn't on both exchanges right now.") : S('app.errors.offline', '');
    const p = $('#phd p'); if (p) p.textContent = t;
    $('#rates').innerHTML = `<div class="banner"><span class="t-body">${esc(t)}</span></div>`;
    ['#chart', '#stats', '#tkHost'].forEach((q) => { const el = $(q); if (el) el.hidden = true; });
    $('#pal').innerHTML = alertsTable([]);
    const tb = $('#tradebar'); if (tb) tb.hidden = true; document.body.classList.remove('has-tb');
  }
  const hasGap = (p) => p && p.net > 0 && (p.net / 100) * REF >= 0.005;
  function head(p) {
    const name = PX.labelText(p);
    const h1 = $('#phd h1'); if (h1 && h1.textContent.trim() !== name) h1.textContent = name;
    const sub = $('#phd p'); const st = STALE || S('pair.sub', '{label} on Hyperliquid and Lighter', { label: name }); if (sub && sub.textContent !== st) sub.textContent = st;
    // the class and (on a HIP-3 book) the deployer with its tip; max leverage lives in the stats table and the ticket
    put($('#phdTags'), `<span class="tier">${esc(PX.CLSN(p.cls))}</span>${PX.dex(p)}`);
  }
  // funding now: each exchange's rate with the side it pays, the gap in $ / h on $10,000 a leg, fees covered, same side, next funding
  function rates(p) {
    const gap = hasGap(p), v = (p.net / 100) * REF;
    const you = (vv) => { const side = p.long === vv ? 'long' : 'short', f = +p[vv].f, g = side === 'long' ? -f : f;
      return g >= 0 ? S('app.alerts.detail.receive', 'you get {r}% / h', { r: Math.abs(g).toFixed(4) }) : S('app.alerts.detail.pay', 'you pay {r}% / h', { r: Math.abs(g).toFixed(4) }); };
    const metric = (lb, val, sub, cls = '') => `<div class="metric"><span class="t-small">${lb}</span><span class="t-numl ${cls}">${val}</span><span class="t-small">${sub || ' '}</span></div>`;
    put($('#rates'), `${STALE ? `<div class="banner"><span class="t-body">${esc(STALE)}</span></div>` : ''}
      ${gap ? `<div class="rates__legs"><span class="legs__g">${tag('long')}${PX.vname(p.long)}</span><span class="legs__g">${tag('short')}${PX.vname(PX.other(p.long))}</span></div>` : `<p class="t-body c-2">${esc(S('pair.rates.none', 'No gap right now: both exchanges pay about the same.'))}</p>`}
      <div class="mgrid"><div class="mpair" data-cols>
        ${metric(`${venue('hl', 1)}<span>${esc(S('app.alerts.detail.hl', 'Hyperliquid 1h'))}</span>`, esc(pct(p.hl.f)), esc(gap ? you('hl') : ''))}
        ${metric(`${venue('lt', 1)}<span>${esc(S('app.alerts.detail.lt', 'Lighter 1h'))}</span>`, esc(pct(p.lt.f)), esc(gap ? you('lt') : ''))}</div><div class="mpair" data-cols>
        ${metric(esc(S('pair.rates.net', 'Gap per hour')), gap ? esc(S('app.alerts.usd_h', '{usd_h} / h', { usd_h: usd(v) })) : '—', gap ? esc(pct(p.net) + ' / h') : '', gap ? PX.gc(v) : 'c-3')}
        ${metric(esc(S('calc.payback', 'Fees covered in')), gap ? hrs(p.payback_h) : '—', '')}</div>
      </div>
      <div class="mgrid"><div class="mpair" data-cols>
        ${metric(esc(S('app.alerts.col.steady', 'Same side')), esc(PX.steadyTxt(p.stab)), '')}
        ${metric(esc(S('pair.stats.next', 'Next funding')), '<span class="cd">--:--</span>', '')}</div>
      </div>`);
  }
  // ≤ 1023: the trade bar (fixed above the page end) — coin, name, $ / h, «Open both legs» goes to the ticket; the risk line under it
  function tradebar(p) {
    const tb = $('#tradebar'); if (!tb) return;
    const gap = hasGap(p), v = (p.net / 100) * REF;
    put(tb, `<div class="tbar__in tbar__in--risk" data-ctx="row"><div class="tbar__r">${coin(p)}<div class="tbar__t"><span class="t-name">${PX.label(p)}</span><span class="t-num ${gap && !STALE ? PX.gc(v) : 'c-3'}">${gap && !STALE ? esc(S('app.alerts.usd_h', '{usd_h} / h', { usd_h: usd(v) })) : '—'}</span></div><a class="btn btn--primary" data-btn="primary" href="#tkHost" data-tbgo>${esc(S('app2.steps.cta', 'Open both legs'))}</a></div><p class="t-small">${esc(S('pair.risk', ''))}</p></div>`);
    tb.hidden = false; document.body.classList.add('has-tb');
    const g = $('[data-tbgo]', tb); if (g && !g.dataset.b) { g.dataset.b = 1; g.addEventListener('click', (e) => { e.preventDefault(); sheet(); }); }
    const ro = tradebar.ro || (tradebar.ro = new ResizeObserver(() => document.body.style.setProperty('--tbh', tb.offsetHeight + 'px'))); ro.observe(tb);
  }
  // ≤ 1023 the trade bar opens the ticket as a sheet: a modal dialog over the live page (scrim, the page stays, inert)
  function sheet() {
    let d = $('#dlg'); const p = D && (D.pair || D.last); if (!d || !p) return;
    if (!d.open) { const n = d.cloneNode(false); d.replaceWith(n); d = n; }
    d.innerHTML = `<div class="dlg__p"><div class="dlg__h" data-ctx="card"><h2 class="t-h3" id="dlgT">${PX.label(p)}</h2>${coin(p, 'card')}<button class="btn btn--icon" type="button" data-btn="icon" data-x aria-label="${esc(S('nav.close', 'Close'))}">${PX.ic('close')}</button></div><div class="dlg__b"><div id="tkSheet"></div></div></div>`;
    d.setAttribute('aria-labelledby', 'dlgT');
    PX.ticket($('#tkSheet'), STALE ? { ...p, net: null } : p, { onOpen: () => { location.href = '/app?pair=' + encodeURIComponent(p.key); } });
    $('[data-x]', d).addEventListener('click', () => d.close());
    d.onclick = (e) => { if (e.target === d) d.close(); };
    if (!d.open) { d.showModal(); PX.ovl(true); d.addEventListener('close', () => PX.ovl(false), { once: true }); }
  }
  // the market's alerts: when (time · how long it lasted), the gap at the alert, the peak, how it ended
  let APG = 0; const APS = 4;
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-apg]'); if (!b) return; APG += +b.dataset.apg; put($('#pal'), alertsTable(D && D.alerts || [])); });
  function alertsTable(list) {
    const cols = [{ k: 'w', t: esc(S('pair.alerts.col.when', 'When')) }, { k: 'g', t: esc(innerWidth < 768 ? S('app.alerts.col.net', 'Gap / h') : S('pair.alerts.col.net', 'Gap at the alert')), a: 'end', w: 'w-wide' }];
    if (list == null) return `<div class="pbox"><table class="tbl tbl--ink2 tbl--fixed" data-table>${PX.TH(cols)}<tbody>${[1, 2, 3, 4].map(() => `<tr><td data-col="w"><span class="sk" data-skeleton></span></td><td data-col="g"><span class="sk" data-skeleton></span></td></tr>`).join('')}</tbody></table></div>`;
    if (!list.length) return `<p class="t-body c-2">${esc(S('app.empty.pair_alerts', 'No alerts on this market in the last 3 days.'))}</p>`;
    const pages = Math.ceil(list.length / APS); APG = Math.min(Math.max(0, APG), pages - 1);
    const rows = list.slice(APG * APS, APG * APS + APS);
    const settle = D && D.settle && D.settle.active && (!D.settle.until || +D.settle.until > PX.nowS()) ? `<div class="banner"><span class="t-body">${esc(S('app.alerts.settle', ''))}</span></div>` : '';
    const from = APG * APS + 1, to = APG * APS + rows.length;
    const pager = pages > 1 ? `<div class="row gap-12 pal__pg"><button class="btn btn--icon" type="button" data-btn="icon" data-apg="-1" aria-label="${esc(S('a11y.pager.prev', 'Previous page'))}" ${APG === 0 ? 'disabled' : ''}>${PX.ic('left')}</button><span class="t-small">${esc(S('app.pager.alerts', '{from}–{to} of {n}', { from, to, n: list.length }))}</span><button class="btn btn--icon" type="button" data-btn="icon" data-apg="1" aria-label="${esc(S('a11y.pager.next', 'Next page'))}" ${APG >= pages - 1 ? 'disabled' : ''}>${PX.ic('right')}</button></div>` : '';
    return settle + `<div class="pbox"><table class="tbl tbl--ink2 tbl--fixed" data-table>${PX.TH(cols)}<tbody>${rows.map((a) => { const open = a.ended_at == null;
      const when = [clock(a.fired_at), open ? null : dur(a.ended_at - a.fired_at)].filter(Boolean).join(' · ').replace(/(\d) (h|min|s|UTC)\b/g, '$1 $2');
      return `<tr><td data-col="w"><span class="stack gap-12"><span class="${innerWidth < 768 ? 't-small c-1' : 't-ui'}${open ? ' c-acc' : ''}">${esc(open ? S('app.alerts.detail.fired', 'Opened {time}', { time: ago(a.fired_at) }) : S('app.alerts.ended', 'Ended · {reason}', { reason: PX.reasonTxt(a.end_reason) }))}</span><span class="t-small" data-req="alert-time">${esc(when)}</span></span></td>
        <td data-col="g" class="r"><span class="fig"><span class="t-num">${esc(pct(a.net) + ' / h')}</span><span class="t-small">${esc(innerWidth < 768 ? S('app.alerts.detail.peak', 'Peak {net_pct_h}% / h', { net_pct_h: pct(a.peak_net ?? a.net).replace('%', '') }).replace(/\u00a0\/\u00a0h$/, '') : S('app.alerts.detail.peak', 'Peak {net_pct_h}% / h', { net_pct_h: pct(a.peak_net ?? a.net).replace('%', '') }))}</span></span></td></tr>`; }).join('')}</tbody></table></div>${pager}`;
  }
  // the widest live gaps of the same class («Stocks: widest gaps now»)
  const PLURAL = { crypto: ['pairs.filter.crypto', 'Crypto'], stock: ['pairs.filter.stocks', 'Stocks'], commodity: ['pairs.filter.commodities', 'Commodities'], fx: ['pairs.filter.fx', 'Indices & FX'] };
  function similar() {
    const el = $('#sim'); if (!el) return;
    const me = ST && ST.pairs.find((p) => p.key === key);
    const list = ST ? ST.pairs.filter((p) => p.key !== key && p.liquid && hasGap(p) && (!me || p.cls === me.cls)).sort((a, b) => b.net - a.net).slice(0, 4) : [];
    if (!list.length) { $('#simP').hidden = true; return; }
    const cls = me ? me.cls : list[0].cls;
    $('#simH').textContent = S('pair.similar', '{class}: widest gaps now', { class: S(...(PLURAL[cls] || ['pairs.filter.all', 'All'])) });
    el.innerHTML = list.map((p) => `<a class="simc" href="${pairUrl(p.key)}" data-ctx="card">${coin(p, 'card')}<span class="stack gap-12"><span class="t-name">${PX.label(p)}</span><span class="t-num ${PX.gc((p.net / 100) * REF)}">${esc(S('landing4.cases.best.value', '{usd_h} / h', { usd_h: usd((p.net / 100) * REF) }))}</span>${legs(p.long)}</span></a>`).join('');
  }
})();
