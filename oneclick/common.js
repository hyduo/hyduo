/* Hyduo one-click — shared pieces: stable error codes, HTTP with a timeout, the browser key store, integer decimal math, the wallet adapter.
 * Nothing here talks to the Hyduo server: keys live in this browser only (IndexedDB, AES-GCM under a non-extractable WebCrypto key — the scheme
 * of an earlier in-house Lighter client). Amounts are integers (BigInt) wherever money is counted. */

// ---- stable error codes: the page turns `code` into words; `venue` says where; `detail` is the exchange's own text or number ----
export const CODES = Object.freeze({
  'setup': 'one-click is not set up on this browser for this wallet',
  'no-account': 'no account on the exchange yet (deposit there first)',
  'wrong-wallet': 'the connected wallet is not the one this was set up for',
  'user-rejected': 'the wallet signature was declined',
  'margin': 'not enough free margin for this size and leverage',
  'move-usdc': 'free USDC is on another Hyperliquid dex: move USDC to that dex first',
  'collateral': 'this Hyperliquid dex uses a collateral other than USDC',
  'min': 'the size is under the venue minimum',
  'lev': 'the leverage is above the market maximum or was refused',
  'mode-locked': 'an open position holds another margin mode',
  'closed': 'the market is not open for trading',
  'price-mismatch': 'the two venues quote this market in different units',
  'liquidity': 'not enough liquidity to fill at the accepted price',
  'slippage': 'the price moved past the accepted slippage',
  'reduce-only': 'a reduce-only order would increase the position',
  'band': 'the price is too far from the oracle or mark',
  'oi-cap': 'the market is at its open interest cap',
  'key': 'the trading key is not registered (set up again)',
  'nonce': 'nonce refused',
  'signature': 'the exchange did not accept the signature',
  'rate': 'rate limited, try again in a moment',
  'format': 'an amount or price was malformed',
  'network': 'the exchange did not answer',
  'unknown': 'sent, but the outcome is not known yet',
  'pending': 'accepted, not applied yet',
  'rejected': 'the exchange refused it',
  'busy': 'another one-click action is running',
  'stale': 'the wallet changed mid-way',
  'signer': 'the Lighter signer did not load',
  'leg1-failed': 'the first leg did not open; nothing is open',
  'leg2-failed': 'the second leg did not open; the first was closed at once',
  'unwind-failed': 'the second leg did not open and closing the first did not complete: one leg is OPEN',
  'partial': 'the legs filled different sizes; the excess was closed',
  'no-position': 'nothing to close',
  // u1-keys: the key limits (Lighter setApiKeyRestrictions errors 71001–71003, docs integration-guides/api-keys; a Hyperliquid agent's valid_until)
  'key-expired': 'the trading key expired: extend it in Settings',
  'market-not-allowed': 'the trading key is not allowed to trade this market yet',
  'not-allowed': 'the trading key is not allowed to do this',
  'markets-unknown': "the expired key's market list can't be read in this browser: extend it from the market you trade",
  'too-many-markets': 'the Lighter key already names 16 markets, each with an open position here',
});

export const fail = (code, msg, extra) => Object.assign(new Error(msg || CODES[code] || code), { code, ...extra });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const lc = (v) => String(v || '').toLowerCase();
const TIMEOUT = 10000;
const signal = (ms = TIMEOUT) => { try { return AbortSignal.timeout(ms); } catch { return undefined; } };

// JSON over HTTP. `sent` = the request may have reached the exchange (POST): a lost answer is 'unknown', never retried blind.
export async function http(url, { method = 'GET', body = null, headers = {}, form = false, sent = false, ms } = {}) {
  const h = { accept: 'application/json', ...headers };
  let payload;
  if (body != null) { if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(body); } else { h['content-type'] = 'application/json'; payload = JSON.stringify(body); } }
  let r;
  try { r = await fetch(url, { method, headers: h, body: payload, signal: signal(ms) }); }
  catch { throw fail(sent ? 'unknown' : 'network', sent ? 'no answer' : 'did not answer'); }
  if (r.status === 429) throw fail('rate', 'too many requests', { status: 429 });
  const text = await r.text();
  let d = null; try { d = JSON.parse(text); } catch { d = text; }
  return { status: r.status, ok: r.ok, data: d };
}

// ---- integer decimal math: a decimal string or number <-> BigInt units at d decimals (floor) ----
export function toUnits(v, d) {
  let s = typeof v === 'number' ? numStr(v) : String(v).trim();
  if (!/^-?\d*\.?\d*$/.test(s) || !/\d/.test(s)) throw fail('format', 'not a number: ' + s);
  const neg = s.startsWith('-'); if (neg) s = s.slice(1);
  const [i, f = ''] = s.split('.');
  const u = BigInt(i || '0') * 10n ** BigInt(d) + BigInt((f + '0'.repeat(d)).slice(0, d) || '0');
  return neg ? -u : u;
}
export function fromUnits(u, d) {
  let n = BigInt(u); const neg = n < 0n; if (neg) n = -n;
  const p = 10n ** BigInt(d), i = n / p, f = (n % p).toString().padStart(d, '0').replace(/0+$/, '');
  return (neg ? '-' : '') + i.toString() + (f ? '.' + f : '');
}
// a JS number as a plain decimal string (no exponent), up to 18 decimals
export function numStr(x) {
  if (!Number.isFinite(x)) throw fail('format', 'not finite');
  const s = String(x); if (!/e/i.test(s)) return s;
  return x.toFixed(18).replace(/\.?0+$/, '');
}

// ---- the wallet: an EIP-1193 provider (Privy's, MetaMask's…) and the signed-in address ----
// wallet = { address, provider } where provider is EIP-1193 (provider.request({method, params})), or the provider itself with an `address` field
export function walletOf(w) {
  if (!w || !w.address) throw fail('setup', 'no wallet');
  const p = w.provider && typeof w.provider.request === 'function' ? w.provider : typeof w.request === 'function' ? w : null;
  if (!p) throw fail('setup', 'the wallet has no EIP-1193 request()');
  const request = (method, params) => p.request({ method, params });
  return {
    address: lc(w.address),
    async call(method, params) {
      try { return await request(method, params); }
      catch (e) { if (e && (e.code === 4001 || /reject|denied|cancel/i.test(String(e.message)))) throw fail('user-rejected', 'declined in the wallet'); throw fail('rejected', String((e && e.message) || e)); }
    },
  };
}

// ---- the key store: one secret per (kind, wallet address), AES-GCM with a non-extractable key kept by IndexedDB.
// Without IndexedDB (private window, Node) the secret lives in memory for this page only and keep() says 'session'. ----
// the IndexedDB name keeps its first-build spelling on purpose: renaming it would lose every key a browser already holds
const DB = 'parallax.oneclick', MEM = new Map(); let KEEP = null;
const hasIDB = () => typeof indexedDB !== 'undefined' && typeof crypto !== 'undefined' && crypto.subtle;
const dbOpen = () => new Promise((ok, no) => { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => { r.result.createObjectStore('wrap'); r.result.createObjectStore('keys'); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); r.onblocked = () => no(new Error('blocked')); });
const dbDo = (d, st, mode, fn) => new Promise((ok, no) => { const t = d.transaction(st, mode), q = fn(t.objectStore(st)); t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error); });
async function wrapKey(d) {
  let k = await dbDo(d, 'wrap', 'readonly', (s) => s.get('k')); if (k) return k;
  k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  try { await dbDo(d, 'wrap', 'readwrite', (s) => s.add(k, 'k')); } catch { k = await dbDo(d, 'wrap', 'readonly', (s) => s.get('k')); }   // another tab was first
  if (!k) throw new Error('no key'); return k;
}
export const randomHex = (n = 32) => '0x' + Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => x.toString(16).padStart(2, '0')).join('');
// read (create = false never makes one) or create the secret. → hex string or null
// u1-keys: `value` (with create + fresh) stores that secret instead of a new random one: hl.js puts an agent key back after a failed «Extend»
export async function secret(kind, addr, create = false, fresh = false, value = null) {
  const id = kind + ':' + lc(addr), aad = new TextEncoder().encode(id);
  if (!hasIDB()) { KEEP = 'session'; if ((fresh || !MEM.has(id)) && create) MEM.set(id, value || randomHex()); return MEM.get(id) || null; }
  let d = null;
  try {
    d = await dbOpen();
    const k = await wrapKey(d);
    if (!fresh) {
      const rec = await dbDo(d, 'keys', 'readonly', (s) => s.get(id));
      if (rec) {
        try { const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv, additionalData: aad }, k, rec.ct); KEEP = 'stored'; return new TextDecoder().decode(pt); }
        catch { await dbDo(d, 'keys', 'readwrite', (s) => s.delete(id)); }   // unreadable (the browser dropped the wrap key): none
      }
    }
    if (!create) { KEEP = 'stored'; return null; }
    const s = value || randomHex(), iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, k, new TextEncoder().encode(s));
    await dbDo(d, 'keys', 'readwrite', (x) => x.put({ iv, ct }, id));
    KEEP = 'stored'; return s;
  } catch {
    KEEP = 'session';
    if ((fresh || !MEM.has(id)) && create) MEM.set(id, value || randomHex());
    return MEM.get(id) || null;
  } finally { if (d) d.close(); }
}
export async function forgetSecret(kind, addr) {
  const id = kind + ':' + lc(addr); MEM.delete(id);
  if (!hasIDB()) return;
  try { const d = await dbOpen(); await dbDo(d, 'keys', 'readwrite', (s) => s.delete(id)); d.close(); } catch { /* nothing stored */ }
}
export const keep = () => KEEP;   // 'stored' | 'session' | null

// ---- u1-keys: the key limits this browser set, per (kind, address). Public facts (market ids, expiry), not secrets: localStorage, memory
// when it is missing (Node, a blocked store). The exchange's own answer wins when it can be read; this is the fallback and the replay guard. ----
const NOTES = new Map();
const noteKey = (kind, addr) => 'hyduo.oc.' + kind + ':' + lc(addr);
export function note(kind, addr, val) {
  const k = noteKey(kind, addr);
  if (val === undefined) { try { const s = globalThis.localStorage && globalThis.localStorage.getItem(k); if (s) return JSON.parse(s); } catch { /* none */ } return NOTES.get(k) || null; }
  if (val === null) NOTES.delete(k); else NOTES.set(k, val);
  try { if (globalThis.localStorage) { if (val === null) globalThis.localStorage.removeItem(k); else globalThis.localStorage.setItem(k, JSON.stringify(val)); } } catch { /* memory only */ }
  return val;
}
export const DAY_S = 86400;
export const KEY_DAYS = 30, KEY_DAYS_MAX = 180;   // the default and the limit of both venues (Lighter: valid_until ≤ 180 days; Hyperliquid: agent valid_until ≤ 180 days)
