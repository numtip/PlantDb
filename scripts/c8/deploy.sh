#!/usr/bin/env bash
# Runs on the web server. Needs only bash, tar and coreutils. Touches nothing outside <root>.
#   deploy.sh install <plantdb-ID.tar.gz> <root> <check-url>   verify, unpack, switch, check; switches back if the check fails
#   deploy.sh rollback <root> <check-url>                      back to the previous release
#   deploy.sh status <root>
# <check-url> is the site's address as the server sees it, for example http://127.0.0.1/plantdb/
set -euo pipefail
umask 022
die() { echo "deploy: $*" >&2; exit 1; }
live() { basename "$(readlink "$1/current" 2>/dev/null || true)"; }
switch() { ln -sfn "releases/$2" "$1/current.new" && mv -T "$1/current.new" "$1/current"; } # one atomic rename
healthy() { # home page, a page in each language, a photograph and the not-found page
  local url="${1%/}" want="$2" page media code
  page="$(curl -fsS --max-time 10 "$url/")" || return 1
  grep -q 'data-explorer\|class="wall"\|<main' <<<"$page" || return 1
  curl -fsS --max-time 10 -o /dev/null "$url/en/plants/" || return 1
  media="$(grep -oE '/media/[0-9a-f]{16}-[0-9]+\.webp' <<<"$page" | sed -n 1p)"
  [ -n "$media" ] && curl -fsS --max-time 10 -o /dev/null "$url$media" || return 1
  code="$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' "$url/no-such-page/")"
  [ "$code" = 404 ] || return 1
  # and it is this release that answers, not an older one or another site
  local file
  for file in index.html en/index.html sitemap.xml; do
    [ "$(curl -fsS --max-time 10 "$url/${file%index.html}" | sha256sum)" = "$(sha256sum <"$want/site/$file")" ] || return 1
  done
}

case "${1:-}" in
  install)
    tarball="${2:?tarball}"; root="${3:?root}"; url="${4:?check-url}"
    [ -d "$root" ] || die "$root does not exist"
    (cd "$(dirname "$tarball")" && sha256sum --quiet -c "$(basename "$tarball").sha256") || die "checksum of the package is wrong"
    id="$(tar -tzf "$tarball" | sed -n '1s|/.*||p')" # reads the whole list: closing the pipe early would abort
    [[ "$id" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{7,}$ ]] || die "not a PlantDb package"
    mkdir -p "$root/releases"; new="$root/releases/$id"
    [ ! -e "$new" ] || die "release $id is already unpacked"
    tar -xzf "$tarball" -C "$root/releases" --no-same-owner
    (cd "$new" && sha256sum --quiet -c SHA256SUMS) || { rm -rf "$new"; die "a file inside the package is damaged; nothing changed"; }
    sed -i "s|@ROOT@|$root|g" "$new/apache.conf.in" && mv "$new/apache.conf.in" "$new/apache.conf"
    before="$(live "$root")"
    switch "$root" "$id"
    if [ -z "$before" ]; then echo "deploy: first release in place. Include $root/current/apache.conf in the virtual host, reload Apache, then run: deploy.sh status"; exit 0; fi
    if healthy "$url" "$new"; then
      echo "$before" >"$root/previous"; echo "deploy: $id is live (was $before)"
      cmp -s "$new/apache.conf" "$root/releases/$before/apache.conf" || echo "deploy: the server configuration changed; reload Apache"
    else
      switch "$root" "$before"; die "check failed; switched back to $before. The failed release is kept in $new"
    fi ;;
  rollback)
    root="${2:?root}"; url="${3:?check-url}"; to="$(cat "$root/previous" 2>/dev/null || true)"
    [ -n "$to" ] && [ -f "$root/releases/$to/site/index.html" ] || die "no previous release to go back to"
    now="$(live "$root")"; switch "$root" "$to"; echo "$now" >"$root/previous"
    healthy "$url" "$root/releases/$to" || die "$to is in place but the check failed; look at the server"
    echo "deploy: back on $to (was $now)" ;;
  status)
    root="${2:?root}"; echo "live: $(live "$root")"; echo "previous: $(cat "$root/previous" 2>/dev/null || echo none)"; ls "$root/releases" ;;
  *) sed -n '2,7p' "$0"; exit 2 ;;
esac
