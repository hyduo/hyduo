"""Token utility: the tier of a wallet by the DOLLAR VALUE of its project-token balance on Elysium (chain id 99901, Kinetiq's chain on
HyperEVM; the token launches on Montra paired with native HYPE). Trading stays on Hyperliquid and Lighter: this file is the only place the
chain is read. Hold to get; no payments, no burns, nothing signed. Read-only. Three tiers: Free, Holder ($50), Whale ($200).

  value = balance x P_tier, P_tier = the average token price over the last 7 days (the mean of hourly average prices). While there is less
  than 7 days of history: the average over what exists; while there is less than 24 h: min(that average, the latest sample), so a single
  buy right after the launch cannot lift every holder's tier. No fresh sample (FT_PRICE_MAX_AGE_S) -> no price -> everyone is Free.

  TOKEN_CA              the token on Elysium (unset until the launch; while unset the chain is never read)
  FT_TIER_HOLDER_USD    50      FT_TIER_WHALE_USD   200
  FT_GATE_BEFORE_CA     "open" (default): without TOKEN_CA everyone gets every feature; "free": everyone is Free
  FT_GATE_MODE          "on" (default): with TOKEN_CA the tiers apply; "open": the CA is shown (/api/token) but every feature stays open to
                        everyone, exactly as before the CA. Price samples keep running, balances are not read.
  FT_DELAY_CRYPTO_S     300     FT_DELAY_RWA_S      1800      how late Free sees an alert (crypto / stocks, commodities, FX)
  price source:
  FT_PRICE_USD          a fixed price (manual; wins when set)
  otherwise the token's Uniswap v4 pool on Montra, paired with native HYPE (currency0 = 0x0…0, so the token is always currency1):
  FT_POOL_ID            the pool id (bytes32). Unset: read once from the token itself (Montra's LaunchToken.poolId()) and kept in meta
  FT_STATEVIEW          optional: a Uniswap v4 StateView; getSlot0(poolId). Unset: PoolManager.extsload(slot of pools[poolId]) — the very
                        read StateView makes (StateLibrary, POOLS_SLOT 6), so no StateView address is needed
  FT_POOL_MANAGER       PoolManager (default Montra's, from api.montramarkets.xyz/api/config, 27.11)
  FT_POOL_HOOK          Montra's LaunchHook (default from /api/config): the pool key is checked once (hook.poolKey: currency0 = HYPE,
                        currency1 = TOKEN_CA); a pool that does not match gives no price (everyone Free) and a log line
  HYPE in dollars comes from Hyperliquid's HYPE mark, which the engine already reads (see _hype_usd).
  FT_RPC                Elysium RPC for reads (default: Montra's, rpc.montramarkets.xyz)
Balances: Multicall3 aggregate3 in one eth_call for any number of wallets, cached CACHE_S. A failed read is cached too (FAIL_S): no wallet
is retried on every request while the node answers 429; the last good balance keeps counting for STALE_OK_S.
The engine never reads the chain: a "tiers" thread refreshes every active account in one call (refresh_loop), and watch.step only reads
the cache (viewer(..., cached=True)). The site's /api/me* read through the same cache."""
from __future__ import annotations

import json
import logging
import math
import os
import re
import threading
import time
import urllib.error
import urllib.request
from decimal import Decimal

import store

log = logging.getLogger("hyduo")
MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11"
SEL_AGGREGATE3 = "82ad56cb"
SEL_BALANCE_OF = "70a08231"
SEL_DECIMALS = "313ce567"
POOL_MANAGER = "0xe2e105d3f7209a9da11f83ccf3e7398a753823f1"   # Uniswap v4 PoolManager on Elysium (Montra /api/config, 27.11)
LAUNCH_HOOK = "0x6b1216a40b65c83e9c9e18a562c446697b8cf8ec"    # Montra LaunchHook, the only hook (Montra /api/config, 27.11)
SEL_POOL_ID = "3e0dc34e"              # LaunchToken.poolId() -> bytes32
SEL_POOL_KEY = "ca266dfe"             # LaunchHook.poolKey(bytes32) -> (currency0, currency1, fee, tickSpacing, hooks)
SEL_EXTSLOAD = "1e2eaeaf"             # PoolManager.extsload(bytes32) -> bytes32
SEL_GET_SLOT0 = "c815641c"            # StateView.getSlot0(bytes32)
POOLS_SLOT = 6                        # v4 StateLibrary.POOLS_SLOT: pools[poolId] lives at keccak256(poolId . 6), slot0 is its first word
PROBE_FROM = "0x00000000000000000000000000000000000beef1"
CACHE_S = 60
FAIL_S = 60                           # a failed balance read is not retried for this long
STALE_OK_S = 900                      # a last good balance still counts this long while the node fails
SAMPLE_S = 300
TIERS = ("free", "holder", "whale")
_ADDR = re.compile(r"^0x[0-9a-fA-F]{40}$")
_lock = threading.Lock()
_bal: dict[tuple[str, str], tuple[float, int]] = {}
_bal_fail: dict[tuple[str, str], float] = {}
STATS = {"rpc_err": 0, "last_err": None, "refreshed_at": 0.0, "accounts": 0}
_dec: dict[str, int] = {}


def _num(name: str, d: float) -> float:
    try:
        return float((os.environ.get(name) or "").strip() or d)
    except ValueError:
        return d


def conf() -> dict:
    ca = (os.environ.get("TOKEN_CA") or "").strip()
    return {"ca": ca.lower() if _ADDR.match(ca) else None,
            "holder_usd": _num("FT_TIER_HOLDER_USD", 50), "whale_usd": _num("FT_TIER_WHALE_USD", 200),
            "before_ca": "free" if (os.environ.get("FT_GATE_BEFORE_CA") or "").strip().lower() == "free" else "open",
            "mode": "open" if (os.environ.get("FT_GATE_MODE") or "").strip().lower() == "open" else "on",
            "delay_crypto_s": int(_num("FT_DELAY_CRYPTO_S", 300)), "delay_rwa_s": int(_num("FT_DELAY_RWA_S", 1800)),
            "price_max_age_s": int(_num("FT_PRICE_MAX_AGE_S", 1800)), "window_h": _num("FT_PRICE_WINDOW_H", 168),
            "rpc": (os.environ.get("FT_RPC") or "https://rpc.montramarkets.xyz").strip()}


# ---- JSON-RPC ----------------------------------------------------------------------------------------------------------------------------
def rpc(method: str, params: list, url: str | None = None, fast: bool = False):
    """fast: one try, 5 s timeout (balances for the site and the tiers thread); otherwise two retries on 429 (the price sampler)."""
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(url or conf()["rpc"], body, {"content-type": "application/json", "user-agent": "hyduo/0.1"})
    for wait in ((None,) if fast else (2, 5, None)):   # the node answers 429 in bursts: two retries, then give up
        try:
            with urllib.request.urlopen(req, timeout=5 if fast else 15) as r:
                doc = json.load(r)
            break
        except urllib.error.HTTPError as e:
            if e.code != 429 or wait is None:
                raise
            time.sleep(wait)
    if not isinstance(doc, dict) or "error" in doc:
        raise OSError(f"{method}: {doc.get('error') if isinstance(doc, dict) else 'bad answer'}")
    return doc.get("result")


# ---- ABI, by hand: aggregate3((address target, bool allowFailure, bytes callData)[]) -> (bool success, bytes returnData)[] -------------
def _w(n: int) -> str:
    return format(n, "064x")


def _enc_aggregate3(calls: list[tuple[str, str]]) -> str:
    n = len(calls)
    tuples = []
    for target, data in calls:
        b = bytes.fromhex(data)
        pad = (32 - len(b) % 32) % 32
        tuples.append(_w(int(target, 16)) + _w(1) + _w(0x60) + _w(len(b)) + (b + b"\0" * pad).hex())
    offs, at = [], 32 * n
    for t in tuples:
        offs.append(_w(at))
        at += len(t) // 2
    return "0x" + SEL_AGGREGATE3 + _w(0x20) + _w(n) + "".join(offs) + "".join(tuples)


def _dec_aggregate3(hexdata: str) -> list[tuple[bool, bytes]]:
    b = bytes.fromhex(hexdata[2:] if hexdata.startswith("0x") else hexdata)
    word = lambda o: int.from_bytes(b[o:o + 32], "big")
    arr = word(0)
    n = word(arr)
    base = arr + 32
    out = []
    for i in range(n):
        t = base + word(base + 32 * i)
        d = t + word(t + 32)
        out.append((word(t) != 0, b[d + 32:d + 32 + word(d)]))
    return out


def balances(wallets: list[str], ca: str | None = None, cached: bool = False, force: bool = False) -> dict[str, int]:
    """{wallet_lower: raw balance}; one Multicall3 call (per 200) for the wallets not in the cache. Never raises: a failed read is
    remembered for FAIL_S (no retry storm), and a balance read within STALE_OK_S still answers meanwhile. cached=True: no network at all.
    force=True: re-read every wallet whose entry is older than CACHE_S / 2 (the tiers thread, so requests always hit a warm cache)."""
    ca = (ca or conf()["ca"] or "").lower()
    if not _ADDR.match(ca):
        return {}
    now = time.time()
    ws = sorted({w.lower() for w in wallets if _ADDR.match(w)})
    out, need = {}, []
    fresh_s = CACHE_S / 2 if force else CACHE_S
    with _lock:
        for w in ws:
            hit = _bal.get((ca, w))
            if hit and now - hit[0] < fresh_s:
                out[w] = hit[1]
                continue
            if hit and now - hit[0] < STALE_OK_S:
                out[w] = hit[1]                       # stale but usable; refreshed below unless a recent failure says wait
            if not cached and now - _bal_fail.get((ca, w), 0) >= FAIL_S:
                need.append(w)
    for i in range(0, len(need), 200):
        chunk = need[i:i + 200]
        calls = [(ca, SEL_BALANCE_OF + _w(int(w, 16))) for w in chunk]
        if ca not in _dec:
            calls.append((ca, SEL_DECIMALS))
        try:
            res = _dec_aggregate3(rpc("eth_call", [{"to": MULTICALL3, "data": _enc_aggregate3(calls)}, "latest"], fast=True))
        except Exception as e:
            STATS["rpc_err"] += 1
            STATS["last_err"] = f"{time.strftime('%H:%M:%S')} balances {type(e).__name__}"
            with _lock:
                for w in chunk:
                    _bal_fail[(ca, w)] = now
            continue
        if ca not in _dec and res and res[-1][0] and len(res[-1][1]) >= 32:
            _dec[ca] = int.from_bytes(res[-1][1][:32], "big")
        with _lock:
            for w, (ok, data) in zip(chunk, res):
                if ok and len(data) >= 32:
                    v = int.from_bytes(data[:32], "big")
                    _bal[(ca, w)] = (now, v)
                    _bal_fail.pop((ca, w), None)
                    out[w] = v
                else:
                    _bal_fail[(ca, w)] = now
    if len(_bal) > 20000:                             # bounded: drop the oldest entries
        with _lock:
            for k, _ in sorted(_bal.items(), key=lambda kv: kv[1][0])[:len(_bal) - 15000]:
                _bal.pop(k, None)
            for k in [k for k, t in _bal_fail.items() if now - t > FAIL_S]:
                _bal_fail.pop(k, None)
    return out


def decimals(ca: str | None = None) -> int | None:
    return _dec.get((ca or conf()["ca"] or "").lower())


# ---- price: the token's Uniswap v4 pool on Montra, paired with native HYPE -------------------------------------------------------------
def _keccak256(data: bytes) -> bytes:
    """Keccak-256 (the Ethereum one, not NIST SHA3): only for the pool's storage slot. Plain Python, no dependency."""
    rc = [0x0000000000000001, 0x0000000000008082, 0x800000000000808A, 0x8000000080008000, 0x000000000000808B, 0x0000000080000001,
          0x8000000080008081, 0x8000000000008009, 0x000000000000008A, 0x0000000000000088, 0x0000000080008009, 0x000000008000000A,
          0x000000008000808B, 0x800000000000008B, 0x8000000000008089, 0x8000000000008003, 0x8000000000008002, 0x8000000000000080,
          0x000000000000800A, 0x800000008000000A, 0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008]
    rot = [[0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14]]
    m = (1 << 64) - 1
    rate = 136
    msg = bytearray(data) + b"\x01"
    msg += b"\0" * ((-len(msg)) % rate)
    msg[-1] |= 0x80
    st = [[0] * 5 for _ in range(5)]
    for off in range(0, len(msg), rate):
        for i in range(rate // 8):
            st[i % 5][i // 5] ^= int.from_bytes(msg[off + 8 * i:off + 8 * i + 8], "little")
        for r in range(24):
            c = [st[x][0] ^ st[x][1] ^ st[x][2] ^ st[x][3] ^ st[x][4] for x in range(5)]
            d = [c[(x - 1) % 5] ^ (((c[(x + 1) % 5] << 1) | (c[(x + 1) % 5] >> 63)) & m) for x in range(5)]
            st = [[st[x][y] ^ d[x] for y in range(5)] for x in range(5)]
            b = [[0] * 5 for _ in range(5)]
            for x in range(5):
                for y in range(5):
                    n = rot[x][y]
                    b[y][(2 * x + 3 * y) % 5] = ((st[x][y] << n) | (st[x][y] >> (64 - n))) & m if n else st[x][y]
            st = [[b[x][y] ^ ((~b[(x + 1) % 5][y]) & b[(x + 2) % 5][y]) for y in range(5)] for x in range(5)]
            st[0][0] ^= rc[r]
    return b"".join(st[i % 5][i // 5].to_bytes(8, "little") for i in range(4))


def _word(hexdata: str, i: int) -> int:
    h = hexdata[2:] if hexdata.startswith("0x") else hexdata
    return int(h[64 * i:64 * i + 64] or "0", 16)


def pool_id(ca: str) -> str | None:
    """FT_POOL_ID, or the token's own poolId() read once and kept in meta (a Montra pool id never changes). Then the pool key is checked
    once against Montra's hook: currency0 = native HYPE (0x0…0), currency1 = the token. A pool that does not match -> None (no price)."""
    pid = (os.environ.get("FT_POOL_ID") or "").strip().lower()
    k = "pool:" + ca
    if not pid:
        pid = store.meta_get(k + ":id") or ""
        if not pid:
            raw = rpc("eth_call", [{"to": ca, "data": "0x" + SEL_POOL_ID}, "latest"])
            if not raw or len(raw) < 66 or int(raw[2:66], 16) == 0:
                return None
            pid = "0x" + raw[2:66].lower()
            store.meta_set(k + ":id", pid)
    if not re.fullmatch(r"0x[0-9a-f]{64}", pid):
        return None
    ok = store.meta_get(k + ":ok:" + pid)
    if ok is None:
        hook = (os.environ.get("FT_POOL_HOOK") or LAUNCH_HOOK).strip()
        key = rpc("eth_call", [{"to": hook, "data": "0x" + SEL_POOL_KEY + pid[2:]}, "latest"]) or "0x"
        c0, c1 = _word(key, 0), _word(key, 1)
        ok = "1" if c0 == 0 and c1 == int(ca, 16) else "0"
        if ok == "0":
            log.warning("token pool %s: key is not (HYPE, TOKEN_CA) on hook %s (c0=%x c1=%x): no price", pid, hook, c0, c1)
        store.meta_set(k + ":ok:" + pid, ok)
    return pid if ok == "1" else None


def v4_price(hype_usd: float) -> float | None:
    """Token in dollars = HYPE per token (from the pool's sqrtPriceX96; token = currency1, so HYPE per token = 2^192 / sqrtP^2, both 18
    decimals unless the token says otherwise) x HYPE in dollars."""
    ca = conf()["ca"]
    if not ca or hype_usd <= 0:
        return None
    pid = pool_id(ca)
    if not pid:
        return None
    sv = (os.environ.get("FT_STATEVIEW") or "").strip()
    if sv:
        raw = rpc("eth_call", [{"to": sv, "data": "0x" + SEL_GET_SLOT0 + pid[2:]}, "latest"])
    else:
        slot = "0x" + _keccak256(bytes.fromhex(pid[2:]) + POOLS_SLOT.to_bytes(32, "big")).hex()
        pm = (os.environ.get("FT_POOL_MANAGER") or POOL_MANAGER).strip()
        raw = rpc("eth_call", [{"to": pm, "data": "0x" + SEL_EXTSLOAD + slot[2:]}, "latest"])
    sqrtp = _word(raw or "0x", 0) & ((1 << 160) - 1)
    if sqrtp <= 0:
        return None
    tok_per_hype = Decimal(sqrtp) ** 2 / Decimal(2) ** 192          # currency1 per currency0, raw units
    dec = decimals() or 18
    hype_per_tok = (1 / tok_per_hype) * Decimal(10) ** (dec - 18)
    return float(hype_per_tok) * hype_usd


def spot_price(hype_usd: float) -> tuple[float | None, str]:
    fixed = _num("FT_PRICE_USD", 0)
    if fixed > 0:
        return fixed, "manual"
    p = v4_price(hype_usd)
    if p:
        return p, "v4"
    return None, "none"


def sample(hype_usd: float) -> float | None:
    """One price sample (every SAMPLE_S from the engine)."""
    if not conf()["ca"]:
        return None
    if not decimals():
        balances([PROBE_FROM])                          # reads decimals() with it
    p, src = spot_price(hype_usd)
    if p and p > 0 and math.isfinite(p):
        store.db().execute("INSERT OR REPLACE INTO price_samples (ts, price) VALUES (?, ?)", (int(time.time()), p))
        store.meta_set("price:source", src)
    return p


def p_tier(now: float | None = None) -> float | None:
    """The tier price: the mean of hourly average prices over the window (7 days); less than 24 h of samples -> min(mean, latest)."""
    c = conf()
    tn = int(now or time.time())
    rows = store.db().execute("SELECT ts, price FROM price_samples WHERE ts > ? ORDER BY ts", (tn - int(c["window_h"] * 3600),)).fetchall()
    if not rows or tn - rows[-1]["ts"] > c["price_max_age_s"]:
        return None
    hourly: dict[int, list[float]] = {}
    for r in rows:
        hourly.setdefault(r["ts"] // 3600, []).append(r["price"])
    mean = sum(sum(v) / len(v) for v in hourly.values()) / len(hourly)
    return min(mean, rows[-1]["price"]) if tn - rows[0]["ts"] < 24 * 3600 else mean


def price_info(now: float | None = None) -> dict:
    tn = int(now or time.time())
    r = store.db().execute("SELECT MIN(ts) AS a, MAX(ts) AS b, COUNT(*) AS n FROM price_samples WHERE ts > ?", (tn - int(conf()["window_h"] * 3600),)).fetchone()
    return {"p_tier": p_tier(tn), "since": r["a"], "latest": r["b"], "samples": r["n"], "source": store.meta_get("price:source")}


# ---- tiers -------------------------------------------------------------------------------------------------------------------------------
def need_raw(usd: float, price: float, dec: int) -> int:
    """Tokens (raw) worth `usd` at `price`, rounded up: compared on integers."""
    return math.ceil(Decimal(str(usd)) / Decimal(str(price)) * Decimal(10) ** dec)


def tier_of_raw(raw: int, dec: int, price: float | None, c: dict) -> str:
    if not price or price <= 0:
        return "free"
    if c["whale_usd"] > 0 and raw >= need_raw(c["whale_usd"], price, dec):
        return "whale"
    if c["holder_usd"] > 0 and raw >= need_raw(c["holder_usd"], price, dec):
        return "holder"
    return "free"


def gate(c: dict | None = None) -> str:
    """The one gate state every check reads: no CA -> FT_GATE_BEFORE_CA (open | free); CA + FT_GATE_MODE=open -> open; CA -> on."""
    c = c or conf()
    if not c["ca"]:
        return c["before_ca"]
    return "open" if c["mode"] == "open" else "on"


def viewer(wallet: str | None, cached: bool = False, price: float | None = None, _vals: dict | None = None) -> dict:
    """What a visitor gets: {tier, gate: open|on|free, balance_raw, value_usd, price, next: {tier, need_raw} | None}.
    gate open = every feature is open, reported as tier "whale": no token yet and FT_GATE_BEFORE_CA=open, or the token is set and
    FT_GATE_MODE=open (no balance is read then). cached=True never touches the network (the engine thread). A balance that cannot be read
    counts as Free ("balance unavailable")."""
    c = conf()
    g = gate(c)
    if g != "on":
        return {"tier": "whale" if g == "open" else "free", "gate": g, "balance_raw": None, "next": None}
    if not wallet or not _ADDR.match(wallet):
        return {"tier": "free", "gate": "on", "balance_raw": None, "next": None}
    raw = (_vals if _vals is not None else balances([wallet], cached=cached)).get(wallet.lower())
    dec, price = decimals(), (price if price is not None else p_tier())
    if raw is None or dec is None:
        return {"tier": "free", "gate": "on", "balance_raw": None, "next": None, "error": "balance unavailable"}
    if not price:
        return {"tier": "free", "gate": "on", "balance_raw": str(raw), "next": None, "error": "price unavailable"}
    t = tier_of_raw(raw, dec, price, c)
    nxt = None
    for name in ("holder", "whale"):
        if TIERS.index(name) > TIERS.index(t) and c[name + "_usd"] > 0:
            nxt = {"tier": name, "need_raw": str(max(need_raw(c[name + "_usd"], price, dec) - raw, 0))}
            break
    return {"tier": t, "gate": "on", "balance_raw": str(raw), "decimals": dec, "price": price,
            "value_usd": float(Decimal(raw) / Decimal(10) ** dec * Decimal(str(price))), "next": nxt}


def viewers(wallets: list[str], cached: bool = True) -> dict[str, dict]:
    """viewer() for many wallets with one balance pass and one price read (watch.step: cached=True, no network)."""
    if gate() != "on":
        v = viewer(None)
        return {w: v for w in wallets}
    vals, price = balances(wallets, cached=cached), p_tier()
    return {w: viewer(w, price=price, _vals=vals) for w in wallets}


def refresh_loop(accounts_fn, every_s: float = 30.0):
    """The "tiers" thread: one Multicall3 read of every active account, so watch.step and /api/me* find a warm cache."""
    while True:
        try:
            if gate() == "on":
                accts = accounts_fn()
                balances(accts, force=True)
                STATS.update(refreshed_at=time.time(), accounts=len(accts))
        except Exception as e:
            log.warning("tiers refresh: %r", e)
        time.sleep(every_s)


def delay_s(tier: str, cls: str) -> int:
    if tier in ("holder", "whale"):
        return 0
    c = conf()
    return c["delay_crypto_s"] if cls == "crypto" else c["delay_rwa_s"]


def public() -> dict:
    c = conf()
    return {"ca": c["ca"], "gate": gate(c), "tiers_usd": {"holder": c["holder_usd"], "whale": c["whale_usd"]},
            "price": price_info() if c["ca"] else None, "delay_s": {"crypto": c["delay_crypto_s"], "rwa": c["delay_rwa_s"]}}


def _hype_usd(mark_fn) -> float | None:
    """HYPE in dollars: Hyperliquid's HYPE mark from the engine's last good read of the main dex. engine.py is kept byte-for-byte as in
    the original and hands this thread its ETH-mark method (Engine.eth_usd); that method's owner holds the same read, so HYPE is taken from
    there under the same freshness rule (mark_fn() is None when the main-dex read is older than STALE_S)."""
    eng = getattr(mark_fn, "__self__", None)
    if eng is None or mark_fn() is None:
        return None
    return next((m["px"] for m in getattr(eng, "_hl", {}).get("", []) if m.get("name") == "HYPE"), None)


def run_sampler(eth_usd_fn):
    """Engine thread: one price sample every SAMPLE_S while TOKEN_CA is set (without it nothing is read)."""
    while True:
        try:
            if conf()["ca"]:
                hu = _hype_usd(eth_usd_fn) or 0.0
                if hu > 0:
                    sample(hu)
        except Exception as e:
            log.warning("price sample: %r", e)
        time.sleep(SAMPLE_S)
