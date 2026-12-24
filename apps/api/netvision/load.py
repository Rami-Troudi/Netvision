"""Loads a network into the database and runs the recommendation engine.

A network is a folder: ``manifest.json``, ``sites.csv``, ``cells.csv`` and
``cell_day.csv.gz``. The import page and the synthetic network both write one. The
loaded network goes on the map; the others stay in the database.
"""

from __future__ import annotations

import csv
import datetime as dt
import gzip
import json
import math
from collections import Counter
from collections.abc import Iterator
from dataclasses import asdict, astuple, fields, replace
from pathlib import Path

import asyncpg

from .engine import CellConfig, CellDay, is_congested
from .recommender import ActionCandidate, recommend

TABLES = ("site", "cell_config", "cell_day_kpi", "cell_congestion", "recommendation")
CELL = tuple(f.name for f in fields(CellConfig))
DAY = tuple(f.name for f in fields(CellDay))
CONGESTION = (
    *("cell_key", "days_observed", "days_congested", "chronic", "priority"),
    *("mean_prb_congested", "lost_users_month", "lost_gb_month"),
    *("median_cqi", "median_ta_p90_m", "exclusion"),
)
SITE = ("site_id", "site_name", "governorate_name", "delegation_name")
RECOMMENDATION = (
    *("cell_key", "rank", "exclusion", "action_id", "family", "label", "recovery_rate"),
    *("recovered_users_month", "recovered_gb_month", "helper_cells", "reason", "setting"),
    *("days_before", "days_after", "days_after_range", "overloads", "alternatives"),
)


class EmptyNetwork(ValueError):
    """No cell has a measure: loading it would replace the active network with an empty map."""


def _rows(path: Path) -> Iterator[dict[str, str]]:
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", newline="", encoding="utf-8") as fh:
        yield from csv.DictReader(fh)


def _number(value: str | None) -> float | None:
    try:
        number = float(value or "")
    except ValueError:
        return None
    return number if math.isfinite(number) else None  # NaN is a missing value too


def read_cells(path: Path) -> list[CellConfig]:
    text = ("cell_key", "site_id", "technology", "band")
    return [
        CellConfig(
            **{k: row[k] for k in text},
            sector=int(row["sector"]),
            **{k: float(row[k]) for k in CELL if k not in (*text, "sector")},
        )
        for row in _rows(path)
    ]


def read_cell_days(path: Path) -> list[CellDay]:
    return [
        CellDay(row["cell_key"], row["day"], *(_number(row.get(k)) for k in DAY[2:]))
        for row in _rows(path)
    ]


def _stored(action: ActionCandidate | None) -> tuple:
    if action is None:
        return (None, None, None, None, None, None, [], None, "{}", None, None, None, [])
    return (
        *(action.action_id, action.family, action.label, action.recovery_rate),
        *(action.recovered_users_month, action.recovered_gb_month),
        *(list(action.helpers), action.reason, json.dumps(action.setting)),
        *(action.days_before, action.days_after, action.days_after_range),
        list(action.overloads),
    )


async def load(data: Path, database_url: str) -> dict:
    manifest = json.loads((data / "manifest.json").read_text(encoding="utf-8"))
    revision = manifest["dataset_revision"]
    configs = [replace(c, azimuth_deg=c.azimuth_deg % 360) for c in read_cells(data / "cells.csv")]
    technology = {c.cell_key: c.technology for c in configs}
    days = [d for d in read_cell_days(data / "cell_day.csv.gz") if d.cell_key in technology]
    if not any(d.prb is not None for d in days):
        raise EmptyNetwork(f"no measured cell in {data}: nothing was loaded")
    assumed = {r["cell_key"]: r["assumed"].split("|") for r in _rows(data / "cells.csv")
               if r.get("assumed")}  # fmt: skip
    congestion, recs = recommend(configs, days)
    advised = [r.action for r in recs if r.action]
    summary = {
        "cells": len(configs),
        "chronic_cells": sum(c.chronic for c in congestion.values()),
        "recommendations": len(advised),
        "excluded": sum(r.exclusion is not None for r in recs),
        "actions": dict(Counter("+".join(a.steps) for a in advised).most_common()),
        "solved": sum(a.tier <= 1 for a in advised),
    }
    records = {
        "site": (
            (*SITE, "longitude", "latitude"),
            [
                (*(s.get(k) or None for k in SITE), float(s["longitude"]), float(s["latitude"]))
                for s in _rows(data / "sites.csv")
            ],
        ),
        "cell_config": (
            (*CELL, "assumed"),
            [(*astuple(c), assumed.get(c.cell_key, [])) for c in configs],
        ),
        "cell_day_kpi": (
            (*DAY, "congested"),
            [
                (
                    d.cell_key,
                    dt.date.fromisoformat(d.day),
                    *(getattr(d, k) for k in DAY[2:]),
                    is_congested(technology[d.cell_key], d),
                )
                for d in days
            ],
        ),
        "cell_congestion": (
            CONGESTION,
            [(key, *(getattr(c, k) for k in CONGESTION[1:])) for key, c in congestion.items()],
        ),
        "recommendation": (
            RECOMMENDATION,
            [
                (
                    *(r.cell_key, r.rank, r.exclusion, *_stored(r.action)),
                    json.dumps([asdict(a) for a in r.alternatives]),
                )
                for r in recs
            ],
        ),
    }
    conn = await asyncpg.connect(database_url)
    try:
        async with conn.transaction():
            await conn.execute("DELETE FROM netvision.dataset WHERE dataset_revision=$1", revision)
            await conn.execute(
                "INSERT INTO netvision.dataset (dataset_revision, is_synthetic, period_start, "
                "period_end, manifest, engine_summary) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb)",
                revision,
                bool(manifest["is_synthetic"]),
                dt.date.fromisoformat(manifest["start"]),
                dt.date.fromisoformat(manifest["end"]),
                json.dumps(manifest),
                json.dumps(summary),
            )
            for table, (columns, rows) in records.items():
                await conn.copy_records_to_table(
                    table,
                    schema_name="netvision",
                    columns=("dataset_revision", *columns),
                    records=((revision, *row) for row in rows),
                )
            await conn.execute(
                "INSERT INTO netvision.active_dataset (dataset_revision) VALUES ($1) "
                "ON CONFLICT (singleton) DO UPDATE SET "
                "dataset_revision=EXCLUDED.dataset_revision, activated_at=now()",
                revision,
            )
        # Without fresh statistics the first page takes over 30 s on a full network.
        for table in TABLES:
            await conn.execute(f"ANALYZE netvision.{table}")
    finally:
        await conn.close()
    return {"dataset_revision": revision, **summary}
