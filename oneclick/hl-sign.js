/* Hyduo one-click — Hyperliquid signing, pure functions (no network, no storage), tested against the official Python SDK's vectors in test/run.mjs.
 * Two schemes (docs: for-developers/api/signing; SDK hyperliquid/utils/signing.py):
 *  • L1 actions (order, updateLeverage…), signed by the agent key: keccak(msgpack(action) ‖ nonce u64 BE ‖ vault flag [‖ 0x00 ‖ expiresAfter u64 BE])
 *    = connectionId → EIP-712 Agent{source:"a", connectionId} on domain {Exchange, 1, chainId 1337, 0x0}.
 *  • user-signed actions (approveAgent), signed by the user's wallet with eth_signTypedData_v4 on domain {HyperliquidSignTransaction, 1, signatureChainId, 0x0}.
 * No builder field is ever put on an order: Hyduo takes no fee. */
import { secp256k1 } from './vendor/curves/secp256k1.js';
import { keccak_256 } from './vendor/hashes/sha3.js';

const te = new TextEncoder();
export const hexOf = (b) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export function bytesOf(h) { const s = String(h).replace(/^0x/, ''); if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('bad hex'); const o = new Uint8Array(s.length / 2); for (let i = 0; i < o.length; i++) o[i] = parseInt(s.substr(i * 2, 2), 16); return o; }
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const be = (v, n) => { let x = BigInt(v); const o = new Uint8Array(n); for (let i = n - 1; i >= 0; i--) { o[i] = Number(x & 0xffn); x >>= 8n; } if (x) throw new Error('int too large'); return o; };
export const keccak = (b) => keccak_256(b);

// ---- msgpack, the subset Python's msgpack.packb (use_bin_type=True, the default since 1.0) produces for these actions: smallest int form,
// str8 for 32–255 byte strings, maps in insertion order. Floats are refused on purpose: every number in our actions is an integer or a string. ----
export function msgpack(v) {
  const out = []; const push = (...b) => { for (const x of b) out.push(x); }; const pushB = (b) => { for (const x of b) out.push(x); };
  const enc = (x) => {
    if (x === null || x === undefined) return push(0xc0);
    if (x === false) return push(0xc2);
    if (x === true) return push(0xc3);
    if (typeof x === 'number' || typeof x === 'bigint') {
      if (typeof x === 'number' && !Number.isSafeInteger(x)) throw new Error('msgpack: not a safe integer (floats are not used in actions): ' + x);
      const n = BigInt(x);
      if (n >= 0n) {
        if (n < 0x80n) return push(Number(n));
        if (n < 0x100n) return push(0xcc, Number(n));
        if (n < 0x10000n) return push(0xcd), pushB(be(n, 2));
        if (n < 0x100000000n) return push(0xce), pushB(be(n, 4));
        if (n < 1n << 64n) return push(0xcf), pushB(be(n, 8));
        throw new Error('msgpack: int too large');
      }
      if (n >= -32n) return push(Number(n + 256n));
      const tw = (k) => be((1n << BigInt(8 * k)) + n, k);
      if (n >= -128n) return push(0xd0), pushB(tw(1));
      if (n >= -32768n) return push(0xd1), pushB(tw(2));
      if (n >= -(1n << 31n)) return push(0xd2), pushB(tw(4));
      if (n >= -(1n << 63n)) return push(0xd3), pushB(tw(8));
      throw new Error('msgpack: int too small');
    }
    if (typeof x === 'string') {
      const b = te.encode(x), l = b.length;
      if (l < 32) push(0xa0 | l); else if (l < 0x100) push(0xd9, l); else if (l < 0x10000) push(0xda), pushB(be(l, 2)); else push(0xdb), pushB(be(l, 4));
      return pushB(b);
    }
    if (x instanceof Uint8Array) {
      const l = x.length; if (l < 0x100) push(0xc4, l); else if (l < 0x10000) push(0xc5), pushB(be(l, 2)); else push(0xc6), pushB(be(l, 4));
      return pushB(x);
    }
    if (Array.isArray(x)) {
      const l = x.length; if (l < 16) push(0x90 | l); else if (l < 0x10000) push(0xdc), pushB(be(l, 2)); else push(0xdd), pushB(be(l, 4));
      for (const y of x) enc(y); return;
    }
    if (typeof x === 'object') {
      const ks = Object.keys(x).filter((k) => x[k] !== undefined), l = ks.length;
      if (l < 16) push(0x80 | l); else if (l < 0x10000) push(0xde), pushB(be(l, 2)); else push(0xdf), pushB(be(l, 4));
      for (const k of ks) { enc(k); enc(x[k]); } return;
    }
    throw new Error('msgpack: unsupported ' + typeof x);
  };
  enc(v);
  return Uint8Array.from(out);
}

// ---- the L1 action hash (SDK action_hash) ----
export function actionHash(action, nonce, vault = null, expiresAfter = null) {
  const parts = [msgpack(action), be(nonce, 8)];
  if (vault == null) parts.push(Uint8Array.of(0)); else parts.push(Uint8Array.of(1), bytesOf(vault));
  if (expiresAfter != null) parts.push(Uint8Array.of(0), be(expiresAfter, 8));
  return keccak(cat(...parts));
}

// ---- EIP-712 for flat structs (string, bool, address, bytes32, uintN) — all that the two schemes need ----
const DOMAIN_TYPE = [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }];
const ZERO = '0x0000000000000000000000000000000000000000';
function encodeField(type, v) {
  if (type === 'string') return keccak(te.encode(String(v)));
  if (type === 'bytes') return keccak(v instanceof Uint8Array ? v : bytesOf(v));
  if (type === 'bool') return be(v ? 1 : 0, 32);
  if (type === 'address') { const b = bytesOf(v); if (b.length !== 20) throw new Error('bad address'); return cat(new Uint8Array(12), b); }
  if (type === 'bytes32') { const b = v instanceof Uint8Array ? v : bytesOf(v); if (b.length !== 32) throw new Error('bad bytes32'); return b; }
  if (/^uint\d+$/.test(type)) return be(BigInt(v), 32);
  throw new Error('EIP-712 type not supported here: ' + type);
}
const typeString = (name, fields) => `${name}(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`;
export function hashStruct(name, fields, msg) { return keccak(cat(keccak(te.encode(typeString(name, fields))), ...fields.map((f) => encodeField(f.type, msg[f.name])))); }
export function typedDigest(td) {
  const domFields = td.types.EIP712Domain || DOMAIN_TYPE;
  return keccak(cat(Uint8Array.of(0x19, 0x01), hashStruct('EIP712Domain', domFields, td.domain), hashStruct(td.primaryType, td.types[td.primaryType], td.message)));
}

// ---- keys ----
export function addressOf(priv) { const pub = secp256k1.getPublicKey(bytesOf(priv), false); return hexOf(keccak(pub.slice(1)).slice(12)); }
export function signDigest(priv, digest) {
  const sig = secp256k1.sign(digest, bytesOf(priv), { lowS: true });
  return { r: '0x' + sig.r.toString(16).padStart(64, '0'), s: '0x' + sig.s.toString(16).padStart(64, '0'), v: 27 + sig.recovery };
}
export function recoverAddress(digest, { r, s, v }) {
  const sig = new secp256k1.Signature(BigInt(r), BigInt(s)).addRecoveryBit(Number(v) - 27);
  const pub = sig.recoverPublicKey(digest).toRawBytes(false);
  return hexOf(keccak(pub.slice(1)).slice(12));
}
export function splitSig(hex) {   // a 65-byte wallet signature → {r, s, v}
  const b = bytesOf(hex); if (b.length !== 65) throw new Error('bad signature length');
  let v = b[64]; if (v < 27) v += 27;
  return { r: hexOf(b.slice(0, 32)), s: hexOf(b.slice(32, 64)), v };
}

// ---- L1 (agent) signing ----
export function l1TypedData(connectionId, mainnet = true) {
  return {
    domain: { chainId: 1337, name: 'Exchange', verifyingContract: ZERO, version: '1' },
    types: { Agent: [{ name: 'source', type: 'string' }, { name: 'connectionId', type: 'bytes32' }], EIP712Domain: DOMAIN_TYPE },
    primaryType: 'Agent',
    message: { source: mainnet ? 'a' : 'b', connectionId: hexOf(connectionId) },
  };
}
export function signL1(priv, action, nonce, { vault = null, expiresAfter = null, mainnet = true } = {}) {
  return signDigest(priv, typedDigest(l1TypedData(actionHash(action, nonce, vault, expiresAfter), mainnet)));
}
export function recoverL1(action, nonce, sig, { vault = null, expiresAfter = null, mainnet = true } = {}) {
  return recoverAddress(typedDigest(l1TypedData(actionHash(action, nonce, vault, expiresAfter), mainnet)), sig);
}

// ---- user-signed actions (SDK user_signed_payload / sign_agent) ----
export const APPROVE_AGENT_TYPES = [{ name: 'hyperliquidChain', type: 'string' }, { name: 'agentAddress', type: 'address' }, { name: 'agentName', type: 'string' }, { name: 'nonce', type: 'uint64' }];
export const USD_SEND_TYPES = [{ name: 'hyperliquidChain', type: 'string' }, { name: 'destination', type: 'string' }, { name: 'amount', type: 'string' }, { name: 'time', type: 'uint64' }];
export function userSignedTypedData(primaryType, fields, action) {
  return {
    domain: { name: 'HyperliquidSignTransaction', version: '1', chainId: parseInt(action.signatureChainId, 16), verifyingContract: ZERO },
    types: { [primaryType]: fields, EIP712Domain: DOMAIN_TYPE },
    primaryType,
    message: Object.fromEntries(fields.map((f) => [f.name, action[f.name]])),
  };
}
// the approveAgent action and what the wallet signs. signatureChainId = the wallet's current chain (wallets refuse a typed-data domain on another chain).
export function approveAgentAction({ agentAddress, agentName, nonce, signatureChainId, mainnet = true }) {
  return { type: 'approveAgent', signatureChainId, hyperliquidChain: mainnet ? 'Mainnet' : 'Testnet', agentAddress: String(agentAddress).toLowerCase(), agentName, nonce };
}
export const approveAgentTypedData = (action) => userSignedTypedData('HyperliquidTransaction:ApproveAgent', APPROVE_AGENT_TYPES, action);
// the JSON a wallet's eth_signTypedData_v4 takes (numbers as numbers; a uint64 nonce in ms is a safe integer)
export const typedDataJson = (td) => JSON.stringify(td);

// ---- asset ids, prices, sizes (docs: asset-ids, tick-and-lot-size) ----
// perp on the first dex: its index in meta.universe; HIP-3 "dex:COIN": 100000 + perp_dex_index × 10000 + index in that dex's meta
export function assetId(dexIndex, indexInMeta) { return dexIndex === 0 ? indexInMeta : 100000 + dexIndex * 10000 + indexInMeta; }
export const dexOf = (name) => (String(name).includes(':') ? String(name).split(':')[0] : '');
const trimZeros = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
// price: ≤ 5 significant figures and ≤ (6 − szDecimals) decimals (8 for spot); integers always allowed. Same as SDK _slippage_price + float_to_wire.
export function pxWire(px, szDecimals, spot = false) {
  if (!(px > 0)) throw new Error('bad price');
  const dec = Math.max(0, (spot ? 8 : 6) - szDecimals);
  let s = Number(Number(px).toPrecision(5));
  s = Number(s.toFixed(dec));
  return trimZeros(s.toFixed(dec));
}
// size: rounded down to szDecimals (a size string from integer units never carries float noise)
export function szWire(units, szDecimals) {
  const p = 10n ** BigInt(szDecimals), n = BigInt(units), i = n / p, f = (n % p).toString().padStart(szDecimals, '0');
  return trimZeros(szDecimals ? `${i}.${f}` : `${i}`);
}
// an order wire in the SDK's field order: a, b, p, s, r, t (, c). No builder.
export function orderWire({ asset, isBuy, px, sz, reduceOnly = false, tif = 'Ioc', cloid = null }) {
  const w = { a: asset, b: !!isBuy, p: String(px), s: String(sz), r: !!reduceOnly, t: { limit: { tif } } };
  if (cloid) w.c = cloid;
  return w;
}
export const orderAction = (wires, grouping = 'na') => ({ type: 'order', orders: wires, grouping });
export const leverageAction = (asset, leverage, isCross) => ({ type: 'updateLeverage', asset, isCross: !!isCross, leverage: Math.floor(leverage) });
