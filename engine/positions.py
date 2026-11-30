"""My positions: open perp positions of a wallet on both exchanges, read from their public APIs (no keys), paired by our pair map.

  Hyperliquid  POST /info {"type": "clearinghouseState", "user", "dex"?}  -> assetPositions[].position {coin, szi, entryPx, unrealizedPnl,
               liquidationPx, positionValue, cumFunding{sinceOpen}}    (szi < 0 = short; cumFunding.sinceOpen > 0 = funding PAID)
  Lighter      GET /accountsByL1Address?l1_address  -> sub_accounts[].index;  GET /account?by=index&value=N -> accounts[0].positions[]
               {symbol, sign (-1 short), position, avg_entry_price, unrealized_pnl, liquidation_price, position_value}
A pair is "paired" when the same market has a long on one exchange and a short on the other. Cached CACHE_S per wallet.

Budget: positions never share the engine's limiters. They draw from their own token buckets (HL 60 calls a minute, burst
30 — clearinghouseState weighs 2: 120 + the engine's 1000 of HL's 1200 per IP a minute; Lighter 20 a minute); an empty bucket answers Busy at once (the
API says 429 with Retry-After) instead of holding a request thread. Each call times out after CALL_TIMEOUT_S. Before the global buckets
each fresh read is charged to the wallet and to the client IP (see _charge).

Fair share (4 IPs, or one IPv6 /64, drained the shared budget and with it auto-close). The global capacity is
split in two pools that cannot borrow from each other:
  reserve  RESERVE_SHARE of it, only for a wallet's FIRST fresh read in RESERVE_WINDOW_S and only for a priority wallet (Holder / Whale:
           the tiers whose Telegram «Close both» and auto-close need positions) and only while the token gate is ON — before launch
           everyone is Whale, a reserve for all is no reserve; at most IP_RES_PER_MIN reads a minute per network;
  shared   the rest, for every other read, at most IP_SHARED_PER_MIN reads a minute per client network.
A client network is the IPv4 address or the IPv6 /48 (r3: a free tunnel broker hands out a /48 = 65 536 /64s; IPv4-mapped IPv6 counts
as the IPv4).
Draining the shared pool therefore leaves every Holder / Whale its first read a minute; draining the reserve as well takes a token-holding
wallet per read and a separate network per IP_RES_PER_MIN reads."""
from __future__ import annotations

import ipaddress
import threading
import time
from collections import OrderedDict

import venues as V

CACHE_S = 60
ERR_CACHE_S = 15
CACHE_MAX = 10_000
CALL_TIMEOUT_S = 6
_cache: "OrderedDict[str, tuple[float, dict]]" = OrderedDict()
_cache_lock = threading.Lock()


class Busy(Exception):
    """No budget left right now; retry_after seconds until there is."""
    def __init__(self, retry_after: float):
        super().__init__("busy")
        self.retry_after = max(1, int(retry_after + 0.999))


class Bucket:
    def __init__(self, per_min: float, burst: float):
        self.rate, self.cap, self.tokens, self.at = per_min / 60.0, burst, burst, time.time()
        self.lock = threading.Lock()

    def take(self, n: float = 1):
        with self.lock:
            now = time.time()
            self.tokens = min(self.cap, self.tokens + (now - self.at) * self.rate)
            self.at = now
            if self.tokens < n:
                raise Busy((n - self.tokens) / self.rate)
            self.tokens -= n

    def give(self, n: float = 1):
        with self.lock:
            self.tokens = min(self.cap, self.tokens + n)


RESERVE_SHARE = 0.4                    # of each venue's positions budget (HL 60 calls a minute, Lighter 20 tokens = 10 reads)
RESERVE_WINDOW_S = 60
HL_BUCKET = Bucket(60 * (1 - RESERVE_SHARE), 30 * (1 - RESERVE_SHARE))     # shared pool (the name the rest of the code and tests use)
LT_BUCKET = Bucket(20 * (1 - RESERVE_SHARE), 10 * (1 - RESERVE_SHARE))
HL_RESERVE = Bucket(60 * RESERVE_SHARE, 30 * RESERVE_SHARE)
LT_RESERVE = Bucket(20 * RESERVE_SHARE, 10 * RESERVE_SHARE)

# Fair share: the global buckets above are the last fuse; before them every fresh read is charged to the wallet and to the
# client IP. A wallet gets 2 fresh reads a minute (the cache answers the rest for CACHE_S), an IP 3 a minute (~30 % of Lighter's 20 a
# minute = 10 reads), so one user or one script rotating wallets from one address cannot spend everyone's budget. Unknown IP = no IP quota.
WALLET_PER_MIN, WALLET_BURST = 2, 2
IP_PER_MIN, IP_BURST = 3, 3
IP_SHARED_PER_MIN = 2                  # reads a minute one client network may take from the shared pool (of 6)
V6_PREFIX = 48                         # IPv6 quota unit (r3: /64 was free to multiply inside one /48)
IP_RES_PER_MIN = 1                     # ... and from the reserve (of 4)
SHARE_MAX = 20_000
_wallet_b: "OrderedDict[str, Bucket]" = OrderedDict()
_ip_b: "OrderedDict[str, Bucket]" = OrderedDict()
_ip_shared_b: "OrderedDict[str, Bucket]" = OrderedDict()
_ip_res_b: "OrderedDict[str, Bucket]" = OrderedDict()
_last_fresh: "OrderedDict[str, float]" = OrderedDict()   # wallet -> its last fresh read (reserve = the first one in RESERVE_WINDOW_S)


def net_key(ip: str | None) -> str | None:
    """The client network a quota counts by: IPv4 as is, IPv6 by its /48, IPv4-mapped IPv6 as the IPv4. Unknown -> None (no IP quota)."""
    if not ip or ip == "?":
        return None
    try:
        a = ipaddress.ip_address(ip.strip().split("%", 1)[0])
    except ValueError:
        return ip.strip().lower()
    if a.version == 6:
        if a.ipv4_mapped:
            return str(a.ipv4_mapped)
        return str(ipaddress.ip_network(f"{a}/{V6_PREFIX}", strict=False))
    return str(a)
_share_lock = threading.Lock()


def _share(table: "OrderedDict[str, Bucket]", k: str, per_min: float, burst: float) -> Bucket:
    with _share_lock:
        b = table.get(k)
        if b is None:
            b = table[k] = Bucket(per_min, burst)
        table.move_to_end(k)
        while len(table) > SHARE_MAX:
            table.popitem(last=False)
        return b


def _take_all(steps: list) -> None:
    """All or nothing; whatever was taken is given back when a later one says Busy."""
    taken: list[tuple[Bucket, float]] = []
    try:
        for b, n in steps:
            b.take(n)
            taken.append((b, n))
    except Busy:
        for b, n in taken:
            b.give(n)
        raise


def _charge(addr: str, ip: str | None, n_hl: int, n_lt: int, priority: bool = False):
    """wallet -> client network -> one pool (see «Fair share»): the reserve for a priority wallet's first read in RESERVE_WINDOW_S,
    else the shared pool. Busy when neither has room for this wallet / network; nothing is kept then."""
    nk = net_key(ip)
    head = [(_share(_wallet_b, addr, WALLET_PER_MIN, WALLET_BURST), 1)]
    if nk:
        head.append((_share(_ip_b, nk, IP_PER_MIN, IP_BURST), 1))
    _take_all(head)
    now = time.time()
    pools = []
    with _share_lock:
        first = now - _last_fresh.get(addr, 0.0) >= RESERVE_WINDOW_S
    if priority and first:
        pools.append(([(_share(_ip_res_b, nk, IP_RES_PER_MIN, IP_RES_PER_MIN), 1)] if nk else []) + [(HL_RESERVE, n_hl), (LT_RESERVE, n_lt)])
    pools.append(([(_share(_ip_shared_b, nk, IP_SHARED_PER_MIN, IP_SHARED_PER_MIN), 1)] if nk else []) + [(HL_BUCKET, n_hl), (LT_BUCKET, n_lt)])
    err = None
    for steps in pools:
        try:
            _take_all(steps)
            with _share_lock:
                _last_fresh[addr] = now
                _last_fresh.move_to_end(addr)
                while len(_last_fresh) > SHARE_MAX:
                    _last_fresh.popitem(last=False)
            return
        except Busy as e:
            err = e if err is None or e.retry_after < err.retry_after else err
    for b, n in head:                                 # no pool had room: the wallet / network quota is not spent either
        b.give(n)
    raise err
_HL_LIM = V.Limiter(6000)            # only for its 429 block; spacing comes from the bucket
_LT_LIM = V.Limiter(6000)


def _hl_post(body: dict):
    return V._http(V.HL_URL, body, _HL_LIM, timeout=CALL_TIMEOUT_S)


def _lt_get(path: str):
    return V._http(V.LT_REST + path, None, _LT_LIM, timeout=CALL_TIMEOUT_S)


def _f(x):
    return V._f(x)


def hl_positions(addr: str, dexes: list[str], errs: list | None = None) -> list[dict]:
    """Every dex asked on its own: one HIP-3 dex failing loses only its own legs, and says so in errs."""
    out = []
    for dx in dexes:
        try:
            d = _hl_post({"type": "clearinghouseState", "user": addr, **({"dex": dx} if dx else {})}) or {}
        except Exception:
            if errs is None or not dx:
                raise
            errs.append({"venue": "hl", "dex": dx})
            continue
        for ap in d.get("assetPositions") or []:
            p = ap.get("position") or {}
            szi = _f(p.get("szi")) or 0.0
            if not szi:
                continue
            paid = _f((p.get("cumFunding") or {}).get("sinceOpen"))
            out.append({"name": p.get("coin"), "side": "short" if szi < 0 else "long", "size": abs(szi), "entry": _f(p.get("entryPx")),
                        "value": _f(p.get("positionValue")), "upnl": _f(p.get("unrealizedPnl")), "liq": _f(p.get("liquidationPx")),
                        "funding_usd": -paid if paid is not None else None})
    return out


def lt_positions(addr: str) -> list[dict]:
    try:
        d = _lt_get("/accountsByL1Address?l1_address=" + addr)
    except Exception as e:                            # 21100 = no Lighter account yet
        if "400" in str(e) or "404" in str(e):
            return []
        raise
    out = []
    for sub in d.get("sub_accounts") or []:
        out += lt_account(int(sub["index"]))
    return out


def lt_account(index: int) -> list[dict]:
    """The open positions of one Lighter sub-account (one call). liq.py reads a known sub-account with it directly."""
    out = []
    acc = (_lt_get(f"/account?by=index&value={int(index)}").get("accounts") or [{}])[0]
    for p in acc.get("positions") or []:
        q = _f(p.get("position")) or 0.0
        if not q:
            continue
        out.append({"name": p.get("symbol"), "account": int(index), "side": "short" if (_f(p.get("sign")) or 1) < 0 else "long",
                    "size": abs(q), "entry": _f(p.get("avg_entry_price")), "value": _f(p.get("position_value")),
                    "upnl": _f(p.get("unrealized_pnl")), "liq": _f(p.get("liquidation_price")),
                    # total_funding_paid_out: by its name > 0 = paid by the account (assumption, not confirmed by Lighter's docs) -> received = −paid
                    "funding_usd": -paid if (paid := _f(p.get("total_funding_paid_out"))) is not None else None})
    return out


def of(addr: str, pairs: list[dict], ip: str | None = None, priority: bool = False) -> dict:
    """Raises Busy when the wallet's, the IP's or the global positions budget is spent (nothing is fetched then). priority = a Holder /
    Whale wallet (may use the reserve, see «Fair share»)."""
    with _cache_lock:
        hit = _cache.get(addr)
    if hit and time.time() - hit[0] < (ERR_CACHE_S if hit[1].get("errors") else CACHE_S):   # an incomplete read is not kept 60 s (S13)
        return hit[1]
    # every dex that passed the HIP-3 check, not only the ones in today's pairs: with no pairs (an exchange out > 3 min) HIP-3 legs were not asked (S13)
    dexes = sorted({p["hl"]["name"].split(":")[0] if ":" in p["hl"]["name"] else "" for p in pairs} | {""} | V.HL_LIVE)
    _charge(addr, ip, len(dexes), 2, priority)                 # all or nothing, before any call; Lighter: accountsByL1Address + usually one account
    errs = []
    try:
        hl = hl_positions(addr, dexes, errs)
    except Exception:
        hl, _ = [], errs.append("hl")
    try:
        lt = lt_positions(addr)
    except Exception:
        lt, _ = [], errs.append("lt")
    by_hl = {p["hl"]["name"]: p for p in pairs}
    by_lt: dict[str, list] = {}
    for p in pairs:
        by_lt.setdefault(p["lt"]["name"], []).append(p)
    rows, used_lt = [], set()
    for h in hl:
        p = by_hl.get(h["name"])
        l = next((x for x in lt if p and x["name"] == p["lt"]["name"] and id(x) not in used_lt), None)
        if l:
            used_lt.add(id(l))
        paired = bool(l and l["side"] != h["side"])
        rows.append({"key": p["key"] if p else None, "sym": p["sym"] if p else h["name"], "label": p["label"] if p else h["name"], "hl": h, "lt": l,
                     "paired": paired, "legs": 2 if l else 1, "net_now": p["net"] if (p and paired) else None,
                     "direction_ok": bool(p and l and ((h["side"] == "long") == (p["long"] == "hl")))})
    for l in lt:
        if id(l) in used_lt:
            continue
        p = (by_lt.get(l["name"]) or [None])[0]
        rows.append({"key": p["key"] if p else None, "sym": p["sym"] if p else l["name"], "label": p["label"] if p else l["name"], "hl": None, "lt": l,
                     "paired": False, "legs": 1, "net_now": None, "direction_ok": False})
    rows.sort(key=lambda r: (not r["paired"], r["key"] is None, r["sym"]))
    _enrich(rows, {p["key"]: p for p in pairs})
    doc = {"address": addr, "positions": rows, "errors": errs, "at": time.time()}
    with _cache_lock:
        _cache[addr] = (time.time(), doc)
        _cache.move_to_end(addr)
        while len(_cache) > CACHE_MAX:
            _cache.popitem(last=False)
    return doc


def cached(addr: str) -> tuple[float, dict] | None:
    """(read time, doc) of this wallet's last positions read, from the cache only (never the network), or None."""
    with _cache_lock:
        return _cache.get(addr)


def hedged(addr: str, key: str, max_age_s: float = 86400) -> bool | None:
    """From the cache only (never the network; the engine thread asks): does this wallet hold both legs of this pair (a long on one
    exchange, a short on the other)? None = no recent read of its positions (the cabinet's Positions tab fills the cache)."""
    with _cache_lock:
        hit = _cache.get(addr)
    if not hit or time.time() - hit[0] > max_age_s:
        return None
    return any(r.get("key") == key and r.get("paired") for r in hit[1].get("positions") or [])


def legs_by_key(key: str, max_age_s: float = 86400) -> dict[str, set]:
    """u1-guard, from the cache only (never the network; the engine thread asks): wallet -> the venues ("hl", "lt") on which its last
    read (<= max_age_s old) showed a leg of this pair. A wallet whose positions this process never read is not in it."""
    now = time.time()
    with _cache_lock:
        hits = list(_cache.items())
    out: dict[str, set] = {}
    for addr, (at, doc) in hits:
        if now - at > max_age_s:
            continue
        for r in doc.get("positions") or []:
            if r.get("key") == key:
                out.setdefault(addr, set()).update(v for v in ("hl", "lt") if r.get(v))
    return out


def _enrich(rows: list[dict], by_key: dict) -> None:
    """For the cabinet (UX review): price gap between the two marks, liquidation distance per leg, and for a hedged pair the last 24
    SETTLED hours of the spread applied to the leg's notional — an estimate from the exchanges' settled rates, labelled as such
    (Hyperliquid's own per-position funding is in hl.funding_usd; Lighter's in lt.funding_usd)."""
    import engine as E
    now = time.time()
    for r in rows:
        p = by_key.get(r["key"]) if r["key"] else None
        if p:
            r["px"] = {"hl": p["hl"]["px"], "lt": p["lt"]["px"], "gap_pct": (p["lt"]["px"] - p["hl"]["px"]) / p["hl"]["px"] * 100 if p["hl"]["px"] else None}
            # u1-guard: the pair's delist / settle event, and the pair's own ids for a close when it is no longer live (a settled leg):
            # the cabinet closes the remaining leg with these, never with a guessed Lighter market id (a null id reads as market 0, ETH)
            r["settle"] = p.get("settle")
            r["ref"] = {"key": p["key"], "sym": p["sym"], "label": p["label"], "cls": p["cls"], "long": p["long"],
                        "hl": {"name": p["hl"]["name"], "venue": p["hl"]["venue"]}, "lt": {"name": p["lt"]["name"], "id": p["lt"]["id"]}}
        for v in ("hl", "lt"):
            leg = r.get(v)
            if leg and p and leg.get("liq") and p[v]["px"]:
                leg["liq_dist_pct"] = abs(p[v]["px"] - leg["liq"]) / p[v]["px"] * 100
        if r["paired"] and p:
            notional = min(x for x in ((r["hl"] or {}).get("value"), (r["lt"] or {}).get("value")) if x) if any(((r["hl"] or {}).get("value"), (r["lt"] or {}).get("value"))) else None
            long_v = "hl" if r["hl"]["side"] == "long" else "lt"
            hrs = E.spread_hours({"hl": {"name": p["hl"]["name"]}, "lt": {"name": p["lt"]["name"]}, "long": long_v}, int(now // 3600) * 3600 - 24 * 3600 + 1)
            r["hours_est"] = [{"ts": h["ts"], "net": h["net"], "usd": (notional or 0) * h["net"] / 100} for h in hrs]
            r["notional"] = notional
