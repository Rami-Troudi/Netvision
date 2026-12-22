# NetVision

NetVision is a GIS and radio network console for Tunisia. It combines a territorial map (Plan, Satellite and plain "Territoire" basemaps) with a Radio tab that shows cell load, congestion states, a heatmap, cell details and analytics. The interface follows the Orange Design System web rules (Boosted 5.3.8).

The NetVision console is at `/netvision`: the original "NOC Live Operations Console" layout in a light Orange design, with daily playback, recommendations, an action simulator, site planning, filters, analytics, exports and CSV import. Its map has Plan, Satellite and Territory basemaps, governorate, delegation and imada drill-down that scopes the left panel, context layers (congestion by area, INS indicators, rasters, population, roads, buildings, relief), distance and area measurement, cell selection by rectangle, polygon or radius, saved views, image export, a right-click menu and a 3D view. A priority worklist ranks the cells by users and GB recovered, a selected cell shows its daily history, and a simulation shows the affected neighbors on the map. Layers the server has not published are named in the Layers panel and not offered. It reads the V3 engine through `/api/v1/v3` and its code is in `apps/web/src/noc/`. The territorial map stays at `/`.

In the action simulator, "add band" (L800, L1800 or L2100) and "new site" (neighbours closer than 1.5 km) are predicted by a LightGBM model learned from measured before/after cases, see `apps/api/smart_capex_api/capex_model.py`. It gives the change in monthly average PRB only. The trained model and its cell KPIs are confidential and are not in this repository: put them in the private folder named by `CAPEX_MODEL_DIR` (default `data/local/capex_model`). Without them these two actions show no prediction. "Add sector" still uses the analytical simulator, which has not been validated on real changes.

OPEX actions show only what real data supports, see `apps/api/smart_capex_api/opex_model.py`:

- Load rebalancing between the bands of a 4G sector is predicted by a LightGBM model learned from real shifts of users between bands. You enter the share of the cell's users to move. Shifts smaller than the real cases are refused.
- Neighbor offload in 4G and 5G gives the new load of the cell that users leave. You enter the share of users leaving. 4G uses a LightGBM model with linear trees learned from cells that lost users for good; 5G uses load in proportion to users, with no fitted value. The load added to the neighbors is not predicted, and a warning is shown above 80 % PRB, where real cases are rare.
- Tilt adjustment in 4G is one average effect per degree, seen between sectors with different tilts. It is always shown as not validated.
- Power, uptilt of the facing site and every other OPEX action in 5G show no number.

These models are confidential too and are read from the same private folder, which then also holds `sectors.csv`, `sectors_5g.csv` and an `opex` entry in `model.json`.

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
