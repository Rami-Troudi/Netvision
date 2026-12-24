#!/usr/bin/env bash
# Checks `backup save` and `backup restore` on a running NetVision that holds only test data:
# it changes the network, then puts it back.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

sql() { docker compose exec -T db psql -U netvision -Atc "$1"; }
state() { # Exact values: a sum of decimals would change with the order of the rows.
  sql "SELECT count(*), md5(string_agg(c::text, '' ORDER BY cell_key)) FROM netvision.cell_config c"
  sql "SELECT count(*), sum(hashtext(k::text)::bigint) FROM netvision.cell_day_kpi k"
  sql "SELECT count(*) FROM netvision.recommendation"
}
backup() { docker compose run --rm -T backup "$@"; }

before="$(state)"
name="check-$$"
backup save "$name"
trap 'rm -f "backups/$name.dump" "backups/$name-cut.dump" backups/before-restore-*.dump' EXIT

sql "DELETE FROM netvision.recommendation; UPDATE netvision.cell_config SET azimuth_deg = 0" >/dev/null
[ "$(state)" != "$before" ] || { echo "The test changed nothing."; exit 1; }

changed="$(state)"
head -c 200000 "backups/$name.dump" > "backups/$name-cut.dump"
if backup restore "$name-cut.dump"; then echo "A damaged backup was accepted."; exit 1; fi
[ "$(state)" = "$changed" ] || { echo "A damaged backup changed the network."; exit 1; }

backup restore "$name.dump"
[ "$(state)" = "$before" ] || { echo "The network is not the same after the restore."; exit 1; }
echo "Save and restore: the network came back identical."
