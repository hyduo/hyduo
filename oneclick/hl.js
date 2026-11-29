/* Hyduo one-click — Hyperliquid leg (mainnet). Implemented from the official docs (for-developers/api: exchange-endpoint, signing, asset-ids,
 * tick-and-lot-size, nonces-and-api-wallets, info-endpoint) and cross-checked against hyperliquid-python-sdk (signing.py, exchange.py, info.py).
 * The user's wallet signs ONE thing, once: approveAgent for a key made in this browser (an API wallet: it can trade, it cannot withdraw).
 * The agent key is stored like the Lighter seed (common.js secret(): AES-GCM, non-extractable WebCrypto key, IndexedDB) and signs orders and
 * leverage changes; they go straight to api.hyperliquid.xyz. No builder code on any order (Hyduo takes no fee). Funds are never moved:
 * a HIP-3 dex short of margin gets the reason «move USDC to <dex>», nothing else. */
import { fail, sleep, lc, http, toUnits, fromUnits, secret, forgetSecret, keep, walletOf, randomHex, note, DAY_S, KEY_DAYS, KEY_DAYS_MAX } from './common.js';
import * as SG from './hl-sign.js';

export const API = 'https://api.hyperliquid.xyz';
export const AGENT_NAME = 'Hyduo';       // a named agent: approving it again replaces only Hyduo's previous agent, never the user's unnamed one or other apps'
const KIND = 'hl-agent';
const S = { addr: null, priv: null, agent: null, on: false, nonce: 0, queue: Promise.resolve(), epoch: 0, dexes: null, dexAt: 0, meta: new Map(), ctx: new Map(), until: null };
// u1-keys: the agent's expiry. Official: exchange-endpoint «Approve an API wallet» — agentName: «A custom expiration can be set by appending
// valid_until {timestamp} after the name. The expiration can be at most 180 days in the future». The timestamp is in ms like every Hyperliquid
// timestamp (extraAgents answers validUntil in ms: hyperliquid-python-sdk info.py extra_agents). The name before the suffix stays «Hyduo», so
// a new approval still replaces only Hyduo's agent (nonces-and-api-wallets: «a matching name»).
const LKIND = 'hl-limits';
// u1-keys: THE switch for the Hyperliquid expiry. false = approveAgent byte-identical to
// c10 (agentName exactly "Hyduo"), no expiry read or shown («no expiry, revoke any time»), no «Extend» for Hyperliquid. true = the code below.
export const HL_EXPIRY = false;
let EXPIRY = HL_EXPIRY;
export const expiryOn = () => EXPIRY;
export function _hlExpiry(v) { EXPIRY = v == null ? HL_EXPIRY : !!v; }   // tests only (test/keys.mjs): run both ways; no argument puts the constant back
export const agentNameFor = (untilMs) => `${AGENT_NAME} valid_until ${Math.floor(untilMs)}`;
export const untilMsOf = (days = KEY_DAYS) => Date.now() + Math.round(Math.min(Math.max(+days || KEY_DAYS, 1), KEY_DAYS_MAX) * DAY_S) * 1000;

// the exchange's words → our codes (docs: error-responses, signing)
const RULES = [[/does not exist/i, 'key'], [/must deposit/i, 'no-account'], [/insufficient margin|not enough margin/i, 'margin'], [/minimum value/i, 'min'],
  [/could not immediately match|no liquidity/i, 'liquidity'], [/reduce only/i, 'reduce-only'], [/too far from oracle|price too far/i, 'band'], [/open interest/i, 'oi-cap'],
  [/tick size|invalid price|invalid size|sz decimals/i, 'format'], [/leverage/i, 'lev'], [/nonce/i, 'nonce'], [/signature/i, 'signature'], [/margin tier/i, 'margin'], [/halted|not trading|delisted/i, 'closed']];
export const codeOf = (text) => { const t = String(text || ''); const r = RULES.find(([re]) => re.test(t)); return r ? r[1] : 'rejected'; };
const hlErr = (text, extra) => fail(codeOf(text), String(text || 'Hyperliquid refused it'), { venue: 'hl', detail: String(text || ''), ...extra });

export async function info(body) {
  const r = await http(API + '/info', { method: 'POST', body }).catch((e) => { throw Object.assign(e, { venue: 'hl' }); });
  if (!r.ok) throw fail('network', 'HTTP ' + r.status, { venue: 'hl' });
  return r.data;
}
async function exchange(payload) {
  const r = await http(API + '/exchange', { method: 'POST', body: payload, sent: true }).catch((e) => { throw Object.assign(e, { venue: 'hl' }); });
  const d = r.data;
  if (d && d.status === 'ok') return d.response;
  if (d && d.status === 'err') throw hlErr(d.response);
  if (r.status >= 500 || !d) throw fail('unknown', 'HTTP ' + r.status, { venue: 'hl' });
  throw hlErr(typeof d === 'string' ? d : JSON.stringify(d));
}

// ---- markets: perpDexs order gives the HIP-3 dex index; meta(dex) gives the index in that dex ----
export async function perpDexs(force) {
  if (!force && S.dexes && Date.now() - S.dexAt < 600e3) return S.dexes;
  S.dexes = await info({ type: 'perpDexs' }); S.dexAt = Date.now(); return S.dexes;
}
async function metaCtx(dex, fresh) {
  const c = S.ctx.get(dex); if (c && !fresh && Date.now() - c.at < 5000) return c;
  const [meta, ctxs] = await info({ type: 'metaAndAssetCtxs', ...(dex ? { dex } : {}) });
  const v = { meta, ctxs, at: Date.now() }; S.ctx.set(dex, v); return v;
}
// {name, dex, dexIndex, index, asset, szDecimals, maxLeverage, isolatedOnly, collateral, markPx, midPx, impact, vol, delisted}
export async function asset(name, fresh = false) {
  const dex = SG.dexOf(name);
  let dexIndex = 0;
  if (dex) { const list = await perpDexs(); dexIndex = list.findIndex((d) => d && d.name === dex); if (dexIndex < 1) throw fail('closed', 'no such Hyperliquid dex: ' + dex, { venue: 'hl' }); }
  const { meta, ctxs } = await metaCtx(dex, fresh), index = meta.universe.findIndex((u) => u.name === name);
  if (index < 0) throw fail('closed', 'no such Hyperliquid market: ' + name, { venue: 'hl' });
  const u = meta.universe[index], c = ctxs[index] || {};
  return { name, dex, dexIndex, index, asset: SG.assetId(dexIndex, index), szDecimals: +u.szDecimals, maxLeverage: +u.maxLeverage,
    isolatedOnly: !!(u.onlyIsolated || u.marginMode === 'noCross' || u.marginMode === 'strictIsolated'), collateral: meta.collateralToken ?? 0,
    markPx: +c.markPx || 0, midPx: +c.midPx || 0, impact: c.impactPxs || null, vol: +c.dayNtlVlm || 0, oi: +c.openInterest || 0, delisted: !!u.isDelisted };
}

// ---- account reads (public; the agent never reads, the user address does) ----
export const role = (addr) => info({ type: 'userRole', user: lc(addr) });
export const clearinghouse = (addr, dex = '') => info({ type: 'clearinghouseState', user: lc(addr), dex });
// free USDC for a new position on `dex`. Unified/portfolio accounts margin from spot USDC; dexAbstraction lets a HIP-3 dex draw from the main dex.
export async function freeMargin(addr, dex = '') {
  const ab = await info({ type: 'userAbstraction', user: lc(addr) }).catch(() => 'default');
  if (ab === 'unifiedAccount' || ab === 'portfolioMargin') {
    const sp = await info({ type: 'spotClearinghouseState', user: lc(addr) }), b = (sp.balances || []).find((x) => x.coin === 'USDC');
    return { free: b ? Math.max(0, +b.total - +b.hold) : 0, main: null, mode: ab };
  }
  const main = +(await clearinghouse(addr, '')).withdrawable || 0;
  if (!dex) return { free: main, main, mode: ab };
  const here = +(await clearinghouse(addr, dex)).withdrawable || 0;
  return ab === 'dexAbstraction' ? { free: here + main, main, here, mode: ab } : { free: here, main, here, mode: ab };
}
export async function position(addr, name) {
  const st = await clearinghouse(addr, SG.dexOf(name)), p = (st.assetPositions || []).map((x) => x.position).find((x) => x.coin === name);
  return p ? { szi: p.szi, entry: p.entryPx, lev: p.leverage, liq: p.liquidationPx, upnl: p.unrealizedPnl } : null;
}

// ---- setup: approve this browser's agent. plan = true only says what the wallet would be asked. Idempotent: an approved agent asks nothing. ----
async function agentOk(agent, user) { const r = await role(agent).catch(() => null); return !!(r && r.role === 'agent' && r.data && lc(r.data.user) === lc(user)); }
// u1-keys: `days` = the agent's expiry (default 30, at most 180); `renew` = Settings «Extend»: a fresh agent with a new expiry even when the
// current one works (an agent's expiry can only be set by approving it, and an agent address is never reused: docs «API wallet pruning»)
export async function setup({ wallet, plan = false, days = KEY_DAYS, renew = false } = {}) {
  const w = walletOf(wallet), ep = ++S.epoch, live = () => { if (ep !== S.epoch) throw fail('stale', 'the wallet changed', { venue: 'hl' }); };
  const have = await secret(KIND, w.address, false); live();
  if (have && !renew) { const a = SG.addressOf(have); if (await agentOk(a, w.address)) { S.addr = w.address; S.priv = have; S.agent = a; S.on = true; S.until = EXPIRY ? recUntil(w.address, a) : null; return { venue: 'hl', ready: true, agent: a, asks: [], keep: keep() }; } }
  live();
  const r = await role(w.address);
  if (!r || r.role === 'missing') return { venue: 'hl', ready: false, code: 'no-account', asks: [], text: 'No Hyperliquid account for this wallet yet: deposit USDC on app.hyperliquid.xyz first. Hyduo never moves funds.' };
  if (r.role !== 'user') return { venue: 'hl', ready: false, code: 'wrong-wallet', asks: [], text: `This address is a Hyperliquid ${r.role}, not a main account.` };
  const untilMs = EXPIRY ? untilMsOf(days) : null;                   // u1-keys: the expiry goes into the signed name (only with HL_EXPIRY)
  const ask = { venue: 'hl', method: 'eth_signTypedData_v4', validUntil: untilMs, what: `Hyperliquid «ApproveAgent»: API wallet named "${AGENT_NAME}", made in this browser` + (untilMs ? `, valid until ${new Date(untilMs).toISOString().slice(0, 10)}` : ''),
    why: 'lets this browser place and close orders and set leverage on your Hyperliquid account. An API wallet cannot withdraw or transfer funds. No gas, no fee, no builder code.' };
  if (plan) return { venue: 'hl', ready: false, asks: [ask] };
  const chain = await w.call('eth_chainId', []); live();
  const priv = await secret(KIND, w.address, true, true);           // never reuse an agent address (docs: API wallet pruning)
  // u1-keys: «Extend» (renew) must never lose the agent that works: until Hyperliquid has taken the new approval, any failure (declined,
  // wrong wallet, refused, wallet changed) puts the old key back. A first setup behaves as before (renew = false: nothing to put back).
  const keepOld = async () => { if (renew && have) await secret(KIND, w.address, true, true, have).catch(() => {}); };
  const agent = SG.addressOf(priv), nonce = Date.now();
  try {
    live();
    const action = SG.approveAgentAction({ agentAddress: agent, agentName: untilMs ? agentNameFor(untilMs) : AGENT_NAME, nonce, signatureChainId: '0x' + parseInt(chain, 16).toString(16) });   // u1-keys: «Hyduo valid_until <ms>»
    const td = SG.approveAgentTypedData(action);
    const raw = await w.call('eth_signTypedData_v4', [w.address, SG.typedDataJson(td)]); live();
    const sig = SG.splitSig(raw);
    if (lc(SG.recoverAddress(SG.typedDigest(td), sig)) !== w.address) { await forgetSecret(KIND, w.address); throw fail('wrong-wallet', 'the signature is not from the signed-in wallet', { venue: 'hl' }); }
    try { await exchange({ action, nonce, signature: sig }); }
    catch (e) { if (e.code !== 'unknown') await forgetSecret(KIND, w.address); throw e; }
  } catch (e) { if (e.code !== 'unknown') await keepOld(); throw e; }
  for (let i = 0; i < 10; i++) {
    if (await agentOk(agent, w.address)) { S.addr = w.address; S.priv = priv; S.agent = agent; S.on = true; S.until = untilMs; if (untilMs) note(LKIND, w.address, { agent, validUntil: untilMs }); return { venue: 'hl', ready: true, agent, fresh: true, asks: [], keep: keep(), validUntil: untilMs }; }
    await sleep(1000); live();
  }
  throw fail('pending', 'Hyperliquid has not listed the agent yet', { venue: 'hl' });
}
export async function status(addr) {
  const a = lc(addr), r = await role(a).catch(() => null), k = await secret(KIND, a, false);
  const agent = k ? SG.addressOf(k) : null, ok = agent ? await agentOk(agent, a) : false;
  const lim = agent && EXPIRY ? await agentLimits(a, agent) : null, until = lim ? lim.validUntil : null;   // u1-keys: the expiry, from Hyperliquid first (only with HL_EXPIRY)
  if (ok && (S.addr === a || S.addr == null)) { S.addr = a; S.priv = k; S.agent = agent; S.on = true; S.until = until; }
  return { venue: 'hl', account: !!r && r.role === 'user', agent, ready: ok, keep: keep(), validUntil: until, expired: !!(agent && until && until <= Date.now()) };
}
// u1-keys: {validUntil (ms), src} of this browser's agent: Hyperliquid's extraAgents (named agents with validUntil), else the expiry this
// browser asked for. null = unknown (an agent approved before u1-keys and not listed).
export async function agentLimits(addr, agent) {
  const list = await info({ type: 'extraAgents', user: lc(addr) }).catch(() => null);
  const x = Array.isArray(list) ? list.find((y) => y && lc(y.address) === lc(agent)) : null;
  if (x && +x.validUntil) return { validUntil: +x.validUntil, src: 'hyperliquid' };
  const u = recUntil(addr, agent); return u ? { validUntil: u, src: 'browser' } : null;
}
const recUntil = (addr, agent) => { const r = note(LKIND, addr); return r && lc(r.agent) === lc(agent) ? +r.validUntil || null : null; };
export async function forget(addr) { await forgetSecret(KIND, addr); note(LKIND, addr, null); if (S.addr === lc(addr)) reset(); }   // u1-keys: the expiry record goes with the key
export function reset() { S.epoch += 1; S.addr = null; S.priv = null; S.agent = null; S.on = false; S.queue = Promise.resolve(); S.until = null; }

// ---- L1 actions, signed by the agent, one at a time, strictly rising nonces ----
function l1(action) {
  const ep = S.epoch;
  const run = async () => {
    if (ep !== S.epoch) throw fail('stale', 'the wallet changed', { venue: 'hl' });
    if (!S.on || !S.priv) throw fail('setup', 'Hyperliquid agent not set up', { venue: 'hl' });
    const nonce = S.nonce = Math.max(Date.now(), S.nonce + 1);
    return exchange({ action, nonce, signature: SG.signL1(S.priv, action, nonce) });
  };
  const p = S.queue.then(run, run); S.queue = p.catch(() => {}); return p;
}
// leverage before the first order: cross unless the market is isolated-only (some HIP-3 markets are «noCross»). Skipped when already set.
export async function ensureLeverage(name, lev) {
  const a = await asset(name);
  if (lev > a.maxLeverage) throw fail('lev', `Hyperliquid allows at most ${a.maxLeverage}x on ${name}`, { venue: 'hl' });
  const cross = !a.isolatedOnly;
  const cur = await info({ type: 'activeAssetData', user: S.addr, coin: name }).catch(() => null);
  if (cur && cur.leverage && +cur.leverage.value === Math.floor(lev) && (cur.leverage.type === 'cross') === cross) return { changed: false, cross };
  await l1(SG.leverageAction(a.asset, lev, cross));
  return { changed: true, cross };
}
// an IOC limit at the slippage price (the SDK's market_open). sz in szDecimals units. → {filledUnits, avgPx, oid}
export async function marketOrder({ name, isBuy, szUnits, px, reduceOnly = false }) {
  const a = await asset(name), cloid = randomHex(16);
  const wire = SG.orderWire({ asset: a.asset, isBuy, px: SG.pxWire(px, a.szDecimals), sz: SG.szWire(szUnits, a.szDecimals), reduceOnly, tif: 'Ioc', cloid });
  let resp;
  try { resp = await l1(SG.orderAction([wire])); }
  catch (e) {
    if (e.code !== 'unknown') throw e;
    resp = await byCloid(cloid);                                         // the answer was lost: the cloid says what happened
    if (!resp) throw e;
  }
  const st = resp && resp.data && resp.data.statuses && resp.data.statuses[0];
  if (st && st.filled) return { venue: 'hl', filledUnits: toUnits(st.filled.totalSz, a.szDecimals), filled: st.filled.totalSz, avgPx: st.filled.avgPx, oid: st.filled.oid, cloid };
  if (st && st.error) throw hlErr(st.error, { cloid });
  throw fail('unknown', 'no fill status from Hyperliquid', { venue: 'hl', cloid });
}
async function byCloid(cloid) {
  for (let i = 0; i < 5; i++) {
    await sleep(600 * (i + 1));
    const r = await info({ type: 'orderStatus', user: S.addr, oid: cloid }).catch(() => null);
    if (!r || r.status !== 'order' || !r.order) continue;
    const o = r.order.order, st = r.order.status, d = 12, filled = toUnits(o.origSz, d) - toUnits(o.sz, d);
    if (filled > 0n) return { data: { statuses: [{ filled: { totalSz: fromUnits(filled, d), avgPx: null, oid: o.oid } }] } };
    return { data: { statuses: [{ error: 'Order ' + st }] } };
  }
  return null;
}

export const state = () => ({ addr: S.addr, agent: S.agent, ready: S.on, validUntil: S.until });   // u1-keys: + the agent's expiry (ms) when known
export { fromUnits };
