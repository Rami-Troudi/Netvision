#!/usr/bin/env bash
set -Eeuo pipefail

# Reconstruct the accepted Stage 4 Phase 2 local data state. Large source and
# derived files remain outside Git under data/stage4/phase2/{raw,work,final}.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
requested_bundle_root="${STAGE7_BUNDLE_ROOT:-}"
requested_profile="${STAGE7_PROFILE:-}"
# Compose reads .env automatically, but this script also needs the provider
# credentials in its own environment so it can pass them to the raster worker.
if [[ -f "$ROOT_DIR/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
  set +a
fi
# These steps write raster files to MinIO, so the stack must read them from there.
export COMPOSE_PROFILES="${COMPOSE_PROFILES:-minio}" RASTER_LOCAL_STORE=
BUNDLE_ROOT="${requested_bundle_root:-${STAGE7_BUNDLE_ROOT:-$ROOT_DIR}}"
PROFILE="${requested_profile:-${STAGE7_PROFILE:-public}}"
[[ "$PROFILE" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] || { echo "prepare-stage4-data: invalid STAGE7_PROFILE slug" >&2; exit 2; }
[[ -d "$BUNDLE_ROOT" ]] || { echo "prepare-stage4-data: STAGE7_BUNDLE_ROOT must be an existing directory" >&2; exit 2; }
BUNDLE_ROOT="$(cd "$BUNDLE_ROOT" && pwd -P)"
export STAGE7_PROFILE="$PROFILE" STAGE7_BUNDLE_ROOT="$BUNDLE_ROOT"
# A host stack that embeds this checkout (the unified Web AI compose) sets
# SMART_CAPEX_HOST_COMPOSE=1 with its own COMPOSE_FILE/COMPOSE_PROJECT_NAME and
# MAP_API_URL; otherwise this checkout's Stage 7 Compose project is used.
if [[ "${SMART_CAPEX_HOST_COMPOSE:-0}" != "1" ]]; then
  if [[ "$PROFILE" == "public" ]]; then
    export COMPOSE_PROJECT_NAME="smart-capex-stage7"
  else
    export COMPOSE_PROJECT_NAME="smart-capex-stage7-$PROFILE"
  fi
  export COMPOSE_FILE="$ROOT_DIR/compose.yaml:$ROOT_DIR/compose.stage7.yaml"
fi
PHASE2_DIR="$BUNDLE_ROOT/data/stage4/phase2"
API_URL="${MAP_API_URL:-http://127.0.0.1:8000}"
RASTER_URL="${MAP_RASTER_URL:-http://127.0.0.1:8001}"
WEB_URL="${MAP_WEB_URL:-http://127.0.0.1:43173}"

declare -A EXPECTED_SHA=(
  [stage4-ghsl-pop-2025-v1]=3ff4174a3aae1d57fa2fb91f27cb4e4c58f3b0bc4851b9544768145a7748a2b3
  [stage4-ghsl-builts-2025-v1]=c9945fea8dc47ac902df96acdc28f320395f69b1a5c5d6fb198d084af6e74ff8
  [stage4-ghsl-smod-2025-v2]=290ca6dcb38c69a38a46b23b62f1455240a458f8071161c68cc98362e6fa8542
  [stage4-esa-worldcover-2021-v1]=f832f2a40a6e326eee4307e5e2f438fd7925ee34457b585b6d4252f4a659768e
)

die() { echo "prepare-stage4-data: ERROR: $*" >&2; exit 1; }
log() { echo "prepare-stage4-data: $*"; }

command -v docker >/dev/null || die "docker is required"
command -v curl >/dev/null || die "curl is required"

ins_count="$(find "$PHASE2_DIR/parsed" -maxdepth 1 -type f -name 'ins_*.json' | wc -l)"
[[ "$ins_count" == 13 ]] || die "expected exactly 13 parsed INS indicators, found $ins_count"

wait_http() {
  local url="$1" attempts="${2:-120}" code
  for _ in $(seq 1 "$attempts"); do
    code="$(curl -sS -o /dev/null -w '%{http_code}' "$url" || true)"
    [[ "$code" == 2* ]] && return 0
    sleep 1
  done
  die "timed out waiting for $url"
}

log "starting the existing Compose services"
docker compose up -d
wait_http "$API_URL/health/ready"
wait_http "$RASTER_URL/health/ready"

log "importing $ins_count committed INS RGPH 2024 indicators into PostGIS"
docker compose exec -T api uv run --no-sync python smart_capex_api/import_ins.py --dir /stage4-data/parsed
ins_api_json="$(curl -fsS "$API_URL/api/v1/evidence/ins/indicators")"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); n=len(d.get("indicators", [])); assert n == 13, f"expected 13 imported indicators, found {n}"' "$ins_api_json" \
  || die "INS import did not produce exactly 13 indicators"

log "acquiring official JRC GHSL sources (resumable)"
docker compose exec -T -w /stage4-data raster env STAGE4_PHASE2_DIR=/stage4-data uv run --project /app --no-sync python /stage4-data/scripts/download_ghsl.py
log "acquiring official ESA WorldCover sources (resumable)"
docker compose exec -T -w /stage4-data raster env STAGE4_PHASE2_DIR=/stage4-data uv run --project /app --no-sync python /stage4-data/scripts/download_worldcover.py

python3 - "$PHASE2_DIR/manifests/ghsl_source_manifest.json" "$PHASE2_DIR/manifests/worldcover_source_manifest.json" <<'PY'
import json, sys
ghsl = json.load(open(sys.argv[1], encoding="utf-8"))
for product in ghsl.get("products", []):
    statuses = [tile.get("status") for tile in product.get("tiles", [])]
    assert len(statuses) == 4 and all(status == "SOURCE_ACQUIRED" for status in statuses), (product.get("product_id"), statuses)
wc = json.load(open(sys.argv[2], encoding="utf-8"))
assert wc.get("acquisition_status") == "ACQUIRED"
assert sorted(wc.get("tiles_acquired", [])) == sorted(["N30E006", "N30E009", "N33E006", "N33E009", "N36E006", "N36E009"])
PY

finals_match=1
for artifact in "${!EXPECTED_SHA[@]}"; do
  final="$PHASE2_DIR/final/$artifact.tif"
  if [[ ! -f "$final" ]] || [[ "$(sha256sum "$final" | awk '{print $1}')" != "${EXPECTED_SHA[$artifact]}" ]]; then
    finals_match=0
  fi
done

if [[ "$finals_match" == 1 ]]; then
  log "all four final COGs already match accepted checksums; skipping raster processing"
else
  log "processing official sources into validated COGs"
  docker compose exec -T -w /stage4-data raster env STAGE4_PHASE2_DIR=/stage4-data uv run --project /app --no-sync python /stage4-data/scripts/process_phase2_rasters.py --product all
fi

for artifact in "${!EXPECTED_SHA[@]}"; do
  final="$PHASE2_DIR/final/$artifact.tif"
  [[ -f "$final" ]] || die "missing final COG: $final"
  actual="$(sha256sum "$final" | awk '{print $1}')"
  [[ "$actual" == "${EXPECTED_SHA[$artifact]}" ]] || die "checksum mismatch for $artifact: expected ${EXPECTED_SHA[$artifact]}, got $actual"
done

publish() {
  local artifact="$1" dataset="$2" key="$3" reference_date="$4"
  log "publishing $artifact to MinIO and catalog"
  docker compose exec -T -w /stage4-data raster env STAGE4_PHASE2_DIR=/stage4-data uv run --project /app --no-sync python /stage4-data/scripts/publish_phase2_artifact.py \
    --artifact-id "$artifact" \
    --cog-path "/stage4-data/final/$artifact.tif" \
    --dataset-id "$dataset" \
    --s3-key "$key" \
    --reference-date "$reference_date"
}

publish stage4-ghsl-pop-2025-v1 stage4.ghsl.pop.r2023a stage4/ghsl/ghs_pop_2025.tif 2025-01-01
publish stage4-ghsl-builts-2025-v1 stage4.ghsl.builts.r2023a stage4/ghsl/ghs_builts_2025.tif 2025-01-01
publish stage4-ghsl-smod-2025-v2 stage4.ghsl.smod.r2023a stage4/ghsl/ghs_smod_2025_v2.tif 2025-01-01
publish stage4-esa-worldcover-2021-v1 stage4.esa.worldcover.2021 stage4/worldcover/esa_worldcover_2021.tif 2021-01-01

log "acquiring Copernicus DEM GLO-30 from the open AWS bucket (no account needed)"
if docker compose exec -T -w /stage4-data raster uv run --project /app --no-sync \
    python /stage4-data/scripts/download_copdem_open.py \
      --output /stage4-data/raw/copdem \
      --manifest /stage4-data/manifests/copdem_source_manifest.json; then
  cutline="$PHASE2_DIR/work/tunisia-processing-boundary.geojson"
  mkdir -p "$(dirname "$cutline")"
  curl -fsS "$API_URL/api/v1/evidence/tunisia-boundary" -o "$cutline"
  docker compose exec -T -w /stage4-data raster env STAGE4_PHASE2_DIR=/stage4-data \
    uv run --project /app --no-sync python /stage4-data/scripts/process_phase2_rasters.py \
    --product copdem --tunisia-cutline /stage4-data/work/tunisia-processing-boundary.geojson
  publish stage4-copdem-glo30-v1 stage4.copernicus.dem.glo30 stage4/copdem/copdem_glo30.tif 2024-07-01
  publish stage4-copdem-hillshade-v1 stage4.copernicus.dem.glo30 stage4/copdem/copdem_hillshade.tif 2024-07-01
  log "encoding the elevation for the 3D relief"
  docker compose exec -T -w /stage4-data raster uv run --project /app --no-sync \
    python /stage4-data/scripts/build_terrain_rgb.py \
    /stage4-data/final/stage4-copdem-glo30-v1.tif /stage4-data/final/stage4-copdem-terrain-rgb-v1.tif
  publish stage4-copdem-terrain-rgb-v1 stage4.copernicus.dem.glo30 stage4/copdem/copdem_terrain_rgb.tif 2024-07-01
else
  log "Copernicus elevation could not be downloaded; the relief layers stay hidden until the next run"
fi

log "restarting raster so its catalog-backed artifact cache includes the four published COGs"
docker compose restart raster >/dev/null
wait_http "http://127.0.0.1:8001/health/ready"
approved="$(curl -fsS http://127.0.0.1:8001/approved-artifacts)"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); ids={x["id"] for x in d.get("artifacts", [])}; expected={"stage4-ghsl-pop-2025-v1","stage4-ghsl-builts-2025-v1","stage4-ghsl-smod-2025-v2","stage4-esa-worldcover-2021-v1"}; assert expected <= ids, (expected-ids)' "$approved" \
  || die "raster catalog cache does not contain all four required artifacts"

log "triggering Stage 4 materialization and waiting for READY"
curl -fsS -X POST "$API_URL/api/v1/bootstrap/start" >/dev/null
state=""
for _ in $(seq 1 1800); do
  status="$(curl -fsS "$API_URL/api/v1/bootstrap/status")"
  state="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("state"))' "$status")"
  if [[ "$state" == READY ]]; then
    break
  elif [[ "$state" == FAILED ]]; then
    echo "$status" >&2
    die "Stage 4 materialization failed"
  fi
  sleep 1
done
[[ "$state" == READY ]] || die "timed out waiting for Stage 4 materialization"

evidence="$(curl -fsS "$API_URL/api/v1/evidence/rasters")"
python3 - "$evidence" <<'PY'
import json, sys
d = json.loads(sys.argv[1])
required = {"ghsl-pop-2025", "ghsl-builts-2025", "ghsl-smod-2025", "esa-worldcover-2021"}
available = {r["overlay_id"] for r in d.get("rasters", []) if r.get("published") and r.get("status") == "available"}
assert required <= available, required - available
PY

for artifact in "${!EXPECTED_SHA[@]}"; do
  code="$(curl -sS -o /dev/null -w '%{http_code}' "${WEB_URL}/tiles/raster/cog/tiles/WebMercatorQuad/7/67/49.png?artifact=$artifact" || true)"
  [[ "$code" == 200 ]] || die "raster tile check failed for $artifact (HTTP $code)"
done

log "Stage 4 Phase 2 is READY: 13 INS indicators and 4 required raster overlays are available"
