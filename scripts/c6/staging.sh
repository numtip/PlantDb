#!/usr/bin/env bash
# Local C6 staging: load → export → build → QA → switch the preview. Nothing leaves this machine.
#   staging.sh deploy     build a new release; it goes live only if every check passes
#   staging.sh rollback   point the preview back at the previous release
#   staging.sh preview    (re)start the preview on 127.0.0.1 only
#   staging.sh status | stop
set -euo pipefail
umask 077
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
STAGING="${PLANTDB_STAGING_DIR:-$HOME/plantdb-c6-staging}"
PORT="${PLANTDB_PREVIEW_PORT:-4322}"
UNIT=plantdb-c6-preview
cd "$REPO"
# the Node version this project is tested with, kept outside nvm so the machine default never moves
PATH="$HOME/.local/share/plantdb/node-v$(cat .nvmrc)/bin:$PATH"
[ "$(node -v)" = "v$(cat .nvmrc)" ] || { echo "needs Node $(cat .nvmrc), found $(node -v): see docs/C8-RELEASE.md"; exit 1; }

preview() {
  systemctl --user is-active --quiet "$UNIT" ||
    systemd-run --user --quiet --collect --unit="$UNIT" \
      --setenv=PLANTDB_STAGING_DIR="$STAGING" --setenv=PLANTDB_PREVIEW_PORT="$PORT" \
      --setenv=PLANTDB_PREVIEW_HOSTS="${PLANTDB_PREVIEW_HOSTS:-}" \
      "$(command -v node)" "$REPO/scripts/c6/serve.mjs"
  sleep 1
  curl -sf -o /dev/null "http://127.0.0.1:$PORT/PlantDb/" || { echo "preview did not start"; exit 1; }
  echo "preview: http://localhost:$PORT/PlantDb/  (release $(basename "$(readlink -f "$STAGING/current")"))"
}
switch_to() { ln -sfn "releases/$1" "$STAGING/current.new" && mv -T "$STAGING/current.new" "$STAGING/current"; }

case "${1:-}" in
  deploy)
    release="$(date +%Y%m%d-%H%M%S)"
    export PLANTDB_DATA="$STAGING/export/site-data.json"
    export PLANTDB_OUT_DIR="$STAGING/releases/$release"
    export PLANTDB_REPORT_DIR="$STAGING/reports"
    # a release that never went live must not count towards the ones that are kept
    live=0
    trap '[ "$live" = 1 ] || rm -rf "$PLANTDB_OUT_DIR"' EXIT
    bash scripts/c6/db.sh start
    node scripts/c6/test-transform.mjs
    node scripts/c6/load.mjs
    # photographs and English copies (C7); the originals were fetched once by scripts/c7/crawl.py and media.py
    node scripts/c7/segments.mjs
    node scripts/c7/load-content.mjs
    node scripts/c7/derive-media.mjs
    node scripts/c6/export.mjs
    npm run build >"$STAGING/logs/build.log" 2>&1 || { tail -30 "$STAGING/logs/build.log"; exit 1; }
    cp -al "$STAGING/media/web" "$PLANTDB_OUT_DIR/media" # hard links: no extra disk per release
    node scripts/qa-site.mjs >"$STAGING/logs/qa-site.log" 2>&1 & site=$!
    node scripts/c6/qa-real.mjs "$PLANTDB_OUT_DIR" || { wait "$site" || true; exit 1; }
    wait "$site" || { cat "$STAGING/logs/qa-site.log"; exit 1; }
    tail -2 "$STAGING/logs/qa-site.log"
    previous="$(readlink "$STAGING/current" 2>/dev/null || true)"
    [ -z "$previous" ] || echo "${previous#releases/}" >"$STAGING/previous-release"
    switch_to "$release"
    live=1
    preview
    # keep the three newest releases, and always the live one and the rollback target
    keep="$(cat "$STAGING/previous-release" 2>/dev/null || true)"
    command ls -1d "$STAGING"/releases/2* | sort | head -n -3 | while read -r old; do
      name="$(basename "$old")"
      [ "$name" = "$release" ] || [ "$name" = "$keep" ] || rm -rf "$old"
    done
    ;;
  rollback)
    [ -s "$STAGING/previous-release" ] || { echo "no previous release"; exit 1; }
    now="$(basename "$(readlink -f "$STAGING/current")")"
    target="$(cat "$STAGING/previous-release")"
    [ -f "$STAGING/releases/$target/index.html" ] || { echo "previous release $target is gone; preview unchanged"; exit 1; }
    switch_to "$target"
    echo "$now" >"$STAGING/previous-release"
    preview
    ;;
  preview) preview ;;
  status)
    systemctl --user is-active "$UNIT" || true
    readlink "$STAGING/current" || true
    bash scripts/c6/db.sh status || true
    ;;
  stop)
    systemctl --user stop "$UNIT" || true
    bash scripts/c6/db.sh stop || true
    ;;
  *) echo "usage: $0 deploy|rollback|preview|status|stop" >&2; exit 2 ;;
esac
