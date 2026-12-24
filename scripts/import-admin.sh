#!/usr/bin/env sh
set -eu

if [ -f /stage7-admin/source_manifest.json ] \
  && [ -f /stage7-admin/current_hierarchy.geojson ]; then
  if [ ! -f /stage7-admin/tunisia_country_boundary.geojson ]; then
    echo "admin-init: ERROR: tunisia_country_boundary.geojson is missing" >&2
      exit 1
  fi
  echo "admin-init: loading the boundaries of the 2024 census"
  exec uv run --no-sync python /repo/publish_admin.py \
    --admin-dir /stage7-admin
fi

if [ "${STAGE7_DATA_REQUIRED:-0}" = "1" ]; then
  echo "admin-init: ERROR: the boundary files are missing" >&2
  exit 1
fi

if [ ! -f "${STAGE2_DATA_DIR:-/stage2-data}/governorates.geojson" ]; then
  echo "admin-init: no administrative boundaries supplied; the map starts without them"
  exit 0
fi

echo "admin-init: loading the 2022 boundaries"
exec uv run --no-sync python -m smart_capex_api.import_admin
