"""Load a V3 network (cells.csv + cell_day.csv.gz) into netvision_v3 and run the engine.

Reads manifest.json for the dataset revision and the synthetic flag. The loaded
network becomes the active one; the others stay in the database. Used by
``scripts/load_v3_dataset.py`` and by the import page.
"""

from __future__ import annotations

import csv
import datetime as dt
import json
from collections import Counter
from dataclasses import asdict
from pathlib import Path

import asyncpg

from .recommender import recommend
from .v3_engine import is_congested
from .v3_io import read_cell_days, read_cells

RECOMMENDATION_COLUMNS = (
    *("dataset_revision", "cell_key", "rank", "action_id", "family", "label"),
    *("recovery_rate", "feasibility", "recovered_users_month", "recovered_gb_month"),
    *("helper_cells", "reason", "alternatives", "exclusion", "sim_params"),
    *("sim_target_days_before", "sim_target_days_after", "sim_net_users_month"),
    *("sim_net_gb_month", "sim_newly_congested"),
)


class EmptyNetwork(ValueError):
    """No cell has a measure: loading it would replace the active network with an empty map."""


def _assumed(path: Path) -> dict[str, list[str]]:
    """Values the import filled in for lack of a source, by cell."""
    with path.open(newline="", encoding="utf-8") as fh:
        return {
            row["cell_key"]: row["assumed"].split("|")
            for row in csv.DictReader(fh)
            if row.get("assumed")
        }


def _alt(c) -> dict:
    data = asdict(c)
    data["helpers"] = list(c.helpers)
    return data


def _sim_columns(action) -> tuple:
    if action is None:
        return (None, None, None, None, None, [])
    params = {**action.setting, "days_after_range": action.days_after_range}
    return (
        json.dumps(params),
        action.days_before,
        action.days_after,
        action.recovered_users_month,
        action.recovered_gb_month,
        list(action.overloads),
    )


async def load(data: Path, database_url: str) -> dict:
    manifest = json.loads((data / "manifest.json").read_text(encoding="utf-8"))
    revision = manifest["dataset_revision"]
    configs = read_cells(data / "cells.csv")
    days = read_cell_days(data / "cell_day.csv.gz")
    tech = {c.cell_key: c.technology for c in configs}
    if not any(d.cell_key in tech and d.prb is not None for d in days):
        raise EmptyNetwork(f"no measured cell in {data}: nothing was loaded")
    assumed = _assumed(data / "cells.csv")
    congestion, recs = recommend(configs, days)
    summary = {
        "cells": len(configs),
        "chronic_cells": sum(c.chronic for c in congestion.values()),
        "p0": sum(c.priority == "P0" for c in congestion.values()),
        "p1": sum(c.priority == "P1" for c in congestion.values()),
        "recommendations": sum(r.action is not None for r in recs),
        "excluded": sum(r.exclusion is not None for r in recs),
        "actions": dict(Counter("+".join(r.action.steps) for r in recs if r.action).most_common()),
        "simulation": {
            "solved": sum(r.action.tier <= 1 for r in recs if r.action),
            "creates_new_congestion": sum(bool(r.action.overloads) for r in recs if r.action),
        },
    }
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
                "ALTER TABLE _cfg DROP COLUMN geom, DROP COLUMN assumed, "
                "ADD COLUMN lon float8, ADD COLUMN lat float8, ADD COLUMN assumed text[]"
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
                        assumed.get(c.cell_key, []),
                    )
                    for c in configs
                ],
            )
            await conn.execute(
                "INSERT INTO netvision_v3.cell_config (dataset_revision, cell_key, site_id, "
                "sector, technology, band, azimuth_deg, tilt_deg, height_m, power_dbm, "
                "max_power_dbm, "
                "bandwidth_mhz, geom, assumed) SELECT dataset_revision, cell_key, site_id, "
                "sector, technology, band, azimuth_deg, tilt_deg, height_m, power_dbm, "
                "max_power_dbm, bandwidth_mhz, ST_SetSRID(ST_MakePoint(lon, lat), 4326), "
                "assumed FROM _cfg"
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
                            s.get("site_name") or None,
                            s.get("urban_class") or None,
                            s.get("governorate_code") or None,
                            s.get("governorate_name") or None,
                            s.get("delegation_code") or None,
                            s.get("delegation_name") or None,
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
                columns=RECOMMENDATION_COLUMNS,
                records=[
                    (
                        revision,
                        r.cell_key,
                        r.rank,
                        r.action.action_id if r.action else None,
                        r.action.family if r.action else None,
                        r.action.label if r.action else None,
                        r.action.recovery_rate if r.action else None,
                        None,  # feasibility: no longer used
                        r.action.recovered_users_month if r.action else None,
                        r.action.recovered_gb_month if r.action else None,
                        list(r.action.helpers) if r.action else [],
                        r.action.reason if r.action else None,
                        json.dumps([_alt(a) for a in r.alternatives]),
                        r.exclusion,
                        *_sim_columns(r.action),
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
        # Without fresh statistics the first page takes over 30 s on a full network.
        for table in ("cell_config", "site", "cell_day_kpi", "cell_congestion", "recommendation"):
            await conn.execute(f"ANALYZE netvision_v3.{table}")
    finally:
        await conn.close()
    return {"dataset_revision": revision, **summary}
