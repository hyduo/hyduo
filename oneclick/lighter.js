/* Hyduo one-click — Lighter MAINNET leg. Adapted from an earlier in-house Lighter client.
 * What changed for mainnet: REST https://mainnet.zklighter.elliot.ai/api/v1, signing chain id 304 (lighter-python signer_client.py: 304 for
 * "mainnet.zklighter"; docs.lighter.xyz quickstart-typescript: LIGHTER_CHAIN_ID 304, 300 testnet), USDC collateral, markets from /orderBookDetails.
 * Keys never leave the browser: a random seed per wallet, AES-GCM-encrypted under a non-extractable WebCrypto key (common.js secret()). The
 * official signer (vendor/lighter, lighter-go v1.0.12 web-wasm) turns it into the API key; the wallet signs Lighter's
 * own «Register Lighter Account» text once to put that key on the user's own account. An API key trades, cancels and sets leverage; it cannot
 * send funds to another owner (docs: integration-guides/api-keys). No integrator is ever set: the signer gets no integrator arguments (= none).
 * Orders go straight to Lighter's sendTx; nothing goes through Hyduo. */
import { fail, sleep, lc, http, toUnits, fromUnits, secret, forgetSecret, keep, walletOf } from './common.js';

export const API = 'https://mainnet.zklighter.elliot.ai/api/v1';
export const CHAIN = 304;            // Lighter mainnet signing chain id (not an EVM chain id)
export const KEY_IDX = 201;          // our API key slot: 0–3 are Lighter's apps, 4–254 are free (docs: api-keys). setup() says if the slot holds another key.
export const TX = { changePubKey: 8, createOrder: 14, updateLeverage: 20 };
const TYPE = { limit: 0, market: 1 }, TIF = { ioc: 0, gtt: 1, post: 2 };
const KIND = 'lt-seed';
// Lighter's list (docs.lighter.xyz/developers/reference/data-structures-constants-and-errors.md); anything else stays 'rejected' with `detail`
const ERR = { 21100: 'no-account', 21104: 'nonce', 21108: 'key', 21109: 'key', 21120: 'signature', 21111: 'margin', 21112: 'margin', 21507: 'margin', 21508: 'margin', 21132: 'mode-locked', 21133: 'lev', 21163: 'mode-locked', 21738: 'reduce-only', 21740: 'reduce-only',
  21733: 'band', 21734: 'band', 21753: 'band', 21506: 'rate', 23000: 'rate', 23004: 'rate', 21301: 'margin', 21739: 'margin', 21638: 'closed', 21605: 'closed', 21706: 'min', 21711: 'format' };
const AE = [['leverage change rejected', 21133], ['margin mode change on a market', 21132], ['not enough margin', 21739], ['not enough collateral', 21301], ['too far from the mark', 21734], ['accidental price', 21733], ['invalid reduce only', 21738], ['pre-liquidation', 21111], ['in liquidation', 21112], ['below maintenance margin', 21507], ['below initial margin', 21508], ['order book is frozen', 21638], ['invalid order base or quote', 21706]];
const OST = { 6: 'reduce-only', 7: 'mode-locked', 8: 'margin', 9: 'slippage', 10: 'liquidity', 15: 'margin', 16: 'margin' };   // order status numbers: 3 filled, 4–16 canceled-*
const S = { ready: null, addr: null, acct: null, pk: null, on: false, nonce: null, queue: Promise.resolve(), epoch: 0, coi: 0, mkts: null, mktsAt: 0 };

const ltErr = (d) => fail(ERR[d && d.code] || 'rejected', (d && d.message) || 'Lighter refused it', { venue: 'lt', lighter: d && d.code, detail: d && d.message });
async function get(path) {
  const r = await http(API + path).catch((e) => { throw Object.assign(e, { venue: 'lt' }); });
  if (!r.ok && !(r.data && r.data.code)) throw fail('network', 'HTTP ' + r.status, { venue: 'lt' });
  return r.data || {};
}

// ---- the signer (once per page) ----
const isNode = typeof process !== 'undefined' && !!(process.versions && process.versions.node);
export function load() {
  if (S.ready) return S.ready;
  S.ready = (async () => {
    if (!globalThis.Go) await import(new URL('./vendor/lighter/wasm_exec.js', import.meta.url).href);   // literal path: the server stamps ?v= → immutable
    const go = new globalThis.Go(), url = new URL('./vendor/lighter/lighter-signer-web.wasm', import.meta.url);
    let inst;
    if (isNode) { const fs = await import('node:fs/promises'); inst = (await WebAssembly.instantiate(await fs.readFile(url), go.importObject)).instance; }
    else {
      try { inst = (await WebAssembly.instantiateStreaming(fetch(url), go.importObject)).instance; }
      catch { inst = (await WebAssembly.instantiate(await (await fetch(url)).arrayBuffer(), go.importObject)).instance; }
    }
    go.run(inst);
    if (typeof globalThis._createClient !== 'function') throw fail('signer', 'signer did not start');
    return true;
  })().catch((e) => { S.ready = null; throw e.code ? e : fail('signer', 'signer did not start'); });
  return S.ready;
}
// the signer's private key (`prv`) comes back from _createClient and stops here: nothing above this line sees it
export const call = async (fn, ...args) => { await load(); const r = await globalThis[fn](...args)(); if (!r || r.error) throw fail('signer', String((r && r.error) || 'signer error'), { venue: 'lt' }); try { delete r.prv; } catch { r.prv = undefined; } return r; };

// ---- reads (public, no key) ----
export async function markets(force) {
  if (!force && S.mkts && Date.now() - S.mktsAt < 60e3) return S.mkts;
  const d = await get('/orderBookDetails');
  S.mkts = new Map((d.order_book_details || []).map((m) => [+m.market_id, m])); S.mktsAt = Date.now();
  return S.mkts;
}
export async function market(id) { const m = (await markets()).get(+id); if (!m) throw fail('closed', 'no such Lighter market', { venue: 'lt' }); return m; }
export async function marketNow(id) { const d = await get('/orderBookDetails?market_id=' + id); return (d.order_book_details || [])[0] || null; }
// the wallet's master account index on Lighter mainnet, or null before its first deposit (Lighter answers 21100)
export async function accountIndex(addr) {
  const d = await get('/accountsByL1Address?l1_address=' + addr);
  if (d.code === 21100) return null;
  const subs = d.sub_accounts || [];
  const a = subs.find((x) => +x.account_type === 0 && lc(x.l1_address) === lc(addr)) || subs.find((x) => lc(x.l1_address) === lc(addr)) || subs[0];
  return a ? +a.index : null;
}
export async function snapshot(index) {
  const d = await get('/account?by=index&value=' + index), a = (d.accounts || [])[0]; if (!a) return null;
  return { index: +index, available: a.available_balance, collateral: a.collateral, value: a.total_asset_value, imr: a.cross_initial_margin_requirement, positions: a.positions || [], mode: a.account_trading_mode };
}
// signed position in the market's size units (long > 0)
export function posUnits(snap, id, sizeDec) {
  const p = (snap && snap.positions || []).find((x) => +x.market_id === +id); if (!p || !+p.position) return 0n;
  const u = toUnits(p.position, sizeDec); return +p.sign < 0 ? -u : u;
}
const posRow = (snap, id) => (snap && snap.positions || []).find((x) => +x.market_id === +id) || null;
async function nextNonce() { const d = await get(`/nextNonce?account_index=${S.acct}&api_key_index=${KEY_IDX}`); if (d.nonce == null) throw fail('network', 'nonce', { venue: 'lt' }); return +d.nonce; }
const hasKey = (k, pk) => (k.api_keys || []).some((x) => lc(x.public_key).replace(/^0x/, '') === lc(pk).replace(/^0x/, ''));
const slotKeys = async (index) => get(`/apikeys?account_index=${index}&api_key_index=${KEY_IDX}`).catch(() => ({}));

// ---- setup: make this browser's key the account's key at KEY_IDX. plan = true only says what would be asked. Idempotent: a registered key asks nothing. ----
export async function setup({ wallet, plan = false } = {}) {
  const w = walletOf(wallet), ep = ++S.epoch, live = () => { if (ep !== S.epoch) throw fail('stale', 'the wallet changed', { venue: 'lt' }); };
  const index = await accountIndex(w.address); live();
  if (index == null) return { venue: 'lt', ready: false, code: 'no-account', asks: [], text: 'No Lighter account for this wallet yet: deposit USDC on app.lighter.xyz first. Hyduo never moves funds.' };
  await load(); live();
  let sd = await secret(KIND, w.address, false); live();
  S.addr = w.address; S.acct = index; S.nonce = null; S.on = false; S.pk = null;
  const have = await slotKeys(index); live();
  if (sd) {
    const c = await call('_createClient', sd, CHAIN, index, 0, KEY_IDX); S.pk = c.pk;
    if (hasKey(have, c.pk)) { S.on = true; return { venue: 'lt', ready: true, index, asks: [], keep: keep() }; }
  }
  const taken = (have.api_keys || []).some((x) => x.public_key && !/^0*$/.test(String(x.public_key).replace(/^0x/, '')));
  const ask = { venue: 'lt', method: 'personal_sign', what: `Lighter's own message «Register Lighter Account» for account ${index}, API key slot ${KEY_IDX}`,
    why: 'puts a trading key made in this browser on your Lighter account. It can open and close positions and set leverage; it cannot send your funds to anyone else. No gas, no fee.',
    replaces: taken ? `slot ${KEY_IDX} already holds another key (another browser, or another app using this slot); it will be replaced` : null };
  if (plan) return { venue: 'lt', ready: false, index, asks: [ask] };
  sd = await secret(KIND, w.address, true, true); live();          // a fresh key each registration
  const n = await nextNonce(); live();
  const c = await call('_createClient', sd, CHAIN, index, n, KEY_IDX); live();
  const body = String(c.body || ''), hx = (v) => '0x' + BigInt(v).toString(16).padStart(16, '0');
  if (!body.startsWith('Register Lighter Account') || !body.includes('account index: ' + hx(index)) || !body.includes('api key index: ' + hx(KEY_IDX))) throw fail('signature', 'unexpected registration text', { venue: 'lt' });
  const msg = '0x' + Array.from(new TextEncoder().encode(body), (b) => b.toString(16).padStart(2, '0')).join('');
  const l1 = await w.call('personal_sign', [msg, w.address]); live();
  const tx = await call('_signChangePubKey', index, l1, n, KEY_IDX); live();
  await send(TX.changePubKey, tx.txInfo);
  for (let i = 0; i < 15; i++) {                                     // accepted ≠ applied: wait until Lighter lists the key
    await sleep(2000); live();
    if (hasKey(await slotKeys(index), c.pk)) { S.pk = c.pk; S.on = true; S.nonce = null; return { venue: 'lt', ready: true, index, fresh: true, asks: [], keep: keep() }; }
  }
  throw fail('pending', 'Lighter has not applied the key yet', { venue: 'lt' });
}
export async function status(addr) {
  const a = lc(addr), index = await accountIndex(a).catch(() => null);
  if (index == null) return { venue: 'lt', account: false, ready: false };
  const sd = await secret(KIND, a, false); if (!sd) return { venue: 'lt', account: true, index, ready: false };
  await load(); const c = await call('_createClient', sd, CHAIN, index, 0, KEY_IDX);
  const on = hasKey(await slotKeys(index), c.pk);
  if (S.addr === a || S.addr == null) { S.addr = a; S.acct = index; S.pk = c.pk; S.on = on; }
  return { venue: 'lt', account: true, index, ready: on, keep: keep() };
}
export async function forget(addr) { await forgetSecret(KIND, addr); if (S.addr === lc(addr)) reset(); }
export function reset() { S.epoch += 1; S.addr = null; S.acct = null; S.pk = null; S.on = false; S.nonce = null; S.queue = Promise.resolve(); }

// ---- sending: one key, one queue, nonces in order ----
async function send(type, info) {
  let r;
  try { r = await http(API + '/sendTx', { method: 'POST', form: true, body: { tx_type: String(type), tx_info: info }, sent: true }); }
  catch (e) { throw Object.assign(e, { venue: 'lt' }); }
  const d = r.data;
  if (d && d.code === 200) return d;
  if (d && d.code === 29500) throw fail('unknown', 'internal error at Lighter', { venue: 'lt' });
  if (d && d.code) throw ltErr(d);
  throw fail('unknown', 'HTTP ' + r.status, { venue: 'lt' });
}
async function txByHash(hash) { const d = await get('/tx?by=hash&value=' + hash); return d.code === 21500 || d.hash == null ? null : d; }
function verdict(t) {
  let ev = {}; try { ev = JSON.parse(t.event_info || '{}') || {}; } catch { /* none */ }
  const ae = String(ev.ae || '');
  if (t.status === 0 || ae) { const l = lc(ae), hit = AE.find(([k]) => l.includes(k)), m = /\b(2\d{4}|5\d{4})\b/.exec(ae), n = hit ? hit[1] : m ? +m[1] : null; return { status: 'failed', lighter: n, code: ERR[n] || 'rejected', detail: ae }; }
  return t.status === 2 || t.status === 3 ? { status: 'executed', to: ev.to || null } : null;
}
async function settle(hash, ms = 5000) {
  const t0 = Date.now();
  for (let i = 0; ; i++) {
    await sleep(Math.min(250 * (i + 1), 1000));
    const t = await txByHash(hash).catch(() => null), v = t && verdict(t); if (v) return v;
    if (Date.now() - t0 > ms) return { status: 'pending' };
  }
}
// no answer to a send: it may have landed. Never signed again blind: the hash decides, then the nonce.
async function resolveUnknown(tx, n) {
  S.nonce = null;
  for (let i = 0; i < 5; i++) {
    await sleep(500 * (i + 1));
    const t = await txByHash(tx.txHash).catch(() => null); if (!t) continue;
    const v = verdict(t) || await settle(tx.txHash);
    if (v.status === 'failed') throw fail(v.code, 'Lighter refused it', { venue: 'lt', lighter: v.lighter, hash: tx.txHash, detail: v.detail });
    if (v.status === 'executed') return { hash: tx.txHash, nonce: n, recovered: true, status: 'executed', to: v.to };
    break;
  }
  let nn = null; try { nn = await nextNonce(); } catch { /* unread */ }
  if (nn === n) throw fail('rejected', 'it did not go through', { venue: 'lt', hash: tx.txHash, notSent: true });
  throw fail('unknown', 'still no answer from Lighter', { venue: 'lt', hash: tx.txHash });
}
function signed(fn, type, args) {
  const ep = S.epoch;
  const run = async () => {
    if (ep !== S.epoch) throw fail('stale', 'the wallet changed', { venue: 'lt' });
    if (S.acct == null || !S.on) throw fail('setup', 'Lighter key not set up', { venue: 'lt' });
    for (let attempt = 0; attempt < 2; attempt++) {
      if (S.nonce == null) S.nonce = await nextNonce();
      const n = S.nonce, tx = await call(fn, S.acct, ...args, n);
      try { const d = await send(type, tx.txInfo); S.nonce = n + 1; return { hash: d.tx_hash || tx.txHash, nonce: n }; }
      catch (e) {
        if (e.code === 'unknown') return await resolveUnknown(tx, n);
        S.nonce = null;
        if (e.code === 'key') S.on = false;
        if (e.code !== 'nonce' || attempt) throw e;
      }
    }
  };
  const p = S.queue.then(run, run); S.queue = p.catch(() => {}); return p;
}
const coi = () => { const c = Math.max(S.coi + 1, Date.now() * 64 + Math.floor(Math.random() * 64)); S.coi = c; return c; };

// ---- leverage: cross, imf = 10000 / leverage; skipped when the market already has it; the verdict is awaited before any order ----
export async function ensureLeverage(id, lev) {
  const m = await market(id), imf = Math.floor(10000 / lev);
  if (imf < +m.min_initial_margin_fraction) throw fail('lev', `Lighter allows at most ${Math.floor(10000 / +m.min_initial_margin_fraction)}x here`, { venue: 'lt' });
  const snap = await snapshot(S.acct), row = posRow(snap, id);
  if (row && Number(toUnits(row.initial_margin_fraction || '0', 2)) === imf && +row.margin_mode === 0) return { changed: false };   // the field is a percent with 2 decimals (units(imf, 2))
  if (row && +row.position && +row.margin_mode === 1) throw fail('mode-locked', 'an isolated position is open on this Lighter market', { venue: 'lt' });
  const r = await signed('_signUpdateLeverage', TX.updateLeverage, [+id, imf, 0]);
  const v = r.recovered ? { status: 'executed' } : await settle(r.hash, 6000);
  if (v.status === 'failed') throw fail(v.code === 'rejected' ? 'lev' : v.code, 'Lighter refused the leverage', { venue: 'lt', lighter: v.lighter, detail: v.detail });
  if (v.status !== 'executed') throw fail('unknown', 'no verdict on the Lighter leverage', { venue: 'lt' });
  return { changed: true };
}

// ---- an IOC market order at the worst accepted price. Returns the filled size in the market's size units, read from the account itself
// (the `to` record holds only the first match, so the position delta is the truth). ----
export async function marketOrder({ id, baseUnits, priceUnits, isAsk, reduceOnly = false }) {
  const m = await market(id), sd = +m.size_decimals;
  const b = BigInt(baseUnits), p = BigInt(priceUnits);
  if (b < 1n || b > (1n << 48n) - 1n) throw fail('format', 'size out of range', { venue: 'lt' });
  if (p < 1n || p > (1n << 32n) - 1n) throw fail('format', 'price out of range', { venue: 'lt' });
  const before = posUnits(await snapshot(S.acct), id, sd);
  const r = await signed('_signCreateOrder', TX.createOrder, [+id, coi(), String(b), String(p), isAsk ? 1 : 0, TYPE.market, TIF.ioc, reduceOnly ? 1 : 0, '0', 0]);
  const v = r.recovered ? { status: 'executed', to: r.to } : await settle(r.hash);
  if (v.status === 'failed') throw fail(v.code, 'Lighter refused the order', { venue: 'lt', lighter: v.lighter, hash: r.hash, detail: v.detail });
  let delta = 0n;
  for (let i = 0; i < 12; i++) {                                     // up to ~4 s for the account to show the fill
    const now = posUnits(await snapshot(S.acct).catch(() => null), id, sd);
    delta = now - before; if (delta !== 0n) break;
    if (v.to && +v.to.st >= 4 && i >= 1) break;                       // canceled with nothing filled
    await sleep(350);
  }
  const filled = delta < 0n ? -delta : delta;
  if (filled === 0n) { const st = v.to && +v.to.st; throw fail(OST[st] || (v.status === 'pending' ? 'unknown' : 'liquidity'), 'the Lighter order did not fill', { venue: 'lt', hash: r.hash, st }); }
  return { venue: 'lt', hash: r.hash, filledUnits: filled, sizeDecimals: sd, filled: fromUnits(filled, sd) };
}

export const state = () => ({ addr: S.addr, index: S.acct, ready: S.on });
