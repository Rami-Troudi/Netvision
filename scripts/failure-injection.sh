#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
# These steps write raster files to MinIO, so the stack must read them from there.
export COMPOSE_PROFILES="${COMPOSE_PROFILES:-minio}" RASTER_LOCAL_STORE="${RASTER_LOCAL_STORE-}"
. "$repo_root/scripts/lib/compose-config.sh"
postgres_user="$(compose_resolved_value postgres POSTGRES_USER)"
postgres_db="$(compose_resolved_value postgres POSTGRES_DB)"

restore_stack() {
  set +e
  docker compose start postgres redis minio martin raster api >/dev/null 2>&1
  docker compose restart api raster >/dev/null 2>&1
  docker compose up -d --wait api martin raster web >/dev/null 2>&1
  set -e
}
trap restore_stack EXIT

expect_status() {
  local expected="$1" url="$2"
  local actual curl_status
  set +e
  actual="$(curl -sS -o /tmp/stage1-failure-response -w '%{http_code}' "$url")"
  curl_status=$?
  set -e
  if [[ "$expected" = "000" ]]; then
    test "$curl_status" -ne 0 || { echo "expected connection failure from $url" >&2; exit 1; }
  else
    test "$curl_status" -eq 0 || { echo "request mechanism failed for $url" >&2; exit 1; }
  fi
  test "$actual" = "$expected" || {
    echo "expected HTTP $expected from $url, received $actual" >&2
    if [[ -r /tmp/stage1-failure-response ]]; then
      cat /tmp/stage1-failure-response >&2
    fi
    exit 1
  }
}

echo "A Redis unavailable"
curl -fsS http://localhost:8000/api/v1/catalog >/dev/null
docker compose stop redis >/dev/null
catalog="$(curl -fsS http://localhost:8000/api/v1/catalog)"
printf '%s' "$catalog" | grep -q '"cache":"bypass"'
printf '%s' "$catalog" | grep -q 'stage1.synthetic.diagnostic'
docker compose start redis >/dev/null

echo "B PostgreSQL unavailable"
docker compose stop postgres >/dev/null
expect_status 503 http://localhost:8000/health/ready
expect_status 503 http://localhost:8000/api/v1/catalog
docker compose start postgres >/dev/null
docker compose restart api martin >/dev/null
docker compose up -d --wait api martin >/dev/null

echo "C Martin unavailable"
docker compose stop martin >/dev/null
expect_status 000 http://localhost:3000/stage1-synthetic/10/540/399
curl -fsS http://localhost:43173/ >/dev/null
curl -fsS 'http://localhost:43173/tiles/raster/cog/statistics?artifact=stage1-quadrants-cog-v1' >/dev/null
EXPECTED_DEGRADED_SERVICE=vector pnpm --filter @smart-capex/web test:e2e --grep 'Martin unavailable'
docker compose start martin >/dev/null

echo "D TiTiler unavailable"
docker compose stop raster >/dev/null
expect_status 000 http://localhost:8001/health/live
curl -fsS http://localhost:43173/ >/dev/null
test "$(curl -fsS http://localhost:3000/stage1-synthetic/10/540/399 | wc -c | tr -d ' ')" -gt 0
EXPECTED_DEGRADED_SERVICE=raster pnpm --filter @smart-capex/web test:e2e --grep 'raster unavailable'
docker compose start raster >/dev/null
docker compose up -d --wait raster >/dev/null

echo "E Object storage unavailable"
docker compose stop minio >/dev/null
expect_status 503 http://localhost:8001/health/ready
curl -fsS http://localhost:8000/health/ready | grep -q '"postgres":"ok"'
curl -fsS http://localhost:43173/ >/dev/null
test "$(curl -fsS http://localhost:3000/stage1-synthetic/10/540/399 | wc -c | tr -d ' ')" -gt 0
docker compose start minio >/dev/null
docker compose up -d --wait minio raster >/dev/null

echo "F arbitrary external raster source"
expect_status 422 'http://localhost:8001/cog/info?artifact=https%3A%2F%2Fexample.com%2Fa.tif'

echo "G file URL raster source"
expect_status 422 'http://localhost:8001/cog/info?artifact=file%3A%2F%2F%2Fetc%2Fpasswd'

echo "H MapLibre worker failure injection"
pnpm --filter @smart-capex/web test:e2e --grep 'worker failure injection'

echo "I corrupted catalog metadata"
if stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -v ON_ERROR_STOP=1 \
  -c "UPDATE catalog.artifact SET checksum_sha256='corrupt' WHERE id='stage1-quadrants-cog-v1'" >/dev/null 2>&1; then
  echo "database silently accepted an invalid checksum" >&2
  exit 1
fi

echo "All mandatory failure injections passed"
