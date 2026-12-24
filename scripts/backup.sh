#!/bin/sh
# Saves every network to one file in backups/, or puts a file back.
#
#   docker compose run --rm backup save [name]
#   docker compose run --rm backup restore <file>
#
# A restore first saves what is there, then replaces all of it, or nothing if it fails.
set -eu
umask 022
cd /backups
export PGUSER="$POSTGRES_USER" PGPASSWORD="$POSTGRES_PASSWORD" PGDATABASE="$POSTGRES_DB"

die() { echo "$*" >&2; exit 1; }

save() {
  file="$1.dump"
  [ ! -e "$file" ] || die "backups/$file exists already: nothing was changed."
  trap 'rm -f "$file.part"' EXIT
  pg_dump --format=custom --compress=zstd:9 --no-owner --schema=netvision --file="$file.part"
  chown "$(stat -c %u:%g .)" "$file.part"
  mv "$file.part" "$file"
  echo "Saved: backups/$file ($(du -h "$file" | cut -f1))"
}

restore() {
  # Not "file": save has its own, and these are shared.
  chosen="$(basename "$1")"
  [ -f "$chosen" ] || die "There is no backups/$chosen."
  pg_restore --list "$chosen" 2>/dev/null | grep -q " TABLE DATA netvision dataset " || die "backups/$chosen is damaged or is not a NetVision backup: nothing was changed."
  # Reads the file to its end before anything is replaced.
  pg_restore --file=/dev/null "$chosen" || die "backups/$chosen is damaged: nothing was changed."
  save "before-restore-$(date -u +%Y-%m-%d-%H%M%S)"
  pg_restore --dbname="$PGDATABASE" --single-transaction --clean --if-exists --no-owner "$chosen" || die "The restore failed: nothing was changed."
  echo "Restored: backups/$chosen. Reload the page."
}

case "${1:-}" in
  save) save "$(basename "${2:-netvision-$(date -u +%Y-%m-%d-%H%M%S)}" .dump)" ;;
  restore) [ -n "${2:-}" ] || die "Which file of backups/?"; restore "$2" ;;
  *) sed -n '2,7s/^# \{0,1\}//p' "$0"; exit 2 ;;
esac
