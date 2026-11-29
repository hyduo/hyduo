"""Personal alerts: every signed-in account's MAIN preset is run against the live pairs each engine cycle (the public rules only drive the
public feed). Same lifecycle as the public alerts (engine.py): fire after CONFIRM cycles in a row, end when the gap flips (the preset's stop,
diff <= 0), fades under half the preset's threshold for END_CYCLES cycles, or the market is gone for MISSING_CYCLES. A pair re-fires for the
same account no sooner than COOLDOWN_S after it ended.
Telegram gets the fire and the end, for Holder and up; Free sees its personal alerts in the cabinet with the
Free delay. Accounts are the wallets that signed in within ACTIVE_S.

The step never waits on the network: tiers come from tokengate's cache (the "tiers" thread refreshes it), Telegram messages
go onto tg's queue and the "tg-send" worker sets user_alerts.tg after a successful send. A pair fires only when both of its legs were read
in this cycle (p["fresh"]).
Hold time (Whale): when the account's main preset has hold_h > 0, an open personal alert older than hold_h ends with
end_reason "hold"; hold_at records it and Telegram gets «hold time reached» with the «Close both» button. /api/me/alerts carries
hold_due_at for open alerts so the open tab can close both legs itself.
Data resilience (the same rules as engine.py): nothing fires, fades or flips in the first SETTLE_S of an hour (S1); «flipped»
needs END_CYCLES reads in a row (S2); cooldowns come back from user_alerts after a restart, so Telegram never gets a second «new alert»
inside COOLDOWN_S (S3); an open alert is evaluated only on a pair read in this cycle (S11), user_alerts.last_at says when that was;
«market gone» / «not matched» go to Telegram like any other end (M5).
Time and activation: a personal alert on a market that is already open in the public feed (same key, same long
leg) takes the public fired_at, so /app and /pair show one time for one event; own_at keeps when this account's alert opened (hold time
counts from it). An account activates when its main preset is first seen by this process or changes (sign-in, new main, edit): markets
that already match at that pass still open in the list when they confirm, but quietly, without a Telegram message, so a sign-in never
sends a burst of «new alert». Only markets that start matching after the activation go to Telegram. A restart re-activates every account
(open alerts are in the table and stay as they are)."""
from __future__ import annotations

import json
import logging
import math
import threading
import time

import engine as E
import positions as POS
import presets as PR
import store
import tg
import tokengate as TG

log = logging.getLogger("hyduo")
ACTIVE_S = 30 * 86400

store.db().executescript("""
CREATE TABLE IF NOT EXISTS accounts (address TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS user_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, address TEXT NOT NULL, preset_id TEXT NOT NULL,
  key TEXT NOT NULL, sym TEXT NOT NULL, label TEXT NOT NULL, cls TEXT NOT NULL, hl_name TEXT NOT NULL, hl_venue TEXT NOT NULL, lt_sym TEXT NOT NULL,
  long TEXT NOT NULL, short TEXT NOT NULL, f_hl REAL NOT NULL, f_lt REAL NOT NULL, net REAL NOT NULL, payback_h REAL, fees_pct REAL NOT NULL,
  size_usd REAL NOT NULL, fired_at INTEGER NOT NULL, ended_at INTEGER, end_reason TEXT, last_net REAL NOT NULL, tg INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS user_alerts_addr ON user_alerts (address, fired_at);
""")
for _col in ("hold_at INTEGER",                                                    # when the hold time was reached (Whale, hold_h)
             "last_at INTEGER",                                                   # the last read both legs of which were fresh (S11)
             "own_at INTEGER"):                                                   # when this account's alert opened (C-1); fired_at may be the public one
    try:
        store.db().execute("ALTER TABLE user_alerts ADD COLUMN " + _col)
    except Exception:
        pass                                                                      # already there

_streak: dict[tuple[str, str], int] = {}
_below: dict[tuple[str, str], int] = {}
_missing: dict[tuple[str, str], int] = {}
_flip: dict[tuple[str, str], int] = {}
_last_end: dict[tuple[str, str], float] = {}
_seeded = [False]
_armed: dict[str, str] = {}                          # address -> the main preset (id + body) this process activated it with (C-1)
_quiet: dict[str, set] = {}                          # address -> markets that already matched at activation: they open without Telegram


def seed_cooldowns(now: float) -> None:
    """Once per process: the cooldown of every (account, pair) that ended within COOLDOWN_S, from user_alerts."""
    if _seeded[0]:
        return
    _seeded[0] = True
    try:                                              # C-1, once: open personal alerts take the public time of the same open market
        c = store.db()
        c.execute("UPDATE user_alerts SET own_at=fired_at WHERE own_at IS NULL")
        c.execute("""UPDATE user_alerts SET fired_at=(SELECT a.fired_at FROM alerts a WHERE a.ended_at IS NULL AND a.key=user_alerts.key
                     AND a.long=user_alerts.long) WHERE ended_at IS NULL AND EXISTS (SELECT 1 FROM alerts a WHERE a.ended_at IS NULL
                     AND a.key=user_alerts.key AND a.long=user_alerts.long AND a.fired_at < user_alerts.fired_at)""")
    except Exception:
        log.exception("personal alerts: public time")
    try:
        for r in store.db().execute("SELECT address, key, MAX(ended_at) AS t FROM user_alerts WHERE ended_at > ? GROUP BY address, key",
                                    (int(now) - E.COOLDOWN_S,)):
            ak = (r["address"], r["key"])
            _last_end[ak] = max(_last_end.get(ak, 0.0), float(r["t"]))
    except Exception:
        log.exception("seed personal cooldowns")


def seen(address: str) -> None:
    now = int(time.time())
    store.db().execute("INSERT INTO accounts (address, first_seen, last_seen) VALUES (?, ?, ?) ON CONFLICT(address) DO UPDATE SET last_seen=?",
                       (address, now, now, now))


def tier(address: str) -> str:
    return TG.viewer(address)["tier"]


def value_usd(address: str) -> float | None:
    return TG.viewer(address).get("value_usd")


def active_accounts() -> list[str]:
    return [r["address"] for r in store.db().execute("SELECT address FROM accounts WHERE last_seen > ?", (int(time.time()) - ACTIVE_S,))]


def start_tiers() -> None:
    threading.Thread(target=TG.refresh_loop, args=(active_accounts,), name="tiers", daemon=True).start()


def _flag_tg(aid: int):
    return lambda: store.db().execute("UPDATE user_alerts SET tg=1 WHERE id=?", (aid,))


def hold_due(a: dict, pre: dict | None, tier_: str) -> int | None:
    """When an open personal alert reaches the main preset's hold time (Whale only), else None."""
    if not pre or tier_ != "whale" or not pre.get("hold_h"):
        return None
    try:
        h = float(pre["hold_h"])
    except (TypeError, ValueError):
        return None
    return int((a.get("own_at") or a["fired_at"]) + h * 3600) if math.isfinite(h) and h > 0 else None


def _fmt_pct(x: float) -> str:
    """A signed rate without the % sign: the bot templates carry it ("{hl_rate}% / h")."""
    return ("+" if x > 0 else "−" if x < 0 else "") + f"{abs(x):.4f}"


def _fmt_usd(x: float) -> str:
    a = abs(x)
    return ("−$" if x < 0 else "$") + (f"{a:,.0f}" if a >= 100 else f"{a:.2f}" if a >= 1 else f"{a:.3f}")


def _venue(p: dict, side: str) -> str:
    return "Lighter" if side == "lt" else ("Hyperliquid" if p["hl"]["venue"] == "Hyperliquid" else "Hyperliquid · " + p["hl"]["venue"])


def _link(pid: str, key: str) -> str:
    return f"{tg.site()}/app?preset={pid}&pair={key}"


def _alert_text(p: dict, pre: dict, stab: dict) -> str:
    return tg.s("tg.alert", sym=p["sym"], long_venue=_venue(p, p["long"]), short_venue=_venue(p, p["short"]),
                hl_rate=_fmt_pct(p["hl"]["f"]), lt_rate=_fmt_pct(p["lt"]["f"]), net_pct_h=_fmt_pct(p["net"]),
                usd_h=_fmt_usd(pre["size_usd"] * p["net"] / 100), size=_fmt_usd(pre["size_usd"]),
                payback_h=(f"{p['payback_h']:.1f}" if p["payback_h"] is not None else "—"),
                held=(f"{stab['held']}" if stab.get("hours") else "—"), preset=pre["name"])


def _ended_text(a: dict, reason: str, now: float) -> str:
    """The alert ended: the reason only. No "paid since the alert" sum."""
    why = tg.raw({"faded": "tg.ended.reason.faded", "flipped": "tg.ended.reason.flipped", "not matched": "tg.ended.reason.unmatched"}.get(reason, "tg.ended.reason.gone"))
    if why == "tg.ended.reason.unmatched":            # the copy has no own line for it yet: the «gone» one
        why = tg.raw("tg.ended.reason.gone")
    return tg.s("tg.ended.short", sym=a["sym"], reason=why)


def _ended_msg(addr: str, a: dict, reason: str, pre: dict, now: float) -> tuple[str, tuple[str, str]]:
    """The «ended» message and its button. «Close both legs» (link with &close=1) only when the wallet holds both legs of this market
    (positions cache); a flip with the stop on is then tg.stop_hit. Everyone else: the reason and «See it on __BRAND__»."""
    k = a["key"]
    if POS.hedged(addr, k):
        if reason == "flipped" and pre.get("stop_on_flip"):
            return tg.s("tg.stop_hit", sym=a["sym"]), (tg.s("tg.stop_hit.button"), _link(pre["id"], k) + "&close=1")
        return _ended_text(a, reason, now), (tg.s("tg.ended.button_close"), _link(pre["id"], k) + "&close=1")
    return _ended_text(a, reason, now), (tg.s("tg.ended.button"), _link(pre["id"], k))


def step(pairs: list[dict], now: float | None = None) -> int:
    """One pass after an engine cycle. Returns how many Telegram messages were queued. No network here."""
    now = now or time.time()
    c = store.db()
    seed_cooldowns(now)
    accts = [r["address"] for r in c.execute("SELECT address FROM accounts WHERE last_seen > ?", (int(now) - ACTIVE_S,))]
    if not accts or not pairs:
        return 0
    tiers = TG.viewers(accts, cached=True)            # the tiers thread keeps this cache warm; unknown -> Free
    chats = {r["address"]: r for r in tg.chats()}
    by_key = {p["key"]: p for p in pairs}
    try:                                              # open public alerts: key -> (long, fired_at), for the personal fired_at (C-1)
        pub = {r["key"]: (r["long"], int(r["fired_at"])) for r in c.execute("SELECT key, long, fired_at FROM alerts WHERE ended_at IS NULL")}
    except Exception:
        pub = {}
    sent = 0
    for addr in accts:                                # one account's bad data never stops the others
        try:
            sent += _step_account(c, addr, tiers, chats, by_key, pairs, now, pub)
        except Exception:
            STATS["account_errors"] += 1
            if _err_logged.get(addr, 0) < now - 3600:   # one traceback per account an hour, not one per cycle
                _err_logged[addr] = now
                log.exception("watch.step: account %s skipped this cycle", addr)
    return sent


STATS = {"account_errors": 0}
_err_logged: dict[str, float] = {}


def _sig(pre: dict) -> str:
    return json.dumps(pre, sort_keys=True, default=str)


def _step_account(c, addr: str, tiers: dict, chats: dict, by_key: dict, pairs: list[dict], now: float, pub: dict | None = None) -> int:
    sent = 0
    pre = PR.main_of(addr)
    if not pre:
        return 0
    sig = _sig(pre)
    first = _armed.get(addr) != sig                   # sign-in, a new main preset or an edit: this pass is the activation (C-1)
    if first:
        _armed[addr] = sig
        _quiet[addr] = set()
    quiet = _quiet.setdefault(addr, set())
    pub = pub or {}
    t = tiers[addr]["tier"]
    tg_on = addr in chats and t != "free"
    opened = {r["key"]: dict(r) for r in c.execute("SELECT * FROM user_alerts WHERE address=? AND ended_at IS NULL", (addr,))}
    thr = pre["threshold"]
    settle = E.settling(now)
    for k, a in opened.items():
        ak = (addr, k)
        p = by_key.get(k)
        due = hold_due(a, pre, t)
        if due is not None and now >= due:          # the preset's hold time: end the alert and tell Telegram to close both legs
            dn = E.dir_net(a["long"], p["hl"]["f"], p["lt"]["f"]) if p else a["last_net"]
            c.execute("UPDATE user_alerts SET ended_at=?, end_reason=?, last_net=?, hold_at=? WHERE id=?", (int(now), "hold", dn, int(now), a["id"]))
            _forget(ak, now)
            if tg_on and POS.hedged(addr, k):       # «hold time reached» only to someone who holds both legs
                sent += tg.enqueue(chats[addr]["chat"], tg.s("tg.hold.text", sym=a["sym"], h=f"{float(pre['hold_h']):g}"),
                                   (tg.s("tg.hold.button"), _link(pre["id"], k) + "&close=1"))
            continue
        if not p:
            if _gone(a["hl_name"], now, ak):
                reason = _ENG[0].gone_reason(a["hl_name"], a["lt_sym"]) if _ENG[0] is not None else "market gone"
                c.execute("UPDATE user_alerts SET ended_at=?, end_reason=? WHERE id=?", (int(now), reason, a["id"]))
                _forget(ak, now)
                if tg_on and a["tg"]:                 # the «new alert» went out, so the end does too (M5)
                    sent += tg.enqueue(chats[addr]["chat"], *_ended_msg(addr, a, reason, pre, now))
            continue
        _missing.pop(ak, None)
        if not p.get("fresh", True):                  # a leg not read this cycle: no end and no last_* from old numbers (S11)
            continue
        dn = E.dir_net(a["long"], p["hl"]["f"], p["lt"]["f"])
        val = dn if thr["kind"] == "pct" else pre["size_usd"] * dn / 100
        reason = None
        if settle:                                    # the hour's first minutes count nothing (S1)
            _below.pop(ak, None)
            _flip.pop(ak, None)
        else:
            reason = E.end_step(_below, _flip, ak, val, thr["value"], flip_ends=bool(pre["stop_on_flip"]))
        if reason:
            c.execute("UPDATE user_alerts SET ended_at=?, end_reason=?, last_net=?, last_at=? WHERE id=?", (int(now), reason, dn, int(now), a["id"]))
            _forget(ak, now)
            if tg_on and a["tg"]:
                sent += tg.enqueue(chats[addr]["chat"], *_ended_msg(addr, a, reason, pre, now))
        else:
            c.execute("UPDATE user_alerts SET last_net=?, last_at=? WHERE id=?", (dn, int(now), a["id"]))
    for p in pairs:
        k = p["key"]
        ak = (addr, k)
        if k in opened:
            continue
        ok = PR.matches(p, pre) and not p.get("settle") and now - _last_end.get(ak, 0) >= E.COOLDOWN_S   # u1-guard: no new alert on a settling pair
        if first and ok:                          # already matching when the account activated: opens quietly, whatever this pass reads
            quiet.add(k)
        if not p.get("fresh", True):              # a leg not read this cycle: neither count nor reset the streak
            continue
        if settle:                                # the streak restarts after the hour's settle window (S1)
            _streak.pop(ak, None)
            continue
        if ok:
            _streak[ak] = _streak.get(ak, 0) + 1
            if _streak[ak] < E.CONFIRM:
                continue
            _streak.pop(ak, None)
            silent = k in quiet
            quiet.discard(k)
            pl = pub.get(k)
            fired = pl[1] if pl and pl[0] == p["long"] and pl[1] <= now else int(now)   # the public time of the same open market
            cur = c.execute("""INSERT INTO user_alerts (address, preset_id, key, sym, label, cls, hl_name, hl_venue, lt_sym, long, short, f_hl, f_lt, net,
                         payback_h, fees_pct, size_usd, fired_at, last_net, tg, last_at, own_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                      (addr, pre["id"], k, p["sym"], p["label"], p["cls"], p["hl"]["name"], p["hl"]["venue"], p["lt"]["name"], p["long"], p["short"],
                       p["hl"]["f"], p["lt"]["f"], p["net"], p["payback_h"], p["fees_pct"], pre["size_usd"], int(fired), p["net"], 0, int(now), int(now)))
            if tg_on and not silent:                             # tg=1 is set by the worker once Telegram accepted it
                sent += tg.enqueue(chats[addr]["chat"], _alert_text(p, pre, E.stability(p, now)), (tg.s("tg.alert.button"), _link(pre["id"], k)),
                                   on_sent=_flag_tg(cur.lastrowid))
        else:
            _streak.pop(ak, None)
            quiet.discard(k)
    return sent


def _forget(ak, now: float) -> None:
    _last_end[ak] = now
    _below.pop(ak, None)
    _flip.pop(ak, None)
    _missing.pop(ak, None)


_ENG = [None]                                        # the running Engine (server sets it), for the dex-aware «market gone» rule


def _gone(hl_name: str, now: float, ak) -> bool:
    eng = _ENG[0]
    if eng is not None:
        return eng.gone(hl_name, now, _missing, ak)
    _missing[ak] = _missing.get(ak, 0) + 1
    return _missing[ak] >= E.MISSING_CYCLES


PAGE = 200
PAGE_MAX = 500


def alerts_of(address: str, now: float, delay_tier: str, pairs_by_key: dict | None = None, before: int | None = None,
              limit: int = PAGE, before_id: int | None = None) -> list[dict]:
    """The account's personal alerts (7 days, newest first); Free gets the Free delay. Every open alert is in the first page however many
    there are; ended ones come `limit` at a time, older pages with before=<fired_at>&before_id=<id> of the last ENDED one."""
    c = store.db()
    limit = max(1, min(int(limit), PAGE_MAX))
    since = int(now) - 7 * 86400
    if before is None:
        rows = [dict(r) for r in c.execute("SELECT * FROM user_alerts WHERE address=? AND ended_at IS NULL ORDER BY fired_at DESC", (address,))]
        rows += [dict(r) for r in c.execute("SELECT * FROM user_alerts WHERE address=? AND ended_at IS NOT NULL AND fired_at > ? "
                                            "ORDER BY fired_at DESC, id DESC LIMIT ?", (address, since, limit))]
    else:
        bid = 2 ** 62 if before_id is None else int(before_id)
        rows = [dict(r) for r in c.execute("SELECT * FROM user_alerts WHERE address=? AND ended_at IS NOT NULL AND fired_at > ? "
                                           "AND (fired_at < ? OR (fired_at = ? AND id < ?)) ORDER BY fired_at DESC, id DESC LIMIT ?",
                                           (address, since, int(before), int(before), bid, limit))]
    rows.sort(key=lambda a: (-a["fired_at"], -a["id"]))
    out = []
    pre = PR.main_of(address)
    # sizes: the $ of every alert in the list follow the CURRENT main preset size, the same size the cabinet prints
    # next to them, so a size change re-prices the list at once; `size_usd` stays the size at the alert (history), Telegram texts keep theirs
    size_now = float(pre["size_usd"]) if pre and float(pre.get("size_usd") or 0) > 0 else None
    for a in rows:
        d = TG.delay_s(delay_tier, a["cls"])
        if a["fired_at"] + d > now:          # Free sees a personal alert only after the Free delay
            continue
        sz = size_now or a["size_usd"]
        a["size_usd_now"] = sz
        a["usd_h"] = sz * a["net"] / 100                     # the gap at the alert, in $ on the current size
        p = (pairs_by_key or {}).get(a["key"])
        if a["ended_at"] is None and p:                      # live: the gap in the alert's direction now, and its dollars from the same number
            a["net_now"] = E.dir_net(a["long"], p["hl"]["f"], p["lt"]["f"])
            a["usd_h_now"] = sz * a["net_now"] / 100
            a["last_f_hl"], a["last_f_lt"] = p["hl"]["f"], p["lt"]["f"]                        # same names as the public log
            a["last_at"] = int(p.get("read_at") or now)      # when both legs were read, not «now» (S11/U4)
            a["payback_h_now"] = a["fees_pct"] / a["net_now"] if a["net_now"] > 0 else None
        if a["ended_at"] is None:                            # stale = these numbers are not from a live read (B1); at last read
            a["last_at"] = a.get("last_at") or a["fired_at"]
            a["age_s"] = max(0, int(now - a["last_at"]))
            a["stale"] = not (p and p.get("fresh", True)) or a["age_s"] > E.LIVE_AGE_S
        a["hold_due_at"] = hold_due(a, pre, delay_tier) if a["ended_at"] is None else None
        if d:
            a["delay_s"] = d
        out.append(a)
    return out
