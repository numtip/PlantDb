#!/usr/bin/env bash
# Builds a release candidate from the approved staging data: public address, no staging marks, fully checked.
# Nothing is sent anywhere. Result: <staging>/candidates/<id>/plantdb-<id>.tar.gz and its .sha256
#
#   PLANTDB_SITE=https://host PLANTDB_BASE=/path scripts/c8/release.sh
set -euo pipefail
umask 022 # the web server must be able to read the files; the candidates folder itself stays private
REPO="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$REPO"
PATH="$HOME/.local/share/plantdb/node-v$(cat .nvmrc)/bin:$PATH"
[ "$(node -v)" = "v$(cat .nvmrc)" ] || { echo "needs Node $(cat .nvmrc), found $(node -v)"; exit 1; }
STAGING="${PLANTDB_STAGING_DIR:-$HOME/plantdb-c6-staging}"
export PLANTDB_SITE="${PLANTDB_SITE:?set PLANTDB_SITE, for example https://www.example.ac.th}" PLANTDB_BASE="${PLANTDB_BASE:?set PLANTDB_BASE, for example /plantdb}"
LEGACY="${PLANTDB_LEGACY_BASE:-/dbplant}"
[ -z "$(git status --porcelain)" ] || { echo "commit or discard changes first: a release must match a commit"; exit 1; }
id="$(date +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD)"
mkdir -p "$STAGING/candidates"; chmod 700 "$STAGING/candidates"
work="$STAGING/candidates/$id"; root="$work/$id"
mkdir -p "$root"
trap '[ -f "$work/plantdb-$id.tar.gz.sha256" ] || rm -rf "$work"' EXIT
export PLANTDB_PUBLIC=1 PLANTDB_DATA="$STAGING/export/site-data.json" PLANTDB_OUT_DIR="$root/site" PLANTDB_REPORT_DIR="$work"

npm run build >"$work/build.log" 2>&1 || { tail -20 "$work/build.log"; exit 1; }
cp "$STAGING"/media/web/*.webp -t "$(mkdir -p "$root/site/media" && echo "$root/site/media")"
node scripts/c8/redirects.mjs "$root/redirects"

other=""
[ "$LEGACY" = "$PLANTDB_BASE" ] || other="RewriteRule ^$LEGACY/?\$ $PLANTDB_BASE/ [R=301,L,QSD]"
gone="$(node -e "import('$REPO/scripts/c8/legacy-pages.mjs').then((m) => console.log(m.GONE.join('|')))")"
sed -e "s|@BASE@|$PLANTDB_BASE|g" -e "s|@LEGACY@|$LEGACY|g" -e "s#@GONE@#$gone#" -e "s#@OTHERBASE@#$other#" scripts/c8/apache.conf.in >"$root/apache.conf.in" # @ROOT@ is filled in on the server
cp scripts/c8/deploy.sh "$root/"

node scripts/qa-site.mjs >"$work/qa-site.log" 2>&1 & site=$!
node scripts/c6/qa-real.mjs "$root/site" >"$work/qa-real.log" 2>&1 || { grep -E '✗|^   ' "$work/qa-real.log"; wait "$site" || true; exit 1; }
wait "$site" || { tail -20 "$work/qa-site.log"; exit 1; }
tail -1 "$work/qa-real.log"; tail -1 "$work/qa-site.log"

cat >"$root/release.json" <<J
{ "id": "$id", "commit": "$(git rev-parse HEAD)", "site": "$PLANTDB_SITE", "base": "$PLANTDB_BASE", "legacyBase": "$LEGACY", "records": $(wc -l <"$root/redirects/records.map"), "built": "$(date -Is)" }
J
find "$root" -type d -exec chmod 755 {} +; find "$root" -type f -exec chmod 644 {} +; chmod 755 "$root/deploy.sh"
(cd "$root" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum >SHA256SUMS)
tar -C "$work" --owner=0 --group=0 --sort=name -czf "$work/plantdb-$id.tar.gz" "$id"
(cd "$work" && sha256sum "plantdb-$id.tar.gz" >"plantdb-$id.tar.gz.sha256")
rm -rf "$root"
echo "$work/plantdb-$id.tar.gz ($(du -h "$work/plantdb-$id.tar.gz" | cut -f1))"
