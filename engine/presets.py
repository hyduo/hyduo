"""Presets: stored on the server under the wallet address. Several per account, one main. Limits by tier: Free 1, Holder 5, Whale 10; a custom threshold is Holder; a hold time (auto-close by time) is Whale.

A preset:
  {id, name, main, size_usd, leverage, threshold: {kind: pct|usd, value}, max_payback_h, stop_on_flip, hold_h, classes[], coins[]}
  threshold pct = net % per hour, usd = $ per hour on size_usd a leg. hold_h 0 = no time limit. coins [] = every coin of the classes."""
from __future__ import annotations

import json
import logging
import math
import re
import secrets
import time

import engine as E
import store

CLASSES = ("crypto", "stock", "commodity", "fx")
LIMIT = {"free": 1, "holder": 5, "whale": 10}
_SYM = re.compile(r"^[A-Za-z0-9]{1,24}$")

store.db().executescript("""
CREATE TABLE IF NOT EXISTS presets (id TEXT PRIMARY KEY, address TEXT NOT NULL, main INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL,
                                    created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS presets_addr ON presets (address);
""")


def _repair() -> int:
    """Rows written by older versions with NaN / Infinity in the body: re-cleaned (non-finite -> default) in place. Runs at import."""
    n = 0
    for r in store.db().execute("SELECT id, body FROM presets WHERE body LIKE '%NaN%' OR body LIKE '%Infinity%'").fetchall():
        try:
            body = clean(json.loads(r["body"]), strict=False)
            store.db().execute("UPDATE presets SET body=? WHERE id=?", (json.dumps(body, allow_nan=False), r["id"]))
            n += 1
        except Exception:
            logging.getLogger("hyduo").exception("preset repair %s", r["id"])
    if n:
        logging.getLogger("hyduo").warning("presets: repaired %d stored rows with non-finite numbers", n)
    return n


class Invalid(ValueError):
    """422: a number in the body is not finite (NaN / Infinity / 1e999) or a list field is not a list."""
    def __init__(self, field: str):
        super().__init__(field)
        self.field = field


class Denied(Exception):
    """403: the tier does not open this; `need` = the tier that does."""
    def __init__(self, need: str, what: str):
        super().__init__(what)
        self.need, self.what = need, what


def default(name: str = "Main") -> dict:
    return {"name": name, "size_usd": 1000.0, "leverage": 2, "threshold": {"kind": "pct", "value": E.FIRE_NET},
            "max_payback_h": E.MAX_PAYBACK_H, "stop_on_flip": True, "hold_h": 0, "classes": list(CLASSES), "coins": []}


def _num(v, lo, hi, d, field: str = "", strict: bool = True):
    """A bounded float. Missing / not a number -> the default; NaN or ±inf -> Invalid (422) when strict, the default otherwise
    (min(max(nan, lo), hi) is nan, and a NaN hold_h broke watch.step for every account after it)."""
    if v is None or isinstance(v, bool):
        return d
    try:
        x = float(v)
    except (TypeError, ValueError, OverflowError):
        return d
    if not math.isfinite(x):
        if strict:
            raise Invalid(field or "number")
        return d
    return min(max(x, lo), hi)


def _list(v, field: str, strict: bool) -> list | None:
    if v is None:
        return None
    if isinstance(v, (list, tuple)):
        return list(v)
    if strict:
        raise Invalid(field)
    return None


def clean(raw: dict, strict: bool = True) -> dict:
    """A preset body from the page, every field bounded; anything unknown is dropped. strict: non-finite numbers and non-list
    classes/coins raise Invalid (the API answers 422); not strict (repairing stored rows): they fall back to the defaults."""
    d = default()
    th = raw.get("threshold") if isinstance(raw.get("threshold"), dict) else {}
    kind = th.get("kind") if th.get("kind") in ("pct", "usd") else "pct"
    classes = _list(raw.get("classes"), "classes", strict)
    coins = _list(raw.get("coins"), "coins", strict)
    out = {
        "name": re.sub(r"[^\w .&+-]", "", str(raw.get("name") or d["name"]))[:32].strip() or d["name"],
        "size_usd": round(_num(raw.get("size_usd"), 10, 1_000_000, d["size_usd"], "size_usd", strict), 2),
        "leverage": int(_num(raw.get("leverage"), 1, 20, d["leverage"], "leverage", strict)),
        "threshold": {"kind": kind, "value": _num(th.get("value"), 0.0001 if kind == "pct" else 0.001, 5 if kind == "pct" else 100_000,
                                                   d["threshold"]["value"] if kind == "pct" else 0.05, "threshold.value", strict)},
        "max_payback_h": round(_num(raw.get("max_payback_h"), 0.5, 168, d["max_payback_h"], "max_payback_h", strict), 2),
        "stop_on_flip": bool(raw.get("stop_on_flip", True)),
        "hold_h": round(_num(raw.get("hold_h"), 0, 720, 0, "hold_h", strict), 2),
        "classes": [c for c in CLASSES if c in (classes or CLASSES)] or list(CLASSES),
        "coins": sorted({str(s).upper() for s in (coins or []) if _SYM.match(str(s))})[:50],
    }
    return out


def _check_tier(body: dict, tier: str):
    if tier == "free":
        d = default()
        if body["threshold"] != d["threshold"] or body["max_payback_h"] != d["max_payback_h"]:
            raise Denied("holder", "custom threshold")
    if tier != "whale" and body["hold_h"]:
        raise Denied("whale", "auto-close by time")


def _row(r) -> dict:
    # saved: the person saved this preset at least once (prod-14-11-app minor 7: «Set your size» is done even at the default size)
    return {"id": r["id"], "main": bool(r["main"]), **json.loads(r["body"]), "saved": r["updated"] > r["created"]}


def list_for(address: str) -> list[dict]:
    rows = store.db().execute("SELECT * FROM presets WHERE address=? ORDER BY created", (address,)).fetchall()
    if not rows:                                   # every account starts with one main preset at the public rules
        create(address, default(), "free")
        rows = store.db().execute("SELECT * FROM presets WHERE address=? ORDER BY created", (address,)).fetchall()
    return [_row(r) for r in rows]


def main_of(address: str) -> dict | None:
    r = store.db().execute("SELECT * FROM presets WHERE address=? AND main=1", (address,)).fetchone()
    return _row(r) if r else None


def create(address: str, raw: dict, tier: str) -> dict:
    body = clean(raw)
    c = store.db()
    c.execute("BEGIN IMMEDIATE")                   # count + insert as one step: parallel POSTs cannot pass the tier limit
    try:
        n = c.execute("SELECT COUNT(*) AS n FROM presets WHERE address=?", (address,)).fetchone()["n"]
        if n >= LIMIT.get(tier, 1):
            raise Denied("holder" if n < LIMIT["holder"] else "whale", "more presets")
        _check_tier(body, tier)
        pid, now = secrets.token_hex(6), int(time.time())
        c.execute("INSERT INTO presets (id, address, main, body, created, updated) VALUES (?,?,?,?,?,?)",
                  (pid, address, 1 if n == 0 else 0, json.dumps(body, allow_nan=False), now, now))
        c.execute("COMMIT")
    except BaseException:
        c.execute("ROLLBACK")
        raise
    return get(address, pid)


def get(address: str, pid: str) -> dict | None:
    r = store.db().execute("SELECT * FROM presets WHERE address=? AND id=?", (address, pid)).fetchone()
    return _row(r) if r else None


def update(address: str, pid: str, raw: dict, tier: str) -> dict | None:
    if not get(address, pid):
        return None
    body = clean(raw)
    _check_tier(body, tier)
    store.db().execute("UPDATE presets SET body=?, updated=? WHERE address=? AND id=?", (json.dumps(body, allow_nan=False), int(time.time()), address, pid))
    return get(address, pid)


def delete(address: str, pid: str) -> bool:
    c = store.db()
    r = c.execute("SELECT main FROM presets WHERE address=? AND id=?", (address, pid)).fetchone()
    if not r:
        return False
    c.execute("DELETE FROM presets WHERE address=? AND id=?", (address, pid))
    if r["main"]:
        nxt = c.execute("SELECT id FROM presets WHERE address=? ORDER BY created LIMIT 1", (address,)).fetchone()
        if nxt:
            c.execute("UPDATE presets SET main=1 WHERE id=?", (nxt["id"],))
    return True


def set_main(address: str, pid: str) -> bool:
    c = store.db()
    if not get(address, pid):
        return False
    c.execute("UPDATE presets SET main=(id=?) WHERE address=?", (pid, address))
    return True


# ---- matching ------------------------------------------------------------------------------------------------------------------------
def matches(p: dict, pre: dict) -> bool:
    """Does a live pair (engine shape) pass this preset? Liquid pairs only."""
    if not E.Engine.eligible(p) or p["cls"] not in pre["classes"]:
        return False
    if pre["coins"] and p["sym"].upper() not in pre["coins"] and p["hl"]["name"].split(":")[-1].upper() not in pre["coins"]:
        return False
    th = pre["threshold"]
    ok = p["net"] >= th["value"] if th["kind"] == "pct" else pre["size_usd"] * p["net"] / 100 >= th["value"]
    return ok and p["payback_h"] is not None and p["payback_h"] <= pre["max_payback_h"]


def alert_matches(a: dict, pre: dict) -> bool:
    """Does a logged alert (at its fire time) pass this preset? For the cabinet's alert feed."""
    if a["cls"] not in pre["classes"]:
        return False
    if pre["coins"] and a["sym"].upper() not in pre["coins"] and a["hl_name"].split(":")[-1].upper() not in pre["coins"]:
        return False
    th = pre["threshold"]
    ok = a["net"] >= th["value"] if th["kind"] == "pct" else pre["size_usd"] * a["net"] / 100 >= th["value"]
    return ok and (a["payback_h"] is None or a["payback_h"] <= pre["max_payback_h"])


_repair()
