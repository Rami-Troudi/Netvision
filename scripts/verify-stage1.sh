#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

full_validation="${FULL_VALIDATION:-0}"
allow_expensive="${ALLOW_EXPENSIVE_VALIDATION:-0}"

# Ultra-fast static checks (always run)
./scripts/check-scope-integrity.sh

if [[ "$full_validation" == "1" ]]; then
  if [[ "$allow_expensive" != "1" ]]; then
    echo "ERROR: FULL_VALIDATION=1 requires ALLOW_EXPENSIVE_VALIDATION=1 for Stage 1." >&2
    exit 2
  else
    echo "=== FULL VALIDATION: Running Stage 1 Full Suite ==="
    pnpm --filter @smart-capex/web lint
    pnpm --filter @smart-capex/web typecheck
    pnpm --filter @smart-capex/web test
    pnpm --filter @smart-capex/web build
    (cd apps/api && uv run ruff check .)
    (cd apps/api && uv run pytest -q tests/unit)
    uv run --project apps/api ruff check apps/raster

    ./scripts/test-scope-integrity.sh
    # Never remove named volumes during validation; preserve the local workspace.
    docker compose down
    docker compose up -d --build --wait
    uv run --project apps/api pytest -q apps/api/tests/integration
    docker build --target test -t smart-capex-raster-test:stage1 apps/raster
    docker run --rm --network smart-capex-stage1_data \
      -e RASTER_BASE_URL=http://raster:8001 \
      smart-capex-raster-test:stage1 \
      uv run --no-sync pytest -q tests/integration
    pnpm --filter @smart-capex/web test:e2e --grep 'diagnostic|disabled diagnostics'
    ./scripts/test-migrations.sh
    ./scripts/test-catalog-uri.sh
    ./scripts/test-catalog-cache.sh
    ./scripts/failure-injection.sh
    ./scripts/test-cold-start.sh
    ./scripts/test-nondefault-config.sh
    ./scripts/performance-baseline.sh
  fi
fi

echo "Stage 1 verification: PASS"
