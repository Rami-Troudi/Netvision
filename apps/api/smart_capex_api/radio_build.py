"""Build the V3 Radio assessment, neighbours and recommendations for the active revision.

    DATABASE_URL=postgresql://... python -m smart_capex_api.radio_build [--revision R]

Reads the busy-hour rows of the last 28 days, the cell configuration and the site
coordinates, runs ``radio_recommender`` and replaces the revision's rows in
orange.radio_cell_assessment, orange.radio_neighbour and orange.radio_recommendation.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import time
from collections import defaultdict
from datetime import timedelta

import asyncpg

from .radio_recommender import HORIZON, KIND, WINDOW_DAYS, CellInput, DayRow, run

METRIC_FIELDS = {  # DayRow field -> metric suffix after the 4g_/5g_ prefix
    "prb": "dl_prb",
    "thr_mbps": "dl_throughput",
    "users": "active_dl_users",
    "bh_traffic_gb": "bh_dl_traffic",
    "day_traffic_gb": "dl_traffic",
    "ta_m": "ta",
    "cqi": "reported_cqi",
    "setup_success": "call_setup_success",
    "rrc_success": "rrc_success",
    "ul_interference_dbm": "ul_interference",
}


async def load(conn: asyncpg.Connection, revision: str) -> tuple[list[CellInput], object, object]:
    end = await conn.fetchval(
        "SELECT max(observed_at) FROM orange.cell_performance WHERE revision=$1", revision
    )
    if end is None:
        raise SystemExit(f"revision {revision} has no performance rows")
    start = end - timedelta(days=WINDOW_DAYS - 1)
    rows = await conn.fetch(
        """SELECT c.cell_key, c.technology, c.site_code, cc.band, cc.sector, cc.azimuth_deg,
                  coalesce(cc.tilt_mech_deg, 0) + coalesce(cc.tilt_elec_deg, 0) AS tilt_deg,
                  cc.max_power_dbm, s.latitude, s.longitude
             FROM orange.cell c
             LEFT JOIN orange.cell_config cc
               ON cc.revision = c.revision AND cc.cell_key = c.cell_key
             LEFT JOIN LATERAL (
                 SELECT latitude, longitude FROM orange.site_snapshot ss
                  WHERE ss.revision = c.revision AND ss.site_code = c.site_code
                  ORDER BY snapshot_month DESC LIMIT 1) s ON true
            WHERE c.revision = $1""",
        revision,
    )
    cells = {
        r["cell_key"]: CellInput(
            cell_key=r["cell_key"],
            technology=r["technology"],
            site_code=r["site_code"],
            band=r["band"],
            sector=r["sector"],
            azimuth_deg=r["azimuth_deg"],
            tilt_deg=r["tilt_deg"] if r["band"] is not None else None,
            max_power_dbm=r["max_power_dbm"],
            lat=r["latitude"],
            lon=r["longitude"],
        )
        for r in rows
    }
    days: dict[str, list[tuple]] = defaultdict(list)
    async with conn.transaction():
        cursor = conn.cursor(
            """SELECT cell_key, technology, observed_at, metrics FROM orange.cell_performance
                WHERE revision=$1 AND observed_at BETWEEN $2 AND $3""",
            revision,
            start,
            end,
            prefetch=20000,
        )
        async for r in cursor:
            metrics = r["metrics"] if isinstance(r["metrics"], dict) else json.loads(r["metrics"])
            prefix = "5g" if r["technology"] == "5G" else "4g"
            values = {}
            for field, suffix in METRIC_FIELDS.items():
                m = metrics.get(f"{prefix}_{suffix}")
                values[field] = (
                    float(m["value"])
                    if isinstance(m, dict) and m.get("value") is not None
                    else None
                )
            days[r["cell_key"]].append((r["observed_at"], DayRow(**values)))
    for key, series in days.items():
        if key in cells:
            cells[key].days = [row for _, row in sorted(series, key=lambda t: t[0])]
    return list(cells.values()), start.date(), end.date()


async def write(conn, revision, start, end, assessments, neighbours, recs) -> None:
    async with conn.transaction():
        for table in ("radio_recommendation", "radio_neighbour", "radio_cell_assessment"):
            await conn.execute(f"DELETE FROM orange.{table} WHERE revision=$1", revision)
        await conn.copy_records_to_table(
            "radio_cell_assessment",
            schema_name="orange",
            records=[
                (
                    revision,
                    a.cell_key,
                    a.technology,
                    start,
                    end,
                    a.days_observed,
                    a.congested_days,
                    a.chronic,
                    a.priority,
                    a.prb_p95,
                    a.headroom_pct,
                    a.congested_prb,
                    a.congested_throughput_mbps,
                    a.congested_users,
                    a.ue_affected,
                    a.gb_lost_month,
                    a.ta_median_m,
                    a.cqi_median,
                    a.overshoot,
                    a.coverage_limited,
                    a.core_limited,
                )
                for a in assessments.values()
            ],
            columns=[
                "revision",
                "cell_key",
                "technology",
                "window_start",
                "window_end",
                "days_observed",
                "congested_days",
                "chronic",
                "priority",
                "prb_p95",
                "headroom_pct",
                "congested_prb",
                "congested_throughput_mbps",
                "congested_users",
                "ue_affected",
                "gb_lost_month",
                "ta_median_m",
                "cqi_median",
                "overshoot",
                "coverage_limited",
                "core_limited",
            ],
        )
        await conn.copy_records_to_table(
            "radio_neighbour",
            schema_name="orange",
            records=[
                (
                    revision,
                    n.cell_key,
                    n.neighbour_cell_key,
                    n.relation,
                    n.distance_m,
                    n.neighbour_prb_p95,
                    n.has_headroom,
                )
                for n in {
                    (n.cell_key, n.neighbour_cell_key, n.relation): n for n in neighbours
                }.values()
            ],
            columns=[
                "revision",
                "cell_key",
                "neighbour_cell_key",
                "relation",
                "distance_m",
                "neighbour_prb_p95",
                "has_headroom",
            ],
        )
        await conn.copy_records_to_table(
            "radio_recommendation",
            schema_name="orange",
            records=[
                (
                    revision,
                    r.cell_key,
                    r.action,
                    KIND[r.action],
                    HORIZON[r.action],
                    r.is_primary,
                    r.recovery_rate,
                    r.ue_recovered,
                    r.gb_recovered_month,
                    r.after_prb,
                    r.clears_congestion,
                    r.national_rank,
                    json.dumps(r.rationale, default=str),
                )
                for r in recs
            ],
            columns=[
                "revision",
                "cell_key",
                "action",
                "kind",
                "horizon",
                "is_primary",
                "recovery_rate",
                "ue_recovered",
                "gb_recovered_month",
                "after_prb",
                "clears_congestion",
                "national_rank",
                "rationale",
            ],
        )
    for table in ("radio_cell_assessment", "radio_neighbour", "radio_recommendation"):
        await conn.execute(f"ANALYZE orange.{table}")


async def main_async(args) -> None:
    conn = await asyncpg.connect(os.environ["DATABASE_URL"])
    try:
        revision = args.revision or await conn.fetchval(
            "SELECT revision FROM orange_meta.active_publication"
        )
        if not revision:
            raise SystemExit("no active revision")
        t0 = time.time()
        cells, start, end = await load(conn, revision)
        t1 = time.time()
        assessments, neighbours, recs = run(cells)
        t2 = time.time()
        await write(conn, revision, start, end, assessments, neighbours, recs)
        primaries = [r for r in recs if r.is_primary]
        by_action = defaultdict(int)
        for r in primaries:
            by_action[r.action] += 1
        print(
            json.dumps(
                {
                    "revision": revision,
                    "window": [str(start), str(end)],
                    "cells": len(cells),
                    "chronic": sum(a.chronic for a in assessments.values()),
                    "priority": {
                        p: sum(a.priority == p for a in assessments.values())
                        for p in ("P0", "P1", "P2")
                    },
                    "excluded": {
                        "core_limited": sum(
                            a.core_limited and a.chronic for a in assessments.values()
                        ),
                        "coverage_limited": sum(
                            a.coverage_limited and a.chronic for a in assessments.values()
                        ),
                    },
                    "neighbours": len(neighbours),
                    "primary_actions": dict(by_action),
                    "seconds": {
                        "load": round(t1 - t0, 1),
                        "rules": round(t2 - t1, 1),
                        "write": round(time.time() - t2, 1),
                    },
                },
                indent=1,
            )
        )
    finally:
        await conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--revision")
    asyncio.run(main_async(parser.parse_args()))


if __name__ == "__main__":
    main()
