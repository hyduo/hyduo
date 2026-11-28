"""Pairing Hyperliquid markets with Lighter markets, and the arbitrage arithmetic.

A pair = one Hyperliquid market (main dex or a HIP-3 dex) + one Lighter market on the same underlying.
Matching: the same base name, or an alias below; then a price guard: both mark prices within PRICE_GUARD of each other
(drops same-name, different-asset markets: Lighter HYUNDAI is quoted in KRW, xyz:HYUNDAI in USD; xyz:QNT is not Quant).
Aliases were checked by price on 12.11.

Arithmetic, per leg notional N (both legs the same size), rates in % per hour, positive = longs pay shorts:
  long on the venue with the LOWER rate, short on the one with the HIGHER rate
  net %/h      = f_short - f_long  (>= 0 by construction)
  $/h          = N x net / 100
  fees $       = N x 2 x (taker_long + taker_short) / 100       entry + exit, taker on both legs
  payback h    = fees / ($/h) = 2 x (taker_long + taker_short) / net       (does not depend on N)
No annualised numbers anywhere."""
from __future__ import annotations

PRICE_GUARD = 0.025

# Lighter symbol -> Hyperliquid base name (checked by price 12.11)
ALIAS = {
    "1000BONK": "kBONK", "1000FLOKI": "kFLOKI", "1000PEPE": "kPEPE", "1000SHIB": "kSHIB",
    "ANTHROPIC": "ANTH", "OPENAI": "OAI", "SKHYNIXUSD": "SKHX", "SAMSUNGUSD": "SMSN", "HYUNDAIUSD": "HYUNDAI",
    "TENCENT": "TCNT", "WTI": "CL", "XAU": "GOLD", "XAG": "SILVER", "XCU": "COPPER", "XPD": "PALLADIUM",
    "XPT": "PLATINUM", "US500": "SP500", "US100": "XYZ100", "EURUSD": "EUR", "GBPUSD": "GBP", "USDJPY": "JPY",
}
# display names for the markets people will not recognise from the ticker
LABEL = {
    "WTI": "WTI crude oil", "BRENTOIL": "Brent crude oil", "NATGAS": "Natural gas", "XAU": "Gold", "XAG": "Silver",
    "XCU": "Copper", "XPD": "Palladium", "XPT": "Platinum", "US500": "S&P 500", "US100": "Nasdaq 100", "EURUSD": "EUR/USD",
    "GBPUSD": "GBP/USD", "USDJPY": "USD/JPY", "SKHYNIXUSD": "SK Hynix", "SAMSUNGUSD": "Samsung", "HYUNDAIUSD": "Hyundai",
    "TENCENT": "Tencent", "ANTHROPIC": "Anthropic", "OPENAI": "OpenAI", "SMIC": "SMIC", "CXMT": "CXMT", "SKHY": "SK Hynix ADR",
    "PAXG": "PAX Gold", "DRAM": "DRAM", "KIOXIA": "Kioxia", "XIAOMI": "Xiaomi",
}
COMMODITY = {"WTI", "BRENTOIL", "NATGAS", "XAU", "XAG", "XCU", "XPD", "XPT", "WHEAT"}
FX_INDEX = {"EURUSD", "GBPUSD", "USDJPY", "US500", "US100", "AUDUSD", "NZDUSD", "USDCAD", "USDCHF", "USDHKD", "USDKRW", "US10Y"}


def asset_class(sym: str, lt_mult: int, hl_dex: str) -> str:
    if sym in COMMODITY:
        return "commodity"
    if sym in FX_INDEX:
        return "fx"
    if lt_mult < 100:                    # Lighter scales the premium by 1/2 on RWA markets, 1/100 on pre-IPO (docs «Funding»)
        return "stock"
    return "crypto"


def key_of(hl_name: str, lt_sym: str) -> str:
    return f"{hl_name.replace(':', '_')}--{lt_sym}"


def build(hl: list[dict], lt_stats: dict, lt_det: dict, sizes_usd: float) -> list[dict]:
    by_base: dict[str, list[dict]] = {}
    for m in hl:
        by_base.setdefault(m["base"], []).append(m)
    out = []
    for sym, s in lt_stats.items():
        d = lt_det.get(sym)
        if not d or not d["active"]:
            continue
        lpx = s.get("px") or d.get("px")
        if not lpx:
            continue
        for h in by_base.get(ALIAS.get(sym, sym), []):
            if abs(h["px"] - lpx) / ((h["px"] + lpx) / 2) > PRICE_GUARD:
                continue
            out.append(calc(h, sym, s, d, lpx, sizes_usd))
    out.sort(key=lambda p: -p["net"])
    return out


def calc(h: dict, sym: str, s: dict, d: dict, lpx: float, size: float) -> dict:
    f_hl, f_lt = h["f"], s["f"]
    t_hl, t_lt = h["taker"], 0.0
    long_hl = f_hl < f_lt               # long where the rate is lower
    net = abs(f_hl - f_lt)
    fees_pct = 2 * (t_hl + t_lt)
    payback = fees_pct / net if net > 0 else None
    lt_oi = s.get("oi") if s.get("oi") is not None else d.get("oi", 0.0)
    lt_vol = s.get("vol") if s.get("vol") is not None else d.get("vol", 0.0)
    return {
        "key": key_of(h["name"], sym), "sym": sym, "label": LABEL.get(sym, sym), "cls": asset_class(sym, d["mult"], h["dex"]),
        "hl": {"name": h["name"], "dex": h["dex"], "venue": h["dex_name"], "f": f_hl, "px": h["px"], "oi": h["oi"], "vol": h["vol"],
               "taker": t_hl, "maxlev": h["maxlev"]},
        "lt": {"name": sym, "id": d["id"], "f": f_lt, "px": lpx, "oi": lt_oi or 0.0, "vol": lt_vol or 0.0, "taker": t_lt, "maxlev": d["maxlev"]},
        "long": "hl" if long_hl else "lt", "short": "lt" if long_hl else "hl",
        "net": net, "usd_h": size * net / 100, "fees_pct": fees_pct, "payback_h": payback,
        "liq": min(h["oi"], lt_oi or 0.0), "vol_min": min(h["vol"], lt_vol or 0.0),
    }


# ---- Binance as a third rate -------------------------------------------------------------------------------------
# A pair stays HL↔LT (its key, alerts and one-click do not change); where Binance lists the same underlying, its rate rides along as `bn`.
# Candidates: the Lighter symbol, the HL base, the aliases above and below, each as <X>USDT and 1000<X>USDT; then the same price guard
# against the Lighter mark price (drops same-name, different-asset symbols and the 1000× multipliers that do not line up).
BN_ALIAS = {"WTI": "CL", "BRENTOIL": "BZ", "XCU": "COPPER", "SKHYNIXUSD": "SKHYNIX", "SAMSUNGUSD": "SAMSUNG", "HYUNDAIUSD": "HYUNDAI"}


def bn_match(p: dict, bn: dict) -> dict | None:
    lpx = p["lt"]["px"]
    if not bn or not lpx:
        return None
    base = p["hl"]["name"].split(":")[-1]
    for c in dict.fromkeys(x for x in (BN_ALIAS.get(p["sym"]), p["sym"], ALIAS.get(p["sym"]), base) if x):
        for s in (c + "USDT", None if c.startswith("1000") else "1000" + c + "USDT"):
            m = bn.get(s) if s else None
            if m and abs(m["px"] - lpx) / ((m["px"] + lpx) / 2) <= PRICE_GUARD:
                return m
    return None
