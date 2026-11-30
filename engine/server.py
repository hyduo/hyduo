"""The web server: the public live feed (no sign-in), the cabinet API and the pages. Brand: FT_BRAND (tg.brand()).

  GET /api/state          counters, venue health, rules, every pair (sorted by net), the latest alert   (documents rebuilt once per cycle;
                          venue ok / age_s / stale, per-dex health, data_ok and per-pair age_s / stale are computed per answer)
  GET /api/alerts         the alert log, newest first: every open alert + 200 ended; ?before=<fired_at>&limit= pages back through 7 days
  GET /api/pair/{key}     one pair: live numbers, 24 settled hours, its alerts; pair null -> reason venue_down (+ last) | not_paired
  GET /healthz            200 while the engine cycles; 503 when the last cycle is older than 5 x CYCLE_S (a stuck engine thread)
The public views follow the viewer's tier: a signed-in Holder/Whale (Bearer token) gets "full", everyone else "free" — alerts
after the Free delay and, per pair, the live numbers as they were a delay ago. Without TOKEN_CA (gate open) everyone gets "full".
Everything else under web/ is static (see «static files» below); /pair/<key> serves the page itself."""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import re
import threading
import time
_slog = logging.getLogger("hyduo.free")
from collections import OrderedDict, deque
from urllib.parse import quote as _quote, unquote as _unquote, urlsplit
from contextlib import asynccontextmanager
from email.utils import formatdate, parsedate_to_datetime

logging.basicConfig(level=os.environ.get("FT_LOG", "INFO"), format="%(asctime)s %(levelname)s %(message)s")
import guard  # noqa: E402,F401  — production start guards run here, before anything opens the database

from fastapi import FastAPI, HTTPException, Request  # noqa: E402
from fastapi.responses import HTMLResponse, JSONResponse, Response  # noqa: E402
from starlette.middleware.gzip import GZipMiddleware  # noqa: E402
try:                                                  # Brotli: in requirements-lock.txt; without it everything stays gzip
    import brotli as _brotli  # noqa: E402
except ImportError:  # pragma: no cover
    _brotli = None
import html as _html  # noqa: E402

import ai as AI  # noqa: E402
import auth  # noqa: E402
import engine as E  # noqa: E402
import liq as LIQ  # noqa: E402
import positions as POS  # noqa: E402
import presets as PR  # noqa: E402
import settle as SETTLE  # noqa: E402
import store  # noqa: E402
import tg  # noqa: E402
import tokengate as TG  # noqa: E402
import watch  # noqa: E402

WEB = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "web"))
ONECLICK = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "oneclick"))
ENG = E.Engine()
watch._ENG[0] = ENG
STARTED = time.time()
_cache = {"cycle": -1, "hist": -1.0, "gen": 0, "docs": {}, "alerts": {}, "free_pairs": {}, "last_good": None}   # per view: "full" and "free"
_cache_lock = threading.Lock()
_KEY = re.compile(r"^[A-Za-z0-9_]{1,40}--[A-Za-z0-9]{1,24}$")


@asynccontextmanager
async def lifespan(_app):
    store.db()
    ENG.after_cycle.append(watch.step)
    ENG.after_cycle.append(lambda _ps, t: SETTLE.step(list(ENG.last_known.values()), t))   # u1-guard Telegram: 24 h / 1 h / one leg left
    ENG.start()
    watch.start_tiers()
    tg.start(lambda a: (PR.main_of(a) or {}).get("name"), watch.tier, watch.value_usd)
    LIQ.start(_live_pairs)                                     # u2-liq Telegram: polls only linked Holder+ wallets with a known leg
    threading.Thread(target=_watch, name="cache", daemon=True).start()
    threading.Thread(target=_warm, name="gzip-warm", daemon=True).start()
    yield


def _live_pairs() -> list[dict]:
    with ENG.lock:
        return list(ENG.pairs)


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=1024)       # dynamic JSON only; static files and /api/state carry their own gzip


def _r(x, n=6):
    return None if x is None else round(x, n)


def _pair_public(p: dict, stab: dict | None) -> dict:
    return {"key": p["key"], "sym": p["sym"], "label": p["label"], "cls": p["cls"],
            "hl": {"name": p["hl"]["name"], "venue": p["hl"]["venue"], "f": _r(p["hl"]["f"], 7), "px": p["hl"]["px"], "oi": round(p["hl"]["oi"]),
                   "vol": round(p["hl"]["vol"]), "taker": _r(p["hl"]["taker"], 5), "maxlev": p["hl"]["maxlev"], "read_at": _r(p["hl"].get("read_at"), 1)},
            "lt": {"name": p["lt"]["name"], "id": p["lt"]["id"], "f": _r(p["lt"]["f"], 7), "px": p["lt"]["px"], "oi": round(p["lt"]["oi"]), "vol": round(p["lt"]["vol"]),
                   "taker": _r(p["lt"]["taker"], 5), "maxlev": p["lt"]["maxlev"], "read_at": _r(p["lt"].get("read_at"), 1)},
            "bn": ({"sym": p["bn"]["sym"], "f": _r(p["bn"]["f"], 7), "int_h": p["bn"]["int_h"], "px": p["bn"]["px"], "vol": round(p["bn"]["vol"] or 0),
                    "taker": p["bn"]["taker"], "next": p["bn"]["next"]} if p.get("bn") else None),
            "long": p["long"], "short": p["short"], "net": _r(p["net"], 7), "fees_pct": _r(p["fees_pct"], 5), "payback_h": _r(p["payback_h"], 2),
            "liquid": E.Engine.eligible(p), "hot": E.Engine.hot(p),
            "fresh": bool(p.get("fresh", True)), "read_at": _r(p.get("read_at"), 1),     # both legs read in the last cycle / when
            "stab": {k: v for k, v in (stab or {}).items() if k in ("hours", "held")} if stab is not None else None,   # no 24 h "paid" sum
            "settle": p.get("settle")}                                   # u1-guard: {venue, kind, at, source, state} or null (settle.py)


def _alert_public(a: dict, now: float) -> dict:
    return {"id": a["id"], "key": a["key"], "sym": a["sym"], "label": a["label"], "cls": a["cls"], "hl_name": a["hl_name"], "hl_venue": a["hl_venue"],
            "lt_sym": a["lt_sym"], "long": a["long"], "short": a["short"], "f_hl": _r(a["f_hl"], 7), "f_lt": _r(a["f_lt"], 7), "net": _r(a["net"], 7),
            "payback_h": _r(a["payback_h"], 2), "fees_pct": _r(a["fees_pct"], 5), "fired_at": a["fired_at"], "ended_at": a["ended_at"],
            "end_reason": a["end_reason"], "peak_net": _r(a["peak_net"], 7), "last_net": _r(a["last_net"], 7), "last_f_hl": _r(a["last_f_hl"], 7),
            "last_f_lt": _r(a["last_f_lt"], 7), "last_at": a["last_at"],
            "payback_h_now": _r(a["fees_pct"] / a["last_net"], 2) if a["ended_at"] is None and a["last_net"] and a["last_net"] > 0 else None}
    # no dollar amounts on the site except alerts and the user's own profit — no "paid since the alert"


# ---- freshness at request time ------------------------------------------------------------------------------------------
# The cycle builds the documents; every answer adds what depends on the clock: venue ok/age_s/stale, per-dex health, data_ok, per-pair
# age_s/stale, per open alert age_s/stale. A stuck cycle thread therefore shows up in the next answer (ages grow, ok -> false at
# E.LIVE_AGE_S), not never. The serialized answer is kept for one second per view (_served) so a burst of requests costs one dump.
def _age(now: float, t) -> float | None:
    return max(0.0, now - t) if t else None


def _live(now: float) -> dict:
    """Venue health as of `now`. ok = read in the last cycle AND that read is younger than LIVE_AGE_S (cycle_s x 2 + 30)."""
    with ENG.lock:
        venue = json.loads(json.dumps(ENG.venue))
        dexes = {dx: dict(v) for dx, v in ENG.dex.items()}
        at = ENG.at

    def ok_age(v):
        a = _age(now, v.get("ok_at"))
        return bool(v.get("live")) and a is not None and a < E.LIVE_AGE_S, a

    def vstate(v: dict, extra: dict) -> dict:
        ok, a = ok_age(v)
        return {"ok": ok, "stale": not ok, "age_s": None if a is None else int(a), "as_of": v.get("ok_at") or None, "read_ever": bool(v.get("ok_at")),
                "markets": v["markets"], "markets_last": v.get("markets_last", 0), "err": v["err"], **extra}

    dex_doc, down = {}, []
    for dx in sorted(dexes):
        d = dexes[dx]
        ok, a = ok_age(d)
        dex_doc[dx or "main"] = {"name": d.get("name"), "ok": ok, "stale": not ok, "age_s": None if a is None else int(a), "as_of": d.get("ok_at") or None,
                                 "markets": d.get("markets", 0), "err": d.get("err")}
        if dx and not ok:
            down.append(dx)
    hl = vstate(venue["hl"], {"dexes": dex_doc, "down_dexes": down, "partial": bool(down)})
    lt = vstate(venue["lt"], {"source": venue["lt"].get("source")})
    cyc = _age(now, at)
    su = E.settle_until(now)
    return {"venues": {"hl": hl, "lt": lt}, "cycle_age_s": None if cyc is None else int(cyc),
            "engine_paused": cyc is None or cyc > E.LIVE_AGE_S,        # our own cycle stopped (not an exchange): «Our data stopped updating»
            "data_ok": hl["ok"] and lt["ok"] and cyc is not None and cyc < E.LIVE_AGE_S,
            "settle": {"active": su is not None, "until": su, "window_s": E.SETTLE_S}, "_dex_ok": {dx: v["ok"] for dx, v in dex_doc.items()}}


def _pair_live(p: dict, now: float) -> dict:
    a = _age(now, p.get("read_at"))
    return {**p, "age_s": None if a is None else int(a), "stale": not p.get("fresh", True) or a is None or a > E.LIVE_AGE_S}


def _alert_live(a: dict, now: float) -> dict:
    if a.get("ended_at") is not None:
        return a
    g = _age(now, a.get("last_at"))
    return {**a, "age_s": None if g is None else int(g), "stale": g is None or g > E.LIVE_AGE_S}


_served: dict = {}
_served_lock = threading.Lock()


def _served_bytes(kind: str, view: str, build) -> tuple:
    now = time.time()
    sec, gen = int(now), _cache["gen"]
    with _served_lock:
        hit = _served.get((kind, view))
        if hit and hit[0] == sec and hit[1] == gen:
            return hit[2]
    b = json.dumps(build(now), separators=(",", ":")).encode()
    out = (b, _gz(b), _br(b, BR_Q_DYNAMIC))
    with _served_lock:
        _served[(kind, view)] = (sec, gen, out)
    return out


def _state_now(view: str, now: float) -> dict:
    doc = _cache["docs"][view]
    lv = _live(now)
    lv.pop("_dex_ok")
    return {**doc, "now": now, "served_at": now, "next_funding_s": int(3600 - now % 3600), **lv,
            "pairs": [_pair_live(p, now) for p in doc["pairs"]]}


# ---- the Free view of live pairs -------------------------------------------------------------------------------------
# Each cycle keeps a compact snapshot of the live numbers. Free gets every pair with the numbers of the newest snapshot at least its
# class's delay old (crypto 5 min, the rest 30 min); before such a snapshot exists the numbers are null ("delayed": true, no as_of).
LIVE_FIELDS = ("net", "payback_h", "long", "short", "hot")
_snaps: deque = deque()                                    # (at, {key: (f_hl, f_lt, net, payback_h, long, short, hot)})


_snaps_loaded = False


def _snaps_db():
    c = store.db()
    c.execute("CREATE TABLE IF NOT EXISTS free_snaps (at REAL PRIMARY KEY, d TEXT NOT NULL)")
    return c


def _snapshot(at: float, pub: list[dict]):
    # 16.11: the snapshots are kept in the database too, so a restart does not blank the Free numbers for the length of the delay
    global _snaps_loaded
    keep = max(TG.delay_s("free", "crypto"), TG.delay_s("free", "stock")) + 3 * E.CYCLE_S
    d = {p["key"]: (p["hl"]["f"], p["lt"]["f"], p["net"], p["payback_h"], p["long"], p["short"], p["hot"]) for p in pub}
    try:
        c = _snaps_db()
        if not _snaps_loaded:
            _snaps_loaded = True
            first = _snaps[0][0] if _snaps else at          # every stored snapshot older than what memory already holds, oldest first
            old = [(r["at"], {k: tuple(v) for k, v in json.loads(r["d"]).items()})
                   for r in c.execute("SELECT at, d FROM free_snaps WHERE at > ? AND at < ? ORDER BY at", (at - keep - 600, first)).fetchall()]
            _snaps.extendleft(reversed(old))
        c.execute("INSERT OR REPLACE INTO free_snaps (at, d) VALUES (?, ?)", (at, json.dumps(d, separators=(",", ":"))))
    except Exception as e:
        _slog.warning("free snapshot store: %r", e)
    _snaps.append((at, d))
    while len(_snaps) > 2 and _snaps[1][0] < at - keep:      # keep one snapshot older than the longest delay
        _snaps.popleft()
    try:
        store.db().execute("DELETE FROM free_snaps WHERE at < ?", (_snaps[0][0],))
    except Exception:
        pass


def _snap_at(t: float):
    best = None
    for at, d in _snaps:
        if at <= t:
            best = (at, d)
        else:
            break
    return best


def _free_pair(p: dict, now: float, by_delay: dict) -> dict:
    d = TG.delay_s("free", p["cls"])
    snap = by_delay.get(d)
    q = {**p, "hl": dict(p["hl"]), "lt": dict(p["lt"]), "delay_s": d, "delayed": True}
    v = snap[1].get(p["key"]) if snap else None
    if v is None:
        q["hl"]["f"] = q["lt"]["f"] = None
        q.update(net=None, payback_h=None, hot=False, as_of=None)
    else:
        q["hl"]["f"], q["lt"]["f"], q["net"], q["payback_h"], q["long"], q["short"], q["hot"] = v
        q["as_of"] = snap[0]
    return q


def _gz(b: bytes) -> bytes:
    return gzip.compress(b, 6, mtime=0)


BR_Q_DYNAMIC = 5                                       # per-second JSON (/api/state, /api/alerts): fast, still smaller than gzip -6
BR_Q_STATIC, BR_Q_BIG, BR_BIG = 11, 9, 1024 * 1024    # cached files: 11, over 1 MB 9 (privy.js at 11 is ~6 s of CPU, at 9 0.2 s)


def _br(b: bytes, q: int) -> bytes | None:
    return _brotli.compress(b, quality=q) if _brotli is not None else None


ALERTS_PAGE = 200                                       # ended alerts per page of /api/alerts; every open one is always on the first page
ALERTS_PAGE_MAX = 500


def _alert_rows(c, now: float, before: int | None = None, limit: int = ALERTS_PAGE, before_id: int | None = None) -> list[dict]:
    """The alert log, newest first, 7 days. First page: every open alert + the newest `limit` ended ones (the open ones were
    cut by LIMIT 200); next pages: the ended ones older than the cursor before=<fired_at>[&before_id=<id>] of the last ENDED row."""
    since = int(now) - 7 * 86400
    if before is None:
        rows = [dict(r) for r in c.execute("SELECT * FROM alerts WHERE ended_at IS NULL ORDER BY fired_at DESC")]
        rows += [dict(r) for r in c.execute("SELECT * FROM alerts WHERE ended_at IS NOT NULL AND fired_at > ? ORDER BY fired_at DESC, id DESC LIMIT ?",
                                            (since, limit))]
    else:
        bid = 2 ** 62 if before_id is None else int(before_id)
        rows = [dict(r) for r in c.execute("SELECT * FROM alerts WHERE ended_at IS NOT NULL AND fired_at > ? AND (fired_at < ? OR (fired_at = ? AND id < ?)) "
                                           "ORDER BY fired_at DESC, id DESC LIMIT ?", (since, int(before), int(before), bid, limit))]
    rows.sort(key=lambda a: (-a["fired_at"], -a["id"]))
    return rows


def _free_alerts(alerts: list[dict], now: float) -> list[dict]:
    out = []
    for a in alerts:                                    # Free sees an alert only after its class's delay
        d = TG.delay_s("free", a["cls"])
        if a["fired_at"] + d <= now:
            out.append({**a, "delay_s": d})
    return out


def _counts_db(c, now: float) -> dict:
    """Counters from COUNT(*) over the whole table, not from the page."""
    day = int(now) - 86400
    one = lambda q, *a: c.execute(q, a).fetchone()[0] or 0
    return {"alerts_24h": one("SELECT COUNT(*) FROM alerts WHERE fired_at > ?", day),
            "open": one("SELECT COUNT(*) FROM alerts WHERE ended_at IS NULL"),
            "ended_24h": one("SELECT COUNT(*) FROM alerts WHERE ended_at IS NOT NULL AND ended_at > ?", day)}   # same window as alerts_24h


def _by_cls(pairs: list[dict]) -> dict:
    out: dict = {}
    for p in pairs:
        out[p["cls"]] = out.get(p["cls"], 0) + 1
    return out


def _rebuild():
    """Called after each cycle (and after each history pass): the state and alert documents per view. What depends on the clock is added
    per answer (_state_now, _alert_live)."""
    now = time.time()
    with ENG.lock:
        ps = list(ENG.pairs)
        at, venue, cycles = ENG.at, json.loads(json.dumps(ENG.venue)), ENG.cycles
    c = store.db()
    alerts = [_alert_public(a, now) for a in _alert_rows(c, now)]
    views = {"full": alerts, "free": _free_alerts(alerts, now)}
    cnt = _counts_db(c, now)
    pub = [_pair_public(p, E.stability(p, now)) for p in ps]
    if cycles != _cache["cycle"] and pub:
        _snapshot(at, pub)
    by_delay = {d: _snap_at(now - d) for d in {TG.delay_s("free", "crypto"), TG.delay_s("free", "stock")}}
    free_pub = [_free_pair(p, now, by_delay) for p in pub]
    if pub and venue["hl"].get("live") and venue["lt"].get("live"):   # the counters a page shows while an exchange is out (S6)
        _cache["last_good"] = {"at": at, "pairs": len(pub), "liquid": sum(1 for p in pub if p["liquid"]), "by_cls": _by_cls(pub),
                               "hl_markets": venue["hl"]["markets"], "lt_markets": venue["lt"]["markets"]}

    def doc_of(pairs: list[dict], view: str, al: list) -> dict:
        liquid = [p for p in pairs if p["liquid"]]
        return {
            "at": at, "cycle": cycles, "view": view,
            "rules": {"fire_net": E.FIRE_NET, "max_payback_h": E.MAX_PAYBACK_H, "min_oi": E.MIN_OI, "min_vol": E.MIN_VOL, "cycle_s": E.CYCLE_S,
                      "ref_size": E.REF_SIZE, "live_age_s": E.LIVE_AGE_S, "settle_s": E.SETTLE_S},
            "counts": {"pairs": len(pairs), "liquid": len(liquid), "hot": sum(1 for p in liquid if p["hot"]), **cnt, "by_cls": _by_cls(pairs),
                       "best_net": max((p["net"] for p in liquid if p["net"] is not None), default=None)},
            "last_good": _cache.get("last_good"),
            "hist_at": ENG.hist_at, "pairs": pairs, "token": TG.public(), "latest": al[0] if al else None,
        }

    with _cache_lock:
        _cache.update(cycle=cycles, hist=ENG.hist_at, free_pairs={p["key"]: p for p in free_pub}, gen=_cache["gen"] + 1,
                      docs={"full": doc_of(pub, "full", views["full"]), "free": doc_of(free_pub, "free", views["free"])}, alerts=views)


def _watch():
    while True:
        try:
            if ENG.cycles != _cache["cycle"] or ENG.hist_at != _cache["hist"]:
                _rebuild()
        except Exception:
            logging.exception("rebuild")
        time.sleep(1)


NOSTORE = {"cache-control": "no-store"}
# CSP: third-party hosts are the Privy bundle's (auth iframe and API, WalletConnect / Reown, Coinbase Wallet link relay, captcha) — plus the two exchanges the browser talks to for one-click. Privy injects
# its own styles, so style-src allows inline; scripts stay 'self' only (no inline <script> in our pages), wasm for the Lighter signer.
CSP_CONNECT = ("'self'", "https://api.hyperliquid.xyz", "https://mainnet.zklighter.elliot.ai", "wss://mainnet.zklighter.elliot.ai",
               "https://auth.privy.io", "https://*.privy.io", "https://*.rpc.privy.systems", "wss://relay.walletconnect.com",
               "wss://relay.walletconnect.org", "https://*.walletconnect.com", "https://*.walletconnect.org", "https://*.reown.com",
               "https://*.web3modal.org", "https://*.web3modal.com", "wss://www.walletlink.org", "https://www.walletlink.org",
               "https://*.hcaptcha.com", "https://challenges.cloudflare.com")
CSP_FRAME = ("https://auth.privy.io", "https://verify.walletconnect.com", "https://verify.walletconnect.org", "https://secure.walletconnect.org",
             "https://secure.walletconnect.com", "https://*.hcaptcha.com", "https://challenges.cloudflare.com")
SEC = {"x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin", "x-frame-options": "DENY",
       "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=()",
       "cross-origin-opener-policy": "same-origin-allow-popups",
       "content-security-policy": ("default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; "
                                   "script-src 'self' 'wasm-unsafe-eval' https://js.hcaptcha.com https://*.hcaptcha.com https://challenges.cloudflare.com; "
                                   f"connect-src {' '.join(CSP_CONNECT)}; frame-src {' '.join(CSP_FRAME)}; "
                                   "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'")}
if (os.environ.get("FT_SITE") or "").strip().startswith("https://"):       # HSTS only when the site is served over https
    SEC["strict-transport-security"] = "max-age=31536000"   # no includeSubDomains / preload until every subdomain is https


BODY_MAX = 16 * 1024                                  # every JSON body the API takes (a preset: ~0.6 KB with 50 coins) fits many times over


def _site_host() -> str:
    return (urlsplit((os.environ.get("FT_SITE") or "").strip()).hostname or "").lower()


def _early(request: Request) -> Response | None:
    """Answers that never reach a route: a body over BODY_MAX (413), a trailing slash (308 to the address without it) and, with an https FT_SITE, Host www.<that host> (301 to FT_SITE, same path and query; any platform — Railway
    answers www.<host> too) and, on Fly only, *.fly.dev hosts. /healthz is never redirected
    (platform health checks), and a local run (no https FT_SITE, Host 127.0.0.1) is never touched."""
    cl = request.headers.get("content-length")
    if cl is not None:
        try:
            n = int(cl)
        except ValueError:
            return JSONResponse({"error": "content-length"}, status_code=400, headers={**NOSTORE, "connection": "close"})
        if n > BODY_MAX:
            return JSONResponse({"error": "body too large", "max": BODY_MAX}, status_code=413, headers={**NOSTORE, "connection": "close"})
    path = request.url.path
    qs = ("?" + request.url.query) if request.url.query else ""
    site_url = (os.environ.get("FT_SITE") or "").strip().rstrip("/")
    site = _site_host() if site_url.startswith("https://") else ""
    host = (request.headers.get("host") or "").split(":")[0].lower().rstrip(".")
    if site and host and host != site and path != "/healthz" and (
            host == "www." + site or (os.environ.get("FLY_APP_NAME") and (host.startswith("www.") or host.endswith(".fly.dev")))):
        return Response(status_code=301, headers={"location": site_url + path + qs})
    if request.method == "GET" and len(path) > 1 and path.endswith("/") and not path.startswith("/api/"):
        # one leading slash only: «//evil.example/» must never become a protocol-relative redirect
        # url.path arrives percent-encoded («/%5Cevil.example/»): decode before stripping, quote again for the header
        return Response(status_code=308, headers={"location": "/" + _quote(_unquote(path).lstrip("/\\").rstrip("/"), safe="/!$&'()*+,;=:@-._~") + qs})
    return None


@app.middleware("http")
async def _headers(request: Request, call_next):
    head = request.method == "HEAD"                   # HEAD = GET without a body (Privy checks the page's COOP header with one)
    if head:
        request.scope["method"] = "GET"
    r = _early(request)
    if r is None:
        r = await call_next(request)
    if head:                                          # the same headers as GET, content-length included; uvicorn
        request.scope["method"] = "HEAD"              # sends no body for HEAD
        h = Response(status_code=r.status_code)
        h.raw_headers = list(r.raw_headers)
        r = h
    for k, v in SEC.items():
        r.headers.setdefault(k, v)
    vary = r.headers.get("vary")
    if vary and "," in vary:                          # GZipMiddleware appends its own Accept-Encoding to ours on a plain answer: say it once
        seen = []
        for t in (x.strip() for x in vary.split(",")):
            if t and t.lower() not in (y.lower() for y in seen):
                seen.append(t)
        r.headers["vary"] = ", ".join(seen)
    return r


def _codings(request: Request) -> dict:
    """Accept-Encoding -> {coding: q}; a coding listed with q=0 is refused."""
    out = {}
    for part in (request.headers.get("accept-encoding") or "").lower().split(","):
        name, _, params = part.strip().partition(";")
        q = 1.0
        for prm in params.split(";"):
            k, _, v = prm.strip().partition("=")
            if k == "q":
                try:
                    q = float(v)
                except ValueError:
                    q = 0.0
        if name:
            out[name.strip()] = q
    return out


def _coding(request: Request) -> str | None:
    """br when the client takes it (and the module is there), else gzip, else none. br is preferred over gzip at any q > 0."""
    c = _codings(request)
    if _brotli is not None and c.get("br", 0) > 0:
        return "br"
    if c.get("gzip", 0) > 0:
        return "gzip"
    return None


def _accepts_gzip(request: Request) -> bool:
    return _codings(request).get("gzip", 0) > 0


def _bytes(request: Request, pair: tuple, ctype: str, headers: dict, status: int = 200) -> Response:
    plain, gz = pair[0], pair[1]
    br = pair[2] if len(pair) > 2 else None
    h = {**headers, "vary": "Accept-Encoding"}
    if len(plain) >= 1024:
        enc = _coding(request)
        if enc == "br" and br is None:
            enc = "gzip" if _accepts_gzip(request) else None
        if enc == "br":
            return Response(br, status_code=status, media_type=ctype, headers={**h, "content-encoding": "br"})
        if enc == "gzip" and gz is not None:
            return Response(gz, status_code=status, media_type=ctype, headers={**h, "content-encoding": "gzip"})
    return Response(plain, status_code=status, media_type=ctype, headers=h)


# ---- who is asking (tier for the public views, sign-in for /api/me*) ------------------------------------------------------------------
AUTH_FAIL_MAX = 30                                         # failed sign-ins a minute per IP, then 429
_fails: "OrderedDict[str, deque]" = OrderedDict()
_fails_lock = threading.Lock()


def _ip(request: Request) -> str:
    """The client IP. Fly-Client-IP is set by Fly's proxy, so it is trusted only on Fly (FLY_APP_NAME); anywhere else a client could
    send it and reset its own counters."""
    if os.environ.get("FLY_APP_NAME"):
        v = (request.headers.get("fly-client-ip") or "").strip()
        if v:
            return v
    return ((request.client.host if request.client else "") or "?").strip()


def _too_many(ip: str) -> bool:
    with _fails_lock:
        q = _fails.get(ip)
        if not q:
            return False
        while q and q[0] < time.time() - 60:
            q.popleft()
        return len(q) >= AUTH_FAIL_MAX


def _failed(ip: str):
    with _fails_lock:
        q = _fails.setdefault(ip, deque())
        q.append(time.time())
        _fails.move_to_end(ip)
        while len(_fails) > 10_000:
            _fails.popitem(last=False)


def _address(request: Request, strict: bool) -> str | None:
    """The signed-in wallet or None. strict (the /api/me* routes): 429 after too many failures from this IP, 503 when Privy is down."""
    ip = _ip(request)
    has_auth = bool(request.headers.get("authorization") or request.headers.get("x-dev-wallet"))
    if not has_auth:
        return None
    if _too_many(ip):
        if strict:
            raise HTTPException(429, "too many failed sign-ins", headers={"retry-after": "60"})
        return None
    try:
        addr = auth.address_of(request.headers, request.client.host if request.client else None)
    except auth.Unavailable:
        if strict:
            raise HTTPException(503, "sign-in service unavailable", headers={"retry-after": "15"})
        return None
    if not addr:
        _failed(ip)
    return addr


def _view(request: Request) -> str:
    """Which cached view this visitor gets: the gate open (no TOKEN_CA) -> "full" for all; otherwise the signed-in wallet's tier."""
    if TG.viewer(None)["tier"] in ("holder", "whale"):
        return "full"
    addr = _address(request, strict=False)
    return "full" if addr and TG.viewer(addr)["tier"] in ("holder", "whale") else "free"


@app.get("/api/state")
def api_state(request: Request):
    if _cache["cycle"] < 1 or not _cache["docs"]:     # the first cycle has not finished (M6: the page can say «starting up»)
        return JSONResponse({"warming": True, "started_at": STARTED, "retry_after": 5}, status_code=503,
                            headers={**NOSTORE, "retry-after": "5"})
    view = _view(request)
    return _bytes(request, _served_bytes("state", view, lambda now: _state_now(view, now)), "application/json", NOSTORE)


def _int_q(request: Request, k: str, lo: int, hi: int, default: int | None) -> int | None:
    v = request.query_params.get(k)
    if v is None or v == "":
        return default
    try:
        return max(lo, min(hi, int(v)))
    except ValueError:
        raise HTTPException(422, f"{k} must be an integer")


@app.get("/api/alerts")
def api_alerts(request: Request):
    """The first page is cached per cycle (every open alert + the newest 200 ended); ?before=<fired_at>&before_id=<id> of the last ENDED
    row (&limit=1..500) gives the ended ones before it, through 7 days. Open alerts carry age_s / stale at request time (B1)."""
    view = _view(request)
    before = _int_q(request, "before", 0, 2 ** 40, None)
    before_id = _int_q(request, "before_id", 0, 2 ** 62, None)
    limit = _int_q(request, "limit", 1, ALERTS_PAGE_MAX, ALERTS_PAGE)
    if before is not None or limit != ALERTS_PAGE:
        now = time.time()
        al = [_alert_public(a, now) for a in _alert_rows(store.db(), now, before, limit, before_id)]
        al = _free_alerts(al, now) if view == "free" else al
        return JSONResponse([_alert_live(a, now) for a in al], headers=NOSTORE)
    if view not in _cache["alerts"]:
        return Response(b"[]", media_type="application/json", headers=NOSTORE)
    return _bytes(request, _served_bytes("alerts", view, lambda now: [_alert_live(a, now) for a in _cache["alerts"][view]]), "application/json", NOSTORE)


@app.get("/api/token")
def api_token():
    return JSONResponse(TG.public(), headers=NOSTORE)


@app.get("/api/pair/{key}")
def api_pair(key: str, request: Request):
    """One pair. `pair` = the live pair (with fresh / age_s / stale at request time) or null. When null, `reason` says why: "venue_down"
    (an exchange or the pair's HIP-3 dex is not answering — `last` then carries the pair as last read, stale: true) or "not_paired" (both
    read fine and this market is not on both of them now)."""
    if not _KEY.match(key):
        raise HTTPException(404)
    now = time.time()
    view = _view(request)
    with ENG.lock:
        p = ENG.by_key.get(key)
        last = None if p else ENG.last_known.get(key)
    c = store.db()
    rows = [dict(r) for r in c.execute("SELECT * FROM alerts WHERE key=? ORDER BY fired_at DESC LIMIT 20", (key,))]
    if not p and not rows and not last:
        raise HTTPException(404)
    ref = p or last or {"hl": {"name": rows[0]["hl_name"]}, "lt": {"name": rows[0]["lt_sym"]}, "long": rows[0]["long"]}
    since = int(now // 3600) * 3600 - E.HIST_H * 3600 + 1
    alerts = [_alert_public(a, now) for a in rows]
    lv = _live(now)
    dex_ok = lv.pop("_dex_ok")
    pair = _pair_public(p, E.stability(p, now)) if p else None
    last_doc, reason = None, None
    if not p:
        dx = E.dex_of(ref["hl"]["name"])
        reason = "venue_down" if not lv["data_ok"] or not dex_ok.get(dx or "main", False) else "not_paired"
        if last:
            last_doc = _pair_public(last, None)
    if view == "free":                                  # the same delay as the feed: alerts after the Free delay, live numbers a delay ago
        alerts = [{**a, "delay_s": TG.delay_s("free", a["cls"])} for a in alerts if a["fired_at"] + TG.delay_s("free", a["cls"]) <= now]
        if pair:
            pair = _cache["free_pairs"].get(key) or _free_pair(pair, now, {})
            if pair["long"] != p["long"]:               # hotfix ENGINE-1: the delayed side differs from live -> stab for the side served
                st = E.stability(pair, now)
                pair = {**pair, "stab": {k: v for k, v in st.items() if k in ("hours", "held")}}
        if last_doc:
            last_doc = _free_pair(last_doc, now, {d: _snap_at(now - d) for d in {TG.delay_s("free", "crypto"), TG.delay_s("free", "stock")}})
        served = pair or last_doc
        if served and served["long"] != ref["long"]:    # hotfix ENGINE-1: hours in the direction of the block served, not the live one
            ref = {**ref, "long": served["long"]}
    doc = {"now": now, "served_at": now, "view": view, **lv, "pair": _pair_live(pair, now) if pair else None,
           "reason": reason, "last": {**_pair_live(last_doc, now), "stale": True} if last_doc else None,
           "hours": E.spread_hours(ref, since), "alerts": [_alert_live(a, now) for a in alerts]}
    return JSONResponse(doc, headers=NOSTORE)


# ---- Ask AI (ENGINE-DIFF §15): a plain-English read of one market, server side only (engine/ai.py) ---------------------------------
def _ai_ip_src(request: Request) -> tuple[str, str]:
    """(client IP, where it came from) for the Ask AI counters. A client can write X-Forwarded-For itself, so on Railway the address set
    by Railway's own edge wins: X-Envoy-External-Address (Envoy strips client-sent x-envoy-* headers), then X-Real-IP; only then the
    RIGHTMOST global X-Forwarded-For entry (the hop the edge appended). Fly: Fly-Client-IP (_ip). Anywhere else: the peer, as _ip.
    hotfix 29.11: a forged «X-Forwarded-For: 9.9.9.9» reset the free counter on prod."""
    if any(os.environ.get(k) for k in ("RAILWAY_ENVIRONMENT", "RAILWAY_ENVIRONMENT_ID", "RAILWAY_PROJECT_ID")) and not os.environ.get("FLY_APP_NAME"):
        import ipaddress
        def ok(v):
            try:
                return ipaddress.ip_address(v).is_global
            except ValueError:
                return False
        for h in ("x-envoy-external-address", "x-real-ip"):
            v = (request.headers.get(h) or "").strip()
            if ok(v):
                return v, h
        for h in reversed([x.strip() for x in (request.headers.get("x-forwarded-for") or "").split(",") if x.strip()]):
            if ok(h):
                return h, "x-forwarded-for(right)"
    return _ip(request), "peer"


def _ai_ip(request: Request) -> str:
    return _ai_ip_src(request)[0]


def _ai_who(request: Request) -> tuple[str, str]:
    """(tier, counter key): signed in -> the wallet and its tier; signed out -> the IP and the tier of an anonymous visitor."""
    addr = _address(request, strict=False)
    tier = TG.viewer(addr)["tier"] if addr else TG.viewer(None)["tier"]
    return tier, (AI.who_wallet(addr) if addr else AI.who_ip(_ai_ip(request)))


@app.get("/api/ai/status")
def api_ai_status(request: Request):
    tier, who = _ai_who(request)
    out = AI.status(tier, who)
    if not _address(request, strict=False):
        out["ip_src"] = _ai_ip_src(request)[1]          # which header the anonymous counter used (the header name only, never the address)
    return JSONResponse(out, headers=NOSTORE)


@app.post("/api/ai/explain")
async def api_ai_explain(request: Request):
    b = await _body(request)
    key, mk = b.get("key"), b.get("model") or AI.DEFAULT
    if not isinstance(key, str) or not _KEY.match(key):
        return JSONResponse({"error": "invalid", "field": "key"}, status_code=422, headers=NOSTORE)
    if not isinstance(mk, str) or mk not in AI.MODELS:
        return JSONResponse({"error": "invalid", "field": "model", "allowed": list(AI.MODELS)}, status_code=422, headers=NOSTORE)

    def run():
        doc = json.loads(api_pair(key, request).body)         # the same document (and view) the visitor's page reads
        tier, who = _ai_who(request)
        f = _fills()
        return AI.explain(doc, mk, tier, who, site=f["__SITE_URL__"], brand=f["__BRAND__"], size=b.get("size_usd"))   # the ticket's size per leg; AI.size_of validates
    from starlette.concurrency import run_in_threadpool
    try:
        res = await run_in_threadpool(run)
    except HTTPException as e:
        if e.status_code == 404:
            return JSONResponse({"error": "not found"}, status_code=404, headers=NOSTORE)
        raise
    return JSONResponse(res, headers=NOSTORE)


@app.get("/api/config")
def api_config():
    f = _fills()
    return JSONResponse({"privy_app_id": auth.app_id() or None, "tg_bot": tg.bot_name(), "brand": f["__BRAND__"], "x_handle": tg.x_handle(),
                         "x_url": "https://x.com/" + tg.x_handle(),
                         "ticker": f["__TICKER__"],
                         "site": f["__SITE_URL__"] or None,
                         "features": {"signin": auth.enabled() or os.environ.get("FT_DEV_AUTH") == "1", "telegram": tg.enabled(),
                                      "oneclick": os.environ.get("FT_ONECLICK", "1") == "1"}},
                        headers=NOSTORE)


# ---- signed in (site/API.md) ---------------------------------------------------------------------------------------------------------
def _me(request: Request) -> str:
    addr = _address(request, strict=True)
    if not addr:
        raise HTTPException(401, "sign in")
    watch.seen(addr)
    return addr


def _denied(e: PR.Denied):
    return JSONResponse({"error": "tier", "need": e.need, "what": e.what}, status_code=403, headers=NOSTORE)


class _NonFinite(ValueError):
    pass


def _no_constants(name: str):
    raise _NonFinite(name)


async def _body(request: Request) -> dict:
    """The JSON body as a dict. Read in chunks and cut at BODY_MAX (413) — also when the client sends no content-length (chunked);
    NaN / Infinity literals -> 422 (S1)."""
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > BODY_MAX:
            raise HTTPException(413, "body too large")
    try:
        b = json.loads(bytes(buf) or b"null", parse_constant=_no_constants)
    except _NonFinite:
        raise HTTPException(422, "numbers must be finite")
    except Exception:
        raise HTTPException(400, "json")
    if not isinstance(b, dict):
        raise HTTPException(400, "json")
    return b


def _invalid(e: PR.Invalid):
    return JSONResponse({"error": "invalid", "field": e.field}, status_code=422, headers=NOSTORE)


@app.get("/api/me")
def api_me(request: Request):
    addr = _me(request)
    v = TG.viewer(addr)
    nxt = None
    if v.get("next") and v.get("price") and v.get("decimals") is not None:
        nxt = {"tier": v["next"]["tier"], "need_usd": round(int(v["next"]["need_raw"]) / 10 ** v["decimals"] * v["price"], 2)}
    return JSONResponse({"address": addr, "tier": v["tier"], "gate": v["gate"], "value_usd": v.get("value_usd"), "next": nxt,
                         "tier_error": v.get("error"), "telegram": tg.status(addr), "limits": {"presets": PR.LIMIT.get(v["tier"], 1)}},
                        headers=NOSTORE)


@app.get("/api/me/presets")
def api_presets(request: Request):
    return JSONResponse(PR.list_for(_me(request)), headers=NOSTORE)


@app.post("/api/me/presets")
async def api_preset_new(request: Request):
    addr = _me(request)
    try:
        return JSONResponse(PR.create(addr, await _body(request), watch.tier(addr)), headers=NOSTORE)
    except PR.Denied as e:
        return _denied(e)
    except PR.Invalid as e:
        return _invalid(e)


@app.put("/api/me/presets/{pid}")
async def api_preset_put(pid: str, request: Request):
    addr = _me(request)
    try:
        p = PR.update(addr, pid, await _body(request), watch.tier(addr))
    except PR.Denied as e:
        return _denied(e)
    except PR.Invalid as e:
        return _invalid(e)
    if not p:
        raise HTTPException(404)
    return JSONResponse(p, headers=NOSTORE)


@app.delete("/api/me/presets/{pid}")
def api_preset_del(pid: str, request: Request):
    if not PR.delete(_me(request), pid):
        raise HTTPException(404)
    return JSONResponse({"ok": True}, headers=NOSTORE)


@app.post("/api/me/presets/{pid}/main")
def api_preset_main(pid: str, request: Request):
    if not PR.set_main(_me(request), pid):
        raise HTTPException(404)
    return JSONResponse({"ok": True}, headers=NOSTORE)


@app.get("/api/me/alerts")
def api_me_alerts(request: Request):
    addr = _me(request)
    with ENG.lock:
        by_key = dict(ENG.by_key)
    before = _int_q(request, "before", 0, 2 ** 40, None)
    before_id = _int_q(request, "before_id", 0, 2 ** 62, None)
    limit = _int_q(request, "limit", 1, watch.PAGE_MAX, watch.PAGE)
    return JSONResponse(watch.alerts_of(addr, time.time(), watch.tier(addr), by_key, before, limit, before_id), headers=NOSTORE)


def _pos_priority(addr: str) -> bool:
    """The positions reserve is for Holder / Whale only while the token gate is on (security r3: with the gate open everyone is Whale)."""
    return TG.public().get("gate") == "on" and watch.tier(addr) in ("holder", "whale")


@app.get("/api/me/positions")
def api_me_positions(request: Request):
    addr = _me(request)
    with ENG.lock:                                     # live pairs first, then the ones last read within a day (an exchange out: S13)
        ps = list(ENG.pairs) + [p for k, p in ENG.last_known.items() if k not in ENG.by_key]
    try:
        return JSONResponse(POS.of(addr, ps, _ip(request), priority=_pos_priority(addr)), headers=NOSTORE)
    except POS.Busy as e:                               # the positions budget is spent: say when to come back, hold no thread
        return JSONResponse({"error": "busy", "retry_after": e.retry_after}, status_code=429, headers={**NOSTORE, "retry-after": str(e.retry_after)})


@app.get("/api/me/liq")
def api_me_liq(request: Request):
    """u2-liq: the account's liquidation alert levels, and whether Telegram gets them (a linked chat and the bot's tier rule)."""
    addr = _me(request)
    st = tg.status(addr)
    return JSONResponse({**LIQ.prefs(addr), "defaults": LIQ.default(), "bounds": {"min": LIQ.LEVEL_MIN, "max": LIQ.LEVEL_MAX, "n": LIQ.LEVELS_MAX,
                         "step": LIQ.MIN_STEP}, "tg_ok": bool(st["enabled"] and st["linked"] and not st["paused"] and watch.tier(addr) != "free")},
                        headers=NOSTORE)


@app.put("/api/me/liq")
async def api_me_liq_put(request: Request):
    addr = _me(request)
    try:
        return JSONResponse(LIQ.save(addr, await _body(request)), headers=NOSTORE)
    except PR.Invalid as e:
        return _invalid(e)


@app.get("/api/me/telegram")
def api_tg_status(request: Request):
    return JSONResponse(tg.status(_me(request)), headers=NOSTORE)


@app.post("/api/me/telegram")
def api_tg_link(request: Request):
    addr = _me(request)
    if not tg.enabled():
        return JSONResponse({"error": "telegram not configured"}, status_code=503, headers=NOSTORE)
    if watch.tier(addr) == "free":
        return JSONResponse({"error": "tier", "need": "holder", "what": "telegram"}, status_code=403, headers=NOSTORE)
    return JSONResponse(tg.link_url(addr), headers=NOSTORE)


@app.delete("/api/me/telegram")
def api_tg_unlink(request: Request):
    tg.unlink(_me(request))
    return JSONResponse({"ok": True}, headers=NOSTORE)


@app.get("/healthz")
def healthz():
    """503 when the engine's cycle thread is stuck (no finished cycle for 5 x CYCLE_S) — Fly then restarts the machine.
    An exchange being down is NOT a 503 (that would restart-loop during an outage): it shows in venues/stale."""
    now = time.time()
    age = now - (ENG.at or STARTED)
    with ENG.lock:
        v = {k: {"live": bool(x.get("live")), "err": x.get("err"), "age_s": int(now - x["ok_at"]) if x["ok_at"] else None} for k, x in ENG.venue.items()}
    stuck = age > 5 * E.CYCLE_S
    lv = _live(now)
    v["hl"]["down_dexes"] = lv["venues"]["hl"]["down_dexes"]
    doc = {"ok": ENG.cycles > 0 and not stuck, "cycles": ENG.cycles, "age_s": int(age), "stale": not all(x["live"] for x in v.values()), "venues": v,
           "data_ok": lv["data_ok"],
           "tg_queue": tg.queue_size(), "tg_dropped": tg.STATS["dropped"],
           "liq": {k: LIQ.STATS[k] for k in ("wallets", "reads", "hl_calls", "lt_calls", "busy", "sent")}}
    return JSONResponse(doc, status_code=503 if stuck else 200, headers=NOSTORE)


# ---- pages and assets ----------------------------------------------------------------------------------------------------------------
# Placeholders the copy and pages carry (domain, X handle, ticker): filled from the environment here.
# __X_HANDLE__ = "@" + FT_X_HANDLE ; __BRAND__ = FT_BRAND;
# __TICKER__ = FT_TICKER without the $ (the strings put the $ themselves).
PUBLIC_SITE = (os.environ.get("FT_PUBLIC_SITE") or "https://__SITE_URL__").rstrip("/")   # the public domain: FT_PUBLIC_SITE, a placeholder otherwise


def _fills() -> dict:
    site = (os.environ.get("FT_SITE") or "").rstrip("/") or PUBLIC_SITE   # local runs without FT_SITE still print the public domain in copy
    return {"__SITE_URL__": site, "__X_HANDLE__": "@" + tg.x_handle(),
            "__TICKER__": tg.ticker(), "__BRAND__": tg.brand()}


def _fill(text: str, fills: dict | None = None) -> str:
    for k, v in (fills or _fills()).items():
        text = text.replace(k, v)
    return text


# ---- static files ----------------------------------------------------------------------------------------------------
# Every file is read once into memory with a version = sha256 of the bytes it is SERVED as (first 12 hex) and, for compressible types, a
# gzip copy kept by that content hash (never key a page's gzip by mtime). The server stamps ?v=<version>:
#   - HTML: every local src= / href= that is a file;      - CSS: every url(/…);
#   - JS:  string literals that point INTO a vendor folder (web/vendor, oneclick/vendor), and every relative import inside a vendor file —
#     so each vendor module is always loaded under one URL (no second copy of three.js); project modules keep their plain URLs, except
#     JS_ENTRIES: modules loaded ONLY by one dynamic import() (no <script>, no static import anywhere), so a stamped URL cannot become a
#     second instance (perf P-12: /scene.js from landing.js). /oneclick/hl.js is NOT one: both.js imports it statically.
# A request whose ?v= equals the file's version is answered `immutable, max-age=1y`; everything else `no-cache` with ETag/Last-Modified
# and 304 on If-None-Match / If-Modified-Since. HTML pages are `no-store`. The tree is re-scanned (stat only) at most every SCAN_S.
TYPES = {".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".svg": "image/svg+xml", ".ico": "image/x-icon", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
         ".woff2": "font/woff2", ".json": "application/json", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8",
         ".html": "text/html; charset=utf-8"}
COMPRESS = {".js", ".mjs", ".css", ".svg", ".json", ".wasm", ".txt", ".html", ".ico"}
LONG_CACHE = {"fonts", "icons", "img"}                # unversioned requests for these still get a day (iconset.js asks without ?v=)
ASSET_DIRS = {"fonts", "icons", "img", "vendor", "js", "css", "brand"}
IMMUTABLE = "public, max-age=31536000, immutable"
_HASHED_ICON = re.compile(r"^/icons/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.[0-9a-f]{6,}\.[A-Za-z0-9]{2,5}$")   # icons/AAPL.c76f59.webp: the name
#                                                       carries a content hash (iconset.js asks without ?v=), so it never changes -> immutable
SCAN_S = 2.0
GZ_MAX_BYTES = 96 * 1024 * 1024
_NAME = re.compile(r"[A-Za-z0-9._-]{1,80}")
_files: dict[str, dict] = {}                          # url path -> {plain, ver, mtime, ctype, url}
_gzc: "OrderedDict[str, bytes]" = OrderedDict()       # sha256 hex -> gzip bytes; "br:" + sha256 hex -> brotli bytes (one size budget)
_gz_size = [0]
_files_lock = threading.RLock()
_scan = {"at": 0.0, "sig": None}
_HTML_REF = re.compile(r'''((?:src|href)=")(/[^"?#:]+\.[A-Za-z0-9]{2,5})(")''')
_CSS_REF = re.compile(r'''(url\(\s*['"]?)(/[^'")?#\s]+)(['"]?\s*\))''')
JS_ENTRIES = {"/scene.js"}
STRINGS_URL = "/strings.json"                         # the one static file served with the placeholders filled (see _get)
_JS_REF = re.compile(r'''(['"])((?:\.{1,2}/|/)[^'"?#\s\\]+\.(?:m?js|wasm|json))\1''')
STATS = {"304": 0, "immutable": 0, "gzip_built": 0, "br_built": 0}


def _tree_sig():
    sig = []
    for root in (WEB, ONECLICK):
        for dp, dn, fn in os.walk(root):
            dn[:] = [d for d in dn if d not in ("test", "node_modules")]
            for f in fn:
                try:
                    st = os.stat(os.path.join(dp, f))
                    sig.append((dp, f, st.st_mtime_ns, st.st_size))
                except OSError:
                    pass
    return hash(tuple(sig))


def _maybe_rescan():
    now = time.time()
    if now - _scan["at"] < SCAN_S:
        return
    with _files_lock:
        if now - _scan["at"] < SCAN_S:
            return
        _scan["at"] = now
        sig = _tree_sig()
        if sig != _scan["sig"]:
            _scan["sig"] = sig
            _files.clear()


def _disk(url: str) -> str | None:
    """URL path -> file on disk (web/ or oneclick/), never outside them, never oneclick tests."""
    if url.startswith("/oneclick/"):
        rel, base = url[len("/oneclick/"):], ONECLICK
        if rel.split("/")[0].lower() in ("test", "node_modules") or os.path.splitext(rel)[1] not in (".js", ".mjs", ".wasm", ".json"):
            return None
    else:
        rel, base = url.lstrip("/"), WEB
    full = os.path.abspath(os.path.join(base, rel))
    if not full.startswith(base + os.sep) or not os.path.isfile(full):
        return None
    if base == ONECLICK and os.path.relpath(full, ONECLICK).split(os.sep)[0].lower() in ("test", "node_modules"):   # macOS: TEST = test (M12)
        return None                                   # /oneclick/./test/…
    return full


def _is_vendor(url: str) -> bool:
    return url.startswith("/vendor/") or url.startswith("/oneclick/vendor/")


def _resolve(base_url: str, ref: str) -> str:
    if ref.startswith("/"):
        return os.path.normpath(ref)
    return os.path.normpath(os.path.join(os.path.dirname(base_url), ref))


def _stamp_text(url: str, text: str, ext: str, stack: tuple) -> tuple[str, float]:
    """The file's text with ?v= stamped into its references, and the newest mtime among those it references."""
    newest = [0.0]

    def ver_of(target: str) -> str | None:
        f = _get(target, stack)
        if not f:
            return None
        newest[0] = max(newest[0], f["mtime"])
        return f["ver"]

    def sub(m, ref_group=2):
        ref = m.group(ref_group)
        target = _resolve(url, ref)
        if ext in (".js", ".mjs") and not (_is_vendor(target) and (_is_vendor(url) or "vendor/" in ref)) and target not in JS_ENTRIES:
            return m.group(0)
        v = ver_of(target)
        return m.group(0) if not v else m.group(0).replace(ref, f"{ref}?v={v}", 1)

    if ext == ".html":
        text = _HTML_REF.sub(sub, text)
    elif ext == ".css":
        text = _CSS_REF.sub(sub, text)
    elif ext in (".js", ".mjs"):
        text = _JS_REF.sub(sub, text)
    return text, newest[0]


def _get(url: str, stack: tuple = ()) -> dict | None:
    """The served form of a static file (cached until the tree changes)."""
    url = os.path.normpath(url)
    with _files_lock:
        fl = _fills()
        if _scan.get("fills") != fl:                  # the brand / site / handle changed (tests; env is fixed in a real process): strings.json
            _scan["fills"] = fl                       # is served filled, so its version and every ?v= that names it go too
            _files.clear()
        hit = _files.get(url)
        if hit is not None:
            return hit
        if url in stack:                              # an import cycle: serve this one unstamped
            return None
        full = _disk(url)
        if not full:
            return None
        ext = os.path.splitext(url)[1].lower()
        with open(full, "rb") as fh:
            raw = fh.read()
        mtime = os.stat(full).st_mtime
        plain = raw
        if ext in (".html", ".css", ".js", ".mjs"):
            try:
                text, dep_m = _stamp_text(url, raw.decode("utf-8"), ext, stack + (url,))
                plain, mtime = text.encode("utf-8"), max(mtime, dep_m)
            except UnicodeDecodeError:
                pass
        fills = None
        if url == STRINGS_URL:                        # served filled (__BRAND__, __SITE_URL__ …): the version is the hash of THAT body, so
            fills = _fills()                          # /strings.json?v= can be immutable like every other asset
            plain = _fill(raw.decode("utf-8"), fills).encode("utf-8")
        sha = hashlib.sha256(plain).hexdigest()
        f = {"url": url, "plain": plain, "sha": sha, "ver": sha[:12], "mtime": mtime, "ctype": TYPES.get(ext, "application/octet-stream"),
             "ext": ext, "fills": fills}
        _files[url] = f
        return f


def _gzip_of(sha: str, plain: bytes) -> bytes:
    return _compressed_of(sha, plain, "gzip")


def _br_of(sha: str, plain: bytes) -> bytes:
    return _compressed_of("br:" + sha, plain, "br")


def _compressed_of(key: str, plain: bytes, enc: str) -> bytes:
    """The gzip / brotli copy of a body, kept by its content hash (never by mtime), LRU within GZ_MAX_BYTES."""
    with _files_lock:
        g = _gzc.get(key)
        if g is not None:
            _gzc.move_to_end(key)
            return g
    if enc == "br":
        g = _brotli.compress(plain, quality=BR_Q_BIG if len(plain) > BR_BIG else BR_Q_STATIC)
        STATS["br_built"] += 1
    else:
        g = gzip.compress(plain, 6, mtime=0)
        STATS["gzip_built"] += 1
    with _files_lock:
        if key in _gzc:
            return _gzc[key]
        _gzc[key] = g
        _gz_size[0] += len(g)
        while _gz_size[0] > GZ_MAX_BYTES and len(_gzc) > 1:
            _, old = _gzc.popitem(last=False)
            _gz_size[0] -= len(old)
    return g


def _not_modified(request: Request, etag: str, mtime: float) -> bool:
    inm = request.headers.get("if-none-match")
    if inm:
        tags = {t.strip().removeprefix("W/") for t in inm.split(",")}
        return etag in tags or "*" in tags
    ims = request.headers.get("if-modified-since")
    if ims:
        try:
            return int(mtime) <= parsedate_to_datetime(ims).timestamp()
        except (TypeError, ValueError):
            return False
    return False


def _send_body(request: Request, plain: bytes, sha: str, ext: str, ctype: str, headers: dict, status: int = 200) -> Response:
    h = dict(headers)
    if ext in COMPRESS and len(plain) >= 1024:
        h["vary"] = "Accept-Encoding"
        enc = _coding(request)
        if enc == "br":
            return Response(_br_of(sha, plain), status_code=status, media_type=ctype, headers={**h, "content-encoding": "br"})
        if enc == "gzip":
            return Response(_gzip_of(sha, plain), status_code=status, media_type=ctype, headers={**h, "content-encoding": "gzip"})
    return Response(plain, status_code=status, media_type=ctype, headers=h)


def _serve(request: Request, url: str, cache: str | None = None) -> Response:
    _maybe_rescan()
    f = _get(url)
    if not f:
        raise HTTPException(404)
    etag = f'"{f["ver"]}"'
    top = url.strip("/").split("/")[0] if url.count("/") > 1 else ""
    if request.query_params.get("v") == f["ver"] or _HASHED_ICON.match(url):
        cc = IMMUTABLE
        STATS["immutable"] += 1
    else:
        cc = cache or ("public, max-age=86400" if top in LONG_CACHE else "no-cache")
    h = {"cache-control": cc, "etag": etag, "last-modified": formatdate(f["mtime"], usegmt=True)}
    if _not_modified(request, etag, f["mtime"]):
        STATS["304"] += 1
        return Response(status_code=304, headers={**h, **({"vary": "Accept-Encoding"} if f["ext"] in COMPRESS else {})})
    return _send_body(request, f["plain"], f["sha"], f["ext"], f["ctype"], h)


def _warm():
    """Build the big files' gzip and brotli once at start (privy.js 5 MB, the Lighter wasm 7.6 MB, three.js), off the request path."""
    for u in ("/vendor/privy.js", "/vendor/three.module.min.js", "/oneclick/vendor/lighter/lighter-signer-web.wasm", "/oneclick/vendor/lighter/wasm_exec.js"):
        try:
            f = _get(u)
            if f and f["ext"] in COMPRESS:
                _gzip_of(f["sha"], f["plain"])
                if _brotli is not None:
                    _br_of(f["sha"], f["plain"])
        except Exception:
            logging.exception("gzip warm %s", u)


# ---- page heads -------------------------------------------------------------------------------------------------------
# Every <head> takes its words from the copywriter's file, web/strings.json, ids meta.* (C1): <title>, description, og:title/description,
# og:image:alt; {brand} and {label} are filled here. A missing id falls back to a neutral line and is recorded in META_MISSING (the
# copywriter's list). The server also writes canonical + og:url (absolute, on _base()), og:site_name / type / locale, og:image with
# ?v=<content hash> (M4), robots noindex on personal and missing pages, and on the pair page the h1 text itself (C7).
OG_IMAGE = "/img/og-1200x630.png"
OG_PAGES = (("/app/pairs", "/img/og-pairs.png"), ("/app/positions", "/img/og-positions.png"), ("/app/presets", "/img/og-presets.png"),
            ("/app/telegram", "/img/og-telegram.png"), ("/app/settings", "/img/og-settings.png"), ("/pair/", "/img/og-pair.png"),
            ("/app", "/img/og-app.png"), ("/token", "/img/og-token.png"), ("/faq", "/img/og-faq.png"), ("/roadmap", "/img/og-roadmap.png"), ("/developers", "/img/og-developers.png"))   # Hyduo: a preview card per page; 404 (path None) → og-404


def _og_image(path: str | None) -> str:
    """The page's own preview card when web/img has it, else the common OG_IMAGE."""
    p = "/img/og-404.png" if path is None else next((v for k, v in OG_PAGES if path == k or path.startswith(k.rstrip("/") + "/")), OG_IMAGE)
    return p if _get(p) else OG_IMAGE
META_MISSING: set[str] = set()
_str_cache: dict = {"key": None, "d": {}}
_MANAGED = re.compile(r'\s*<meta\s+(?:name|property)="(?:description|robots|og:title|og:description|og:url|og:type|og:site_name|og:locale|'
                      r'og:image|og:image:alt|og:image:type|twitter:card|twitter:site|twitter:image)"[^>]*>|\s*<link\s+rel="canonical"[^>]*>', re.I)
APP_TITLES = {"positions": ("app.positions.title", "My positions"), "presets": ("app.presets.title", "Presets"),
              "telegram": ("app.telegram.title", "Telegram"), "settings": ("app.settings.title", "Settings")}   # the same ids as app.js TITLES


def _base(request: Request | None = None) -> str:
    """The absolute origin for link-preview and canonical tags: FT_SITE in production (guard.py), else the public domain — previews and
    canonical always name the real site, even on a local run."""
    return _fills()["__SITE_URL__"]


def _strings() -> dict:
    f = _get("/strings.json")
    if not f:
        return {}
    fills = _fills()
    key = (f["sha"], tuple(sorted(fills.items())))
    if _str_cache["key"] != key:
        try:
            d = json.loads(_fill(f["plain"].decode("utf-8"), fills))
        except Exception:
            logging.exception("strings.json")
            d = {}
        _str_cache.update(key=key, d=d if isinstance(d, dict) else {})
    return _str_cache["d"]


def _s(sid: str, fallback: str | None = None, missing: bool = True, **kw) -> str | None:
    """A string by id with {brand} and the given {names} filled; a missing id gives the fallback (and goes on the copywriter's list)."""
    v = _strings().get(sid)
    if not isinstance(v, str) or not v.strip():
        if missing:
            META_MISSING.add(sid)
        v = fallback
    if v is None:
        return None
    for k, x in {"brand": tg.brand(), **kw}.items():
        v = v.replace("{" + k + "}", str(x))
    return v.replace("__BRAND__", tg.brand())


def _meta(page: str, **kw) -> dict:
    """title / description / og_title / og_description / alt for meta.<page>.* ("" = the home page: meta.title, meta.og.*)."""
    b = tg.brand()
    if page == "":
        t = _s("meta.title", f"{b} · Funding gaps on Hyperliquid and Lighter")
        d = _s("meta.description", None)
        return {"title": t, "description": d, "og_title": _s("meta.og.title", t), "og_description": _s("meta.og.description", d),
                "alt": _s("meta.home.og_image_alt", None, missing=False) or _s("meta.og.image_alt", t)}
    ft, fd, fa = kw.pop("_title", None), kw.pop("_description", None), kw.pop("_alt", None)
    t = _s(f"meta.{page}.title", ft or b, **kw)
    d = _s(f"meta.{page}.description", fd, **kw)
    return {"title": t, "description": d, "og_title": t, "og_description": d, "alt": _s(f"meta.{page}.og_image_alt", fa or t, **kw)}


def _listing(label: str, hl_name: str) -> int:
    """1-based place of this Hyperliquid book among the live and last-known pairs with the same label (main dex first, then the dex
    names in order): 1 for a market listed once."""
    with ENG.lock:
        ps = list(ENG.by_key.values()) + [x for k, x in ENG.last_known.items() if k not in ENG.by_key]
    same = sorted({p["hl"]["name"] for p in ps if p.get("label") == label} | {hl_name}, key=lambda n: (":" in n, n))
    return same.index(hl_name) + 1


def _pair_label(sym: str, label: str, hl_name: str) -> str:
    """The pair's name for titles and the h1: the short label (strings labels.short.<sym>, as the page shows it). The site names only
    Hyperliquid and Lighter, never a HIP-3 deployer: a market listed once has no suffix; a same-label twin gets «· listing N» by a stable
    order (main dex first, then the dex names alphabetically; the first one has no suffix), so the two still get different titles (C8)."""
    short = _strings().get("labels.short." + (sym or "").lower())
    name = short.strip() if isinstance(short, str) and short.strip() else (label or sym)
    n = _listing(label, hl_name or "")
    return _s("pair.listing", "{label} · listing {n}", missing=False, label=name, n=n) if n > 1 else name


def _ld_home(base: str) -> str:
    """Organization + WebSite, home page only. A data block: CSP script-src does not apply to it (never executed)."""
    b = tg.brand()
    doc = {"@context": "https://schema.org", "@graph": [
        {"@type": "Organization", "@id": base + "/#org", "name": b, "url": base + "/", "logo": base + "/apple-touch-icon.png",
         "sameAs": ["https://x.com/" + tg.x_handle()]},
        {"@type": "WebSite", "@id": base + "/#site", "name": b, "url": base + "/", "publisher": {"@id": base + "/#org"}}]}
    return '<script type="application/ld+json">' + json.dumps(doc, separators=(",", ":")).replace("</", "<\\/") + "</script>"


def _html_page(name: str, path: str | None, meta: dict | None = None, request: Request | None = None, status: int = 200,
               robots: str | None = None, body_sub: tuple[str, str] | None = None, headers: dict | None = None, ld: bool = False) -> Response:
    """A page with the placeholders filled, ?v= stamped and its head written by the server: `meta` (see _meta) replaces the file's own
    title and description; og:* / twitter:* / canonical / robots are rewritten from scratch. path None = no canonical, no og:url (404).
    body_sub = (exact HTML in the file, its replacement) for server-rendered text."""
    _maybe_rescan()
    f = _get("/" + name)
    if not f:
        raise HTTPException(404)
    doc = _fill(f["plain"].decode("utf-8"))
    e = lambda x: _html.escape(x, quote=True)
    m = dict(meta or {})
    if m.get("title"):
        doc = re.sub(r"<title>.*?</title>", lambda _: f"<title>{e(m['title'])}</title>", doc, count=1, flags=re.S)
    tt = re.search(r"<title>(.*?)</title>", doc, re.S)
    title = m.get("title") or (_html.unescape(tt.group(1).strip()) if tt else tg.brand())
    dd = re.search(r'<meta\s+name="description"\s+content="([^"]*)"', doc)
    desc = m.get("description") or (_html.unescape(dd.group(1)) if dd else None)
    doc = _MANAGED.sub("", doc)
    base = _base(request)
    og = _og_image(path)
    img = _get(og)
    img_url = base + og + (f"?v={img['ver']}" if img else "")
    add = [f'<meta name="description" content="{e(desc)}">' if desc else None,
           f'<meta name="robots" content="{e(robots)}">' if robots else None,
           f'<link rel="canonical" href="{e(base + path)}">' if path is not None else None,
           f'<meta property="og:site_name" content="{e(tg.brand())}">',
           '<meta property="og:type" content="website">',
           '<meta property="og:locale" content="en_US">',
           f'<meta property="og:title" content="{e(m.get("og_title") or title)}">',
           f'<meta property="og:description" content="{e(m.get("og_description") or desc)}">' if (m.get("og_description") or desc) else None,
           f'<meta property="og:url" content="{e(base + path)}">' if path is not None else None,
           f'<meta property="og:image" content="{e(img_url)}">',
           '<meta property="og:image:type" content="image/png">',
           f'<meta property="og:image:alt" content="{e(m.get("alt") or title)}">',
           '<meta name="twitter:card" content="summary_large_image">',
           f'<meta name="twitter:site" content="@{e(tg.x_handle())}">',
           f'<meta name="twitter:image" content="{e(img_url)}">',
           _ld_home(base) if ld else None]
    doc = doc.replace("</head>", "\n".join(x for x in add if x) + "\n</head>", 1)
    if body_sub and body_sub[0] in doc:
        doc = doc.replace(body_sub[0], body_sub[1], 1)
    b = doc.encode("utf-8")
    h = {**NOSTORE, **(headers or {})}
    return _send_body(request, b, hashlib.sha256(b).hexdigest(), ".html", TYPES[".html"], h, status) if request else \
        HTMLResponse(doc, status_code=status, headers=h)


@app.get("/")
def index(request: Request):
    return _html_page("index.html", "/", _meta(""), request, ld=True)


PAIR_H1 = "<h1>&nbsp;</h1><p>&nbsp;</p>"                 # web/pair.html: the head block pair.js fills; the server writes its text first


def _pair_html(request: Request, key: str, sym: str, label: str, hl_name: str, **kw) -> Response:
    name = _pair_label(sym, label, hl_name)
    e = lambda x: _html.escape(x, quote=True)
    sub = _s("pair.sub", "{label} on Hyperliquid and Lighter", missing=False, label=name)
    return _html_page("pair.html", "/pair/" + key, _meta("pair", label=name, _title=f"{name} · {tg.brand()}"), request,
                      body_sub=(PAIR_H1, f"<h1>{e(name)}</h1><p>{e(sub)}</p>"), **kw)


@app.get("/pair/{key}")
def pair_page(key: str, request: Request):
    """A live pair: 200, indexable. Not live but with alert history (delisted): 200, noindex. Another case of a live key: 301 to it.
    The engine has no pairs yet (start, both exchanges down): 503 + Retry-After, noindex — never a 404 for a pair that may be fine.
    Anything else: a real 404."""
    if not _KEY.match(key):
        return not_found_page(request)
    with ENG.lock:
        p = ENG.by_key.get(key)
        ready = ENG.cycles > 0 and bool(ENG.by_key)
        other = None if p or not ready else next((k for k in ENG.by_key if k.lower() == key.lower()), None)
    if p:
        return _pair_html(request, key, p["sym"], p["label"], p["hl"]["name"])
    if other:
        return Response(status_code=301, headers={"location": "/pair/" + other})
    with ENG.lock:
        last = ENG.last_known.get(key)
    if last:                                           # it was live within a day: out because an exchange / its dex is, not delisted
        lv = _live(time.time())
        if not lv["data_ok"] or not lv["_dex_ok"].get(E.dex_of(last["hl"]["name"]) or "main", False):
            return _pair_html(request, key, last["sym"], last["label"], last["hl"]["name"], robots="noindex", status=503, headers={"retry-after": "30"})
    row = store.db().execute("SELECT sym, label, hl_name FROM alerts WHERE key=? ORDER BY fired_at DESC LIMIT 1", (key,)).fetchone()
    if row:
        return _pair_html(request, key, row["sym"], row["label"], row["hl_name"], robots="noindex, follow")
    if not ready:
        sym = key.split("--")[-1]
        return _pair_html(request, key, sym, sym, key.split("--")[0].replace("_", ":"), robots="noindex", status=503,
                          headers={"retry-after": "30"})
    return not_found_page(request)


@app.get("/faq")
def faq_page(request: Request):
    return _html_page("faq.html", "/faq", _meta("faq"), request)


@app.get("/roadmap")
def roadmap_page(request: Request):
    return _html_page("roadmap.html", "/roadmap", _meta("roadmap"), request)


@app.get("/developers")
def developers_page(request: Request):
    return _html_page("developers.html", "/developers", _meta("developers"), request)



APP_H1 = '<h1 id="title">Live alerts</h1>'             # web/app.html: the head app.js retitles per view
APP_VIEWS = {"", "alerts", "positions", "presets", "telegram", "settings", "pairs", "how"}
APP_PRIVATE = {"positions", "presets", "telegram", "settings"}     # empty without sign-in: noindex, follow


@app.get("/app")
@app.get("/app/{rest:path}")
def app_page(request: Request, rest: str = ""):
    v = rest.strip("/")
    if v not in APP_VIEWS:
        return not_found_page(request)
    if v == "how":                                     # the page only sent the browser to /#how by script
        return Response(status_code=301, headers={"location": "/#how"})
    if v in ("", "alerts"):                            # /app/alerts is /app (the page itself writes /app): canonical /app
        return _html_page("app.html", "/app", _meta("app"), request)
    if v == "pairs":                                   # the h1 in the HTML itself, not only after app.js runs (SEO): strings pairs.title
        return _html_page("app.html", "/app/pairs", _meta("pairs"), request,
                          body_sub=(APP_H1, f'<h1 id="title">{_html.escape(_s("pairs.title", "Live markets"), quote=True)}</h1>'))
    sid, dflt = APP_TITLES[v]
    h = _s(sid, dflt, missing=False) or dflt
    t = h + " · " + tg.brand()
    return _html_page("app.html", "/app/" + v, _meta(f"app.{v}", _title=t, _description=_s("meta.app.description", None),
                                                    _alt=_s("meta.app.og_image_alt", None)), request, robots="noindex, follow",
                      body_sub=(APP_H1, f'<h1 id="title">{_html.escape(h, quote=True)}</h1>'))   # the view's h1 in the HTML (round 3)


@app.get("/token")
def token_page(request: Request):
    return _html_page("token.html", "/token", _meta("token"), request)


SITEMAP_PAGES = ("/", "/faq", "/roadmap", "/developers", "/token", "/app", "/app/pairs")


@app.get("/robots.txt")
def robots():
    """Public reads the pages render from stay open to crawlers (SEO C7: Google renders with them); /api/me/* and /oneclick/ do not."""
    return Response("User-agent: *\nDisallow: /api/\nAllow: /api/state\nAllow: /api/alerts\nAllow: /api/pair/\nAllow: /api/config\n"
                    "Allow: /api/token\nDisallow: /oneclick/\n\nSitemap: " + _base() + "/sitemap.xml\n", media_type="text/plain")


@app.get("/sitemap.xml")
def sitemap(request: Request):
    """The public pages and every live pair page, on _base() (FT_SITE in production = https://hyduo.xyz). Built per request (pairs come
    and go); no lastmod (there is no honest change date). Not listed: /app/alerts (= /app), /app/how, the personal views."""
    base = _base(request)
    with ENG.lock:
        keys = sorted(ENG.by_key)
    urls = [base + u for u in SITEMAP_PAGES] + [base + "/pair/" + k for k in keys]
    body = ('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
            + "".join(f"<url><loc>{_html.escape(u)}</loc></url>\n" for u in urls) + "</urlset>\n").encode()
    return _send_body(request, body, hashlib.sha256(body).hexdigest(), ".txt", "application/xml; charset=utf-8", {"cache-control": "public, max-age=600"})


@app.get("/favicon.ico")
def favicon_ico(request: Request):
    for n in ("favicon.ico", "favicon-32.png", "img/favicon-32.png", "icons/favicon-32.png", "favicon.svg"):
        if os.path.isfile(os.path.join(WEB, n)):
            return _serve(request, "/" + n)
    raise HTTPException(404)


def not_found_page(request: Request | None = None):
    """404 for a page address: web/404.html when the frontend has one (noindex, no canonical / og:url, SEO M1), else a plain page."""
    if os.path.isfile(os.path.join(WEB, "404.html")):
        return _html_page("404.html", None, _meta("notfound"), request, status=404, robots="noindex")
    b = _html.escape(tg.brand())
    return HTMLResponse(f'<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Not found · {b}</title>'
                        '<body style="background:#070708;color:#e8e6e1;'
                        'font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0"><p>This page does not exist. '
                        f'<a href="/" style="color:#d9c27a">Go to {b}</a></p>', status_code=404, headers=NOSTORE)


_OC_PATH = re.compile(r"^(?![Tt][Ee][Ss][Tt]/)(?!\./)[A-Za-z0-9_./-]{1,120}$")


@app.get("/oneclick/{path:path}")
def oneclick_file(path: str, request: Request):
    """The browser-only trading layer (site/oneclick/, loaded by the page on demand). Its tests are not served."""
    if not _OC_PATH.match(path) or ".." in path:
        raise HTTPException(404)
    return _serve(request, "/oneclick/" + path)


@app.get("/strings.json")
def strings_json(request: Request):
    """The copy, filled. ?v= equal to its version (the hash of this filled body, which the pages stamp) -> immutable; anything else
    no-cache + ETag, 304 only on If-None-Match (no Last-Modified: the file's mtime does not change when only the fills do)."""
    _maybe_rescan()
    f = _get(STRINGS_URL)
    if not f:
        raise HTTPException(404)
    etag = f'"{f["ver"]}"'
    if request.query_params.get("v") == f["ver"]:
        cc = IMMUTABLE
        STATS["immutable"] += 1
    else:
        cc = "no-cache"
    h = {"cache-control": cc, "etag": etag}
    if request.headers.get("if-none-match") and _not_modified(request, etag, 0):
        STATS["304"] += 1
        return Response(status_code=304, headers={**h, "vary": "Accept-Encoding"})
    return _send_body(request, f["plain"], f["sha"], ".json", TYPES[".json"], h)


@app.get("/img/models/{name}")
def ai_model_logo(name: str, request: Request):
    """The Ask AI model logos (web/img/models/*.svg, @lobehub/icons copies): the only nested asset folder (ENGINE-DIFF §15)."""
    if not _NAME.fullmatch(name) or os.path.splitext(name)[1] != ".svg":
        raise HTTPException(404)
    return _serve(request, f"/img/models/{name}")


@app.get("/{d}/{name}")
def asset_in_dir(d: str, name: str, request: Request):
    ext = os.path.splitext(name)[1]
    if d not in ASSET_DIRS or ext not in TYPES or ext == ".html" or not _NAME.fullmatch(name):
        raise HTTPException(404)
    return _serve(request, f"/{d}/{name}")


@app.get("/{name}")
def asset(name: str, request: Request):
    ext = os.path.splitext(name)[1]
    if ext not in TYPES or ext == ".html" or not _NAME.fullmatch(name) or not os.path.isfile(os.path.join(WEB, name)):
        return not_found_page(request)
    return _serve(request, "/" + name)
