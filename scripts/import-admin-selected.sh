#!/usr/bin/env sh
set -eu

if [ -f /stage7-admin/source_manifest.json ] \
  && [ -f /stage7-admin/current_hierarchy.geojson ]; then
  if [ ! -f /stage7-admin/tunisia_country_boundary.geojson ]; then
    echo "admin-init: ERROR: reconciled Stage 7 data is missing its national clip boundary" >&2
    echo "admin-init: rerun scripts/reconcile_stage7_admin.py from the pinned OSM PBF" >&2
    exit 1
  fi
  echo "admin-init: publishing the verified Stage 7 administrative revision"
  exec uv run --no-sync python /repo/publish_stage7_admin.py \
    --admin-dir /stage7-admin
fi

if [ "${STAGE7_DATA_REQUIRED:-0}" = "1" ]; then
  echo "admin-init: ERROR: Stage 7 administrative artifacts are required but missing" >&2
  echo "admin-init: run make rebuild-stage7 to acquire/reconcile external/phase7/admin" >&2
  exit 1
fi

if [ ! -f "${STAGE2_DATA_DIR:-/stage2-data}/governorates.geojson" ]; then
  echo "admin-init: no administrative boundaries supplied; the map starts without them"
  exit 0
fi

echo "admin-init: Stage 7 reference absent; importing the provisional baseline"
exec uv run --no-sync python -m smart_capex_api.import_admin
