// Hyduo one-click — offline tests. Run: node test/run.mjs (Node ≥ 20). Nothing here touches the network or any real key.
//
// Vector sources (fetched 12.11.2026, master branch):
//   HL-SDK  = github.com/hyperliquid-dex/hyperliquid-python-sdk  tests/signing_test.py  (the SDK's own fixed vectors; the wallet there is the
//             SDK's public test key 0x0123456789012345678901234567890123456789012345678901234567890123 — a published dummy, not anyone's key)
//   HL-DOCS = hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api  asset-ids, tick-and-lot-size
//   HL-LIVE = POST https://api.hyperliquid.xyz/info {perpDexs}, {meta}, {meta, dex:"xyz"} on 12.11.2026 (frozen below)
//   LT-LIVE = GET https://mainnet.zklighter.elliot.ai/api/v1/orderBookDetails on 12.11.2026 (frozen below)
import * as S from '../hl-sign.js';
import { toUnits, fromUnits } from '../common.js';
import { sizeFor, commonDecimals, slipPx, ltPriceUnits } from '../both.js';

let pass = 0, failN = 0;
const eq = (name, got, want) => { const ok = typeof want === 'bigint' || typeof got === 'bigint' ? BigInt(got) === BigInt(want) : JSON.stringify(got) === JSON.stringify(want); if (ok) pass++; else { failN++; console.log('FAIL', name, '\n   got ', got, '\n   want', want); } };
const big = (h) => BigInt(h);
const SDK_KEY = '0x0123456789012345678901234567890123456789012345678901234567890123';

// ---------- 1. msgpack byte equality (hand-checked against the msgpack spec; Python msgpack.packb gives the same bytes) ----------
const hx = (b) => Buffer.from(b).toString('hex');
eq('mp fixint', hx(S.msgpack(1)), '01');
eq('mp uint8', hx(S.msgpack(200)), 'cc' + 'c8');
eq('mp uint16', hx(S.msgpack(1000)), 'cd03e8');
eq('mp uint32 (asset 110001)', hx(S.msgpack(110001)), 'ce0001adb1');
eq('mp uint64 (1e11 = float_to_int_for_hashing(1000))', hx(S.msgpack(100000000000)), 'cf000000174876e800');
eq('mp neg fixint', hx(S.msgpack(-1)), 'ff');
eq('mp int8', hx(S.msgpack(-100)), 'd09c');
eq('mp bools/nil', hx(S.msgpack([true, false, null])), '93c3c2c0');
eq('mp fixstr', hx(S.msgpack('order')), 'a56f72646572');
eq('mp str8 (32 bytes)', hx(S.msgpack('x'.repeat(32))).slice(0, 4), 'd920');
eq('mp order action', hx(S.msgpack(S.orderAction([S.orderWire({ asset: 1, isBuy: true, px: '100', sz: '100', reduceOnly: false, tif: 'Gtc' })]))),
  '83' + 'a474797065' + 'a56f72646572' + 'a66f7264657273' + '91' + '86' + 'a161' + '01' + 'a162' + 'c3' + 'a170' + 'a3313030' + 'a173' + 'a3313030' + 'a172' + 'c2' + 'a174' + '81' + 'a56c696d6974' + '81' + 'a3746966' + 'a3477463' + 'a867726f7570696e67' + 'a26e61');
eq('mp updateLeverage', hx(S.msgpack(S.leverageAction(110001, 5, true))), '84' + 'a474797065' + 'ae7570646174654c65766572616765' + 'a56173736574' + 'ce0001adb1' + 'a7697343726f7373' + 'c3' + 'a86c65766572616765' + '05');
let threw = false; try { S.msgpack(1.5); } catch { threw = true; } eq('mp refuses floats', threw, true);

// ---------- 2. HL-SDK vectors: connectionId and L1 signatures (byte equality of msgpack is proven by these hashes) ----------
{ // test_phantom_agent_creation_matches_production: ETH buy 0.0147 @ 1670.1 IOC, asset 4, nonce 1677777606040
  const a = S.orderAction([S.orderWire({ asset: 4, isBuy: true, px: '1670.1', sz: '0.0147', reduceOnly: false, tif: 'Ioc' })]);
  eq('sdk connectionId (production)', S.hexOf(S.actionHash(a, 1677777606040)), '0x0fcbeda5ae3c4950a548021552a4fea2226858c4453571bf3f24ba017eac2908');
}
const sigEq = (name, got, r, s, v) => { eq(name + ' r', big(got.r), big(r)); eq(name + ' s', big(got.s), big(s)); eq(name + ' v', got.v, v); };
{ // test_l1_action_signing_matches: {"type":"dummy","num":100000000000}, nonce 0
  const a = { type: 'dummy', num: 100000000000 };
  sigEq('sdk dummy mainnet', S.signL1(SDK_KEY, a, 0, { mainnet: true }), '0x53749d5b30552aeb2fca34b530185976545bb22d0b3ce6f62e31be961a59298', '0x755c40ba9bf05223521753995abb2f73ab3229be8ec921f350cb447e384d8ed8', 27);
  sigEq('sdk dummy testnet', S.signL1(SDK_KEY, a, 0, { mainnet: false }), '0x542af61ef1f429707e3c76c5293c80d01f74ef853e34b76efffcb57e574f9510', '0x17b8b32f086e8cdede991f1e2c529f5dd5297cbe8128500e00cbaf766204a613', 28);
  // test_l1_action_signing_matches_with_vault
  const vault = '0x1719884eb866cb12b2287399b15f7db5e7d775ea';
  sigEq('sdk vault mainnet', S.signL1(SDK_KEY, a, 0, { vault, mainnet: true }), '0x3c548db75e479f8012acf3000ca3a6b05606bc2ec0c29c50c515066a326239', '0x4d402be7396ce74fbba3795769cda45aec00dc3125a984f2a9f23177b190da2c', 28);
}
{ // test_l1_action_signing_order_matches: ETH buy 100 @ 100 GTC, asset 1, nonce 0
  const a = S.orderAction([S.orderWire({ asset: 1, isBuy: true, px: '100', sz: '100', reduceOnly: false, tif: 'Gtc' })]);
  sigEq('sdk order mainnet', S.signL1(SDK_KEY, a, 0), '0xd65369825a9df5d80099e513cce430311d7d26ddf477f5b3a33d2806b100d78e', '0x2b54116ff64054968aa237c20ca9ff68000f977c93289157748a3162b6ea940e', 28);
  sigEq('sdk order testnet', S.signL1(SDK_KEY, a, 0, { mainnet: false }), '0x82b2ba28e76b3d761093aaded1b1cdad4960b3af30212b343fb2e6cdfa4e3d54', '0x6b53878fc99d26047f4d7e8c90eb98955a109f44209163f52d8dc4278cbbd9f5', 27);
  // with cloid 0x…01
  const c = S.orderAction([S.orderWire({ asset: 1, isBuy: true, px: '100', sz: '100', reduceOnly: false, tif: 'Gtc', cloid: '0x00000000000000000000000000000001' })]);
  sigEq('sdk order+cloid mainnet', S.signL1(SDK_KEY, c, 0), '0x41ae18e8239a56cacbc5dad94d45d0b747e5da11ad564077fcac71277a946e3', '0x3c61f667e747404fe7eea8f90ab0e76cc12ce60270438b2058324681a00116da', 27);
  // recovery returns the signer
  eq('recover L1 signer', S.recoverL1(a, 0, S.signL1(SDK_KEY, a, 0)), S.addressOf(SDK_KEY));
}
{ // test_create_sub_account_action (a string field), test_schedule_cancel_action (uint32 time)
  sigEq('sdk createSubAccount', S.signL1(SDK_KEY, { type: 'createSubAccount', name: 'example' }, 0), '0x51096fe3239421d16b671e192f574ae24ae14329099b6db28e479b86cdd6caa7', '0xb71f7d293af92d3772572afb8b102d167a7cef7473388286bc01f52a5c5b423', 27);
  sigEq('sdk scheduleCancel time', S.signL1(SDK_KEY, { type: 'scheduleCancel', time: 123456789 }, 0), '0x609cb20c737945d070716dcc696ba030e9976fcf5edad87afa7d877493109d55', '0x16c685d63b5c7a04512d73f183b3d7a00da5406ff1f8aad33f8ae2163bab758b', 28);
  sigEq('sdk subAccountTransfer', S.signL1(SDK_KEY, { type: 'subAccountTransfer', subAccountUser: '0x1d9470d4b963f552e6f671a81619d395877bf409', isDeposit: true, usd: 10 }, 0), '0x43592d7c6c7d816ece2e206f174be61249d651944932b13343f4d13f306ae602', '0x71a926cb5c9a7c01c3359ec4c4c34c16ff8107d610994d4de0e6430e5cc0f4c9', 28);
}

// ---------- 3. user-signed scheme (what approveAgent uses): SDK vectors for usdSend / withdraw, then the approveAgent payload shape ----------
{ // test_sign_usd_transfer_action (testnet, signatureChainId 0x66eee)
  const act = { destination: '0x5e9ee1089755c3435139848e47e6635505d5a13a', amount: '1', time: 1687816341423, signatureChainId: '0x66eee', hyperliquidChain: 'Testnet' };
  const td = S.userSignedTypedData('HyperliquidTransaction:UsdSend', S.USD_SEND_TYPES, act);
  sigEq('sdk usdSend', S.signDigest(SDK_KEY, S.typedDigest(td)), '0x637b37dd731507cdd24f46532ca8ba6eec616952c56218baeff04144e4a77073', '0x11a6a24900e6e314136d2592e2f8d502cd89b7c15b198e1bee043c9589f9fad7', 27);
  const tw = S.userSignedTypedData('HyperliquidTransaction:Withdraw', S.USD_SEND_TYPES, act);
  sigEq('sdk withdraw', S.signDigest(SDK_KEY, S.typedDigest(tw)), '0x8363524c799e90ce9bc41022f7c39b4e9bdba786e5f9c72b20e43e1462c37cf9', '0x58b1411a775938b83e29182e8ef74975f9054c8e97ebf5ec2dc8d51bfc893881', 28);
}
{ // approveAgent: the SDK has no fixed vector for it; this pins our payload to the SDK's sign_agent field list and domain, and the live check
  // (test/live.mjs) proves Hyperliquid recovers the same signer from it.
  const act = S.approveAgentAction({ agentAddress: '0x0D1d9635D0640821d15e323ac8AdADfA9c111414', agentName: 'Parallax', nonce: 1700000000000, signatureChainId: '0xa4b1' });
  eq('approveAgent action shape', Object.keys(act), ['type', 'signatureChainId', 'hyperliquidChain', 'agentAddress', 'agentName', 'nonce']);
  eq('approveAgent address lowercased', act.agentAddress, '0x0d1d9635d0640821d15e323ac8adadfa9c111414');
  const td = S.approveAgentTypedData(act);
  eq('approveAgent domain', td.domain, { name: 'HyperliquidSignTransaction', version: '1', chainId: 42161, verifyingContract: '0x0000000000000000000000000000000000000000' });
  eq('approveAgent primaryType', td.primaryType, 'HyperliquidTransaction:ApproveAgent');
  eq('approveAgent fields', td.types[td.primaryType].map((f) => f.type + ' ' + f.name), ['string hyperliquidChain', 'address agentAddress', 'string agentName', 'uint64 nonce']);
  eq('approveAgent message', td.message, { hyperliquidChain: 'Mainnet', agentAddress: '0x0d1d9635d0640821d15e323ac8adadfa9c111414', agentName: 'Parallax', nonce: 1700000000000 });
  eq('approveAgent has no builder/fee field', JSON.stringify(td).includes('uilder') || JSON.stringify(td).includes('Fee'), false);
  // type hash string, as eth_account builds it
  eq('approveAgent type string', 'HyperliquidTransaction:ApproveAgent(string hyperliquidChain,address agentAddress,string agentName,uint64 nonce)', `${td.primaryType}(${td.types[td.primaryType].map((f) => f.type + ' ' + f.name).join(',')})`);
  // a wallet's 65-byte signature splits back to what it signed
  const sg = S.signDigest(SDK_KEY, S.typedDigest(td)), raw = sg.r + sg.s.slice(2) + sg.v.toString(16);
  eq('splitSig round trip → recover', S.recoverAddress(S.typedDigest(td), S.splitSig(raw)), S.addressOf(SDK_KEY));
}
// address derivation, on two well-known public vectors (private key 1; Hardhat's published account #0)
eq('address of key 1', S.addressOf('0x' + '0'.repeat(63) + '1'), '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf');
eq('address of hardhat #0', S.addressOf('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'), '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266');

// ---------- 4. asset ids (HL-DOCS formula, HL-LIVE indexes of 12.11.2026) ----------
// perpDexs: [null, xyz, flx, vntl, hyna, km, abcd, cash, para, mkts, io]; meta(""): BTC 0, ETH 1, HYPE 159; meta("xyz"): TSLA 1, NVDA 2, GOLD 3, SKHX 22, CL 29, NATGAS 31
const ASSETS = [['BTC', 0, 0, 0], ['ETH', 0, 1, 1], ['HYPE', 0, 159, 159], ['xyz:TSLA', 1, 1, 110001], ['xyz:NVDA', 1, 2, 110002], ['xyz:GOLD', 1, 3, 110003], ['xyz:SKHX', 1, 22, 110022], ['xyz:CL', 1, 29, 110029], ['xyz:NATGAS', 1, 31, 110031]];
for (const [n, di, i, want] of ASSETS) eq('asset ' + n, S.assetId(di, i), want);
eq('docs example test:ABC', S.assetId(1, 0), 110000);
eq('dexOf', [S.dexOf('BTC'), S.dexOf('xyz:TSLA')], ['', 'xyz']);

// ---------- 5. price / size rounding (HL-DOCS rules; expected = Python round(float(f"{px:.5g}"), 6 - szDecimals) → float_to_wire) ----------
// [px, szDecimals, want]  szDecimals from HL-LIVE: BTC 5, ETH 4, HYPE 2, xyz:TSLA 3, xyz:CL 3, xyz:GOLD 4, xyz:NATGAS 1
const PX = [[73429.4, 5, '73429'], [73429.6, 5, '73430'], [123456.7, 5, '123460'], [2044.678, 4, '2044.7'], [71.66684, 2, '71.667'], [0.0012345678, 0, '0.001235'],
  [388.8912, 3, '388.89'], [84.6661, 3, '84.666'], [3956.674, 4, '3956.7'], [3.64777, 1, '3.6478'], [1234.56, 0, '1234.6'], [0.012345, 1, '0.01235'], [100, 0, '100']];
for (const [px, d, want] of PX) eq(`pxWire ${px} sz${d}`, S.pxWire(px, d), want);
eq('szWire BTC', S.szWire(123n, 5), '0.00123');
eq('szWire TSLA', S.szWire(2500n, 3), '2.5');
eq('szWire int', S.szWire(7n, 0), '7');

// ---------- 6. both-leg sizing: one base size valid on both venues (HL szDecimals vs Lighter size_decimals, LT-LIVE) ----------
// Lighter 12.11: BTC id 1 size_dec 5 price_dec 1 min_base 0.00007; TSLA id 112 size_dec 4 price_dec 2 min_base 0.0150; WTI id 145 size_dec 3 price_dec 3 min_base 0.060; XAU id 92 size 4 price 2
eq('common dec BTC', commonDecimals(5, 5), 5);
eq('common dec TSLA', commonDecimals(3, 4), 3);
eq('size $500 BTC @73429', sizeFor(500, '73429', 5), 680n);            // 0.00680 BTC
eq('size $500 TSLA @388.89', sizeFor(500, '388.89', 3), 1285n);         // 1.285 TSLA
eq('size $100 CL @84.666', sizeFor(100, '84.666', 3), 1181n);           // 1.181
eq('slip buy 1%', slipPx(100, true, 100), 101);
eq('slip sell 1%', slipPx(100, false, 100), 99);
eq('lt price units BTC 74163.29 dec1 buy (ceil)', ltPriceUnits(74163.29, 1, true), 741633n);
eq('lt price units BTC 72694.71 dec1 sell (floor)', ltPriceUnits(72694.71, 1, false), 726947n);
eq('toUnits/fromUnits', fromUnits(toUnits('1.2850', 4), 4), '1.285');

// ---------- 7. Lighter: the official signer (vendor/lighter, lighter-go v1.0.12 web-wasm) loads and signs with a THROWAWAY seed on chain 304 ----------
{
  const LT = await import('../lighter.js');
  const seed = '0x' + Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))).toString('hex');   // throwaway, never stored, never sent
  const ACCT = 123456789, c = await LT.call('_createClient', seed, LT.CHAIN, ACCT, 7, LT.KEY_IDX);
  eq('lt chain id mainnet', LT.CHAIN, 304);
  eq('lt prv never returned', 'prv' in c && c.prv !== undefined, false);
  eq('lt pubkey is 40 bytes hex', /^[0-9a-f]{80}$/i.test(String(c.pk).replace(/^0x/, '')), true);
  const body = String(c.body || '');
  eq('lt register text', body.startsWith('Register Lighter Account'), true);
  eq('lt register names account', body.includes('account index: 0x' + ACCT.toString(16).padStart(16, '0')), true);
  eq('lt register names key slot', body.includes('api key index: 0x' + LT.KEY_IDX.toString(16).padStart(16, '0')), true);
  // an IOC market order: market 1 (BTC), 0.00070 BTC = 70 units at size_decimals 5, worst price 70000.0 = 700000 at price_decimals 1
  const o = await LT.call('_signCreateOrder', ACCT, 1, 42, '70', '700000', 1, 1, 0, 1, '0', 0, 7);
  const ti = JSON.parse(o.txInfo);
  eq('lt order fields', [ti.AccountIndex, ti.ApiKeyIndex, ti.MarketIndex, ti.ClientOrderIndex, ti.BaseAmount, ti.Price, ti.IsAsk, ti.Type, ti.TimeInForce, ti.ReduceOnly, ti.Nonce], [ACCT, LT.KEY_IDX, 1, 42, 70, 700000, 1, 1, 0, 1, 7]);
  eq('lt order has no integrator fee', JSON.stringify(ti).match(/Integrator[A-Za-z]*":\s*([1-9])/), null);
  eq('lt order signed', typeof ti.Sig === 'string' && ti.Sig.length > 40, true);
  eq('lt tx hash', /^[0-9a-f]{64,}$/i.test(String(o.txHash).replace(/^0x/, '')), true);
  const lv = JSON.parse((await LT.call('_signUpdateLeverage', ACCT, 1, 2000, 0, 8)).txInfo);
  eq('lt leverage 5x cross', [lv.MarketIndex, lv.InitialMarginFraction, lv.MarginMode, lv.Nonce], [1, 2000, 0, 8]);
  eq('lt order attributes carry no integrator', JSON.stringify(ti.L2TxAttributes || {}).toLowerCase().includes('integrator'), false);
}

console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
