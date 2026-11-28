"""SQLite: settled hourly funding of both venues and the alert log. One connection per thread, WAL."""
from __future__ import annotations

import os
import sqlite3
import threading

DB = os.environ.get("FT_DB", os.path.join(os.path.dirname(__file__), "..", "data", "hyduo.db"))
_local = threading.local()

SCHEMA = """
CREATE TABLE IF NOT EXISTS paid (
  venue TEXT NOT NULL, market TEXT NOT NULL, ts INTEGER NOT NULL, rate REAL NOT NULL,
  PRIMARY KEY (venue, market, ts)
);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL, sym TEXT NOT NULL, label TEXT NOT NULL, cls TEXT NOT NULL,
  hl_name TEXT NOT NULL, hl_venue TEXT NOT NULL, lt_sym TEXT NOT NULL,
  long TEXT NOT NULL, short TEXT NOT NULL,
  f_hl REAL NOT NULL, f_lt REAL NOT NULL, net REAL NOT NULL, payback_h REAL, fees_pct REAL NOT NULL, liq REAL NOT NULL,
  fired_at INTEGER NOT NULL, ended_at INTEGER, end_reason TEXT,
  peak_net REAL NOT NULL, last_net REAL NOT NULL, last_f_hl REAL NOT NULL, last_f_lt REAL NOT NULL, last_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS price_samples (ts INTEGER PRIMARY KEY, price REAL NOT NULL);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS alerts_fired ON alerts (fired_at);
CREATE INDEX IF NOT EXISTS alerts_open ON alerts (ended_at);
"""


def db() -> sqlite3.Connection:
    c = getattr(_local, "c", None)
    if c is None:
        os.makedirs(os.path.dirname(os.path.abspath(DB)), exist_ok=True)
        c = sqlite3.connect(DB, timeout=10, isolation_level=None)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA synchronous=NORMAL")
        c.executescript(SCHEMA)
        _local.c = c
    return c


def put_paid(venue: str, market: str, rows: list[tuple[int, float]]):
    if rows:
        db().executemany("INSERT OR REPLACE INTO paid (venue, market, ts, rate) VALUES (?, ?, ?, ?)", [(venue, market, t, r) for t, r in rows])


def paid(venue: str, market: str, since: int) -> dict[int, float]:
    return {r["ts"]: r["rate"] for r in db().execute("SELECT ts, rate FROM paid WHERE venue=? AND market=? AND ts>=? ORDER BY ts", (venue, market, since))}


def last_paid_ts(venue: str, market: str) -> int | None:
    r = db().execute("SELECT MAX(ts) AS t FROM paid WHERE venue=? AND market=?", (venue, market)).fetchone()
    return r["t"] if r else None


def prune(before: int):
    db().execute("DELETE FROM paid WHERE ts < ?", (before,))


def meta_get(k: str) -> str | None:
    r = db().execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
    return r["v"] if r else None


def meta_set(k: str, v) -> None:
    db().execute("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)", (k, str(v)))
