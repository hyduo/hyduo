"""Public, keyless reads of Hyperliquid and Lighter (mainnet). Every rate leaves this module as PERCENT PER HOUR, positive = longs pay shorts.

Hyperliquid (checked 12.11 against docs and the API):
  POST https://api.hyperliquid.xyz/info
    {"type": "perpDexs"}                          -> [null, {name, fullName, ...}, ...]  the HIP-3 builder dexes
    {"type": "metaAndAssetCtxs"[, "dex": NAME]}   -> [meta, ctxs]; ctx.funding is a FRACTION PER HOUR (paid every hour, cap 0.5 %/h, the same
                                                     on every dex), so % per hour = funding x 100. HIP-3 names are "dex:BASE".
    {"type": "fundingHistory", "coin", "startTime"} -> [{coin, fundingRate, premium, time}] settled hourly rates (fraction per hour)
  Taker fee (docs «Fees», base tier 0, no staking): 0.045 %. HIP-3: x (scale + 1) when deployerFeeScale < 1, else x (scale x 2);
  growth mode x 0.1 (the docs' feeRates() function). Both fields sit on each universe entry of a HIP-3 dex.

Lighter mainnet (checked 12.11):
  WSS wss://mainnet.zklighter.elliot.ai/stream, channel market_stats/all: current_funding_rate = the estimate for this hour, PERCENT PER HOUR
       (positive = longs pay), funding_rate = the last settled one; also index/mark price, open_interest_usd, daily_quote_token_volume.
       Funding is paid at each hour mark. Same number as REST /api/v1/funding-rates "lighter" x 100 / 8 (that endpoint normalises to 8 h).
  REST /api/v1/orderBookDetails?filter=perp       status, is_frozen, funding_premium_multiplier (100 crypto, 50 RWA, 1 pre-IPO), taker_fee
  REST /api/v1/fundings?market_id&resolution=1h&start_timestamp&end_timestamp&count_back
       -> [{timestamp (s), rate (|%| per hour), direction: "long" = longs paid, "short" = shorts paid}]
  Taker fee: Standard account (the default) 0 maker / 0 taker on regular perp orders (docs «Trading Fees»)."""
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

HL_URL = "https://api.hyperliquid.xyz/info"
LT_REST = "https://mainnet.zklighter.elliot.ai/api/v1"
LT_WSS = "wss://mainnet.zklighter.elliot.ai/stream"
TIMEOUT = 12
MAX_BYTES = 8 * 1024 * 1024
MAX_ABS_PCT = 5.0                     # 5 %/h is 10x either venue's cap: anything larger is not a funding rate
HL_TAKER_PCT = 0.045
LT_TAKER_PCT = 0.0
UA = {"user-agent": "hyduo/0.1 (+public funding reader)", "content-type": "application/json"}
_NAME = re.compile(r"^[A-Za-z0-9]{1,24}$")
_DEX = re.compile(r"^[a-z0-9]{1,16}$")
log = logging.getLogger("hyduo")


def _f(x):
    try:
        v = float(x)
        return v if math.isfinite(v) else None
    except (TypeError, ValueError):
        return None


class RateLimited(OSError):
    """The venue answered 429 recently: skip it instead of waiting."""


class Limiter:
    """At most `per_min` calls a minute, evenly spaced; a 429 blocks the venue for `block_s`."""
    def __init__(self, per_min: float, block_s: float = 60.0):
        self.gap = 60.0 / per_min
        self.block_s = block_s
        self.next = 0.0
        self.blocked_until = 0.0
        self.lock = threading.Lock()

    def blocked(self) -> float:
        """Seconds left of a 429 block (0 = not blocked)."""
        return max(0.0, self.blocked_until - time.time())

    def wait(self, through_block: bool = False):
        """Space the call. A 429-blocked venue raises RateLimited at once (the engine cycle skips that venue this cycle);
        only the history thread passes through_block=True and sleeps the block out."""
        with self.lock:
            now = time.time()
            if self.blocked_until > now and not through_block:
                raise RateLimited(f"rate limited for {self.blocked_until - now:.0f} s more")
            t = max(self.next, now, self.blocked_until)
            self.next = t + self.gap
        if t > now:
            time.sleep(t - now)

    def block(self, retry_after: float | None = None):
        """Block for block_s, or longer when the venue asked for it (Retry-After, capped at BLOCK_MAX_S)."""
        s = self.block_s if retry_after is None else max(self.block_s, min(float(retry_after), BLOCK_MAX_S))
        with self.lock:
            self.blocked_until = max(self.blocked_until, time.time() + s)


BLOCK_MAX_S = 600.0


def retry_after_s(headers) -> float | None:
    """Retry-After in seconds (the number form; an HTTP date counts as none)."""
    try:
        v = float((headers or {}).get("Retry-After") or "")
        return v if math.isfinite(v) and v > 0 else None
    except (TypeError, ValueError):
        return None


# Hyperliquid's limit is per IP across every dex (docs «Rate limits»), so a 429 on a HIP-3 dex blocks the main dex too: that is the
# venue's rule, not ours. The main dex is read first in every cycle.
HL_LIMIT = Limiter(50)               # weight 20 each -> <= 1000 of HL's 1200 a minute per IP
LT_LIMIT = Limiter(30)               # well under Lighter's standard per-IP REST limit


def _http(url: str, body: dict | None, limiter: Limiter, through_block: bool = False, timeout: float = TIMEOUT):
    limiter.wait(through_block)
    req = urllib.request.Request(url, json.dumps(body).encode() if body is not None else None, UA)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as e:
        if e.code == 429:
            limiter.block(retry_after_s(e.headers))
        raise
    if len(raw) > MAX_BYTES:
        raise ValueError("answer too large")
    return json.loads(raw)


def hl_post(body: dict, through_block: bool = False):
    return _http(HL_URL, body, HL_LIMIT, through_block)


def lt_get(path: str, through_block: bool = False):
    return _http(LT_REST + path, None, LT_LIMIT, through_block)


# ---- Hyperliquid -----------------------------------------------------------------------------------------------------------------------

# HIP-3 dexes. Every dex in perpDexs is a candidate, none is trusted by name: the engine reads a dex every cycle only while at least one of
# its markets passes the check (hl_markets below: listed, not halted, a funding rate and a mark price; then pairs.build: a Lighter twin by
# the same base or an ALIAS, inside the price guard). Dexes that fail it are probed again every DEX_PROBE_S (engine.Engine._qualify).
# 30.11.2026: perpDexs = xyz, flx, vntl, hyna, km, abcd, cash, para, mkts, io; pass = xyz, io, para (the rest: every market delisted, or
# mkts:BVIV with no Lighter twin).
# FT_HL_DEXES is an optional override: unset / "" / "all" = every dex (the default); "xyz,io" = only these; "-flx,-cash" = every dex but
# these; "none" = the main dex only. The main dex ("") is always read.
_dex_skipped: set[str] = set()


def hl_dex_filter() -> tuple[str, set[str]]:
    """(mode, names) from FT_HL_DEXES: ("all", {}), ("allow", {...}), ("deny", {...}) or ("none", {})."""
    xs = [x.strip().lower() for x in os.environ.get("FT_HL_DEXES", "").split(",") if x.strip()]
    if not xs or xs == ["all"]:
        return "all", set()
    if xs == ["none"]:
        return "none", set()
    allow = {x for x in xs if not x.startswith("-")}
    return ("allow", allow) if allow else ("deny", {x[1:] for x in xs})


def hl_dex_allowed(name: str) -> bool:
    mode, xs = hl_dex_filter()
    return mode == "all" or (mode == "allow" and name in xs) or (mode == "deny" and name not in xs)


def hl_dexes() -> dict:
    """{"": "Hyperliquid", "xyz": "XYZ", ...}: the main dex and every HIP-3 dex in perpDexs that FT_HL_DEXES lets through, by its
    published full name. Whether a dex is READ each cycle is the engine's check, not this list."""
    out = {"": "Hyperliquid"}
    for d in (hl_post({"type": "perpDexs"}) or [])[1:]:
        if isinstance(d, dict) and _DEX.match(str(d.get("name", ""))):
            if not hl_dex_allowed(d["name"]):
                if d["name"] not in _dex_skipped:
                    _dex_skipped.add(d["name"])
                    log.warning("hl perpDexs: dex %r is excluded by FT_HL_DEXES", d["name"])
                continue
            full = re.sub(r"[^A-Za-z0-9 .&'()-]", "", str(d.get("fullName") or d["name"]))[:40] or d["name"]
            out[d["name"]] = full
    return out


# HIP-3 dexes that passed the check on their last probe (engine.Engine._qualify): the dexes a wallet's positions are read on.
HL_LIVE: set[str] = set()


def hl_taker_pct(u: dict, dex: str) -> float:
    if not dex:
        return HL_TAKER_PCT
    s = _f(u.get("deployerFeeScale")) or 0.0
    scale = s + 1 if s < 1 else s * 2
    growth = 0.1 if str(u.get("growthMode", "")).lower() in ("enabled", "true") or u.get("growthMode") is True else 1.0
    return HL_TAKER_PCT * scale * growth


def hl_markets(dex: str, venue: str) -> list[dict]:
    meta, ctxs = hl_post({"type": "metaAndAssetCtxs", **({"dex": dex} if dex else {})})
    out = []
    delisted: set[str] = set()
    for u, c in zip(meta.get("universe", []), ctxs):
        name = str(u.get("name", ""))
        base = name.split(":", 1)[1] if dex and name.startswith(dex + ":") else name
        if u.get("isDelisted"):                      # u1-guard: remembered for the settle guard (settle.py), still never a market
            delisted.add(name)
            continue
        if not _NAME.match(base):
            continue
        if dex and "midPx" in c and "impactPxs" in c and c["midPx"] is None and c["impactPxs"] is None:
            continue                                 # HIP-3 haltTrading: the venue says there is no book (every delisted market reads so too)
        fr, px = _f(c.get("funding")), _f(c.get("markPx"))
        if fr is None or not px or px <= 0:
            continue
        pct = fr * 100
        if abs(pct) > MAX_ABS_PCT:
            continue
        oi = (_f(c.get("openInterest")) or 0) * px
        out.append({"venue": "hl", "dex": dex, "dex_name": venue, "name": name, "base": base, "f": pct, "px": px, "oi": oi,
                    "vol": _f(c.get("dayNtlVlm")) or 0.0, "taker": hl_taker_pct(u, dex), "maxlev": int(u.get("maxLeverage") or 0),
                    "growth": hl_taker_pct(u, dex) < HL_TAKER_PCT * 0.5 if dex else False})
    HL_DELISTED[dex] = delisted                     # this dex's universe[].isDelisted names, from the same read (no extra call)
    return out


# u1-guard (29.11): universe[].isDelisted (bool, optional; HL docs «Info endpoint / Perpetuals», real answer 29.11: xyz:URANIUM, xyz:DXY, ...)
# per dex, as of that dex's last good metaAndAssetCtxs read. HL keeps a delisted market in its universe; HIP-3 haltTrading settles at mark.
HL_DELISTED: dict[str, set] = {}


def hl_delisted() -> set:
    return set().union(*HL_DELISTED.values()) if HL_DELISTED else set()


def hl_history(coin: str, start_ms: int) -> list[tuple[int, float]]:
    """Settled hourly rates since start_ms: [(hour_ts_s, %/h)]."""
    rows = hl_post({"type": "fundingHistory", "coin": coin, "startTime": int(start_ms)}, through_block=True) or []
    out = []
    for r in rows:
        v, t = _f(r.get("fundingRate")), _f(r.get("time"))
        if v is None or t is None:
            continue
        out.append((int(round(t / 1000 / 3600)) * 3600, v * 100))
    return out


# ---- Lighter ---------------------------------------------------------------------------------------------------------------------------

def lt_details() -> dict:
    """{SYMBOL: {id, active, status, ro, end_ts, mult, taker, px, oi, vol}} from orderBookDetails (perps only)."""
    d = lt_get("/orderBookDetails?filter=perp")
    out = {}
    for o in d.get("order_book_details") or []:
        sym = str(o.get("symbol", ""))
        if not _NAME.match(sym) or o.get("market_type", "perp") != "perp":
            continue
        if sym in out and out[sym]["active"] and o.get("status") != "active":
            continue                                 # u1-guard: one symbol twice (ASELS 29.11: active 10635 + inactive 8286), the active one wins
        mc = o.get("market_config") if isinstance(o.get("market_config"), dict) else {}
        out[sym] = {"id": int(o["market_id"]), "active": o.get("status") == "active" and not o.get("is_frozen"),
                    # u1-guard: the delisting / settlement state (OpenAPI docs.lighter.xyz/api/orders/orderbookdetails.md, checked 29.11):
                    # status inactive|active|in-settlement|waiting-for-settlement|settled; end_timestamp Unix ms (0 = none);
                    # market_config.force_reduce_only (true on OURA 29.11, a day before its announced delisting)
                    "status": str(o.get("status") or ""), "ro": bool(mc.get("force_reduce_only")),
                    "end_ts": (e / 1000 if (e := _f(o.get("end_timestamp"))) and e > 0 else None),
                    "mult": int(o.get("funding_premium_multiplier") or 100), "px": _f(o.get("mark_price")),
                    "oi": _f(o.get("open_interest_usd")) or 0.0, "vol": _f(o.get("daily_quote_token_volume")) or 0.0,
                    "maxlev": round(10000 / imf) if (imf := _f(o.get("min_initial_margin_fraction"))) else 0}
    return out


def lt_stats_ws(expect: int, timeout: float = 12.0) -> dict:
    """One short WS connection: {SYMBOL: {f, px, oi, vol, settled}} for every market Lighter streams."""
    from websockets.sync.client import connect
    out: dict = {}
    t_end = time.time() + timeout
    with connect(LT_WSS, open_timeout=8, close_timeout=2, max_size=MAX_BYTES, user_agent_header=UA["user-agent"]) as ws:
        ws.send(json.dumps({"type": "subscribe", "channel": "market_stats/all"}))
        quiet = 0
        while time.time() < t_end:
            try:
                msg = json.loads(ws.recv(timeout=max(0.5, min(2.0, t_end - time.time()))))
            except TimeoutError:
                quiet += 1
                if out and quiet >= 1:
                    break
                continue
            ms = msg.get("market_stats") if isinstance(msg, dict) else None
            if not isinstance(ms, dict):
                continue
            for v in ms.values():
                if not isinstance(v, dict):
                    continue
                sym = str(v.get("symbol", ""))
                f = _f(v.get("current_funding_rate"))
                if not _NAME.match(sym) or f is None or abs(f) > MAX_ABS_PCT:
                    continue
                out[sym] = {"f": f, "settled": _f(v.get("funding_rate")), "px": _f(v.get("mark_price")),
                            "oi": _f(v.get("open_interest_usd")) or 0.0, "vol": _f(v.get("daily_quote_token_volume")) or 0.0}
            if len(out) >= expect:
                break
    return out


def lt_stats_rest() -> dict:
    """Fallback when the stream is down: /funding-rates normalises Lighter's hourly rate to 8 h as a fraction -> x 100 / 8 = %/h."""
    d = lt_get("/funding-rates")
    out = {}
    for r in d.get("funding_rates") or []:
        if r.get("exchange") != "lighter":
            continue
        sym, v = str(r.get("symbol", "")), _f(r.get("rate"))
        if _NAME.match(sym) and v is not None and abs(v * 100 / 8) <= MAX_ABS_PCT:
            out[sym] = {"f": v * 100 / 8, "settled": None, "px": None, "oi": None, "vol": None}
    return out


def lt_history(market_id: int, start_s: int, end_s: int) -> list[tuple[int, float]]:
    """Settled hourly rates: [(hour_ts_s, signed %/h)]; Lighter gives |rate| and who paid."""
    n = max(1, min(100, (end_s - start_s) // 3600 + 1))
    d = lt_get(f"/fundings?market_id={int(market_id)}&resolution=1h&start_timestamp={int(start_s)}&end_timestamp={int(end_s)}&count_back={n}", through_block=True)
    out = []
    for r in d.get("fundings") or []:
        v, t = _f(r.get("rate")), _f(r.get("timestamp"))
        if v is None or t is None:
            continue
        sign = -1.0 if r.get("direction") == "short" else 1.0
        out.append((int(round(t / 3600)) * 3600, sign * abs(v)))
    return out


# ---- Binance USDⓈ-M futures ------------------
# Read-only and never part of a pair's key, alerts or one-click. Per cycle one /fapi/v1/premiumIndex (all symbols, weight 10); symbols,
# funding intervals and 24 h volume are cached (exchangeInfo + fundingInfo hourly, ticker/24hr every 5 min). lastFundingRate is the rate
# for the CURRENT interval (1, 4 or 8 h; fundingInfo lists only the symbols whose interval is not the default 8 h), so the %/h shown is
# rate × 100 / interval_h. Sign as everywhere: positive = longs pay shorts. Max leverage needs a signed endpoint: not read, shown «—».
BN_URL = "https://fapi.binance.com"
BN_LIMIT = Limiter(20)
BN_TAKER = 0.05                       # % per fill, the public standard USDⓈ-M taker fee (regular user, no BNB discount)
_bn = {"meta_at": 0.0, "int": {}, "trading": set(), "vol_at": 0.0, "vol": {}}


def bn_get(path: str, through_block: bool = False, timeout: float = 6.0):
    return _http(BN_URL + path, None, BN_LIMIT, through_block, timeout)


def bn_markets() -> dict:
    now = time.time()
    if now - _bn["meta_at"] > 3600 or not _bn["trading"]:
        info = bn_get("/fapi/v1/exchangeInfo", timeout=15.0)
        trading = {s["symbol"] for s in info.get("symbols", []) if s.get("status") == "TRADING" and s.get("quoteAsset") == "USDT"
                   and s.get("contractType") in ("PERPETUAL", "TRADIFI_PERPETUAL")}
        ints = {}
        for x in bn_get("/fapi/v1/fundingInfo", timeout=15.0):
            h = _f(x.get("fundingIntervalHours"))
            if h and h > 0:
                ints[x["symbol"]] = h
        _bn.update(meta_at=now, int=ints, trading=trading)
    if now - _bn["vol_at"] > 300:
        try:
            _bn["vol"] = {x["symbol"]: _f(x.get("quoteVolume")) or 0.0 for x in bn_get("/fapi/v1/ticker/24hr")}
            _bn["vol_at"] = now
        except Exception as e:                 # volume is a detail: the rates still go out without it
            log.warning("binance ticker/24hr: %s", e)
    out = {}
    for x in bn_get("/fapi/v1/premiumIndex"):
        s = x.get("symbol")
        if s not in _bn["trading"]:
            continue
        r, px = _f(x.get("lastFundingRate")), _f(x.get("markPrice"))
        if r is None or not px:
            continue
        ih = _bn["int"].get(s, 8.0)
        nxt = _f(x.get("nextFundingTime"))
        out[s] = {"sym": s, "f": r * 100 / ih, "int_h": ih, "px": px, "vol": _bn["vol"].get(s, 0.0), "taker": BN_TAKER,
                  "next": nxt / 1000 if nxt else None}
    return out
