#!/usr/bin/env bash
# Rehearses a release on a private Apache (127.0.0.1:4340): install, old addresses, failed release, rollback.
# Usage: rehearse.sh <plantdb-A.tar.gz> [<plantdb-B.tar.gz>]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; STAGING="${PLANTDB_STAGING_DIR:-$HOME/plantdb-c6-staging}"
A="$(realpath "$1")"; B="$(realpath "${2:-$1}")"; PORT=4340
W="$(mktemp -d "$STAGING/rehearsal.XXXX")"; ROOT="$W/srv"; mkdir -p "$ROOT" "$W/logs"
base="$(tar -xzOf "$A" --wildcards '*/release.json' | grep -oP '"base": "\K[^"]+')"; url="http://127.0.0.1:$PORT$base/"
mods=/usr/lib/apache2/modules
{ for m in mpm_event authz_core alias rewrite headers dir mime deflate filter; do echo "LoadModule ${m}_module $mods/mod_$m.so"; done
  cat <<C
ServerRoot "$W"
PidFile "$W/httpd.pid"
Listen 127.0.0.1:$PORT
ServerName 127.0.0.1
ErrorLog "$W/logs/error.log"
TypesConfig /etc/mime.types
DocumentRoot "$W"
<VirtualHost 127.0.0.1:$PORT>
IncludeOptional "$ROOT/current/apache.conf"
</VirtualHost>
C
} >"$W/httpd.conf"
stop() { [ -f "$W/httpd.pid" ] && kill "$(cat "$W/httpd.pid")" 2>/dev/null; sleep 0.5; rm -rf "$W"; }
trap stop EXIT
step() { echo "— $*"; }
deploy="$W/deploy.sh"; cp "$HERE/deploy.sh" "$deploy"

step "first install"; bash "$deploy" install "$A" "$ROOT" "$url"
/usr/sbin/apache2 -t -f "$W/httpd.conf" 2>&1 | tail -1; /usr/sbin/apache2 -f "$W/httpd.conf"; sleep 1
first="$(basename "$(readlink "$ROOT/current")")"
PLANTDB_BASE="$base" node "$HERE/check-redirects.mjs" "http://127.0.0.1:$PORT"

step "the site in a real browser, under the security policy"
node "$HERE/../c7/test-interactions.mjs" "${url%/}" >"$W/logs/browser.log" 2>&1 || { grep -v '^✓' "$W/logs/browser.log"; exit 1; }
grep -c '^✓' "$W/logs/browser.log" | sed 's/$/ browser checks passed/'

if [ "$B" != "$A" ]; then
  step "second release"; bash "$deploy" install "$B" "$ROOT" "$url"; second="$(basename "$(readlink "$ROOT/current")")"
  step "rollback, and forward again"; bash "$deploy" rollback "$ROOT" "$url"; [ "$(basename "$(readlink "$ROOT/current")")" = "$first" ]
  bash "$deploy" rollback "$ROOT" "$url"; [ "$(basename "$(readlink "$ROOT/current")")" = "$second" ]
fi
now="$(readlink "$ROOT/current")"

step "damaged package is refused"
cp "$A" "$W/bad.tar.gz"; printf x >>"$W/bad.tar.gz"; sha256sum "$A" | sed "s|$A|bad.tar.gz|" >"$W/bad.tar.gz.sha256"
if bash "$deploy" install "$W/bad.tar.gz" "$ROOT" "$url" 2>&1; then echo "NOT REFUSED"; exit 1; fi
[ "$(readlink "$ROOT/current")" = "$now" ]

step "a release that does not work switches back by itself"
mkdir "$W/t"; tar -xzf "$A" -C "$W/t"; old="$(ls "$W/t")"; broken="20000101-000000-0000000"; mv "$W/t/$old" "$W/t/$broken"
rm -rf "$W/t/$broken/site/en"; (cd "$W/t/$broken" && find . -type f ! -name SHA256SUMS -print0 | xargs -0 sha256sum >SHA256SUMS)
tar -C "$W/t" -czf "$W/broken.tar.gz" "$broken"; (cd "$W" && sha256sum broken.tar.gz >broken.tar.gz.sha256)
if bash "$deploy" install "$W/broken.tar.gz" "$ROOT" "$url" 2>&1; then echo "BROKEN RELEASE WENT LIVE"; exit 1; fi
[ "$(readlink "$ROOT/current")" = "$now" ]; curl -fsS -o /dev/null "$url"
bash "$deploy" status "$ROOT"
grep -iE 'error|crit' "$W/logs/error.log" | grep -v 'AH00489\|AH00094' | head -5 || true
echo "REHEARSAL: PASS"
