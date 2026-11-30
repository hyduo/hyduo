"""The live engine: one cycle every CYCLE_S reads both venues, rebuilds the pairs and runs the public alert rules.
A second thread keeps the last 24 h of SETTLED hourly funding of every paired market (for stability and for «paid since the alert»).

Public alert rules (env, defaults below), the same for everyone — personal thresholds come with presets:
  fire   net >= FIRE_NET %/h, fees paid back within MAX_PAYBACK_H, both legs liquid (open interest >= MIN_OI, 24 h volume >= MIN_VOL),
         for CONFIRM cycles in a row; not within COOLDOWN_S of the same pair's last alert
  end    the spread flipped (diff <= 0 in the alert's direction: the preset stop) for END_CYCLES reads in a row, or net < FIRE_NET x
         END_RATIO for END_CYCLES reads in a row, or the market left one venue for MISSING_CYCLES cycles («market gone»; «not matched» when
         both markets are still listed but no longer pair, e.g. the price guard).
Nothing ends while a venue is stale (no fresh read for STALE_S): missing data is not a signal. Nothing FIRES unless both legs were read in
this very cycle: the pair's Hyperliquid dex and Lighter. A market missing because its whole HIP-3 dex did not answer is not
"gone" until the dex has been silent for DEX_GONE_S; a market missing from a dex that did answer ends after MISSING_CYCLES.

Data resilience:
  hour mark  the first SETTLE_S of every hour nothing fires and nothing fades or flips (S1). Both venues' predicted rate for the new hour is an
             average of only a few premium samples then and jumps: on a local run 69 of 213 alerts fired in minute :00 (1/60 expected), 29 live
             ones closed «flipped» in its first 2 minutes and 17 of those re-fired. The fire streak and the end counters start again after
             the window, because what they had counted was the previous hour's estimate. Market-gone counting and hold time are unaffected.
  confirm    «flipped» needs END_CYCLES reads in a row with the gap reversed, like «faded» (S2); a one-read reversal ends nothing.
  restart    cooldowns come back from the alerts table (MAX(ended_at) per key), so a restart never re-fires a pair inside COOLDOWN_S (S3).
             Streaks and end counters start from zero on purpose: that can only delay a fire or an end, never repeat one.
  dexes      every HIP-3 dex that passed the check (_qualify) is read every cycle and has its own health in `dex` (S4/S5). A dex that fails
             keeps its last good markets for STALE_S (its pairs carry fresh=False; the API marks them stale), its alerts end only after
             DEX_GONE_S of silence. Every other dex in perpDexs is read once per DEX_PROBE_S and costs nothing in between.
  sanity     a dex answering 0 markets, or under MIN_SHARE of its last good count, is a failed read (S10); a Lighter stream under LT_MIN_SHARE
             of the last good count is incomplete and falls back to REST, a short REST list is a failed read (S9). A short count becomes the
             new normal only after SHORT_ACCEPT_CYCLES short reads in a row (a real delisting).
  ends       an open alert is evaluated only on a pair whose both legs were read in this cycle (S11); a stale pair holds its counters, its
             last_* numbers and its peak.
  times      every read is stamped when it returned, and staleness is checked at publication time, not at the start of the cycle (M2)."""
from __future__ import annotations

import logging
import os
import threading
import time

import pairs as P
import settle as SETTLE
import store
import tokengate
import venues as V

log = logging.getLogger("hyduo")


def _env(k, d):
    try:
        return type(d)(os.environ.get(k, d))
    except ValueError:
        return d


CYCLE_S = _env("FT_CYCLE_S", 30)
REF_SIZE = 1000.0
FIRE_NET = _env("FT_FIRE_NET", 0.005)         # %/h ($0.05 an hour on $1,000 a leg)
MAX_PAYBACK_H = _env("FT_MAX_PAYBACK_H", 12.0)
MIN_OI = _env("FT_MIN_OI", 100_000.0)
MIN_VOL = _env("FT_MIN_VOL", 100_000.0)
CONFIRM = 2
END_RATIO = 0.5
END_CYCLES = 3
MISSING_CYCLES = 20
COOLDOWN_S = 1800
STALE_S = 180
DEX_GONE_S = 3600                             # a whole dex unread this long -> its open alerts end as "market gone"
DEX_REFRESH_S = 600
DEX_PROBE_S = _env("FT_DEX_PROBE_S", 1800)    # a HIP-3 dex that did not pass the check is read again this often; a live one re-checked as often
PROBE_RETRIES = 3                             # a check read that fails (not answered) is retried next cycle this many times
DETAILS_REFRESH_S = 300
DETAILS_UNKNOWN_S = 60                        # a symbol on the stream that orderBookDetails does not know: refresh them this soon (M7)
HIST_H = 24
SETTLE_S = _env("FT_SETTLE_S", 300)           # after each hour mark: no fires, no fades / flips
LIVE_AGE_S = 2 * CYCLE_S + 30                 # a venue / pair read longer ago than this is not «live» (API ok:false, stale:true)
MIN_SHARE = 0.5                               # a dex read under half its last good market count is a failed read (S10)
LT_MIN_SHARE = 0.8                            # a Lighter read under 80 % of its last good count is incomplete (S9)
SHORT_ACCEPT_CYCLES = 10                      # ... unless it stays that short this many cycles in a row (a real delisting)
LAST_KNOWN_S = 86400                          # pairs remembered after they leave the feed (positions, /api/pair «last»)


def settling(now: float) -> bool:
    """The first SETTLE_S after an hour mark."""
    return SETTLE_S > 0 and (now % 3600) < SETTLE_S


def settle_until(now: float) -> float | None:
    return (now // 3600) * 3600 + SETTLE_S if settling(now) else None


def end_step(below: dict, flip: dict, k, dn: float, line: float, flip_ends: bool = True) -> str | None:
    """One fresh read of an open alert. «flipped» after END_CYCLES reads in a row with the gap reversed (dn <= 0; only when flip_ends),
    «faded» after END_CYCLES reads in a row under line x END_RATIO (a reversed gap is under it too)."""
    if dn < line * END_RATIO:
        below[k] = below.get(k, 0) + 1
    else:
        below.pop(k, None)
    if dn <= 0:
        flip[k] = flip.get(k, 0) + 1
    else:
        flip.pop(k, None)
    if flip_ends and flip.get(k, 0) >= END_CYCLES:
        return "flipped"
    if below.get(k, 0) >= END_CYCLES:
        return "faded"
    return None


def dir_net(long: str, f_hl: float, f_lt: float) -> float:
    """The spread in a fixed direction: what the short leg earns minus what the long leg pays, %/h."""
    return (f_lt - f_hl) if long == "hl" else (f_hl - f_lt)


def dex_of(hl_name: str) -> str:
    return hl_name.split(":", 1)[0] if ":" in hl_name else ""


class Engine:
    def __init__(self):
        self.lock = threading.Lock()
        self.pairs: list[dict] = []
        self.by_key: dict[str, dict] = {}
        self.last_known: dict[str, dict] = {}         # key -> the pair as last built (with read_at), LAST_KNOWN_S
        self.at = 0.0
        self.venue = {"hl": {"ok_at": 0.0, "err": None, "markets": 0, "markets_last": 0, "live": False},
                      "lt": {"ok_at": 0.0, "err": None, "markets": 0, "markets_last": 0, "source": None, "live": False}}   # live = read in the last cycle
        self.dex: dict[str, dict] = {}                # dex -> {name, ok_at, err, markets, live}: per-dex health
        self._hl_now: set[str] = set()               # dexes read in THIS cycle
        self._lt_now = False
        self._hl: dict[str, list[dict]] = {}          # dex -> markets (last good)
        self._hl_at: dict[str, float] = {}
        self._hl_good_n: dict[str, int] = {}          # dex -> market count of its last good read
        self._hl_short: dict[str, int] = {}           # dex -> short reads in a row
        self._hl_names: set[str] = set()              # every HL market name read in THIS cycle (for «not matched»)
        self._dexes: dict[str, str] = {"": "Hyperliquid"}
        self._dexes_at = 0.0
        self._live_dex: set[str] = set()              # HIP-3 dexes that passed the check: read every cycle
        self._probe: dict[str, tuple] = {}            # dex -> (markets, read_at) read THIS cycle for the check, not live yet
        self._probed_at: dict[str, float] = {}        # dex -> its last completed check
        self._probed_n: dict[str, int] = {}           # dex -> market count of its last failed check (for the log)
        self._probe_err: dict[str, int] = {}          # dex -> check reads failed in a row
        self._recheck_at = 0.0                        # last re-check of the live dexes
        self._lt_stats: dict = {}
        self._bn: dict = {}                          # Binance: a third rate on the HL↔LT pairs (option, 17.11)
        self._bn_at = 0.0
        self.bn_err: str | None = None
        self._bn_fail_at = 0.0
        self._lt_det: dict = {}
        self._lt_det_at = 0.0
        self._lt_good_n = 0
        self._lt_short = 0
        self._streak: dict[str, int] = {}
        self._below: dict[str, int] = {}
        self._flip: dict[str, int] = {}
        self._missing: dict[str, int] = {}
        self._last_end: dict[str, float] = {}
        self._seeded = False
        self.cycles = 0
        self.hist_at = 0.0
        self.hist_busy = False
        self.after_cycle = []                         # callbacks(pairs, now) run after each good cycle (personal alerts, watch.py)

    # ---- reading the venues ----------------------------------------------------------------------------------------------------------
    def _short_read(self, n: int, good: int, short_n: int, share: float) -> str | None:
        """None = a believable count; else why not ("empty" / "short")."""
        if n <= 0:
            return "empty"
        if good and n < good * share and short_n + 1 < SHORT_ACCEPT_CYCLES:
            return "short"
        return None

    def _read_hl(self, now: float):
        if now - self._dexes_at > DEX_REFRESH_S:
            try:
                self._dexes = V.hl_dexes()
                self._dexes_at = now
            except Exception as e:
                log.warning("hl perpDexs: %s", e)
        errs = []
        self._hl_now = set()
        self._probe = {}
        self._live_dex &= set(self._dexes)            # a dex gone from perpDexs or excluded by FT_HL_DEXES is no longer read
        for dx in [""] + sorted(self._live_dex):      # every live dex, every cycle (one failed fetch cost 10 min)
            name = self._dexes.get(dx, dx)
            st = self.dex.setdefault(dx, {"name": name, "ok_at": 0.0, "err": None, "markets": 0, "live": False})
            st["name"] = name
            try:
                ms = V.hl_markets(dx, name)
                bad = self._short_read(len(ms), self._hl_good_n.get(dx, 0), self._hl_short.get(dx, 0), MIN_SHARE)
                if bad:
                    self._hl_short[dx] = self._hl_short.get(dx, 0) + (bad == "short")
                    raise OSError(f"{bad}: {len(ms)} markets, last good {self._hl_good_n.get(dx, 0)}")
                t = time.time()
                self._hl[dx] = ms
                self._hl_at[dx] = t
                self._hl_good_n[dx] = len(ms)
                self._hl_short.pop(dx, None)
                self._hl_now.add(dx)
                st.update(ok_at=t, err=None, markets=len(ms), live=True)
            except Exception as e:
                code = "rate_limited" if isinstance(e, V.RateLimited) else str(e).split(":", 1)[0] if str(e).startswith(("empty", "short")) else "down"
                st.update(err=code, live=False)
                errs.append(f"{dx or 'main'}: {e}")
        for dx in sorted(self._dexes):                # the check: dexes not live yet, once per DEX_PROBE_S (_qualify decides)
            if dx and dx not in self._live_dex and now - self._probed_at.get(dx, 0.0) > DEX_PROBE_S:
                try:
                    self._probe[dx] = (V.hl_markets(dx, self._dexes[dx]), time.time())
                except V.RateLimited:
                    pass                              # not checked: tried again next cycle
                except Exception as e:                # tried again next cycle, after PROBE_RETRIES failures in a row at the next check
                    self._probe_err[dx] = self._probe_err.get(dx, 0) + 1
                    if self._probe_err[dx] >= PROBE_RETRIES:
                        self._probed_at[dx], self._probe_err[dx] = now, 0
                    log.info("hl dex %r: check read failed: %s", dx, e)
        for dx in list(self.dex):                     # a dex no longer live: no health, no markets (its _hl_at stays for DEX_GONE_S)
            if dx and dx not in self._live_dex:
                self.dex.pop(dx, None)
                self._hl.pop(dx, None)
        if errs:
            log.warning("hl: %s", "; ".join(errs)[:300])
        main_now = "" in self._hl_now                 # down = the main dex did not read in THIS cycle, not "within STALE_S"
        if main_now:
            self.venue["hl"]["ok_at"] = self._hl_at[""]
        self.venue["hl"]["live"] = main_now
        self.venue["hl"]["err"] = None if not errs else ("partial" if main_now else "down")
        self.venue["hl"]["markets_last"] = sum(self._hl_good_n.get(dx, 0) for dx in {""} | self._live_dex)
        self._hl_names = {m["name"] for dx in self._hl_now for m in self._hl.get(dx, [])}

    def _qualify(self, now: float):
        """The HIP-3 check, against this cycle's Lighter read: a dex is live while at least one of its markets pairs (hl_markets keeps only
        listed, trading markets with a funding rate and a mark price; pairs.build needs a Lighter twin inside the price guard). A dex read
        for the check that passes joins this very cycle; one that does not is read again after DEX_PROBE_S. Every DEX_PROBE_S the live dexes
        read in this cycle are checked again, and a dex with no pair left stops being read. Without a Lighter read nothing is decided."""
        if not self._lt_now or not self._lt_stats:
            return
        for dx, (ms, t) in self._probe.items():
            self._probed_at[dx] = now
            self._probe_err.pop(dx, None)
            n = len(P.build(ms, self._lt_stats, self._lt_det, REF_SIZE)) if ms else 0
            if not n:
                if self._probed_n.get(dx) != len(ms):      # logged when the count changes, not every check
                    log.info("hl dex %r: %d markets, none pairs with Lighter: not read until the next check", dx, len(ms))
                self._probed_n[dx] = len(ms)
                continue
            name = self._dexes.get(dx, dx)
            self._live_dex.add(dx)
            self._hl[dx], self._hl_at[dx], self._hl_good_n[dx] = ms, t, len(ms)
            self._hl_short.pop(dx, None)
            self._hl_now.add(dx)
            self.dex[dx] = {"name": name, "ok_at": t, "err": None, "markets": len(ms), "live": True}
            self._hl_names |= {m["name"] for m in ms}
            self.venue["hl"]["markets_last"] += len(ms)
            log.info("hl dex %r (%s): %d markets, %d pairs with Lighter: read every cycle", dx, name, len(ms), n)
        self._probe = {}
        if now - self._recheck_at > DEX_PROBE_S:
            self._recheck_at = now
            for dx in sorted(self._live_dex):         # read fine with no pair left, or answering 0 markets (a dex that is down stays)
                if (dx in self._hl_now and not P.build(self._hl.get(dx, []), self._lt_stats, self._lt_det, REF_SIZE)) or (
                        dx not in self._hl_now and (self.dex.get(dx) or {}).get("err") == "empty"):
                    self._live_dex.discard(dx)
                    self._probed_at[dx] = now
                    self.dex.pop(dx, None)
                    self._hl.pop(dx, None)
                    self._hl_now.discard(dx)
                    log.info("hl dex %r: no market pairs with Lighter any more: not read until the next check", dx)
        V.HL_LIVE.clear()
        V.HL_LIVE.update(self._live_dex)

    def _lt_base(self) -> int:
        return self._lt_good_n or sum(1 for d in self._lt_det.values() if d.get("active"))

    def _read_lt(self, now: float):
        self._lt_now = False
        # u1-guard: for HOT_S after an announced Lighter delisting time, details every DETAILS_UNKNOWN_S (to see the leg settle soon)
        every = DETAILS_UNKNOWN_S if SETTLE.hot(now) else DETAILS_REFRESH_S
        if now - self._lt_det_at > every or not self._lt_det:
            try:
                self._lt_det = V.lt_details()
                self._lt_det_at = now
            except Exception as e:
                log.warning("lighter orderBookDetails: %s", e)
        base = self._lt_base()
        try:
            st = V.lt_stats_ws(expect=max(50, int(len(self._lt_det) * 0.95)))
            if len(st) < 20 or self._short_read(len(st), base, self._lt_short, LT_MIN_SHARE):
                raise OSError(f"only {len(st)} markets on the stream, last good {base}")     # incomplete
            src = "stream"
        except Exception as e:
            log.warning("lighter stream: %s; REST fallback", e)
            try:
                st = V.lt_stats_rest()
                bad = self._short_read(len(st), base, self._lt_short, LT_MIN_SHARE)
                if bad:
                    self._lt_short += bad == "short"
                    raise OSError(f"{bad}: {len(st)} markets on REST, last good {base}")
                for k, v in st.items():                    # no price / OI / volume in the REST rate list: take them from orderBookDetails
                    d = self._lt_det.get(k) or {}
                    v.update(px=d.get("px"), oi=d.get("oi"), vol=d.get("vol"))
                src = "rest"
            except Exception as e2:
                self.venue["lt"].update(err="down", source=None, live=False)
                log.warning("lighter rest: %s", e2)
                return
        if any(k not in self._lt_det for k in st) and now - self._lt_det_at > DETAILS_UNKNOWN_S:   # a new market: details now (M7)
            try:
                self._lt_det = V.lt_details()
                self._lt_det_at = now
            except Exception as e:
                log.warning("lighter orderBookDetails: %s", e)
        self._lt_stats = st
        self._lt_good_n = len(st)
        self._lt_short = 0
        self._lt_now = True
        self.venue["lt"].update(ok_at=time.time(), err=None, source=src, live=True, markets_last=len(st))

    def _read_bn(self):
        if self.bn_err and time.time() - self._bn_fail_at < 120:     # Binance failed: try again in 2 min, never slow the HL↔LT cycle twice
            return
        try:
            self._bn = V.bn_markets()
            self._bn_at = time.time()
            self.bn_err = None
        except Exception as e:                       # Binance down or slow: the HL↔LT cycle goes on, the column shows «—»
            self.bn_err = "down"
            self._bn_fail_at = time.time()
            log.warning("binance: %s", e)

    # ---- one cycle -------------------------------------------------------------------------------------------------------------------
    def cycle(self):
        now = time.time()
        self._read_hl(now)
        self._read_lt(now)
        self._qualify(now)
        self._read_bn()
        t = time.time()                              # staleness at publication, not at the cycle's start (M2: a 50 s cycle published 226 s data)
        hl_fresh = t - self.venue["hl"]["ok_at"] < STALE_S
        lt_fresh = t - self.venue["lt"]["ok_at"] < STALE_S
        hl_all = [m for dx, ms in self._hl.items() if t - self._hl_at.get(dx, 0) < STALE_S for m in ms]
        built = P.build(hl_all, self._lt_stats, self._lt_det, REF_SIZE) if hl_fresh and lt_fresh else []
        lt_at = self.venue["lt"]["ok_at"]
        for p in built:                              # both legs read in this cycle: only such a pair may fire, fade or flip
            dx = p["hl"]["dex"]
            p["fresh"] = self._lt_now and dx in self._hl_now
            p["hl"]["read_at"] = self._hl_at.get(dx, 0.0)
            p["lt"]["read_at"] = lt_at
            p["read_at"] = min(p["hl"]["read_at"], lt_at)
        bn = self._bn if t - self._bn_at < STALE_S else {}
        for p in built:                              # Binance never decides anything: shown only, never in the key, alerts or one-click
            p["bn"] = P.bn_match(p, bn)
        lk = dict(self.last_known)
        for p in built:
            lk[p["key"]] = p
        lk = {k: p for k, p in lk.items() if t - p["read_at"] < LAST_KNOWN_S}
        # u1-guard: the delist / settle event of each leg (settle.py), on live AND last known pairs (a settled leg leaves the feed, its
        # pair stays in last_known for the cabinet's «one leg left»). Read from data this cycle already has; never breaks the cycle.
        hl_del = V.hl_delisted()
        for p in lk.values():
            try:
                p["settle"] = SETTLE.for_pair(p, t, self._lt_det, hl_del)
            except Exception:
                p["settle"] = None
                log.exception("settle %s", p.get("key"))
        with self.lock:
            self.pairs = built
            self.by_key = {p["key"]: p for p in built}
            self.last_known = lk
            self.at = t
            self.venue["hl"]["markets"] = len(hl_all)
            self.venue["lt"]["markets"] = len(self._lt_stats)
            self.cycles += 1
        if hl_fresh and lt_fresh and built:
            self._alerts(t, built)
            for fn in self.after_cycle:
                try:
                    fn(built, t)
                except Exception:
                    log.exception("after_cycle")

    def dex_health(self) -> dict:
        with self.lock:
            return {dx: dict(v) for dx, v in self.dex.items()}

    # ---- alerts ----------------------------------------------------------------------------------------------------------------------
    @staticmethod
    def eligible(p: dict) -> bool:
        return p["liq"] >= MIN_OI and p["vol_min"] >= MIN_VOL

    @staticmethod
    def hot(p: dict) -> bool:
        return p["net"] >= FIRE_NET and p["payback_h"] is not None and p["payback_h"] <= MAX_PAYBACK_H

    def seed_cooldowns(self, now: float):
        """Once per process: the cooldown of every pair that ended within COOLDOWN_S, from the alerts table."""
        if self._seeded:
            return
        self._seeded = True
        try:
            for r in store.db().execute("SELECT key, MAX(ended_at) AS t FROM alerts WHERE ended_at > ? GROUP BY key", (int(now) - COOLDOWN_S,)):
                self._last_end[r["key"]] = max(self._last_end.get(r["key"], 0.0), float(r["t"]))
        except Exception:
            log.exception("seed cooldowns")

    def _alerts(self, now: float, built: list[dict]):
        c = store.db()
        self.seed_cooldowns(now)
        settle = settling(now)
        opened = {r["key"]: dict(r) for r in c.execute("SELECT * FROM alerts WHERE ended_at IS NULL")}
        seen = set()
        for p in built:
            k = p["key"]
            seen.add(k)
            a = opened.get(k)
            fresh = p.get("fresh", True)
            if a:
                self._missing.pop(k, None)
                if not fresh:                         # a leg not read this cycle: no end, no last_*, no peak from old numbers (S11)
                    continue
                dn = dir_net(a["long"], p["hl"]["f"], p["lt"]["f"])
                reason = None
                if settle:                            # the hour's first minutes: the estimate is noise, count nothing (S1)
                    self._below.pop(k, None)
                    self._flip.pop(k, None)
                else:
                    reason = end_step(self._below, self._flip, k, dn, FIRE_NET)
                if reason:
                    self._end(a, now, reason, p)
                else:
                    c.execute("UPDATE alerts SET last_net=?, last_f_hl=?, last_f_lt=?, last_at=?, peak_net=MAX(peak_net, ?) WHERE id=?",
                              (dn, p["hl"]["f"], p["lt"]["f"], int(now), a["peak_net"] if settle else dn, a["id"]))
                continue
            if not fresh:                             # a leg not read this cycle: hold the streak as it is, neither count nor reset
                continue
            if settle:                                # the streak restarts after the window (it counted the previous hour's estimate)
                self._streak.pop(k, None)
                continue
            # u1-guard: a pair with an announced (or done) delisting / settlement / reduce-only leg opens no new alert
            if self.eligible(p) and self.hot(p) and not p.get("settle") and now - self._last_end.get(k, 0) >= COOLDOWN_S:
                self._streak[k] = self._streak.get(k, 0) + 1
                if self._streak[k] >= CONFIRM:
                    self._fire(now, p)
                    self._streak.pop(k, None)
            else:
                self._streak.pop(k, None)
        for k, a in opened.items():
            if k not in seen:
                if self.gone(a["hl_name"], now, key=k):
                    self._end(a, now, self.gone_reason(a["hl_name"], a["lt_sym"]), None)

    def dex_read_now(self, hl_name: str) -> bool:
        return dex_of(hl_name) in self._hl_now

    def gone(self, hl_name: str, now: float, missing: dict | None = None, key=None) -> bool:
        """One more cycle without this market. Counts only when its dex answered this cycle (and Lighter did); a dex that is down as a whole
        ends its alerts only after DEX_GONE_S of silence (a dex outage is not «market gone» after 10 min)."""
        missing = self._missing if missing is None else missing
        key = hl_name if key is None else key
        dx = dex_of(hl_name)
        if dx in self._hl_now and self._lt_now:
            missing[key] = missing.get(key, 0) + 1
            return missing[key] >= MISSING_CYCLES
        return now - self._hl_at.get(dx, now) > DEX_GONE_S

    def gone_reason(self, hl_name: str, lt_sym: str) -> str:
        """Both markets still listed and trading but no longer paired (price guard, M4) -> «not matched»; else «market gone»."""
        d = self._lt_det.get(lt_sym) or {}
        if self._lt_now and hl_name in self._hl_names and lt_sym in self._lt_stats and d.get("active"):
            return "not matched"
        return "market gone"

    def _fire(self, now: float, p: dict):
        store.db().execute(
            """INSERT INTO alerts (key, sym, label, cls, hl_name, hl_venue, lt_sym, long, short, f_hl, f_lt, net, payback_h, fees_pct, liq,
               fired_at, peak_net, last_net, last_f_hl, last_f_lt, last_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (p["key"], p["sym"], p["label"], p["cls"], p["hl"]["name"], p["hl"]["venue"], p["lt"]["name"], p["long"], p["short"],
             p["hl"]["f"], p["lt"]["f"], p["net"], p["payback_h"], p["fees_pct"], p["liq"], int(now), p["net"], p["net"],
             p["hl"]["f"], p["lt"]["f"], int(now)))
        log.info("ALERT %s long %s net %.4f%%/h payback %.1fh", p["key"], p["long"], p["net"], p["payback_h"] or -1)

    def _end(self, a: dict, now: float, reason: str, p: dict | None):
        if p:
            store.db().execute("UPDATE alerts SET ended_at=?, end_reason=?, last_net=?, last_f_hl=?, last_f_lt=?, last_at=? WHERE id=?",
                               (int(now), reason, dir_net(a["long"], p["hl"]["f"], p["lt"]["f"]), p["hl"]["f"], p["lt"]["f"], int(now), a["id"]))
        else:
            store.db().execute("UPDATE alerts SET ended_at=?, end_reason=? WHERE id=?", (int(now), reason, a["id"]))
        self._last_end[a["key"]] = now
        self._below.pop(a["key"], None)
        self._flip.pop(a["key"], None)
        self._missing.pop(a["key"], None)
        log.info("END %s %s", a["key"], reason)

    # ---- settled history -------------------------------------------------------------------------------------------------------------
    def history_pass(self):
        """Fetch settled hourly funding for every paired market that is behind (last stored hour < the last whole hour)."""
        self.hist_busy = True
        try:
            now = time.time()
            last_hour = int(now // 3600) * 3600
            since = last_hour - HIST_H * 3600
            with self.lock:
                ps = list(self.pairs)
            c = store.db()
            open_keys = {r["key"] for r in c.execute("SELECT key FROM alerts WHERE ended_at IS NULL OR ended_at > ?", (int(now) - 86400,))}
            ps.sort(key=lambda p: (p["key"] not in open_keys, not self.eligible(p), -p["net"]))
            done_hl, done_lt = set(), set()
            for p in ps:
                h, l = p["hl"], p["lt"]
                if h["name"] not in done_hl:
                    done_hl.add(h["name"])
                    t = store.last_paid_ts("hl", h["name"])
                    if t is None or t < last_hour:
                        try:
                            store.put_paid("hl", h["name"], V.hl_history(h["name"], (max(since, (t or since) + 1)) * 1000))
                        except Exception as e:
                            log.warning("hl history %s: %s", h["name"], e)
                if l["name"] not in done_lt:
                    done_lt.add(l["name"])
                    t = store.last_paid_ts("lt", l["name"])
                    if t is None or t < last_hour:
                        try:
                            store.put_paid("lt", l["name"], V.lt_history(l["id"], max(since, (t or since) + 1), int(now)))
                        except Exception as e:
                            log.warning("lighter history %s: %s", l["name"], e)
            store.prune(int(now) - 3 * 86400)
            for t in ("alerts", "user_alerts"):            # the API serves 7 days; keep 30
                try:
                    c.execute(f"DELETE FROM {t} WHERE ended_at IS NOT NULL AND fired_at < ?", (int(now) - 30 * 86400,))
                except Exception:
                    pass
            self.hist_at = time.time()
        finally:
            self.hist_busy = False

    # ---- threads ---------------------------------------------------------------------------------------------------------------------
    def run_cycles(self):
        while True:
            t0 = time.time()
            try:
                self.cycle()
            except Exception:
                log.exception("cycle")
            time.sleep(max(1.0, CYCLE_S - (time.time() - t0)))

    def run_history(self):
        while not self.pairs:
            time.sleep(2)
        while True:
            try:
                self.history_pass()
            except Exception:
                log.exception("history")
            now = time.time()
            nxt = (now // 3600 + 1) * 3600 + 90               # 90 s after each hour mark, when both venues have settled it
            time.sleep(max(30.0, nxt - now))

    def eth_usd(self) -> float | None:
        """ETH in dollars for the token price: Hyperliquid's ETH mark from the last good read."""
        if time.time() - self._hl_at.get("", 0) > STALE_S:
            return None
        return next((m["px"] for m in self._hl.get("", []) if m["name"] == "ETH"), None)

    def start(self):
        threading.Thread(target=self.run_cycles, name="cycles", daemon=True).start()
        threading.Thread(target=tokengate.run_sampler, args=(self.eth_usd,), name="price", daemon=True).start()
        threading.Thread(target=self.run_history, name="history", daemon=True).start()


# ---- read side: what the API serves --------------------------------------------------------------------------------------------------

def spread_hours(p_or_a: dict, since: int) -> list[dict]:
    """Settled hours of one pair in a fixed direction (long leg, short leg): [{ts, f_hl, f_lt, net}] with net = short - long."""
    hl_name = p_or_a["hl"]["name"] if "hl" in p_or_a else p_or_a["hl_name"]
    lt_sym = p_or_a["lt"]["name"] if "lt" in p_or_a else p_or_a["lt_sym"]
    long = p_or_a["long"]
    a, b = store.paid("hl", hl_name, since), store.paid("lt", lt_sym, since)
    out = []
    for ts in sorted(set(a) & set(b)):
        fh, fl = a[ts], b[ts]
        net = dir_net(long, fh, fl)
        out.append({"ts": ts, "f_hl": fh, "f_lt": fl, "net": net})
    return out


def stability(p: dict, now: float) -> dict:
    hrs = spread_hours(p, int(now // 3600) * 3600 - HIST_H * 3600 + 1)
    if not hrs:
        return {"hours": 0, "held": 0, "avg": None, "sum": None}
    return {"hours": len(hrs), "held": sum(1 for h in hrs if h["net"] > 0), "avg": sum(h["net"] for h in hrs) / len(hrs),
            "sum": sum(h["net"] for h in hrs)}


def alert_paid(a: dict, now: float) -> dict:
    """Settled funding since the alert, as if both legs were opened at the alert: hour marks after fired_at up to the end."""
    end = a["ended_at"] or now
    hrs = [h for h in spread_hours(a, int(a["fired_at"]) + 1) if h["ts"] <= end]
    due = int(end // 3600) - int(a["fired_at"] // 3600)                  # hour marks passed since the alert
    s = sum(h["net"] for h in hrs)
    return {"payments": len(hrs), "due": max(0, due), "sum": s, "fees_pct": a["fees_pct"], "after_fees": s - a["fees_pct"]}
