# NetVision

NetVision is a digital twin of a 4G and 5G radio network in Tunisia, for one computer. It shows congested cells day by day on a map, recommends actions and simulates them. The design follows the Orange Design System web rules (Boosted 5.3.8). The page is in English and French.

It opens with a synthetic network. "Import data" replaces it with yours: sites, then KPIs, then optional antenna settings, as CSV, Excel or ZIP. The files stay on the computer. There is no login: do not open it to people who may not see your data.

The page is in `apps/web/src/noc/`; it reads `/api/v1/v3` and `/api/v1/import`. Map layers the server has not published are named in the Layers section and not offered.

This repository holds no operator data, trained model or report. The network you see after the steps below is synthetic, on public map data.

## Run locally

You need Docker with Compose, and about 8 GB of free disk space.

```sh
cp .env.example .env
docker compose up --build --wait
docker compose run --rm demo-network
./scripts/map-data.sh install
```

Then open http://localhost:5173.

`demo-network` generates about 1,500 made-up sites (14,000 cells, 28 days) and loads them. It takes about a minute. Run it once: the data stays in the database. Running it again replaces that network and makes it the one shown. To stop, run `docker compose down`; add `-v` to delete the data too.

`map-data.sh` downloads 830 MB of public map data once: boundaries, 2024 census, roads, population, land cover and relief. Sources and licences: [data/MAP-DATA.md](data/MAP-DATA.md). NetVision also works without it.

On Windows, run these commands in WSL.

Without more setup, some things are missing:

- Satellite basemap: set `ARCGIS_ACCESS_TOKEN` in `.env`.
- Plan basemap: it needs access to tiles.openfreemap.org.
- The trained models: they need a private folder, see [What is predicted](#what-is-predicted). Without it, published formulas answer.
- 3D buildings: they are not in the map data, see [Data](#data).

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

Every action of the simulator gives a result without any private file. What it rests on is written next to it.

| Action | Where the users go | What backs it |
| --- | --- | --- |
| Load rebalancing | The share you enter goes to the other bands of the sector, in proportion to their users | 4G: tested on real cases with the private model. Without it, and in 5G: published formulas |
| Neighbor offload | The share you enter goes to the neighbors that a cell offset (3GPP TS 36.331, 6 dB at most) would reach | Load of the cell: as above, also in 5G. Loads of the neighbors: physical estimate |
| Uptilt of the facing cell, downtilt, power | Radio model, before and after the change | Physical estimate, not validated |
| Add band | At best the users spread over the bands of the sector by bandwidth, at worst nothing changes | Better than no change on real cases, not precise for one cell |
| New site | Radio model, with the site placed in front of the cell, 350 m or more from every existing site | As for a new band when closer than 1.5 km in 4G, else not validated |
| Add sector | Radio model, with the best direction | Physical estimate, not validated |

- The radio model is in `apps/api/smart_capex_api/antenna_model.py`: 3GPP path loss (TR 36.942) and antenna pattern (TR 36.942 and TR 36.814), flat ground, no fitted value. It finds the area where each cell is the strongest before and after the action. It needs three neighbor sites on the same band. The result is a range that covers two ways of spreading the users.
- The loads then come from published formulas, for the cell and for each cell that receives users: an M/G/∞ queue when users leave, processor sharing when users arrive, and in 5G also a load in proportion to the users.
- When no real case confirms an effect, the range includes no change.
- With the private model, "add band" (L800, L1800 or L2100) and "new site" (closer than 1.5 km) use trees learned from real before/after cases, see `capex_model.py`. They give the monthly average load. Rebalancing and offload also use trees, see `opex_model.py`: shares outside the real cases are refused, and so is an effect in the wrong direction.
- For a 4G cell above 80 % PRB, the simulator first fills in the share of users that must leave to go below 80 %. It is a need, not the effect of a setting.

### Recommendations

The engine is in `apps/api/smart_capex_api/recommender.py`. It gives the best action for each congested cell, not an investment plan: every cell is looked at on its own, with the loads of today around it. For a cell congested on 5 days or more, it simulates the actions with several settings, day by day, with the formulas above, and keeps the smallest setting that solves the cell. An action must not congest another cell, nor add congested days to one that already is. A congested band takes no users. The next step is tried only when the one before does not solve the cell:

1. one action on the existing site: OPEX first, then a new band, then a new sector;
2. two actions together, for example an offload and a new sector;
3. a new site, if there is a place in front of the cell 350 m or more from every existing site.

When nothing solves the cell, the action that comes closest is given, and the ones that overload another cell come last. The best backed by real cases go first. The effects of two actions are multiplied; no real case had both, so a pair is always marked as not confirmed.

A cell is solved when fewer than 5 days stay above 80 % PRB. Only the load is simulated, not the throughput. A downtilt or a lower power is only tried on a cell that reaches beyond its neighbors. The days left and the users recovered are estimates. A network loaded by an older version keeps its recommendations until it is imported again.

### The private model

The trained models and their KPIs are confidential and are not in this repository. Put them in the private folder named by `CAPEX_MODEL_DIR` (default `data/local/capex_model`). For rebalancing and offload it also holds `busy_cells_4g.csv`, `busy_bands_4g.csv`, `busy_cells_5g.csv`, an `opex` entry in `model.json` and the tree files that this entry names.

With a synthetic dataset, none of these CSV files is needed or read. The KPIs of a cell are its means over the days of the dataset, one busy hour a day, and the result says that they are synthetic:

- 4G rebalancing and offload use `model.json` and its tree files. Tilt and power need no file.
- 5G offload uses the trees when they are there.

Without the private folder, on any dataset, published load formulas with no fitted value take over. They use the dataset's own KPIs and are always marked as not validated:

- 4G cell that loses users: it is loaded while at least one user is active, and the number of active users is Poisson (M/G/infinity queue), so load = 1 - exp(-active users).
- 4G band that gains users: processor sharing queue, active users = load / (1 - load).
- 5G offload: load in proportion to users up to 80 % PRB. Above, the range between that and the 4G formula.

With the private folder, the KPIs of a real dataset always come from the CSV files. The OPEX actions read the folder again when its files change; the CAPEX actions need a restart of the API.

## Stack

- `apps/web`: React, Vite, MapLibre GL
- `apps/api`: FastAPI on Python 3.12, managed with uv
- `apps/raster`: raster tiles with TiTiler
- `infra`: PostGIS migrations, Martin vector tiles, monitoring
- `scripts`: synthetic network, map data, updates

## Checks

You need Node 22, pnpm 11.17.0 and uv. CI runs the same commands.

```sh
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build
(cd apps/api && uv sync --frozen && uv run ruff check . && uv run pytest -q tests/unit)
(cd apps/raster && uv sync --frozen && uv run ruff check . && uv run pytest -q tests/unit)
```

CI also runs the browser tests, which bring their own data and need only the web server:

```sh
pnpm --filter @smart-capex/web exec playwright install chromium
PLAYWRIGHT_BASE_URL=http://localhost:5173 pnpm test:e2e
```

## Updating

```sh
git pull
./scripts/update.sh            # build, start and check; the old version comes back if the new one does not answer
./scripts/update.sh rollback   # go back to the version before
./scripts/update.sh status
```

Imported networks and the database stay. The update stops when less than 4 GB of disk is free.

## Importing a network

`apps/api/smart_capex_api/ingest` reads the files:

- Columns are recognised by their name and checked against their values. When it is not sure, the page asks.
- Rows without a readable date or cell, repeated hours and impossible values are left out and counted. Nothing is dropped in silence.
- Each cell keeps one busy hour a day: the hour with the most traffic, among the hours when the network is busiest.
- Quality checks run on the whole network before it is loaded. A failed check stops the load and the network on the map stays.

Every network stays in the database; the menu in the header changes the one shown.

## Data

`scripts/generate_v3_synthetic.py` makes the synthetic network and `scripts/load_v3_dataset.py` loads a network into the database. The `demo-network` service runs both. If you have the site list `data/mock/current_network/tunisia_sites_v2.csv`, the generator uses it; otherwise it makes one up inside the governorate outlines, spread by the 2024 census population. The place of a delegation is then made up too.

The map data of `scripts/map-data.sh` is ready to use. The scripts that made it need source files that are not published; they are in the git history (commit `961d00e`).

Census figures: INS (Tunisia), RGPH 2014 and 2024. Basemap: OpenFreeMap, OpenMapTiles, OpenStreetMap contributors.
