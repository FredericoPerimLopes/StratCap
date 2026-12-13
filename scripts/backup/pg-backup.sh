#!/bin/sh
# Postgres backup: custom-format pg_dump to a timestamped file, verified, checksummed, rotated.
#
# Connection: standard libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE); the
# backend's DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME are used when those are unset.
# BACKUP_DIR             where dumps go (default /backups)
# BACKUP_RETENTION_DAYS  dumps older than this many days are deleted (default 14; 0 keeps all)
# Exits non-zero when the dump, its verification or the checksum fails; a failed run leaves no
# partial file behind.
set -eu

export PGHOST="${PGHOST:-${DB_HOST:-localhost}}"
export PGPORT="${PGPORT:-${DB_PORT:-5432}}"
export PGUSER="${PGUSER:-${DB_USER:-stratcap}}"
export PGDATABASE="${PGDATABASE:-${DB_NAME:-stratcap}}"
if [ -z "${PGPASSWORD:-}" ] && [ -n "${DB_PASSWORD:-}" ]; then
  export PGPASSWORD="$DB_PASSWORD"
fi

BACKUP_DIR="${BACKUP_DIR:-/backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"

log() { echo "[pg-backup] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }
fail() { log "ERROR: $*" >&2; exit 1; }

case "$RETENTION_DAYS" in
  ''|*[!0-9]*) fail "BACKUP_RETENTION_DAYS must be a whole number of days, got '$RETENTION_DAYS'" ;;
esac

mkdir -p "$BACKUP_DIR" || fail "cannot create $BACKUP_DIR"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
final="$BACKUP_DIR/${PGDATABASE}-${stamp}.dump"
partial="$final.partial"
trap 'rm -f "$partial"' EXIT INT TERM

log "dumping $PGDATABASE from $PGHOST:$PGPORT"
pg_dump --format=custom --compress=6 --no-owner --no-privileges --file="$partial" \
  || fail "pg_dump failed"

# A dump whose table of contents cannot be read cannot be restored either.
entries="$(pg_restore --list "$partial" | grep -c ' TABLE DATA ' || true)"
[ "${entries:-0}" -gt 0 ] || fail "dump has no table data entries"

mv "$partial" "$final"
( cd "$BACKUP_DIR" && sha256sum "$(basename "$final")" > "$(basename "$final").sha256" ) \
  || fail "checksum failed"
log "wrote $final ($(wc -c < "$final") bytes, $entries tables with data)"

if [ "$RETENTION_DAYS" -gt 0 ]; then
  find "$BACKUP_DIR" -maxdepth 1 -type f \( -name "${PGDATABASE}-*.dump" -o -name "${PGDATABASE}-*.dump.sha256" \) \
    -mtime "+$RETENTION_DAYS" -print -exec rm -f {} + | sed 's/^/[pg-backup] removed expired /'
fi
