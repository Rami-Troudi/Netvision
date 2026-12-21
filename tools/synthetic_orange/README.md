# Synthetic Orange-like network

Generates a fake 4G/5G radio network that has the statistical shape of a real
operator network, checks it, and publishes it into NetVision so the sites
layer and the Radio tab can be developed and demonstrated without real data.

Every value is generated. Identifiers use invented prefixes that start with `Q`.
The calibration targets (aggregate quantiles, correlations and shares only) are
kept outside this repository and passed in with `--targets`.

## Steps

All commands run in WSL with a Python that has numpy, scipy, pyarrow and asyncpg.

1. Export candidate positions from the local database (census population and
   imada geometry, both already in NetVision):

   ```
   docker exec -i smart-capex-stage1-postgres-1 psql -q -U smart_capex -d smart_capex \
     < export_geography.sql > ~/netvision-synth/geography.csv
   ```

2. Generate and validate a profile (`S` one governorate, `M` the whole country,
   `L` the whole country over six months):

   ```
   bash run.sh <targets.json> S
   ```

   Output goes to `~/netvision-synth/<profile>`: hourly KPIs as Parquet, the
   inventory and OMC snapshot as CSV, the hidden best-action labels in `truth/`
   and `validation.json`. The script exits non-zero if any check fails.

3. Publish it into the local stack:

   ```
   bash ingest.sh ~/netvision-synth/S
   ```

   This creates the revision `synthetic-orange-<profile>-s<seed>-<hash>`,
   removes earlier synthetic revisions and makes the new one active. It refuses
   to replace an active real revision unless `--replace-real` is given.

## What the map shows

The Radio tab reads one row per cell and day: load, throughput, users and
quality from the busy hour (the hour of most DL traffic), traffic as the day's
total, throughput in Mbps. The full hourly series stays in the Parquet files.
Revisions published by this tool are labelled as synthetic in the API and UI.

OMC parameters (tilt, height, power, azimuth) are engineering defaults, not
measured values.

The identifier-collision check against a real inventory is not part of this
tool. It must run where that inventory lives.

## Recommendations (V3 rules)

`radio_build.sh` runs `python -m smart_capex_api.radio_build`, which fills the
congestion, neighbour, sector-settings and recommendation tables for the active
revision. The API serves them at `/api/v1/radio/recommendations` and
`/api/v1/radio/cells/{cell_key}`. `score.sh` compares them with the hidden
labels: 48.5% exact action, 60% action family. The thresholds were tuned on
synthetic data and need rechecking on real data.

The raster service can run without S3: add `compose.local-store.yaml`, which
reads objects from `${STAGE7_BUNDLE_ROOT}/objects`.
