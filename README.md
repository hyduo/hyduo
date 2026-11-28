# Hyduo

Trade the funding gap between Hyperliquid and Lighter. The same coin is listed on both exchanges, and each pays its own hourly
funding rate. Go long where funding is lower, short where it is higher, same size on both: the price is hedged and the gap is what
you collect every hour. Hyduo shows every gap live, opens both legs in one click and alerts you on your position.

- Site: https://hyduo.xyz
- Public API: https://hyduo.xyz/developers (and [API.md](API.md))
- X: https://x.com/hyduoxyz
- Token: $HYDUO on Elysium, CA `0x268425d30b744c2277aabebd2eed78feb6a790af`

This repository is the code that runs the site. What can be verified, we show: the engine, the pages, the one-click trading code
that runs in your browser, and the tests.

## Verify it yourself

Only what you can check, with the command or the file to read.

**The funding rates are the exchanges' own.** `tools/verify.py` (Python standard library only, no Hyduo code imported) reads
`https://hyduo.xyz/api/state`, then reads every rate straight from Hyperliquid (`metaAndAssetCtxs`, main dex and HIP-3 dexes) and from
Lighter (`/funding-rates`), recomputes the gap, the long/short side and the payback, and checks the last settled hours of three pairs
against Hyperliquid `fundingHistory` and Lighter `/fundings`:

```sh
python3 tools/verify.py
```
Without sign-in the public feed is 5 min (crypto) or 30 min (stocks, commodities, FX) behind, so those rates are printed apart and
differ by what moved since `as_of`. Settled hours are not delayed and must match exactly.

**The token and the tiers.** $HYDUO is `0x268425d30b744c2277aabebd2eed78feb6a790af` on Elysium (chain id 99901). The whole tier
logic is `engine/tokengate.py`: balances of signed-in wallets read through the Elysium RPC (Montra's by default) with one Multicall3
`balanceOf` call, read-only; the price is the 7-day average of samples from the token's Uniswap v4 HYDUO/HYPE pool on Montra
(`PoolManager.extsload` of the pool slot), times Hyperliquid's HYPE mark. Free / Holder $50 / Whale $200. `/api/token` shows the CA,
the thresholds and the price in use.

**One-click keys never leave your browser.**
- `oneclick/common.js` — the key store: IndexedDB, each key encrypted with AES-GCM under a WebCrypto key created with
  `extractable: false`, so even the page cannot export it.
- `oneclick/hl.js` and `oneclick/hl-sign.js` — the Hyperliquid agent key is made in the browser, approved by your wallet signature,
  and signs orders that are sent straight to `https://api.hyperliquid.xyz`. An agent can trade, never withdraw.
- `oneclick/lighter.js` — the Lighter API key, made and used by the official lighter-go signer in the browser, orders sent straight
  to `https://mainnet.zklighter.elliot.ai`.
- The server has no route that receives a key: every route is in `engine/server.py`; the only writes are presets and the Telegram
  link (`/api/me/presets*`, `/api/me/telegram`). The page's Content-Security-Policy (`CSP_CONNECT` in `engine/server.py`) lets the
  browser talk only to the site itself, the two exchanges and the sign-in / wallet providers.

**The code here is what hyduo.xyz serves.** `tools/verify-deploy.sh` downloads every script, stylesheet and one-click file the site
serves and compares sha256 with this repo (prints MATCH / DIFF per file). HTML pages are templated by the server (the `<head>` with
title, meta and preview tags, and `?v=` version stamps), so pages are compared by their `<body>` only:

```sh
sh tools/verify-deploy.sh
```

## How it works

**Engine** (`engine/`) — Python, FastAPI + uvicorn, one process, SQLite.
- Every 30 s it reads public market data from Hyperliquid (the main dex and the HIP-3 dexes on its allowlist) and from Lighter:
  funding rates, mark prices, open interest, volume, fees. No exchange key is involved.
- It pairs the same market on both exchanges, computes the gap per hour, the fees and the hours to cover them, and fires an alert when
  a liquid pair holds a gap above the threshold for two reads in a row. Alerts end when the gap flips, fades or the market disappears.
- It serves the public JSON API, the pages (`web/`) and the one-click modules (`oneclick/`), and sends Telegram alerts when a bot token
  is set.

**Tiers** (`engine/tokengate.py`) — Free, Holder (≥ $50 of $HYDUO) and Whale (≥ $200). The engine reads the $HYDUO balance of a
signed-in wallet on Elysium through the Montra RPC (Multicall3, read-only) and values it with the 7-day average price from the
token's HYPE pool on Montra (HYPE in dollars comes from the Hyperliquid mark the engine already reads). Nothing is signed, paid or
burned; holding is enough. Without sign-in the feed is public with a delay (5 min for crypto, 30 min for stocks, commodities and FX).
Only the token and the tiers live on Elysium. Trading happens on Hyperliquid and Lighter.

**Sign-in** (`engine/auth.py`, `privy/`) — Privy, wallets only. The server checks the Privy access token and maps it to the wallet
address; that address is the account.

**One-click** (`oneclick/`) — runs entirely in your browser:
- the Hyperliquid API wallet (agent) key and the Lighter API key are created in the browser and kept there, in IndexedDB, encrypted
  with AES-GCM under a non-extractable WebCrypto key. The server never sees them;
- you approve the agent with your own wallet signature; the agent can trade but cannot withdraw;
- orders go straight from the browser to `api.hyperliquid.xyz` and `mainnet.zklighter.elliot.ai`, not through the engine;
- no custody: your USDC stays in your own accounts on each exchange. Hyduo takes 0% fee: no builder code, no integrator fee;
- Settings → "Remove keys from this browser" deletes both keys.
The Lighter signer is the official `lighter-go` WebAssembly release (`oneclick/vendor/README.md` has the version and sha256).

## Run it locally

Python 3.12, Node 20 (only for the one-click tests and for rebuilding the Privy bundle).

```sh
python3.12 -m venv .venv
.venv/bin/pip install --require-hashes --no-deps -r requirements-lock.txt   # or: -r requirements.txt
cp .env.example .env                                                         # optional; every value can stay empty
./run.sh                                                                     # http://127.0.0.1:8780
```

- `run.sh` loads `.env`, sets `FT_DEV_AUTH=1` and listens on 127.0.0.1 only (`PORT` changes the port, default 8780).
- `FT_DEV_AUTH=1` is a local sign-in without Privy: a request from 127.0.0.1 with the header `X-Dev-Wallet: 0x…` is signed in as that
  address. The production start guard (`engine/guard.py`) refuses to start when it is set.
- The database is `data/hyduo.db` (`FT_DB` changes it). It starts empty and fills from the first cycle.
- Without `TOKEN_CA` every feature is open and the chain is never read.
- Check: `curl -s 127.0.0.1:8780/healthz`, `curl -s --compressed 127.0.0.1:8780/api/state | head -c 400`.

Environment variables keep the `FT_` prefix; all of them are listed in `.env.example`.

### Tests

```sh
.venv/bin/python tests/test_backend.py /tmp        # backend, in-process, temporary database, fake RPC, no network to Telegram
cd oneclick && node test/run.mjs && node test/flow.mjs   # one-click offline tests: signing vectors and the two-leg flow on fake venues
```
`oneclick/test/live.mjs` makes read-only calls to the real exchanges (no orders, no funds).

### Privy bundle

`web/vendor/privy.js` is the built bundle the site serves. To rebuild it: `cd privy && npm ci && node build.mjs`.

### Container

`Dockerfile` builds one image (engine + web + oneclick) from `requirements-lock.txt` with hashes; `railway.json` is the platform config
(one replica, a volume at `/data`, health check `/healthz`). Secrets come from the platform's variables, never from a file in the image.

## Layout

```
engine/      FastAPI app: server.py (routes, pages, API), engine.py (cycle, alerts), venues.py (exchange readers), pairs.py,
             tokengate.py (tiers on Elysium), auth.py (Privy), watch.py / presets.py / positions.py (personal alerts, presets,
             positions), tg.py (Telegram), store.py (SQLite), guard.py + start.py (production start)
web/         pages, styles, scripts, icons, fonts; strings.json holds every user-facing text
oneclick/    browser trading on Hyperliquid + Lighter, with tests and vendored signers
privy/       the Privy sign-in entry and its build script
tests/       backend tests and a fake RPC
tools/       verify.py (rates vs the exchanges), verify-deploy.sh (repo files vs what the site serves)
```

## Credits

- Painting: Winslow Homer, *Northeaster*, 1895 (reworked by 1901), oil on canvas. The Metropolitan Museum of Art, New York,
  gift of George A. Hearn, 1910 (https://www.metmuseum.org/art/collection/search/11130). The Met Open Access, public domain (CC0).
  Shown cropped and colour-graded (`web/img/painting*.webp`).
- Fonts (SIL Open Font License 1.1, licence texts and sources in `web/fonts/`): Source Serif 4 (Adobe), Mona Sans (GitHub),
  Red Hat Mono (Red Hat).
- Exchange and network marks (Hyperliquid, Lighter, Elysium) come from their official brand files and belong to their owners.
  Coin and stock icons belong to their projects and companies.
- One-click vendors: @noble/curves and @noble/hashes, the lighter-go signer (elliottech) and Go's `wasm_exec.js`; versions and
  hashes in `oneclick/vendor/README.md`.

## License

MIT, see [LICENSE](LICENSE). Fonts keep their own SIL Open Font License 1.1 (`web/fonts/`); vendored files keep their own licences
(`oneclick/vendor/`, `web/vendor/`).

## Disclaimer

Not financial advice. Funding rates change every hour and a gap can shrink or flip. The two legs are separate positions on separate
exchanges: their prices can drift apart and each leg can be liquidated on its own. Fees, slippage and downtime of an exchange are
real. The data comes as is, with no uptime promise. Use at your own risk.
