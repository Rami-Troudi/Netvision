#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

echo "=== Bounded Phase 3 physical-evidence verification ==="
echo "No Docker, data acquisition, full E2E suite, or long legacy validation is run."

python3 -m json.tool analysis/phase3/phase3_source_manifest.json >/dev/null
python3 -m json.tool analysis/phase3/phase3_road_source_manifest.json >/dev/null
python3 -m json.tool analysis/phase3/road_source_sanity.json >/dev/null
python3 -m py_compile scripts/acquire_phase3_roads.py scripts/ingest_phase3_buildings.py scripts/ingest_phase3_roads.py scripts/phase3_road_source_gate.py
uv run --project apps/api python scripts/phase3_road_source_gate.py

uv run --project apps/api pytest -q \
  apps/api/tests/unit/test_building_evidence.py \
  apps/api/tests/unit/test_phase3_ingestion.py \
  apps/api/tests/unit/test_phase3_roads.py \
  apps/api/tests/unit/test_road_acquisition.py

grep -Fq "stage4.road_publication" infra/db/migrations/013_stage4_roads.sql
grep -Fq "roads-major-v1" infra/martin/config.yaml
grep -Fq "roads-regional-v1" infra/martin/config.yaml
grep -Fq "roads-detail-v1" infra/martin/config.yaml
grep -Fq "/api/v1/evidence/roads" apps/api/smart_capex_api/main.py
grep -Fq "evidence_role=\"contextual\"" apps/api/smart_capex_api/main.py
grep -Fq "DEFERRED_PENDING_EXTERNAL_ARTIFACT" analysis/phase3/road_source_sanity.json

git diff --check
echo "Bounded physical-evidence verification: PASS"
