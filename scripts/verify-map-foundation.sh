#!/usr/bin/env bash
set -euo pipefail

echo "Verifying bounded map foundation"
pnpm --filter @smart-capex/web typecheck
pnpm --filter @smart-capex/web lint
pnpm --filter @smart-capex/web test
uv run --project apps/api ruff check apps/api/smart_capex_api apps/api/tests/unit
