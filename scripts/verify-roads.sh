#!/usr/bin/env bash
set -euo pipefail

echo "Verifying governed road software contracts only"
uv run --project apps/api ruff check apps/api/smart_capex_api apps/api/tests/unit/test_phase3_roads.py
uv run --project apps/api pytest -q apps/api/tests/unit/test_phase3_roads.py
./scripts/check-scope-integrity.sh
