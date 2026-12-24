"""A small made-up network shared by the tests."""

from __future__ import annotations

from smart_capex_api.v3_engine import CellConfig, CellDay

DAYS = [f"2026-12-{d:02d}" for d in range(1, 15)]


def _site(site: str, lon: float, lat: float, az0: float, bands=("L800", "L1800")):
    cells = []
    for s in range(3):
        for b in bands:
            cells.append(
                CellConfig(
                    f"{site}-S{s + 1}-{b}",
                    site,
                    s + 1,
                    "4G",
                    b,
                    (az0 + 120 * s) % 360,
                    4.0,
                    30.0,
                    43.0,
                    46.0,
                    10.0 if b == "L800" else 20.0,
                    lon,
                    lat,
                )
            )
    return cells


def _network():
    cells = _site("A", 10.0, 36.0, 0.0) + _site("B", 10.0, 36.012, 180.0)
    days = []
    for c in cells:
        for d in DAYS:
            if c.cell_key == "A-S1-L1800":
                days.append(CellDay(c.cell_key, d, 92.0, 1_200.0, 7.0, 30.0, 10.0, 300.0))
            elif c.cell_key in ("A-S1-L800", "B-S1-L1800"):
                days.append(CellDay(c.cell_key, d, 30.0, 9_000.0, 2.0, 8.0, 10.0, 300.0))
            else:
                days.append(CellDay(c.cell_key, d, 55.0, 5_000.0, 3.0, 15.0, 10.0, 300.0))
    return cells, days
