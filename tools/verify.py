"""Cross-check Hyduo's numbers against the exchanges, read independently (no Hyduo code imported, Python standard library only).

  python3 tools/verify.py                      # against https://hyduo.xyz
  python3 tools/verify.py http://127.0.0.1:8780   # against a local run

1. Rates: every pair's Hyperliquid rate vs metaAndAssetCtxs (main + the pair's HIP-3 dex), Lighter rate vs REST /funding-rates.
   Without sign-in the public feed is delayed (5 min crypto, 30 min stocks / commodities / FX: `delayed`, `as_of`), so delayed pairs are
   reported apart; rates also move between reads. The report gives the spread of differences and the worst pairs, not pass/fail.
2. Arithmetic: net = |f_hl - f_lt|, long on the lower rate, payback = 2 x (taker_hl + taker_lt) / net, recomputed here.
3. Settled hours (not delayed): three pairs' last settled hours vs fundingHistory (Hyperliquid) and /fundings (Lighter), exact."""
import json
import sys
import time
import urllib.request

BASE = (sys.argv[1] if len(sys.argv) > 1 else "https://hyduo.xyz").rstrip("/")
UA = {"user-agent": "hyduo-verify/0.1", "content-type": "application/json"}


def get(url, body=None):
    req = urllib.request.Request(url, json.dumps(body).encode() if body is not None else None, UA)
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)


def hl(body):
    time.sleep(0.4)
    return get("https://api.hyperliquid.xyz/info", body)


st = get(BASE + "/api/state")
t_engine = st["at"]
pairs = [p for p in st["pairs"] if p["hl"].get("f") is not None and p["lt"].get("f") is not None]
dexes = sorted({p["hl"]["name"].split(":")[0] if ":" in p["hl"]["name"] else "" for p in pairs})
hl_rate = {}
for dx in dexes:
    meta, ctxs = hl({"type": "metaAndAssetCtxs", **({"dex": dx} if dx else {})})
    for u, c in zip(meta["universe"], ctxs):
        if c.get("funding") is not None:
            hl_rate[u["name"]] = float(c["funding"]) * 100
lt_rate = {r["symbol"]: float(r["rate"]) * 100 / 8 for r in get("https://mainnet.zklighter.elliot.ai/api/v1/funding-rates")["funding_rates"]
           if r["exchange"] == "lighter"}
t_raw = time.time()

d = {}
bad_math = []
for p in pairs:
    tag = "delayed" if p.get("delayed") else "live"
    h, l = hl_rate.get(p["hl"]["name"]), lt_rate.get(p["lt"]["name"])
    if h is not None:
        d.setdefault(("Hyperliquid", tag), []).append((abs(h - p["hl"]["f"]), p["key"], p["hl"]["f"], h))
    if l is not None:
        d.setdefault(("Lighter", tag), []).append((abs(l - p["lt"]["f"]), p["key"], p["lt"]["f"], l))
    if p.get("net") is None:
        continue
    net = abs(p["hl"]["f"] - p["lt"]["f"])
    long = "hl" if p["hl"]["f"] < p["lt"]["f"] else "lt"
    pb = 2 * (p["hl"]["taker"] + p["lt"]["taker"]) / net if net > 0 else None
    if abs(net - p["net"]) > 1e-6 or (net > 0 and long != p["long"]) or (pb is not None and p.get("payback_h") is not None
                                                                         and abs(pb - p["payback_h"]) > 0.01 * max(1, pb)):
        bad_math.append(p["key"])

print(f"{BASE}: view {st.get('view')}, engine cycle {time.strftime('%H:%M:%S', time.gmtime(t_engine))} UTC, exchange reads "
      f"{time.strftime('%H:%M:%S', time.gmtime(t_raw))} UTC ({t_raw - t_engine:.0f} s later)")
for (venue, tag), rows in sorted(d.items()):
    rows.sort(reverse=True)
    exact = sum(1 for x in rows if x[0] < 1e-6)
    small = sum(1 for x in rows if x[0] < 0.0005)
    note = " (rates from as_of, 5/30 min ago: differences include the delay)" if tag == "delayed" else ""
    print(f"{venue} rate, {tag} pairs{note}: {len(rows)}, identical {exact}, within 0.0005 %/h {small}, max diff {rows[0][0]:.5f} %/h")
    for x in rows[:3]:
        print(f"   {x[1]:28} hyduo {x[2]:+.5f}  exchange {x[3]:+.5f}")
print("arithmetic (net, direction, payback):", "OK for all" if not bad_math else f"MISMATCH {bad_math[:10]}")

# settled hours: not delayed, so these must match exactly
liquid = [p for p in pairs if p["liquid"]][:3]
det = {o["symbol"]: o["market_id"] for o in get("https://mainnet.zklighter.elliot.ai/api/v1/orderBookDetails?filter=perp")["order_book_details"]}
for p in liquid:
    doc = get(BASE + "/api/pair/" + p["key"])
    hours = doc["hours"][-3:]
    if not hours:
        print(f"settled {p['key']}: no hours stored yet")
        continue
    start = hours[0]["ts"]
    hh = {round(int(r["time"]) / 1000 / 3600) * 3600: float(r["fundingRate"]) * 100
          for r in hl({"type": "fundingHistory", "coin": p["hl"]["name"], "startTime": start * 1000})}
    now = int(time.time())
    lf = get(f"https://mainnet.zklighter.elliot.ai/api/v1/fundings?market_id={det[p['lt']['name']]}&resolution=1h"
             f"&start_timestamp={start}&end_timestamp={now}&count_back=5")["fundings"]
    ll = {round(int(r["timestamp"]) / 3600) * 3600: (-1 if r["direction"] == "short" else 1) * float(r["rate"]) for r in lf}
    for h in hours:
        ok_h = abs(hh.get(h["ts"], 99) - h["f_hl"]) < 1e-7
        ok_l = abs(ll.get(h["ts"], 99) - h["f_lt"]) < 1e-7
        print(f"settled {p['key']:24} {time.strftime('%H:%M', time.gmtime(h['ts']))}  hl {h['f_hl']:+.6f} {'=' if ok_h else '!= ' + str(hh.get(h['ts']))}"
              f"  lt {h['f_lt']:+.4f} {'=' if ok_l else '!= ' + str(ll.get(h['ts']))}")
