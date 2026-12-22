# NetVision

NetVision is a GIS and radio network console for Tunisia. It combines a territorial map (Plan, Satellite and plain "Territoire" basemaps) with a Radio tab that shows cell load, congestion states, a heatmap, cell details and analytics. The interface follows the Orange Design System web rules (Boosted 5.3.8).

The NetVision console is at `/netvision`: the original "NOC Live Operations Console" layout in a light Orange design, with daily playback, recommendations, an action simulator, site planning, filters, analytics, exports and CSV import. Its map has Plan, Satellite and Territory basemaps, governorate, delegation and imada drill-down that scopes the left panel, context layers (congestion by area, INS indicators, rasters, population, roads, buildings, relief), distance and area measurement, cell selection by rectangle, polygon or radius, saved views, image export, a right-click menu and a 3D view. A priority worklist ranks the cells by users and GB recovered, a selected cell shows its daily history, and a simulation shows the affected neighbors on the map. Layers the server has not published are named in the Layers panel and not offered. It reads the V3 engine through `/api/v1/v3` and its code is in `apps/web/src/noc/`. The territorial map stays at `/`.

In the action simulator, "add band" (L800, L1800 or L2100) and "new site" (neighbours closer than 1.5 km) are predicted by a LightGBM model learned from measured before/after cases, see `apps/api/smart_capex_api/capex_model.py`. It gives the change in monthly average PRB only. The trained model and its cell KPIs are confidential and are not in this repository: put them in the private folder named by `CAPEX_MODEL_DIR` (default `data/local/capex_model`). Without them these two actions show no prediction. "Add sector" still uses the analytical simulator, which has not been validated on real changes.

OPEX actions show only what real data supports, see `apps/api/smart_capex_api/opex_model.py`:

- Load rebalancing between the bands of a 4G sector, and neighbor offload in 4G, use one LightGBM model with linear trees learned from lasting shifts of users. You enter the share of the cell's users that leaves. It gives the new busy-hour PRB of that cell and, for rebalancing, of the other bands of the sector. For offload it also gives the throughput and active users of the cell. Shares outside the real cases are refused, and a receiving band gets no number when it is already above 80 % PRB or when the effect is too small to predict.
- Neighbor offload in 5G uses average load in proportion to users, with no fitted value.
- The load added to neighbor sites and the congested days are not predicted.
- Tilt adjustment in 4G is one average effect per degree, seen between sectors with different tilts. It is always shown as not validated.
- Power, uptilt of the facing site and every other OPEX action in 5G show no number.

These models are confidential too and are read from the same private folder, which then also holds `sectors.csv`, `busy_cells_4g.csv`, `busy_bands_4g.csv`, `sectors_5g.csv`, an `opex` entry in `model.json` and the tree files that this entry names.

With a synthetic dataset, none of these CSV files is needed or read. The KPIs of a cell are its means over the days of the dataset, one busy hour a day, and the result says that they are synthetic:

- 4G rebalancing and offload need `model.json` and its tree files. Tilt adjustment only needs `model.json`. Without them there is no prediction.
- 5G offload needs no private folder. The measured error is then not shown.

A real dataset never uses this path: its KPIs always come from the CSV files. The OPEX actions read the folder again when its files change; the CAPEX actions need a restart of the API.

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
