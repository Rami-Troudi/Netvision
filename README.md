# NetVision

NetVision is a GIS and radio network console for Tunisia. It combines a territorial map (Plan, Satellite and plain "Territoire" basemaps) with a Radio tab that shows cell load, congestion states, a heatmap, cell details and analytics. The interface follows the Orange Design System web rules (Boosted 5.3.8).

The NetVision console is at `/netvision`: the original "NOC Live Operations Console" layout in a light Orange design, with daily playback, recommendations, an action simulator, site planning, filters, analytics, exports and CSV import. It reads the V3 engine through `/api/v1/v3` and its code is in `apps/web/src/noc/`. The territorial map stays at `/`.

This repository holds application code only. No operator data, governed datasets, analysis reports or confidential import code are included. The Radio views fall back to synthetic KPIs when no operator publication is loaded.

## Stack

- `apps/web`: React, Vite, MapLibre GL and deck.gl
- `apps/api`: FastAPI on Python 3.12, managed with uv
- `infra`: PostGIS migrations, Martin vector tiles, Redis, MinIO
- `compose.yaml`: local stack with Docker Compose

## Run locally

```sh
pnpm install --frozen-lockfile
cp .env.example .env
docker compose up --build
```

The web app is served on http://localhost:5173 and the API on http://localhost:8000.

## Checks

```sh
pnpm --filter @smart-capex/web lint
pnpm --filter @smart-capex/web typecheck
pnpm --filter @smart-capex/web test
pnpm --filter @smart-capex/web build
cd apps/api && uv sync --frozen && uv run ruff check . && uv run pytest -q tests/unit
```

## Data

The data rebuild scripts under `scripts/` expect governed source bundles that are not published here. Without them the map runs with empty territorial indicators, and the network layers stay empty until a site inventory is loaded.
