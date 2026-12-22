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
import multiprocessing
import os
import sys
from collections import Counter
from dataclasses import asdict
from pathlib import Path

import asyncpg

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "api"))

from smart_capex_api.capex_model import LEARNED_ACTIONS  # noqa: E402
from smart_capex_api.opex_model import OPEX_ACTIONS  # noqa: E402
from smart_capex_api.v3_engine import (  # noqa: E402
    ACTION_PRIORS,  # noqa: E402
    is_congested,
    recommend,
)
from smart_capex_api.v3_io import read_cell_days, read_cells  # noqa: E402
from smart_capex_api.v3_sim import (  # noqa: E402
    SIM_ACTIONS,
    Simulator,
    action_blocker,
    advised_action,
    compare_action,
)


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


def _advise(sim: Simulator, configs_by_key: dict, by_site: dict, r) -> tuple:
    """Simulate every applicable action for a recommendation and keep the advised one."""
    cell = configs_by_key[r.cell_key]
    site_cells = [configs_by_key[k] for k in by_site[cell.site_id] if k != r.cell_key]
    listed = {c.action_id: c for c in [r.action, *r.alternatives] if c is not None}
    outcomes = {}
    for action_id in SIM_ACTIONS:
        # PRB only, or not validated: no days or chance to compare
        if action_id in (*LEARNED_ACTIONS, *OPEX_ACTIONS):
            continue
        cand = listed.get(action_id)
        helpers = list(cand.helpers) if cand else []
        if action_blocker(cell, site_cells, action_id, helpers if cand else None) is None:
            outcomes[action_id] = compare_action(sim, r.cell_key, action_id, helpers, runs=4)
    best = advised_action(outcomes)
    # Never advise a later CAPEX rung while an earlier, uncompared one applies.
    if best == "add_sector" and any(
        action_blocker(cell, site_cells, a, list(listed[a].helpers) if a in listed else None)
        is None
        for a in ("add_band", *OPEX_ACTIONS)
    ):
        best = None
    if best is None:
        return (None, None, None, None, None, None, [])
    o = outcomes[best]
    family, _rate, label = ACTION_PRIORS[best]
    return (best, label, family, o.days_after, o.net_users_month, o.p_solved, o.newly_congested)


_SHARED: dict = {}


def _advise_one(index: int) -> tuple:
    sim, configs_by_key, by_site, recs = _SHARED["args"]
    return _advise(sim, configs_by_key, by_site, recs[index])


def _advise_all(sim: Simulator, configs_by_key: dict, by_site: dict, recs: list) -> dict:
    """Advised action per recommendation, in parallel processes where fork exists."""
    _SHARED["args"] = (sim, configs_by_key, by_site, recs)
    workers = max(1, (os.cpu_count() or 1))
    if workers == 1 or "fork" not in multiprocessing.get_all_start_methods():
        rows = [_advise_one(i) for i in range(len(recs))]
    else:
        with multiprocessing.get_context("fork").Pool(workers) as pool:
            rows = pool.map(_advise_one, range(len(recs)), chunksize=16)
    return {r.cell_key: row for r, row in zip(recs, rows, strict=True)}


async def load(data: Path, database_url: str, advise: bool = False) -> dict:
    manifest = json.loads((data / "manifest.json").read_text(encoding="utf-8"))
    revision = manifest["dataset_revision"]
    configs = read_cells(data / "cells.csv")
    days = read_cell_days(data / "cell_day.csv.gz")
    tech = {c.cell_key: c.technology for c in configs}
    if not any(d.cell_key in tech and d.prb is not None for d in days):
        # It would replace the active network with an empty map.
        sys.exit(f"no measured cell in {data}: nothing was loaded")
    congestion, recs = recommend(configs, days)
    sim = Simulator(configs, days)
    sims = {}
    for r in recs:
        if r.action is None or r.action.action_id in (*LEARNED_ACTIONS, *OPEX_ACTIONS):
            continue
        spec = sim.default_spec(r.cell_key, r.action.action_id, r.action.helpers)
        sims[r.cell_key] = sim.simulate(r.cell_key, spec)
    sim_days = sum(len(x.days) for x in sims.values())
    configs_by_key = {c.cell_key: c for c in configs}
    by_site: dict[str, list[str]] = {}
    for c in configs:
        by_site.setdefault(c.site_id, []).append(c.cell_key)
    advised = (
        _advise_all(sim, configs_by_key, by_site, [r for r in recs if r.action]) if advise else {}
    )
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
        "advice": None
        if not advise
        else {
            "cells": len(advised),
            "differs_from_rules": sum(
                a[0] != r.action.action_id for r in recs if r.action and (a := advised[r.cell_key])
            ),
            "solves": sum(
                1 for a in advised.values() if a[5] is not None and a[5] >= 0.5 and not a[6]
            ),
            "by_action": dict(Counter(a[0] for a in advised.values() if a[0]).most_common()),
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
                        *advised.get(r.cell_key, (None, None, None, None, None, None, [])),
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
    p.add_argument(
        "--advise",
        action="store_true",
        help="also simulate every applicable action per cell and store the best (slow: minutes)",
    )
    args = p.parse_args()
    if not args.database_url:
        p.error("--database-url or DATABASE_URL is required")
    print(json.dumps(asyncio.run(load(Path(args.data), args.database_url, args.advise)), indent=2))


if __name__ == "__main__":
    main()
