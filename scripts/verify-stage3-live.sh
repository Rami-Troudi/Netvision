#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

arcgis_token="${ARCGIS_ACCESS_TOKEN:-}"
if [[ -z "$arcgis_token" ]]; then
  echo "Stage 3 live provider verification: NOT RUN — ARCGIS_ACCESS_TOKEN not supplied"
  exit 0
fi

# Verify OpenFreeMap style is reachable
curl --fail --silent --show-error -o /dev/null "https://tiles.openfreemap.org/styles/liberty"
echo "OpenFreeMap style endpoint reachable: OK"

# Run live provider browser test
RUN_STAGE3_LIVE_E2E=1 pnpm --filter @smart-capex/web test:e2e --grep 'live provider integration'

echo "Stage 3 live provider verification: PASS"
