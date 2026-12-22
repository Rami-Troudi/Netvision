#!/usr/bin/env bash
set -Eeuo pipefail

# Rebuild the public Stage 7 data contract from a clean checkout. Large inputs
# and generated products stay in ignored directories; upstream scripts remain
# checksum-gated and safe to rerun. Docker volumes are never removed.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
# These steps write raster files to MinIO, so the stack must read them from there.
export COMPOSE_PROFILES="${COMPOSE_PROFILES:-minio}" RASTER_LOCAL_STORE="${RASTER_LOCAL_STORE-}"
PROFILE="${STAGE7_PROFILE:-public}"
BUNDLE_ROOT="${STAGE7_BUNDLE_ROOT:-$ROOT_DIR}"
DRY_RUN=0
STRICT="${STAGE7_STRICT:-0}"
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --strict) STRICT=1 ;;
    --help|-h) sed -n '1,18p' "$0"; exit 0 ;;
    *) echo "rebuild-stage7: unknown option: $arg" >&2; exit 2 ;;
  esac
done

COMPOSE=(docker compose --profile stage7 -f compose.yaml -f compose.stage7.yaml)
export COMPOSE_FILE="$ROOT_DIR/compose.yaml:$ROOT_DIR/compose.stage7.yaml"

log() { printf 'rebuild-stage7: %s\n' "$*"; }
fail() { printf 'rebuild-stage7: ERROR: %s\n' "$*" >&2; exit 1; }
[[ "$PROFILE" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] || fail "STAGE7_PROFILE must be a lowercase slug (letters, digits, hyphens)"
[[ -d "$BUNDLE_ROOT" ]] || fail "STAGE7_BUNDLE_ROOT must name an existing bundle directory"
BUNDLE_ROOT="$(cd "$BUNDLE_ROOT" && pwd -P)"
export STAGE7_PROFILE="$PROFILE"
export STAGE7_BUNDLE_ROOT="$BUNDLE_ROOT"
if [[ "$PROFILE" == "public" ]]; then
  export COMPOSE_PROJECT_NAME="smart-capex-stage7"
else
  export COMPOSE_PROJECT_NAME="smart-capex-stage7-$PROFILE"
fi
run() {
  if (( DRY_RUN )); then
    printf '+ %q' "$1"; shift; printf ' %q' "$@"; printf '\n'
  else
    "$@"
  fi
}
runner() {
  run "${COMPOSE[@]}" run --rm stage7-runner uv run --project /app --no-sync python "$@"
}
runner_with() {
  local requirement="$1"; shift
  run "${COMPOSE[@]}" run --rm stage7-runner uv run --project /app --with "$requirement" python "$@"
}

if (( DRY_RUN )); then
  ./scripts/check-rebuild-prerequisites.sh
  python3 scripts/validate_rebuild_manifest.py config/rebuild/stage7-manifest.json
else
  run ./scripts/check-rebuild-prerequisites.sh
  run python3 scripts/validate_rebuild_manifest.py config/rebuild/stage7-manifest.json
fi

OSM_SOURCE_CONTRACT="analysis/reference/tunisia_road_semantic_sources.json"
OSM_BUNDLE_CONTRACT="$BUNDLE_ROOT/data/stage4/phase3/osm_source_contract.json"
if [[ -f "$OSM_BUNDLE_CONTRACT" ]]; then
  OSM_SOURCE_CONTRACT="data/stage4/phase3/osm_source_contract.json"
  OSM_CONTRACT_HOST_PATH="$OSM_BUNDLE_CONTRACT"
else
  OSM_CONTRACT_HOST_PATH="$ROOT_DIR/$OSM_SOURCE_CONTRACT"
fi
OSM_PBF_NAME="$(jq -er '.osm_pbf.filename | strings' "$OSM_CONTRACT_HOST_PATH")"
OSM_PBF_SHA256="$(jq -er '.osm_pbf.sha256 | strings' "$OSM_CONTRACT_HOST_PATH")"
[[ "$OSM_PBF_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*\.osm\.pbf$ ]] \
  || fail "OSM source contract contains an unsafe PBF filename"
[[ "$OSM_PBF_SHA256" =~ ^[0-9a-f]{64}$ ]] \
  || fail "OSM source contract contains an invalid SHA-256"
python3 scripts/stage7_osm_contract.py "$OSM_CONTRACT_HOST_PATH"
OSM_PBF_PATH="data/stage4/phase3/$OSM_PBF_NAME"
OSM_ACQUISITION_MANIFEST="data/stage4/phase3/osm_acquisition_manifest.json"
GBA_SOURCE_MANIFEST="config/rebuild/gba-footprint-manifest.json"
GBA_BUNDLE_MANIFEST="$BUNDLE_ROOT/data/stage4/phase3/gba-footprint-manifest.json"
if [[ -f "$GBA_BUNDLE_MANIFEST" ]]; then
  GBA_SOURCE_MANIFEST="data/stage4/phase3/gba-footprint-manifest.json"
  GBA_MANIFEST_HOST_PATH="$GBA_BUNDLE_MANIFEST"
else
  GBA_MANIFEST_HOST_PATH="$ROOT_DIR/$GBA_SOURCE_MANIFEST"
fi
python3 scripts/stage7_gba_contract.py "$GBA_MANIFEST_HOST_PATH"
GBA_ACQUISITION_MANIFEST="external/phase7/gba/footprint_acquisition_manifest.json"

OVERTURE_BUILDINGS_MANIFEST="analysis/phase3/phase3_source_manifest.json"
OVERTURE_BUILDINGS_BUNDLE_MANIFEST="$BUNDLE_ROOT/data/stage4/phase3/overture-buildings-source-manifest.json"
if [[ -f "$OVERTURE_BUILDINGS_BUNDLE_MANIFEST" ]]; then
  OVERTURE_BUILDINGS_MANIFEST="data/stage4/phase3/overture-buildings-source-manifest.json"
  OVERTURE_BUILDINGS_MANIFEST_HOST_PATH="$OVERTURE_BUILDINGS_BUNDLE_MANIFEST"
else
  OVERTURE_BUILDINGS_MANIFEST_HOST_PATH="$ROOT_DIR/$OVERTURE_BUILDINGS_MANIFEST"
fi
python3 scripts/stage7_overture_buildings_contract.py "$OVERTURE_BUILDINGS_MANIFEST_HOST_PATH"
OVERTURE_BUILDINGS_SOURCE="$(jq -er '[.sources[] | select(.role == "candidate" and .theme == "buildings")][0]' "$OVERTURE_BUILDINGS_MANIFEST_HOST_PATH")"
OVERTURE_BUILDINGS_RELEASE="$(jq -er '.release | strings' <<<"$OVERTURE_BUILDINGS_SOURCE")"
OVERTURE_BUILDINGS_ARTIFACT="$(jq -er '.artifact.path | strings' <<<"$OVERTURE_BUILDINGS_SOURCE")"
OVERTURE_BUILDINGS_SHA256="$(jq -er '.artifact.sha256 | strings' <<<"$OVERTURE_BUILDINGS_SOURCE")"

OVERTURE_ROADS_MANIFEST="analysis/phase3/phase3_road_source_manifest.json"
OVERTURE_ROADS_BUNDLE_MANIFEST="$BUNDLE_ROOT/data/stage4/phase3/overture-roads-source-manifest.json"
if [[ -f "$OVERTURE_ROADS_BUNDLE_MANIFEST" ]]; then
  OVERTURE_ROADS_MANIFEST="data/stage4/phase3/overture-roads-source-manifest.json"
  OVERTURE_ROADS_MANIFEST_HOST_PATH="$OVERTURE_ROADS_BUNDLE_MANIFEST"
else
  OVERTURE_ROADS_MANIFEST_HOST_PATH="$ROOT_DIR/$OVERTURE_ROADS_MANIFEST"
fi
python3 scripts/stage7_overture_roads_contract.py "$OVERTURE_ROADS_MANIFEST_HOST_PATH"
OVERTURE_ROADS_SOURCE="$(jq -er '[.sources[] | select(.role == "candidate" and .theme == "transportation")][0]' "$OVERTURE_ROADS_MANIFEST_HOST_PATH")"
OVERTURE_ROADS_RELEASE="$(jq -er '.release | strings' <<<"$OVERTURE_ROADS_SOURCE")"
OVERTURE_ROADS_ARTIFACT="$(jq -er '.artifact.path | strings' <<<"$OVERTURE_ROADS_SOURCE")"
OVERTURE_ROADS_SHA256="$(jq -er '.artifact.sha256 | strings' <<<"$OVERTURE_ROADS_SOURCE")"
OVERTURE_ROADS_BYTES="$(jq -er '.artifact.bytes | numbers' <<<"$OVERTURE_ROADS_SOURCE")"

if [[ ! -d "$BUNDLE_ROOT/data/stage2/provisional" ]]; then
  fail "provisional Stage 2 boundaries are required by the Stage 7 reconciliation"
fi
log "validating provisional Stage 2 administrative boundaries"
./scripts/verify-stage2.sh

if (( ! DRY_RUN )); then
  mkdir -p "$BUNDLE_ROOT/external/phase7/admin/ministry" "$BUNDLE_ROOT/external/phase7/ins2014" \
    "$BUNDLE_ROOT/external/phase7/gba" "$BUNDLE_ROOT/data/stage4/phase2/raw" \
    "$BUNDLE_ROOT/data/stage4/phase2/work" "$BUNDLE_ROOT/data/stage4/phase2/final" \
    "$BUNDLE_ROOT/data/stage4/phase3" "$BUNDLE_ROOT/external/phase3"
  if [[ ! -f .env ]]; then
    cp .env.example .env
    log "created .env from .env.example; no credentials were added"
  fi
fi

log "building the pinned API, raster, web, and Stage 7 runner images"
run "${COMPOSE[@]}" build api raster web stage7-runner

if [[ "${STAGE7_SKIP_ACQUISITION:-0}" != "1" ]]; then
  log "acquiring pinned public inputs (existing verified files are reused)"
  runner data/stage4/phase2/scripts/download_ins_rgph2024.py
  runner scripts/acquire_ins_rgph2024_enrichment.py --continue-on-error
  runner scripts/acquire_stage7_admin_sources.py
  runner scripts/fetch_tunisia_osm_road_evidence.py --contract "$OSM_SOURCE_CONTRACT"
  runner scripts/acquire_stage7_ins2014.py
  runner scripts/acquire_stage7_gba.py --manifest "$GBA_SOURCE_MANIFEST"
  runner_with overturemaps==1.0.1 scripts/acquire_phase3_roads.py \
    --output-dir "$OVERTURE_ROADS_ARTIFACT" \
    --release "$OVERTURE_ROADS_RELEASE" \
    --expected-checksum "$OVERTURE_ROADS_SHA256" \
    --expected-bytes "$OVERTURE_ROADS_BYTES" \
    --max-cells 0
  if (( DRY_RUN == 0 )); then
    runner scripts/stage7_overture_roads_contract.py \
      "$OVERTURE_ROADS_MANIFEST" --root /workspace --verify-artifact
  fi
  if [[ ! -f "$BUNDLE_ROOT/$OVERTURE_BUILDINGS_ARTIFACT" ]]; then
    run "${COMPOSE[@]}" run --rm stage7-runner uvx --from overturemaps==1.0.1 overturemaps download \
      --bbox=7.4,30.1,11.7,37.6 -f geoparquet -t building -r "$OVERTURE_BUILDINGS_RELEASE" \
      -o "/workspace/$OVERTURE_BUILDINGS_ARTIFACT"
  fi
  if (( DRY_RUN == 0 )); then
    python3 scripts/stage7_overture_buildings_contract.py \
      "$OVERTURE_BUILDINGS_MANIFEST_HOST_PATH" --root "$BUNDLE_ROOT" --verify-artifact
  fi
else
  log "reusing local acquisitions by request"
  runner scripts/fetch_tunisia_osm_road_evidence.py \
    --contract "$OSM_SOURCE_CONTRACT" --verify-only
  runner scripts/acquire_stage7_gba.py \
    --manifest "$GBA_SOURCE_MANIFEST" --verify-only
  if (( DRY_RUN == 0 )); then
    runner scripts/stage7_overture_roads_contract.py \
      "$OVERTURE_ROADS_MANIFEST" --root /workspace --verify-artifact
  fi
  if (( DRY_RUN == 0 )); then
    python3 scripts/stage7_overture_buildings_contract.py \
      "$OVERTURE_BUILDINGS_MANIFEST_HOST_PATH" --root "$BUNDLE_ROOT" --verify-artifact
  fi
fi

log "normalizing INS data and reconciling the current administrative reference"
runner data/stage4/phase2/scripts/parse_ins_rgph2024.py
runner scripts/reconcile_stage7_admin.py \
  --population-workbook data/stage4/phase2/raw/ins/Population_Secteur_Age_Sexe_Dynamique.xlsx \
  --old-dir data/stage2/provisional \
  --ministry-dir external/phase7/admin/ministry \
  --osm-pbf "$OSM_PBF_PATH" \
  --out-dir external/phase7/admin
runner scripts/refresh_stage7_ins_reconciliation.py

log "starting pinned infrastructure and publishing the current admin revision"
run "${COMPOSE[@]}" up -d postgres redis minio
run "${COMPOSE[@]}" run --rm migrate
run "${COMPOSE[@]}" run --rm minio-init
run "${COMPOSE[@]}" run --rm admin-init
run "${COMPOSE[@]}" run --rm fixture-init
run "${COMPOSE[@]}" up -d raster martin api web otel-collector prometheus loki tempo grafana

log "importing the reconciled INS payload and official housing enrichment"
runner /workspace/smart_capex_api/import_ins.py --dir external/phase7/admin/parsed
runner scripts/import_ins_housing.py --source-dir external/phase7/ins

log "preparing and publishing Stage 4 raster evidence"
if (( DRY_RUN )); then
  log "would run scripts/prepare-stage4-data.sh"
else
  ./scripts/prepare-stage4-data.sh
fi

log "re-importing the reconciled INS payload after Stage 4 preparation"
runner /workspace/smart_capex_api/import_ins.py --dir external/phase7/admin/parsed
runner scripts/import_ins_housing.py --source-dir external/phase7/ins

log "building the governed population-dot publication from the acquired GHS-POP COG"
population_source="data/stage4/phase2/final/stage4-ghsl-pop-2025-v1.tif"
population_boundary="data/stage4/phase2/work/tunisia-processing-boundary.geojson"
population_dots="data/stage4/phase2/work/ghsl_population_dots.csv.gz"
population_manifest="data/stage4/phase2/work/ghsl_population_dots.csv.manifest.json"
if (( DRY_RUN )); then
  run runner scripts/generate_population_dots.py --source "$population_source" --output "$population_dots" \
    --source-revision "R2023A-2025" --boundary "$population_boundary"
else
  [[ -f "$population_source" ]] || fail "GHS-POP COG is required to rebuild the governed population publication"
  [[ -f "$population_boundary" ]] || fail "processing boundary is required before population-dot generation"
  if [[ ! -s "$population_dots" || ! -s "$population_manifest" ]]; then
    runner scripts/generate_population_dots.py \
      --source "$population_source" \
      --output "$population_dots" \
      --source-revision "R2023A-2025" \
      --boundary "$population_boundary"
  else
    log "reusing existing generated population dots and manifest"
  fi
  runner scripts/ingest_population_dots.py \
    --source "$population_dots" \
    --manifest "$population_manifest" \
    --source-raster "$population_source" \
    --boundary "$population_boundary"
  runner scripts/publish_population_h3.py \
    --manifest external/phase7/derived/population_h3_manifest.json \
    --resolution "${POPULATION_H3_RESOLUTION:-7}"
fi

log "publishing public building and road foundations"
runner scripts/ingest_gba_buildings.py \
  --db-url "${DATABASE_URL:-postgresql://smart_capex:stage1_local_only@postgres:5432/smart_capex}" \
  --acquisition-manifest "$GBA_ACQUISITION_MANIFEST" \
  --source-root external/phase7/gba
runner scripts/ingest_phase3_buildings.py \
  --source "$OVERTURE_BUILDINGS_ARTIFACT" \
  --manifest "$OVERTURE_BUILDINGS_MANIFEST" \
  --release "$OVERTURE_BUILDINGS_RELEASE" \
  --expected-checksum "$OVERTURE_BUILDINGS_SHA256" \
  --boundary data/stage4/phase2/work/tunisia-processing-boundary.geojson
runner scripts/parse_tunisia_osm_roads.py \
  --output data/stage4/phase3/osm_tunisia_parsed_refs_v2.json \
  --acquisition-manifest "$OSM_ACQUISITION_MANIFEST"
runner scripts/import_osm_roads.py \
  --pbf "$OSM_PBF_PATH" \
  --acquisition-manifest "$OSM_ACQUISITION_MANIFEST"
runner scripts/ingest_phase3_roads.py \
  --source "$OVERTURE_ROADS_ARTIFACT" \
  --manifest "$OVERTURE_ROADS_MANIFEST" \
  --release "$OVERTURE_ROADS_RELEASE" \
  --expected-checksum "$OVERTURE_ROADS_SHA256" \
  --expected-bytes "$OVERTURE_ROADS_BYTES" \
  --osm-pbf "$OSM_PBF_PATH"

log "publishing the INS-constrained population independently of terrain availability"
runner_with boto3 scripts/publish_stage7_ins_constrained_population.py --publish

if [[ -f "$BUNDLE_ROOT/data/stage4/phase2/final/stage4-copdem-glo30-v1.tif" ]]; then
  dem_sha="$(sha256sum "$BUNDLE_ROOT/data/stage4/phase2/final/stage4-copdem-glo30-v1.tif" | awk '{print $1}')"
  runner scripts/derive_terrain_products.py \
    --source data/stage4/phase2/final/stage4-copdem-glo30-v1.tif \
    --output-dir external/phase7/terrain \
    --expected-sha256 "$dem_sha"
elif [[ "$STRICT" == "1" ]]; then
  fail "Copernicus DEM is required in strict mode; rerun scripts/prepare-stage4-data.sh or provide a verified existing COG"
else
  log "Copernicus DEM is deferred; terrain metrics remain unavailable"
fi

runner scripts/publish_stage7_raster_zonal_metrics.py

if [[ -f "$BUNDLE_ROOT/external/phase7/gba/height_tif.geojson" ]]; then
  log "resuming the bounded Global Building Atlas height pipeline"
  runner scripts/import_gba_height_pipeline.py \
    --index external/phase7/gba/height_tif.geojson \
    --max-tiles "${GBA_HEIGHT_MAX_TILES:-8}" \
    --max-bytes "${GBA_HEIGHT_MAX_BYTES:-2000000000}"
elif [[ "$STRICT" == "1" ]]; then
  fail "GBA height index is required in strict mode; provide external/phase7/gba/height_tif.geojson"
else
  log "GBA height index is deferred; building heights remain unavailable"
fi

log "publishing Stage 7 derived metrics in dependency order"
runner scripts/publish_stage7_derived_metrics.py
runner scripts/publish_stage7_ins2014_growth.py
runner scripts/publish_stage7_morphology_metrics.py
runner scripts/publish_local_morphology.py
runner scripts/publish_stage7_road_metrics.py

if [[ -n "${SMART_CAPEX_ORANGE_DATA_DIR:-}" ]]; then
  log "SMART_CAPEX_ORANGE_DATA_DIR is set, but the confidential Orange importer is not part of this repository; skipping"
else
  log "Orange input not provided; public rebuild remains complete and private capability is unavailable"
fi

if (( DRY_RUN == 0 )); then
  log "refreshing API materialization and checking readiness"
  curl -fsS -X POST http://127.0.0.1:8000/api/v1/bootstrap/start >/dev/null
  state=""
  for _ in $(seq 1 1800); do
    state="$(curl -fsS http://127.0.0.1:8000/api/v1/bootstrap/status | python3 -c 'import json,sys; print(json.load(sys.stdin).get("state"))')"
    [[ "$state" == READY ]] && break
    [[ "$state" == FAILED ]] && { curl -fsS http://127.0.0.1:8000/api/v1/bootstrap/status >&2 || true; fail "API materialization failed"; }
    sleep 1
  done
  [[ "$state" == READY ]] || fail "timed out waiting for API materialization"
  curl -fsS http://127.0.0.1:8000/health/ready >/dev/null
  curl -fsS http://127.0.0.1:8000/api/v1/evidence/territorial/metrics/catalog >/dev/null
  orange_flag=()
  strict_flag=()
  [[ -n "${SMART_CAPEX_ORANGE_DATA_DIR:-}" ]] && orange_flag=(--orange-provided)
  [[ "$STRICT" == "1" ]] && strict_flag=(--strict)
  run python3 scripts/write_rebuild_receipt.py --root "$ROOT_DIR" --data-root "$BUNDLE_ROOT" \
    --output "$BUNDLE_ROOT/external/phase7/rebuild-receipt.json" --profile "$PROFILE" \
    "${strict_flag[@]}" "${orange_flag[@]}"
  log "Stage 7 rebuild complete"
else
  log "dry-run complete"
fi
