#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

if [[ "${ALLOW_EXPENSIVE_VALIDATION:-0}" != "1" || "${FULL_VALIDATION:-0}" != "1" ]]; then
  echo "ERROR: Stage 4 full validation requires both ALLOW_EXPENSIVE_VALIDATION=1 and FULL_VALIDATION=1." >&2
  echo "Run explicitly: ALLOW_EXPENSIVE_VALIDATION=1 FULL_VALIDATION=1 make verify-full" >&2
  exit 2
fi

echo "=== MANUAL STAGE 4 VALIDATION: validating Stage 4 contracts only ==="

# Prerequisite check: Stage 4 data must be prepared explicitly beforehand.
# Normal validation must NOT silently acquire or rebuild datasets.
if [[ ! -d "$repo_root/data/stage4/phase2/final" ]] || [[ ! -f "$repo_root/data/stage4/phase2/final/stage4-ghsl-builts-2025-v1.tif" ]]; then
  echo "ERROR: Required Stage 4 data is not prepared. Run explicit prerequisite action: ./scripts/prepare-stage4-data.sh" >&2
  exit 1
fi

# The clean Stage 1/2/3 baseline intentionally runs before Phase-2 evidence
# publication. Re-run its latency/cache checks now that the complete Stage 4
# evidence set is available.
INCLUDE_STAGE4_EVIDENCE=1 ./scripts/performance-baseline.sh

# Exercise the temporary, self-cleaning PostGIS -> Martin -> API operational
# path without introducing production or persistent synthetic site data. The
# Compose database is intentionally not published on the host; target its
# current bridge address instead of relying on a stale localhost:5432 default.
. "$repo_root/scripts/lib/compose-config.sh"
postgres_user="$(compose_resolved_value postgres POSTGRES_USER)"
postgres_password="$(compose_resolved_value postgres POSTGRES_PASSWORD)"
postgres_db="$(compose_resolved_value postgres POSTGRES_DB)"
postgres_container="$(stage1_compose ps -q postgres)"
postgres_ip="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$postgres_container")"
test -n "$postgres_ip"
RUN_OPERATIONAL_INTEGRATION=1 \
DATABASE_URL="postgresql://${postgres_user}:${postgres_password}@${postgres_ip}:5432/${postgres_db}" \
API_BASE_URL="http://localhost:8000" \
MARTIN_BASE_URL="http://localhost:3000" \
uv run --project apps/api pytest -q \
  apps/api/tests/integration/test_operational_sites.py

# Stage 4 adds the complete Plan/evidence/deck.gl browser suite beyond the
# targeted Stage 3 satellite regressions.
pnpm --filter @smart-capex/web test:e2e

echo "Stage 4 verification: PASS"
