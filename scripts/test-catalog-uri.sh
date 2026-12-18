#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
. "$repo_root/scripts/lib/compose-config.sh"
postgres_user="$(compose_resolved_value postgres POSTGRES_USER)"
postgres_db="$(compose_resolved_value postgres POSTGRES_DB)"
artifact="stage1-quadrants-cog-v1"
vector_artifact="stage1-synthetic-vector-v1"
valid_uri="s3://configured-stage1-bucket/fixtures/probe.tif"

original_uri="$(stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -Atc \
  "SELECT uri FROM catalog.artifact WHERE id='$artifact'")"
restore_uri() {
  set +e
  stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" \
    -v original_uri="$original_uri" -v artifact="$artifact" \
    >/dev/null 2>&1 <<'SQL'
UPDATE catalog.artifact SET uri=:'original_uri' WHERE id=:'artifact';
SQL
  set -e
}
trap restore_uri EXIT

stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -v ON_ERROR_STOP=1 \
  -c "UPDATE catalog.artifact SET uri='$valid_uri' WHERE id='$artifact'" >/dev/null

for invalid in \
  'http://bucket/fixture.tif' \
  'https://bucket/fixture.tif' \
  'file:///tmp/fixture.tif' \
  's3:///fixture.tif' \
  's3://bucket/' \
  's3://bucket/../secret.tif' \
  's3://bucket/path/./fixture.tif'; do
  if stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -v ON_ERROR_STOP=1 \
    -c "UPDATE catalog.artifact SET uri='$invalid' WHERE id='$artifact'" >/dev/null 2>&1; then
    echo "catalog accepted invalid artifact URI: $invalid" >&2
    exit 1
  fi
done

if stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -v ON_ERROR_STOP=1 \
  -c "UPDATE catalog.artifact SET uri='https://example.com/vector' WHERE id='$vector_artifact'" >/dev/null 2>&1; then
  echo "catalog accepted an external URI for a PostGIS vector artifact" >&2
  exit 1
fi

echo "catalog URI validation tests: PASS"
