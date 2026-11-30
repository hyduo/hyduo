"""Liquidation alerts (u2-liq): a ping when one leg of a wallet's position comes within a set distance of its liquidation price. Alerts
never trade: nothing here signs, opens or closes anything.

Distance  per leg = |mark − liq| / mark × 100. mark = the engine's own last read of that venue's price for the pair (p[venue]["px"], the
          same number positions._enrich uses for the cabinet); liq = the venue's liquidationPx / liquidation_price from the last
          positions read of that wallet.
Levels    per account (table liq_prefs): {"levels": [10, 5], "tg": true}. 1..LEVELS_MAX levels, each LEVEL_MIN..LEVEL_MAX % with one
          decimal, at least MIN_STEP apart, stored highest first. clean() validates like presets.clean: a non-finite number or a
          non-list `levels` is Invalid (the API answers 422), a number out of range is clamped, anything unknown is dropped.
Crossing  cross(): per (leg, level) a state {armed, sent_at}. A leg at or under an armed level fires once: one message for the lowest
          level crossed, and that level and every higher one are disarmed. A level re-arms only when the distance climbs back to
          level + margin(level) (hysteresis, margin = max(MARGIN_MIN_PP, level × MARGIN_SHARE): 10 % re-arms at 12 %, 5 % at 6 %).
          A crossing inside COOLDOWN_S of that level's last message waits with the level still armed and fires once the cooldown is
          over if the leg is still under it, so a price hovering at the line sends at most one message per level per COOLDOWN_S.
          A leg that is first seen already under a level fires at once. A leg gone from a read (closed) drops its state.
          web/app.js runs the same rules in the browser on the cabinet's /api/me/positions answers (toast + banner, a Notification
          while the tab is hidden).

Telegram (tab closed). Who: a linked, unpaused chat (tg.chats) whose wallet's tier is Holder or Whale — the bot's own rule (tg link
          and watch.step: Free gets no Telegram; while the token gate is open everyone is Whale) — with "tg" on in its prefs, and an
          open position on a Hyduo pair known to the server: from the positions cache (positions.py, filled when the cabinet reads
          /api/me/positions, kept <= KNOWN_S) or from this module's own last read (table liq_watch, so a restart keeps watching).
          A wallet whose positions this process never read is not polled (it opens the cabinet once, then it is).
Polling   (thread "liq", only when Telegram is configured): every TICK_S, at most once per wallet every FAR_S, or NEAR_S when a leg is
          within NEAR_X × the highest level, or at once (not sooner than MIN_GAP_S after the last read) when the live mark against
          the last liq price crosses an armed level. A read asks only what the known legs need: clearinghouseState for each HL dex
          that holds a leg (weight 2 each) and /account?by=index for each Lighter sub-account that holds one. A cabinet read of the
          same wallet within FRESH_S is used instead (no call). Own budget, separate from the cabinet's: HL_PER_MIN calls a minute
          (HL_PER_MIN × 2 weight of Hyperliquid's 1200 per IP; the engine takes <= 1000, positions <= 120) and LT_PER_MIN for Lighter;
          an empty bucket skips the wallet to a later tick. A read that shows no leg left stops the polling of that wallet.
          Messages go onto tg's queue; liq_state is written before, so a lost send is not retried (a missed ping beats a repeat)."""
from __future__ import annotations

import json
import logging
import threading
import time
from collections import deque

import positions as POS
import presets as PR
import store
import tg
import tokengate as TG

log = logging.getLogger("hyduo")

DEFAULT_LEVELS = (10.0, 5.0)
LEVEL_MIN, LEVEL_MAX = 1.0, 50.0
LEVELS_MAX = 3
MIN_STEP = 0.5
MARGIN_MIN_PP, MARGIN_SHARE = 1.0, 0.2
COOLDOWN_S = 1800

TICK_S = 15
FAR_S = 120
NEAR_S = 60
NEAR_X = 1.5
MIN_GAP_S = 20
FRESH_S = 60
KNOWN_S = 86400
HL_PER_MIN, HL_BURST = 15, 5
LT_PER_MIN, LT_BURST = 6, 3
HL_B = POS.Bucket(HL_PER_MIN, HL_BURST)
LT_B = POS.Bucket(LT_PER_MIN, LT_BURST)
STATS = {"reads": 0, "hl_calls": 0, "lt_calls": 0, "cache_used": 0, "busy": 0, "errors": 0, "sent": 0, "wallets": 0}
CALLS: deque = deque(maxlen=5000)                  # (ts, address, venue) of every call this module made, for the budget numbers

store.db().executescript("""
CREATE TABLE IF NOT EXISTS liq_prefs (address TEXT PRIMARY KEY, body TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS liq_state (address TEXT NOT NULL, leg TEXT NOT NULL, level REAL NOT NULL, armed INTEGER NOT NULL,
                                      sent_at INTEGER NOT NULL, PRIMARY KEY (address, leg, level));
CREATE TABLE IF NOT EXISTS liq_watch (address TEXT PRIMARY KEY, legs TEXT NOT NULL, at INTEGER NOT NULL);
""")


# ---- levels --------------------------------------------------------------------------------------------------------------------------
def default() -> dict:
    return {"levels": list(DEFAULT_LEVELS), "tg": True}


def clean(raw: dict, strict: bool = True) -> dict:
    """A prefs body from the page, bounded. strict: non-finite numbers / a non-list `levels` raise PR.Invalid (422)."""
    raw = raw if isinstance(raw, dict) else {}
    lv = raw.get("levels")
    if lv is not None and not isinstance(lv, (list, tuple)):
        if strict:
            raise PR.Invalid("levels")
        lv = None
    out: list[float] = []
    for v in (lv if lv is not None else DEFAULT_LEVELS):
        x = PR._num(v, LEVEL_MIN, LEVEL_MAX, None, "levels", strict)
        if x is None:
            continue
        x = round(x, 1)
        if all(abs(x - y) >= MIN_STEP for y in out):
            out.append(x)
    out = sorted(out, reverse=True)[:LEVELS_MAX] or list(DEFAULT_LEVELS)
    return {"levels": out, "tg": bool(raw.get("tg", True))}


def prefs(address: str) -> dict:
    r = store.db().execute("SELECT body FROM liq_prefs WHERE address=?", (address,)).fetchone()
    if not r:
        return default()
    try:
        return clean(json.loads(r["body"]), strict=False)
    except Exception:
        return default()


def save(address: str, raw: dict) -> dict:
    body = clean(raw)
    store.db().execute("INSERT INTO liq_prefs (address, body, updated) VALUES (?,?,?) ON CONFLICT(address) DO UPDATE SET body=excluded.body, "
                       "updated=excluded.updated", (address, json.dumps(body, allow_nan=False), int(time.time())))
    return body


def margin(level: float) -> float:
    return max(MARGIN_MIN_PP, level * MARGIN_SHARE)


def dist_pct(mark, liq) -> float | None:
    try:
        m, q = float(mark), float(liq)
    except (TypeError, ValueError):
        return None
    if not (m > 0 and q > 0):
        return None
    return abs(m - q) / m * 100


def cross(st: dict, dist: float, levels: list[float], now: float) -> float | None:
    """st: {level: {"armed": bool, "sent_at": float | None (never)}}, changed in place (levels not in `levels` are dropped). Returns the level to send a
    message for, or None."""
    for k in [k for k in st if k not in levels]:
        del st[k]
    asc = sorted(levels)
    for L in asc:
        s = st.setdefault(L, {"armed": True, "sent_at": None})
        if not s["armed"] and dist >= L + margin(L):
            s["armed"] = True
    due = [L for L in asc if dist <= L and st[L]["armed"] and (st[L]["sent_at"] is None or now - st[L]["sent_at"] >= COOLDOWN_S)]
    if not due:
        return None
    L = due[0]
    for M in asc:
        if M >= L:
            st[M] = {"armed": False, "sent_at": now}
    return L


# ---- legs ----------------------------------------------------------------------------------------------------------------------------
def leg_id(leg: dict) -> str:
    return f"{leg['key']}|{leg['v']}|{leg['side']}"


def _dex(name: str) -> str:
    return name.split(":")[0] if ":" in (name or "") else ""


def legs_of_doc(doc: dict) -> list[dict]:
    """The Hyduo-pair legs of a positions.of() answer: [{key, sym, v, side, name, liq, dex | acct}]."""
    out = []
    for r in (doc or {}).get("positions") or []:
        if not r.get("key"):
            continue
        for v in ("hl", "lt"):
            g = r.get(v)
            if not g or not g.get("side"):
                continue
            leg = {"key": r["key"], "sym": r.get("sym") or r["key"], "v": v, "side": g["side"], "name": g.get("name"), "liq": g.get("liq")}
            if v == "hl":
                leg["dex"] = _dex(g.get("name") or "")
            else:
                leg["acct"] = g.get("account")
            out.append(leg)
    return out


_lock = threading.Lock()
_w: dict[str, dict] = {}                              # address -> {"at": read time, "legs": [...], "read_at": last call/adopt time}


def _load_watch() -> None:
    for r in store.db().execute("SELECT address, legs, at FROM liq_watch"):
        try:
            _w[r["address"]] = {"at": float(r["at"]), "legs": json.loads(r["legs"]), "read_at": 0.0}
        except Exception:
            pass


def _remember(addr: str, legs: list[dict], at: float) -> None:
    with _lock:
        cur = _w.setdefault(addr, {"at": 0.0, "legs": [], "read_at": 0.0})
        cur.update(at=at, legs=legs, read_at=max(cur.get("read_at", 0.0), at))
    c = store.db()
    if legs:
        c.execute("INSERT INTO liq_watch (address, legs, at) VALUES (?,?,?) ON CONFLICT(address) DO UPDATE SET legs=excluded.legs, at=excluded.at",
                  (addr, json.dumps(legs), int(at)))
    else:
        c.execute("DELETE FROM liq_watch WHERE address=?", (addr,))
        c.execute("DELETE FROM liq_state WHERE address=?", (addr,))


def known(addr: str, now: float) -> tuple[list[dict], float, bool]:
    """(legs, at, from_cache): the newer of the cabinet's positions cache (<= KNOWN_S, complete reads only: a venue that didn't answer
    would drop its legs from the watch) and this module's own last read."""
    hit = POS.cached(addr)
    with _lock:
        own = _w.get(addr)
    if hit and not hit[1].get("errors") and now - hit[0] <= KNOWN_S and (not own or hit[0] > own["at"]):
        return legs_of_doc(hit[1]), hit[0], True
    if own:
        return list(own["legs"]), own["at"], False
    return [], 0.0, False


# ---- reads ---------------------------------------------------------------------------------------------------------------------------
def _read(addr: str, legs: list[dict], by_hl: dict, by_lt: dict, now: float) -> tuple[list[dict], set] | None:
    """A fresh read of only the dexes / sub-accounts the known legs are on. -> (legs now, venues read) or None (no budget).
    A venue that failed keeps its old legs and is not in `venues read`."""
    dexes = sorted({g["dex"] for g in legs if g["v"] == "hl"})
    accts = sorted({int(g["acct"]) for g in legs if g["v"] == "lt" and isinstance(g.get("acct"), int)})
    try:
        POS._take_all([(HL_B, len(dexes)), (LT_B, len(accts))])
    except POS.Busy:
        STATS["busy"] += 1
        return None
    STATS["reads"] += 1
    with _lock:
        _w.setdefault(addr, {"at": 0.0, "legs": [], "read_at": 0.0})["read_at"] = now
    def old_pair(v, name):                         # a market not in this cycle's live pairs (a venue out): the key the leg had
        g = next((g for g in legs if g["v"] == v and g.get("name") == name), None)
        return {"key": g["key"], "sym": g["sym"]} if g else None
    out, ok = [], set()
    if dexes:
        errs: list = []
        try:
            hl = POS.hl_positions(addr, dexes, errs)
            for _ in dexes:
                CALLS.append((now, addr, "hl"))
            STATS["hl_calls"] += len(dexes)
            bad = {e.get("dex") for e in errs if isinstance(e, dict)}
            for h in hl:
                p = by_hl.get(h["name"]) or old_pair("hl", h["name"])
                if p:
                    out.append({"key": p["key"], "sym": p["sym"], "v": "hl", "side": h["side"], "name": h["name"], "liq": h.get("liq"), "dex": _dex(h["name"])})
            out += [g for g in legs if g["v"] == "hl" and g["dex"] in bad]
            if not bad:
                ok.add("hl")
        except Exception:
            STATS["errors"] += 1
            out += [g for g in legs if g["v"] == "hl"]
    if accts:
        try:
            for i in accts:
                CALLS.append((now, addr, "lt"))
                STATS["lt_calls"] += 1
                for x in POS.lt_account(i):
                    cand = by_lt.get(x["name"]) or []
                    old = next((g for g in legs if g["v"] == "lt" and g.get("name") == x["name"]), None)
                    p = next((q for q in cand if old and q["key"] == old["key"]), None) or (cand[0] if cand else None) or old_pair("lt", x["name"])
                    if p:
                        out.append({"key": p["key"], "sym": p["sym"], "v": "lt", "side": x["side"], "name": x["name"], "liq": x.get("liq"), "acct": i})
            ok.add("lt")
        except Exception:
            STATS["errors"] += 1
            out = [g for g in out if g["v"] != "lt"] + [g for g in legs if g["v"] == "lt"]
    return out, ok


# ---- messages ------------------------------------------------------------------------------------------------------------------------
FALLBACK = {
    "tg.liq.near": "{sym} · {side} on {venue} is {dist}% from liquidation\nPrice {mark}, liquidation price {liq}. Your alert level: {level}%.\n\nAdd margin on {venue}, or close both legs on __BRAND__.",
    "tg.liq.button": "See my positions",
}
for _k, _v in FALLBACK.items():
    tg.FALLBACK.setdefault(_k, _v)


def _px(x: float) -> str:
    x = float(x)
    if abs(x) >= 1000:
        return f"${x:,.2f}"
    t = f"{x:.5g}"
    if "e" in t:
        t = repr(x)
    return "$" + (t.rstrip("0").rstrip(".") if "." in t else t)


def _side(s: str) -> str:
    return "Long" if s == "long" else "Short"


def message(leg: dict, dist: float, level: float, mark: float) -> str:
    return tg.s("tg.liq.near", sym=leg["sym"], side=_side(leg["side"]), venue="Lighter" if leg["v"] == "lt" else "Hyperliquid",
                dist=f"{dist:.1f}", level=f"{level:g}", mark=_px(mark), liq=_px(leg["liq"]))


def _link() -> str:
    return f"{tg.site()}/app/positions"


# ---- one pass ------------------------------------------------------------------------------------------------------------------------
def _states(addr: str) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for r in store.db().execute("SELECT leg, level, armed, sent_at FROM liq_state WHERE address=?", (addr,)):
        out.setdefault(r["leg"], {})[float(r["level"])] = {"armed": bool(r["armed"]), "sent_at": float(r["sent_at"]) if r["sent_at"] else None}
    return out


def _put_states(addr: str, states: dict[str, dict]) -> None:
    c = store.db()
    c.execute("DELETE FROM liq_state WHERE address=?", (addr,))
    for leg, st in states.items():
        for L, s in st.items():
            c.execute("INSERT INTO liq_state (address, leg, level, armed, sent_at) VALUES (?,?,?,?,?)", (addr, leg, float(L), int(s["armed"]), int(s["sent_at"] or 0)))


def _mark(leg: dict, by_key: dict) -> float | None:
    p = by_key.get(leg["key"])
    if not p or not p.get("fresh", True):
        return None
    return (p.get(leg["v"]) or {}).get("px")


def eligible(now: float) -> dict[str, dict]:
    """address -> its chat row, for every wallet Telegram liquidation alerts may go to (see «Who»)."""
    chats = {r["address"]: r for r in tg.chats()}
    if not chats:
        return {}
    tiers = TG.viewers(list(chats), cached=True)
    return {a: r for a, r in chats.items() if (tiers.get(a) or {}).get("tier", "free") != "free" and prefs(a)["tg"]}


def step(pairs: list[dict], now: float | None = None) -> int:
    """One tick. Returns how many Telegram messages were queued."""
    now = now or time.time()
    if not pairs:                                      # engine not warm yet (start) or every venue out: no mark to measure against
        return 0
    ok_w = eligible(now)
    by_key = {p["key"]: p for p in pairs}
    by_hl = {p["hl"]["name"]: p for p in pairs}
    by_lt: dict[str, list] = {}
    for p in pairs:
        by_lt.setdefault(p["lt"]["name"], []).append(p)
    sent, watched = 0, 0
    for addr, chat in ok_w.items():
        try:
            sent += _step_wallet(addr, chat, by_key, by_hl, by_lt, now)
            with _lock:
                watched += bool((_w.get(addr) or {}).get("legs"))
        except Exception:
            STATS["errors"] += 1
            log.exception("liq.step %s", addr[:10])
    STATS["wallets"] = watched
    return sent


def _step_wallet(addr: str, chat: dict, by_key: dict, by_hl: dict, by_lt: dict, now: float) -> int:
    legs, at, from_cache = known(addr, now)
    if not legs:
        return 0
    levels = prefs(addr)["levels"]
    states = _states(addr)
    with _lock:
        last = (_w.get(addr) or {}).get("read_at", 0.0)
    est = [d for g in legs if (d := dist_pct(_mark(g, by_key), g.get("liq"))) is not None]
    near = bool(est) and min(est) < max(levels) * NEAR_X
    trip = any(cross({k: dict(v) for k, v in states.get(leg_id(g), {}).items()}, d, levels, now) is not None
               for g in legs if (d := dist_pct(_mark(g, by_key), g.get("liq"))) is not None)
    fresh_cache = from_cache and now - at <= FRESH_S
    if fresh_cache:                                    # the cabinet just read this wallet: use its answer, no call
        STATS["cache_used"] += 1
        read, venues = legs, {"hl", "lt"}
        _remember(addr, legs, at)
    else:
        gap = now - last
        if not (gap >= (NEAR_S if near else FAR_S) or (trip and gap >= MIN_GAP_S)):
            return 0
        r = _read(addr, legs, by_hl, by_lt, now)
        if r is None:
            return 0
        read, venues = r
        _remember(addr, read, now)
    keep, out = {}, []
    for g in read:                                     # a leg not in this read (closed) loses its state; a venue not read keeps it as is
        lid = leg_id(g)
        st = states.get(lid, {})
        d = dist_pct(_mark(g, by_key), g.get("liq"))
        if g["v"] in venues and d is not None:
            L = cross(st, d, levels, now)
            if L is not None:
                out.append((g, d, L))
        keep[lid] = st
    _put_states(addr, keep)                            # written before anything is queued
    sent = 0
    for g, d, L in out:
        if tg.enqueue(chat["chat"], message(g, d, L, _mark(g, by_key)), (tg.s("tg.liq.button"), _link())):
            sent += 1
            STATS["sent"] += 1
        log.info("LIQ tg %s %s %s %.1f%%<=%g", addr[:10], g["key"], g["v"], d, L)
    return sent


# ---- budget numbers ------------------------------------------------------------------------------------------------------------------
def rate(now: float | None = None, window_s: float = 600) -> dict:
    """Calls a minute over the last window_s, in all and per wallet that was read."""
    now = now or time.time()
    rows = [c for c in CALLS if now - c[0] <= window_s]
    per: dict[str, dict] = {}
    for _, a, v in rows:
        per.setdefault(a, {"hl": 0, "lt": 0})[v] += 1
    m = window_s / 60
    return {"hl_per_min": sum(1 for r in rows if r[2] == "hl") / m, "lt_per_min": sum(1 for r in rows if r[2] == "lt") / m,
            "wallets": len(per), "per_wallet": {a: {k: n / m for k, n in d.items()} for a, d in per.items()}}


# ---- thread --------------------------------------------------------------------------------------------------------------------------
def loop(pairs_fn) -> None:
    _load_watch()
    while True:
        try:
            step(pairs_fn())
        except Exception:
            STATS["errors"] += 1
            log.exception("liq loop")
        time.sleep(TICK_S)


def start(pairs_fn) -> None:
    if tg.enabled():
        threading.Thread(target=loop, args=(pairs_fn,), name="liq", daemon=True).start()
