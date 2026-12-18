#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

full_validation="${FULL_VALIDATION:-0}"
allow_expensive="${ALLOW_EXPENSIVE_VALIDATION:-0}"

# 1. Scope/integrity checks (always run, ultra-fast)
./scripts/check-scope-integrity.sh

# 2. Static security checks (no docker required, ultra-fast)
if git grep -i -E 'satellite|world_imagery|arcgisonline|ibasemaps' -- apps/api apps/raster infra/db; then
  echo "Satellite delivery must not enter API, TiTiler, Redis, PostGIS, or owned object storage" >&2
  exit 1
fi

if git grep -i -F 'services.arcgisonline.com' -- apps/web compose.yaml; then
  echo "Legacy anonymous endpoint services.arcgisonline.com must not be configured" >&2
  exit 1
fi

if git grep -i -F 'tile.openstreetmap.org' -- apps/web compose.yaml; then
  echo "Legacy OSM tile proxy tile.openstreetmap.org must not be configured" >&2
  exit 1
fi

if git grep -i -E '\?token=' -- apps/web/vite.config.ts apps/web/src apps/web/public; then
  echo "ArcGIS token must not be exposed in browser-owned URLs" >&2
  exit 1
fi

grep -Fq 'https://tiles.openfreemap.org/styles/liberty' apps/web/src/PlanMap.tsx
grep -Fq 'ibasemaps-api.arcgis.com' apps/web/nginx.conf.template
grep -Fq 'set $arcgis_access_token "${ARCGIS_ACCESS_TOKEN}";' apps/web/nginx.conf.template
grep -Fq 'rewrite ^/tiles/satellite/(.*)$ /arcgis/rest/services/World_Imagery/MapServer/tile/$1?token=$arcgis_access_token break;' apps/web/nginx.conf.template
grep -Fq 'return 503 "BLOCKED_EXTERNAL — ARCGIS_ACCESS_TOKEN missing\n";' apps/web/nginx.conf.template
grep -Fq 'add_header Cache-Control "private, no-store" always;' apps/web/nginx.conf.template
grep -Fq 'proxy_hide_header Access-Control-Allow-Origin;' apps/web/nginx.conf.template

if [[ "$full_validation" == "1" ]]; then
  if [[ "$allow_expensive" != "1" ]]; then
    echo "ERROR: FULL_VALIDATION=1 requires ALLOW_EXPENSIVE_VALIDATION=1 for Stage 3." >&2
    exit 2
  else
    echo "=== MANUAL STAGE 3 VALIDATION: validating Stage 3 contracts only ==="

    # Frontend lint, typecheck, unit tests, and production build
    pnpm --filter @smart-capex/web lint
    pnpm --filter @smart-capex/web typecheck
    pnpm --filter @smart-capex/web test
    pnpm --filter @smart-capex/web build

    # Ensure the full stack is running (non-destructive: starts containers if stopped, no-op if healthy)
    docker compose up -d --build --wait

    # Runtime config security check: config.js must not contain any token
    config_output="$(curl --fail --silent --show-error http://localhost:43173/config.js)"
    test "$(echo "$config_output" | grep -c 'satelliteUrl: "/tiles/satellite"')" -eq 1
    if echo "$config_output" | grep -i -E 'token|bearer|arcgis_access_token'; then
      echo "Frontend config.js must not expose credentials or tokens" >&2
      exit 1
    fi

    # Run browser E2E tests for satellite delivery
    pnpm --filter @smart-capex/web test:e2e --grep 'satellite|mode-switch'
  fi
fi

echo "Stage 3 verification: PASS"
