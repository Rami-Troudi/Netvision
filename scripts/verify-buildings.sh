#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

echo "=== Feature verification: Phase 3A Buildings Evidence ==="
echo "Running fast targeted unit and contract checks (< 1 minute total)..."

# 1. Web TypeScript & Lint
echo "1/4. Checking web type safety and lint..."
pnpm --filter @smart-capex/web typecheck
pnpm --filter @smart-capex/web lint

# 2. Web Unit Tests for Inspector authority and Overlay Registry
echo "2/4. Running web unit tests..."
pnpm --filter @smart-capex/web exec vitest run \
  src/components/Inspector.test.tsx \
  src/overlay/registry.test.ts

# 3. Python API Unit Tests for Building Evidence & Ingestion
echo "3/4. Running API unit tests (provenance, publication, projection)..."
uv run --with pyarrow --with shapely --with pillow --project apps/api pytest -q \
  apps/api/tests/unit/test_building_evidence.py \
  apps/api/tests/unit/test_phase3_ingestion.py \
  apps/api/tests/unit/test_phase3_visual_qa.py

# 4. Scope and schema integrity
echo "4/4. Checking scope integrity..."
./scripts/check-scope-integrity.sh

echo "Phase 3A Buildings verification: PASS"
