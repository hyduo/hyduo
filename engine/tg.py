"""The bot on Telegram (brand: FT_BRAND): alerts of the account's main preset, nothing else. The bot only sends and links; no trading in Telegram — every
alert links to the site with the preset and pair.

Linking: a signed-in person asks for a link, the engine makes a one-time code
and https://t.me/<bot>?start=c_<code> (15 min); /start c_<code> in a private chat ties that chat to the wallet. One chat per account.
Commands: /start, /help, /stop (unlink). Off when FT_TG_TOKEN is empty.
Strings: the marketer's tg.* ids from web/strings.json, with the fallbacks below; __BRAND__ and __SITE_URL__ are filled.
Sending: the engine never talks to Telegram. watch.step puts messages on a bounded queue (enqueue); one "tg-send" worker
sends them at most SEND_PER_S a second, waits out a 429's retry_after itself, and drops new messages when the queue is full."""
from __future__ import annotations

import json
import logging
import os
import queue
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import store

CODE_TTL = 15 * 60
SEND_PER_S = 25                               # Telegram's global bot limit is ~30 messages a second
QUEUE_MAX = 1000
STATS = {"sent": 0, "send_err": 0, "updates": 0, "last_err": None, "bot": None, "queued": 0, "dropped": 0, "retry_429": 0}
log = logging.getLogger("hyduo")
STRINGS_PATH = os.environ.get("FT_STRINGS", os.path.join(os.path.dirname(__file__), "..", "web", "strings.json"))

store.db().executescript("""
CREATE TABLE IF NOT EXISTS tg_links (code TEXT PRIMARY KEY, address TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tg_chats (address TEXT PRIMARY KEY, chat INTEGER NOT NULL UNIQUE, username TEXT, linked_at INTEGER NOT NULL,
                                     paused INTEGER NOT NULL DEFAULT 0);
""")

FALLBACK = {                                   # mirrors web/strings.json tg.*; the strings file wins
    "tg.start": "__BRAND__ sends funding-gap alerts from Hyperliquid and Lighter.\n\nTo get them here, sign in on __SITE_URL__, go to the Telegram tab and press Connect.",
    "tg.start.button": "Open __BRAND__",
    "tg.link.ok": "Linked to {wallet}.\n\nAlerts from your main preset, {preset}, will arrive here. Each one opens on the site with the preset loaded.",
    "tg.link.expired": "This link expired. Links work for 15 minutes. Get a new one on __SITE_URL__ under Telegram.",
    "tg.link.already": "This chat is already linked to {wallet}.",
    "tg.link.moved": "{wallet} was just linked to another Telegram chat, so alerts from it stop here.\n\nIf that wasn't you: on __SITE_URL__, open the Telegram tab, press Unlink, then Connect and press Start in this chat.",          # copy of strings.json (security M8)
    "tg.link.gate": "Telegram alerts need Holder: $50 of $__TICKER__ in {wallet}.\n\nIt holds {value} now, at the 7-day average price.",
    "tg.alert": "{sym} · new alert\nLong {long_venue}, short {short_venue}\n\nHyperliquid {hl_rate}% / h\nLighter {lt_rate}% / h\nGap {net_pct_h}% / h = {usd_h} / h on {size} a leg\n\nFees pay back in {payback_h} h\nSteady: {held} of 24 h\nPreset: {preset}",
    "tg.alert.button": "Open on __BRAND__",
    "tg.ended.short": "{sym} · alert ended\n{reason}",
    "tg.ended.reason.faded": "The gap dropped below your alert level.",
    "tg.ended.reason.flipped": "The gap flipped. Holding both legs now costs funding.",
    "tg.ended.reason.gone": "The market closed on one of the exchanges.",
    "tg.ended.button": "See it on __BRAND__",
    "tg.ended.button_close": "Close both legs",
    "tg.stop_hit": "{sym} · the gap flipped\nYour stop is on, but __BRAND__ isn't open in a browser, so nothing was closed.\n\nHolding both legs now costs funding. Tap below to close them on the site.",
    "tg.stop_hit.button": "Close both legs",
    "tg.stop_closed": "{sym} · the gap flipped\nAuto-close closed both legs in your open __BRAND__ tab.",
    "tg.hold.text": "{sym} · hold time reached\nYour {h} h hold time is up.\n\n__BRAND__ isn't open in a browser, so nothing was closed. Tap below to close both legs on the site.",
    "tg.hold.button": "Close both legs",
    "tg.hold.closed": "{sym} · hold time reached\nAuto-close closed both legs in your open __BRAND__ tab after {h} h.",
    "tg.close.button": "Close both legs",
    "tg.help": "__BRAND__ alerts you when the same market pays different funding on Hyperliquid and Lighter.\n\nAlerts follow your main preset. Change it on __SITE_URL__.\nTrading happens on the site only. This bot never asks for keys, seed phrases or funds.\n\n/start  link this chat\n/help  this message\n/stop  stop alerts and unlink this chat\n\nFunding changes every hour and can flip. Each leg can be liquidated on its own.",
    "tg.stop": "Alerts stopped and this chat is unlinked from {wallet}. Link again any time on __SITE_URL__.",
    "tg.unlinked_on_site": "This chat was unlinked on the site. No more alerts here.",
    "tg.unknown": "I only send alerts. Send /help to see what I do.",
}


def brand() -> str:
    """The product name in every user-visible text (FT_BRAND, so it lives in one env var)."""
    return (os.environ.get("FT_BRAND") or "").strip() or "__BRAND__"


def x_handle() -> str:
    """The project's X account without the @; FT_X_HANDLE overrides."""
    return (os.environ.get("FT_X_HANDLE") or "").strip().lstrip("@") or "__X_HANDLE__"


def ticker() -> str:
    """The token's ticker without the $ (FT_TICKER); the strings put the $ themselves."""
    return (os.environ.get("FT_TICKER") or "").strip().lstrip("$") or "__TICKER__"


def token() -> str:
    return (os.environ.get("FT_TG_TOKEN") or "").strip()


def site() -> str:
    return (os.environ.get("FT_SITE") or "http://127.0.0.1:8780").rstrip("/")


def enabled() -> bool:
    return bool(token())


_strings = {"at": 0.0, "d": {}}


def raw(key: str) -> str:
    """A string by id as written (no fill, no escaping) — for a piece that goes into another string."""
    s(key)
    v = _strings["d"].get(key)
    return v if isinstance(v, str) else FALLBACK.get(key, key)


def s(key: str, **kw) -> str:
    """A bot string by id, filled in. Strings are re-read at most once a minute."""
    if time.time() - _strings["at"] > 60:
        try:
            with open(STRINGS_PATH) as f:
                d = json.load(f)
            _strings["d"] = d if isinstance(d, dict) else {}
        except (OSError, ValueError):
            _strings["d"] = {}
        _strings["at"] = time.time()
    t = _strings["d"].get(key) if isinstance(_strings["d"].get(key), str) else FALLBACK.get(key, key)
    kw = {k: esc(v) for k, v in kw.items()}            # messages go out as HTML: every value is escaped, the template is ours
    try:
        out = esc(t).format(**kw)
    except (KeyError, IndexError, ValueError):
        out = esc(FALLBACK.get(key, key)).format(**kw)
    return out.replace("__SITE_URL__", esc(site())).replace("__BRAND__", esc(brand())).replace("__TICKER__", esc(ticker())).replace("__X_HANDLE__", esc("@" + x_handle()))


def esc(x) -> str:
    return str(x if x is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


# ---- Telegram API --------------------------------------------------------------------------------------------------------------------
def _api(method: str, _http: int = 15, **params):
    body = urllib.parse.urlencode({k: (json.dumps(v) if isinstance(v, (dict, list)) else v) for k, v in params.items() if v is not None}).encode()
    req = urllib.request.Request(f"https://api.telegram.org/bot{token()}/{method}", data=body)
    with urllib.request.urlopen(req, timeout=_http) as r:
        return json.load(r)


def _retry_after(e: urllib.error.HTTPError) -> float:
    try:
        return float(json.loads(e.read() or b"{}").get("parameters", {}).get("retry_after") or 5)
    except Exception:
        return 5.0


def _send_once(chat: int, text: str, button: tuple[str, str] | None = None, _http: int = 15) -> tuple[bool, float | None]:
    """One HTML message, optionally with one link button (label, url) -> (sent, retry_after on 429). Telegram takes link buttons only to
    public https addresses, so on a local run the link goes into the text instead. A chat that blocked the bot (403) is unlinked."""
    if not enabled():
        return False, None
    markup = None
    if button and button[1].startswith("https://"):
        markup = {"inline_keyboard": [[{"text": button[0], "url": button[1]}]]}
    elif button:
        text += f'\n\n<a href="{esc(button[1])}">{esc(button[0])}</a>'
    try:
        _api("sendMessage", _http=_http, chat_id=chat, text=text, parse_mode="HTML", disable_web_page_preview="true", reply_markup=markup)
        STATS["sent"] += 1
        return True, None
    except urllib.error.HTTPError as e:
        STATS["send_err"] += 1
        STATS["last_err"] = f"{time.strftime('%H:%M:%S')} send {e.code}"
        if e.code == 403:
            store.db().execute("DELETE FROM tg_chats WHERE chat=?", (chat,))
        elif e.code == 429:
            return False, _retry_after(e)
        return False, None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        STATS["send_err"] += 1
        STATS["last_err"] = f"{time.strftime('%H:%M:%S')} send {type(e).__name__}"
        return False, None


def send(chat: int, text: str, button: tuple[str, str] | None = None) -> bool:
    """Synchronous send: only for the bot thread's own replies (never from the engine). A 429 is not waited out here."""
    return _send_once(chat, text, button)[0]


_q: queue.Queue = queue.Queue(maxsize=QUEUE_MAX)
_worker = [None]
_worker_lock = threading.Lock()


def enqueue(chat: int, text: str, button: tuple[str, str] | None = None, on_sent=None) -> bool:
    """Queue a message for the "tg-send" worker; returns at once. on_sent() runs in the worker after a successful send (it flags the
    alert row). Full queue -> the message is dropped and counted (STATS["dropped"])."""
    if not enabled():
        return False
    _ensure_worker()
    try:
        _q.put_nowait((chat, text, button, on_sent, 0))
        STATS["queued"] += 1
        return True
    except queue.Full:
        STATS["dropped"] += 1
        return False


def _ensure_worker():
    with _worker_lock:
        if _worker[0] is None or not _worker[0].is_alive():
            _worker[0] = threading.Thread(target=_send_loop, name="tg-send", daemon=True)
            _worker[0].start()


def _send_loop():
    gap = 1.0 / SEND_PER_S
    while True:
        chat, text, button, on_sent, tries = _q.get()
        try:
            ok, wait = _send_once(chat, text, button)
            if ok and on_sent:
                try:
                    on_sent()
                except Exception:
                    log.exception("tg on_sent")
            elif wait is not None and tries < 3:      # 429: Telegram says how long; wait here (the engine is not involved), then retry
                STATS["retry_429"] += 1
                time.sleep(min(wait, 60))
                try:
                    _q.put_nowait((chat, text, button, on_sent, tries + 1))
                except queue.Full:
                    STATS["dropped"] += 1
        except Exception:
            log.exception("tg send")
        time.sleep(gap)


def queue_size() -> int:
    return _q.qsize()


_bot = [None]


def bot_name() -> str | None:
    if _bot[0] or not enabled():
        return _bot[0]
    try:
        _bot[0] = _api("getMe")["result"]["username"]
        STATS["bot"] = _bot[0]
    except Exception:
        pass
    return _bot[0]


# ---- site side -----------------------------------------------------------------------------------------------------------------------
def link_url(address: str) -> dict:
    c = store.db()
    c.execute("DELETE FROM tg_links WHERE created < ? OR address = ?", (int(time.time()) - CODE_TTL, address))
    code = secrets.token_urlsafe(12).replace("-", "a").replace("_", "b")[:16]
    c.execute("INSERT INTO tg_links (code, address, created) VALUES (?, ?, ?)", (code, address, int(time.time())))
    name = bot_name()
    return {"link": f"https://t.me/{name}?start=c_{code}" if name else None, "bot": name, "expires_in": CODE_TTL}


def status(address: str) -> dict:
    r = store.db().execute("SELECT * FROM tg_chats WHERE address=?", (address,)).fetchone()
    return {"enabled": enabled(), "bot": bot_name(), "linked": bool(r), "username": r["username"] if r else None, "paused": bool(r["paused"]) if r else False}


def unlink(address: str) -> None:
    r = store.db().execute("SELECT chat FROM tg_chats WHERE address=?", (address,)).fetchone()
    store.db().execute("DELETE FROM tg_chats WHERE address=?", (address,))
    if r:
        enqueue(r["chat"], s("tg.unlinked_on_site"))


def chats() -> list[dict]:
    return [dict(r) for r in store.db().execute("SELECT * FROM tg_chats WHERE paused=0")]


# ---- bot side ------------------------------------------------------------------------------------------------------------------------
def _short(w: str) -> str:
    return w[:6] + "…" + w[-4:]


def handle(upd: dict, preset_name=lambda a: None, tier_of=lambda a: "free", value_of=lambda a: None) -> None:
    msg = upd.get("message") or {}
    ch = msg.get("chat") or {}
    chat, text = ch.get("id"), (msg.get("text") or "").strip()
    if not chat or ch.get("type") != "private":
        return
    cmd, _, arg = text.partition(" ")
    cmd = cmd.split("@")[0].lower()
    c = store.db()
    me = c.execute("SELECT * FROM tg_chats WHERE chat=?", (chat,)).fetchone()
    if cmd == "/start":
        m = re.fullmatch(r"c_([A-Za-z0-9]{8,32})", arg.strip())
        if not m:
            send(chat, s("tg.link.already", wallet=_short(me["address"])) if me else s("tg.start"), (s("tg.start.button"), site() + "/app"))
            return
        ln = c.execute("SELECT * FROM tg_links WHERE code=? AND created>?", (m.group(1), int(time.time()) - CODE_TTL)).fetchone()
        if not ln:
            send(chat, s("tg.link.expired"))
            return
        c.execute("DELETE FROM tg_links WHERE code=?", (m.group(1),))
        old = c.execute("SELECT chat FROM tg_chats WHERE address=? AND chat<>?", (ln["address"], chat)).fetchone()
        c.execute("DELETE FROM tg_chats WHERE chat=? OR address=?", (chat, ln["address"]))
        c.execute("INSERT INTO tg_chats (address, chat, username, linked_at) VALUES (?, ?, ?, ?)",
                  (ln["address"], chat, (msg.get("from") or {}).get("username"), int(time.time())))
        send(chat, s("tg.link.ok", wallet=_short(ln["address"]), preset=preset_name(ln["address"]) or "Main"))
        if old:                                       # the chat it was linked to hears it moved (security M8); queued, never waited on
            enqueue(old["chat"], s("tg.link.moved", wallet=_short(ln["address"])))
        if tier_of(ln["address"]) == "free":
            v = value_of(ln["address"])
            send(chat, s("tg.link.gate", wallet=_short(ln["address"]), value=f"${v:,.2f}" if v is not None else "$0"))
        return
    if cmd == "/help":
        send(chat, s("tg.help"))
    elif cmd == "/stop" and me:
        c.execute("DELETE FROM tg_chats WHERE chat=?", (chat,))
        send(chat, s("tg.stop", wallet=_short(me["address"])))
    elif not me:
        send(chat, s("tg.start"), (s("tg.start.button"), site() + "/app"))
    else:
        send(chat, s("tg.unknown"))


def bot_loop(preset_name, tier_of, value_of) -> None:
    off = 0
    try:
        _api("setMyCommands", commands=[{"command": "start", "description": "Link this chat"}, {"command": "help", "description": "What this bot does"},
                                        {"command": "stop", "description": "Stop alerts and unlink this chat"}])
    except Exception:
        pass
    while True:
        try:
            r = _api("getUpdates", _http=40, offset=off, timeout=30, allowed_updates=["message"])
            for u in r.get("result") or []:
                off = u["update_id"] + 1
                STATS["updates"] += 1
                try:
                    handle(u, preset_name, tier_of, value_of)
                except Exception as e:
                    STATS["last_err"] = f"{time.strftime('%H:%M:%S')} handle {type(e).__name__}"
        except Exception as e:                       # a 409 (another poller) or the network: wait and try again
            STATS["last_err"] = f"{time.strftime('%H:%M:%S')} poll {type(e).__name__}"
            time.sleep(5)


def start(preset_name, tier_of, value_of) -> None:
    if enabled():
        threading.Thread(target=bot_loop, args=(preset_name, tier_of, value_of), name="tg", daemon=True).start()
