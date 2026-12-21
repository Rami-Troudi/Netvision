#!/usr/bin/env python3
"""Load a V3 dataset (cells.csv + cell_day.csv.gz) into netvision_v3 and run the engine.

Reads the generator's manifest.json for the dataset revision and the synthetic
flag. labels.csv is never read. The loaded dataset becomes the active one.

  DATABASE_URL=postgresql://... uv run --project apps/api python scripts/load_v3_dataset.py \
      --data data/local/v3_synthetic
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import datetime as dt
import json
import os
import sys
from collections import Counter
from dataclasses import asdict
from pathlib import Path

import asyncpg

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "api"))

from smart_capex_api.v3_engine import is_congested, recommend  # noqa: E402
from smart_capex_api.v3_io import read_cell_days, read_cells  # noqa: E402
from smart_capex_api.v3_sim import Simulator  # noqa: E402


def _alt(c) -> dict:
    data = asdict(c)
    data["helpers"] = list(c.helpers)
    return data


def _sim_columns(res) -> tuple:
    if res is None:
        return (None, None, None, None, None, [], None, None)
    return (
        json.dumps(res.params),
        res.target_congested_before,
        res.target_congested_after,
        res.net_users_recovered_month,
        res.net_gb_recovered_month,
        list(res.helpers_newly_congested),
        res.converged_days == len(res.days),
        res.max_iterations,
    )


async def load(data: Path, database_url: str) -> dict:
    manifest = json.loads((data / "manifest.json").read_text(encoding="utf-8"))
    revision = manifest["dataset_revision"]
    configs = read_cells(data / "cells.csv")
    days = read_cell_days(data / "cell_day.csv.gz")
    tech = {c.cell_key: c.technology for c in configs}
    congestion, recs = recommend(configs, days)
    sim = Simulator(configs, days)
    sims = {}
    for r in recs:
        if r.action is None:
            continue
        spec = sim.default_spec(r.cell_key, r.action.action_id, r.action.helpers)
        sims[r.cell_key] = sim.simulate(r.cell_key, spec)
    sim_days = sum(len(x.days) for x in sims.values())
    summary = {
        "cells": len(configs),
        "chronic_cells": sum(c.chronic for c in congestion.values()),
        "p0": sum(c.priority == "P0" for c in congestion.values()),
        "p1": sum(c.priority == "P1" for c in congestion.values()),
        "recommendations": sum(r.action is not None for r in recs),
        "excluded": sum(r.exclusion is not None for r in recs),
        "actions": dict(Counter(r.action.action_id for r in recs if r.action).most_common()),
        "simulation": {
            "runs": len(sims),
            "days_solved": sim_days,
            "days_converged": sum(x.converged_days for x in sims.values()),
            "max_iterations": max((x.max_iterations for x in sims.values()), default=0),
            "max_residual": max((x.max_residual for x in sims.values()), default=0.0),
            "solved": sum(x.target_congested_after < 5 for x in sims.values()),
            "creates_new_congestion": sum(bool(x.helpers_newly_congested) for x in sims.values()),
        },
    }
    validation_path = data / "validation.json"
    if validation_path.exists():
        summary["validation"] = json.loads(validation_path.read_text(encoding="utf-8"))

    conn = await asyncpg.connect(database_url)
    try:
        async with conn.transaction():
            await conn.execute(
                "DELETE FROM netvision_v3.dataset WHERE dataset_revision=$1", revision
            )
            await conn.execute(
                "INSERT INTO netvision_v3.dataset (dataset_revision, is_synthetic, period_start, "
                "period_end, manifest, engine_summary) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb)",
                revision,
                bool(manifest.get("is_synthetic", True)),
                dt.date.fromisoformat(manifest["start"]),
                dt.date.fromisoformat(manifest["end"]),
                json.dumps(manifest),
                json.dumps(summary),
            )
            await conn.execute(
                "CREATE TEMP TABLE _cfg (LIKE netvision_v3.cell_config) ON COMMIT DROP"
            )
            await conn.execute(
                "ALTER TABLE _cfg DROP COLUMN geom, ADD COLUMN lon float8, ADD COLUMN lat float8"
            )
            await conn.copy_records_to_table(
                "_cfg",
                records=[
                    (
                        revision,
                        c.cell_key,
                        c.site_id,
                        c.sector,
                        c.technology,
                        c.band,
                        c.azimuth_deg % 360,
                        c.tilt_deg,
                        c.height_m,
                        c.power_dbm,
                        c.max_power_dbm,
                        c.bandwidth_mhz,
                        c.longitude,
                        c.latitude,
                    )
                    for c in configs
                ],
            )
            await conn.execute(
                "INSERT INTO netvision_v3.cell_config SELECT dataset_revision, cell_key, site_id, "
                "sector, technology, band, azimuth_deg, tilt_deg, height_m, power_dbm, "
                "max_power_dbm, bandwidth_mhz, ST_SetSRID(ST_MakePoint(lon, lat), 4326) FROM _cfg"
            )
            sites_csv = data / "sites.csv"
            if sites_csv.exists():
                with sites_csv.open(newline="", encoding="utf-8") as fh:
                    site_rows = list(csv.DictReader(fh))
                await conn.executemany(
                    "INSERT INTO netvision_v3.site VALUES ($1,$2,$3,$4,$5,$6,$7,$8,"
                    "ST_SetSRID(ST_MakePoint($9, $10), 4326))",
                    [
                        (
                            revision,
                            s["site_id"],
                            s.get("site_name"),
                            s.get("urban_class"),
                            s.get("governorate_code"),
                            s.get("governorate_name"),
                            s.get("delegation_code"),
                            s.get("delegation_name"),
                            float(s["longitude"]),
                            float(s["latitude"]),
                        )
                        for s in site_rows
                    ],
                )
            await conn.copy_records_to_table(
                "cell_day_kpi",
                schema_name="netvision_v3",
                records=[
                    (
                        revision,
                        d.cell_key,
                        dt.date.fromisoformat(d.day),
                        d.prb,
                        d.throughput_kbps,
                        d.users,
                        d.traffic_gb,
                        d.cqi,
                        d.ta_p90_m,
                        d.s1_success,
                        d.rrc_success,
                        is_congested(tech[d.cell_key], d),
                    )
                    for d in days
                    if d.cell_key in tech
                ],
            )
            await conn.copy_records_to_table(
                "cell_congestion",
                schema_name="netvision_v3",
                records=[
                    (
                        revision,
                        k,
                        c.days_observed,
                        c.days_congested,
                        c.chronic,
                        c.priority,
                        c.mean_prb_congested,
                        c.lost_users_month,
                        c.lost_gb_month,
                        c.median_cqi,
                        c.median_ta_p90_m,
                        c.exclusion,
                    )
                    for k, c in congestion.items()
                ],
            )
            await conn.copy_records_to_table(
                "recommendation",
                schema_name="netvision_v3",
                records=[
                    (
                        revision,
                        r.cell_key,
                        r.rank,
                        r.action.action_id if r.action else None,
                        r.action.family if r.action else None,
                        r.action.label if r.action else None,
                        r.action.recovery_rate if r.action else None,
                        r.action.feasibility if r.action else None,
                        r.action.recovered_users_month if r.action else None,
                        r.action.recovered_gb_month if r.action else None,
                        list(r.action.helpers) if r.action else [],
                        r.action.reason if r.action else None,
                        json.dumps([_alt(a) for a in r.alternatives]),
                        r.exclusion,
                        *_sim_columns(sims.get(r.cell_key)),
                    )
                    for r in recs
                ],
            )
            await conn.execute(
                "INSERT INTO netvision_v3.active_dataset (singleton, dataset_revision) "
                "VALUES (true, $1) ON CONFLICT (singleton) DO UPDATE SET "
                "dataset_revision=EXCLUDED.dataset_revision, activated_at=now()",
                revision,
            )
        await conn.execute("ANALYZE netvision_v3.cell_day_kpi")
        await conn.execute("ANALYZE netvision_v3.recommendation")
    finally:
        await conn.close()
    return {"dataset_revision": revision, **summary}


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--data", default=str(ROOT / "data" / "local" / "v3_synthetic"))
    p.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    args = p.parse_args()
    if not args.database_url:
        p.error("--database-url or DATABASE_URL is required")
    print(json.dumps(asyncio.run(load(Path(args.data), args.database_url)), indent=2))


if __name__ == "__main__":
    main()
