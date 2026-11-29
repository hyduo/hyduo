/* Hyduo — «Ask AI» in the ticket (/app rail and sheet, /pair). The server (POST /api/ai/explain) writes the prompt from the numbers
 * this visitor's page shows and calls the model through OpenRouter; the browser only ever talks to our own API.
 * The block sits in the ticket's own flow, under the main button and above Details: «Ask AI» opens it in place (the answer is part of
 * the ticket, not a layer over it). A ticket re-render (a poll every few seconds) redraws the same state from STATE. */
(() => {
  'use strict';
  if (!window.PX) return;
  const { $, $$, S, esc, api, store } = PX;
  const MK = 'px.ai.model';
  const STATE = {};                       // per ticket host id: { key, open, model, busy, res, err }
  let STATUS = null, statusP = null;      // GET /api/ai/status: on, models, default, this visitor's quota

  const auth = async () => { try { return (window.PXW && PXW.authHeaders && (await PXW.authHeaders())) || {}; } catch { return {}; } };
  const status = (force) => {
    if (statusP && !force) return statusP;
    statusP = auth().then((h) => api('/api/ai/status', { headers: h })).then((s) => { STATUS = s; return s; }).catch(() => { statusP = null; return null; });
    return statusP;
  };
  const models = () => (STATUS && STATUS.models) || [];
  const modelOf = (k) => models().find((m) => m.key === k) || null;
  const pick = () => { const k = store.get(MK, null); return modelOf(k) ? k : (STATUS && STATUS.default) || 'claude'; };
  // the ticket's size per leg as it shows it now: its live state (host._tk.sz, a margin typed after the render counts), else the stored
  // ticket (px.ticket, PX.ticketPreset); null = the server's public $10,000
  const sizeOf = (host) => { const t = host && host._tk; if (t && !t.bad && +t.sz > 0) return +t.sz;
    try { const p = PX.ticketPreset && PX.ticketPreset(); return p && +p.size_usd > 0 ? +p.size_usd : null; } catch { return null; } };
  // the answer was written for another size than the ticket shows now: «Ask again» is offered (never asked on its own: it costs a question)
  const stale = (host, st) => !!(st.res && st.res.state === 'ok' && st.res.size_usd != null && sizeOf(host) != null && Math.abs(st.res.size_usd - sizeOf(host)) >= 0.005);

  // a figure stays whole on one line («+0.0272%/h», «6.3 h», «$10,000 a leg», «at 21:57»); a figure inside a word (XYZ100) is left alone
  const NUM = /(?<![\p{L}\d.,:])([+−-]?\$?\d[\d,]*(?:\.\d+)?(?:%|×|K|M|B)?(?:\/h)?)(?![\p{L}\d])/gu;
  const glue = (t) => String(t).replace(/(\d[\d,.]*%?(?:\/h)?)\s+(?=\S)/g, '$1 ').replace(/[  ]a leg\b/g, ' a leg')
    .replace(/(\p{L})\s+(\d{1,2}:\d{2})/gu, '$1 $2').replace(/ · /g, ' · ');
  const line = (t) => esc(glue(t)).replace(NUM, '<span class="nw">$1</span>');

  const spark = '<svg class="ui" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18"/></svg>';
  const xIc = '<svg class="ui" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const ERR = ['ai.error', "The model didn't answer. This question wasn't counted. Try again or pick another model."];

  function leftTxt(s) {
    if (!s) return S('ai.left_wait', 'Plain-English read of these numbers');
    if (!s.on) return S('ai.off', 'AI is off right now.');
    if (s.resting) return S('ai.resting', 'AI is resting until tomorrow (UTC).');
    return S('ai.left', '{left} of {limit} questions left today', { left: s.left, limit: s.limit });
  }

  function answer(st) {
    const r = st.res;
    if (st.busy) return `<div class="ai__sk" aria-hidden="true">${'<span class="sk" data-skeleton></span>'.repeat(5)}</div><p class="t-small" role="status">${esc(S('ai.loading', 'Reading the numbers…'))}</p>`;
    if (st.err || !r) return `<p class="t-body">${esc(S(...ERR))}</p>`;
    if (r.state === 'ok') return r.lines.map((t) => `<p class="t-body ai__l">${line(t)}</p>`).join('');
    if (r.state === 'limit') {
      const up = r.tier === 'free' ? `<p class="t-small">${esc(S('ai.limit_free', 'Holders get 20 a day.'))} <a class="lnk" href="/token">${esc(S('ai.tiers', 'See tiers'))}</a></p>` : '';
      return `<p class="t-body">${esc(S('ai.limit', "You've used today's {limit} questions. New ones at 00:00 UTC.", { limit: r.limit }))}</p>${up}`;
    }
    const msg = { off: ['ai.off', 'AI is off right now.'], resting: ['ai.resting', 'AI is resting until tomorrow (UTC).'], busy: ['ai.busy', 'Busy for a moment. Try again in a few seconds.'],
      nodata: ['ai.nodata', 'No numbers to explain for this market right now.'] }[r.state] || ERR;
    return `<p class="t-body">${esc(S(...msg))}</p>`;
  }

  function metaTxt(st) {
    const r = st.res, m = modelOf(st.model), name = m ? m.name : ' ';
    if (!r || st.busy || !r.as_of_txt) return name;
    const t = r.as_of_txt.replace(' UTC', '');
    return name + ' · ' + (r.delayed ? S('ai.asof', 'Free view · numbers as of {time} UTC', { time: t }) : S('ai.live', 'Live numbers · read at {time} UTC', { time: t }));
  }

  function entryHtml() {
    return `<button type="button" class="btn btn--secondary btn--block ai__go" data-btn="secondary" data-ago aria-label="${esc(S('ai.ask_a11y', 'Ask AI to explain this gap in plain English'))}">${spark}<span>${esc(S('ai.ask', 'Ask AI'))}</span></button><p class="t-small ai__left${STATUS ? '' : ' ai__wait'}" data-alf>${esc(leftTxt(STATUS))}</p>`;
  }

  function boxHtml(id, st, host) {
    const m = modelOf(st.model);
    const chips = models().map((x) => `<button type="button" class="ai__m" data-btn="model" role="radio" aria-checked="${x.key === st.model}" data-am="${esc(x.key)}" aria-label="${esc(x.name)}" title="${esc(x.name)}"><img src="${esc(x.logo)}" alt="" width="24" height="24"></button>`).join('');
    const again = !st.busy && (st.err || (st.res && ['error', 'busy'].includes(st.res.state)) || stale(host, st));
    return `<section class="ai__box" id="${id}" tabindex="-1" aria-labelledby="${id}T">
      <div class="ai__h"><h3 class="t-h3" id="${id}T">${esc(S('ai.title', 'AI read'))}</h3><button type="button" class="btn btn--icon" data-btn="icon" data-ax aria-label="${esc(S('ai.close', 'Close'))}">${xIc}</button></div>
      <div class="ai__models" role="radiogroup" aria-label="${esc(S('ai.models', 'Model'))}">${chips}</div>
      <p class="t-small ai__meta">${esc(metaTxt(st))}</p>
      <div class="ai__ans" aria-live="polite" aria-busy="${st.busy ? 'true' : 'false'}">${answer(st)}</div>
      ${again ? `<button type="button" class="btn btn--secondary btn--block" data-btn="secondary" data-aa>${esc(S('ai.again', 'Ask again'))}</button>` : ''}
      <div class="ai__foot"><p class="t-small c-3">${esc(S('ai.by', 'Answers by {model} via OpenRouter · not financial advice', { model: m ? m.name : 'AI' }))}</p><p class="t-small">${esc(leftTxt(STATUS))}</p></div>
    </section>`;
  }

  async function ask(host, st, mk) {
    st.model = mk; store.set(MK, mk); st.busy = true; st.err = false; draw(host);
    try {
      const h = await auth();
      const r = await api('/api/ai/explain', { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ key: st.key, model: mk, size_usd: sizeOf(host) }),
        signal: AbortSignal.timeout ? AbortSignal.timeout(25e3) : undefined });
      if (st.model !== mk) return;
      st.res = r;
      if (STATUS && r && typeof r.left === 'number') STATUS = { ...STATUS, left: r.left, limit: r.limit, tier: r.tier, resting: r.state === 'resting', on: r.state !== 'off' };
    } catch { if (st.model === mk) { st.res = null; st.err = true; } }
    if (st.model === mk) { st.busy = false; draw(host); }
  }

  function draw(host) {
    const hk = host.id || 'tk', st = STATE[hk], el = $('[data-ai]', host); if (!st || !el) return;
    const html = st.open ? boxHtml(hk + 'Ai', st, host) : entryHtml();
    if (el.dataset.h === html && !st.focusNext) return;
    const ae = document.activeElement, mine = el.contains(ae);
    const fk = mine ? (ae.getAttribute('data-am') || (ae.hasAttribute('data-ax') ? 'x' : ae.hasAttribute('data-ago') ? 'go' : 'box')) : null;
    const fresh = el.dataset.h !== html;
    if (fresh) { el.innerHTML = html; el.dataset.h = html; el.classList.toggle('ai--open', !!st.open); }
    const go = $('[data-ago]', el), x = $('[data-ax]', el), box = $('.ai__box', el);
    if (fresh) wire(host, st, el, go, x);
    // focus follows the state: into the box when it opens, back to «Ask AI» when it closes, to the same control after a redraw
    const want = st.focusNext || (mine || !ae || ae === document.body ? fk : null); st.focusNext = null;
    if (want) { const f = want === 'go' ? go : want === 'x' ? x : want === 'box' ? box : $(`[data-am="${want}"]`, el) || box; if (f) f.focus({ preventScroll: true }); }
  }

  function wire(host, st, el, go, x) {
    if (go) go.addEventListener('click', () => open(host));
    $$('[data-am]', el).forEach((b) => b.addEventListener('click', () => { if (!(st.busy && st.model === b.dataset.am)) ask(host, st, b.dataset.am); }));
    const rg = $('.ai__models', el); if (rg) rg.addEventListener('keydown', (e) => {
      if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return; e.preventDefault();
      const bs = $$('[data-am]', el), i = bs.indexOf(document.activeElement), n = bs[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length]; if (n) n.focus();
    });
    if (x) x.addEventListener('click', () => close(host));
    const ag = $('[data-aa]', el); if (ag) ag.addEventListener('click', () => ask(host, st, st.model));
  }

  function close(host) { const st = STATE[host.id || 'tk']; if (!st) return; st.open = false; st.focusNext = 'go'; draw(host); }

  function open(host) {
    const st = STATE[host.id || 'tk']; if (!st) return;
    st.open = true; st.focusNext = 'box';
    const go = () => { if (!st.open) return; st.model = st.model && modelOf(st.model) ? st.model : pick();
      if (STATUS && STATUS.on === false) { st.res = { state: 'off' }; draw(host); } else if (!st.res || st.res.state !== 'ok' || stale(host, st)) ask(host, st, st.model); else draw(host); };
    if (STATUS) go(); else { st.busy = true; draw(host); status().then(() => { st.busy = false; if (!STATUS) { st.err = true; draw(host); } else go(); }); }
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !e.target || !e.target.closest) return;
    const box = e.target.closest('.ai__box'); if (!box) return;
    const hk = Object.keys(STATE).find((k) => { const h = document.getElementById(k); return h && h.contains(box); });
    if (hk) { close(document.getElementById(hk)); e.stopPropagation(); }
  }, true);

  // mount(host, p): called by PX.ticket() after every render of a ticket with a market: the block goes under the main button (and its
  // note), above Details, in the state it had before the re-render.
  function mount(host, p) {
    const tk = $('.tk', host); if (!tk || !p || !p.key) return;
    const hk = host.id || 'tk';
    if (!STATE[hk] || STATE[hk].key !== p.key) STATE[hk] = { key: p.key, open: false, model: null, busy: false, res: null, err: false };
    let el = $('[data-ai]', tk);
    if (!el) {
      el = document.createElement('div'); el.className = 'ai'; el.setAttribute('data-ai', '');
      const before = $('.tk__more, .tk__flat', tk); if (before) tk.insertBefore(el, before); else tk.appendChild(el);
    }
    draw(host);
    if (!STATUS) status().then(() => { Object.keys(STATE).forEach((k) => { const h = document.getElementById(k); if (h) draw(h); }); });
  }

  window.PXAI = { mount };
})();
