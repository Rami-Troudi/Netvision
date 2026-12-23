# NetVision

NetVision is a radio network console for Tunisia. It finds congested 4G and 5G cells, recommends OPEX actions and simulates them on a map. The design follows the Orange Design System web rules (Boosted 5.3.8).

There are two pages:

- `/netvision`: the "NOC Live Operations Console", with daily playback, a priority worklist, recommendations, an action simulator, site planning, filters, analytics, exports and CSV import. Its code is in `apps/web/src/noc/` and it reads `/api/v1/v3`. Map layers the server has not published are named in the Layers panel and not offered.
- `/`: the territorial map, with administrative areas, population, buildings, roads and relief, and a Radio tab.

This repository holds application code only: no operator data, trained models, governed datasets or reports. The network you see after the steps below is synthetic.

## Run locally

You need Docker with Compose, and about 8 GB of free disk space.

```sh
cp .env.example .env
docker compose up --build --wait
docker compose run --rm demo-network
```

Then open http://localhost:5173/netvision.

The last command generates about 1,500 made-up sites (14,000 cells, 28 days) and loads them. It takes about a minute. Run it once: the data stays in the database. Running it again replaces that network and makes it the one shown. To stop, run `docker compose down`; add `-v` to delete the data too.

Without more setup, some things are missing:

- Satellite basemap: set `ARCGIS_ACCESS_TOKEN` in `.env`.
- Plan basemap: it needs access to tiles.openfreemap.org.
- Predictions: they need the private model folder, see below.
- Areas, population, roads, buildings and rasters: they need source files that are not published, see [Data](#data).

| Address (this computer only) | Service |
| --- | --- |
| http://localhost:5173 (also 43173 and 4173) | web app |
| http://localhost:8000/docs | API |
| http://localhost:3000, http://localhost:8001 | vector tiles, raster tiles |
| http://localhost:43000, http://localhost:49090 | Grafana, Prometheus |

Settings are in `.env`; each has a working default. The passwords there are for local use: change them before you put the stack on a server, and put HTTPS and a login in front, because the app has none.

| Variable | Use |
| --- | --- |
| `CAPEX_MODEL_DIR` | private model folder, default `data/local/capex_model` |
| `ARCGIS_ACCESS_TOKEN` | Satellite basemap |
| `VITE_BASEMAP_STYLE_URL`, `BASEMAP_CSP_ORIGIN` | style of the Plan basemap, and the outside address the browser may load it from |
| `API_CORS_ORIGINS` | other web addresses allowed to call the API |
| `STAGE7_BUNDLE_ROOT` | folder of the territorial data, default this folder |
| `POSTGRES_*`, `S3_*`, `REDIS_URL` | database, raster store, cache |

To work on the web app with live reload, keep the stack running and start Vite on another port:

```sh
pnpm install --frozen-lockfile
pnpm --filter @smart-capex/web dev --port 5174
```

## What is predicted

In the action simulator, "add band" (L800, L1800 or L2100) and "new site" (neighbours closer than 1.5 km) are predicted by a LightGBM model learned from measured before/after cases, see `apps/api/smart_capex_api/capex_model.py`. It gives the change in monthly average PRB only. The trained model and its cell KPIs are confidential and are not in this repository: put them in the private folder named by `CAPEX_MODEL_DIR` (default `data/local/capex_model`). Without them these two actions show no prediction. "Add sector" still uses the analytical simulator, which has not been validated on real changes.

OPEX actions show only what real data supports, see `apps/api/smart_capex_api/opex_model.py`:

- Load rebalancing between the bands of a 4G sector, and neighbor offload in 4G, use LightGBM trees with linear leaves learned from lasting shifts of users, on top of a queueing formula. You enter the share of the cell's users that leaves. It gives the new busy-hour PRB of that cell and, for rebalancing, of the other bands of the sector. For offload it also gives the throughput and active users of the cell.
- Neighbor offload in 5G uses trees of the same kind, for PRB and throughput. Rebalancing in 5G shows no number.
- Shares outside the real cases are refused. There is no number either when the model finds an effect in the wrong direction, when a receiving band is already above 80 % PRB, or when its extra users are too few to predict.
- For a 4G cell above 80 % PRB, the simulator first fills in the share of users that must leave to go below 80 %. It is a need, not the effect of a setting.
- The load added to neighbor sites and the congested days are not predicted.
- Tilt adjustment in 4G shows a range, from comparing sectors with different tilts and radio models. It is always shown as an estimate, not validated.
- Power, uptilt of the facing site and every other OPEX action in 5G show no number.

These models are confidential too and are read from the same private folder, which then also holds `busy_cells_4g.csv`, `busy_bands_4g.csv`, `busy_cells_5g.csv`, an `opex` entry in `model.json` and the tree files that this entry names.

With a synthetic dataset, none of these CSV files is needed or read. The KPIs of a cell are its means over the days of the dataset, one busy hour a day, and the result says that they are synthetic:

- 4G rebalancing and offload need `model.json` and its tree files. Tilt adjustment only needs `model.json`. Without them there is no prediction.
- 5G offload uses the trees when they are there. Without them it shows load in proportion to users up to 80 % PRB, marked as not validated, and no number above.

A real dataset never uses this path: its KPIs always come from the CSV files. The OPEX actions read the folder again when its files change; the CAPEX actions need a restart of the API.

## Stack

- `apps/web`: React, Vite, MapLibre GL and deck.gl
- `apps/api`: FastAPI on Python 3.12, managed with uv
- `apps/raster`: raster tiles with TiTiler
- `infra`: PostGIS migrations, Martin vector tiles, monitoring
- `scripts`: data preparation and checks

## Checks

You need Node 22, pnpm 11.17.0 and uv. CI runs the same commands.

```sh
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build
(cd apps/api && uv sync --frozen && uv run ruff check . && uv run pytest -q tests/unit)
(cd apps/raster && uv sync --frozen && uv run ruff check . && uv run pytest -q tests/unit)
```

CI also runs `console.spec.ts`, the browser tests of `/netvision`, which bring their own data. The other browser tests in `apps/web/e2e` open the map page `/` and need the running stack with the synthetic network:

```sh
pnpm --filter @smart-capex/web exec playwright install chromium
PLAYWRIGHT_BASE_URL=http://localhost:5173 pnpm test:e2e
```

Tests that need data the server does not have (areas, census, roads, rasters, site inventory, satellite) are skipped, and `--reporter=list,html` shows the reason for each.

## Data

`scripts/generate_v3_synthetic.py` makes the synthetic network and `scripts/load_v3_dataset.py` loads a network into the database. The `demo-network` service runs both. If you have the site list `data/mock/current_network/tunisia_sites_v2.csv`, the generator uses it; otherwise it makes one up inside the governorate outlines, spread by the 2024 census population. The place of a delegation is then made up too.

`make rebuild-stage7` and the other data scripts need source files that are not published here. Without them the territorial layers stay empty.

Census figures: INS (Tunisia), RGPH 2014 and 2024. Basemap: OpenFreeMap, OpenMapTiles, OpenStreetMap contributors.
