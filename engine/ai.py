"""Ask AI: a plain-English read of one market's gap, written by a model through OpenRouter, server side only.

The model gets the numbers the visitor's page shows — the /api/pair/{key} document of the visitor's own view (Free = the delayed
snapshot, with its «as of» time) — every number already formatted with its units, and a system prompt that forbids predictions,
advice, yearly figures and dollar promises. The browser never talks to OpenRouter; the key lives only in the server's environment.

Env: OPENROUTER_API_KEY (absent = «off»), FT_AI_DAILY_USD (global spend cap per UTC day, default 3), FT_AI_FREE / FT_AI_HOLDER /
FT_AI_WHALE (questions per UTC day, default 3 / 20 / 200), FT_AI_BASE_URL (tests: a fake OpenRouter), FT_AI_TIMEOUT_S (default 12).
Counters per UTC day live in SQLite (store.db): by wallet when signed in, by IP when not (IPv6 by /64), so a new browser does not
reset them. An answer is cached 60 s per (market, model, view, size bucket); a cached answer costs no question and no money.
The $ figures (gap per hour, round-trip fees) are on the ticket's size per leg (size_usd, $10…$1,000,000, default $10,000)."""
from __future__ import annotations

import ipaddress
import json
import logging
import math
import os
import re
import threading
import time
import urllib.error
import urllib.request
from collections import OrderedDict

import store

log = logging.getLogger("hyduo.ai")

# One model per family, cheap and fast (ids checked on https://openrouter.ai/api/v1/models, 28.11.2026). Price = $ per 1M tokens, used
# only when OpenRouter's answer carries no cost. reasoning: off by default ({"enabled": false}); with reasoning on, Claude Haiku spent all
# 400 tokens thinking and returned nothing (probe 29.11). Probe 29.11, one real call each: 1.2-2.3 s, $0.00014-0.0013 per answer.
MODELS: "OrderedDict[str, dict]" = OrderedDict([
    ("claude", {"id": "anthropic/claude-haiku-5.5", "name": "Claude Haiku 5.5", "family": "Claude", "logo": "/img/models/claude.svg",
                "in": 0.10, "out": 0.50}),
    ("gpt", {"id": "openai/gpt-6-luna", "name": "GPT-6 Luna", "family": "GPT", "logo": "/img/models/openai.svg", "in": 0.10, "out": 0.50}),
    ("gemini", {"id": "google/gemini-3.5-flash-lite", "name": "Gemini 3.5 Flash Lite", "family": "Gemini", "logo": "/img/models/gemini.svg",
                "in": 0.30, "out": 2.50, "reasoning": {"effort": "minimal", "exclude": True}}),   # 400 on {"enabled": false} (probe 29.11)
    ("grok", {"id": "x-ai/grok-4.3", "name": "Grok 4.3", "family": "Grok", "logo": "/img/models/grok.svg", "in": 1.25, "out": 2.50}),
    ("deepseek", {"id": "deepseek/deepseek-v4.1-flash", "name": "DeepSeek V4.1 Flash", "family": "DeepSeek", "logo": "/img/models/deepseek.svg",
                  "in": 0.05, "out": 0.57}),
])
DEFAULT = "claude"
MAX_TOKENS = 400            # a hard cap, not a target: answers are 136-283 tokens (probe 29.11); 220 would cut Claude Haiku mid-line
TEMPERATURE = 0.2
CACHE_S = 60
MAX_INFLIGHT = 6
SIZE = 10000                # the public size: $ / h on $10,000 a leg, as on every public page; the default when the ticket sends none
SIZE_MIN, SIZE_MAX = 10, 1_000_000
CHIPS = (1000, 5000, 10000, 25000)  # the ticket's quick sizes (core.js SIZES)
VN = {"hl": "Hyperliquid", "lt": "Lighter"}
CLS = {"crypto": "crypto", "stock": "stock", "commodity": "commodity", "fx": "index or FX"}

_lock = threading.Lock()
_cache: "OrderedDict[tuple, tuple]" = OrderedDict()
_inflight = [0]


def _env_f(name: str, d: float) -> float:
    try:
        v = float(os.environ.get(name) or d)
        return v if math.isfinite(v) and v >= 0 else d
    except ValueError:
        return d


def key() -> str:
    return (os.environ.get("OPENROUTER_API_KEY") or "").strip()


def enabled() -> bool:
    return bool(key())


def base_url() -> str:
    return (os.environ.get("FT_AI_BASE_URL") or "https://openrouter.ai/api/v1").rstrip("/")


def daily_cap() -> float:
    return _env_f("FT_AI_DAILY_USD", 3.0)


def limit(tier: str) -> int:
    return int({"free": _env_f("FT_AI_FREE", 3), "holder": _env_f("FT_AI_HOLDER", 20), "whale": _env_f("FT_AI_WHALE", 200)}.get(tier, _env_f("FT_AI_FREE", 3)))


def day(now: float | None = None) -> str:
    return time.strftime("%Y-%m-%d", time.gmtime(now if now is not None else time.time()))


def who_ip(ip: str) -> str:
    """The counter key of a signed-out visitor: the IP, IPv6 cut to its /64 (one home network = one counter)."""
    try:
        a = ipaddress.ip_address((ip or "").strip())
    except ValueError:
        return "ip:" + (ip or "?")[:64]
    m = getattr(a, "ipv4_mapped", None)
    if a.version == 6 and not m:
        return "ip:" + str(ipaddress.ip_network(f"{a}/64", strict=False))
    return "ip:" + str(m or a)


def who_wallet(addr: str) -> str:
    return "w:" + addr.lower()


# ---- counters (SQLite) ------------------------------------------------------------------------------------------------------------
def _db():
    c = store.db()
    c.execute("CREATE TABLE IF NOT EXISTS ai_use (day TEXT NOT NULL, who TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, who))")
    c.execute("CREATE TABLE IF NOT EXISTS ai_spend (day TEXT PRIMARY KEY, usd REAL NOT NULL, calls INTEGER NOT NULL)")
    return c


def used(who: str, now: float | None = None) -> int:
    r = _db().execute("SELECT n FROM ai_use WHERE day=? AND who=?", (day(now), who)).fetchone()
    return int(r["n"]) if r else 0


def _bump(who: str, d: int, now: float | None = None):
    c = _db()
    c.execute("INSERT INTO ai_use (day, who, n) VALUES (?, ?, MAX(?, 0)) ON CONFLICT(day, who) DO UPDATE SET n = MAX(n + ?, 0)", (day(now), who, d, d))


def spent(now: float | None = None) -> float:
    r = _db().execute("SELECT usd FROM ai_spend WHERE day=?", (day(now),)).fetchone()
    return float(r["usd"]) if r else 0.0


def _spend(usd: float, now: float | None = None):
    c = _db()
    c.execute("INSERT INTO ai_spend (day, usd, calls) VALUES (?, ?, 1) ON CONFLICT(day) DO UPDATE SET usd = usd + ?, calls = calls + 1",
              (day(now), usd, usd))
    c.execute("DELETE FROM ai_use WHERE day < ?", (day((now or time.time()) - 3 * 86400),))


def quota(tier: str, who: str, now: float | None = None) -> dict:
    lim, n = limit(tier), used(who, now)
    return {"tier": tier, "limit": lim, "used": n, "left": max(0, lim - n)}


# ---- numbers as the page writes them (core.js pct / usd / hrs / big / clock) ----------------------------------------------------------
def pct(x, d: int = 4) -> str:
    if x is None or not math.isfinite(x):
        return "—"
    t = f"{abs(x):.{d}f}"
    return ("" if float(t) == 0 else "+" if x > 0 else "−") + t + "%"


def usd(x) -> str:
    if x is None or not math.isfinite(x):
        return "—"
    a = abs(x)
    s = f"{round(a):,}" if a >= 1000 else f"{a:.0f}" if a >= 100 else f"{a:.2f}"
    return ("−$" if x < 0 and float(s.replace(",", "")) != 0 else "$") + s


def hrs(h) -> str:
    if h is None or not math.isfinite(h):
        return "—"
    return "<0.1 h" if h < 0.1 else (f"{round(h):,}" if h >= 100 else f"{h:.1f}") + " h"


def big(x) -> str:
    x = float(x or 0)
    return (f"${x / 1e9:.1f}B" if x >= 1e9 else f"${x / 1e6:.1f}M" if x >= 1e6 else f"${x / 1e3:.0f}K" if x >= 1e3 else f"${round(x)}")


def clock(t) -> str:
    return time.strftime("%H:%M", time.gmtime(t)) + " UTC"


def upct(x, d: int = 4) -> str:
    """A size without a sign («you get 0.0600%»), as the ticket writes it."""
    return "—" if x is None or not math.isfinite(x) else f"{abs(x):.{d}f}%"


def taker(v) -> str:
    v = float(v or 0)
    return (f"{v:.3f}".rstrip("0").rstrip(".") if v else "0") + "%"


def who_pays(f) -> str:
    return "nobody pays" if not f else "longs pay shorts" if f > 0 else "shorts pay longs"


def fund_txt(venue: str, f) -> str:
    """One exchange's funding for the model: who pays whom and the amount without a sign («on Lighter shorts pay longs 0.0005%/h»)."""
    f = float(f)
    if abs(f) < 0.00005:
        return f"on {venue} nobody pays (about 0%/h)"
    return f"on {venue} {who_pays(f)} {upct(f)}/h"


def flips(hours: list[dict]) -> int:
    """Times the settled hourly gap changed sign in the hours given (zero hours skipped)."""
    s = [1 if h.get("net", 0) > 0 else -1 for h in hours if h.get("net") not in (None, 0)]
    return sum(1 for a, b in zip(s, s[1:]) if a != b)


def streak(hours: list[dict]) -> int:
    """Settled hours in a row, newest first, that paid in the direction shown."""
    n = 0
    for h in reversed(hours):
        if (h.get("net") or 0) > 0:
            n += 1
        else:
            break
    return n


def size_of(v) -> float:
    """The ticket's size per leg from the request: a finite number (not a bool, not a string), clamped to $10…$1,000,000, in cents.
    Anything else -> the public $10,000."""
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0:
        return float(SIZE)
    return round(float(min(max(float(v), SIZE_MIN), SIZE_MAX)), 2)


def size_bucket(size: float) -> float:
    """The cache bucket of a size: the four quick sizes exactly, any other size at 2 significant digits ($1,350 -> $1,400)."""
    if size in CHIPS:
        return float(size)
    e = math.floor(math.log10(size)) - 1
    return float(round(size / 10 ** e) * 10 ** e)


def facts(doc: dict, now: float | None = None, size: float = SIZE) -> dict | None:
    """The facts for one market from its /api/pair document (the viewer's own view): every number a ready string with units.
    None when there is no live (or delayed) pair to explain."""
    p = doc.get("pair")
    if not p or p.get("net") is None or (p.get("hl") or {}).get("f") is None or (p.get("lt") or {}).get("f") is None:
        return None
    now = now or time.time()
    hl, lt = p["hl"], p["lt"]
    net = float(p["net"])
    gap = net > 0 and net / 100 * SIZE >= 0.005       # is there a gap: on the public size, the same answer at any ticket size
    long, short = p.get("long") or "hl", p.get("short") or "lt"
    hours = (doc.get("hours") or [])[-24:]
    stab = p.get("stab") or {}
    dex = hl.get("venue") if hl.get("venue") and hl.get("venue") != "Hyperliquid" else None
    delayed = bool(p.get("delayed"))
    as_of = p.get("as_of") if delayed else (p.get("read_at") or doc.get("served_at") or now)
    f = {"market": f"{p.get('label') or p.get('sym')} ({CLS.get(p.get('cls'), p.get('cls') or 'market')}): {hl['name']} on Hyperliquid"
                   + (f" (the {dex} market list on Hyperliquid)" if dex else "") + f", {lt['name']} on Lighter",
         "as_of": (f"Numbers as of {clock(as_of)} (Free view, {round((p.get('delay_s') or 0) / 60)} min delay)" if delayed
                   else f"Live numbers, read at {clock(as_of)}"),
         # no signed rate goes to the model: «a long collects −0.0005%/h» (r6, BTC) read as «pays». Each exchange's funding is an
         # amount without a sign and a verb (who pays whom), each leg of the gap the amount it receives or pays — the ticket's
         # «you get / you pay» (core.js tkYou: a long gets −rate, a short gets +rate; under 0.00005 % it is «≈ 0»)
         "funding": f"Funding per hour now: {fund_txt('Hyperliquid', hl['f'])}, {fund_txt('Lighter', lt['f'])}. "
                    f"Paid every hour; the rate is reset each hour"}
    if gap:
        def leg(v, side):
            r = float((hl if v == "hl" else lt)["f"])
            g = -r if side == "long" else r
            if abs(g) < 0.00005:
                return f"{side.capitalize()} {VN[v]} leg: about 0%/h (nothing to receive or pay)"
            return f"{side.capitalize()} {VN[v]} leg: {'receives' if g > 0 else 'pays'} {upct(g)}/h"
        f["direction"] = f"The gap: long on {VN[long]}, short on {VN[short]}"
        f["long_leg"] = leg(long, "long")
        f["short_leg"] = leg(short, "short")
        f["gap"] = f"Gap in this direction: {pct(net)}/h, {usd(net / 100 * size)}/h on {usd(size)} a leg"
        rt = float(p.get("fees_pct") or 0)                # the round trip: open and close both legs, % of one leg (the ticket's «Fees covered in»)
        pb = p.get("payback_h")
        f["fees"] = (f"Fees to open and close both legs: {upct(rt, 3)} of one leg = {usd(size * rt / 100)} on {usd(size)} a leg; "
                     + (f"covered by the gap in {hrs(pb)}" if pb is not None else "not covered at the gap now"))
    else:
        f["gap"] = "No gap on this market right now (the cheaper side does not pay)"
    if stab.get("hours"):
        f["steady"] = (f"Same side in {stab.get('held', 0)} of the last {stab['hours']} settled hours; "
                       f"in a row now: {streak(hours)} h; flips in the last {len(hours)} h: {flips(hours)}")
    else:
        f["steady"] = "No settled hours yet for this market"
    if hl.get("px") and lt.get("px") and float(hl["px"]) > 0 and float(lt["px"]) > 0:
        f["price"] = f"Price gap: Hyperliquid vs Lighter {pct((float(hl['px']) / float(lt['px']) - 1) * 100, 2)}"
    f["liquidity"] = (f"Open interest: Hyperliquid {big(hl.get('oi'))}, Lighter {big(lt.get('oi'))}; 24 h volume: Hyperliquid {big(hl.get('vol'))}, "
                      f"Lighter {big(lt.get('vol'))}" + ("" if p.get("liquid") else "; thin: under the alert minimums, so this market sends no alert"))
    f["leverage"] = f"Max leverage: Hyperliquid {hl.get('maxlev') or '—'}×, Lighter {lt.get('maxlev') or '—'}×. Each leg has its own margin and liquidates on its own exchange"
    if p.get("stale"):
        f["stale"] = "These numbers are not fresh: one exchange has not answered recently"
    return {"key": p["key"], "size": size, "delayed": delayed, "as_of": as_of, "as_of_txt": clock(as_of) if as_of else None, "gap": gap,
            "view": doc.get("view") or ("free" if delayed else "full"), "lines": f}


SYSTEM = (
    "You explain one funding-rate gap between two perpetual futures exchanges, Hyperliquid and Lighter, to a trader, in plain English.\n"
    "Rules:\n"
    "- Use only the facts given. Copy every number exactly as written there, with its sign, % and units. Never compute, round, convert, "
    "add up or annualize a number, and never write a number that is not in the facts.\n"
    "- Write 4 to 6 lines, each one short sentence (under 25 words). No markdown, no bullets, no headings, no emoji, no exclamation marks.\n"
    "- Never label or number the lines.\n"
    "- Start with why there is a gap here: which exchange pays more funding and which side collects it. If there is no gap, say so.\n"
    "- Funding is given as amounts without a sign, each with its verb (receives, pays, longs pay shorts). Keep the verb with its amount; "
    "never add a + or − sign to a funding amount and never say a leg receives a negative amount.\n"
    "- Next, how steady it has been: hours on the same side, hours in a row, flips in 24 h.\n"
    "- Then the main risks, one per line: funding resets every hour and can flip; each leg has its own margin and can be liquidated on its "
    "own exchange; the price gap between the two exchanges; fees and how long the gap takes to cover them; thin liquidity if the facts say so.\n"
    "- Fees: the facts carry one fee figure, the fees to open and close both legs. Quote it as written; never call it an entry fee, "
    "never halve, double or split it.\n"
    "- Never predict prices or rates, never say what will happen. Never tell the reader to buy, sell, open, close or enter anything. "
    "Never give yearly or annual figures, APR or returns, and never promise a dollar outcome.\n"
    "- Trading happens only on Hyperliquid and Lighter. Mention no other exchange, chain or company.\n"
    "- If the facts say the numbers are delayed (Free view), start the first line with «As of HH:MM UTC» using that time.")


def messages(fx: dict) -> list[dict]:
    lines = "\n".join("- " + v for v in fx["lines"].values())
    return [{"role": "system", "content": SYSTEM}, {"role": "user", "content": "Facts:\n" + lines + "\n\nExplain this gap in 4 to 6 lines."}]


# ---- the answer, cleaned ------------------------------------------------------------------------------------------------------------
_BANNED = re.compile(r"\b(apr|apy|annual\w*|yearly|per year|partner\w*|official\w*|binance|robinhood|elysium|guarantee\w*|"
                     r"risk.free|recommend\w*|should (buy|sell|open|close|enter|go)|buy now|sell now|good (entry|time to)|financial advice)\b", re.I)
_BULLET = re.compile(r"^\s*(?:(?:line|строка|point|step)\s*\d+\s*[:.)\-–—]\s*|\d+[.)]\s+|[-*•·–—>]+\s*|#+\s*)", re.I)


def _strip(ln: str) -> str:
    """Leading labels a model adds («Line 1:»,, «3.», «-», «•», «##»), as many as there are."""
    prev = None
    while prev != ln:
        prev, ln = ln, _BULLET.sub("", ln, count=1)
    return re.sub(r"\s+", " ", ln).strip()


def clean(text: str) -> list[str]:
    """The model's text -> 2..6 plain lines; lines with a banned word (advice, yearly figures, other venues) are dropped."""
    t = (text or "").replace("\r", "").replace("**", "").replace("__", "").replace("`", "")
    raw = [x for x in (_strip(ln) for ln in t.split("\n")) if x]
    if len(raw) == 1:                                  # one paragraph: one sentence per line
        raw = [x for x in (_strip(s) for s in re.split(r"(?<=[.;])\s+(?=[A-ZА-Я«])", raw[0])) if x]
    out = []
    for ln in raw:
        if _BANNED.search(ln) or "!" in ln:
            continue
        if len(ln) > 240:
            cut = max(ln.rfind(". ", 0, 240), ln.rfind("; ", 0, 240))
            ln = ln[:cut + 1] if cut > 60 else ln[:237].rsplit(" ", 1)[0] + "…"
        out.append(ln)
    out = out[:6]
    if out and not re.search(r"[.)»”\"…]$", out[-1]):       # cut off by the token cap mid-sentence: not shown
        out.pop()
    return out


# ---- OpenRouter ----------------------------------------------------------------------------------------------------------------------
class Fail(Exception):
    pass


def _call(model: dict, msgs: list[dict], site: str, brand: str) -> tuple[str, float, dict]:
    body = {"model": model["id"], "messages": msgs, "max_tokens": MAX_TOKENS, "temperature": TEMPERATURE,
            "reasoning": model.get("reasoning") or {"enabled": False}, "usage": {"include": True}}
    req = urllib.request.Request(base_url() + "/chat/completions", data=json.dumps(body).encode(), method="POST",
                                 headers={"authorization": "Bearer " + key(), "content-type": "application/json",
                                          "http-referer": site or "https://hyduo.xyz", "x-title": brand or "Hyduo"})
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=_env_f("FT_AI_TIMEOUT_S", 12)) as r:
            d = json.loads(r.read(512 * 1024) or b"{}")
    except urllib.error.HTTPError as e:
        log.warning("openrouter %s: http %s", model["id"], e.code)       # never the key, never the body (it may echo the request)
        raise Fail("http %s" % e.code)
    except Exception as e:
        log.warning("openrouter %s: %s", model["id"], type(e).__name__)
        raise Fail(type(e).__name__)
    if not isinstance(d, dict) or d.get("error"):
        raise Fail("error")
    ch = (d.get("choices") or [{}])[0] or {}
    text = ((ch.get("message") or {}).get("content") or "")
    if isinstance(text, list):                          # content parts
        text = "".join(x.get("text", "") for x in text if isinstance(x, dict))
    u = d.get("usage") or {}
    cost = u.get("cost")
    if not isinstance(cost, (int, float)) or not math.isfinite(cost) or cost < 0:
        cost = ((u.get("prompt_tokens") or 1500) * model["in"] + (u.get("completion_tokens") or MAX_TOKENS) * model["out"]) / 1e6
    return text, float(cost), {"ms": int((time.time() - t0) * 1000), "prompt_tokens": u.get("prompt_tokens"),
                               "completion_tokens": u.get("completion_tokens"), "finish": ch.get("finish_reason")}


def _model_doc(mk: str) -> dict:
    m = MODELS[mk]
    return {"key": mk, "name": m["name"], "id": m["id"], "family": m["family"], "logo": m["logo"]}


def status(tier: str, who: str, now: float | None = None) -> dict:
    return {"on": enabled(), "resting": enabled() and spent(now) >= daily_cap(), **quota(tier, who, now),
            "models": [_model_doc(k) for k in MODELS], "default": DEFAULT}


def explain(doc: dict, mk: str, tier: str, who: str, site: str = "", brand: str = "", now: float | None = None, size=None) -> dict:
    """The answer document: state ok | off | nodata | limit | resting | busy | error (+ lines, model, as_of, size_usd, quota).
    size: the ticket's size per leg (raw from the request; size_of validates it)."""
    now = now or time.time()
    m = _model_doc(mk)
    size = size_of(size)
    base = {"model": m, "at": now, "size_usd": size}
    if not enabled():
        return {**base, "state": "off", **quota(tier, who, now)}
    fx = facts(doc, now, size)
    if fx is None:
        return {**base, "state": "nodata", **quota(tier, who, now)}
    head = {**base, "view": fx["view"], "delayed": fx["delayed"], "as_of": fx["as_of"], "as_of_txt": fx["as_of_txt"]}
    # one cache slot per size bucket (no slot per cent typed); its answer is reused only for the same exact size, so the $ in the text
    # is always the ticket's own — another size in the bucket asks again and takes the slot
    ck = (fx["key"], mk, fx["view"], size_bucket(size))
    with _lock:
        hit = _cache.get(ck)
        if hit and now - hit[0] < CACHE_S and hit[1].get("size_usd") == size:
            return {**hit[1], "cached": True, **quota(tier, who, now)}
        q = quota(tier, who, now)
        if q["left"] <= 0:
            return {**head, "state": "limit", **q}
        if spent(now) >= daily_cap():
            return {**head, "state": "resting", **q}
        if _inflight[0] >= MAX_INFLIGHT:
            return {**head, "state": "busy", **q}
        _inflight[0] += 1
        _bump(who, 1, now)                               # reserved now, given back if the call fails
    try:
        text, cost, meta = _call(MODELS[mk], messages(fx), site, brand)
        with _lock:
            _spend(cost, now)
        lines = clean(text)
        if len(lines) < 2:
            log.warning("openrouter %s: unusable answer (%d lines, finish %s)", MODELS[mk]["id"], len(lines), meta.get("finish"))
            return _refund(head, tier, who, now)
        res = {**head, "state": "ok", "lines": lines, "cost_usd": round(cost, 6), "ms": meta["ms"]}
        with _lock:
            _cache[ck] = (now, res)
            while len(_cache) > 2000:
                _cache.popitem(last=False)
        return {**res, "cached": False, **quota(tier, who, now)}
    except Exception as e:                               # the call failed: the question is given back
        if not isinstance(e, Fail):
            log.exception("ai explain")
        return _refund(head, tier, who, now)
    finally:
        with _lock:
            _inflight[0] -= 1


def _refund(head: dict, tier: str, who: str, now: float) -> dict:
    with _lock:
        _bump(who, -1, now)
    return {**head, "state": "error", **quota(tier, who, now)}
