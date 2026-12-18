#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

echo "Stage 5 final verification: deterministic checks"
./scripts/verify-fast.sh
pnpm --filter @smart-capex/web build

if [[ "${STAGE5_CI:-0}" == "1" ]]; then
  apps/api/.venv/bin/python scripts/validate_stage5_freeze.py
  echo "Stage 5 browser, local COG, and physical-GPU checks are intentionally outside CI."
else
  apps/api/.venv/bin/python scripts/audit_national_outliers.py
  apps/api/.venv/bin/python scripts/validate_national_network.py
  apps/api/.venv/bin/python scripts/validate_stage5_freeze.py --require-cog
  CI=1 pnpm --filter @smart-capex/web exec playwright test e2e/national-network.spec.ts
fi

echo "Stage 5 final verification: PASS"
