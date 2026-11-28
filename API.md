# Hyduo public API

Base URL `https://hyduo.xyz`. GET (and HEAD) only, JSON, no sign-in and no API key. Rates are **% per hour** (plus = longs pay shorts),
times are unix seconds. Human page: https://hyduo.xyz/developers.

- **For servers, bots and AI agents.** Responses carry no CORS headers, so browsers on other sites cannot read them: call from a backend.
- **Fair use:** at most one request every 10–30 s. The engine refreshes every 30 s; asking more often returns nothing new.
- **Delay without sign-in.** Rates and everything derived from them (`hl.f`, `lt.f`, `net`, `payback_h`, `long`, `short`, `hot`, alerts)
  are 5 min behind for crypto and 30 min behind for stocks, commodities and FX. Each pair carries `delayed: true`, `delay_s` and `as_of`.
  Prices, open interest, volume, exchange health and freshness fields are live. A pair can be `stale: false` and still carry a delayed
  `net`: read `delayed` / `as_of`.
- The data comes as is, with no uptime promise. Not financial advice. Trades happen on Hyperliquid and Lighter, never through this API.

| Path | Parameters | Returns |
|---|---|---|
| `/api/state` | none (query is ignored) | every pair, counts, exchange health, the latest alert, the token |
| `/api/alerts` | `before`, `before_id`, `limit` (1–500, default 200) | alerts, newest first |
| `/api/pair/{key}` | `key`, e.g. `BTC--BTC`, `xyz_IREN--IREN` | one pair, its last 24 settled hours, up to 20 of its alerts |
| `/api/token` | none | the token contract, tier mode, thresholds, the tier price |
| `/api/config` | none | site basics: brand, X, ticker, site, bot, features |
| `/healthz` | none | engine liveness and exchange health |
| `/sitemap.xml`, `/robots.txt` | none | public pages and every live pair page |

Errors: `/api/state` right after a restart, before the first cycle → `503 {"warming": true, "started_at", "retry_after": 5}` with
`Retry-After: 5`. `/api/pair/{key}` → `404` when the key does not match `^[A-Za-z0-9_]{1,40}--[A-Za-z0-9]{1,24}$` or the pair has not lived
in the last 24 h and has no alerts. `/api/alerts` → `422` when `before` / `before_id` / `limit` are not integers. `/healthz` → `503` when
the engine has not finished a cycle for 150 s.

## GET /api/state

```json
{
  "at": 1795873478.58, "cycle": 276, "view": "free", "now": 1795873487.01, "served_at": 1795873487.01, "next_funding_s": 912,
  "data_ok": true, "cycle_age_s": 8, "engine_paused": false,
  "settle": {"active": false, "until": null, "window_s": 300},
  "rules": {"fire_net": 0.005, "max_payback_h": 12.0, "min_oi": 100000.0, "min_vol": 100000.0, "cycle_s": 30,
            "ref_size": 1000.0, "live_age_s": 90, "settle_s": 300},
  "counts": {"pairs": 193, "liquid": 115, "hot": 3, "alerts_24h": 193, "open": 5, "ended_24h": 203,
             "by_cls": {"crypto": 99, "stock": 81, "commodity": 8, "fx": 5}, "best_net": 0.0248336},
  "venues": {"hl": {"ok": true, "stale": false, "age_s": 12, "markets": 356, "err": null, "dexes": {"main": {"…": "…"}}, "down_dexes": []},
             "lt": {"ok": true, "stale": false, "age_s": 8, "markets": 209, "err": null, "source": "rest"}},
  "pairs": [
    {"key": "xyz_IREN--IREN", "sym": "IREN", "label": "IREN", "cls": "stock",
     "hl": {"name": "xyz:IREN", "venue": "XYZ", "f": -0.0139416, "px": 13.56, "oi": 13098127, "vol": 5689045, "taker": 0.009, "maxlev": 10, "read_at": 1795873476.2},
     "lt": {"name": "IREN", "id": 7829, "f": 0.0004, "px": 13.628, "oi": 1368671, "vol": 146415, "taker": 0.0, "maxlev": 10, "read_at": 1795873478.6},
     "long": "hl", "short": "lt", "net": 0.0143416, "fees_pct": 0.018, "payback_h": 1.26,
     "liquid": true, "hot": true, "fresh": true, "read_at": 1795873476.2, "stab": {"hours": 24, "held": 7},
     "delay_s": 1800, "delayed": true, "as_of": 1795871678.59, "age_s": 10, "stale": false}
  ],
  "token": {"ca": "0x268425d30b744c2277aabebd2eed78feb6a790af", "gate": "on", "tiers_usd": {"holder": 50.0, "whale": 200.0}, "…": "as /api/token"},
  "latest": {"…": "the newest alert of the visible feed, as in /api/alerts"}
}
```

Top level:
- `at` — time of the last engine cycle; `cycle` — cycle number (grows every ~30 s: new data = `cycle` grew); `now` / `served_at` — time
  of the answer; `next_funding_s` — seconds to the next hour (funding payment).
- `view` — `"full"` (a signed-in Holder / Whale, or tiers open) or `"free"` (everyone else, delayed).
- `data_ok` — both exchanges read and the cycle is younger than 90 s; `engine_paused` — the engine's own cycle stopped; `cycle_age_s`.
- `settle` — the first 300 s after each hour: alerts neither fire nor end (rates jump around the payment).
- `rules` — engine thresholds: `fire_net` 0.005 %/h, `max_payback_h` 12, `min_oi` / `min_vol` $100k, `cycle_s` 30, `ref_size` $1000.
- `counts` — `pairs`, `liquid`, `hot`, `alerts_24h`, `open`, `ended_24h` (whole table, not delayed), `by_cls`, `best_net`.
  `counts.open` counts every open alert, so in the free view it can be larger than the open alerts already past the delay.
- `last_good` — counters of the last cycle when both exchanges answered; `hist_at` — when settled-hour history was last read.
- `venues.hl` / `venues.lt` — `ok`, `stale`, `age_s`, `as_of`, `read_ever`, `markets`, `markets_last`, `err` (`null` | `"partial"` |
  `"down"`); `hl.dexes` — the same per HIP-3 dex, `down_dexes`, `partial`; `lt.source` — `stream` | `rest` | `null`.
- `token` — as `/api/token`; `latest` — the newest alert of the visible feed or `null`.

Pair (`pairs[]`):
- `key` — `<hl_dex>_<HL symbol>--<Lighter symbol>` (the main dex has no prefix: `BTC--BTC`); `sym`, `label`, `cls`:
  `crypto` | `stock` | `commodity` | `fx`.
- `hl` / `lt` — the legs: `name` (`dex:SYM` for HIP-3), `venue`, `id` (Lighter market id), `f` (funding, %/h), `px` (mark), `oi`, `vol`
  ($, 24 h), `taker` (taker fee, %), `maxlev`, `read_at`.
- `long` / `short` — which exchange to long / short (`hl` | `lt`); `net` — the gap in favour of that position, %/h per leg;
  `fees_pct` — taker in + out on both legs, %; `payback_h` = `fees_pct / net`, hours to cover the fees.
- `liquid` — both legs ≥ $100k open interest and volume; `hot` — `net ≥ 0.005` and `payback_h ≤ 12`.
- `fresh` — both legs read in the last cycle; `read_at` — the older leg; `age_s`, `stale` — at answer time (stale = not fresh or older
  than 90 s).
- `stab {hours, held}` — of the last 24 settled hours: how many have data and in how many the gap was positive.
- `bn` — a reference field, may be `null`; nothing depends on it.
- Free view only: `delayed: true`, `delay_s` (300 | 1800), `as_of` (the time the rates are from; `null` with `null` rates right after a
  restart, until the first delayed snapshot exists).

## GET /api/alerts

No parameters: the first page — every open alert plus the newest 200 ended ones from the last 7 days. Older pages:
`?before=<fired_at>&before_id=<id>` of the last **ended** item, plus `&limit=1..500`. In the free view an alert appears only after the
delay (`delay_s`).

```json
[
  {"id": 3170, "key": "WLFI--WLFI", "sym": "WLFI", "label": "WLFI", "cls": "crypto", "hl_name": "WLFI", "hl_venue": "Hyperliquid", "lt_sym": "WLFI",
   "long": "lt", "short": "hl", "f_hl": -0.0009151, "f_lt": -0.0098, "net": 0.0088849, "payback_h": 10.13, "fees_pct": 0.09,
   "fired_at": 1795871468, "ended_at": 1795872668, "end_reason": "faded", "peak_net": 0.009527, "delay_s": 300}
]
```

Fields: `f_hl`, `f_lt`, `net`, `payback_h`, `fees_pct` — at the moment the alert fired; `fired_at`; `ended_at` (`null` = still open);
`end_reason` — `"flipped"` (the gap reversed for 3 reads in a row) | `"faded"` (under half the threshold for 3 reads) | `"market gone"` |
`"not matched"`; `peak_net` — the highest gap during the alert; open alerts also carry `age_s` and `stale`; the free view adds `delay_s`.
An alert fires after 2 fresh reads in a row above the threshold, never in the first 300 s of an hour, and not sooner than 30 min after the
previous alert on the same pair ended.

## GET /api/pair/{key}

```json
{
  "now": 1795873520.1, "served_at": 1795873520.1, "view": "free", "cycle_age_s": 12, "engine_paused": false, "data_ok": true,
  "venues": {"…": "as /api/state"}, "settle": {"active": false, "until": null, "window_s": 300},
  "pair": {"key": "xyz_IREN--IREN", "…": "pair as in /api/state"},
  "reason": null, "last": null,
  "hours": [{"ts": 1795788000, "f_hl": 0.00387873, "f_lt": 0.0042, "net": 0.00032127}],
  "alerts": [{"id": 3170, "…": "as in /api/alerts"}]
}
```
`pair` — the live pair or `null`; with `null`, `reason` is `"venue_down"` (an exchange or its HIP-3 dex does not answer; `last` = the pair
as last read within 24 h, `stale: true`) or `"not_paired"`. `hours[]` — the last 24 **settled** hours: `ts` (hour start), `f_hl`, `f_lt`
(%/h), `net` in the current long/short direction. `alerts[]` — up to 20 of the pair's latest alerts (free view: past the delay only).

## GET /api/token

```json
{"ca": "0x268425d30b744c2277aabebd2eed78feb6a790af", "gate": "on", "tiers_usd": {"holder": 50.0, "whale": 200.0},
 "price": {"p_tier": 3.05e-05, "since": 1795864376, "latest": 1795873349, "samples": 30, "source": "v4"},
 "delay_s": {"crypto": 300, "rwa": 1800}}
```
`ca` — the $HYDUO contract on Elysium; `gate` — `open` (everything open) | `on` (tiers apply) | `free`; `tiers_usd` — tier thresholds in
dollars of balance value; `price.p_tier` — the price used for tiers (mean of hourly averages over 7 days; under 24 h of history the lower
of that mean and the latest sample), `since` / `latest` / `samples`, `source` (`v4` = the token's Uniswap v4 pool on Montra, `fixed` =
set manually); sampled every 300 s. `delay_s` — the free delay (crypto / rwa = stocks, commodities, FX). Not a trading price.

## GET /api/config

```json
{"privy_app_id": "…", "tg_bot": "…", "brand": "Hyduo", "x_handle": "hyduoxyz", "x_url": "https://x.com/hyduoxyz", "ticker": "HYDUO",
 "site": "https://hyduo.xyz", "features": {"signin": true, "telegram": true, "oneclick": true}}
```
What the pages need to start. Builders rarely need it.

## GET /healthz

```json
{"ok": true, "cycles": 276, "age_s": 9, "stale": false,
 "venues": {"hl": {"live": true, "err": null, "age_s": 13, "down_dexes": []}, "lt": {"live": true, "err": null, "age_s": 9}},
 "data_ok": true}
```
`ok` — the engine runs; `503` when no cycle finished for 150 s. An exchange being down gives `200` with `stale: true`.

## Example

```sh
curl -s --compressed https://hyduo.xyz/api/state | jq '.pairs[] | select(.hot) | {key, net, payback_h, long, short, delayed, as_of}'
```
Agents: poll `/api/state` every 30 s (or when `cycle` grows), filter `liquid && hot && !stale`, respect `delayed` / `as_of`;
`data_ok: false` or `engine_paused: true` means the numbers are not live.

Personal routes (`/api/me*`) need a Privy sign-in and are not part of the public API.
