/* Hyduo one-click — both legs with one press. The page calls this; the Whale gate lives in the page, not here.
 *   setup({wallet, plan})   approve the Hyperliquid agent and register the Lighter key (each once per browser; plan = only list what the wallet will be asked)
 *   status(address)         what is ready on each venue
 *   preflight(pair, preset) both venues: account, set-up key, market open, min size, leverage, free margin → plain reasons
 *   openBoth(pair, preset)  leverage on both, the less liquid venue's leg first, then the other; leg 2 fails → leg 1 closed reduce-only at once
 *   closeBoth(pair)         reduce-only IOC on both legs
 *   forgetKeys(address)     remove this browser's keys for the address (Settings)
 * pair (site/API.md): {key, hl:{name: "BTC" | "xyz:TSLA", px, vol…}, lt:{name, id: Lighter market_id, px, vol…}, long: "hl" | "lt"}
 * preset: {size_usd (notional per leg), leverage, slippage_bps? (default 100 = 1%)}
 * Every result is plain data: {ok, code, reason, …}; codes are common.js CODES. Nothing here spends money unless a human pressed the button
 * that called openBoth / closeBoth. */
import { fail, CODES, lc, toUnits, fromUnits } from './common.js';
import * as HL0 from './hl.js';
import * as LT0 from './lighter.js';

let HL = HL0, LT = LT0;
// tests only (test/flow.mjs): run the orchestration against fake venues; no argument puts the real ones back
export function _useVenues(h, l) { HL = h || HL0; LT = l || LT0; S.addr = null; S.busy = false; }

const S = { addr: null, busy: false };
const SLIP_BPS = 100, UNWIND_BPS = [200, 400, 800], MARGIN_PAD = 1.03, HL_MIN_USD = 10;

// ---- pure helpers (tested in test/run.mjs) ----
export const commonDecimals = (hlDec, ltDec) => Math.min(+hlDec, +ltDec);
// base units at `d` decimals for `usd` notional at price `px` (decimal string or number), floor, integer math
export function sizeFor(usd, px, d) {
  const P = 12, pxU = toUnits(px, P), usdU = toUnits(usd, P);
  if (pxU <= 0n) throw fail('format', 'no price');
  return (usdU * 10n ** BigInt(d)) / pxU;
}
export const slipPx = (px, isBuy, bps) => +px * (isBuy ? 1 + bps / 1e4 : 1 - bps / 1e4);
// Lighter integer price: rounded away from the market for the worst-accepted price (buy up, sell down)
export function ltPriceUnits(px, dec, isBuy) {
  const u = toUnits(Number(px).toFixed(Math.min(dec + 6, 18)), dec + 6), p = 10n ** 6n, q = u / p;
  return isBuy && u % p ? q + 1n : q;
}
const scale = (units, from, to) => (to >= from ? BigInt(units) * 10n ** BigInt(to - from) : BigInt(units) / 10n ** BigInt(from - to));
const reason = (venue, code, text) => ({ venue, code, text: text || CODES[code] || code });
const errOut = (e) => ({ code: (e && e.code) || 'rejected', venue: e && e.venue, reason: (e && e.message) || String(e), detail: e && e.detail });

// ---- setup / status ----
// u1-keys: `markets` = the Lighter market ids the fresh Lighter key is limited to (the page passes the market being opened first, then the
// markets of the person's Hyduo positions); `days` = the expiry of both keys (default 30, at most 180)
export async function setup({ wallet, plan = false, markets, days } = {}) {
  const addr = lc(wallet && wallet.address);
  if (S.addr && S.addr !== addr) { HL.reset(); LT.reset(); }
  S.addr = addr;
  const hl = await HL.setup({ wallet, plan, days }).catch((e) => ({ venue: 'hl', ready: false, ...errOut(e) }));
  const lt = await LT.setup({ wallet, plan, markets, days }).catch((e) => ({ venue: 'lt', ready: false, ...errOut(e) }));
  return { ready: !!(hl.ready && lt.ready), hl, lt, asks: [...(hl.asks || []), ...(lt.asks || [])] };
}
export async function status(address) {
  const addr = lc(address || S.addr); if (!addr) return { ready: false, hl: null, lt: null };
  if (S.addr && S.addr !== addr) { HL.reset(); LT.reset(); }
  S.addr = addr;
  const [hl, lt] = await Promise.all([HL.status(addr).catch((e) => ({ ready: false, ...errOut(e) })), LT.status(addr).catch((e) => ({ ready: false, ...errOut(e) }))]);
  return { ready: !!(hl.ready && lt.ready), hl, lt };
}
export function signOut() { S.addr = null; HL.reset(); LT.reset(); }
// Settings → "Remove keys from this browser": deletes this browser's Hyperliquid agent key and Lighter key for the address.
// The approvals stay on the exchanges until the user revokes them there (an unused agent cannot do anything without its key).
export async function forgetKeys(address) { await Promise.all([HL.forget(address), LT.forget(address)]); signOut(); return { ok: true }; }

// ---- u1-keys: the keys' limits (Settings) and the one-signature changes. Nothing here sends an order. ----
// → {hl: {ready, validUntil (ms) | null, expired}, lt: {ready, markets, validUntil (s), expired, none, src} | {ready, unknown}}
export async function limits(address) {
  const addr = lc(address || S.addr); if (!addr) return null;
  let st = null;
  if (HL.state().addr !== addr || LT.state().addr !== addr || !HL.state().ready || !LT.state().ready) st = await status(addr);
  const lt = LT.state().ready ? await LT.limits({ fresh: true }).catch(() => null) : null, hu = HL.state().ready ? HL.state().validUntil : (st && st.hl && st.hl.validUntil) || null;
  return { hl: { ready: !!HL.state().ready, validUntil: hu || null, expired: !!(hu && hu <= Date.now()), expiry: !!(HL.expiryOn && HL.expiryOn()) },   // expiry = hl.js HL_EXPIRY
    lt: lt ? { ready: true, ...lt } : { ready: !!LT.state().ready, unknown: !!LT.state().ready } };
}
const keyJob = async (addr, fn) => {
  if (S.busy) return { ok: false, code: 'busy', reason: CODES.busy };
  S.busy = true;
  try { if (HL.state().addr !== addr || LT.state().addr !== addr) await status(addr); return { ok: true, ...(await fn()) }; }
  catch (e) { return { ok: false, ...errOut(e) }; }
  finally { S.busy = false; }
};
// Settings «Extend»: venue 'lt' = the same markets, a new expiry (one personal_sign); 'hl' = a fresh agent with a new expiry (one
// eth_signTypedData_v4; the old agent is replaced by name). `held` = the Lighter market ids of the person's Hyduo positions (page).
export async function extendKeys({ wallet, venue, days, held = [], plan = false } = {}) {
  const addr = lc(wallet && wallet.address);
  if (venue === 'hl' && !(HL.expiryOn && HL.expiryOn())) return { ok: false, code: 'not-allowed', venue: 'hl', reason: 'the Hyperliquid key has no expiry to extend' };   // HL_EXPIRY off
  return keyJob(addr, () => (venue === 'hl' ? HL.setup({ wallet, days, renew: true, plan }) : LT.extend({ wallet, days, held, plan })));
}
// preflight said 'market-not-allowed': add this Lighter market to the key's whitelist (one personal_sign), the expiry kept
export async function allowMarket({ wallet, id, plan = false } = {}) {
  const addr = lc(wallet && wallet.address);
  return keyJob(addr, () => LT.allow({ wallet, id, plan }));
}

// ---- preflight ----
export async function preflight(pair, preset, { address } = {}) {
  const reasons = [], warnings = [], addr = lc(address || S.addr);
  const lev = Math.floor(+preset.leverage || 1), usd = +preset.size_usd, bps = +preset.slippage_bps || SLIP_BPS;
  if (!addr) return { ok: false, reasons: [reason(null, 'setup', 'sign in first')] };
  if (!(usd > 0) || !(lev >= 1)) return { ok: false, reasons: [reason(null, 'format', 'size and leverage must be positive')] };
  if (!pair || !pair.hl || !pair.lt || pair.lt.id == null || (pair.long !== 'hl' && pair.long !== 'lt')) return { ok: false, reasons: [reason(null, 'format', 'pair is incomplete')] };
  let st0 = null;
  if (HL.state().addr !== addr || !HL.state().ready || LT.state().addr !== addr || !LT.state().ready) st0 = await status(addr);
  // u1-keys: an agent past its valid_until is not «not set up»: it expired, and Settings «Extend» is the way back
  if (!HL.state().ready) reasons.push(st0 && st0.hl && st0.hl.expired ? reason('hl', 'key-expired', 'Hyperliquid: your Hyduo key expired') : reason('hl', 'setup', 'Hyperliquid: one-click is not set up (approve the Hyduo agent)'));
  if (!LT.state().ready) reasons.push(reason('lt', 'setup', 'Lighter: one-click is not set up (register the trading key)'));
  // u1-keys: the key limits, before anything is sent — expired (or expiring in the next 10 minutes) or a market outside the Lighter whitelist
  const hu = HL.state().ready ? HL.state().validUntil : null;
  if (hu && hu <= Date.now() + 10 * 60e3) reasons.push(reason('hl', 'key-expired', 'Hyperliquid: your Hyduo key expired'));
  if (LT.state().ready) {
    const lb = LT.blocks(await LT.limits().catch(() => null), pair.lt.id);
    if (lb) reasons.push({ ...reason('lt', lb, lb === 'key-expired' ? 'Lighter: your Hyduo key expired' : 'Lighter: your Hyduo key is not allowed to trade this market yet'), market: +pair.lt.id });
  }

  const [a, m] = await Promise.all([HL.asset(pair.hl.name, true).catch((e) => e), LT.marketNow(pair.lt.id).catch((e) => e)]);
  if (a instanceof Error) return { ok: false, reasons: [...reasons, reason('hl', a.code || 'network', 'Hyperliquid: ' + a.message)] };
  if (m instanceof Error || !m) return { ok: false, reasons: [...reasons, reason('lt', (m && m.code) || 'closed', 'Lighter: market not found')] };

  // market open
  if (a.delisted || !(a.markPx > 0) || !a.impact) reasons.push(reason('hl', 'closed', `Hyperliquid: ${a.name} is not trading now`));
  if (m.status !== 'active' || m.is_frozen) reasons.push(reason('lt', 'closed', `Lighter: ${m.symbol} is ${m.is_frozen ? 'frozen' : m.status}`));
  if (+m.multiplier && Math.abs(+m.multiplier - 1) > 1e-12) reasons.push(reason('lt', 'price-mismatch', `Lighter: ${m.symbol} has a contract multiplier`));
  if (a.collateral !== 0) reasons.push(reason('hl', 'collateral', `Hyperliquid: the ${a.dex} dex is not margined in USDC`));
  const ltPx = +m.mark_price || +m.last_trade_price || 0;
  if (a.markPx > 0 && ltPx > 0 && Math.abs(a.markPx / ltPx - 1) > 0.03) reasons.push(reason(null, 'price-mismatch', `prices differ: Hyperliquid ${a.markPx}, Lighter ${ltPx}`));

  // leverage
  const ltMax = Math.floor(10000 / (+m.min_initial_margin_fraction || 10000));
  if (lev > a.maxLeverage) reasons.push(reason('hl', 'lev', `Hyperliquid: at most ${a.maxLeverage}x on ${a.name}`));
  if (lev > ltMax) reasons.push(reason('lt', 'lev', `Lighter: at most ${ltMax}x on ${m.symbol}`));

  // one base size valid on both venues
  const d = commonDecimals(a.szDecimals, +m.size_decimals), ref = a.markPx > 0 && ltPx > 0 ? (a.markPx + ltPx) / 2 : a.markPx || ltPx;
  const units = ref > 0 ? sizeFor(usd, String(ref), d) : 0n, size = fromUnits(units, d), sizeN = +size;
  const hlLong = pair.long === 'hl';
  if (units <= 0n) reasons.push(reason(null, 'min', `$${usd} is less than one size step`));
  if (sizeN * a.markPx * (1 - bps / 1e4) < HL_MIN_USD) reasons.push(reason('hl', 'min', `Hyperliquid: an order must be worth at least $${HL_MIN_USD}`));
  if (sizeN < +m.min_base_amount) reasons.push(reason('lt', 'min', `Lighter: at least ${m.min_base_amount} ${m.symbol}`));
  if (sizeN * ltPx < +m.min_quote_amount) reasons.push(reason('lt', 'min', `Lighter: an order must be worth at least $${+m.min_quote_amount}`));

  // free margin (only when the keys are there: the reads are by the user's address, public)
  const need = (usd / lev) * MARGIN_PAD;
  const [fm, snap] = await Promise.all([HL.freeMargin(addr, a.dex).catch(() => null), LT.state().index != null ? LT.snapshot(LT.state().index).catch(() => null) : null]);
  if (fm) {
    if (fm.free < need) {
      if (a.dex && fm.mode !== 'dexAbstraction' && fm.main != null && fm.main + (fm.here || 0) >= need) reasons.push(reason('hl', 'move-usdc', `Hyperliquid: move USDC to ${a.dex} — it needs $${need.toFixed(2)} there, $${(fm.here || 0).toFixed(2)} is free on ${a.dex} and $${fm.main.toFixed(2)} on the main dex`));
      else reasons.push(reason('hl', 'margin', `Hyperliquid: needs $${need.toFixed(2)} free, $${fm.free.toFixed(2)} is free${a.dex ? ' on ' + a.dex : ''}`));
    }
  } else reasons.push(reason('hl', 'network', 'Hyperliquid: could not read the account'));
  if (LT.state().index != null) {
    if (!snap) reasons.push(reason('lt', 'network', 'Lighter: could not read the account'));
    else if (+snap.available < need) reasons.push(reason('lt', 'margin', `Lighter: needs $${need.toFixed(2)} free, $${(+snap.available).toFixed(2)} is free`));
    const have = snap && LT.posUnits(snap, pair.lt.id, +m.size_decimals);
    if (have) warnings.push({ venue: 'lt', text: `Lighter already holds ${fromUnits(have, +m.size_decimals)} ${m.symbol}; the new leg adds to it` });
  }
  const hp = await HL.position(addr, a.name).catch(() => null);
  if (hp && +hp.szi) warnings.push({ venue: 'hl', text: `Hyperliquid already holds ${hp.szi} ${a.name}; the new leg adds to it` });

  // the less liquid venue goes first: if its leg does not fill, nothing is open and nothing has to be undone
  const hlVol = a.vol || +(pair.hl.vol || 0), ltVol = +m.daily_quote_token_volume || +(pair.lt.vol || 0);
  const first = hlVol <= ltVol ? 'hl' : 'lt';
  return { ok: reasons.length === 0, reasons, warnings,
    plan: { first, units: String(units), d, size, usd, lev, bps, needUsd: +need.toFixed(2),
      hl: { name: a.name, asset: a.asset, szDecimals: a.szDecimals, isBuy: hlLong, mark: a.markPx, cross: !a.isolatedOnly, vol: hlVol },
      lt: { id: +pair.lt.id, symbol: m.symbol, sizeDecimals: +m.size_decimals, priceDecimals: +m.price_decimals, isAsk: hlLong, mark: ltPx, vol: ltVol } } };
}

// ---- one leg (units at the plan's common decimals d) ----
async function hlLeg(plan, units, { isBuy, reduceOnly, bps }) {
  const a = await HL.asset(plan.hl.name, true), px = slipPx(a.markPx || plan.hl.mark, isBuy, bps);
  const r = await HL.marketOrder({ name: plan.hl.name, isBuy, szUnits: scale(units, plan.d, a.szDecimals), px, reduceOnly });
  return { ...r, units: scale(r.filledUnits, a.szDecimals, plan.d), native: r.filledUnits, nativeDec: a.szDecimals };
}
async function ltLeg(plan, units, { isAsk, reduceOnly, bps }) {
  const m = await LT.marketNow(plan.lt.id), mark = +m.mark_price || +m.last_trade_price || plan.lt.mark;
  const priceUnits = ltPriceUnits(slipPx(mark, !isAsk, bps), +m.price_decimals, !isAsk);
  const r = await LT.marketOrder({ id: plan.lt.id, baseUnits: scale(units, plan.d, +m.size_decimals), priceUnits, isAsk, reduceOnly });
  return { ...r, units: scale(r.filledUnits, +m.size_decimals, plan.d), native: r.filledUnits, nativeDec: +m.size_decimals };
}
// the opening side on a venue, and the leg runner
const openSide = (plan, v) => (v === 'hl' ? { isBuy: plan.hl.isBuy } : { isAsk: plan.lt.isAsk });
const closeSide = (plan, v) => (v === 'hl' ? { isBuy: !plan.hl.isBuy } : { isAsk: !plan.lt.isAsk });
const runLeg = (plan, v, units, o) => (v === 'hl' ? hlLeg(plan, units, o) : ltLeg(plan, units, o));
// close `units` on venue v, reduce-only, wider slippage on each retry
async function unwind(plan, v, units) {
  let last = null;
  for (const bps of UNWIND_BPS) {
    try { const r = await runLeg(plan, v, units, { ...closeSide(plan, v), reduceOnly: true, bps }); if (r.units >= BigInt(units)) return { ok: true, ...view(r) }; units = BigInt(units) - r.units; last = fail('partial', 'closed in part'); }
    catch (e) { last = e; if (e.code === 'reduce-only' || e.code === 'setup' || e.code === 'stale') break; }
  }
  return { ok: false, left: String(units), ...errOut(last) };
}
const view = (r) => ({ venue: r.venue, filled: r.filled, avgPx: r.avgPx || null, hash: r.hash || null, oid: r.oid || null });
// a lost answer on leg 2 is settled by the account itself: did the position move?
async function moved(plan, v, before) {
  if (v === 'hl') { const p = await HL.position(S.addr, plan.hl.name).catch(() => null); return p ? toUnits(p.szi, 12) - before : null; }
  const s = await LT.snapshot(LT.state().index).catch(() => null); return s ? LT.posUnits(s, plan.lt.id, plan.lt.sizeDecimals) - before : null;
}
async function posNow(plan, v) {
  if (v === 'hl') { const p = await HL.position(S.addr, plan.hl.name).catch(() => null); return p ? toUnits(p.szi, 12) : 0n; }
  const s = await LT.snapshot(LT.state().index).catch(() => null); return s ? LT.posUnits(s, plan.lt.id, plan.lt.sizeDecimals) : 0n;
}

// ---- open both ----
export async function openBoth(pair, preset) {
  if (S.busy) return { ok: false, code: 'busy', reason: CODES.busy };
  S.busy = true;
  try {
    const pf = await preflight(pair, preset);
    if (!pf.ok) return { ok: false, stage: 'preflight', code: pf.reasons[0].code, reason: pf.reasons.map((r) => r.text).join('; '), reasons: pf.reasons, closed_first: false };
    const plan = pf.plan, first = plan.first, second = first === 'hl' ? 'lt' : 'hl';
    // leverage on both before any order; a refusal here opens nothing
    const lv = await Promise.allSettled([HL.ensureLeverage(plan.hl.name, plan.lev), LT.ensureLeverage(plan.lt.id, plan.lev)]);
    const bad = lv.find((x) => x.status === 'rejected');
    if (bad) return { ok: false, stage: 'leverage', closed_first: false, ...errOut(bad.reason) };

    // leg 1, on the less liquid venue
    let l1;
    try { l1 = await runLeg(plan, first, plan.units, { ...openSide(plan, first), reduceOnly: false, bps: plan.bps }); }
    catch (e) { return { ok: false, stage: 'leg1', closed_first: false, ...errOut(e), code: e.code === 'unknown' ? 'unknown' : 'leg1-failed', cause: e.code }; }
    const native = { ...plan, d: l1.nativeDec };                       // leg 1 is always closed in its own units, dust included
    if (l1.units <= 0n) {                                               // filled only dust finer than the other venue's step: give it back
      const u = await unwind(native, first, l1.native);
      return { ok: false, stage: 'leg1', closed_first: u.ok, code: u.ok ? 'leg1-failed' : 'unwind-failed', reason: 'the first leg filled less than one size step of the other venue', leg1: view(l1), unwind: u,
        ...(u.ok ? {} : { open: { venue: first, size: fromUnits(u.left, l1.nativeDec) } }) };
    }
    // leg 2, the same size as leg 1 actually filled
    const before2 = await posNow(plan, second);
    let l2 = null, e2 = null;
    try { l2 = await runLeg(plan, second, l1.units, { ...openSide(plan, second), reduceOnly: false, bps: plan.bps }); }
    catch (e) {
      e2 = e;
      if (e.code === 'unknown') {                                       // no answer: the account decides whether leg 2 is there
        const dlt = await moved(plan, second, before2);
        if (dlt != null && dlt !== 0n) { const dec = second === 'hl' ? 12 : plan.lt.sizeDecimals, abs = dlt < 0n ? -dlt : dlt; l2 = { venue: second, filled: fromUnits(abs, dec), units: scale(abs, dec, plan.d), recovered: true }; e2 = null; }
      }
    }
    if (!l2 || l2.units <= 0n) {
      const u = await unwind(native, first, l1.native);
      return u.ok
        ? { ok: false, stage: 'leg2', closed_first: true, code: 'leg2-failed', reason: CODES['leg2-failed'], cause: e2 && e2.code, detail: e2 && (e2.detail || e2.message), venue: second, leg1: view(l1), unwind: u }
        : { ok: false, stage: 'leg2', closed_first: false, code: 'unwind-failed', reason: CODES['unwind-failed'], cause: e2 && e2.code, open: { venue: first, size: fromUnits(u.left ?? l1.native, l1.nativeDec) }, leg1: view(l1), unwind: u };
    }
    // leg 2 filled less: close the excess on leg 1 so the hedge is even
    // leg 2 filled less: close the excess on leg 1 so the hedge is even (dust finer than the common step goes with it)
    const excess = l1.native - scale(l2.units, plan.d, l1.nativeDec);
    if (l2.units < l1.units || excess > 0n) {
      const u = await unwind(native, first, excess);
      return { ok: true, code: l2.units < l1.units ? 'partial' : null, size: fromUnits(l2.units, plan.d), excess: fromUnits(excess, l1.nativeDec), excess_closed: u.ok, first, leg1: view(l1), leg2: view(l2), unwind: u, warnings: pf.warnings,
        hl: first === 'hl' ? view(l1) : view(l2), lt: first === 'lt' ? view(l1) : view(l2) };
    }
    return { ok: true, size: fromUnits(l1.units, plan.d), first, leg1: view(l1), leg2: view(l2), warnings: pf.warnings,
      hl: first === 'hl' ? view(l1) : view(l2), lt: first === 'lt' ? view(l1) : view(l2) };
  } finally { S.busy = false; }
}

// ---- close both: whatever each venue holds in this pair's market, reduce-only IOC, both at once ----
export async function closeBoth(pair, { slippage_bps } = {}) {
  if (S.busy) return { ok: false, code: 'busy', reason: CODES.busy };
  if (!S.addr) return { ok: false, code: 'setup', reason: 'sign in first' };
  S.busy = true;
  try {
    const [a, m] = await Promise.all([HL.asset(pair.hl.name, true), LT.market(pair.lt.id)]);
    const [hp, snap] = await Promise.all([HL.position(S.addr, a.name).catch(() => null), LT.state().index != null ? LT.snapshot(LT.state().index).catch(() => null) : null]);
    const hlU = hp ? toUnits(hp.szi, a.szDecimals) : 0n, ltU = snap ? LT.posUnits(snap, pair.lt.id, +m.size_decimals) : 0n;
    if (!hlU && !ltU) return { ok: true, code: 'no-position', reason: CODES['no-position'] };
    // u1-keys: a key that may not close its leg here stops BOTH legs before anything is sent (never one leg closed and the other left)
    const lb = ltU && LT.state().ready ? LT.blocks(await LT.limits().catch(() => null), pair.lt.id, Date.now(), 0) : null;
    if (lb) return { ok: false, stage: 'preflight', code: lb, venue: 'lt', market: +pair.lt.id, reason: CODES[lb] };
    const hu = HL.state().validUntil;
    if (hlU && hu && hu <= Date.now()) return { ok: false, stage: 'preflight', code: 'key-expired', venue: 'hl', reason: CODES['key-expired'] };
    const bps = +slippage_bps || SLIP_BPS;
    const job = async (v) => {
      const u = v === 'hl' ? hlU : ltU; if (!u) return { ok: true, venue: v, closed: '0' };
      const plan = { d: v === 'hl' ? a.szDecimals : +m.size_decimals, hl: { name: a.name, isBuy: hlU > 0n, mark: a.markPx }, lt: { id: +pair.lt.id, isAsk: !(ltU > 0n), mark: +m.mark_price, sizeDecimals: +m.size_decimals } };
      const abs = u < 0n ? -u : u;
      let last = null;
      for (const b of [bps, ...UNWIND_BPS]) {
        try { const r = await runLeg(plan, v, abs, { ...closeSide(plan, v), reduceOnly: true, bps: b }); return { ok: r.units >= abs, venue: v, closed: fromUnits(r.units, plan.d), left: fromUnits(abs - r.units, plan.d), ...view(r) }; }
        catch (e) { last = e; if (['reduce-only', 'setup', 'stale', 'key'].includes(e.code)) break; }
      }
      return { ok: false, venue: v, left: fromUnits(abs, plan.d), ...errOut(last) };
    };
    const [rh, rl] = await Promise.all([job('hl'), job('lt')]);
    return { ok: rh.ok && rl.ok, code: rh.ok && rl.ok ? null : (rh.ok ? rl.code : rh.code), hl: rh, lt: rl };
  } finally { S.busy = false; }
}

export { CODES };
