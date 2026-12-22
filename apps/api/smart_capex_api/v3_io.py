"""Readers for the V3 cell configuration and busy-hour KPI CSV contract."""

from __future__ import annotations

import csv
import gzip
import math
from collections.abc import Iterator
from pathlib import Path

from .v3_engine import CellConfig, CellDay


def _num(value: str | None) -> float | None:
    if value is None or value == "":
        return None
    try:
        number = float(value)
    except ValueError:
        return None
    return number if math.isfinite(number) else None  # NaN is a missing value too


def iter_cells(path: Path) -> Iterator[CellConfig]:
    with path.open(newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            yield CellConfig(
                cell_key=row["cell_key"],
                site_id=row["site_id"],
                sector=int(row["sector"]),
                technology=row["technology"],
                band=row["band"],
                azimuth_deg=float(row["azimuth_deg"]),
                tilt_deg=float(row["tilt_deg"]),
                height_m=float(row["height_m"]),
                power_dbm=float(row["power_dbm"]),
                max_power_dbm=float(row["max_power_dbm"]),
                bandwidth_mhz=float(row["bandwidth_mhz"]),
                longitude=float(row["longitude"]),
                latitude=float(row["latitude"]),
            )


def iter_cell_days(path: Path) -> Iterator[CellDay]:
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            yield CellDay(
                cell_key=row["cell_key"],
                day=row["day"],
                prb=_num(row.get("prb")),
                throughput_kbps=_num(row.get("throughput_kbps")),
                users=_num(row.get("users")),
                traffic_gb=_num(row.get("traffic_gb")),
                cqi=_num(row.get("cqi")),
                ta_p90_m=_num(row.get("ta_p90_m")),
                s1_success=_num(row.get("s1_success")),
                rrc_success=_num(row.get("rrc_success")),
            )


def read_cells(path: Path) -> list[CellConfig]:
    return list(iter_cells(path))


def read_cell_days(path: Path) -> list[CellDay]:
    return list(iter_cell_days(path))
