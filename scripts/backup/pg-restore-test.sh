#!/bin/sh
# Proves the newest backup restores: verifies its checksum, restores it into a scratch database
# on the same server, runs table/row sanity checks, then drops the scratch database.
#
# Usage: pg-restore-test.sh [dump-file]   (default: newest *.dump in BACKUP_DIR)
# Connection: same variables as pg-backup.sh. The role needs CREATEDB.
# RESTORE_REQUIRED_TABLES  space-separated tables that must exist (default "SequelizeMeta Users")
# RESTORE_MIN_TABLES       minimum number of tables in the restored schema (default 10)
# KEEP_RESTORE_DB=true     keep the scratch database for inspection
set -eu

export PGHOST="${PGHOST:-${DB_HOST:-localhost}}"
export PGPORT="${PGPORT:-${DB_PORT:-5432}}"
export PGUSER="${PGUSER:-${DB_USER:-stratcap}}"
export PGDATABASE="${PGDATABASE:-${DB_NAME:-stratcap}}"
if [ -z "${PGPASSWORD:-}" ] && [ -n "${DB_PASSWORD:-}" ]; then
  export PGPASSWORD="$DB_PASSWORD"
fi

BACKUP_DIR="${BACKUP_DIR:-/backups}"
REQUIRED_TABLES="${RESTORE_REQUIRED_TABLES:-SequelizeMeta Users}"
MIN_TABLES="${RESTORE_MIN_TABLES:-10}"

log() { echo "[pg-restore-test] $*"; }
fail() { log "FAIL: $*" >&2; exit 1; }

dump="${1:-}"
if [ -z "$dump" ]; then
  dump="$(ls -1t "$BACKUP_DIR"/*.dump 2>/dev/null | head -n 1 || true)"
fi
[ -n "$dump" ] && [ -f "$dump" ] || fail "no dump found (looked in $BACKUP_DIR)"
log "testing $dump"

if [ -f "$dump.sha256" ]; then
  ( cd "$(dirname "$dump")" && sha256sum -c "$(basename "$dump").sha256" >/dev/null ) \
    || fail "checksum mismatch for $dump"
  log "checksum ok"
else
  fail "missing checksum file $dump.sha256"
fi

scratch="restore_test_$(date -u +%Y%m%d%H%M%S)_$$"
cleanup() {
  if [ "${KEEP_RESTORE_DB:-false}" != "true" ]; then
    psql -X -q -d postgres -c "DROP DATABASE IF EXISTS \"$scratch\"" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "CREATE DATABASE \"$scratch\"" >/dev/null \
  || fail "cannot create scratch database $scratch"
pg_restore --exit-on-error --no-owner --no-privileges -d "$scratch" "$dump" \
  || fail "pg_restore reported errors"
log "restored into $scratch"

q() { psql -X -A -t -v ON_ERROR_STOP=1 -d "$scratch" -c "$1"; }

tables="$(q "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'")"
[ "$tables" -ge "$MIN_TABLES" ] || fail "only $tables tables restored (expected at least $MIN_TABLES)"

for t in $REQUIRED_TABLES; do
  exists="$(q "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '$t'")"
  [ "$exists" = "1" ] || fail "required table \"$t\" missing"
done

migrations="$(q 'SELECT count(*) FROM "SequelizeMeta"' 2>/dev/null || echo 0)"
case " $REQUIRED_TABLES " in
  *" SequelizeMeta "*) [ "$migrations" -gt 0 ] || fail "SequelizeMeta is empty: migration history lost" ;;
esac

# Exact row count of every table; also proves every table is readable.
counts="$(q "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name" |
  while read -r t; do
    n="$(q "SELECT count(*) FROM \"$t\"")" || exit 1
    echo "$t=$n"
  done)" || fail "a restored table could not be read"
total=0
for pair in $counts; do total=$((total + ${pair#*=})); done
nonempty="$(echo "$counts" | grep -vc '=0$' || true)"

log "tables=$tables non_empty=$nonempty rows=$total migrations=$migrations"
echo "$counts" | grep -v '=0$' | sed 's/^/[pg-restore-test]   /'
log "PASS"
