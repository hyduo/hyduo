// Hyduo one-click u1-keys — the key limits, offline. Run: node test/keys.mjs (Node ≥ 20). fetch is replaced by a fake exchange: nothing
// leaves this process, no real key is used. The wallet is the hyperliquid-python-sdk's published dummy key (tests/signing_test.py), no funds.
//
// Official sources the vectors come from (read 29.11.2026):
//   LT-DOC  docs.lighter.xyz/api/api-keys/set-api-key-restrictions.md (form fields), developers/integration-guides/api-keys.md
//           «API key restrictions» (message template, ≤16 markets, valid_until ≤180 d, timestamp rules, errors 71001–71006, reading with auth)
//   LT-SDK  github.com/elliottech/lighter-python  lighter/signer_client.py build_api_key_restrictions_message,
//           test/test_api_key_restrictions.py test_message_matches_server_template (the exact string below)
//   HL-DOC  hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint.md «Approve an API wallet»: agentName
//           «… appending valid_until {timestamp} after the name … at most 180 days in the future»
import * as LT from '../lighter.js';
import * as HL from '../hl.js';
import * as B from '../both.js';
import * as SG from '../hl-sign.js';
import { note, CODES } from '../common.js';

let pass = 0, failN = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (ok) pass++; else { failN++; console.log('FAIL', name, '\n   got ', got, '\n   want', want); } };
const SDK_KEY = '0x0123456789012345678901234567890123456789012345678901234567890123';
const ADDR = SG.addressOf(SDK_KEY);
const te = new TextEncoder();

// ---------- 1. the signing message: byte for byte the official SDK's test vector ----------
eq('lt message = lighter-python vector', LT.restrictionsMessage({ account: 3, keyIdx: 4, pubkey: '0xABCDEF', marketIds: '[0,1]', series: '[{"creator_account_index":3,"tag":"btc-updown-5m"}]', ips: '["203.0.113.7"]', validUntil: 0, timestamp: 1767139200, chain: 304 }),
  'Set API Key Restrictions\n\n'
  + 'account index: 0x0000000000000003\n'
  + 'api key index: 0x0000000000000004\n'
  + 'pubkey: 0xabcdef\n'
  + 'market ids: [0,1]\n'
  + 'series: [{"creator_account_index":3,"tag":"btc-updown-5m"}]\n'
  + 'allowed ips: ["203.0.113.7"]\n'
  + 'valid until: 0x0000000000000000\n'
  + 'timestamp: 0x0000000069546780\n'
  + 'chainId: 0x0000000000000130\n'
  + 'Only sign this message for a trusted client!');
eq('lt message defaults: slot 201, chain 304, [] series and ips', LT.restrictionsMessage({ account: 7, pubkey: 'ab', marketIds: '[]', validUntil: 1, timestamp: 1 }).split('\n').slice(3, 11),
  ['api key index: 0x00000000000000c9', 'pubkey: 0xab', 'market ids: []', 'series: []', 'allowed ips: []', 'valid until: 0x0000000000000001', 'timestamp: 0x0000000000000001', 'chainId: 0x0000000000000130']);
eq('lt ids json: unique, ascending, no spaces', LT.idsJson([7, 1, 7, '3']), '[1,3,7]');
eq('lt body: form fields as the API reference lists them', LT.restrictionsBody({ account: 7, pubkey: '0xABCD', marketIds: '[0,1]', validUntil: 1769731200, timestamp: 1767139200, signature: '0xsig' }),
  { account_index: '7', api_key_index: '201', public_key: 'abcd', market_ids: '[0,1]', series: '[]', allowed_ips: '[]', valid_until: '1769731200', timestamp: '1767139200', signature: '0xsig' });
eq('lt slot is still 201', LT.KEY_IDX, 201);

// ---------- 2. blocks(): what preflight stops ----------
const now = Date.now(), s = (d) => Math.floor(now / 1000) + d;
const L = (markets, until, extra = {}) => ({ markets, series: 0, validUntil: until, expired: false, none: !markets.length && !until, ours: true, ...extra });
eq('blocks: whitelisted market, 30 d', LT.blocks(L([1, 7], s(30 * 86400)), 7, now), null);
eq('blocks: market outside the whitelist', LT.blocks(L([1], s(30 * 86400)), 7, now), 'market-not-allowed');
eq('blocks: expired', LT.blocks(L([7], s(-5), { expired: true }), 7, now), 'key-expired');
eq('blocks: expires in 5 min (preflight margin 10 min)', LT.blocks(L([7], s(300)), 7, now), 'key-expired');
eq('blocks: expires in 5 min, closing (margin 0)', LT.blocks(L([7], s(300)), 7, now, 0), null);
eq('blocks: expiry set by Hyduo, no market yet', LT.blocks(L([], s(86400)), 7, now), 'market-not-allowed');
eq('blocks: no limits at all (key from before)', LT.blocks({ markets: [], series: 0, validUntil: 0, expired: false, none: true, ours: false }, 7, now), null);
eq('blocks: limits unknown', LT.blocks(null, 7, now), null);
eq('codes have words', [!!CODES['key-expired'], !!CODES['market-not-allowed'], !!CODES['not-allowed']], [true, true, true]);

// ---------- 3. Hyperliquid agent name ----------
eq('hl agent name with expiry', HL.agentNameFor(1767139200000), 'Hyduo valid_until 1767139200000');
eq('hl agent base name unchanged', HL.AGENT_NAME, 'Hyduo');
eq('HL_EXPIRY is off by default', [HL.HL_EXPIRY, HL.expiryOn()], [false, false]);
{ const u = HL.untilMsOf(30), want = Date.now() + 30 * 86400e3; eq('hl 30 days in ms', Math.abs(u - want) < 5000, true); }
{ const u = HL.untilMsOf(999), want = Date.now() + 180 * 86400e3; eq('hl clamps to 180 days', Math.abs(u - want) < 5000, true); }

// ---------- 4. a fake exchange pair + a fake wallet ----------
const personalDigest = (hex) => { const b = SG.bytesOf(hex); return SG.keccak(new Uint8Array([...te.encode('\x19Ethereum Signed Message:\n' + b.length), ...b])); };
const sigHex = ({ r, s: ss, v }) => '0x' + r.slice(2) + ss.slice(2) + v.toString(16).padStart(2, '0');
const W = { signs: [], decline: false };
const wallet = { address: ADDR, provider: { async request({ method, params }) {
  if (method === 'eth_chainId') return '0xa4b1';
  if (W.decline) throw Object.assign(new Error('User rejected'), { code: 4001 });
  if (method === 'personal_sign') { W.signs.push({ method, text: new TextDecoder().decode(SG.bytesOf(params[0])) }); return sigHex(SG.signDigest(SDK_KEY, personalDigest(params[0]))); }
  if (method === 'eth_signTypedData_v4') { const td = JSON.parse(params[1]); W.signs.push({ method, td }); return sigHex(SG.signDigest(SDK_KEY, SG.typedDigest(td))); }
  throw new Error('unexpected ' + method);
} } };
const X = { lt: { keys: [], restrictions: null, sent: [], restrictPosts: [], authSeen: [], expired: false, nonce: 0 }, hl: { agents: [], exchange: [] } };
const json = (d, status = 200) => ({ status, ok: status < 400, text: async () => JSON.stringify(d) });
const ACCT = 4242;
globalThis.fetch = async (url, opt = {}) => {
  const u = new URL(url), body = opt.body;
  if (u.host === 'mainnet.zklighter.elliot.ai') {
    const p = u.pathname.replace('/api/v1', ''), q = u.searchParams;
    if (p === '/accountsByL1Address') return json({ code: 200, sub_accounts: [{ index: ACCT, account_type: 0, l1_address: ADDR }] });
    if (p === '/orderBookDetails') return json({ code: 200, order_book_details: [1, 7, 9, 12].map((id) => ({ market_id: id, symbol: 'M' + id, status: 'active' })) });
    if (p === '/nextNonce') return json({ code: 200, nonce: X.lt.nonce });
    if (p === '/account') return json({ code: 200, accounts: [{ index: ACCT, available_balance: '1000', positions: [] }] });
    if (p === '/apikeys') {
      if (q.get('auth')) { X.lt.authSeen.push(q.get('auth')); if (X.lt.expired) return json({ code: 71001, message: 'api key has expired' }, 400); }
      return json({ code: 200, api_keys: X.lt.keys.map((k) => ({ account_index: ACCT, api_key_index: 201, nonce: 0, public_key: k, ...(q.get('auth') ? { restrictions: X.lt.restrictions || { market_ids: [], series: [], allowed_ips: [], valid_until: 0 } } : {}) })) });
    }
    if (p === '/sendTx') { const f = Object.fromEntries(body); X.lt.sent.push(f); if (f.tx_type === '8') { X.lt.keys = [Buffer.from(JSON.parse(f.tx_info).PubKey, 'base64').toString('hex')]; X.lt.restrictions = null; } X.lt.nonce++; return json({ code: 200, tx_hash: 'ab' }); }
    if (p === '/setApiKeyRestrictions') { const f = Object.fromEntries(body); X.lt.restrictPosts.push(f); if (X.lt.refuse) return json({ code: X.lt.refuse, message: 'refused' }, 400);
      X.lt.restrictions = { market_ids: JSON.parse(f.market_ids), series: [], allowed_ips: [], valid_until: +f.valid_until }; return json({ code: 200 }); }
  }
  if (u.host === 'api.hyperliquid.xyz') {
    const b = JSON.parse(body || '{}');
    if (u.pathname === '/info') {
      if (b.type === 'userRole') { const a = X.hl.agents.find((x) => x.address === b.user.toLowerCase() && x.validUntil > Date.now()); return json(a ? { role: 'agent', data: { user: ADDR } } : b.user.toLowerCase() === ADDR ? { role: 'user' } : { role: 'missing' }); }
      if (b.type === 'extraAgents') return json(X.hl.agents.map((a) => ({ name: a.name, address: a.address, validUntil: a.validUntil })));
    }
    if (u.pathname === '/exchange') { X.hl.exchange.push(b); const a = b.action, m = /^(.*) valid_until (\d+)$/.exec(a.agentName || '');
      X.hl.agents = X.hl.agents.filter((x) => x.name !== (m ? m[1] : a.agentName)); X.hl.agents.push({ name: m ? m[1] : a.agentName, address: a.agentAddress, validUntil: m ? +m[2] : Date.now() + 180 * 86400e3 });
      return json({ status: 'ok', response: { type: 'default' } }); }
  }
  throw new Error('unmocked ' + url);
};
const realSleep = globalThis.setTimeout;

// ---------- 5. Lighter setup: register + restrict, exactly two personal_sign, the restriction payload is the signed one ----------
{
  const plan = await B.setup({ wallet, plan: true, markets: [7, 99, 1], days: 30 });
  const la = plan.asks.filter((a) => a.venue === 'lt');
  eq('plan: Lighter asks register + limits', la.map((a) => a.kind || 'register'), ['register', 'limits']);
  eq('plan: limits name only current markets, opened first', la[1].markets, [7, 1]);
  eq('plan (HL_EXPIRY off): Hyperliquid ask has no expiry, the c10 words', [plan.asks.find((a) => a.venue === 'hl').validUntil, plan.asks.find((a) => a.venue === 'hl').what], [null, 'Hyperliquid «ApproveAgent»: API wallet named "Hyduo", made in this browser']);
  W.signs = [];
  const r = await B.setup({ wallet, markets: [7, 1], days: 30 });
  eq('setup ready on both', [r.ready, r.hl.ready, r.lt.ready, r.lt.limits && r.lt.limits.ok], [true, true, true, true]);
  eq('setup signatures: HL typed data, LT register, LT limits', W.signs.map((x) => x.method + (x.text ? ':' + x.text.split('\n')[0] : '')), ['eth_signTypedData_v4', 'personal_sign:Register Lighter Account', 'personal_sign:Set API Key Restrictions']);
  const post = X.lt.restrictPosts[0], pk = X.lt.keys[0];
  eq('restriction post fields', [post.account_index, post.api_key_index, post.public_key, post.market_ids, post.series, post.allowed_ips], [String(ACCT), '201', pk.replace(/^0x/, '').toLowerCase(), '[1,7]', '[]', '[]']);
  const vu = +post.valid_until; eq('restriction 30 days', Math.abs(vu - (Math.floor(Date.now() / 1000) + 30 * 86400)) < 5, true);
  const msg = LT.restrictionsMessage({ account: ACCT, pubkey: pk, marketIds: post.market_ids, validUntil: vu, timestamp: +post.timestamp });
  eq('the signed text is the sent payload', W.signs[2].text, msg);
  eq('signature recovers to the wallet', SG.recoverAddress(personalDigest('0x' + Buffer.from(msg).toString('hex')), SG.splitSig(post.signature)), ADDR);
  const ag = W.signs[0].td.message;
  eq('HL approveAgent (HL_EXPIRY off): name exactly "Hyduo", fields as c10', [ag.agentName, Object.keys(X.hl.exchange[0].action)], ['Hyduo', ['type', 'signatureChainId', 'hyperliquidChain', 'agentAddress', 'agentName', 'nonce']]);
  eq('HL exchange got the same action', X.hl.exchange[0].action.agentName, ag.agentName);
  const lim = await B.limits(ADDR);
  eq('limits read back from Lighter with the key\'s auth token', [lim.lt.src, lim.lt.markets, lim.lt.validUntil === vu, X.lt.authSeen.length > 0, /^\d+:4242:201:/.test(X.lt.authSeen[0])], ['lighter', [1, 7], true, true, true]);
  eq('HL (HL_EXPIRY off): no expiry shown, no Extend', [lim.hl.validUntil, lim.hl.expired, lim.hl.expiry], [null, false, false]);
  const no = await B.extendKeys({ wallet, venue: 'hl' });
  eq('extend hl refused while HL_EXPIRY is off, nothing sent', [no.ok, no.code, X.hl.exchange.length], [false, 'not-allowed', 1]);
}
// ---------- 6. preflight with the real Lighter module: a market outside the whitelist is a reason before anything is sent ----------
// (the order path itself is covered by flow.mjs; here only that the real LT.limits/LT.blocks feed preflight)
{
  const ltLim = await LT.limits({ fresh: true });
  eq('real limits: markets', ltLim.markets, [1, 7]);
  eq('real blocks: 9 not allowed', LT.blocks(ltLim, 9), 'market-not-allowed');
}
// ---------- 7. Allow this market: one signature, markets ∪ {id}, the expiry kept ----------
{
  W.signs = []; const before = X.lt.restrictPosts.length, vu0 = +X.lt.restrictPosts[before - 1].valid_until, ts0 = +X.lt.restrictPosts[before - 1].timestamp;
  const r = await B.allowMarket({ wallet, id: 9 });
  const p = X.lt.restrictPosts[before];
  eq('allow: ok, one signature', [r.ok, W.signs.length, W.signs[0].method], [true, 1, 'personal_sign']);
  eq('allow: whitelist grows, expiry kept, timestamp rises', [p.market_ids, +p.valid_until === vu0, +p.timestamp > ts0], ['[1,7,9]', true, true]);
  eq('allow: nothing else sent', X.lt.sent.filter((x) => x.tx_type !== '8').length, 0);
}
// ---------- 8. Extend: same markets, new expiry, one signature (Lighter); a fresh agent with a new expiry (Hyperliquid) ----------
{
  W.signs = []; const n = X.lt.restrictPosts.length;
  const r = await B.extendKeys({ wallet, venue: 'lt', days: 90 });
  const p = X.lt.restrictPosts[n];
  eq('extend lt: markets kept, 90 days', [r.ok, p.market_ids, Math.abs(+p.valid_until - (Math.floor(Date.now() / 1000) + 90 * 86400)) < 5, W.signs.length], [true, '[1,7,9]', true, 1]);
  HL._hlExpiry(true);                                                // the code behind the switch, for when it is turned on
  W.signs = []; const ag0 = HL.state().agent, nx = X.hl.exchange.length;
  const h = await B.extendKeys({ wallet, venue: 'hl', days: 30 });
  const ag = W.signs[0] && W.signs[0].td.message;
  eq('HL_EXPIRY on: approveAgent name carries valid_until (ms, ~30 d)', [/^Hyduo valid_until \d{13}$/.test(ag.agentName), Math.abs(+ag.agentName.split(' ').pop() - (Date.now() + 30 * 86400e3)) < 10000], [true, true]);
  const lh = await B.limits(ADDR);
  eq('HL_EXPIRY on: expiry read back from extraAgents', [!!lh.hl.validUntil, lh.hl.expired, lh.hl.expiry], [true, false, true]);
  eq('extend hl: one typed-data signature, a new agent, same name', [h.ok, W.signs.length, W.signs[0].method, HL.state().agent !== ag0, X.hl.exchange.length - nx, X.hl.agents.length], [true, 1, 'eth_signTypedData_v4', true, 1, 1]);
  // declined «Extend» keeps the agent that works
  const ag1 = HL.state().agent; W.decline = true;
  const d = await B.extendKeys({ wallet, venue: 'hl', days: 30 }); W.decline = false;
  HL.reset(); const st = await HL.status(ADDR);
  eq('declined hl extend: old agent still in the browser and approved', [d.ok, d.code, st.agent === ag1, st.ready], [false, 'user-rejected', true, true]);
  HL._hlExpiry();
  const d2 = await (async () => { W.decline = true; try { return await B.extendKeys({ wallet, venue: 'lt', days: 30 }); } finally { W.decline = false; } })();
  eq('declined lt extend: nothing posted', [d2.ok, d2.code, X.lt.restrictPosts.length], [false, 'user-rejected', n + 1]);
}
// ---------- 9. an expired Lighter key: the read says 71001 → expired; the exchange error 71001 maps to key-expired ----------
{
  X.lt.expired = true;
  const lim = await LT.limits({ fresh: true });
  eq('expired read', [lim.expired, LT.blocks(lim, 7)], [true, 'key-expired']);
  // expired AND no browser record (the list can't be read): Extend sends the markets in hand, never a silent [] (that would drop the whitelist)
  const rec = note('lt-limits', ADDR); note('lt-limits', ADDR, null);
  const n0 = X.lt.restrictPosts.length; const e1 = await B.extendKeys({ wallet, venue: 'lt', held: [7] });
  eq('expired, unread list: extend names the market in hand', [e1.ok, X.lt.restrictPosts[n0] && X.lt.restrictPosts[n0].market_ids], [true, '[7]']);
  // proposed fix: expired, unread list and NO market in hand → refused, nothing posted (an empty list would lift the whitelist)
  X.lt.expired = true; note('lt-limits', ADDR, null);
  const n1 = X.lt.restrictPosts.length; const e2 = await B.extendKeys({ wallet, venue: 'lt', held: [] });
  eq('expired, unread list, nothing in hand: refused, nothing posted', [e2.ok, e2.code, X.lt.restrictPosts.length - n1], [false, 'markets-unknown', 0]);
  const l2 = await LT.limits({ fresh: true });
  eq('an unread list is not «no limits»', [l2.none, l2.unknownMarkets], [false, true]);
  void rec;
  X.lt.expired = false;
  X.lt.refuse = 71004; W.signs = [];
  const r = await B.extendKeys({ wallet, venue: 'lt', days: 30 }); X.lt.refuse = 0;
  eq('stale timestamp refused → a code, not a crash', [r.ok, r.code, r.detail], [false, 'rejected', 'refused']);
}
// ---------- 10. Revoke (Remove keys from this browser) still works and drops the limit records ----------
{
  const r = await B.forgetKeys(ADDR);
  eq('forget ok', r.ok, true);
  eq('records gone', [note('lt-limits', ADDR), note('hl-limits', ADDR)], [null, null]);
  const st = await B.status(ADDR);
  eq('after forget: not ready', [st.ready, st.hl.ready, st.lt.ready], [false, false, false]);
}
void realSleep;
console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
