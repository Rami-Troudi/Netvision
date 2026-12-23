#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
# These steps write raster files to MinIO, so the stack must read them from there.
export COMPOSE_PROFILES="${COMPOSE_PROFILES:-minio}" RASTER_LOCAL_STORE="${RASTER_LOCAL_STORE-}"
. "$repo_root/scripts/lib/compose-config.sh"

alternate_bucket="stage1-remediation-bucket"
mkdir -p "$repo_root/tmp"
env_file="$(mktemp "$repo_root/tmp/stage1-compose-env.XXXXXX")"
cat >"$env_file" <<EOF
POSTGRES_USER=stage1_override_user
POSTGRES_PASSWORD=stage1_override_password
POSTGRES_DB=stage1_override_db
S3_ACCESS_KEY=stage1_override_access
S3_SECRET_KEY=stage1_override_secret
S3_BUCKET=$alternate_bucket
EOF
export STAGE1_COMPOSE_ENV_FILE="$env_file"

access_key="$(compose_resolved_value minio MINIO_ROOT_USER)"
secret_key="$(compose_resolved_value minio MINIO_ROOT_PASSWORD)"
resolved_bucket="$(compose_resolved_value fixture-init S3_BUCKET)"
resolved_postgres_user="$(compose_resolved_value postgres POSTGRES_USER)"
resolved_postgres_db="$(compose_resolved_value postgres POSTGRES_DB)"
compose_project="$(compose_resolved_project_name)"

restore_default() {
  set +e
  stage1_compose down >/dev/null 2>&1
  rm -f "$env_file"
  unset STAGE1_COMPOSE_ENV_FILE
  docker compose up -d --wait >/dev/null 2>&1
  set -e
}
trap restore_default EXIT

docker compose down >/dev/null
stage1_compose up -d --build --wait >/dev/null

test "$resolved_bucket" = "$alternate_bucket"
test "$resolved_postgres_user" = "stage1_override_user"
test "$resolved_postgres_db" = "stage1_override_db"

catalog="$(curl -fsS http://localhost:8000/api/v1/catalog)"
printf '%s' "$catalog" | grep -q "s3://${resolved_bucket}/fixtures/stage1-quadrants-v1.tif"
curl -fsS 'http://localhost:43173/tiles/raster/cog/statistics?artifact=stage1-quadrants-cog-v1' \
  | grep -q '"min":10.0'

docker run --rm --network "${compose_project}_data" \
  --entrypoint /bin/sh quay.io/minio/mc:RELEASE.2025-04-16T18-13-26Z -c \
  "mc alias set check http://minio:9000 '$access_key' '$secret_key' >/dev/null && mc anonymous get check/$resolved_bucket" \
  | grep -q 'private'

# This gate owns alternate Compose configuration, not the Phase-2 evidence
# suite. Exercise the real browser pipeline here; verify-stage4 runs the full
# E2E suite after restoring defaults and publishing accepted Phase-2 data.
pnpm --filter @smart-capex/web test:e2e --grep 'renders and queries both real Stage 1 pipelines'
echo "non-default S3 configuration test: PASS"
