// Hyduo one-click — NON-SPENDING live checks against the real exchanges. Run: node test/live.mjs
// Every key here is a THROWAWAY made in memory for this run: it has no account, no deposit and no funds, and is never stored or printed.
// Nothing sent here can fill: the exchanges refuse it before any matching because the signer has no account. What it proves:
//   Hyperliquid — the exchange recovers, from our signature, exactly the address we signed with (docs: "Signing": a wrong signature
//                 recovers a different address and the error names it). Checked for an order, updateLeverage, and approveAgent.
//   Lighter     — sendTx parses our signed tx and answers with a business error about the (non-existent) account, not a format error.
import * as S from '../hl-sign.js';

const HL = 'https://api.hyperliquid.xyz', LTAPI = 'https://mainnet.zklighter.elliot.ai/api/v1';
let pass = 0, failN = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('ok  ', name, info ?? ''); } else { failN++; console.log('FAIL', name, info ?? ''); } };
const rnd = () => '0x' + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
const post = async (url, body) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return r.json().catch(() => r.text()); };
const named = (resp) => { const m = /0x[0-9a-fA-F]{40}/.exec(typeof resp === 'string' ? resp : JSON.stringify(resp)); return m ? m[0].toLowerCase() : null; };

// ---- Hyperliquid: an agent-signed order (reduce-only post-only buy far under the market: could not fill even with an account) ----
{
  const agent = rnd(), addr = S.addressOf(agent).toLowerCase();
  const role = await post(HL + '/info', { type: 'userRole', user: addr });
  ok('hl throwaway agent has no role', role && role.role === 'missing', JSON.stringify(role));
  const nonce = Date.now();
  const action = S.orderAction([S.orderWire({ asset: 0, isBuy: true, px: '1000', sz: '0.001', reduceOnly: true, tif: 'Alo', cloid: '0x' + Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex') })]);
  const resp = await post(HL + '/exchange', { action, nonce, signature: S.signL1(agent, action, nonce) });
  ok('hl order refused (no account)', resp && resp.status === 'err', JSON.stringify(resp));
  ok('hl order: recovered signer == our agent address', named(resp) === addr, `named ${named(resp)} vs ours ${addr}`);
  const n2 = Date.now() + 1, lev = S.leverageAction(110001, 3, true);   // xyz:TSLA, HIP-3 asset id
  const r2 = await post(HL + '/exchange', { action: lev, nonce: n2, signature: S.signL1(agent, lev, n2) });
  ok('hl updateLeverage (HIP-3 asset 110001): recovered signer == our agent', named(r2) === addr, JSON.stringify(r2));
}
// ---- Hyperliquid: approveAgent as a wallet would sign it (eth_signTypedData_v4 digest), by a throwaway "user" with no deposit ----
{
  const user = rnd(), uaddr = S.addressOf(user).toLowerCase(), agentAddr = S.addressOf(rnd());
  const nonce = Date.now();
  const action = S.approveAgentAction({ agentAddress: agentAddr, agentName: 'Parallax', nonce, signatureChainId: '0xa4b1' });
  const sig = S.signDigest(user, S.typedDigest(S.approveAgentTypedData(action)));
  const resp = await post(HL + '/exchange', { action, nonce, signature: sig });
  ok('hl approveAgent refused (no deposit)', resp && resp.status === 'err', JSON.stringify(resp));
  ok('hl approveAgent: recovered signer == the throwaway user', named(resp) === uaddr, `named ${named(resp)} vs ours ${uaddr}`);
}

// ---- Lighter mainnet: a signed order for an account index that does not exist ----
{
  const LT = await import('../lighter.js');
  const ACCT = 999999999;
  const acc = await (await fetch(`${LTAPI}/account?by=index&value=${ACCT}`)).json();
  const unused = acc && (acc.code === 21100 || acc.code === 29404 || (acc.accounts || []).length === 0);
  ok('lt account index is unused', unused, JSON.stringify(acc));
  if (unused) {
    await LT.call('_createClient', rnd(), LT.CHAIN, ACCT, 0, LT.KEY_IDX);
    // reduce-only IOC sell of 0.00007 BTC (Lighter's minimum) at 1.0: reduce-only on an account with no position cannot fill anything
    const tx = await LT.call('_signCreateOrder', ACCT, 1, 1, '7', '10', 1, 1, 0, 1, '0', 0, 0);
    const r = await fetch(`${LTAPI}/sendTx`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ tx_type: '14', tx_info: tx.txInfo }) });
    const d = await r.json().catch(() => null);
    ok('lt sendTx parsed our tx and refused it on the account', d && d.code !== 200 && d.code !== 21711 && /account|api key|not found|pubkey|public/i.test(String(d.message)), JSON.stringify(d));
  }
}

// ---- read-only: live asset ids and preflight on real markets for an address with no accounts (no key, nothing signed or sent) ----
{
  const B = await import('../both.js'), H = await import('../hl.js');
  const addr = S.addressOf(rnd()).toLowerCase();
  const PAIRS = [['BTC', 'BTC', 1, 0], ['TSLA', 'xyz:TSLA', 112, 110001], ['CL', 'xyz:CL', 145, 110029], ['GOLD', 'xyz:GOLD', 92, 110003], ['NATGAS', 'xyz:NATGAS', 158, 110031]];
  for (const [key, hlName, ltId, wantAsset] of PAIRS) {
    const a = await H.asset(hlName);
    ok(`live asset id ${hlName}`, a.asset === wantAsset, `asset ${a.asset} szDec ${a.szDecimals} max ${a.maxLeverage}x ${a.isolatedOnly ? 'isolated-only' : 'cross'}`);
    const pf = await B.preflight({ key, hl: { name: hlName }, lt: { id: ltId }, long: 'hl' }, { size_usd: 100, leverage: 3 }, { address: addr });
    const codes = pf.reasons.map((r) => r.venue + ':' + r.code);
    ok(`preflight ${key} blocks an unset, unfunded address`, !pf.ok && codes.includes('hl:setup') && codes.includes('lt:setup') && codes.includes('hl:margin'), codes.join(' '));
    if (pf.plan) console.log('     plan', key, JSON.stringify({ first: pf.plan.first, size: pf.plan.size, d: pf.plan.d, hlMark: pf.plan.hl.mark, ltMark: pf.plan.lt.mark, cross: pf.plan.hl.cross }));
  }
}

console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
