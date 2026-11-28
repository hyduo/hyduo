"""A local stand-in for the chain RPC, for the backend tests only (never deployed: tests/ is not in the image).

  python3 tests/fake_rpc.py 8794
  POST /429   -> HTTP 429 at once            POST /hang -> sleeps 30 s, then 200 {}
  POST /ok    -> eth_call to Multicall3 aggregate3: every balanceOf answers 10**24 (1 000 000 tokens at 18 decimals), decimals() 18;
                 eth_blockNumber 0x1; anything else null
"""
from __future__ import annotations

import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BAL = 10 ** 24


def _w(n: int) -> str:
    return format(n, "064x")


def enc_results(vals: list[int]) -> str:
    """aggregate3 return: (bool success, bytes returnData)[] with each returnData = one uint256."""
    n = len(vals)
    elems = [_w(1) + _w(0x40) + _w(32) + _w(v) for v in vals]
    offs, at = [], 32 * n
    for e in elems:
        offs.append(_w(at))
        at += len(e) // 2
    return "0x" + _w(0x20) + _w(n) + "".join(offs) + "".join(elems)


class H(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        mode = self.path.strip("/").split("/")[0]
        if mode == "429":
            self.send_response(429); self.end_headers(); self.wfile.write(b"rate limited"); return
        if mode == "hang":
            time.sleep(30); self.send_response(200); self.end_headers(); self.wfile.write(b"{}"); return
        try:
            req = json.loads(body)
        except ValueError:
            req = {}
        res = None
        if req.get("method") == "eth_call":
            data = (req.get("params") or [{}])[0].get("data", "")
            vals = [BAL] * data.count("70a08231")
            if "313ce567" in data:
                vals.append(18)
            res = enc_results(vals)
        elif req.get("method") == "eth_blockNumber":
            res = "0x1"
        out = json.dumps({"jsonrpc": "2.0", "id": req.get("id", 1), "result": res}).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers(); self.wfile.write(out)

    def log_message(self, *a):
        pass


def serve(port: int):
    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    srv.daemon_threads = True
    return srv


if __name__ == "__main__":
    serve(int(sys.argv[1] if len(sys.argv) > 1 else 8794)).serve_forever()
