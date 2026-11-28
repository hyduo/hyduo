#!/bin/sh
# Is the code in this repo what the site serves? Downloads every served script, stylesheet and one-click file and compares its
# sha256 with the file here. The server writes ?v=<12 hex> version stamps into some references when it serves a file, so those are
# removed from the downloaded copy before hashing; nothing else is touched. HTML pages are templated by the server (<head>: title,
# meta, og; ?v= stamps), so a page is compared by its <body> only, after removing the stamps and filling the brand placeholders
# (__BRAND__, __X_HANDLE__, __TICKER__, __SITE_URL__) with the site's /api/config; on /pair/* the h1 the server writes for SEO is
# put back to the file's empty one. strings.json is filled per request, not compared.
#   sh tools/verify-deploy.sh [https://hyduo.xyz]
set -u
BASE="${1:-https://hyduo.xyz}"
cd "$(dirname "$0")/.." || exit 2
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum | cut -c1-64; else shasum -a 256 | cut -c1-64; fi; }
TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
m=0; d=0; x=0
for f in web/*.js web/*.css web/vendor/*.js oneclick/*.js oneclick/vendor/*/*.js oneclick/vendor/*/*/*.js oneclick/vendor/*/*.wasm; do
  [ -f "$f" ] || continue
  case "$f" in web/*) url="$BASE/${f#web/}" ;; *) url="$BASE/$f" ;; esac
  code="$(curl -s -o "$TMP" -w '%{http_code}' "$url")"
  if [ "$code" != 200 ]; then echo "MISSING $code  $f"; x=$((x+1)); continue; fi
  case "$f" in
    *.js|*.css) remote="$(perl -0pe 's/\?v=[0-9a-f]{12}//g' "$TMP" | sha)" ;;
    *) remote="$(sha < "$TMP")" ;;
  esac
  here="$(sha < "$f")"
  if [ "$remote" = "$here" ]; then echo "MATCH  $f"; m=$((m+1)); else echo "DIFF   $f"; d=$((d+1)); fi
done
echo "files: $m match, $d differ, $x missing ($BASE)"
python3 -I - "$BASE" <<'HTMLCMP'
import json, re, sys, urllib.request
base = sys.argv[1].rstrip("/")
def get(u):
    with urllib.request.urlopen(urllib.request.Request(base + u, headers={"user-agent": "hyduo-verify/0.1"}), timeout=20) as r:
        return r.read().decode()
def get_any(u):
    try:
        return get(u)
    except urllib.error.HTTPError as e:          # the 404 page comes with status 404
        return e.read().decode()
cfg = json.loads(get("/api/config"))
fills = {"__BRAND__": cfg.get("brand") or "", "__X_HANDLE__": "@" + (cfg.get("x_handle") or ""), "__TICKER__": cfg.get("ticker") or "",
         "__SITE_URL__": cfg.get("site") or base}
pages = {"index.html": "/", "faq.html": "/faq", "token.html": "/token", "roadmap.html": "/roadmap", "developers.html": "/developers",
         "app.html": "/app", "pair.html": "/pair/BTC--BTC", "404.html": "/this-page-does-not-exist"}
body = lambda t: (re.search(r"<body[^>]*>(.*)</body>", t, re.S) or [None, None])[1]
m = d = 0
for f, u in pages.items():
    here = open("web/" + f, encoding="utf-8").read()
    for k, v in fills.items():
        here = here.replace(k, v)
    served = re.sub(r"\?v=[0-9a-f]{12}", "", get_any(u))
    if f == "pair.html":                          # the server writes the pair's name into the h1 (PAIR_H1 in engine/server.py, for SEO)
        served = re.sub(r'(<div class="phd__t" id="phd">)<h1>.*?</h1><p>.*?</p>', r"\1<h1>&nbsp;</h1><p>&nbsp;</p>", served, count=1, flags=re.S)
    ok = body(here) is not None and body(here) == body(served)
    print(("MATCH  " if ok else "DIFF   ") + f"web/{f}  <body> of {u}")
    m, d = m + ok, d + (not ok)
print(f"pages (<body>): {m} match, {d} differ")
sys.exit(1 if d else 0)
HTMLCMP
h=$?
[ "$d" = 0 ] && [ "$x" = 0 ] && [ "$h" = 0 ]
