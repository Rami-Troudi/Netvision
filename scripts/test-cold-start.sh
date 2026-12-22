#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
# These steps write raster files to MinIO, so the stack must read them from there.
export COMPOSE_PROFILES="${COMPOSE_PROFILES:-minio}" RASTER_LOCAL_STORE="${RASTER_LOCAL_STORE-}"

restore_default() {
  set +e
  docker compose up -d --wait >/dev/null 2>&1
  set -e
}
trap restore_default EXIT

echo "cold start A: Martin absent before web startup"
docker compose down >/dev/null
docker compose up -d --wait postgres migrate redis minio minio-init fixture-init api raster web >/dev/null
curl -fsS http://localhost:43173/ >/dev/null
curl -fsS 'http://localhost:43173/tiles/raster/cog/statistics?artifact=stage1-quadrants-cog-v1' >/dev/null
test "$(curl -sS -o /dev/null -w '%{http_code}' http://localhost:43173/tiles/vector/stage1-synthetic/10/540/399)" = "502"

echo "cold start B/D: raster and object storage absent before web startup"
docker compose down >/dev/null
docker compose up -d --wait postgres migrate redis api martin web >/dev/null
curl -fsS http://localhost:43173/ >/dev/null
curl -fsS http://localhost:8000/health/ready >/dev/null
test "$(curl -fsS http://localhost:3000/stage1-synthetic/10/540/399 | wc -c | tr -d ' ')" -gt 0
test "$(curl -sS -o /dev/null -w '%{http_code}' 'http://localhost:43173/tiles/raster/health/live')" = "502"

echo "cold start C: Redis absent before API/web startup"
docker compose down >/dev/null
docker compose up -d --wait postgres migrate api martin web >/dev/null
ready="$(curl -fsS http://localhost:8000/health/ready)"
printf '%s' "$ready" | grep -q '"status":"degraded"'
printf '%s' "$ready" | grep -q '"redis":"degraded-optional"'
catalog="$(curl -fsS http://localhost:8000/api/v1/catalog)"
printf '%s' "$catalog" | grep -q 'stage1.synthetic.diagnostic'
printf '%s' "$catalog" | grep -q '"cache":"bypass"'
curl -fsS http://localhost:43173/ >/dev/null

docker compose start redis >/dev/null
docker compose up -d --wait redis >/dev/null
first="$(curl -fsS http://localhost:8000/api/v1/catalog)"
second="$(curl -fsS http://localhost:8000/api/v1/catalog)"
printf '%s' "$first" | grep -Eq '"cache":"(miss|hit)"'
printf '%s' "$second" | grep -q '"cache":"hit"'

echo "cold-start degradation tests: PASS"
