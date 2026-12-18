#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
. "$repo_root/scripts/lib/compose-config.sh"

postgres_user="$(compose_resolved_value postgres POSTGRES_USER)"
database_url="$(compose_resolved_value migrate DATABASE_URL)"
resolved_s3_bucket="$(compose_resolved_value fixture-init S3_BUCKET)"
compose_project="$(compose_resolved_project_name)"
test_database="stage1_migration_test_$$"
test_database_url="$(python3 -c 'from urllib.parse import urlsplit, urlunsplit; import sys; parts=urlsplit(sys.argv[1]); print(urlunsplit(parts._replace(path="/" + sys.argv[2])))' "$database_url" "$test_database")"
mkdir -p "$repo_root/tmp"
fixture_root="$(mktemp -d "$repo_root/tmp/migrations.XXXXXX")"
initial_dir="$fixture_root/initial"
pending_dir="$fixture_root/pending"
failing_dir="$fixture_root/failing"
mkdir -p "$initial_dir" "$pending_dir" "$failing_dir"

cleanup() {
  set +e
  stage1_compose exec -T postgres dropdb -U "$postgres_user" --if-exists "$test_database" >/dev/null 2>&1
  rm -rf "$fixture_root"
  set -e
}
trap cleanup EXIT

cp infra/db/migrations/*.sql "$initial_dir/"
cp infra/db/migrations/*.sql "$pending_dir/"
cp infra/db/migrations/*.sql "$failing_dir/"
migration_count="$(find infra/db/migrations -type f -name '*.sql' | wc -l | tr -d ' ')"
printf 'CREATE TABLE stage1.migration_probe (id integer PRIMARY KEY);\n' >"$pending_dir/900_probe.sql"
cp "$pending_dir/900_probe.sql" "$failing_dir/900_probe.sql"
printf 'THIS IS NOT SQL;\n' >"$failing_dir/901_must_fail.sql"
sync
sleep 1
stage1_compose exec -T postgres createdb -U "$postgres_user" "$test_database"

run_migrations() {
  local migration_source="$1"
  docker run --rm --network "${compose_project}_data" \
    -v "$repo_root/infra/db/migrate.sh:/migrate.sh:ro" \
    -v "$migration_source:/test-migrations:ro" \
    -e "DATABASE_URL=$test_database_url" \
    -e "S3_BUCKET=$resolved_s3_bucket" \
    -e MIGRATIONS_DIR=/test-migrations \
    postgis/postgis:17-3.5 /bin/sh /migrate.sh
}

run_migrations "$initial_dir"
first_count="$(stage1_compose exec -T postgres psql -U "$postgres_user" -d "$test_database" -Atc 'SELECT count(*) FROM public.schema_migrations')"
test "$first_count" = "$migration_count"

run_migrations "$initial_dir"
second_count="$(stage1_compose exec -T postgres psql -U "$postgres_user" -d "$test_database" -Atc 'SELECT count(*) FROM public.schema_migrations')"
test "$second_count" = "$first_count"

run_migrations "$pending_dir"
test "$(stage1_compose exec -T postgres psql -U "$postgres_user" -d "$test_database" -Atc 'SELECT count(*) FROM public.schema_migrations')" = "$((migration_count + 1))"

if run_migrations "$failing_dir" >/dev/null 2>&1; then
  echo "failing migration was falsely accepted" >&2
  exit 1
fi
test "$(stage1_compose exec -T postgres psql -U "$postgres_user" -d "$test_database" -Atc "SELECT count(*) FROM public.schema_migrations WHERE migration_id='901_must_fail.sql'")" = "0"

echo "migration tracking tests: PASS"
