#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

echo "Fast development verification: scope, frontend static checks, and lightweight units"
./scripts/check-scope-integrity.sh
git diff --check
pnpm --filter @smart-capex/web typecheck
pnpm --filter @smart-capex/web lint
pnpm --filter @smart-capex/web test
uv run --project apps/api ruff check apps/api/smart_capex_api apps/api/tests/unit
uv run --project apps/api pytest -q apps/api/tests/unit
python3 scripts/validate_foundation_reports.py
echo "Fast development verification: PASS"
