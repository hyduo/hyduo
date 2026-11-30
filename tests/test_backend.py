"""Backend checks (guards, sign-in, rate limits, dex outages, alerts, tiers, security headers, SEO), in-process, on a temporary database. Never touches a real
Telegram chat (the transport is replaced), never signs or sends anything; the RPC is tests/fake_rpc.py on 127.0.0.1.

  .venv/bin/python tests/test_backend.py <scratch dir>        exit 0 = every check passed
Each line: PASS/FAIL, the check, the measured number."""
from __future__ import annotations

import os
import sys
import tempfile
import threading
import time

D = tempfile.mkdtemp(dir=sys.argv[1] if len(sys.argv) > 1 else None)
for k in ("TOKEN_CA", "PRIVY_APP_ID", "PRIVY_APP_SECRET", "PRIVY_VERIFICATION_KEY", "FT_DEV_AUTH", "FT_SITE", "FT_ENV", "FLY_APP_NAME"):
    os.environ.pop(k, None)
os.environ.update(FT_DB=D + "/t.db", FT_TG_TOKEN="000:fake", FT_SITE="http://hyduo.local")
for _k, _v in (("FT_BRAND", "Hyduo"), ("FT_X_HANDLE", "hyduoxyz"), ("FT_TICKER", "HYDUO"), ("FT_PUBLIC_SITE", "https://hyduo.xyz")):
    os.environ.setdefault(_k, _v)                      # the brand the checks compare against
HERE = os.path.dirname(os.path.abspath(__file__))
ENG_DIR = os.path.join(HERE, "..", "engine")
sys.path.insert(0, ENG_DIR)
sys.path.insert(0, HERE)
os.chdir(ENG_DIR)

import fake_rpc  # noqa: E402

_srv = fake_rpc.serve(0)                                      # any free port
RPC_PORT = _srv.server_address[1]
threading.Thread(target=_srv.serve_forever, daemon=True).start()

import engine as E  # noqa: E402
import positions as POS  # noqa: E402
import presets as PR  # noqa: E402
import store  # noqa: E402
import tg  # noqa: E402
import tokengate as TG  # noqa: E402
import venues as V  # noqa: E402
import watch  # noqa: E402

E.SETTLE_S = 0                       # the hour-mark settle window is off unless a check turns it on: wall-clock independent

FAILS = []


def check(name: str, ok: bool, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail != "" else ""), flush=True)
    if not ok:
        FAILS.append(name)


def pair(key="BTC--BTC", f_hl=0.001, f_lt=0.012, cls="crypto", oi=5e6, vol=5e6, fresh=True):
    hl_name = key.split("--")[0].replace("_", ":")
    long_hl = f_hl < f_lt
    net = abs(f_hl - f_lt)
    fees = 0.09
    return {"key": key, "sym": key.split("--")[1], "label": key.split("--")[1], "cls": cls, "fresh": fresh,
            "hl": {"name": hl_name, "dex": hl_name.split(":")[0] if ":" in hl_name else "", "venue": "Hyperliquid", "f": f_hl, "px": 100, "oi": oi,
                   "vol": vol, "taker": 0.045, "maxlev": 20},
            "lt": {"name": key.split("--")[1], "id": 1, "f": f_lt, "px": 100, "oi": oi, "vol": vol, "taker": 0, "maxlev": 20},
            "long": "hl" if long_hl else "lt", "short": "lt" if long_hl else "hl", "net": net, "usd_h": 10 * net, "fees_pct": fees,
            "payback_h": fees / net if net else None, "liq": oi, "vol_min": vol}


def arm(a):
    """The account is already active (signed in earlier) with its current main preset: its next fires go to Telegram (C-1)."""
    watch._armed[a] = watch._sig(PR.main_of(a))
    watch._quiet[a] = set()


def drain(timeout=5.0):
    t0 = time.time()
    while (tg._q.qsize() or tg._q.unfinished_tasks and False) and time.time() - t0 < timeout:
        time.sleep(0.05)
    time.sleep(0.15)


c = store.db()
accts = ["0x" + f"{i:02x}" * 20 for i in range(1, 4)]
for a in accts:
    watch.seen(a)
    PR.list_for(a)

# ---- P0-1: the step with RPC 429 and with a hung Telegram -----------------------------------------------------------------------------
os.environ.update(TOKEN_CA="0x" + "11" * 20, FT_RPC=f"http://127.0.0.1:{RPC_PORT}/429")
SENT = []
tg._api = lambda m, _http=15, **p: {"result": {"username": "b"}} if m == "getMe" else (SENT.append(p) or {"ok": True})
t0 = time.time(); TG.balances(accts, force=True); t_ref = time.time() - t0              # what the tiers thread does (off the engine)
t0 = time.time(); watch.step([pair()], time.time()); t1 = time.time() - t0
t0 = time.time(); watch.step([pair()], time.time() + 30); t2 = time.time() - t0
check("P0-1 RPC 429: watch.step, 3 accounts, < 1 s (was 28.0 s)", max(t1, t2) < 1.0, f"{max(t1, t2) * 1000:.1f} ms; tiers refresh {t_ref * 1000:.0f} ms, off-engine")
t0 = time.time(); v = TG.viewer(accts[0]); t3 = time.time() - t0
check("P0-1 RPC 429 cached: /api/me tier read after a failure does not retry the node", t3 < 0.05 and v["tier"] == "free", f"{t3 * 1000:.1f} ms, tier {v['tier']}")
os.environ["FT_RPC"] = f"http://127.0.0.1:{RPC_PORT}/hang"
TG._bal_fail.clear()
t0 = time.time(); watch.step([pair("ETH--ETH")], time.time()); t4 = time.time() - t0
check("P0-1 RPC hung: watch.step never waits on the node (cache only)", t4 < 0.5, f"{t4 * 1000:.1f} ms")

os.environ.pop("TOKEN_CA")                                     # gate open: everyone Whale -> Telegram on


def slow(m, _http=15, **p):
    if m == "sendMessage":
        time.sleep(_http)
        raise TimeoutError()
    return {"result": {"username": "b"}}


tg._api = slow
for i, a in enumerate(accts):
    c.execute("INSERT OR REPLACE INTO tg_chats (address, chat, username, linked_at) VALUES (?,?,?,?)", (a, 1000 + i, None, 0))
watch._streak.clear()
c.execute("DELETE FROM user_alerts")
now = time.time()
t0 = time.time(); watch.step([pair("SOL--SOL")], now); n = watch.step([pair("SOL--SOL")], now + 30); t5 = time.time() - t0
check("P0-1 Telegram hung: 2 steps, 3 linked accounts, fire queued, < 1 s (was 45.0 s)", t5 < 1.0 and n == 3, f"{t5 * 1000:.1f} ms, {n} queued")
check("P0-1 Telegram hung: tg flag stays 0 until Telegram accepts", all(r["tg"] == 0 for r in c.execute("SELECT tg FROM user_alerts")))
# overflow: the queue is bounded and drops
d0 = tg.STATS["dropped"]
for _ in range(tg.QUEUE_MAX + 50):
    tg.enqueue(1, "x")
check("P0-1 Telegram queue bounded, overflow dropped", tg._q.qsize() <= tg.QUEUE_MAX and tg.STATS["dropped"] - d0 >= 50, f"size {tg._q.qsize()}, dropped {tg.STATS['dropped'] - d0}")
while not tg._q.empty():                                        # empty it for the next checks (the hung worker keeps one item)
    try:
        tg._q.get_nowait()
    except Exception:
        break

# 429 with retry_after: the worker waits, not the engine
import io  # noqa: E402
import json  # noqa: E402
import urllib.error  # noqa: E402

calls = []


def api429(m, _http=15, **p):
    if m == "sendMessage":
        calls.append(time.time())
        if len(calls) == 1:
            raise urllib.error.HTTPError("u", 429, "Too Many", {}, io.BytesIO(json.dumps({"parameters": {"retry_after": 1}}).encode()))
        return {"ok": True}
    return {"result": {"username": "b"}}


tg._worker[0] = None                                           # a fresh worker (the old one is stuck in the hung transport)
tg._q = __import__("queue").Queue(maxsize=tg.QUEUE_MAX)
tg._api = api429
t0 = time.time(); tg.enqueue(5, "hello"); t_enq = time.time() - t0
time.sleep(2.0)
check("P0-1 Telegram 429: enqueue returns at once, worker retries after retry_after", t_enq < 0.01 and len(calls) == 2 and calls[1] - calls[0] >= 0.95,
      f"enqueue {t_enq * 1000:.2f} ms, retry after {calls[1] - calls[0]:.2f} s" if len(calls) == 2 else f"calls {len(calls)}")

# ---- alerts end to end with the fake transport (now through the queue) ---------------------------------------
SENT.clear()
tg._api = lambda m, _http=15, **p: {"result": {"username": "hyduo_test_bot"}} if m == "getMe" else (SENT.append(p) or {"ok": True})
c.execute("DELETE FROM user_alerts"); c.execute("DELETE FROM tg_chats"); watch._streak.clear(); watch._last_end.clear()
A = "0x" + "ab" * 20
watch.seen(A); PR.list_for(A)
ln = tg.link_url(A); code = ln["link"].split("c_")[1]
tg.handle({"message": {"chat": {"id": 777, "type": "private"}, "from": {"username": "u"}, "text": "/start c_" + code}}, lambda a: "Main", watch.tier, watch.value_usd)
check("alerts: link via /start", "Linked to" in (SENT[-1]["text"] if SENT else ""), (SENT[-1]["text"][:40] if SENT else None))
SENT.clear()
arm(A)
now = time.time()
p = pair("XMR--XMR", f_hl=0.001, f_lt=0.02)
watch.step([p], now); watch.step([p], now + 30); drain()
fire = [m for m in SENT if m["chat_id"] == 777]
check("alerts: personal fire after 2 cycles, text «Gap … Same side», button", bool(fire) and "Gap" in fire[-1]["text"] and "Same side" in fire[-1]["text"] and "Hyduo" in json.dumps(fire[-1].get("reply_markup") or fire[-1]["text"]),
      fire[-1]["text"].split("\n")[0] if fire else None)
row = c.execute("SELECT tg FROM user_alerts WHERE address=? AND key='XMR--XMR'", (A,)).fetchone()
check("alerts: worker set user_alerts.tg=1 after the send", row is not None and row["tg"] == 1)
# not fresh: never fires
watch._streak.clear()
for i in range(4):
    watch.step([pair("DOT--DOT", fresh=False)], now + 60 + 30 * i)
check("P1-2 personal: a pair with a leg not read this cycle never fires", c.execute("SELECT COUNT(*) n FROM user_alerts WHERE key='DOT--DOT'").fetchone()["n"] == 0)
# flip: no position known -> «See it on Hyduo»
SENT.clear()
for i in range(E.END_CYCLES):                                   # «flipped» needs END_CYCLES reads in a row
    watch.step([pair("XMR--XMR", f_hl=0.03, f_lt=0.001)], now + 200 + i); drain()
end = [m for m in SENT if m["chat_id"] == 777]
lbl = json.dumps(end[-1].get("reply_markup") or {}) + end[-1]["text"] if end else ""
check("alerts: flip without a known hedge -> ended + «See it on Hyduo»", "alert ended" in lbl and "See it on Hyduo" in lbl, end[-1]["text"].replace("\n", " / ")[:80] if end else None)
# flip with a cached hedge -> tg.stop_hit + Close both legs
POS._cache[A] = (time.time(), {"positions": [{"key": "ZEC--ZEC", "paired": True}]})
watch._last_end.clear(); watch._streak.clear()
pz = pair("ZEC--ZEC", f_hl=0.001, f_lt=0.02)
watch.step([pz], now + 300); watch.step([pz], now + 330); SENT.clear()
for i in range(E.END_CYCLES):
    watch.step([pair("ZEC--ZEC", f_hl=0.03, f_lt=0.001)], now + 360 + i)
drain()
end = [m for m in SENT if m["chat_id"] == 777]
lbl = json.dumps(end[-1].get("reply_markup") or {}) + end[-1]["text"] if end else ""
check("alerts: flip with a hedge + stop on -> tg.stop_hit «Close both legs» (&close=1)", "the gap flipped" in lbl and "Close both legs" in lbl and "close=1" in lbl,
      end[-1]["text"].split("\n")[0] if end else None)

# ---- P1-6 hold time (Whale: gate open = whale) ---------------------------------------------------------------------------------------
pre = PR.main_of(A)
PR.update(A, pre["id"], {**pre, "hold_h": 2}, "whale")
POS._cache[A] = (time.time(), {"positions": [{"key": "LTC--LTC", "paired": True}]})
watch._last_end.clear(); watch._streak.clear(); SENT.clear()
t = time.time()
pl = pair("LTC--LTC", f_hl=0.001, f_lt=0.02)
watch.step([pl], t - 3 * 3600); watch.step([pl], t - 3 * 3600 + 30)
al = watch.alerts_of(A, t - 3 * 3600 + 60, "whale")
due = next((x.get("hold_due_at") for x in al if x["key"] == "LTC--LTC"), None)
fired = c.execute("SELECT fired_at FROM user_alerts WHERE key='LTC--LTC' AND address=?", (A,)).fetchone()["fired_at"]
check("P1-6 /api/me/alerts carries hold_due_at = fired_at + hold_h", due == fired + 2 * 3600, f"due-fired={None if due is None else due - fired} s")
watch.step([pl], t); drain()
r = dict(c.execute("SELECT end_reason, hold_at FROM user_alerts WHERE key='LTC--LTC' AND address=?", (A,)).fetchone())
others = c.execute("SELECT COUNT(*) n FROM user_alerts WHERE key='LTC--LTC' AND address<>? AND ended_at IS NULL", (A,)).fetchone()["n"]
check("P1-6 accounts whose main preset has hold_h 0 keep their alert open", others == 3, others)
msg = [m for m in SENT if "hold time is up" in m["text"]]
check("P1-6 hold reached: row ends «hold», hold_at set, TG «hold time is up» + «Close both legs»",
      r["end_reason"] == "hold" and r["hold_at"] and msg and "Close both legs" in json.dumps(msg[-1].get("reply_markup") or msg[-1]["text"]),
      f"{r} / {msg[-1]['text'].splitlines()[1] if msg else None}")
os.environ["TOKEN_CA"] = "0x" + "11" * 20
check("P1-6 hold is Whale-only: Free gets no hold_due_at", watch.hold_due({"fired_at": 0}, PR.main_of(A), "free") is None)
os.environ.pop("TOKEN_CA")

# ---- P1-2 / P2 engine freshness and dex outage ---------------------------------------------------------------------------------------
eng = E.Engine()
c.execute("DELETE FROM alerts")
eng._hl_now, eng._lt_now = {"", "xyz"}, True
tt = 1_800_000_000.0
for i in range(3):
    eng._alerts(tt + 30 * i, [pair("BTC--BTC", fresh=False)])
check("P1-2 public: no fire while a leg was not read this cycle", c.execute("SELECT COUNT(*) n FROM alerts").fetchone()["n"] == 0)
eng._alerts(tt + 100, [pair()]); eng._alerts(tt + 130, [pair()])
check("P1-2 public: fires after 2 fresh cycles", c.execute("SELECT COUNT(*) n FROM alerts WHERE ended_at IS NULL").fetchone()["n"] == 1)
eng._alerts(tt + 200, [pair("xyz_TSLA--TSLA")]); eng._alerts(tt + 230, [pair("xyz_TSLA--TSLA")])
eng._hl_at = {"": tt + 260, "xyz": tt + 230}
eng._hl_now = {""}                                            # the xyz dex stops answering
for i in range(30):
    eng._alerts(tt + 260 + 30 * i, [pair()])
op = {r["key"]: r["end_reason"] for r in c.execute("SELECT key, end_reason FROM alerts")}
check("P2 dex outage: 30 cycles (15 min) without xyz -> its alert NOT «market gone»", op.get("xyz_TSLA--TSLA") is None, op)
eng._alerts(tt + 230 + E.DEX_GONE_S + 31, [pair()])
op = {r["key"]: r["end_reason"] for r in c.execute("SELECT key, end_reason FROM alerts")}
check("P2 dex outage: ends after DEX_GONE_S of dex silence", op.get("xyz_TSLA--TSLA") == "market gone", op)

# main dex not read this cycle -> down at once; Lighter down resets source
real_m, real_d = V.hl_markets, V.hl_dexes
V.hl_dexes = lambda: {"": "Hyperliquid"}
V.hl_markets = lambda dx, name: (_ for _ in ()).throw(OSError("down"))
e2 = E.Engine(); e2._hl_at[""] = time.time() - 30; e2.venue["hl"]["ok_at"] = time.time() - 30
e2._read_hl(time.time())
check("P1-2 HL main unread this cycle -> err down, live false (not «partial» for 3 min)", e2.venue["hl"]["err"] == "down" and not e2.venue["hl"]["live"], e2.venue["hl"])
V.hl_markets, V.hl_dexes = real_m, real_d

# ---- P1-3 a 429-blocked venue is skipped, not waited on ----------------------------------------------------------------------------
V.LT_LIMIT.block(); V.HL_LIMIT.block()
t0 = time.time()
try:
    V.lt_get("/orderBookDetails?filter=perp"); r3 = "no raise"
except V.RateLimited:
    r3 = "RateLimited"
e3 = E.Engine(); e3._read_hl(time.time())
t6 = time.time() - t0
check("P1-3 blocked venue: lt_get raises at once and a whole HL read takes < 0.1 s (was ~60 s sleep)", r3 == "RateLimited" and t6 < 0.1, f"{t6 * 1000:.1f} ms, hl err {e3.venue['hl']['err']}")
V.LT_LIMIT.blocked_until = V.HL_LIMIT.blocked_until = 0

# ---- P1-4 positions: own budget, Busy instead of waiting ------------------------------------------------------------------------------
POS._cache.clear()
POS.HL_BUCKET.tokens, POS.HL_BUCKET.at = 0, time.time()
t0 = time.time()
try:
    POS.of("0x" + "cd" * 20, [pair()]); r4 = "fetched"
except POS.Busy as e:
    r4 = f"Busy retry_after={e.retry_after}"
t7 = time.time() - t0
check("P1-4 positions budget spent -> Busy at once (API 429), no wait, no engine limiter", r4.startswith("Busy") and t7 < 0.01, f"{r4}, {t7 * 1000:.2f} ms")
check("P1-4 positions use their own limiter objects", POS._HL_LIM is not V.HL_LIMIT and POS._LT_LIM is not V.LT_LIMIT and POS.CACHE_S == 60)

# ---- P1-8 JWKS refetch at most once per 5 min; P1-10 wallet rule and Privy errors ------------------------------------------------------
import auth  # noqa: E402
import jwt  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402

os.environ["PRIVY_APP_ID"] = "app-test"
k = ec.generate_private_key(ec.SECP256R1())
fetches = []
auth._fetch_jwks = lambda aid: (fetches.append(1), {"good": k.public_key()})[1]
junk = [jwt.encode({"sub": "did:privy:x"}, "s", algorithm="HS256", headers={"kid": f"rand{i}"}) for i in range(20)]
t0 = time.time()
res = [auth.user_of("Bearer " + j) for j in junk]
t8 = time.time() - t0
check("P1-8 20 junk tokens with random kids -> 1 JWKS fetch, all rejected", len(fetches) == 1 and not any(res), f"{len(fetches)} fetch, {t8 * 1000:.1f} ms total")
good = jwt.encode({"sub": "did:privy:abc", "aud": "app-test", "iss": "privy.io", "exp": int(time.time()) + 600}, k, algorithm="ES256", headers={"kid": "good"})
check("P1-8 a valid ES256 token with a known kid still verifies", auth.user_of("Bearer " + good) == "did:privy:abc")
la = [{"type": "wallet", "address": "0x" + "22" * 20, "chain_type": "ethereum", "first_verified_at": 200, "latest_verified_at": 900},
      {"type": "email", "address": "a@b.c", "first_verified_at": 50},
      {"type": "wallet", "address": "0x" + "33" * 20, "chain_type": "ethereum", "first_verified_at": 100, "latest_verified_at": 150}]
check("P1-10 server wallet = Privy user.wallet rule (earliest first_verified_at wallet)", auth.pick_wallet(la) == "0x" + "33" * 20, auth.pick_wallet(la))
os.environ["PRIVY_APP_SECRET"] = "fake"
real_open = auth.urllib.request.urlopen
auth.urllib.request.urlopen = lambda *a, **kw: (_ for _ in ()).throw(urllib.error.HTTPError("u", 502, "Bad Gateway", {}, None))
try:
    auth.wallet_of("did:privy:zzz"); r9 = "no raise"
except auth.Unavailable:
    r9 = "Unavailable"
t0 = time.time()
try:
    auth.wallet_of("did:privy:zzz"); r10 = "no raise"
except auth.Unavailable:
    r10 = "Unavailable (cached)"
check("P1-10 Privy 5xx -> Unavailable (API 503), failure cached for a retry burst", r9 == "Unavailable" and r10.startswith("Unavailable") and time.time() - t0 < 0.01, f"{r9}, {r10}")
auth.urllib.request.urlopen = real_open
for kk in ("PRIVY_APP_ID", "PRIVY_APP_SECRET"):
    os.environ.pop(kk)

# ---- P0-2 production guards ---------------------------------------------------------------------------------------------------------
import guard  # noqa: E402

dd = tempfile.mkdtemp(dir=D)
base = {"FT_ENV": "prod", "FT_SITE": "https://hyduo.example", "FT_DB": dd + "/hyduo.db"}
cases = {
    "not a mount point": (dict(base), os.path.ismount, "not a mount point"),
    "http FT_SITE": ({**base, "FT_SITE": "http://x"}, lambda p: True, "FT_SITE"),
    "FT_DEV_AUTH": ({**base, "FT_DEV_AUTH": "1"}, lambda p: True, "FT_DEV_AUTH"),
    "WEB_CONCURRENCY": ({**base, "WEB_CONCURRENCY": "2"}, lambda p: True, "WEB_CONCURRENCY"),
    "folder missing": ({**base, "FT_DB": "/data-nope/hyduo.db"}, lambda p: True, "does not exist"),
    "FT_DB unset": ({k: v for k, v in base.items() if k != "FT_DB"}, lambda p: True, "FT_DB is not set"),
}
for name, (env, im, want) in cases.items():
    pr = guard.problems(env, ismount=im)
    check(f"P0-2 guard refuses: {name}", any(want in x for x in pr), pr[:1])
check("P0-2 guard passes: https + mounted writable volume", guard.problems(base, ismount=lambda p: True) == [])
check("P0-2 guard: FT_SITE https alone marks production (FLY_APP_NAME too)", guard.is_prod({"FT_SITE": "https://a.b"}) and guard.is_prod({"FLY_APP_NAME": "hyduo"}) and not guard.is_prod({}))
check("P0-2 guard: local (no markers) checks nothing", guard.problems({"FT_DEV_AUTH": "1"}) == [])

# ==== security and SEO ==========================================
# ---- B1 non-finite preset numbers ---------------------------------------------------------------------------------------------------
for bad in ({"hold_h": "NaN"}, {"hold_h": float("nan")}, {"leverage": "NaN"}, {"size_usd": "inf"}, {"threshold": {"kind": "pct", "value": "-Infinity"}},
            {"max_payback_h": 1e999}, {"coins": 5}, {"classes": "crypto"}):
    try:
        PR.clean(bad); r_b = "accepted"
    except PR.Invalid as e:
        r_b = "Invalid " + e.field
    check(f"B1 clean() rejects {json.dumps(bad, allow_nan=True)}", r_b.startswith("Invalid"), r_b)
check("B1 clean() keeps finite values bounded", PR.clean({"hold_h": "5000", "leverage": "3"})["hold_h"] == 720 and PR.clean({"leverage": "3"})["leverage"] == 3)
VB = "0x" + "b1" * 20
c.execute("INSERT INTO presets (id, address, main, body, created, updated) VALUES (?,?,?,?,?,?)",
          ("nanrow", VB, 1, json.dumps({**PR.default(), "hold_h": float("nan")}), 0, 0))
n_rep = PR._repair()
body_rep = json.loads(c.execute("SELECT body FROM presets WHERE id='nanrow'").fetchone()["body"])
check("B1 stored rows with NaN are repaired at start (hold_h -> 0)", n_rep >= 1 and body_rep["hold_h"] == 0, f"{n_rep} row(s), hold_h {body_rep['hold_h']}")
c.execute("DELETE FROM presets WHERE id='nanrow'")
check("B1 hold_due ignores a non-finite hold_h instead of raising", watch.hold_due({"fired_at": 0}, {"hold_h": float("nan")}, "whale") is None)
# one account raising inside the step: the others still fire / end
c.execute("DELETE FROM user_alerts"); c.execute("DELETE FROM tg_chats"); watch._streak.clear(); watch._last_end.clear()
BAD, GOOD = "0x" + "e1" * 20, "0x" + "e2" * 20
for a in (BAD, GOOD):
    watch.seen(a); PR.list_for(a)
real_main = PR.main_of
PR.main_of = lambda a: (_ for _ in ()).throw(ValueError("cannot convert float NaN to integer")) if a == BAD else real_main(a)
tb = time.time()
pg = pair("FIL--FIL", f_hl=0.001, f_lt=0.02)
err0 = watch.STATS["account_errors"]
try:
    watch.step([pg], tb); watch.step([pg], tb + 30); r_s = "ok"
except Exception as e:
    r_s = f"raised {e}"
got = c.execute("SELECT COUNT(*) n FROM user_alerts WHERE address=? AND key='FIL--FIL'", (GOOD,)).fetchone()["n"]
for i in range(E.END_CYCLES):
    watch.step([pair("FIL--FIL", f_hl=0.03, f_lt=0.001)], tb + 60 + 30 * i)
ended = c.execute("SELECT end_reason FROM user_alerts WHERE address=? AND key='FIL--FIL'", (GOOD,)).fetchone()
PR.main_of = real_main
check("B1 watch.step: one account raising never stops the others (fire + flip end for the next account)",
      r_s == "ok" and got == 1 and ended and ended["end_reason"] == "flipped" and watch.STATS["account_errors"] - err0 == 2 + E.END_CYCLES,
      f"{r_s}, fired {got}, end {ended['end_reason'] if ended else None}, errors {watch.STATS['account_errors'] - err0}")

# ---- S3 HIP-3 dexes: every dex in perpDexs is a candidate (u2-hip3: the check in tools/test_hip3.py), FT_HL_DEXES an override -------
real_post = V.hl_post
V.hl_post = lambda body, through_block=False: [None, {"name": "xyz", "fullName": "XYZ"}, {"name": "evil", "fullName": "Evil"},
                                               {"name": "io", "fullName": "IO"}, {"name": "para", "fullName": "Para"}]
os.environ.pop("FT_HL_DEXES", None)
d_def = V.hl_dexes()
os.environ["FT_HL_DEXES"] = "xyz,evil"
d_env = V.hl_dexes()
os.environ["FT_HL_DEXES"] = "-evil"
d_deny = V.hl_dexes()
os.environ["FT_HL_DEXES"] = "none"
d_none = V.hl_dexes()
os.environ.pop("FT_HL_DEXES")
V.hl_post = real_post
check("S3 default = every dex in perpDexs (+ main), each read only after the check", set(d_def) == {"", "xyz", "evil", "io", "para"}, sorted(d_def))
check("S3 FT_HL_DEXES list = only these, -name = all but these, none = main dex only",
      set(d_env) == {"", "xyz", "evil"} and set(d_deny) == {"", "xyz", "io", "para"} and "evil" in V._dex_skipped and set(d_none) == {""},
      f"{sorted(d_env)} / {sorted(d_deny)} / {sorted(d_none)}")

# ---- S2 positions: fair share per wallet and per IP ------------------------------------------------------------------------------------
real_hl, real_lt = POS.hl_positions, POS.lt_positions
POS.hl_positions = lambda addr, dexes, errs=None: []
POS.lt_positions = lambda addr: []


def pos_reset():
    for tb in (POS._wallet_b, POS._ip_b, POS._ip_shared_b, POS._ip_res_b, POS._last_fresh):
        tb.clear()
    for b in (POS.HL_BUCKET, POS.LT_BUCKET, POS.HL_RESERVE, POS.LT_RESERVE):
        b.tokens, b.at = b.cap, time.time()


pos_reset()
POS.HL_BUCKET.tokens, POS.LT_BUCKET.tokens = POS.HL_BUCKET.cap, POS.LT_BUCKET.cap


def fresh(addr, ip, priority=False):
    POS._cache.pop(addr, None)
    try:
        POS.of(addr, [pair()], ip, priority); return "ok"
    except POS.Busy as e:
        return f"busy {e.retry_after}"


W1 = "0x" + "f1" * 20
r_w = [fresh(W1, "10.0.0.1") for _ in range(3)]
r_w_other = fresh("0x" + "f2" * 20, "10.0.0.2")
check("S2 one wallet: 2 fresh reads, the 3rd is busy; another wallet on another IP still reads", r_w[:2] == ["ok", "ok"] and r_w[2].startswith("busy") and r_w_other == "ok",
      f"{r_w} / other {r_w_other}")
pos_reset()
r_ip = [fresh("0x" + f"{0x30 + i:02x}" * 20, "10.9.9.9") for i in range(5)]
lt_after = POS.LT_BUCKET.tokens
r_ip_other = fresh("0x" + "41" * 20, "10.9.9.10")
check("S2 one IP rotating Free wallets: IP_SHARED_PER_MIN (2) fresh reads a minute from the shared pool, then busy; refused ones spend nothing",
      r_ip[:2] == ["ok"] * 2 and all(x.startswith("busy") for x in r_ip[2:]) and POS.LT_BUCKET.cap - lt_after < 4 + 0.5 and r_ip_other == "ok",
      f"{r_ip}, Lighter tokens used {POS.LT_BUCKET.cap - lt_after:.1f}, other IP {r_ip_other}")
# security r2 S2: IPv6 by /64, a reserve the shared pool cannot take, a cap per network on each pool
check("r3 S2 net_key: IPv6 by /48 (two /64s of one /48 are one network, another /48 is not), IPv4-mapped = the IPv4",
      POS.net_key("2001:db8:1:2::1") == POS.net_key("2001:db8:1:ffff::fffe") != POS.net_key("2001:db8:2:2::1")
      and POS.net_key("::ffff:10.1.2.3") == "10.1.2.3" and POS.net_key(None) is None, POS.net_key("2001:db8:1:2::1"))
pos_reset()
v6 = [fresh("0x" + f"{0x50 + i:02x}" * 20, f"2001:db8:aa:{i + 1:x}::1") for i in range(8)]      # 8 different /64s of one /48
check("r3 S2 8 /64 subnets of one IPv6 /48 rotating wallets: 2 reads, then busy (r3: they drained pool and reserve)",
      v6.count("ok") == 2, v6)
pos_reset()
atk = [fresh("0x" + f"{0x60 + 4 * n + i:02x}" * 20, f"198.51.100.{n + 1}") for n in range(4) for i in range(3)]   # 4 IPs x 3 Free wallets
victim = fresh("0x" + "77" * 20, "203.0.113.7", priority=True)
victim_free = fresh("0x" + "78" * 20, "203.0.113.8")
check("r2 S2 «4 IPs x 3 wallets» drain the shared pool; a Holder/Whale on its own IP still gets its read from the reserve (was busy)",
      victim == "ok" and victim_free.startswith("busy") and atk.count("ok") <= 6, f"attack ok {atk.count('ok')}/12, holder {victim}, free {victim_free}")
pos_reset()
res = [fresh("0x" + f"{0x80 + i:02x}" * 20, "198.51.100.99", priority=True) for i in range(5)]
check("r2 S2 one network of priority wallets takes at most IP_RES_PER_MIN (1) read from the reserve (+ its 2 shared): 3 of 5",
      res.count("ok") == 3 and POS.LT_RESERVE.cap - POS.LT_RESERVE.tokens < 2 + 0.5, f"{res}, reserve used {POS.LT_RESERVE.cap - POS.LT_RESERVE.tokens:.1f}")
pos_reset()
w9 = "0x" + "99" * 20
r9 = [fresh(w9, "203.0.113.9", priority=True), fresh(w9, "203.0.113.9", priority=True)]
check("r2 S2 the reserve is only a wallet's first read in RESERVE_WINDOW_S (its 2nd comes from the shared pool)",
      r9 == ["ok", "ok"] and POS.LT_RESERVE.cap - POS.LT_RESERVE.tokens < 2.5 and POS.LT_BUCKET.cap - POS.LT_BUCKET.tokens > 1.5, r9)
POS.hl_positions, POS.lt_positions = real_hl, real_lt
POS._wallet_b.clear(); POS._ip_b.clear(); POS._cache.clear()

# ---- M4 JWKS: a failed fetch is retried after 15 s, not 5 min -----------------------------------------------------------------------
os.environ["PRIVY_APP_ID"] = "app-test2"
auth._keys.update(aid=None, by_kid={}, at=0.0)
auth._fetch_jwks = lambda aid: (_ for _ in ()).throw(OSError("privy down"))
auth.user_of("Bearer " + good)
check("M4 JWKS failed at start: next try after JWKS_RETRY_S", abs((auth._keys["at"] + auth.JWKS_REFETCH_S - time.time()) - auth.JWKS_RETRY_S) < 2,
      f"retry in {auth._keys['at'] + auth.JWKS_REFETCH_S - time.time():.1f} s")
os.environ.pop("PRIVY_APP_ID")

# ---- M9 presets limit is one transaction ----------------------------------------------------------------------------------------------
LIMW = "0x" + "c9" * 20
errs9 = []


def mk():
    try:
        PR.create(LIMW, PR.default("P"), "holder")
    except PR.Denied:
        pass
    except Exception as e:
        errs9.append(repr(e))


th9 = [threading.Thread(target=mk) for _ in range(12)]
[t.start() for t in th9]; [t.join() for t in th9]
n9 = c.execute("SELECT COUNT(*) n FROM presets WHERE address=?", (LIMW,)).fetchone()["n"]
check("M9 12 parallel creates on Holder (limit 5) -> exactly 5", n9 == PR.LIMIT["holder"] and not errs9, f"{n9} rows, errors {errs9[:1]}")

# ---- HTTP: the server app called in-process (ASGI, no network, no lifespan = no engine threads) ------------------------------------------
os.environ.pop("FT_SITE", None)                  # a local run: the public domain https://hyduo.xyz goes into every absolute tag
import asyncio  # noqa: E402
import re as _re  # noqa: E402

import server as S  # noqa: E402

REAL_ADDRESS_OF = auth.address_of
S.auth.address_of = lambda headers, host: headers.get("x-dev-wallet") or None      # test sign-in: the header is the wallet


def http(method, path, headers=None, body=b"", chunks=None, raw=False):
    pth, _, qs = path.partition("?")
    hd = {"host": "127.0.0.1:8780", **(headers or {})}
    if body and chunks is None:
        hd.setdefault("content-length", str(len(body)))
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http", "path": pth,
             "raw_path": pth.encode(), "query_string": qs.encode(), "root_path": "", "headers": [(k.lower().encode(), v.encode()) for k, v in hd.items()],
             "client": ("127.0.0.1", 50000), "server": ("127.0.0.1", 8780)}
    msgs = list(chunks) if chunks is not None else [body]
    out = {"status": None, "headers": {}, "body": b""}

    async def run():
        done = asyncio.Event()

        async def receive():
            if msgs:
                b = msgs.pop(0)
                return {"type": "http.request", "body": b, "more_body": bool(msgs)}
            await done.wait()
            return {"type": "http.disconnect"}

        async def send(m):
            if m["type"] == "http.response.start":
                out["status"] = m["status"]
                out["headers"] = {k.decode().lower(): v.decode() for k, v in m["headers"]}
            elif m["type"] == "http.response.body":
                out["body"] += m.get("body", b"")
                if not m.get("more_body"):
                    done.set()
        await S.app(scope, receive, send)
    asyncio.run(run())
    return out["status"], out["headers"], (out["body"] if raw else out["body"].decode("utf-8", "replace"))


def head_of(html):
    t = _re.search(r"<title>(.*?)</title>", html, _re.S)
    meta = {m.group(1): m.group(2) for m in _re.finditer(r'<meta\s+(?:name|property)="([^"]+)"\s+content="([^"]*)"', html)}
    can = _re.search(r'<link rel="canonical" href="([^"]*)"', html)
    return {"title": __import__("html").unescape(t.group(1)) if t else None, "canonical": can.group(1) if can else None,
            **{k: __import__("html").unescape(v) for k, v in meta.items()}}


STR = json.load(open(os.path.join(HERE, "..", "web", "strings.json")))
U = "0x" + "d7" * 20
H = {"x-dev-wallet": U}
st, _, b = http("GET", "/api/me/presets", H)
pid = json.loads(b)[0]["id"] if st == 200 else None
good_body = json.dumps({**PR.default(), "coins": ["BTC"] * 50, "name": "Legit"}).encode()
st_ok, _, _ = http("PUT", f"/api/me/presets/{pid}", {**H, "content-type": "application/json"}, good_body)
check("S1 a real preset body (50 coins) is accepted", st == 200 and st_ok == 200 and len(good_body) < S.BODY_MAX, f"{st_ok}, {len(good_body)} B of {S.BODY_MAX}")
for bad, label in ((b'{"hold_h": NaN, "threshold": {"kind": "pct", "value": 0.0001}}', "JSON literal NaN"),
                   (b'{"hold_h": "NaN"}', 'string "NaN"'), (b'{"leverage": "Infinity"}', 'leverage "Infinity"'),
                   (b'{"size_usd": 1e999}', "1e999"), (b'{"coins": 5}', "coins: 5")):
    st_b, _, bb = http("PUT", f"/api/me/presets/{pid}", {**H, "content-type": "application/json"}, bad)
    check(f"B1 HTTP PUT preset with {label} -> 422, nothing written", st_b == 422 and PR.get(U, pid)["name"] == "Legit", f"{st_b} {bb[:60]}")
st_c, _, _ = http("POST", "/api/me/presets", {**H, "content-type": "application/json"}, b'{"hold_h": NaN}')
check("B1 HTTP POST preset with NaN -> 422", st_c == 422, st_c)
st_al, _, _ = http("GET", "/api/me/alerts", H)
check("B1 /api/me/presets and /api/me/alerts stay 200 for that account", http("GET", "/api/me/presets", H)[0] == 200 and st_al == 200)
big = b'{"name": "' + b"x" * (64 * 1024) + b'"}'
st13, h13, _ = http("POST", "/api/me/presets", {**H, "content-type": "application/json"}, big)
st13n, _, _ = http("POST", "/api/me/presets", {"content-type": "application/json"}, big)
check("S1 body over 16 KB with content-length -> 413 before sign-in and before reading", st13 == 413 and st13n == 413 and h13.get("connection") == "close", f"{st13}/{st13n}")
st13c, _, _ = http("POST", "/api/me/presets", {**H, "content-type": "application/json", "transfer-encoding": "chunked"}, chunks=[b"x" * 8192] * 8)
check("S1 chunked body without content-length cut at 16 KB -> 413", st13c == 413, st13c)

# ---- SEO: heads from strings meta.*, pair 404, sitemap, app views ------------------------------------------------------------------------
S.ENG.cycles = 0
S.ENG.by_key = {}
st503, h503, b503 = http("GET", "/pair/xyz_NVDA--NVDA")
check("SEO pair page before the first cycle: 503 + Retry-After + noindex (never a 404 for a pair that may exist)",
      st503 == 503 and h503.get("retry-after") == "30" and head_of(b503).get("robots") == "noindex", st503)
pn = pair("xyz_NVDA--NVDA"); pn["sym"] = pn["label"] = "NVDA"
pi = pair("io_NVDA--NVDA"); pi["sym"] = pi["label"] = "NVDA"
S.ENG.by_key = {p["key"]: p for p in (pn, pi, pair("BTC--BTC"))}
S.ENG.cycles = 5
st, hh, bx = http("GET", "/pair/xyz_NVDA--NVDA")
hx = head_of(bx)
hi = head_of(http("GET", "/pair/io_NVDA--NVDA")[2])
nm = (STR.get("labels.short.nvda") or "NVDA") + " · listing 2"          # u2: no deployer names; io:NVDA is listing 1 (no suffix)
want = STR["meta.pair.title"].replace("{label}", nm)
check("SEO pair title from meta.pair.title, a twin told apart without a deployer name: «" + want + "»", st == 200 and hx["title"] == want and hx["og:title"] == want, hx["title"])
check("SEO pair description from meta.pair.description, unique per dex", hx["description"] == STR["meta.pair.description"].replace("{label}", nm)
      and hx["description"] != hi["description"] and hx["title"] != hi["title"], hi["title"])
check("SEO pair h1 + sub rendered by the server (no API needed)", f"<h1>{nm}</h1>" in bx and STR["pair.sub"].replace("{label}", nm) in bx, nm)
check("SEO pair canonical/og:url absolute on https://hyduo.xyz, og:image (og-pair) absolute with ?v=",
      hx["canonical"] == "https://hyduo.xyz/pair/xyz_NVDA--NVDA" and hx["og:url"] == hx["canonical"]
      and _re.fullmatch(r"https://hyduo\.xyz/img/og-pair\.png\?v=[0-9a-f]{12}", hx["og:image"] or "") and hx["twitter:image"] == hx["og:image"],
      hx["og:image"])
st4, _, b4 = http("GET", "/pair/NOPE--NOPE")
h4 = head_of(b4)
check("SEO unknown /pair/<key> -> 404, noindex, no canonical, no og:url", st4 == 404 and h4.get("robots") == "noindex" and not h4["canonical"] and "og:url" not in h4,
      f"{st4} {h4.get('robots')} {h4['canonical']}")
check("SEO 404 head from meta.notfound.*", h4["title"] == STR["meta.notfound.title"] and h4.get("description") == STR["meta.notfound.description"], h4["title"])
st301, h301, _ = http("GET", "/pair/xyz_nvda--nvda")
check("SEO /pair/<key> in another case -> 301 to the live key", st301 == 301 and h301.get("location") == "/pair/xyz_NVDA--NVDA", f"{st301} {h301.get('location')}")
heads = {u: head_of(http("GET", u)[2]) for u in ("/", "/faq", "/token", "/app", "/app/pairs", "/app/positions", "/app/presets", "/app/telegram", "/app/settings")}
hh0 = heads["/"]
check("SEO home: title/description/og from meta.title, meta.description, meta.og.*, og:site_name",
      hh0["title"] == STR["meta.title"] and hh0["description"] == STR["meta.description"] and hh0["og:title"] == STR["meta.og.title"]
      and hh0["og:description"] == STR["meta.og.description"] and hh0["og:image:alt"] == STR["meta.home.og_image_alt"] and hh0["og:site_name"] == "Hyduo", hh0["og:title"])
check("SEO /faq and /token from meta.faq.* / meta.token.* (alt too)",
      heads["/faq"]["title"] == STR["meta.faq.title"] and heads["/token"]["title"] == STR["meta.token.title"]
      and heads["/token"]["description"] == STR["meta.token.description"] and heads["/token"]["og:image:alt"] == STR["meta.token.og_image_alt"], heads["/token"]["title"])
ttl = [heads[u]["title"] for u in heads if u.startswith("/app")]
check("SEO /app views: distinct titles", len(set(ttl)) == len(ttl), ttl)
check("SEO personal views noindex, /app and /app/pairs indexable",
      all(heads[u].get("robots") == "noindex, follow" for u in ("/app/positions", "/app/presets", "/app/telegram", "/app/settings"))
      and "robots" not in heads["/app"] and "robots" not in heads["/app/pairs"], {u: heads[u].get("robots") for u in heads})
ha = head_of(http("GET", "/app/alerts")[2])
check("SEO /app/alerts -> canonical https://hyduo.xyz/app (same head as /app)", ha["canonical"] == "https://hyduo.xyz/app" and ha["title"] == heads["/app"]["title"], ha["canonical"])
st_how, h_how, _ = http("GET", "/app/how")
check("SEO /app/how -> 301 /#how", st_how == 301 and h_how.get("location") == "/#how", f"{st_how} {h_how.get('location')}")
sts, hs, sm = http("GET", "/sitemap.xml")
locs = _re.findall(r"<loc>([^<]+)</loc>", sm)
check("SEO sitemap.xml: public pages + every live pair on https://hyduo.xyz, no /app/alerts or personal views",
      sts == 200 and "xml" in hs.get("content-type", "") and {"https://hyduo.xyz/", "https://hyduo.xyz/app", "https://hyduo.xyz/pair/xyz_NVDA--NVDA",
                                                              "https://hyduo.xyz/pair/BTC--BTC"} <= set(locs)
      and not any(x.endswith(("/app/alerts", "/app/positions", "/app/how")) for x in locs) and all(x.startswith("https://hyduo.xyz/") for x in locs),
      f"{len(locs)} urls")
_, _, rb = http("GET", "/robots.txt")
check("SEO robots.txt: Sitemap line, /app not blocked, /api/me still closed",
      "Sitemap: https://hyduo.xyz/sitemap.xml" in rb and "Disallow: /app" not in rb and "Disallow: /api/" in rb and "Allow: /api/pair/" in rb, rb.replace("\n", " | "))
hj = http("GET", "/")[2]
check("SEO home JSON-LD Organization + WebSite", '"@type":"Organization"' in hj and '"@type":"WebSite"' in hj)
check("SEO every page head written once (one title, one description, one og:title)",
      all(len(_re.findall(r'property="og:title"', http("GET", u)[2])) == 1 and len(_re.findall(r'name="description"', http("GET", u)[2])) == 1
          for u in ("/", "/faq", "/app/positions", "/pair/BTC--BTC")))
print("     meta ids missing (copywriter):", sorted(S.META_MISSING), flush=True)

# ---- small HTTP fixes -------------------------------------------------------------------------------------------------------------
sg, hg, bg = http("GET", "/img/og-1200x630.png", {"accept-encoding": "identity"})
sh_, hh_, bh = http("HEAD", "/img/og-1200x630.png", {"accept-encoding": "identity"})
check("SEO M5 HEAD on the preview image: the GET content-length, empty body", sh_ == 200 and hh_.get("content-length") == hg.get("content-length") and int(hg["content-length"]) > 1000,
      f"HEAD {hh_.get('content-length')} / GET {hg.get('content-length')}")
s308, h308, _ = http("GET", "/faq/?x=1")
check("SEO M6 trailing slash -> 308 (permanent)", s308 == 308 and h308.get("location") == "/faq?x=1", f"{s308} {h308.get('location')}")
_req = type("R", (), {"headers": {"fly-client-ip": "9.9.9.9"}, "client": type("C", (), {"host": "1.2.3.4"})()})()
ip_local = S._ip(_req)
os.environ["FLY_APP_NAME"] = "hyduo"
ip_fly = S._ip(_req)
os.environ.pop("FLY_APP_NAME")
check("M2 Fly-Client-IP trusted only on Fly", ip_local == "1.2.3.4" and ip_fly == "9.9.9.9", f"{ip_local} / {ip_fly}")
check("M12 /oneclick/TEST/… not served on a case-insensitive disk", S._disk("/oneclick/TEST/run.mjs") is None and http("GET", "/oneclick/TEST/run.mjs")[0] == 404)
# ---- www -> apex 301 on any platform, Brotli, /strings.json ?v= = hash of the served (filled) body --------------------
os.environ["FT_SITE"] = "https://hyduo.xyz"
sw, hw, _ = http("GET", "/faq?a=1&b=2", {"host": "www.hyduo.xyz"})
swh, _, _ = http("GET", "/healthz", {"host": "www.hyduo.xyz"})
swa, _, _ = http("GET", "/faq", {"host": "hyduo.xyz"})
swo, _, _ = http("GET", "/faq", {"host": "www.other.example"})
swr, hwr, _ = http("GET", "/", {"host": "WWW.hyduo.xyz:443"})
os.environ.pop("FT_SITE")
swl, _, _ = http("GET", "/faq", {"host": "www.hyduo.xyz"})
swlo, _, _ = http("GET", "/faq")
check("prod-14-11 www.<FT_SITE host> -> 301 https://hyduo.xyz + same path and query (no FLY_APP_NAME needed)",
      sw == 301 and hw.get("location") == "https://hyduo.xyz/faq?a=1&b=2" and swr == 301 and hwr.get("location") == "https://hyduo.xyz/", f"{sw} {hw.get('location')} / {swr}")
check("prod-14-11 www: /healthz, the apex, a foreign www., a run without https FT_SITE and 127.0.0.1 are not redirected",
      swh != 301 and swa == 200 and swo == 200 and swl == 200 and swlo == 200, (swh, swa, swo, swl, swlo))
import brotli as _brotli_t  # noqa: E402
import gzip as _gzip_t  # noqa: E402
_app = S._get("/app.js")
sb, hb, bb = http("GET", f"/app.js?v={_app['ver']}", {"accept-encoding": "gzip, deflate, br, zstd"}, raw=True)
sz, hz, bz = http("GET", f"/app.js?v={_app['ver']}", {"accept-encoding": "gzip, deflate"}, raw=True)
si, hi_, bi = http("GET", f"/app.js?v={_app['ver']}", {"accept-encoding": "identity"}, raw=True)
sb0, hb0, _ = http("GET", "/app.js", {"accept-encoding": "br;q=0, gzip"}, raw=True)
check("prod-14-11 br: JS with Accept-Encoding br -> content-encoding br, decodes to the exact body, smaller than gzip, Vary, immutable",
      sb == 200 and hb.get("content-encoding") == "br" and _brotli_t.decompress(bb) == _app["plain"] and len(bb) < len(bz)
      and hb.get("vary") == "Accept-Encoding" and hb.get("cache-control") == S.IMMUTABLE and hb.get("etag") == hz.get("etag"), f"br {len(bb)} / gzip {len(bz)} B")
check("prod-14-11 br: gzip-only client -> gzip, identity -> plain, br;q=0 -> gzip",
      hz.get("content-encoding") == "gzip" and _gzip_t.decompress(bz) == _app["plain"] and "content-encoding" not in hi_ and bi == _app["plain"]
      and hb0.get("content-encoding") == "gzip" and hz.get("vary") == hi_.get("vary") == "Accept-Encoding", (hz.get("content-encoding"), hi_.get("content-encoding"), hb0.get("content-encoding")))
_br_n = S.STATS["br_built"]
http("GET", f"/app.js?v={_app['ver']}", {"accept-encoding": "br"}, raw=True)
check("prod-14-11 br copy kept by content hash (second request builds nothing)", S.STATS["br_built"] == _br_n, S.STATS["br_built"])
_kinds = {}
for _u in ("/", "/base.css", "/strings.json", "/img/elysium.svg"):
    _s_, _h_, _b_ = http("GET", _u, {"accept-encoding": "gzip, br"}, raw=True)
    _kinds[_u] = (_s_, _h_.get("content-encoding"), _h_.get("vary"), _h_.get("content-encoding") == "br" and len(_brotli_t.decompress(_b_)) > 1000)
_dyn = (b'{"x":"' + b"y" * 4000 + b'"}', S._gz(b'{"x":"' + b"y" * 4000 + b'"}'), S._br(b'{"x":"' + b"y" * 4000 + b'"}', S.BR_Q_DYNAMIC))
_rq = lambda ae: type("R", (), {"headers": {"accept-encoding": ae}})()
_d1, _d2, _d3 = S._bytes(_rq("gzip, br"), _dyn, "application/json", {}), S._bytes(_rq("gzip"), _dyn, "application/json", {}), S._bytes(_rq(""), _dyn, "application/json", {})
_kinds["/api/state (_bytes)"] = (200, _d1.headers.get("content-encoding"), _d1.headers.get("vary"), _brotli_t.decompress(_d1.body) == _dyn[0])
check("prod-14-11 br on HTML, CSS, JSON, SVG and the per-second JSON (/api/state, /api/alerts), each with Vary: Accept-Encoding",
      all(v[0] == 200 and v[1] == "br" and v[2] == "Accept-Encoding" and v[3] for v in _kinds.values())
      and _d2.headers.get("content-encoding") == "gzip" and "content-encoding" not in _d3.headers and _d3.body == _dyn[0], _kinds)
_sj = S._get("/strings.json")
_hp = http("GET", "/faq")[2]
_sv = _re.search(r'/strings\.json\?v=([0-9a-f]{12})', _hp)
ss1, hs1, bs1 = http("GET", f"/strings.json?v={_sv.group(1) if _sv else ''}", {"accept-encoding": "identity"}, raw=True)
ss2, hs2, _ = http("GET", "/strings.json", {"accept-encoding": "identity"}, raw=True)
ss3, _, _ = http("GET", "/strings.json?v=000000000000", {"if-none-match": hs1.get("etag", "")})
check("prod-14-11 /strings.json: the page's ?v= is the sha256 of the served (filled) body -> immutable; without ?v= no-cache; 304 on ETag",
      _sv and _sv.group(1) == __import__("hashlib").sha256(bs1).hexdigest()[:12] and b"__BRAND__" not in bs1 and b"__SITE_URL__" not in bs1
      and hs1.get("cache-control") == S.IMMUTABLE and hs2.get("cache-control") == "no-cache" and hs1.get("etag") == f'"{_sv.group(1)}"' and ss3 == 304,
      f"{_sv.group(1) if _sv else None} {hs1.get('cache-control')} / {hs2.get('cache-control')} / {ss3}")
check("M13 HSTS without includeSubDomains", "includeSubDomains" not in S.SEC.get("strict-transport-security", ""))
os.environ["FT_SITE"] = "https://hyduo.xyz"; os.environ["FT_DEV_AUTH"] = "1"
dev_named = REAL_ADDRESS_OF({"host": "127.0.0.1", "x-dev-wallet": U}, "127.0.0.1")
os.environ.pop("FT_SITE"); os.environ.pop("FT_DEV_AUTH")
os.environ["FT_DEV_AUTH"] = "1"
dev_local = REAL_ADDRESS_OF({"host": "127.0.0.1", "x-dev-wallet": U}, "127.0.0.1")
os.environ.pop("FT_DEV_AUTH")
check("M3 dev sign-in never works when FT_SITE names a real site (still works on a local run without FT_SITE)", dev_named is None and dev_local == U,
      f"{dev_named} / {dev_local}")

# ==== data resilience ======================================================================
# A fake venue in process (no network): Hyperliquid main + xyz, Lighter stream / REST / details. Each Engine below is a fresh one.
import copy as _copy  # noqa: E402
import urllib.error as _uerr  # noqa: E402


def hlm(name, f, px=100.0, dex=""):
    base = name.split(":", 1)[1] if ":" in name else name
    return {"venue": "hl", "dex": dex, "dex_name": dex.upper() or "Hyperliquid", "name": name, "base": base, "f": f, "px": px, "oi": 5e6,
            "vol": 5e6, "taker": 0.045, "maxlev": 20, "growth": False}


FILL = [f"F{i}" for i in range(40)]                           # Lighter markets that pair with nothing (a realistic count for the 80 % rule)
FK0 = {"hl": {"": [hlm("BTC", 0.001), hlm("ETH", 0.001)] + [hlm(f"M{i}", 0.0) for i in range(10)],
              "xyz": [hlm("xyz:GOLD", 0.001, dex="xyz")] + [hlm(f"xyz:S{i}", 0.0, dex="xyz") for i in range(5)]},
       "lt": {**{s: 0.0 for s in FILL}, "BTC": 0.03, "ETH": 0.03, "XAU": 0.03}, "lt_px": {},
       "hl_fail": set(), "hl_n": {}, "lt_fail": False, "ws_n": None, "rest_n": None, "det_calls": 0, "extra_lt": {}}
FK = _copy.deepcopy(FK0)
REAL_V = {k: getattr(V, k) for k in ("hl_dexes", "hl_markets", "lt_details", "lt_stats_ws", "lt_stats_rest")}


def _f_hl(dx, venue):
    if dx in FK["hl_fail"]:
        raise OSError("down")
    ms = [dict(m) for m in FK["hl"][dx]]
    return ms[:FK["hl_n"][dx]] if dx in FK["hl_n"] else ms


def _f_det():
    FK["det_calls"] += 1
    return {s: {"id": i, "active": True, "mult": 100, "px": 100.0, "oi": 5e6, "vol": 5e6, "maxlev": 20} for i, s in enumerate(FK["lt"])}


def _f_lt_all():
    return {s: {"f": f, "settled": None, "px": FK["lt_px"].get(s, 100.0), "oi": 5e6, "vol": 5e6} for s, f in {**FK["lt"], **FK["extra_lt"]}.items()}


def _f_ws(expect=0):
    if FK["lt_fail"]:
        raise OSError("ws down")
    d = _f_lt_all()
    return dict(list(d.items())[:FK["ws_n"]]) if FK["ws_n"] is not None else d


def _f_rest():
    if FK["lt_fail"]:
        raise OSError("rest down")
    d = _f_lt_all()
    return dict(list(d.items())[:FK["rest_n"]]) if FK["rest_n"] is not None else d


V.hl_dexes = lambda: {"": "Hyperliquid", "xyz": "XYZ"}
V.hl_markets, V.lt_details, V.lt_stats_ws, V.lt_stats_rest = _f_hl, _f_det, _f_ws, _f_rest
V.HL_LIMIT.blocked_until = V.LT_LIMIT.blocked_until = 0


def fresh_engine():
    FK.clear(); FK.update(_copy.deepcopy(FK0))
    c.execute("DELETE FROM alerts")
    return E.Engine()


def open_keys():
    return {r["key"]: dict(r) for r in c.execute("SELECT * FROM alerts WHERE ended_at IS NULL")}


# ---- S5 one failed dex fetch at start no longer hides the dex for DEX_REFRESH_S ------------------------------------------------------
e5 = fresh_engine()
FK["hl_fail"] = {"xyz"}
e5.cycle()
n_first = sum(1 for p in e5.pairs if p["hl"]["dex"] == "xyz")
FK["hl_fail"] = set()
e5.cycle()
n_second = sum(1 for p in e5.pairs if p["hl"]["dex"] == "xyz")
check("data S5 xyz down in the first cycle after start: its pairs are back in the next cycle (was ~600 s: 73 pairs gone)",
      n_first == 0 and n_second == 1 and e5.dex["xyz"]["live"], f"xyz pairs {n_first} -> {n_second}")

# ---- S4 a failing HIP-3 dex: per-dex health, its pairs kept but fresh=False, the API says stale / partial -----------------------------
e5.cycle()
FK["hl_fail"] = {"xyz"}
e5.cycle()
px = e5.by_key.get("xyz_GOLD--XAU")
check("data S4 xyz fails: dex health err down / live false, HL «partial», its pair kept with fresh=False (main pairs fresh)",
      e5.dex["xyz"]["err"] == "down" and not e5.dex["xyz"]["live"] and e5.venue["hl"]["err"] == "partial" and px is not None and px["fresh"] is False
      and e5.by_key["BTC--BTC"]["fresh"] is True, f"dex {e5.dex['xyz']}, pair fresh {px and px['fresh']}")
FK["hl_fail"] = set()

# ---- S10 an empty or short HL answer is a failed read, not «live with 0 markets» -------------------------------------------------------
e10 = fresh_engine()
e10.cycle(); e10.cycle()
check("data setup: BTC, ETH, XAU alerts open after 2 cycles", set(open_keys()) == {"BTC--BTC", "ETH--ETH", "xyz_GOLD--XAU"}, sorted(open_keys()))
FK["hl"][""] = []
e10.cycle()
v10 = dict(e10.venue["hl"])
check("data S10 main dex answers an empty universe -> err down, live false, dex err «empty», last good BTC kept (fresh=False)",
      v10["err"] == "down" and not v10["live"] and e10.dex[""]["err"] == "empty" and e10.by_key.get("BTC--BTC", {}).get("fresh") is False, v10)
for _ in range(E.MISSING_CYCLES + 2):
    e10.cycle()
gone10 = [r["key"] for r in c.execute("SELECT key FROM alerts WHERE end_reason IS NOT NULL")]
check("data S10/U6 22 cycles of an empty main dex end nothing (was: BTC «market gone» after 20)", gone10 == [], gone10)
FK["hl"][""] = FK0["hl"][""][:3]                               # 3 of 12 markets: under half of the last good count
e10.cycle()
check("data S10 a dex answering under half its last good count is a failed read («short»)", e10.dex[""]["err"] == "short" and not e10.venue["hl"]["live"],
      e10.dex[""])
for _ in range(E.SHORT_ACCEPT_CYCLES):
    e10.cycle()
check("data S10 ... and becomes the new normal after SHORT_ACCEPT_CYCLES short reads in a row (a real delisting)",
      e10.dex[""]["live"] and e10.dex[""]["markets"] == 3, e10.dex[""])

# ---- S9 an incomplete Lighter stream is not a full read ----------------------------------------------------------------------------
e9 = fresh_engine()
e9.cycle(); e9.cycle()
FK["ws_n"] = 5                                                # the stream sends 5 of 43 markets and goes quiet
e9.cycle()
check("data S9 stream with 5 of 43 markets -> REST fallback, all 43 markets, pairs intact (was: «stream», 28 of 189 pairs)",
      e9.venue["lt"]["source"] == "rest" and e9.venue["lt"]["markets"] == 43 and len(e9.pairs) == 3, f"{e9.venue['lt']}, pairs {len(e9.pairs)}")
FK["rest_n"] = 5
for _ in range(4):
    e9.cycle()
check("data S9 stream and REST both short -> Lighter down, last good kept (fresh=False), «market gone» not counted",
      e9.venue["lt"]["err"] == "down" and not e9.venue["lt"]["live"] and len(e9.pairs) == 3 and all(p["fresh"] is False for p in e9.pairs)
      and not e9._missing and len(open_keys()) == 3, f"{e9.venue['lt']}, missing {e9._missing}")
FK["ws_n"] = FK["rest_n"] = None

# ---- S11 an open alert never ends on a leg not read in this cycle -------------------------------------------------------------------
e11 = fresh_engine()
e11.cycle(); e11.cycle()
la0 = open_keys()["ETH--ETH"]["last_at"]
FK["lt_fail"] = True
FK["hl"][""][1]["f"] = 0.0285                                 # with the old Lighter number the ETH gap is under half the fire line
time.sleep(1.05)
for _ in range(4):
    e11.cycle()
o11 = open_keys().get("ETH--ETH")
check("data S11 Lighter unread 4 cycles (< STALE_S): ETH stays open, last_at not moved (was: «faded» on one old number counted 3 times)",
      o11 is not None and o11["last_at"] == la0, f"open {o11 is not None}, last_at moved {o11 and o11['last_at'] - la0}")
FK["lt_fail"] = False
for _ in range(E.END_CYCLES):
    e11.cycle()
r11 = c.execute("SELECT end_reason FROM alerts WHERE key='ETH--ETH'").fetchone()
check("data S11 ... and fades after END_CYCLES fresh reads once Lighter is back", r11 and r11["end_reason"] == "faded", r11 and r11["end_reason"])

# ---- M4 a pair dropped by the price guard while both markets trade ends «not matched», not «market gone» ---------------------------
e4 = fresh_engine()
e4.cycle(); e4.cycle()
FK["lt_px"]["XAU"] = 105.0
for _ in range(E.MISSING_CYCLES):
    e4.cycle()
r4 = c.execute("SELECT end_reason FROM alerts WHERE key='xyz_GOLD--XAU'").fetchone()
check("data M4 price guard: both markets listed -> end_reason «not matched»", r4 and r4["end_reason"] == "not matched", r4 and r4["end_reason"])

# ---- M7 a new symbol on the stream refreshes orderBookDetails within a minute, not 5 -------------------------------------------------
e7 = fresh_engine()
e7.cycle()
d0 = FK["det_calls"]
FK["extra_lt"] = {"NEWC": 0.05}
e7._lt_det_at = time.time() - E.DETAILS_UNKNOWN_S - 1
e7.cycle()
check("data M7 unknown stream symbol -> orderBookDetails re-read (DETAILS_UNKNOWN_S, was DETAILS_REFRESH_S 300 s)", FK["det_calls"] == d0 + 1, FK["det_calls"] - d0)

# ---- M2 staleness at publication, reads stamped when they return --------------------------------------------------------------------
e2m = fresh_engine()
_slow_hl = V.hl_markets
V.hl_markets = lambda dx, v: (time.sleep(0.3), _f_hl(dx, v))[1]
t0 = time.time(); e2m.cycle()
V.hl_markets = _slow_hl
check("data M2 a read is stamped when it returned (xyz after main), the cycle is published after the reads",
      e2m._hl_at["xyz"] - t0 >= 0.55 and e2m.at >= e2m._hl_at["xyz"], f"main +{e2m._hl_at[''] - t0:.2f} s, xyz +{e2m._hl_at['xyz'] - t0:.2f} s")

# ---- S1 the hour mark: no fires, fades or flips in the first SETTLE_S ----------------------------------------------------------------
E.SETTLE_S = 300
H = (int(time.time()) // 3600 + 1) * 3600                      # the next hour mark (personal accounts must be «active»: real time)
es = fresh_engine()
es._hl_now, es._lt_now = {"", "xyz"}, True
for i in range(10):                                           # :00:00 .. :04:30, a hot fresh pair every cycle
    es._alerts(H + 30 * i, [pair("SOL--SOL")])
n_win = len(open_keys())
es._alerts(H + 300, [pair("SOL--SOL")]); n_300 = len(open_keys())
es._alerts(H + 330, [pair("SOL--SOL")]); n_330 = len(open_keys())
check("data S1 a pair hot from :00 does not fire inside the 5-min window, fires on the 2nd read after it (:05:30)",
      n_win == 0 and n_300 == 0 and n_330 == 1, f"{n_win} / {n_300} / {n_330}")
H2 = H + 3600
for i in range(10):                                           # the next hour: the gap reverses for the whole window
    es._alerts(H2 + 30 * i, [pair("SOL--SOL", f_hl=0.03, f_lt=0.001)])
n_open_win = len(open_keys())
es._alerts(H2 + 330, [pair("SOL--SOL")])                       # the gap is back after the window
check("data S1 a live alert whose gap reverses only during the hour's first 5 min stays open (29 such closed «flipped» on a local run)",
      n_open_win == 1 and len(open_keys()) == 1, f"{n_open_win} open in the window, {len(open_keys())} after")
pk = open_keys()["SOL--SOL"]["peak_net"]
es._alerts(H2 + 3600 + 30, [pair("SOL--SOL", f_hl=0.001, f_lt=0.5)])
check("data S1 a spike in the window does not set peak_net", open_keys()["SOL--SOL"]["peak_net"] == pk)
# personal, the same rule (and Telegram)
PS = "0x" + "5e" * 20
watch.seen(PS); PR.list_for(PS)
c.execute("DELETE FROM user_alerts WHERE address=?", (PS,))
c.execute("INSERT OR REPLACE INTO tg_chats (address, chat, username, linked_at) VALUES (?,?,?,?)", (PS, 5555, None, 0))
SENT.clear()
tg._api = lambda m, _http=15, **p: {"result": {"username": "hyduo_test_bot"}} if m == "getMe" else (SENT.append(p) or {"ok": True})
watch._streak.clear(); watch._last_end.clear(); arm(PS)
for i in range(10):
    watch.step([pair("APT--APT", f_hl=0.001, f_lt=0.02)], H + 30 * i)
drain()
n_pw = c.execute("SELECT COUNT(*) n FROM user_alerts WHERE address=? AND key='APT--APT'", (PS,)).fetchone()["n"]
for t in (H + 300, H + 330):
    watch.step([pair("APT--APT", f_hl=0.001, f_lt=0.02)], t)
drain()
n_pa = c.execute("SELECT COUNT(*) n FROM user_alerts WHERE address=? AND key='APT--APT'", (PS,)).fetchone()["n"]
tgn = [m for m in SENT if m["chat_id"] == 5555 and "gap open" in m["text"]]
check("data S1 personal: no fire (and no Telegram «new alert») in the window, one after it", n_pw == 0 and n_pa == 1 and len(tgn) == 1,
      f"{n_pw} / {n_pa}, tg {len(tgn)}")
SENT.clear()
for i in range(10):
    watch.step([pair("APT--APT", f_hl=0.03, f_lt=0.001)], H2 + 30 * i)
drain()
e_pw = c.execute("SELECT ended_at FROM user_alerts WHERE address=? AND key='APT--APT'", (PS,)).fetchone()["ended_at"]
check("data S1 personal: a reversal only inside the window ends nothing and sends no «ended»", e_pw is None and not [m for m in SENT if m["chat_id"] == 5555],
      f"ended {e_pw}, tg {len(SENT)}")
E.SETTLE_S = 0

# ---- S2 «flipped» needs END_CYCLES reads, public and personal ----------------------------------------------------------------------
e2f = fresh_engine()
e2f._hl_now, e2f._lt_now = {"", "xyz"}, True
T = time.time()
e2f._alerts(T, [pair("SUI--SUI")]); e2f._alerts(T + 30, [pair("SUI--SUI")])
e2f._alerts(T + 60, [pair("SUI--SUI", f_hl=0.03, f_lt=0.001)])          # one reversed read
e2f._alerts(T + 90, [pair("SUI--SUI")])
one = open_keys().get("SUI--SUI")
for i in range(E.END_CYCLES):
    e2f._alerts(T + 120 + 30 * i, [pair("SUI--SUI", f_hl=0.03, f_lt=0.001)])
r2 = c.execute("SELECT end_reason FROM alerts WHERE key='SUI--SUI'").fetchone()
check("data S2 public: one reversed read ends nothing; END_CYCLES in a row -> «flipped»", one is not None and r2["end_reason"] == "flipped",
      f"open after 1 flip {one is not None}, then {r2['end_reason']}")
SENT.clear()
watch.step([pair("APT--APT", f_hl=0.03, f_lt=0.001)], T + 4000); watch.step([pair("APT--APT")], T + 4030); drain()
e_one = c.execute("SELECT ended_at FROM user_alerts WHERE address=? AND key='APT--APT'", (PS,)).fetchone()["ended_at"]
for i in range(E.END_CYCLES):
    watch.step([pair("APT--APT", f_hl=0.03, f_lt=0.001)], T + 4060 + 30 * i)
drain()
r2p = c.execute("SELECT end_reason FROM user_alerts WHERE address=? AND key='APT--APT'", (PS,)).fetchone()["end_reason"]
ends = [m for m in SENT if m["chat_id"] == 5555]
check("data S2 personal: one reversed read sends no «ended»; END_CYCLES -> «flipped» and one Telegram message",
      e_one is None and r2p == "flipped" and len(ends) == 1, f"{e_one}, {r2p}, tg {len(ends)}")

# ---- S3 a restart keeps the cooldowns (public and personal): no second alert, no second «new alert» ---------------------------------
e3r = E.Engine()                                              # a new process: empty memory, same database
e3r._hl_now, e3r._lt_now = {"", "xyz"}, True
for i in range(4):
    e3r._alerts(T + 240 + 30 * i, [pair("SUI--SUI")])
n3 = c.execute("SELECT COUNT(*) n FROM alerts WHERE key='SUI--SUI'").fetchone()["n"]
check("data S3 public: after a restart the pair ended 2 min ago does not re-fire inside COOLDOWN_S (was: re-fired on the 2nd cycle)", n3 == 1, n3)
watch._last_end.clear(); watch._streak.clear(); watch._seeded[0] = False      # the same for personal alerts
SENT.clear()
for i in range(4):
    watch.step([pair("APT--APT", f_hl=0.001, f_lt=0.02)], T + 4300 + 30 * i)
drain()
n3p = c.execute("SELECT COUNT(*) n FROM user_alerts WHERE address=? AND key='APT--APT'", (PS,)).fetchone()["n"]
check("data S3 personal: after a restart no second row and no second Telegram «new alert»", n3p == 1 and not [m for m in SENT if m["chat_id"] == 5555],
      f"rows {n3p}, tg {len(SENT)}")

# ---- M5 personal «market gone» goes to Telegram ---------------------------------------------------------------------------------------
watch._last_end.clear(); watch._streak.clear()
c.execute("DELETE FROM user_alerts WHERE address=?", (PS,))
watch.step([pair("APT--APT", f_hl=0.001, f_lt=0.02)], T + 9000); watch.step([pair("APT--APT", f_hl=0.001, f_lt=0.02)], T + 9030); drain()
_eng_saved, watch._ENG[0] = watch._ENG[0], None
SENT.clear()
for i in range(E.MISSING_CYCLES):
    watch.step([pair("BTC--BTC", f_hl=0.001, f_lt=0.0012)], T + 9060 + 30 * i)
drain()
watch._ENG[0] = _eng_saved
r5 = c.execute("SELECT end_reason FROM user_alerts WHERE address=? AND key='APT--APT'", (PS,)).fetchone()
g5 = [m for m in SENT if m["chat_id"] == 5555 and "alert ended" in m["text"]]
check("data M5 personal «market gone» sends «ended» to Telegram (was: closed silently)", r5["end_reason"] == "market gone" and len(g5) == 1,
      f"{r5['end_reason']}, tg {len(g5)}")

# ---- S13 positions ask every live HIP-3 dex; one dex failing loses only its legs and says so ---------------------------------------
asked = []
_rp, _rl = POS._hl_post, POS._lt_get
POS._hl_post = lambda body: (asked.append(body.get("dex", "")), {"assetPositions": []})[1]
POS._lt_get = lambda path: {"sub_accounts": []}
POS._cache.clear(); pos_reset()
POS.of("0x" + "c1" * 20, [])
check("data S13 POS.of with no pairs asks main + every live HIP-3 dex (was: main only)", sorted(asked) == sorted({""} | V.HL_LIVE), asked)


def _pos_post(body):
    if body.get("dex") == "xyz":
        raise OSError("xyz down")
    return {"assetPositions": [{"position": {"coin": "BTC", "szi": "1", "entryPx": "100"}}]} if not body.get("dex") else {"assetPositions": []}


POS._hl_post = _pos_post
doc13 = POS.of("0x" + "c2" * 20, [])
POS._hl_post, POS._lt_get = _rp, _rl
check("data S13 xyz failing: main legs kept, errors name the dex", len(doc13["positions"]) == 1 and {"venue": "hl", "dex": "xyz"} in doc13["errors"],
      f"{len(doc13['positions'])} rows, errors {doc13['errors']}")

# ---- M1 Retry-After ----------------------------------------------------------------------------------------------------------------
L1 = V.Limiter(6000)
_ru = V.urllib.request.urlopen
V.urllib.request.urlopen = lambda req, timeout=0: (_ for _ in ()).throw(_uerr.HTTPError("http://x", 429, "Too Many", {"Retry-After": "120"}, None))
try:
    V._http("http://127.0.0.1:9/x", {}, L1)
except Exception:
    pass
V.urllib.request.urlopen = _ru
check("data M1 a 429 with Retry-After 120 blocks 120 s (was always 60)", 118 <= L1.blocked() <= 120, f"{L1.blocked():.0f} s")

# ---- B1 + S4 + S6 + S12 through the API: request-time freshness, stale pairs, reason, counts --------------------------------------------
c.execute("DELETE FROM alerts")
now = time.time()
for i in range(250):                                          # 250 open alerts and 230 ended today: both over the old LIMIT 200
    c.execute("""INSERT INTO alerts (key, sym, label, cls, hl_name, hl_venue, lt_sym, long, short, f_hl, f_lt, net, payback_h, fees_pct, liq, fired_at,
                 ended_at, end_reason, peak_net, last_net, last_f_hl, last_f_lt, last_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
              (f"K{i}--K{i}", f"K{i}", f"K{i}", "crypto", f"K{i}", "Hyperliquid", f"K{i}", "hl", "lt", 0.001, 0.02, 0.019, 9.0, 0.09, 1e6,
               int(now) - 3000 - i, None, None, 0.019, 0.019, 0.001, 0.02, int(now) - (5 if i else 400)))
for i in range(230):
    c.execute("""INSERT INTO alerts (key, sym, label, cls, hl_name, hl_venue, lt_sym, long, short, f_hl, f_lt, net, payback_h, fees_pct, liq, fired_at,
                 ended_at, end_reason, peak_net, last_net, last_f_hl, last_f_lt, last_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
              (f"Z{i}--Z{i}", f"Z{i}", f"Z{i}", "crypto", f"Z{i}", "Hyperliquid", f"Z{i}", "hl", "lt", 0.001, 0.02, 0.019, 9.0, 0.09, 1e6,
               int(now) - 600 - i, int(now) - 100, "faded", 0.019, 0.019, 0.001, 0.02, int(now) - 100))
eb = E.Engine()
FK.clear(); FK.update(_copy.deepcopy(FK0))
eb.cycle()
S.ENG = eb
S._cache.update(cycle=-1, docs={}, alerts={})
S._served.clear()
S._rebuild()
sB, _, bB = http("GET", "/api/state")
dB = json.loads(bB)
check("data S12 counts from COUNT(*): open 250, alerts_24h 480, ended_24h 230 (were capped by the last 200 rows)",
      dB["counts"]["open"] == 250 and dB["counts"]["alerts_24h"] == 480 and dB["counts"]["ended_24h"] == 230, dB["counts"])
al = json.loads(http("GET", "/api/alerts")[2])
check("data S12 /api/alerts first page: every open alert (250) + 200 ended", sum(1 for a in al if a["ended_at"] is None) == 250 and len(al) == 450, len(al))
lastE = [a for a in al if a["ended_at"] is not None][-1]
al2 = json.loads(http("GET", f"/api/alerts?before={lastE['fired_at']}&before_id={lastE['id']}")[2])
check("data S12 /api/alerts?before=&before_id= of the last ended row pages back (the 30 older ended ones, no open repeated)",
      len(al2) == 30 and all(a["ended_at"] is not None and a["fired_at"] < lastE["fired_at"] for a in al2), len(al2))
PA = "0x" + "9d" * 20                                          # personal: 205 ended + 3 open over a day (a local run's 0x9d38… had 205)
watch.seen(PA); PR.list_for(PA)
for i in range(208):
    c.execute("""INSERT INTO user_alerts (address, preset_id, key, sym, label, cls, hl_name, hl_venue, lt_sym, long, short, f_hl, f_lt, net, payback_h,
                 fees_pct, size_usd, fired_at, ended_at, end_reason, last_net, tg) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)""",
              (PA, "p", f"Q{i}--Q{i}", "Q", "Q", "crypto", "Q", "Hyperliquid", "Q", "hl", "lt", 0.001, 0.02, 0.019, 9.0, 0.09, 1000,
               int(now) - 50000 + i * 100, None if i < 3 else int(now) - 10, None if i < 3 else "faded", 0.019))
p1 = watch.alerts_of(PA, now, "whale")
le = [a for a in p1 if a["ended_at"] is not None][-1]
p2 = watch.alerts_of(PA, now, "whale", None, le["fired_at"], 200, le["id"])
check("data S12 personal journal: the 3 oldest-fired open alerts on page 1, 200 ended, the next page the other 5",
      sum(1 for a in p1 if a["ended_at"] is None) == 3 and len(p1) == 203 and len(p2) == 5, f"{len(p1)} / {len(p2)}")
stl = {a["key"]: a.get("stale") for a in al if a["ended_at"] is None}
check("data B1 open alerts carry stale at request time (last read 400 s ago -> stale, 5 s ago -> not)", stl["K0--K0"] is True and stl["K1--K1"] is False,
      (stl["K0--K0"], stl["K1--K1"]))
vb = dB["venues"]
check("data B1 /api/state live: ok, age_s small, data_ok, pair fresh / not stale, served_at",
      vb["hl"]["ok"] and vb["lt"]["ok"] and vb["hl"]["age_s"] <= 2 and dB["data_ok"] and dB["pairs"][0]["fresh"] and not dB["pairs"][0]["stale"]
      and abs(dB["served_at"] - time.time()) < 3, f"hl {vb['hl']['age_s']} s, data_ok {dB['data_ok']}")
for v in eb.venue.values():                                   # the cycle thread hangs 200 s: nothing new is built, nothing re-cached
    v["ok_at"] -= 200
for d in eb.dex.values():
    d["ok_at"] -= 200
eb.at -= 200
for p in eb.pairs:
    p["read_at"] -= 200
S._rebuild()
S._served.clear()
dS = json.loads(http("GET", "/api/state")[2])
check("data B1 stuck cycle: the same cached documents now answer ok:false, age_s >= 200, data_ok false, every pair stale (was ok, «9 s»)",
      not dS["venues"]["hl"]["ok"] and not dS["venues"]["lt"]["ok"] and dS["venues"]["hl"]["age_s"] >= 200 and not dS["data_ok"]
      and all(p["stale"] for p in dS["pairs"]) and dS["cycle_age_s"] >= 200,
      f"hl ok {dS['venues']['hl']['ok']} age {dS['venues']['hl']['age_s']}, data_ok {dS['data_ok']}")
eb2 = E.Engine()
FK.clear(); FK.update(_copy.deepcopy(FK0))
eb2.cycle(); eb2.cycle()
FK["hl_fail"] = {"xyz"}
eb2.cycle()
S.ENG = eb2
S._rebuild(); S._served.clear()
d4 = json.loads(http("GET", "/api/state")[2])
pg4 = next((p for p in d4["pairs"] if p["key"] == "xyz_GOLD--XAU"), None)
check("data S4 API: hl.down_dexes [xyz], partial, dexes.xyz.ok false; the xyz pair fresh:false stale:true, BTC not stale",
      d4["venues"]["hl"]["down_dexes"] == ["xyz"] and d4["venues"]["hl"]["partial"] and d4["venues"]["hl"]["dexes"]["xyz"]["ok"] is False
      and pg4 and pg4["fresh"] is False and pg4["stale"] is True and not next(p for p in d4["pairs"] if p["key"] == "BTC--BTC")["stale"],
      f"{d4['venues']['hl']['down_dexes']}, pair {pg4 and (pg4['fresh'], pg4['stale'])}")
pp4 = json.loads(http("GET", "/api/pair/xyz_GOLD--XAU")[2])
check("data S4 /api/pair of the dex-down pair: pair.stale true and venues in the answer", pp4["pair"]["stale"] and "venues" in pp4 and "data_ok" in pp4,
      pp4["pair"]["stale"])
eb2.last_known = dict(eb2.last_known)
with eb2.lock:                                                # the xyz pair left the feed (dex out > STALE_S)
    eb2.by_key = {k: p for k, p in eb2.by_key.items() if k != "xyz_GOLD--XAU"}
    eb2.pairs = [p for p in eb2.pairs if p["key"] != "xyz_GOLD--XAU"]
pp6 = json.loads(http("GET", "/api/pair/xyz_GOLD--XAU")[2])
check("data S6 /api/pair, pair out while its dex is down: pair null, reason venue_down, last = the pair as last read (stale)",
      pp6["pair"] is None and pp6["reason"] == "venue_down" and pp6["last"] and pp6["last"]["stale"] and pp6["last"]["key"] == "xyz_GOLD--XAU",
      f"{pp6['reason']}, last {bool(pp6['last'])}")
st6, h6, _ = http("GET", "/pair/xyz_GOLD--XAU")
check("data S6 /pair page of that pair: 503 + Retry-After (not 404, not «isn't trading»)", st6 == 503 and h6.get("retry-after") == "30", st6)
FK["hl_fail"] = set()
eb2.cycle(); eb2.cycle()
with eb2.lock:
    eb2.by_key = {k: p for k, p in eb2.by_key.items() if k != "xyz_GOLD--XAU"}
pp7 = json.loads(http("GET", "/api/pair/xyz_GOLD--XAU")[2])
check("data S6 both exchanges and the dex fine, pair not built -> reason not_paired", pp7["pair"] is None and pp7["reason"] == "not_paired", pp7["reason"])
check("data S6 /api/state carries last_good counters (pairs, by_cls, markets) for pages during an outage",
      (d4.get("last_good") or {}).get("pairs") == 3 and "by_cls" in d4["last_good"], d4.get("last_good"))
S.ENG.cycles = 0
S._cache.update(cycle=-1, docs={})
sw, hw, bw = http("GET", "/api/state")
check("data M6 warming answer: 503 + started_at + retry_after (the page can say «starting up»)", sw == 503 and "started_at" in json.loads(bw) and hw.get("retry-after") == "5", bw)
for k, f in REAL_V.items():
    setattr(V, k, f)

# ---- static: content-hashed icon names are immutable (iconset.js asks without ?v=) ------------------------------------------------------
_icons = sorted(os.listdir(os.path.join(S.WEB, "icons")))
_hashed = next((n for n in _icons if _re.match(r"^.+\.[0-9a-f]{6,}\.[A-Za-z0-9]{2,5}$", n)), None)
si, hi_, _ = http("GET", "/icons/" + _hashed) if _hashed else (None, {}, "")
check("static icons/NAME.<hash>.<ext> without ?v= -> immutable, max-age=1y", si == 200 and hi_.get("cache-control") == S.IMMUTABLE, f"{_hashed}: {hi_.get('cache-control')}")
check("static hashed-name rule only for icons/<NAME>.<6+ hex>.<ext> (not other dirs, not short hex)",
      not S._HASHED_ICON.match("/img/og.c76f59.png") and not S._HASHED_ICON.match("/icons/AAPL.c7f.webp") and not S._HASHED_ICON.match("/icons/AAPL.webp")
      and S._HASHED_ICON.match("/icons/1000PEPE.c76f59.webp") is not None)

# ---- security r2 R1: a trailing-slash redirect never becomes protocol-relative -------------------------------------------------------
for raw_path, want in (("//evil.example/", "/evil.example"), ("/\\evil.example/", "/evil.example")):
    sr, hr, _ = http("GET", raw_path)
    check(f"r2 R1 GET {raw_path} -> 308 to {want} (never //evil.example)", sr == 308 and hr.get("location") == want, f"{sr} {hr.get('location')}")

# ---- SEO /app/pairs h1 from the server; perf P-12 /scene.js stamped and immutable ----------------------------------------------------
_sp, _, _bp = http("GET", "/app/pairs")
_h1 = _re.findall(r"<h1[^>]*>(.*?)</h1>", _bp, _re.S)
check("SEO /app/pairs: the HTML carries <h1> «pairs.title» (Live markets), not «Live alerts»", _sp == 200 and _h1 == [S._s("pairs.title", "Live markets")], _h1)
check("SEO /app keeps its own h1", _re.findall(r"<h1[^>]*>(.*?)</h1>", http("GET", "/app")[2], _re.S) == ["Live alerts"])
_scene = S._get("/scene.js")
_land = S._get("/landing.js")["plain"].decode()
_idx = http("GET", "/")[2]
check("perf P-12 pages load /scene.js?v=<its version> (stamped <script>)", _scene and f"/scene.js?v={_scene['ver']}" in _idx, _scene and _scene["ver"])
_ss, _sh, _ = http("GET", f"/scene.js?v={_scene['ver']}", {"accept-encoding": "identity"})
check("perf P-12 /scene.js?v= is immutable", _ss == 200 and _sh.get("cache-control") == S.IMMUTABLE, _sh.get("cache-control"))
_refs = []
for _root in (S.WEB, S.ONECLICK):
    for _dp, _dn, _fn in os.walk(_root):
        _dn[:] = [d for d in _dn if d not in ("node_modules", "vendor", "test")]
        for _n in _fn:
            if _n.endswith((".js", ".mjs", ".html")):
                for _e in S.JS_ENTRIES:
                    if os.path.basename(_e) in open(os.path.join(_dp, _n), encoding="utf-8", errors="replace").read() and _n != os.path.basename(_e):
                        _refs.append((_e, _n))
check("perf P-12 no JS module imports a JS_ENTRIES module (pages load it by one stamped <script>, so it never loads twice)",
      not [r for r in _refs if not r[1].endswith(".html")], _refs)

# ---- round 3: reserve only with the gate on; view h1s; Telegram relink tells the old chat; engine_paused ---------------------------------
_real_tier = S.watch.tier
S.watch.tier = lambda a: "whale"
os.environ.pop("TOKEN_CA", None)
pr_open = S._pos_priority("0x" + "a1" * 20)
os.environ["TOKEN_CA"] = "0x" + "11" * 20
pr_on = S._pos_priority("0x" + "a1" * 20)
S.watch.tier = lambda a: "free"
pr_free = S._pos_priority("0x" + "a1" * 20)
os.environ.pop("TOKEN_CA", None)
S.watch.tier = _real_tier
check("r3 S2 positions reserve: never while the gate is open (all Whale), Holder/Whale only with the gate on",
      pr_open is False and pr_on is True and pr_free is False, (pr_open, pr_on, pr_free))
for _v, _id in (("positions", "app.positions.title"), ("presets", "app.presets.title"), ("telegram", "app.telegram.title"), ("settings", "app.settings.title")):
    _hv = _re.findall(r"<h1[^>]*>(.*?)</h1>", http("GET", "/app/" + _v)[2], _re.S)
    check(f"r3 SEO /app/{_v}: the HTML h1 is strings {_id}", _hv == [S._s(_id, None)], _hv)
SENT.clear()
tg._api = lambda m, _http=15, **p: {"result": {"username": "hyduo_test_bot"}} if m == "getMe" else (SENT.append(p) or {"ok": True})
MW = "0x" + "4d" * 20
c.execute("DELETE FROM tg_chats WHERE address=? OR chat IN (8801, 8802)", (MW,))
for _chat in (8801, 8802):                                     # linked in chat 8801, then the same wallet links chat 8802
    _code = tg.link_url(MW)["link"].split("c_")[1]
    tg.handle({"message": {"chat": {"id": _chat, "type": "private"}, "from": {"username": "u"}, "text": "/start c_" + _code}}, lambda a: "Main", watch.tier, watch.value_usd)
drain()
_old = [m for m in SENT if m["chat_id"] == 8801 and "linked to another Telegram chat" in m["text"]]
_now = c.execute("SELECT chat FROM tg_chats WHERE address=?", (MW,)).fetchone()
check("r3 M8 relink: the old chat gets tg.link.moved (queued), the wallet now points at the new chat", len(_old) == 1 and _now["chat"] == 8802,
      f"old chat msgs {len(_old)}, linked {_now['chat'] if _now else None}")
SENT.clear()
_code = tg.link_url(MW)["link"].split("c_")[1]
tg.handle({"message": {"chat": {"id": 8802, "type": "private"}, "from": {"username": "u"}, "text": "/start c_" + _code}}, lambda a: "Main", watch.tier, watch.value_usd)
drain()
check("r3 M8 relinking the same chat sends no «moved»", not [m for m in SENT if "linked to another Telegram chat" in m["text"]])
_lv = S._live(time.time())
check("r3 N3 /api/state engine_paused: true when our own cycle is older than live_age_s", "engine_paused" in _lv and isinstance(_lv["engine_paused"], bool), _lv.get("engine_paused"))

# ---- prod-14-11-app C-1: personal time = public time; activation sends no burst --------------------------------------------------------
E.SETTLE_S = 0
c.execute("DELETE FROM alerts"); c.execute("DELETE FROM user_alerts")
watch._streak.clear(); watch._last_end.clear(); SENT.clear()
tg._api = lambda m, _http=15, **p: {"result": {"username": "hyduo_test_bot"}} if m == "getMe" else (SENT.append(p) or {"ok": True})
CA1 = "0x" + "c1" * 20
watch.seen(CA1); PR.list_for(CA1)
c.execute("INSERT OR REPLACE INTO tg_chats (address, chat, username, linked_at) VALUES (?,?,?,?)", (CA1, 6161, None, 0))
T1 = time.time()
ec = fresh_engine(); ec._hl_now, ec._lt_now = {"", "xyz"}, True
pa, pb = pair("AAVE--AAVE", f_hl=0.001, f_lt=0.02), pair("UNI--UNI", f_hl=0.001, f_lt=0.02)
ec._alerts(T1 - 3600, [pa]); ec._alerts(T1 - 3570, [pa])                 # the public alert on AAVE opened an hour ago
pub_at = c.execute("SELECT fired_at FROM alerts WHERE key='AAVE--AAVE' AND ended_at IS NULL").fetchone()["fired_at"]
watch._armed.pop(CA1, None)                                               # the account signs in now: AAVE and UNI already match
watch.step([pa, pb], T1); watch.step([pa, pb], T1 + 30); drain()
ua = {r["key"]: dict(r) for r in c.execute("SELECT * FROM user_alerts WHERE address=?", (CA1,))}
check("C-1 personal alert on a market open in the public feed takes the public fired_at; own_at = when the account's opened",
      "AAVE--AAVE" in ua and ua["AAVE--AAVE"]["fired_at"] == pub_at and ua["AAVE--AAVE"]["own_at"] == int(T1 + 30),
      {k: (v["fired_at"] - pub_at, v["own_at"]) for k, v in ua.items()})
check("C-1 no public alert -> fired_at is the account's own time", "UNI--UNI" in ua and ua["UNI--UNI"]["fired_at"] == int(T1 + 30))
check("C-1 activation: markets already matching open in the list, no Telegram «new alert» (no burst)",
      len(ua) == 2 and not [m for m in SENT if m["chat_id"] == 6161], f"{len(ua)} open, tg {len([m for m in SENT if m['chat_id'] == 6161])}")
pc = pair("LINK--LINK", f_hl=0.001, f_lt=0.02)                            # a market that starts matching after the activation
watch.step([pa, pb, pc], T1 + 60); watch.step([pa, pb, pc], T1 + 90); drain()
newm = [m for m in SENT if m["chat_id"] == 6161 and "gap open" in m["text"]]
check("C-1 after activation: a new market goes to Telegram, one message", len(newm) == 1 and "LINK" in newm[0]["text"], len(newm))
SENT.clear()
for i in range(E.END_CYCLES):                                             # a quiet alert ends: no «ended» either (its «new alert» never went)
    watch.step([pair("UNI--UNI", f_hl=0.03, f_lt=0.001), pa, pc], T1 + 120 + 30 * i)
drain()
check("C-1 a quiet alert that ends sends no «ended»", not [m for m in SENT if m["chat_id"] == 6161], len(SENT))
pre1 = PR.main_of(CA1)
PR.update(CA1, pre1["id"], {**pre1, "size_usd": 2000}, "whale")             # an edit of the main preset re-activates: no burst again
pd_ = pair("ATOM--ATOM", f_hl=0.001, f_lt=0.02)
SENT.clear(); watch.step([pa, pc, pd_], T1 + 400); watch.step([pa, pc, pd_], T1 + 430); drain()
check("C-1 main preset edited: markets already matching open quietly", not [m for m in SENT if m["chat_id"] == 6161] and
      c.execute("SELECT COUNT(*) n FROM user_alerts WHERE address=? AND key='ATOM--ATOM'", (CA1,)).fetchone()["n"] == 1)
c.execute("UPDATE user_alerts SET fired_at=?, own_at=NULL WHERE address=? AND key='AAVE--AAVE'", (int(T1 + 500), CA1))  # an old row (before C-1)
watch._seeded[0] = False; watch.seed_cooldowns(T1 + 510)
r_ = c.execute("SELECT fired_at, own_at FROM user_alerts WHERE address=? AND key='AAVE--AAVE'", (CA1,)).fetchone()
check("C-1 on start: open personal alerts from before take the public time, own_at keeps theirs", r_["fired_at"] == pub_at and r_["own_at"] == int(T1 + 500), dict(r_))
pre1 = PR.main_of(CA1)
check("C-1 hold time counts from own_at, not the public time", watch.hold_due({"fired_at": 100, "own_at": 5000}, {**pre1, "hold_h": 1}, "whale") == 5000 + 3600)

# ---- sizes: $ of every alert in the list follow the CURRENT main preset size; size_usd keeps the size at the alert
pre1 = PR.main_of(CA1)
PR.update(CA1, pre1["id"], {**pre1, "size_usd": 1000}, "whale")
c.execute("UPDATE user_alerts SET size_usd=1000 WHERE address=?", (CA1,))
PBK = {p_["key"]: p_ for p_ in [pa, pc, pd_]}
L1 = watch.alerts_of(CA1, T1 + 600, "whale", PBK)
o1 = [x for x in L1 if x["ended_at"] is None and x.get("net_now") is not None]
pre1 = PR.main_of(CA1)
PR.update(CA1, pre1["id"], {**pre1, "size_usd": 10000}, "whale")              # the size goes $1,000 -> $10,000
L2 = watch.alerts_of(CA1, T1 + 600, "whale", PBK)
o2 = {x["id"]: x for x in L2 if x["ended_at"] is None and x.get("net_now") is not None}
check("sizes: open alerts re-priced at the new size at once ($ = size × gap, both from the current preset)",
      o1 and all(abs(o2[x["id"]]["usd_h_now"] - 10000 * o2[x["id"]]["net_now"] / 100) < 1e-9 and o2[x["id"]]["size_usd_now"] == 10000 for x in o1)
      and all(abs(o2[x["id"]]["usd_h_now"] / x["usd_h_now"] - 10) < 1e-6 for x in o1 if x["usd_h_now"]), [(x["key"], x["usd_h_now"]) for x in o1])
check("sizes: ended and open alerts — usd_h at the alert uses the current size too; size_usd keeps the size at the alert (history)",
      all(abs(x["usd_h"] - 10000 * x["net"] / 100) < 1e-9 and x["size_usd"] == 1000 for x in L2), [(x["key"], x["usd_h"], x["size_usd"]) for x in L2][:3])
pre1 = PR.main_of(CA1)
PR.update(CA1, pre1["id"], {**pre1, "size_usd": 1000}, "whale")               # and back
L3 = watch.alerts_of(CA1, T1 + 600, "whale", PBK)
check("sizes: back to $1,000 — the list is priced at $1,000 again",
      all(abs(x["usd_h"] - 1000 * x["net"] / 100) < 1e-9 and x["size_usd_now"] == 1000 for x in L3), len(L3))

# ---- 16.11 launch day: FT_GATE_MODE=open — the CA is out, every tier stays open ----------------------------
from starlette.requests import Request as _Rq  # noqa: E402
_gw = "0x" + "6e" * 20
_rq = lambda w=None: _Rq({"type": "http", "method": "GET", "path": "/", "query_string": b"", "headers": [(b"x-dev-wallet", w.encode())] if w else [],
                         "client": ("127.0.0.1", 1), "server": ("127.0.0.1", 8780), "scheme": "http", "root_path": ""})
_env0 = {k: os.environ.get(k) for k in ("TOKEN_CA", "FT_GATE_MODE", "FT_GATE_BEFORE_CA")}
_real_tier = S.watch.tier
for _k in _env0:
    os.environ.pop(_k, None)
_no = (TG.public()["gate"], TG.public()["ca"], TG.viewer(None)["tier"], S._view(_rq()), TG.viewers([_gw])[_gw]["tier"])
check("gate mode: no CA — as before: gate open, no CA, everyone Whale, full view", _no == ("open", None, "whale", "full", "whale"), _no)
os.environ["FT_GATE_MODE"] = "open"
_no2 = (TG.public()["gate"], TG.viewer(None)["tier"])
os.environ["FT_GATE_BEFORE_CA"] = "free"
_no3 = (TG.public()["gate"], TG.viewer(None)["tier"], S._view(_rq()))
os.environ.pop("FT_GATE_BEFORE_CA")
check("gate mode: no CA — FT_GATE_MODE changes nothing (open stays open, FT_GATE_BEFORE_CA=free stays free)",
      _no2 == ("open", "whale") and _no3 == ("free", "free", "free"), (_no2, _no3))
os.environ.update(TOKEN_CA="0x" + "11" * 20, FT_GATE_MODE="open")
TG._bal.clear(); TG._bal_fail.clear()
_rpc_calls = []
_real_rpc = TG.rpc
TG.rpc = lambda *a, **k: (_rpc_calls.append(a[0]), _real_rpc(*a, **k))[1]
_pub = TG.public()
_st, _hd, _tok = http("GET", "/api/token")
_tokj = json.loads(_tok)
_v_anon, _v_w = TG.viewer(None), TG.viewer(_gw)
_me = json.loads(http("GET", "/api/me", {"x-dev-wallet": _gw})[2])
_open = (_pub["ca"], _pub["gate"], _tokj.get("ca"), _tokj.get("gate"), _v_anon["tier"], _v_w["tier"], _v_w["gate"], S._view(_rq()), S._view(_rq(_gw)),
         TG.viewers([_gw, accts[0]])[accts[0]]["tier"], S.watch.tier(_gw), _me.get("tier"), _me.get("gate"), _me.get("limits", {}).get("presets"))
check("gate mode open + CA: /api/token gives the CA and gate open; anyone and any wallet is Whale; /api/state & /api/alerts view full; /api/me Whale, 10 presets",
      _open == ("0x" + "11" * 20, "open", "0x" + "11" * 20, "open", "whale", "whale", "open", "full", "full", "whale", "whale", "whale", "open", 10), _open)
check("gate mode open + CA: no balance is read from the node (no eth_call for tiers)", "eth_call" not in _rpc_calls, _rpc_calls)
check("gate mode open + CA: positions reserve off (everyone Whale), as with the gate open before the CA", S._pos_priority(_gw) is False)
_dl = (TG.delay_s(S.watch.tier(_gw), "crypto"), TG.delay_s(S.watch.tier(_gw), "stock"), TG.delay_s(TG.viewer(None)["tier"], "crypto"))
check("gate mode open + CA: no Free delay for anyone (personal and public alerts real-time)", _dl == (0, 0, 0), _dl)
_pd = PR.create(_gw, {"name": "Gate test", "threshold": {"kind": "pct", "value": 0.02}, "hold_h": 3, "size_usd": 1000, "leverage": 2}, S.watch.tier(_gw))
check("gate mode open + CA: Holder/Whale preset options (own alert level, hold time) are accepted", bool(_pd and _pd.get("id")) and float(_pd.get("hold_h") or 0) == 3, _pd)
SENT.clear()
c.execute("DELETE FROM tg_chats WHERE address=? OR chat=8803", (_gw,))
_code = tg.link_url(_gw)["link"].split("c_")[1]
tg.handle({"message": {"chat": {"id": 8803, "type": "private"}, "from": {"username": "u"}, "text": "/start c_" + _code}}, lambda a: "Main", watch.tier, watch.value_usd)
drain()
check("gate mode open + CA: Telegram links with no «needs Holder» note", not [m for m in SENT if "need Holder" in m["text"]] and any("Linked to" in m["text"] for m in SENT),
      [m["text"].splitlines()[0] for m in SENT])
os.environ.pop("FT_GATE_MODE")
TG._bal.clear(); TG._bal_fail.clear()
_on = (TG.public()["gate"], TG.viewer(None)["tier"], TG.viewer(_gw, cached=True)["tier"], S._view(_rq()), TG.delay_s("free", "crypto"), TG.delay_s("free", "stock"),
       json.loads(http("GET", "/api/token")[2]).get("gate"))
check("gate mode on (default) + CA: tiers apply — anon and unread wallets Free, view free, Free delay 300 s crypto / 1800 s stocks",
      _on == ("on", "free", "free", "free", 300, 1800, "on"), _on)
# ---- hotfix ENGINE-1: Free /api/pair — hours and stab in the direction of the delayed pair served ---------
_fk, _tn = "ZZFLIP--ZZFLIP", time.time()
_fp = pair(_fk, f_hl=0.001, f_lt=0.012)                       # live now: long Hyperliquid
_h0 = int(_tn // 3600) * 3600
store.put_paid("hl", "ZZFLIP", [(_h0 - i * 3600, 0.004) for i in range(1, 6)])   # settled hours: HL paid more -> long Lighter earned +0.003/h
store.put_paid("lt", "ZZFLIP", [(_h0 - i * 3600, 0.001) for i in range(1, 6)])
_dc = TG.delay_s("free", "crypto")
_fsnap = (_tn - _dc - 100, {_fk: (0.012, 0.001, 0.011, 0.09 / 0.011, "lt", "hl", True)})   # a delay ago the side was the other way: long Lighter
_fpd = S._free_pair(S._pair_public(_fp, E.stability(_fp, _tn)), _tn, {_dc: _fsnap})
_bk0, _fp0 = S.ENG.by_key, S._cache["free_pairs"]
S.ENG.by_key = {**_bk0, _fk: _fp}
S._cache["free_pairs"] = {**_fp0, _fk: _fpd}
_ff = json.loads(http("GET", "/api/pair/" + _fk)[2])
_fh = [h["net"] for h in _ff["hours"]]
_ffs = (_ff["view"], _ff["pair"]["long"], len(_fh), all(n > 0 for n in _fh), _ff["pair"]["stab"])
check("hotfix ENGINE-1 Free /api/pair, side flipped since the delayed snapshot: hours and stab follow the served long (lt), net > 0, held 5/5",
      _ffs == ("free", "lt", 5, True, {"hours": 5, "held": 5}), _ffs)
os.environ["FT_GATE_MODE"] = "open"
_fl = json.loads(http("GET", "/api/pair/" + _fk)[2])
_fls = (_fl["view"], _fl["pair"]["long"], len(_fl["hours"]), all(h["net"] < 0 for h in _fl["hours"]), _fl["pair"]["stab"])
check("hotfix ENGINE-1 live view of the same pair unchanged: long hl, hours net < 0, held 0/5", _fls == ("full", "hl", 5, True, {"hours": 5, "held": 0}), _fls)
os.environ.pop("FT_GATE_MODE")
S.ENG.by_key, S._cache["free_pairs"] = _bk0, _fp0
c.execute("DELETE FROM paid WHERE market='ZZFLIP'")
os.environ["FT_GATE_MODE"] = "nonsense"
check("gate mode: an unknown value means on", TG.public()["gate"] == "on")
TG.rpc = _real_rpc
c.execute("DELETE FROM tg_chats WHERE address=?", (_gw,))
for _k, _v in _env0.items():
    if _v is None:
        os.environ.pop(_k, None)
    else:
        os.environ[_k] = _v

print("\n" + ("ALL PASSED" if not FAILS else f"{len(FAILS)} FAILED: " + "; ".join(FAILS)), flush=True)
os._exit(0 if not FAILS else 1)
