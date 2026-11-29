"""Delisting and settlement guard (u1-guard, 29.11): which pairs have one leg about to be (or already) delisted / settled by its venue.

Every pair (live and last known) carries `settle` = None or a compact
  {"venue": "lt"|"hl", "kind": "delist"|"settle"|"reduce_only", "at": unix s | None (time not announced), "source": str,
   "state": "announced" (ahead) | "due" (its time passed, the venue still lists it) | "settling" | "settled" (that leg is gone)}
A pair with `settle` opens no new alert, public or personal (engine.py _alerts, watch.py). Open alerts run on as before.

Sources (checked 29.11 against the official docs and one real answer each; trimmed answers in tools/fixtures/settle/):
  Lighter      GET /api/v1/orderBookDetails, read by venues.lt_details() every engine.DETAILS_REFRESH_S (5 min), no extra call:
               status (OpenAPI enum: inactive | active | in-settlement | waiting-for-settlement | settled), end_timestamp (Unix ms, 0 = none),
               market_config.force_reduce_only (undocumented; on 29.11 true on OURA, ARM, QCOM, WDC, RAIL among the active markets: a
               reduce-only Lighter book refuses the opening leg, so such a pair gets kind "reduce_only", time not announced).
               settlement_price is an int32 of unknown scale and 0 on every market on 29.11: not read.
               docs «Corporate actions»: «The exact settlement time is not announced in advance»; positions close at the mark price, all
               orders (TP/SL too) are cancelled. After settlement the market stays listed as status "inactive" (ANTHROPIC on 29.11).
  Hyperliquid  POST /info metaAndAssetCtxs per dex, universe[].isDelisted (bool, optional), read by venues.hl_markets() each cycle, no
               extra call (venues.HL_DELISTED). HL keeps a delisted market in its universe; HIP-3 haltTrading settles positions at mark. No
               time field exists, so a delisted HL leg is only ever "settled", never "announced".
  Manual       engine/settle_events.json (FT_SETTLE_EVENTS overrides the path): announced events with a time the APIs do not carry, e.g.
               OURA on Lighter 30.11 13:00 UTC (Lighter Weekly Update 27.11). Re-read when the file changes (checked once a minute);
               an event is dropped KEEP_AFTER_S after its time.

Telegram (step(), after each good engine cycle, never waits on the network; messages go onto tg's queue):
  who      a linked chat (tier Holder and up, the bot's own rule) whose wallet, by the positions cache (positions.py, filled when the
           wallet's cabinet reads /api/me/positions, kept <= HOLD_CACHE_S), holds a leg of that market, or has an open personal alert on
           that pair. The server knows nothing else about who holds what: a wallet whose positions were never read by this process gets
           no position-based message (honest limit, the cabinet badge and the pair page still say it).
  when     "24h"  from 24 h to 1 h before `at`;  "1h"  in the last hour before `at`  (both only when `at` is known);
           "left" once the leg is settled, only to wallets the cache shows with a leg on the OTHER venue («Close the other leg» link).
  once     settle_sent (address, key, stage, at) is written before the message is queued: at most one per stage and event time, also over
           restarts (a lost send is not retried: a missed warning beats a repeat every 30 s)."""
from __future__ import annotations

import calendar
import json
import logging
import os
import re
import threading
import time

import positions as POS
import store
import tg
import tokengate as TG

log = logging.getLogger("hyduo")
EVENTS_PATH = os.environ.get("FT_SETTLE_EVENTS", os.path.join(os.path.dirname(__file__), "settle_events.json"))
KEEP_AFTER_S = 2 * 86400
RELOAD_S = 60
HOT_S = 900                    # the first 15 min after a manual Lighter event's time: orderBookDetails every DETAILS_UNKNOWN_S, not 5 min
HOLD_CACHE_S = 86400
KINDS = ("delist", "settle")
_NAME = re.compile(r"^[A-Za-z0-9:]{1,40}$")
_RANK = {"settled": 0, "settling": 1, "due": 2, "announced": 3}

store.db().executescript("""
CREATE TABLE IF NOT EXISTS settle_sent (address TEXT NOT NULL, key TEXT NOT NULL, stage TEXT NOT NULL, at INTEGER NOT NULL,
                                        sent_at INTEGER NOT NULL, PRIMARY KEY (address, key, stage, at));
""")


def _ts(x) -> float | None:
    """unix s from a number (s, or ms when > 1e12) or an ISO 'YYYY-MM-DDTHH:MM[:SS]Z' string; None when missing or unreadable."""
    if x is None or x == "":
        return None
    if isinstance(x, (int, float)) and not isinstance(x, bool):
        return float(x) / 1000 if x > 1e12 else float(x) if x > 0 else None
    m = re.fullmatch(r"(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d))?(?:Z|\+00:00)", str(x).strip())
    return float(calendar.timegm(tuple(int(g or 0) for g in m.groups()))) if m else None


_man = {"checked": 0.0, "mtime": None, "list": []}
_man_lock = threading.Lock()


def _load(path: str) -> list[dict]:
    try:
        with open(path) as f:
            raw = json.load(f)
    except (OSError, ValueError) as e:
        log.warning("settle events %s: %s", path, e)
        return []
    out = []
    for r in raw if isinstance(raw, list) else []:
        if not isinstance(r, dict) or r.get("venue") not in ("hl", "lt") or r.get("kind") not in KINDS or not _NAME.match(str(r.get("market", ""))):
            log.warning("settle events: entry skipped %r", r)
            continue
        out.append({"venue": r["venue"], "market": str(r["market"]), "kind": r["kind"], "at": _ts(r.get("at")),
                    "source": str(r.get("source") or "announcement")[:300]})
    return out


def manual(now: float) -> list[dict]:
    """The announced events still in force (an event is dropped KEEP_AFTER_S after its time)."""
    with _man_lock:
        if now - _man["checked"] >= RELOAD_S or _man["mtime"] is None:
            _man["checked"] = now
            try:
                mt = os.path.getmtime(EVENTS_PATH)
            except OSError:
                mt = -1.0
            if mt != _man["mtime"]:
                _man["mtime"], _man["list"] = mt, (_load(EVENTS_PATH) if mt >= 0 else [])
        lst = list(_man["list"])
    return [e for e in lst if e["at"] is None or now <= e["at"] + KEEP_AFTER_S]


def hot(now: float) -> bool:
    """A manual Lighter event's time passed less than HOT_S ago: read orderBookDetails sooner, to see the leg settle (engine._read_lt)."""
    return any(e["venue"] == "lt" and e["at"] and e["at"] <= now < e["at"] + HOT_S for e in manual(now))


def lt_event(d: dict | None) -> dict | None:
    """One Lighter market (a venues.lt_details() entry) -> its event or None."""
    if not d:
        return None
    st = d.get("status") or ""
    if st in ("in-settlement", "waiting-for-settlement", "settled", "inactive"):
        return {"venue": "lt", "kind": "settle", "at": d.get("end_ts"), "source": "lighter:status=" + st,
                "state": "settling" if st in ("in-settlement", "waiting-for-settlement") else "settled"}
    if st == "active" and d.get("end_ts"):          # assumption: a non-zero end_timestamp on an active perp = its announced end
        return {"venue": "lt", "kind": "delist", "at": d["end_ts"], "source": "lighter:end_timestamp", "state": "announced"}
    if st == "active" and d.get("ro"):
        return {"venue": "lt", "kind": "reduce_only", "at": None, "source": "lighter:force_reduce_only", "state": "announced"}
    return None


def for_pair(p: dict, now: float, lt_det: dict, hl_delisted: set) -> dict | None:
    """The most urgent event of either leg: settled > settling > due > announced; then one with a time; then the earliest time.
    A manual event takes the API's state when the API already shows that leg settled."""
    ln, hn = p["lt"]["name"], p["hl"]["name"]
    api_lt = lt_event(lt_det.get(ln)) if lt_det else None
    api_hl = {"venue": "hl", "kind": "delist", "at": None, "source": "hl:isDelisted", "state": "settled"} if hn in hl_delisted else None
    cands = [e for e in (api_lt, api_hl) if e]
    for m in manual(now):
        if (m["venue"], m["market"]) not in (("lt", ln), ("hl", hn)):
            continue
        api = api_lt if m["venue"] == "lt" else api_hl
        if api and api["state"] in ("settled", "settling"):
            state = api["state"]
        else:
            state = "due" if m["at"] and now >= m["at"] else "announced"
        cands.append({"venue": m["venue"], "kind": m["kind"], "at": m["at"], "source": m["source"], "state": state})
    if not cands:
        return None
    best = min(cands, key=lambda e: (_RANK[e["state"]], e["at"] is None, e["at"] or 0, e["source"].startswith(("lighter:", "hl:"))))
    return {**best, "at": int(best["at"]) if best["at"] else None}


# ---- Telegram ---------------------------------------------------------------------------------------------------------------------------
FALLBACK = {
    "tg.settle.soon": "{sym} · {venue} settles this market {when}\nThat is in {left}. Positions still open then close at {venue}'s mark price, and every order on it, TP/SL too, is cancelled.\n\nIf you hold both legs, close them before that. Once one leg is settled, the other one has no hedge.\n\nAuto-close works only while __BRAND__ is open in your browser. Close both legs now, or keep that tab open with auto-close on.",
    "tg.settle.soon.button": "Close both legs",
    "tg.settle.soon.button_see": "See it on __BRAND__",
    "tg.settle.left": "{sym} · one leg left\n{venue} settled {sym}. Your {other} leg is still open with no hedge.\n\nTap below to close it on the site.",
    "tg.settle.left.button": "Close the other leg",
}
for _k, _v in FALLBACK.items():
    tg.FALLBACK.setdefault(_k, _v)


def vname(v: str) -> str:
    return "Lighter" if v == "lt" else "Hyperliquid"


def when_txt(at: float) -> str:
    t = time.gmtime(at)
    return time.strftime("%b ", t) + str(t.tm_mday) + time.strftime(", %H:%M UTC", t)


def left_txt(s: float) -> str:
    s = max(0, int(s))
    return f"{round(s / 3600)} h" if s >= 5400 else f"{max(1, round(s / 60))} min"


def stage_of(ev: dict, now: float) -> str | None:
    if ev["state"] == "settled":
        return "left"
    at = ev.get("at")
    if not at or ev["state"] != "announced":
        return None
    if at - 3600 <= now < at:
        return "1h"
    if at - 86400 <= now < at - 3600:
        return "24h"
    return None


def holders(key: str, now: float) -> dict[str, set]:
    """address -> the venues the positions cache shows it holding on this pair (empty set = only an open personal alert on it)."""
    out = POS.legs_by_key(key, HOLD_CACHE_S)
    try:
        for r in store.db().execute("SELECT DISTINCT address FROM user_alerts WHERE key=? AND ended_at IS NULL", (key,)):
            out.setdefault(r["address"], set())
    except Exception:                                 # no user_alerts table yet (watch.py not imported): positions only
        pass
    return out


def _link(key: str, close: bool) -> str:
    return f"{tg.site()}/app?pair={key}&close=1" if close else f"{tg.site()}/pair/{key}"


def step(pairs: list[dict], now: float | None = None) -> int:
    """One pass over the pairs with an event (live and last known). Returns how many Telegram messages were queued."""
    now = now or time.time()
    ev_pairs = [p for p in pairs if p.get("settle")]
    if not ev_pairs:
        return 0
    chats = {r["address"]: r for r in tg.chats()}
    if not chats:
        return 0
    tiers = TG.viewers(list(chats), cached=True)
    c = store.db()
    sent = 0
    for p in ev_pairs:
        ev, k = p["settle"], p["key"]
        stage = stage_of(ev, now)
        if not stage:
            continue
        at_k = 0 if stage == "left" else int(ev["at"])
        other = "hl" if ev["venue"] == "lt" else "lt"
        for addr, legs in holders(k, now).items():
            if addr not in chats or (tiers.get(addr) or {}).get("tier", "free") == "free":
                continue
            if stage == "left" and other not in legs:  # nothing left to close (or the server doesn't know): no «one leg left»
                continue
            if c.execute("SELECT 1 FROM settle_sent WHERE address=? AND key=? AND stage=? AND at=?", (addr, k, stage, at_k)).fetchone():
                continue
            c.execute("INSERT OR IGNORE INTO settle_sent (address, key, stage, at, sent_at) VALUES (?,?,?,?,?)", (addr, k, stage, at_k, int(now)))
            if stage == "left":
                msg = tg.s("tg.settle.left", sym=p["sym"], venue=vname(ev["venue"]), other=vname(other))
                btn = (tg.s("tg.settle.left.button"), _link(k, True))
            else:
                msg = tg.s("tg.settle.soon", sym=p["sym"], venue=vname(ev["venue"]), when=when_txt(ev["at"]), left=left_txt(ev["at"] - now))
                btn = (tg.s("tg.settle.soon.button"), _link(k, True)) if legs else (tg.s("tg.settle.soon.button_see"), _link(k, False))
            sent += bool(tg.enqueue(chats[addr]["chat"], msg, btn))
            log.info("SETTLE tg %s %s %s", stage, k, addr[:10])
    return sent
