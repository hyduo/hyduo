// Hyduo one-click — the two-leg orchestration (both.js) against FAKE venues: no network, no keys. Run: node test/flow.mjs
// Proves the safety rules: the less liquid venue goes first; a failed leg 2 closes leg 1 reduce-only at once; a failed unwind is reported as
// an OPEN leg; a partial leg 2 closes the excess; a lost answer is settled by the position; refused leverage or preflight sends no order.
import * as B from '../both.js';
import { fail, toUnits, fromUnits } from '../common.js';
import { posUnits, blocks } from '../lighter.js';

let pass = 0, failN = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (ok) pass++; else { failN++; console.log('FAIL', name, '\n   got ', got, '\n   want', want); } };
const ADDR = '0x00000000000000000000000000000000000000aa';
const PAIR = { key: 'X', hl: { name: 'X' }, lt: { id: 7 }, long: 'hl' };       // long on Hyperliquid, short on Lighter
const PRESET = { size_usd: 1000, leverage: 3 };                                  // 10 X at $100

// u1-keys: ltLim = the Lighter key's limits as LT.limits() returns them (null = none known); hlUntil = the agent's valid_until (ms)
function venues({ hlScript = [], ltScript = [], hlFree = 1e6, hlLev = null, hlVol = 1e9, ltVol = 1e6, ltLim = null, hlUntil = null } = {}) {
  const log = [];
  let hlPos = 0n, ltPos = 0n;                                                   // HL at 5 decimals, Lighter at 4
  const hl = {
    reset() {}, async setup() { return { ready: true }; }, async status() { return { ready: true }; },
    state: () => ({ addr: ADDR, ready: true, validUntil: hlUntil }),
    async asset(name) { return { name, dex: '', asset: 0, szDecimals: 5, maxLeverage: 40, isolatedOnly: false, collateral: 0, markPx: 100, impact: ['99', '101'], vol: hlVol, delisted: false }; },
    async freeMargin() { return { free: hlFree, main: hlFree, mode: 'default' }; },
    async position() { return hlPos ? { szi: fromUnits(hlPos, 5) } : null; },
    async ensureLeverage(n, l) { log.push(['hl', 'lev', l]); if (hlLev) throw hlLev; return { changed: true }; },
    async marketOrder(o) {
      log.push(['hl', o.reduceOnly ? 'close' : 'open', o.isBuy ? 'buy' : 'sell', String(o.szUnits)]);
      const f = hlScript.shift(); const fill = f ? f(o) : BigInt(o.szUnits);
      hlPos += o.isBuy ? fill : -fill;
      return { venue: 'hl', filledUnits: fill, filled: fromUnits(fill, 5), avgPx: '100' };
    },
  };
  const mk = (id) => ({ symbol: 'X', market_id: id, status: 'active', is_frozen: false, multiplier: '1.0', mark_price: '100', last_trade_price: 100, min_initial_margin_fraction: 200, size_decimals: 4, price_decimals: 2, min_base_amount: '0.001', min_quote_amount: '10', daily_quote_token_volume: ltVol });
  const lt = {
    reset() {}, async setup() { return { ready: true }; }, async status() { return { ready: true }; },
    state: () => ({ addr: ADDR, ready: true, index: 5 }), async limits() { return ltLim; }, blocks,
    async marketNow(id) { return mk(id); }, async market(id) { return mk(id); },
    async snapshot() { return { available: '1000000', positions: ltPos ? [{ market_id: 7, position: fromUnits(ltPos < 0n ? -ltPos : ltPos, 4), sign: ltPos < 0n ? -1 : 1 }] : [] }; },
    posUnits,
    async ensureLeverage(id, l) { log.push(['lt', 'lev', l]); return { changed: true }; },
    async marketOrder(o) {
      log.push(['lt', o.reduceOnly ? 'close' : 'open', o.isAsk ? 'sell' : 'buy', String(o.baseUnits)]);
      const f = ltScript.shift(); const fill = f ? f(o) : BigInt(o.baseUnits);
      ltPos += o.isAsk ? -fill : fill;
      return { venue: 'lt', filledUnits: fill, filled: fromUnits(fill, 4) };
    },
  };
  return { hl, lt, log, pos: () => ({ hl: fromUnits(hlPos, 5), lt: fromUnits(ltPos, 4) }) };
}
const run = async (v, fn = () => B.openBoth(PAIR, PRESET)) => { B._useVenues(v.hl, v.lt); await B.status(ADDR); return fn(); };
const refuse = (code) => () => { throw fail(code, code, { venue: 'x' }); };

{ // 1. happy path: Lighter (less liquid) first, same size on both
  const v = venues(); const r = await run(v);
  eq('happy ok', [r.ok, r.first, r.size], [true, 'lt', '10']);
  eq('happy order', v.log.filter((x) => x[1] !== 'lev'), [['lt', 'open', 'sell', '100000'], ['hl', 'open', 'buy', '1000000']]);
  eq('happy hedge', v.pos(), { hl: '10', lt: '-10' });
}
{ // 1b. the less liquid venue goes first: Hyperliquid quieter → HL first
  const v = venues({ hlVol: 1e5, ltVol: 1e7 }); const r = await run(v);
  eq('HL first when quieter', [r.ok, r.first, v.log.find((x) => x[1] === 'open')[0]], [true, 'hl', 'hl']);
}
{ // 2. leg 2 refused → leg 1 closed reduce-only at once
  const v = venues({ hlScript: [refuse('margin')] }); const r = await run(v);
  eq('leg2 fail result', [r.ok, r.code, r.closed_first, r.cause, r.stage], [false, 'leg2-failed', true, 'margin', 'leg2']);
  eq('leg2 fail sequence', v.log.filter((x) => x[1] !== 'lev'), [['lt', 'open', 'sell', '100000'], ['hl', 'open', 'buy', '1000000'], ['lt', 'close', 'buy', '100000']]);
  eq('leg2 fail flat', v.pos(), { hl: '0', lt: '0' });
}
{ // 3. leg 2 refused and every unwind try fails → reported as an OPEN leg, not as closed
  const v = venues({ hlScript: [refuse('liquidity')], ltScript: [null, refuse('network'), refuse('network'), refuse('network')].map((f) => f || ((o) => BigInt(o.baseUnits))) });
  const r = await run(v);
  eq('unwind fail result', [r.ok, r.code, r.closed_first, r.open], [false, 'unwind-failed', false, { venue: 'lt', size: '10' }]);
  eq('unwind tried 3 times', v.log.filter((x) => x[1] === 'close').length, 3);
}
{ // 4. leg 1 refused → nothing on leg 2
  const v = venues({ ltScript: [refuse('margin')] }); const r = await run(v);
  eq('leg1 fail', [r.ok, r.code, r.closed_first, v.log.some((x) => x[0] === 'hl' && x[1] === 'open')], [false, 'leg1-failed', false, false]);
}
{ // 5. leg 2 fills 6 of 10 → the excess 4 is closed on leg 1
  const v = venues({ hlScript: [() => 600000n] }); const r = await run(v);
  eq('partial result', [r.ok, r.code, r.size, r.excess, r.excess_closed], [true, 'partial', '6', '4', true]);
  eq('partial hedge even', v.pos(), { hl: '6', lt: '-6' });
}
{ // 6. leg 1 partly filled → leg 2 gets the filled size only
  const v = venues({ ltScript: [() => 25000n] }); const r = await run(v);
  eq('leg1 partial sizes leg2', [r.ok, r.size, v.pos()], [true, '2.5', { hl: '2.5', lt: '-2.5' }]);
}
{ // 7. leg 2's answer lost but the position moved → counted as filled, leg 1 stays
  const v = venues(); let hit = 0;
  v.hl.marketOrder = async function (o) { hit++; v.log.push(['hl', 'open', 'buy', String(o.szUnits)]); this._p = (this._p || 0n) + BigInt(o.szUnits); throw fail('unknown', 'no answer', { venue: 'hl' }); };
  v.hl.position = async function () { return this._p ? { szi: fromUnits(this._p, 5) } : null; };
  const r = await run(v);
  eq('lost answer settled by position', [r.ok, r.size, v.log.some((x) => x[1] === 'close')], [true, '10', false]);
}
{ // 8. leverage refused → no order at all
  const v = venues({ hlLev: fail('lev', 'nope', { venue: 'hl' }) }); const r = await run(v);
  eq('leverage refused', [r.ok, r.stage, r.code, r.closed_first, v.log.some((x) => x[1] === 'open')], [false, 'leverage', 'lev', false, false]);
}
{ // 9. preflight: not enough margin on Hyperliquid → no leverage call, no order
  const v = venues({ hlFree: 5 }); const r = await run(v);
  eq('preflight margin', [r.ok, r.stage, r.code, v.log.length], [false, 'preflight', 'margin', 0]);
}
{ // 10. closeBoth: both legs reduce-only, at once
  const v = venues(); await run(v); v.log.length = 0;
  const r = await B.closeBoth(PAIR);
  eq('closeBoth', [r.ok, v.pos(), v.log.map((x) => x.slice(0, 3)).sort()], [true, { hl: '0', lt: '0' }, [['hl', 'close', 'sell'], ['lt', 'close', 'buy']]]);
  const r2 = await B.closeBoth(PAIR);
  eq('closeBoth nothing', [r2.ok, r2.code], [true, 'no-position']);
}
{ // 11. busy: a second press while the first runs is refused
  const v = venues(); B._useVenues(v.hl, v.lt); await B.status(ADDR);
  const [a, b] = await Promise.all([B.openBoth(PAIR, PRESET), B.openBoth(PAIR, PRESET)]);
  eq('double press', [a.ok, b.code], [true, 'busy']);
}
// ---------- u1-keys: the key limits stop a trade BEFORE anything is sent ----------
const lim = (markets, days = 30, extra = {}) => ({ markets, series: 0, validUntil: Math.floor(Date.now() / 1000) + days * 86400, expired: false, none: false, ours: true, src: 'lighter', ...extra });
const sent = (v) => v.log.filter((x) => x[1] !== 'lev').length;
{ // 12. restricted key, market whitelisted → opens exactly like an unrestricted key (same orders as case 1)
  const v = venues({ ltLim: lim([3, 7]), hlUntil: Date.now() + 30 * 86400e3 }); const r = await run(v);
  eq('restricted key opens its market', [r.ok, v.log.filter((x) => x[1] !== 'lev')], [true, [['lt', 'open', 'sell', '100000'], ['hl', 'open', 'buy', '1000000']]]);
  const c = await B.closeBoth(PAIR);
  eq('restricted key closes its market', [c.ok, v.pos()], [true, { hl: '0', lt: '0' }]);
}
{ // 13. market outside the whitelist → caught in preflight, no leverage, no order
  const v = venues({ ltLim: lim([3]) }); const r = await run(v);
  eq('market not allowed: preflight', [r.ok, r.stage, r.code, v.log.length], [false, 'preflight', 'market-not-allowed', 0]);
  eq('market not allowed: reason names the market', r.reasons.find((x) => x.code === 'market-not-allowed').market, 7);
}
{ // 14. Lighter key expired (and one expiring in 5 minutes) → preflight, nothing sent
  const v = venues({ ltLim: lim([7], -1, { expired: true }) }); const r = await run(v);
  eq('lt expired: preflight', [r.ok, r.stage, r.code, v.log.length], [false, 'preflight', 'key-expired', 0]);
  const v2 = venues({ ltLim: { ...lim([7]), validUntil: Math.floor(Date.now() / 1000) + 300 } }); const r2 = await run(v2);
  eq('lt expiring in 5 min: preflight', [r2.ok, r2.code, v2.log.length], [false, 'key-expired', 0]);
}
{ // 15. Hyperliquid agent past valid_until → preflight, nothing sent
  const v = venues({ hlUntil: Date.now() - 1000 }); const r = await run(v);
  eq('hl expired: preflight', [r.ok, r.stage, r.code, r.reasons[0].venue, v.log.length], [false, 'preflight', 'key-expired', 'hl', 0]);
}
{ // 16. an expiry set by Hyduo but no market named yet → the first market needs «Allow this market»; a key with no limits at all trades
  const v = venues({ ltLim: lim([]) }); const r = await run(v);
  eq('expiry, no markets yet: allow first', [r.ok, r.code, v.log.length], [false, 'market-not-allowed', 0]);
  const v2 = venues({ ltLim: { markets: [], series: 0, validUntil: 0, expired: false, none: true, ours: false, src: 'lighter' } }); const r2 = await run(v2);
  eq('no limits at all: trades as before', r2.ok, true);
}
{ // 17. closeBoth with the Lighter leg's market outside the whitelist → neither leg is sent; expired agent → neither leg either
  const v = venues(); await run(v); v.log.length = 0;
  B._useVenues({ ...v.hl }, { ...v.lt, async limits() { return lim([3]); } }); await B.status(ADDR);
  const c = await B.closeBoth(PAIR);
  eq('close blocked: nothing sent', [c.ok, c.stage, c.code, c.venue, v.log.length], [false, 'preflight', 'market-not-allowed', 'lt', 0]);
  B._useVenues({ ...v.hl, state: () => ({ addr: ADDR, ready: true, validUntil: Date.now() - 1 }) }, v.lt); await B.status(ADDR);
  const c2 = await B.closeBoth(PAIR);
  eq('close blocked by expired agent', [c2.ok, c2.code, c2.venue, v.log.length], [false, 'key-expired', 'hl', 0]);
}
B._useVenues();
console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
