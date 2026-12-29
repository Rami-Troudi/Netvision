# NetVision

NetVision is a digital twin of a 4G and 5G radio network in Tunisia. It runs on one computer. You import your sites and KPIs, see the congested cells day by day on a map, get the best action for each cell, and simulate actions before touching the network.

![The map with a simulated action: the load of the cell goes from 87% to 78%](docs/images/netvision.webp)

[Try it in your browser](https://ramitroudi.me/#p-netvision). 1st place, AI for Telecom Innovation.

It opens with a synthetic network of 14,421 cells, so everything can be tried at once. The page is in English and French.

- [Install](#install)
- [Use](#use)
- [Import your network](#import-your-network)
- [Save, restore, update](#save-restore-update)
- [How it computes](#how-it-computes)
- [What it does not do](#what-it-does-not-do)
- [How it is built](#how-it-is-built)
- [Data and credits](#data-and-credits)

## Install

NetVision runs entirely in Docker: one `docker compose up -d` builds and starts the page, the API and the database. No account, key, settings file or other program is needed.

You need [Docker](https://docs.docker.com/get-docker/) with Compose, 5 GB of free disk and an internet connection for the first start. Docker Desktop on Windows and macOS includes Compose.

1. Download this repository: `git clone https://github.com/Rami-Troudi/Netvision.git`, or "Code", "Download ZIP" on GitHub.
2. In its folder, run:

   ```sh
   docker compose up -d
   ```

3. Open http://localhost:43173.

The first start downloads the map (290 MB), builds the application and makes the synthetic network. The page waits and says so. After that NetVision works offline, except the satellite images. It starts again with Docker.

| To | Run |
| --- | --- |
| see if it runs | `docker compose ps` |
| read its messages | `docker compose logs api web` |
| stop it | `docker compose down` |
| use another port | `NETVISION_PORT=8080 docker compose up -d` |
| start without the synthetic network | `FIRST_NETWORK=false docker compose up -d` |

Instead of typing these settings each time, write them in a file named `.env`, one per line.

**There is no login.** The page answers only on this computer. To share it, put a server with HTTPS and a login in front of it. Never publish the port itself if your data is confidential.

## Use

### The map

- Move through the days with the slider, the arrows or play. Each cell has the color of its state at its busy hour: congested, high load, healthy or no data.
- Click a cell or a site to open its card: congested days, load, throughput and users per day, and the proposed action.
- Click an area to enter a governorate, then a delegation. The figures on the left follow the area. To leave it, click outside it, press Escape or choose "All Tunisia".
- **Tools**, at the top left: measure a distance, select cells in a rectangle, save views, export the map as an image.

### The panels

| Panel | What it holds |
| --- | --- |
| Figures | mean load, throughput and CQI, users lost, and the charts |
| Active alerts | the congested cells of the day, and the priority worklist to sort, filter and export |
| Search | a cell, a site or an area |
| Recommendations | the best action for the selected cell, and the other options |
| Action Simulator | any action with your own setting, and the loads before and after on the map |
| Filters | state, band and load |
| Map | base map, 2D or 3D, sectors or heatmap, census indicators and other colors, boundaries, population, roads, relief |

Recommendations and the Action Simulator appear once a cell is selected.

The menu with the network's name, at the top, exports the data as CSV. It also switches between imported networks and lists the keyboard shortcuts.

### Words used

| Word | Meaning |
| --- | --- |
| Busy hour | the hour of the day with the most traffic, among the hours when load, throughput and active users were all measured |
| Congested | at the busy hour, PRB load above 80 %, user throughput below 3 Mbps (4G) or 10 Mbps (5G), and more than 2.5 active users |
| Chronic | congested on 5 days or more out of 28 |
| P0, P1 | P0: congested on at least 75 % of the days, with a mean load of 90 % or more on them. P1: the other chronic cells |

These limits are choices, not laws. They are at the top of `apps/api/netvision/engine.py`.

## Import your network

"Import data" takes CSV, text, Excel (`.xlsx`, `.xlsm`) or ZIP files, up to 2 GB each. The files stay on this computer.

1. **Sites and cells**: cell name, site, longitude and latitude, azimuth, band.
2. **KPIs**: exports per cell and per hour. Several files can be added, and they may overlap. Required: time, cell name, downlink PRB load, downlink user throughput, active users. Useful: traffic, CQI, timing advance or distance, S1 and RRC success rates.
3. **Anything else** (optional): tilt, height, power, bandwidth.

What happens to your files:

- Columns are recognised by the words of their header, in English or French, and checked against their values. When NetVision is not sure of a column, a unit or a date order, it asks. It remembers the answer.
- Blanks, `NIL`, `/0`, `N/A` are missing values, never zero. Impossible values become missing. Rows without a readable time or cell are left out. The page shows how many of each.
- When two exports hold the same cell and hour, the most recent file wins.
- A day counts for a cell when at least 12 hours were measured, with 3 of the network's 4 busiest hours. Otherwise the day is "no data", because a quiet hour would hide a congestion.
- The last 28 days are used.
- An unknown tilt, height, power or bandwidth takes a neutral value, marked as assumed.
- The whole network is checked before it opens. If a check fails, the network on the map stays as it was.
- A damaged, protected or unknown file is refused with its reason, and the others go on.

Each import is a new network. The older ones stay in the menu.

## Save, restore, update

```sh
docker compose run --rm backup save            # all networks, into backups/
docker compose run --rm backup restore <file>  # puts a file of backups/ back
```

A restore replaces every network. It first saves what is there, and changes nothing if the file is damaged. To move to another computer, install NetVision there, copy the file into its `backups/` folder and restore it. A backup holds your network data: treat it as confidential.

To update, get the new version (`git pull`, or download it again over the same folder), then:

```sh
docker compose up -d --build
```

On Linux, macOS or WSL, `./scripts/update.sh` does the same more safely: it checks that the new version answers and otherwise starts the old one again. `./scripts/update.sh rollback` goes back to the version before.

Networks are kept through updates and `docker compose down`. **`docker compose down -v` deletes them.**

## How it computes

No result was checked on your network. Every number is an estimate, and the page says what it rests on:

- **Estimate**: a trained model or a load formula.
- **Physical estimate**: the radio model alone. The range includes "no change", because nothing proves the effect on a real antenna.

### The actions

| Action | Where the users go | New loads |
| --- | --- | --- |
| Inter-band balancing | the share you enter goes to the other bands of the sector, in proportion to their users | 4G: trained model. 5G: load formulas |
| Neighbor offload | the share you enter goes to the neighbors that a cell offset would reach, up to 6 dB [1] | the cell: trained model. The neighbors: load formulas |
| Uptilt of the facing cell, downtilt, tilt and power | radio model, before and after | load formulas |
| New band | at best the users spread over the bands of the sector by bandwidth, at worst nothing changes | load formulas |
| New sector | radio model, with the best direction | load formulas |
| New site | radio model, with a site in front of the cell, 350 m or more from every existing site | load formulas |

### The radio model

`antenna_model.py` finds the area where each cell is the strongest, before and after the action. Path loss is 37.6 dB per decade of distance [2]. The antenna is 65° wide [2] and 10° high [3]. The ground is flat and no value is fitted. It needs three neighbor sites on the same band. As nobody knows where the users stand, two cases are computed, spread evenly over the ground and closer to the site, and they give the two ends of the range.

### The load formulas

- A cell that **loses** users is loaded while at least one user is active, and the number of active users is Poisson (M/G/∞ queue [4]): load = 1 − exp(−active users).
- A cell that **gains** users follows a processor sharing queue [5]: active users = load ÷ (1 − load).
- In **5G** the right formula is not known, so a load in proportion to the users [6] is the other end of the range.

### The trained models

`trees.json` holds five small models: the new load in 4G and in 5G, the throughput in 4G and in 5G, and the active users in 4G. They are gradient boosted trees [7] with linear leaves [8]. They learned from measurements of a real network that are not public. The file holds only the trees: no data, no cell, no statistics. Their accuracy on another network is unknown, so check them against your own cases before you rely on them.

They refuse to answer when an effect would go the wrong way or when the share is out of their range.

### The recommendations

`recommender.py` looks for the best action for each chronic cell, one cell at a time. It is not an investment plan, and costs play no part. It tries every action with several settings, day by day, with the radio model and the load formulas. It keeps the smallest setting that solves the cell, which means fewer than 5 congested days left. Each step is tried only when the one before is not enough:

1. one action on the existing site: a setting change first, then a new band, then a new sector;
2. two actions together;
3. a new site.

An action must not congest another cell, and a congested band receives nobody. When nothing solves the cell, the action that comes closest is given. Cells with poor radio quality (median CQI below 7) or a core network fault (S1 success below 95 % with healthy RRC) get no capacity action, because capacity is not their problem.

### Sources

1. 3GPP TS 36.331, cell individual offset. The 6 dB limit is our choice.
2. 3GPP TR 36.942, path loss and horizontal antenna pattern.
3. 3GPP TR 36.814, vertical antenna pattern.
4. L. Takács, *Introduction to the Theory of Queues*, 1962.
5. L. Kleinrock, *Queueing Systems, Volume 2*, 1976.
6. I. Siomina, D. Yuan, *Analysis of Cell Load Coupling for LTE Network Planning and Optimization*, 2012, [arXiv:1201.4116](https://arxiv.org/abs/1201.4116).
7. G. Ke et al., *LightGBM*, NeurIPS 2017.
8. Y. Shi, J. Li, Z. Li, *Gradient Boosting with Piece-Wise Linear Regression Trees*, IJCAI 2019.

## What it does not do

- It covers Tunisia only: positions elsewhere are refused.
- It has no coverage map by ray tracing, no buildings and no terrain in the radio model.
- Recommendations simulate the load only, not the throughput or the radio quality.
- The effects of two actions are multiplied. Nothing proves that they do.
- It does not change anything in the real network, and it holds no costs.
- Satellite images are from 2016, at 10 m per pixel.

## How it is built

Three containers. Only the page is reachable, and only from this computer.

| Service | What it does | Where |
| --- | --- | --- |
| `web` | nginx: the page, the map files, and the way to the API and to the satellite images | `apps/web` (React, TypeScript, MapLibre GL) |
| `api` | networks, import, simulator, recommendations | `apps/api` (Python 3.12, FastAPI) |
| `db` | PostgreSQL 17 | schema in `apps/api/netvision/schema.sql` |

The map is a set of ready-made files, published as the release [`map-data-v2`](https://github.com/Rami-Troudi/Netvision/releases/tag/map-data-v2) and checked by its SHA-256 when the image is built. Without access to GitHub, serve that file yourself and build with `--build-arg MAP_DATA_URL=<address>`.

In `apps/api/netvision`: `ingest/` reads the files, `load.py` puts a network in the database and computes its recommendations, `simulator.py`, `antenna_model.py`, `trees.py` and `recommender.py` compute, `synthetic/` makes the first network. In `apps/web/src`: `noc/` is the page, `map/` the base maps, `radio/` the calls to the API.

### Work on the code

You need Node 22, pnpm 11.17.0 and [uv](https://docs.astral.sh/uv/). With NetVision running, the page with live reload is at http://localhost:5173:

```sh
pnpm install
pnpm dev
```

The checks, as GitHub runs them on every push:

```sh
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm test:e2e     # the page in a browser, with made-up answers; set PLAYWRIGHT_BASE_URL
cd apps/api && uv run ruff check . && uv run pytest -q tests/unit
```

GitHub also installs NetVision from nothing, tests the page on the synthetic network, and saves and restores a backup.

## Data and credits

The synthetic network is made up: its sites, cells and KPIs are drawn from a fixed seed, spread by the population of each delegation. This repository, its images and its map files hold no operator data. The networks you import stay in Docker volumes on your computer, and `.gitignore` keeps backups, Excel files and database copies out of Git.

| Data | Source | Licence |
| --- | --- | --- |
| Streets, roads, places | © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, extracts by [Geofabrik](https://download.geofabrik.de/) and [Protomaps](https://protomaps.com) | ODbL 1.0 |
| World outline | [Natural Earth](https://www.naturalearthdata.com) | public domain |
| Boundaries | Institut National de la Statistique (INS), through [OCHA and UNICEF on HDX](https://data.humdata.org/dataset/e47eda48-8f83-4858-b739-dbffb8a50c47) | CC BY-IGO |
| Boundaries, names | [Ministry of the Interior, open data](https://opendata.interieur.gov.tn) | CC BY 3.0 |
| Census 2014 and 2024 | [INS](https://ins.tn/en/conditions-utilisation) | INS open licence |
| Population and built-up grids, degree of urbanisation | GHSL R2023A, European Commission, Joint Research Centre | CC BY 4.0 |
| Land cover | © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium | CC BY 4.0 |
| Elevation and relief | Copernicus DEM, see below | free use with this notice |
| Satellite images | [EOxCloudless](https://cloudless.eox.at) by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017) | CC BY 4.0 |
| Map style, icons, fonts | [Protomaps](https://github.com/protomaps/basemaps), [tangrams/icons](https://github.com/tangrams/icons), Noto Sans | BSD 3-Clause, MIT, OFL 1.1 |

Elevation: Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved. The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30.

Changed or made by this project: the population grid that follows the 2024 census, the population dots (one for 1,000 people), the boundaries, adapted to the codes of the 2024 census, and all map files, which were cut to Tunisia, simplified and recolored. The files made from OpenStreetMap stay under ODbL 1.0.

The design follows the web rules of the Orange Design System.
