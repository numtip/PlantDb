#!/usr/bin/env bash
# Private PostgreSQL 16 cluster for PlantDb staging: unix socket only, owner-only directory.
# It never touches the system cluster.   Usage: db.sh start|stop|status|psql
set -euo pipefail
STAGING="${PLANTDB_STAGING_DIR:-$HOME/plantdb-c6-staging}"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
PORT="${PLANTDB_PG_PORT:-55432}"
DB="${PLANTDB_DB:-plantdb}"
DATA="$STAGING/pgdata"
conn=(-h "$STAGING/run" -p "$PORT")

case "${1:-}" in
  start)
    umask 077
    mkdir -p "$STAGING/run" "$STAGING/logs"
    chmod 700 "$STAGING"
    [ -f "$DATA/PG_VERSION" ] || "$PGBIN/initdb" -D "$DATA" --encoding=UTF8 --locale=C.UTF-8 \
      --auth-local=peer --auth-host=reject >"$STAGING/logs/initdb.log"
    "$PGBIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1 || "$PGBIN/pg_ctl" -D "$DATA" -w \
      -l "$STAGING/logs/postgres.log" -o "-p $PORT -k '$STAGING/run' -c listen_addresses=''" start >/dev/null
    "$PGBIN/psql" -X "${conn[@]}" -d postgres -Atc "select 1 from pg_database where datname='$DB'" | grep -q 1 ||
      "$PGBIN/createdb" "${conn[@]}" "$DB"
    echo "staging postgres up (socket $STAGING/run port $PORT db $DB, no TCP listener)"
    ;;
  stop) "$PGBIN/pg_ctl" -D "$DATA" -m fast stop ;;
  status) "$PGBIN/pg_ctl" -D "$DATA" status ;;
  psql) shift; exec "$PGBIN/psql" -X "${conn[@]}" -d "$DB" "$@" ;;
  *) echo "usage: $0 start|stop|status|psql" >&2; exit 2 ;;
esac
