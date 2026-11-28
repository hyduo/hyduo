"""Production start guards. Imported by server.py BEFORE any module that opens the database, so a misconfigured machine
stops before it writes a byte. Production = FT_ENV=prod, or FT_SITE is https://…, or FLY_APP_NAME is set (Fly sets it on every machine).

In production the process refuses to start (exit code 3, one log line per reason) when:
  - FT_SITE is not https://…                Telegram buttons and the link previews need the public https address;
  - FT_DEV_AUTH is set (any value)          the local X-Dev-Wallet sign-in must never exist on a server;
  - WEB_CONCURRENCY is set (any value)      uvicorn reads it as --workers: several engines, several Telegram pollers (409);
  - FT_DB is unset, or its folder is missing, not a mount point, or not writable.
    The check for "a volume": os.path.ismount(folder) — True exactly when the folder sits on another filesystem than its parent, which is
    what a Fly volume at /data is; the image's own `mkdir -p /data` gives a plain folder on the root filesystem and fails it. Writable is
    proven by creating and deleting a file there, not by os.access (which ignores read-only mounts on some kernels).
Locally (none of the three markers) nothing is checked."""
from __future__ import annotations

import logging
import os
import sys
import tempfile

log = logging.getLogger("hyduo")


def is_prod(env=None) -> bool:
    env = os.environ if env is None else env
    return ((env.get("FT_ENV") or "").strip().lower() in ("prod", "production") or (env.get("FT_SITE") or "").strip().startswith("https://")
            or bool((env.get("FLY_APP_NAME") or "").strip()))


def problems(env=None, ismount=os.path.ismount) -> list[str]:
    env = os.environ if env is None else env
    if not is_prod(env):
        return []
    out = []
    site = (env.get("FT_SITE") or "").strip()
    if not site.startswith("https://") or len(site) <= len("https://"):
        out.append(f"FT_SITE must be the public https:// address (got {site!r})")
    if "FT_DEV_AUTH" in env:
        out.append("FT_DEV_AUTH is set: the local dev sign-in must never exist on a server")
    if "WEB_CONCURRENCY" in env:
        out.append("WEB_CONCURRENCY is set: uvicorn would start several workers = several engines and Telegram pollers")
    db = (env.get("FT_DB") or "").strip()
    if not db:
        out.append("FT_DB is not set (it must point into the mounted volume, e.g. /data/hyduo.db)")
    else:
        d = os.path.dirname(os.path.abspath(db))
        if not os.path.isdir(d):
            out.append(f"the database folder {d} does not exist (volume not mounted?)")
        elif not ismount(d):
            out.append(f"the database folder {d} is not a mount point: the database would live in the container and vanish on deploy")
        else:
            try:
                fd, p = tempfile.mkstemp(prefix=".write-check-", dir=d)
                os.close(fd)
                os.unlink(p)
            except OSError as e:
                out.append(f"the database folder {d} is not writable ({type(e).__name__})")
    return out


def check() -> None:
    bad = problems()
    if bad:
        for b in bad:
            print("REFUSING TO START: " + b, file=sys.stderr, flush=True)
        log.error("refusing to start: %s", "; ".join(bad))
        raise SystemExit(3)


check()
