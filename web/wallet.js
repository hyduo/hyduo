/* Sign-in — wallet only (site/API.md): Privy with external wallets (MetaMask, Rabby, WalletConnect, Coinbase), no email, no
 * embedded wallet. The Privy app id comes from the engine (GET /api/config → privy_app_id); without it sign-in is off and the page says
 * so (status 'unconfigured'). The Privy bundle (/vendor/privy.js, ~5 MB) loads only for someone who presses Connect wallet or signed in
 * before on this browser — never for every visitor. The engine's signed-in routes take Privy's access token (PXW.call).
 * status: 'out' · 'loading' · 'in' · 'unconfigured' */
(() => {
  'use strict';
  const KEY_IN = 'px.in', KEY_ADDR = 'px.addr';
  const { store } = PX;
  const subs = new Set();
  // local testing only: on 127.0.0.1 / localhost with localStorage 'pp.devWallet' = '0x…', the engine (FT_DEV_AUTH=1) treats requests carrying
  // X-Dev-Wallet as signed in. Never on by default, never on any other host.
  const devRaw = (() => { try { return String(localStorage.getItem('pp.devWallet') || '').replace(/"/g, '').trim(); } catch { return ''; } })();
  const DEV = /^(127\.0\.0\.1|localhost)$/.test(location.hostname) && /^0x[0-9a-fA-F]{40}$/.test(devRaw) ? devRaw.toLowerCase() : null;
  const remembered = DEV || (store.get(KEY_IN, 0) ? store.get(KEY_ADDR, null) : null);
  const state = { status: remembered ? 'in' : 'out', address: remembered, config: null, error: null };
  let privy = null, loading = null, cfgP = null;
  const emit = () => subs.forEach((f) => { try { f({ ...state }); } catch (e) { console.error(e); } });

  function config() {
    if (!cfgP) cfgP = PX.config().catch(() => ({})).then((c) => {
      state.config = c || {};
      const id = c && c.privy_app_id;
      return typeof id === 'string' && /^[a-z0-9]{10,40}$/i.test(id.trim()) ? id.trim() : null;
    });
    return cfgP;
  }

  function apply(p) {
    privy = p;
    if (!p.ready) return;
    if (p.authenticated && p.address) {
      state.status = 'in'; state.address = p.address.toLowerCase(); state.error = null;
      store.set(KEY_IN, 1); store.set(KEY_ADDR, state.address);
    } else if (!p.authenticated) {
      state.status = 'out'; state.address = null; store.del(KEY_IN); store.del(KEY_ADDR);
    }
    emit();
  }

  // perf S2: a returning signer's bundle (5 MB) is parsed after the page's first paint, when the main thread is idle — never before the
  // cabinet renders. A press on Sign in (now = true) loads it at once.
  const idle = new Promise((r) => { const go = () => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 2500 }) : setTimeout(r, 400));
    if (document.readyState === 'complete') go(); else addEventListener('load', () => setTimeout(go, 0), { once: true }); });
  function load(now) {
    if (loading) return loading;
    loading = (async () => {
      if (!now) await idle;
      const id = await config();
      if (!id) throw Object.assign(new Error('sign-in is not configured'), { code: 'unconfigured' });
      window.PRIVY_APP_ID = id;
      window.PRIVY_TEXT = { brand: PX.brand(), header: PX.S('privy.header', 'Connect your wallet'), message: PX.S('privy.message', '{brand} reads your wallet address to keep your presets and your tier. No email, no new wallet.') };
      window.addEventListener('px-privy', (e) => apply(e.detail));
      await new Promise((ok, fail) => {
        const s = document.createElement('script'); s.src = '/vendor/privy.js'; s.async = true; s.onload = ok;
        s.onerror = () => fail(Object.assign(new Error('network'), { code: 'network' })); document.head.appendChild(s);
      });
      await until(() => privy && privy.ready, 20e3);
      return privy;
    })().catch((e) => {
      loading = null;
      if (e.code === 'unconfigured') { state.status = 'unconfigured'; state.address = null; store.del(KEY_IN); store.del(KEY_ADDR); }
      else if (state.status !== 'in') state.status = 'out';
      state.error = e.code || 'network'; emit(); throw e;
    });
    return loading;
  }
  // perf R-2: the access token Privy itself keeps in this browser («privy:token» or «privy:<app>:token»), while it has ≥ 60 s left.
  // A returning signer's reads go out with it, so the 5 MB bundle is not parsed during the first seconds of the page; the engine
  // checks the token as always, and a 401 on it falls back to Privy.
  function storedToken() {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i); if (!/^privy:(?:[^:]+:)?token$/.test(k || '')) continue;
        let v = localStorage.getItem(k); try { const j = JSON.parse(v); if (typeof j === 'string') v = j; } catch { /* stored raw */ }
        const part = String(v || '').split('.'); if (part.length !== 3) continue;
        const b = part[1].replace(/-/g, '+').replace(/_/g, '/'); const pl = JSON.parse(atob(b + '='.repeat((4 - (b.length % 4)) % 4)));
        if (pl && +pl.exp > Date.now() / 1000 + 60) return { tok: v, exp: +pl.exp };
      }
    } catch { /* storage blocked */ }
    return null;
  }
  const until = (test, ms) => new Promise((ok, fail) => {
    const t0 = Date.now();
    (function tick() { if (test()) return ok(); if (Date.now() - t0 > ms) return fail(Object.assign(new Error('timeout'), { code: 'network' })); setTimeout(tick, 150); })();
  });

  // a11y M14: when Privy's window closes (signed in or dismissed), focus goes back to what opened it — or, if the page redrew that
  // button, to the same control on the new page, else the main region — never left on <body>
  let lastPress = null;
  addEventListener('pointerdown', (e) => { const c = e.target && e.target.closest && e.target.closest('[data-signin],button,a'); if (c) lastPress = c; }, { capture: true, passive: true });
  function refocus(back) {
    const id = back && back.getAttribute && (back.id || back.getAttribute('data-signin') != null && '[data-signin]');
    let seen = false; const t0 = Date.now();
    const tick = () => {
      const open = document.querySelector('#privy-dialog, #privy-modal-content');
      if (open) seen = true;
      if (seen && !open) {
        const a = document.activeElement;
        if (!a || a === document.body || !a.isConnected) {
          const vis = (q) => [...document.querySelectorAll(q)].find((x) => x.offsetParent !== null);
          const to = back && back.isConnected && back.offsetParent !== null ? back : (id && vis(id.startsWith('[') ? id : '#' + id)) || vis('[data-signin]') || document.getElementById('main');
          if (to && to.focus) to.focus();
        }
        return;
      }
      if (Date.now() - t0 < 10 * 60e3) setTimeout(tick, 250);
    };
    setTimeout(tick, 250);
  }
  async function signIn() {
    if (DEV) return state.address;
    state.status = 'loading'; state.error = null; emit();
    const ae = document.activeElement;
    const back = ae && ae !== document.body && ae !== document.documentElement ? ae : lastPress;   // a mouse press may leave focus on <body>
    const p = await load(true);
    if (p.authenticated && p.address) return state.address;
    p.login();
    refocus(back);
    await until(() => privy.authenticated && privy.address, 10 * 60e3).catch(() => { state.status = 'out'; emit(); });
    return state.address;
  }
  async function signOut() {
    if (DEV) { store.del('pp.devWallet'); location.reload(); return; }
    const p = privy || (remembered ? await load().catch(() => null) : null);
    if (p) { try { await p.logout(); } catch { /* already out */ } }
    store.del(KEY_IN); store.del(KEY_ADDR); state.status = 'out'; state.address = null; emit();
  }

  // a signed-in call: Bearer <Privy access token>. Errors keep their status (401 / 403 tier / 404 / 501) for the page to show calmly.
  async function call(path, opt = {}) {
    if (state.status !== 'in') throw Object.assign(new Error('signed out'), { status: 401 });
    const body0 = opt.body && typeof opt.body !== 'string' ? JSON.stringify(opt.body) : opt.body;
    if (DEV) return PX.api(path, { ...opt, body: body0, headers: { 'x-dev-wallet': DEV, ...(body0 ? { 'content-type': 'application/json' } : {}) } });
    if (!privy) {
      const st = storedToken();
      if (st) {
        try { return await PX.api(path, { ...opt, body: body0, headers: { authorization: 'Bearer ' + st.tok, ...(body0 ? { 'content-type': 'application/json' } : {}) } }); }
        catch (e) { if (e.status !== 401) throw e; }   // the stored token was refused: ask Privy (below)
      }
    }
    const p = await load();
    const tok = await p.token();
    if (!tok) throw Object.assign(new Error('no token'), { status: 401 });
    const body = opt.body && typeof opt.body !== 'string' ? JSON.stringify(opt.body) : opt.body;
    return PX.api(path, { ...opt, body, headers: { authorization: 'Bearer ' + tok, ...(body ? { 'content-type': 'application/json' } : {}) } });
  }

  // someone who signed in before: Privy confirms (or ends) the session in the background. With a valid stored token that waits for the
  // first interaction + 3 s without input, or for the token's last 2 minutes — never inside the page's first paint (perf R-2);
  // without one it loads when the page is idle, as before.
  if (remembered && !DEV) {
    const st = storedToken();
    if (!st) load().catch(() => {});
    else {
      let t = null; const go = () => { clear(); load().catch(() => {}); };
      const kick = () => { clearTimeout(t); t = setTimeout(go, 3000); };
      const ev = ['pointerdown', 'keydown'], clear = () => { clearTimeout(t); clearTimeout(t2); ev.forEach((e) => removeEventListener(e, kick, true)); };
      ev.forEach((e) => addEventListener(e, kick, { capture: true, passive: true }));
      const t2 = setTimeout(go, Math.max(5e3, (st.exp - 120) * 1000 - Date.now()));
    }
  }

  // the wallet for one-click setup (EIP-1193 provider of the wallet the person signed in with)
  async function wallet() {
    if (state.status !== 'in') throw Object.assign(new Error('signed out'), { code: 'setup' });
    if (DEV) throw Object.assign(new Error('dev sign-in has no wallet to sign with'), { code: 'setup' });
    const p = await load();
    return { address: state.address, provider: await p.provider() };
  }
  const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
  // (1) auth for the public reads, only when it is already at hand: never loads the Privy bundle just to read the feed
  async function authHeaders() {
    if (state.status !== 'in') return {};
    if (DEV) return { 'x-dev-wallet': DEV };
    if (!privy || !privy.ready || !privy.authenticated) { const st = !privy && storedToken(); return st ? { authorization: 'Bearer ' + st.tok } : {}; }
    const tok = await Promise.race([privy.token(), new Promise((r) => setTimeout(() => r(null), 3000))]).catch(() => null);
    return tok ? { authorization: 'Bearer ' + tok } : {};
  }
  window.PXW = { dev: !!DEV, authHeaders, wallet, state: () => ({ ...state }), on: (f) => { subs.add(f); f({ ...state }); return () => subs.delete(f); }, signIn, signOut, call, config, short };
})();
