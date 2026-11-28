"""Container entry point (Dockerfile CMD). Started as root only so it can hand the volume to the app user: chown the database folder
(a fresh Fly volume is owned by root), drop to APP_UID, then exec uvicorn — one process, no workers (guard.py refuses WEB_CONCURRENCY),
SIGTERM reaches uvicorn directly. If the drop is not possible it exits with code 3 (never run as root).
Locally (not root) it only execs uvicorn."""
from __future__ import annotations

import os
import sys

APP_UID = int(os.environ.get("APP_UID") or 10001)


def _drop() -> None:
    if os.getuid() != 0:
        return
    d = os.path.dirname(os.path.abspath(os.environ.get("FT_DB") or "/data/hyduo.db"))
    try:
        if os.path.isdir(d):
            os.chown(d, APP_UID, APP_UID)
            for root, dirs, files in os.walk(d):
                for n in dirs + files:
                    try:
                        os.lchown(os.path.join(root, n), APP_UID, APP_UID)
                    except OSError:
                        pass
        os.setgroups([])
        os.setgid(APP_UID)
        os.setuid(APP_UID)
        os.environ["HOME"] = "/tmp"
    except OSError as e:                              # never serve as root: stop like guard.py does
        print(f"REFUSING TO START: could not drop root ({e})", file=sys.stderr, flush=True)
        raise SystemExit(3)


if __name__ == "__main__":
    _drop()
    port = os.environ.get("PORT") or "8080"
    os.execvp("uvicorn", ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", port, "--proxy-headers", "--forwarded-allow-ips=*",
                          "--log-level", "warning"])
