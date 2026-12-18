#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
bundle_root="${STAGE7_BUNDLE_ROOT:-$repo_root}"
stage2_data_dir="$bundle_root/data/stage2/provisional"

full_validation="${FULL_VALIDATION:-0}"
allow_expensive="${ALLOW_EXPENSIVE_VALIDATION:-0}"

# Ultra-fast static checks (always run)
./scripts/check-scope-integrity.sh

# Static data check: keep the pinned, provisional COD-AB hierarchy separate
# from the newer Stage 7 INS/DGAR reconciliation.
if [[ -d "$stage2_data_dir" ]]; then
  command -v jq >/dev/null 2>&1 || { echo "required command unavailable: jq" >&2; exit 1; }

  verify_provisional_layer() {
    local filename="$1" expected_count="$2" code_property="$3"
    local path="$stage2_data_dir/$filename"
    if ! jq -e --argjson expected_count "$expected_count" --arg code_property "$code_property" '
      .type == "FeatureCollection"
      and (.features | type == "array" and length == $expected_count)
      and all(.features[];
        .type == "Feature"
        and (.geometry | type == "object" and (.type == "Polygon" or .type == "MultiPolygon")
          and (.coordinates | type == "array" and length > 0))
        and (.properties | type == "object" and .adm0_pcode == "TN"
          and (.[ $code_property ] | type == "string" and length > 0)))
      and ([.features[].properties[$code_property]] | length) ==
        ([.features[].properties[$code_property]] | unique | length)
    ' "$path" >/dev/null; then
      echo "invalid provisional Stage 2 GeoJSON contract: $filename" >&2
      return 1
    fi
    echo "Stage 2 provisional GeoJSON: $filename ($expected_count features) PASS"
  }

  verify_provisional_layer governorates.geojson 24 adm2_pcode
  verify_provisional_layer delegations.geojson 264 adm3_pcode
  verify_provisional_layer imadas.geojson 2084 adm4_pcode
fi

if [[ "$full_validation" == "1" ]]; then
  if [[ "$allow_expensive" != "1" ]]; then
    echo "ERROR: FULL_VALIDATION=1 requires ALLOW_EXPENSIVE_VALIDATION=1 for Stage 2." >&2
    exit 2
  else
    echo "=== MANUAL STAGE 2 VALIDATION: validating Stage 2 contracts only ==="
    . "$repo_root/scripts/lib/compose-config.sh"

    postgres_user="$(compose_resolved_value postgres POSTGRES_USER)"
    postgres_db="$(compose_resolved_value postgres POSTGRES_DB)"

    counts="$(stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -At -F, -c \
      "SELECT admin_level,count(*) FROM stage2.admin_unit GROUP BY admin_level ORDER BY admin_level")"
    grep -qx 'delegation,264' <<<"$counts"
    grep -qx 'governorate,24' <<<"$counts"
    grep -qx 'imada,2084' <<<"$counts"

    stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -v ON_ERROR_STOP=1 -Atc \
      "SELECT CASE WHEN count(*)=0 THEN 'valid' ELSE 'invalid' END FROM stage2.admin_unit WHERE NOT ST_IsValid(geom) OR ST_IsEmpty(geom)" | grep -qx valid
    stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -v ON_ERROR_STOP=1 -Atc \
      "SELECT count(*) FROM stage2.admin_unit c LEFT JOIN stage2.admin_unit p ON p.code=c.parent_code WHERE c.parent_code IS NOT NULL AND p.code IS NULL" | grep -qx 0
    stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -v ON_ERROR_STOP=1 -Atc \
      "SELECT count(*) FROM stage2.admin_unit WHERE admin_level IN ('delegation','imada') AND parent_code IS NOT NULL" | grep -qx 2348
    stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -v ON_ERROR_STOP=1 -Atc \
      "SELECT count(*) FROM stage2.admin_unit c JOIN stage2.admin_unit p ON p.code=c.parent_code WHERE c.admin_level='delegation' AND p.admin_level='governorate'" | grep -qx 264
    stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -v ON_ERROR_STOP=1 -Atc \
      "SELECT count(*) FROM stage2.admin_unit c JOIN stage2.admin_unit p ON p.code=c.parent_code WHERE c.admin_level='imada' AND p.admin_level='delegation'" | grep -qx 2084
    stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -v ON_ERROR_STOP=1 -Atc \
      "SELECT count(*) FROM stage2.admin_unit c LEFT JOIN stage2.admin_unit p ON p.code=c.parent_code WHERE (c.admin_level='governorate' AND c.parent_code IS NOT NULL) OR (c.admin_level='delegation' AND (c.parent_code IS NULL OR p.admin_level IS DISTINCT FROM 'governorate')) OR (c.admin_level='imada' AND (c.parent_code IS NULL OR p.admin_level IS DISTINCT FROM 'delegation'))" | grep -qx 0
    stage1_compose exec -T postgres psql -U "$postgres_user" -d "$postgres_db" -Atc \
      "SELECT indexname FROM pg_indexes WHERE schemaname='stage2'" | grep -qx admin_unit_geom_gix

    uv run --project apps/api pytest -q apps/api/tests/integration/test_admin_units.py
    pnpm --filter @smart-capex/web test:e2e --grep 'administrative|admin'
  fi
fi

echo "Stage 2 verification: PASS"
