#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

full_validation="${FULL_VALIDATION:-0}"

# 1. Scope integrity / hash check
./scripts/check-scope-integrity.sh

# 2. Git diff whitespace/conflict sanity check
git diff --check


# 3. Forbidden dependency grep
if git grep -i -E 'cesium|h3-js' -- package.json 'apps/*/package.json' pyproject.toml 'apps/*/pyproject.toml' compose.yaml 2>/dev/null; then
  echo "Stage 2+ dependency found in manifests" >&2
  exit 1
fi



# 4. Secret pattern checks
if git grep -i -E 'AAPTau[A-Za-z0-9._-]{20,}' -- apps/web compose.yaml; then
  echo "Real ArcGIS access token found in repository files" >&2
  exit 1
fi

# 5. Old/forbidden upstream host checks
if git grep -i -F 'tile.openstreetmap.org' -- apps/web compose.yaml; then
  echo "Legacy OSM tile proxy tile.openstreetmap.org must not be configured" >&2
  exit 1
fi

if git grep -i -F 'services.arcgisonline.com' -- apps/web compose.yaml; then
  echo "Legacy anonymous endpoint services.arcgisonline.com must not be configured" >&2
  exit 1
fi

if git grep -i -E '\?token=' -- apps/web/vite.config.ts apps/web/src apps/web/public; then
  echo "ArcGIS token must not be exposed in browser-owned URLs" >&2
  exit 1
fi

# 6. Basic configuration consistency checks
grep -Fq 'https://tiles.openfreemap.org/styles/liberty' apps/web/src/PlanMap.tsx
grep -Fq 'ibasemaps-api.arcgis.com' apps/web/nginx.conf.template
grep -Fq 'set $arcgis_access_token "${ARCGIS_ACCESS_TOKEN}";' apps/web/nginx.conf.template
grep -Fq '?token=$arcgis_access_token break;' apps/web/nginx.conf.template
grep -Fq 'return 503 "BLOCKED_EXTERNAL — ARCGIS_ACCESS_TOKEN missing\n";' apps/web/nginx.conf.template
grep -Fq 'proxy_cache satellite_cache;' apps/web/nginx.conf.template
grep -Fq 'proxy_cache_key "$uri";' apps/web/nginx.conf.template
grep -Fq 'add_header Cache-Control "public, max-age=31536000, immutable" always;' apps/web/nginx.conf.template
grep -Fq 'proxy_hide_header Access-Control-Allow-Origin;' apps/web/nginx.conf.template

# 7. MapLibre v5 CSP worker compatibility check
grep -Fq '"maplibre-gl": "5.7.3"' apps/web/package.json
grep -Fq 'maplibre-gl-csp-worker.js' apps/web/src/PlanMap.tsx
if grep -Fq 'maplibre-gl-worker.mjs' apps/web/src/PlanMap.tsx; then
  echo "MapLibre v6 worker import found in PlanMap.tsx; must use v5 CSP worker" >&2
  exit 1
fi

# 8. Anti-fabrication check: ensure no synthetic evidence generators exist in Stage 4
if git grep -i -E 'GOV_STATS|URBAN_CENTERS|generate_ghs_pop|generate_worldcover|generate_copernicus_dem|create_minimal_geotiff' -- 'data/stage4/**' 2>/dev/null; then
  echo "ERROR: Forbidden synthetic evidence generator construct found in data/stage4/" >&2
  exit 1
fi

# 9. Stage 4 Phase 2 National Evidence integrity checks
test -f infra/db/migrations/004_stage4_national_evidence.sql
test -f infra/db/migrations/005_stage4_raster_render_profiles.sql
test -f infra/db/migrations/006_harden_artifact_uri_paths.sql
test -f data/stage4/phase2/scripts/download_ins_rgph2024.py
test -f data/stage4/phase2/scripts/download_ghsl.py
test -f data/stage4/phase2/scripts/download_worldcover.py
test -f data/stage4/phase2/scripts/download_copdem.py
test -f data/stage4/phase2/scripts/process_phase2_rasters.py
test -f data/stage4/phase2/scripts/parse_ins_rgph2024.py
test -f data/stage4/phase2/scripts/publish_phase2_artifact.py
grep -Fq 'ins-rgph2024' apps/web/src/overlay/registry.ts



if [[ "$full_validation" == "1" ]]; then
  echo "=== FULL VALIDATION: Running Full Verification Suite ==="
  ./scripts/verify-stage3.sh
fi

echo "Fast verification: PASS"
