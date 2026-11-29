/* Hyduo one-click — Lighter MAINNET leg. Adapted from an earlier in-house Lighter client.
 * What changed for mainnet: REST https://mainnet.zklighter.elliot.ai/api/v1, signing chain id 304 (lighter-python signer_client.py: 304 for
 * "mainnet.zklighter"; docs.lighter.xyz quickstart-typescript: LIGHTER_CHAIN_ID 304, 300 testnet), USDC collateral, markets from /orderBookDetails.
 * Keys never leave the browser: a random seed per wallet, AES-GCM-encrypted under a non-extractable WebCrypto key (common.js secret()). The
 * official signer (vendor/lighter, lighter-go v1.0.12 web-wasm) turns it into the API key; the wallet signs Lighter's
 * own «Register Lighter Account» text once to put that key on the user's own account. An API key trades, cancels and sets leverage; it cannot
 * send funds to another owner (docs: integration-guides/api-keys). No integrator is ever set: the signer gets no integrator arguments (= none).
 * Orders go straight to Lighter's sendTx; nothing goes through Hyduo. */
import { fail, sleep, lc, http, toUnits, fromUnits, secret, forgetSecret, keep, walletOf, note, DAY_S, KEY_DAYS, KEY_DAYS_MAX } from './common.js';

export const API = 'https://mainnet.zklighter.elliot.ai/api/v1';
export const CHAIN = 304;            // Lighter mainnet signing chain id (not an EVM chain id)
export const KEY_IDX = 201;          // our API key slot: 0–3 are Lighter's apps, 4–254 are free (docs: api-keys). setup() says if the slot holds another key.
export const TX = { changePubKey: 8, createOrder: 14, updateLeverage: 20 };
const TYPE = { limit: 0, market: 1 }, TIF = { ioc: 0, gtt: 1, post: 2 };
const KIND = 'lt-seed';
// Lighter's list (docs.lighter.xyz/developers/reference/data-structures-constants-and-errors.md); anything else stays 'rejected' with `detail`
const ERR = { 21100: 'no-account', 21104: 'nonce', 21108: 'key', 21109: 'key', 21120: 'signature', 21111: 'margin', 21112: 'margin', 21507: 'margin', 21508: 'margin', 21132: 'mode-locked', 21133: 'lev', 21163: 'mode-locked', 21738: 'reduce-only', 21740: 'reduce-only',
  21733: 'band', 21734: 'band', 21753: 'band', 21506: 'rate', 23000: 'rate', 23004: 'rate', 21301: 'margin', 21739: 'margin', 21638: 'closed', 21605: 'closed', 21706: 'min', 21711: 'format',
  // u1-keys: key restriction errors (docs integration-guides/api-keys «Restriction errors»): 71001 expired, 71002 market not in the whitelist,
  // 71003 action not allowed, 71004 stale restriction timestamp, 71005 public key mismatch, 20001 invalid parameter or signature
  // 71004 stays 'rejected' (not 'nonce'): the order queue retries a refused nonce, and a restriction timestamp is no order nonce
  71001: 'key-expired', 71002: 'market-not-allowed', 71003: 'not-allowed', 71004: 'rejected', 71005: 'key', 20001: 'signature' };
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
// u1-keys: `markets` (Lighter market ids, the one being opened first) and `days` are the limits the fresh key gets right after registration (restrict()).
export async function setup({ wallet, plan = false, markets: scope = [], days = KEY_DAYS } = {}) {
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
  // u1-keys: a fresh key starts with no restrictions (docs «Key rotation»), so setup asks one more signature: Lighter's «Set API Key Restrictions»
  if (plan) return { venue: 'lt', ready: false, index, asks: [ask, restrictAsk(index, await scopeOf(scope), untilOf(days))] };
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
    if (hasKey(await slotKeys(index), c.pk)) {
      S.pk = c.pk; S.on = true; S.nonce = null;
      // u1-keys: limit the fresh key at once (markets + expiry). A declined or failed signature leaves a working key with no limits: said in
      // `limits`, shown in Settings («Set limits»); it never blocks the key that is already registered.
      const limits = await restrict({ wallet, markets: scope, days }).then((x) => ({ ok: true, ...x }), (e) => ({ ok: false, code: e.code || 'rejected', text: e.message }));
      return { venue: 'lt', ready: true, index, fresh: true, asks: [], keep: keep(), limits };
    }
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
export async function forget(addr) { await forgetSecret(KIND, addr); note(RKIND, addr, null); if (S.addr === lc(addr)) reset(); }   // u1-keys: the limits record goes with the key
export function reset() { S.epoch += 1; S.addr = null; S.acct = null; S.pk = null; S.on = false; S.nonce = null; S.queue = Promise.resolve(); LIM.key = null; }

// ---- u1-keys: key restrictions — market whitelist + expiry, signed by the L1 wallet (personal_sign), so the API key itself can't loosen them.
// Official sources: docs.lighter.xyz api/api-keys/set-api-key-restrictions (form fields), developers/integration-guides/api-keys
// «API key restrictions» (message template, ≤16 markets, valid_until ≤180 days, timestamp rules, errors 71001–71006, reading with auth);
// lighter-python signer_client.py build_api_key_restrictions_message + test/test_api_key_restrictions.py (the vector in test/run.mjs).
// No IP whitelist: the key lives in a browser whose IP changes. Nothing here sends an order. ----
export const MAX_MARKETS = 16;
const CODES_MU = "the expired key's market list can't be read in this browser";
const RKIND = 'lt-limits';
const LIM = { key: null, at: 0, v: null };
const hex16 = (n) => '0x' + BigInt(n).toString(16).padStart(16, '0');
const bare = (pk) => lc(pk).replace(/^0x/, '');
const utf8Hex = (t) => '0x' + Array.from(new TextEncoder().encode(t), (b) => b.toString(16).padStart(2, '0')).join('');
const nowS = () => Math.floor(Date.now() / 1000);
export const untilOf = (days = KEY_DAYS) => nowS() + Math.round(Math.min(Math.max(+days || KEY_DAYS, 1), KEY_DAYS_MAX) * DAY_S);
// the JSON array string that is sent and signed byte for byte: unique integer ids, ascending, no spaces («[1,2]», never «[1, 2]»)
export const idsJson = (ids) => JSON.stringify([...new Set((ids || []).map(Number).filter((x) => Number.isSafeInteger(x) && x >= 0))].sort((a, b) => a - b));
// the exact text the wallet signs (docs «Signing message»: \n between lines, no trailing newline, numbers as 0x + 16 hex digits)
export function restrictionsMessage({ account, keyIdx = KEY_IDX, pubkey, marketIds, series = '[]', ips = '[]', validUntil, timestamp, chain = CHAIN }) {
  return ['Set API Key Restrictions', '', `account index: ${hex16(account)}`, `api key index: ${hex16(keyIdx)}`, `pubkey: 0x${bare(pubkey)}`,
    `market ids: ${marketIds}`, `series: ${series}`, `allowed ips: ${ips}`, `valid until: ${hex16(validUntil)}`, `timestamp: ${hex16(timestamp)}`,
    `chainId: ${hex16(chain)}`, 'Only sign this message for a trusted client!'].join('\n');
}
// the form body of POST /api/v1/setApiKeyRestrictions (form data, not JSON; every list is the same string the message carries)
export const restrictionsBody = ({ account, keyIdx = KEY_IDX, pubkey, marketIds, validUntil, timestamp, signature }) =>
  ({ account_index: String(account), api_key_index: String(keyIdx), public_key: bare(pubkey), market_ids: marketIds, series: '[]', allowed_ips: '[]', valid_until: String(validUntil), timestamp: String(timestamp), signature });
// the markets a key may name: current Lighter markets only (docs: «Every market id must be a current market»), the first ones kept, ≤ 16
async function scopeOf(ids) {
  const m = await markets().catch(() => null), out = [];
  for (const x of (ids || []).map(Number)) if (Number.isSafeInteger(x) && !out.includes(x) && (!m || m.has(x))) out.push(x);
  return out.slice(0, MAX_MARKETS);
}
const day = (s) => new Date(s * 1000).toISOString().slice(0, 10);
const restrictAsk = (index, ids, until) => ({ venue: 'lt', method: 'personal_sign', kind: 'limits', markets: ids, validUntil: until,
  what: `Lighter's own message «Set API Key Restrictions» for account ${index}, API key slot ${KEY_IDX}: market ids ${idsJson(ids)}, valid until ${day(until)}`,
  why: 'limits the Lighter key made in this browser to these markets and this date. Only your wallet can change the limits; the key itself cannot. No gas, no fee.' });

// what the key may do now: {markets, series, validUntil (unix s, 0 = none), expired, none, ours, src} or null (not read and not set here).
// Read from Lighter (apikeys with an auth token made by this key: docs «Reading restrictions»); the browser's own record is the fallback.
export async function limits({ fresh = false } = {}) {
  if (S.acct == null || !S.pk || !S.addr) return null;
  const ck = S.acct + ':' + S.pk;
  if (!fresh && LIM.key === ck && Date.now() - LIM.at < 30e3) return LIM.v;
  const rec = note(RKIND, S.addr), mine = rec && bare(rec.pk) === bare(S.pk) && +rec.account === +S.acct ? rec : null;
  let v = null;
  try {
    const t = await call('_createAuthToken', S.acct, KEY_IDX);
    const d = await get(`/apikeys?account_index=${S.acct}&api_key_index=${KEY_IDX}&auth=${encodeURIComponent(t.token)}`);
    // an expired key's token can't read its own limits (71001): the market list is then only what this browser set (unknownMarkets without it)
    if (d && d.code === 71001) v = { markets: mine ? mine.markets : [], series: 0, validUntil: mine ? +mine.validUntil : 0, expired: true, src: 'lighter', unknownMarkets: !mine };
    else {
      const k = (d.api_keys || []).find((x) => bare(x.public_key) === bare(S.pk)), r = k && k.restrictions;
      if (r) v = { markets: (r.market_ids || []).map(Number), series: (r.series || []).length, validUntil: +r.valid_until || 0, src: 'lighter' };
    }
  } catch { /* unread: the record below */ }
  if (!v && mine) v = { markets: mine.markets.map(Number), series: 0, validUntil: +mine.validUntil || 0, src: 'browser' };
  // an unread list (expired key, no record here) is never «no limits»: Extend must not treat it as a key without a whitelist
  if (v) { v.expired = !!v.expired || (v.validUntil > 0 && v.validUntil <= nowS()); v.none = !v.unknownMarkets && !v.markets.length && !v.series && !v.validUntil; v.ours = !!mine; }
  if (S.acct + ':' + S.pk === ck) { LIM.key = ck; LIM.at = Date.now(); LIM.v = v; }
  return v;
}
// preflight's question: may the key trade market `id` for the next minutes? → null (yes) | 'key-expired' | 'market-not-allowed'
export function blocks(lim, id, now = Date.now(), soonMs = 10 * 60e3) {
  if (!lim) return null;                                              // no limits known: the exchange itself still refuses (71001 / 71002)
  if (lim.expired || (lim.validUntil > 0 && lim.validUntil * 1000 <= now + soonMs)) return 'key-expired';
  if (lim.markets.length || lim.series) return lim.markets.includes(+id) ? null : 'market-not-allowed';
  return lim.ours && lim.validUntil > 0 ? 'market-not-allowed' : null; // Hyduo set an expiry before any market was named: the first one is allowed with one signature
}
// set the key's limits: replaces all of them (docs). One wallet signature of Lighter's own text. plan = only the ask.
export async function restrict({ wallet, markets: ids = [], days = KEY_DAYS, validUntil = null, plan = false } = {}) {
  const w = walletOf(wallet), ep = S.epoch, live = () => { if (ep !== S.epoch) throw fail('stale', 'the wallet changed', { venue: 'lt' }); };
  if (S.addr !== w.address || S.acct == null || !S.pk || !S.on) throw fail('setup', 'Lighter key not set up', { venue: 'lt' });
  const scope = await scopeOf(ids); live();
  // last line of defence: «[]» = every market at Lighter. Never send it for THIS key (same account + pubkey) when a
  // non-empty whitelist is known for it — from the last read (LIM.v) or this browser's record; a brand-new key (other pubkey) is not affected
  if (!scope.length) {
    const r0 = note(RKIND, w.address), same = S.acct + ':' + S.pk;
    const known = (LIM.key === same && LIM.v && ((LIM.v.markets || []).length || LIM.v.unknownMarkets)) || (r0 && bare(r0.pk) === bare(S.pk) && (r0.markets || []).length);
    if (known) throw fail('markets-unknown', CODES_MU, { venue: 'lt' });
  }
  const until = validUntil != null ? Math.floor(+validUntil) : untilOf(days);
  if (!(until > nowS()) || until > nowS() + KEY_DAYS_MAX * DAY_S) throw fail('format', 'the expiry must be within 180 days', { venue: 'lt' });
  const ask = restrictAsk(S.acct, scope, until);
  if (plan) return { venue: 'lt', asks: [ask] };
  const rec = note(RKIND, w.address), account = S.acct, pubkey = S.pk, marketIds = idsJson(scope);
  const timestamp = Math.max(nowS(), rec && bare(rec.pk) === bare(pubkey) ? +rec.ts + 1 : 0);   // docs «Timestamp rules»: above the stored one
  const msg = restrictionsMessage({ account, pubkey, marketIds, validUntil: until, timestamp });
  const signature = await w.call('personal_sign', [utf8Hex(msg), w.address]); live();
  let r;
  try { r = await http(API + '/setApiKeyRestrictions', { method: 'POST', form: true, body: restrictionsBody({ account, pubkey, marketIds, validUntil: until, timestamp, signature }), sent: true }); }
  catch (e) { throw Object.assign(e, { venue: 'lt' }); }
  const d = r.data;
  if (!(d && d.code === 200)) { if (d && d.code) throw ltErr(d); throw fail('unknown', 'HTTP ' + r.status, { venue: 'lt' }); }
  note(RKIND, w.address, { account, pk: bare(pubkey), markets: JSON.parse(marketIds), validUntil: until, ts: timestamp });
  const v = { markets: JSON.parse(marketIds), series: 0, validUntil: until, expired: false, none: false, ours: true, src: 'sent' };
  LIM.key = account + ':' + pubkey; LIM.at = Date.now(); LIM.v = v;
  return { venue: 'lt', ...v };
}
// Settings «Extend»: the same markets, a new expiry. The markets are the ones the key has now; unread → `held` (what the page knows the
// account trades through Hyduo), never an empty list by accident when a whitelist was there.
export async function extend({ wallet, days = KEY_DAYS, held = [], plan = false } = {}) {
  const lim = await limits({ fresh: true });
  // the list as Lighter has it; no whitelist at all (a key from before u1-keys): `held` only narrows it; a list that can't be read (an
  // expired key set elsewhere): what is known + `held` (the page passes the market in hand first), never a silent [] for a whitelisted key
  const ids = !lim || lim.none ? held : lim.unknownMarkets ? [...held, ...lim.markets] : lim.markets;
  // unread list and no market in hand: refuse — «[]» would lift the whitelist (Lighter: an empty market_ids = every market)
  if (lim && lim.unknownMarkets && !ids.length) throw fail('markets-unknown', CODES_MU, { venue: 'lt' });
  return restrict({ wallet, markets: ids, days, plan });
}
// «Allow this market»: add `id` to the whitelist, keep the expiry when it has more than a day left (else a fresh one). Over 16: the
// markets without a Lighter position here make room first; none can → 'format'.
export async function allow({ wallet, id, plan = false } = {}) {
  const lim = await limits({ fresh: true });
  let ids = [+id, ...((lim && lim.markets) || []).filter((x) => x !== +id)];
  if (ids.length > MAX_MARKETS) {
    const snap = await snapshot(S.acct).catch(() => null), held = new Set(((snap && snap.positions) || []).filter((p) => +p.position).map((p) => +p.market_id));
    while (ids.length > MAX_MARKETS) { const i = ids.findLastIndex((x, j) => j > 0 && !held.has(x)); if (i < 0) throw fail('too-many-markets', `a Lighter key can name at most ${MAX_MARKETS} markets`, { venue: 'lt' }); ids.splice(i, 1); }
  }
  const keepUntil = lim && lim.validUntil > nowS() + DAY_S ? lim.validUntil : null;
  return restrict({ wallet, markets: ids, validUntil: keepUntil, days: KEY_DAYS, plan });
}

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
