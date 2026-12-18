.PHONY: bootstrap dev dev-stage7 down logs prepare-stage2-data prepare-stage4-data rebuild-stage7 support-bundle observability-status verify verify-fast verify-rebuild verify-launch verify-buildings verify-physical-evidence verify-feature verify-roads verify-map-foundation verify-stage1 verify-stage2 verify-stage3 verify-stage3-live verify-stage4 verify-stage5 verify-full scope-check

bootstrap:
	pnpm install --frozen-lockfile
	docker compose build

dev:
	docker compose up --build

dev-stage7:
	docker compose --profile stage7 -f compose.yaml -f compose.stage7.yaml up --build

down:
	docker compose down

logs:
	docker compose logs --tail=200

prepare-stage2-data:
	./scripts/prepare-stage2-data.sh

prepare-stage4-data:
	./scripts/prepare-stage4-data.sh

rebuild-stage7:
	./scripts/rebuild-stage7.sh

support-bundle:
	./scripts/support-bundle.sh

observability-status:
	@curl -fsS http://127.0.0.1:43173/api/v1/diagnostics/runtime | jq .
	@printf 'Grafana: http://localhost:43000/d/smart-capex-runtime\n'

scope-check:
	./scripts/check-scope-integrity.sh

verify:
	./scripts/verify-fast.sh

verify-fast:
	./scripts/verify-fast.sh

verify-rebuild:
	./scripts/check-rebuild-prerequisites.sh
	python3 scripts/validate_rebuild_manifest.py config/rebuild/stage7-manifest.json
	bash -n scripts/rebuild-stage7.sh scripts/check-rebuild-prerequisites.sh scripts/import-admin-selected.sh
	uv run --project apps/api ruff check scripts/validate_rebuild_manifest.py scripts/acquire_stage7_admin_sources.py scripts/acquire_stage7_gba.py scripts/stage7_gba_contract.py scripts/stage7_overture_buildings_contract.py scripts/stage7_overture_roads_contract.py scripts/ingest_phase3_roads.py scripts/ingest_gba_buildings.py scripts/acquire_stage7_ins2014.py scripts/import_ins_housing.py scripts/publish_population_h3.py scripts/publish_local_morphology.py scripts/write_rebuild_receipt.py scripts/stage7_osm_contract.py scripts/fetch_tunisia_osm_road_evidence.py scripts/parse_tunisia_osm_roads.py scripts/import_osm_roads.py apps/api/tests/unit/test_rebuild_contract.py apps/api/tests/unit/test_ins_housing_import.py apps/api/tests/unit/test_population_h3.py apps/api/tests/unit/test_local_morphology.py apps/api/tests/unit/test_stage7_2_foundation.py apps/api/tests/unit/test_stage7_gba_bundle.py apps/api/tests/unit/test_stage7_overture_bundle.py apps/api/tests/unit/test_stage7_overture_roads_bundle.py
	uv run --project apps/api pytest -q apps/api/tests/unit/test_rebuild_contract.py apps/api/tests/unit/test_ins_housing_import.py apps/api/tests/unit/test_population_h3.py apps/api/tests/unit/test_local_morphology.py apps/api/tests/unit/test_stage7_2_foundation.py apps/api/tests/unit/test_stage7_gba_bundle.py apps/api/tests/unit/test_stage7_overture_bundle.py apps/api/tests/unit/test_stage7_overture_roads_bundle.py
	git diff --check

verify-launch:
	./scripts/verify-launch.sh

verify-buildings:
	./scripts/verify-buildings.sh

verify-physical-evidence:
	./scripts/verify-physical-evidence.sh

verify-roads:
	./scripts/verify-roads.sh

verify-map-foundation:
	./scripts/verify-map-foundation.sh

verify-feature:
	./scripts/verify-feature.sh

verify-stage1:
	./scripts/verify-stage1.sh

verify-stage2:
	./scripts/verify-stage2.sh

verify-stage3:
	./scripts/verify-stage3.sh

verify-stage3-live:
	./scripts/verify-stage3-live.sh

verify-stage4:
	./scripts/verify-stage4.sh

verify-stage5:
	./scripts/verify-stage5.sh

verify-full:
	@if [ "$${FULL_VALIDATION:-0}" != "1" ] || [ "$${ALLOW_EXPENSIVE_VALIDATION:-0}" != "1" ]; then \
		echo "ERROR: full validation requires explicit authorization." >&2; \
		echo "Run: ALLOW_EXPENSIVE_VALIDATION=1 FULL_VALIDATION=1 make verify-full" >&2; \
		exit 2; \
	else \
		ALLOW_EXPENSIVE_VALIDATION=1 FULL_VALIDATION=1 ./scripts/verify-stage4.sh; \
	fi
