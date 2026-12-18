#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

echo "=== Feature verification: launch experience only ==="
echo "Running static checks and launch browser tests without full regression suite..."

pnpm --filter @smart-capex/web typecheck
pnpm --filter @smart-capex/web lint
pnpm --filter @smart-capex/web test
timeout 60s pnpm --filter @smart-capex/web test:e2e -- e2e/launch.spec.ts

echo "Launch verification: PASS"
