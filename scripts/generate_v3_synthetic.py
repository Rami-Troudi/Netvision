#!/usr/bin/env python3
"""Generate a seeded synthetic radio network for NetVision V3.

Everything written here is SYNTHETIC. It takes the synthetic site inventory
(data/mock/current_network/tunisia_sites_v2.csv, not in this repository) or,
without that file, makes up a site list (see made_up_sites.py). It adds sectors,
cells per band, an OMC-like configuration snapshot (azimuth, tilt, height,
power, bandwidth) and 28 days of busy-hour 4G/5G KPIs per cell.

A share of sites receives a planted congestion scenario whose best action is
known. Those answers go to labels.csv, which the recommendation engine never
reads; scripts/score_v3_recommendations.py compares the two.

Outputs (default data/local/v3_synthetic/, git-ignored):
  sites.csv, cells.csv, cell_day.csv.gz, labels.csv, manifest.json
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import gzip
import hashlib
import json
import math
import random
import sys
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "api"))

from made_up_sites import made_up_sites  # noqa: E402
from smart_capex_api.v3_engine import (  # noqa: E402
    CellConfig,
    angle_diff,
    bearing_deg,
    distance_m,
)

BEAM_HALF_ANGLE = 60.0
NEIGHBOUR_MAX_SITES = 6
NEIGHBOUR_RADIUS_FACTOR = 2.5
NEIGHBOUR_RADIUS_MIN_M = 1_500.0
GENERATOR_REVISION = "netvision-v3-synthetic-1"
SITES_CSV = ROOT / "data" / "mock" / "current_network" / "tunisia_sites_v2.csv"

BANDWIDTH = {
    "L800": 10.0,
    "L1800": 20.0,
    "L2100": 15.0,
    "L2600": 20.0,
    "L2300T": 20.0,
    "N3500": 100.0,
}
MAX_POWER = {
    "L800": 43.0,
    "L1800": 46.0,
    "L2100": 46.0,
    "L2600": 46.0,
    "L2300T": 46.0,
    "N3500": 53.0,
}
TECH = {b: ("5G" if b.startswith("N") else "4G") for b in BANDWIDTH}
# Band presence probability by urban class.
BAND_PROB = {
    "DENSE_URBAN": {
        "L800": 0.55,
        "L1800": 1.0,
        "L2100": 0.9,
        "L2600": 0.75,
        "L2300T": 0.25,
        "N3500": 0.22,
    },
    "URBAN": {"L800": 0.7, "L1800": 1.0, "L2100": 0.8, "L2600": 0.5, "L2300T": 0.15, "N3500": 0.08},
    "PERI_URBAN": {
        "L800": 0.85,
        "L1800": 1.0,
        "L2100": 0.6,
        "L2600": 0.25,
        "L2300T": 0.05,
        "N3500": 0.0,
    },
    "RURAL": {
        "L800": 0.95,
        "L1800": 0.95,
        "L2100": 0.35,
        "L2600": 0.05,
        "L2300T": 0.0,
        "N3500": 0.0,
    },
    "SPARSE_RURAL": {
        "L800": 1.0,
        "L1800": 0.85,
        "L2100": 0.2,
        "L2600": 0.0,
        "L2300T": 0.0,
        "N3500": 0.0,
    },
}
LOAD_TARGET = {
    "DENSE_URBAN": 40.0,
    "URBAN": 35.0,
    "PERI_URBAN": 28.0,
    "RURAL": 21.0,
    "SPARSE_RURAL": 14.0,
}
HEIGHT = {
    "DENSE_URBAN": (22, 35),
    "URBAN": (24, 36),
    "PERI_URBAN": (28, 40),
    "RURAL": (30, 45),
    "SPARSE_RURAL": (35, 50),
}
SCENARIOS = (
    "interband_balancing",
    "neighbour_offload",
    "uptilt_facing",
    "downtilt",
    "tilt_power",
    "add_band",
    "add_sector",
    "new_site",
    "exclude_coverage",
    "exclude_core",
)
SCENARIO_WEIGHTS = (18, 16, 10, 9, 8, 12, 10, 5, 7, 5)
MIN_PLANTED_DAYS = 6
"""A planted cell is congested on at least this many days, more than the chronic limit."""
OPEX_4G = ("L800", "L1800", "L2100", "L2600")



@dataclass
class SiteIndex:
    """Site positions, nearest-site distances and neighbour lists."""

    positions: dict[str, tuple[float, float]]
    neighbours: dict[str, list[tuple[str, float]]]
    nearest_m: dict[str, float]

    @classmethod
    def build(cls, cells: Iterable[CellConfig]) -> SiteIndex:
        positions: dict[str, tuple[float, float]] = {}
        for cell in cells:
            positions.setdefault(cell.site_id, (cell.longitude, cell.latitude))
        # Grid bucket (~0.05 deg) to keep the neighbour search near-linear.
        step = 0.05
        buckets: dict[tuple[int, int], list[str]] = defaultdict(list)
        for site, (lon, lat) in positions.items():
            buckets[(int(lon // step), int(lat // step))].append(site)
        neighbours: dict[str, list[tuple[str, float]]] = {}
        nearest: dict[str, float] = {}
        for site, (lon, lat) in positions.items():
            bx, by = int(lon // step), int(lat // step)
            # A ring of n grid cells holds every site closer than n steps, not further.
            step_m = step * 111_000.0 * math.cos(math.radians(abs(lat) + step))
            found: list[tuple[str, float]] = []
            ring = 1
            while True:
                found = []
                for dx in range(-ring, ring + 1):
                    for dy in range(-ring, ring + 1):
                        for other in buckets.get((bx + dx, by + dy), ()):
                            if other == site:
                                continue
                            olon, olat = positions[other]
                            found.append((other, distance_m(lon, lat, olon, olat)))
                found.sort(key=lambda item: item[1])
                enough = len(found) >= NEIGHBOUR_MAX_SITES
                if ring >= 6 or (enough and found[NEIGHBOUR_MAX_SITES - 1][1] <= ring * step_m):
                    break
                ring += 1
            nearest[site] = found[0][1] if found else float("inf")
            radius = max(NEIGHBOUR_RADIUS_MIN_M, NEIGHBOUR_RADIUS_FACTOR * nearest[site])
            neighbours[site] = [f for f in found[:NEIGHBOUR_MAX_SITES] if f[1] <= radius]
        return cls(positions=positions, neighbours=neighbours, nearest_m=nearest)

def _r(x: float, d: int = 2) -> float:
    return round(x, d)


def load_sites(path: Path, governorates: set[str] | None, seed: int) -> list[dict]:
    if path.exists():
        with path.open(newline="", encoding="utf-8") as fh:
            rows = list(csv.DictReader(fh))
    else:
        print("No site inventory: using a made-up site list.", file=sys.stderr)
        rows = made_up_sites(seed)
    if governorates:
        rows = [r for r in rows if r["governorate_code"] in governorates]
    return rows


def build(args: argparse.Namespace) -> None:
    rng = random.Random(args.seed)
    sites = load_sites(SITES_CSV, set(args.governorate) if args.governorate else None, args.seed)
    if not sites:
        sys.exit("no site in the governorate codes given")
    start = dt.date.fromisoformat(args.start)
    days = [(start + dt.timedelta(days=i)).isoformat() for i in range(args.days)]

    # 1. Choose planted scenarios first, because some fix the site's band/sector set.
    scenario_of: dict[str, str] = {}
    for site in sites:
        if site["urban_class"] in ("SPARSE_RURAL",):
            p = args.hotspot_share * 0.3
        else:
            p = args.hotspot_share
        if rng.random() < p:
            scenario_of[site["site_id"]] = rng.choices(SCENARIOS, SCENARIO_WEIGHTS)[0]

    # 2. Sectors and cells.
    cells: list[dict] = []
    site_rows: list[dict] = []
    for site in sites:
        sid, uc = site["site_id"], site["urban_class"]
        scen = scenario_of.get(sid)
        n_sectors = 4 if (uc == "DENSE_URBAN" and rng.random() < 0.12) else 3
        bands = [b for b, p in BAND_PROB[uc].items() if rng.random() < p] or ["L1800"]
        if "L1800" not in bands and "L800" not in bands:
            bands.append("L1800")
        if scen == "add_band":
            n_sectors = 3
            missing = [b for b in OPEX_4G if b not in bands]
            if not missing:
                bands.remove("L2600")
        elif scen in ("add_sector", "new_site"):
            bands = sorted(set(bands) | set(OPEX_4G))
            n_sectors = 4 if scen == "new_site" else 3
        elif scen == "interband_balancing" and len([b for b in bands if TECH[b] == "4G"]) < 2:
            bands = sorted(set(bands) | {"L800", "L1800"})
        offset = rng.uniform(0, 360 / n_sectors)
        lon, lat = float(site["longitude"]), float(site["latitude"])
        h_lo, h_hi = HEIGHT[uc]
        demand = LOAD_TARGET[uc] * math.exp(rng.gauss(0, 0.22))
        site_rows.append(
            {
                "site_id": sid,
                "site_name": site["site_name"],
                "longitude": lon,
                "latitude": lat,
                "urban_class": uc,
                "governorate_code": site["governorate_code"],
                "governorate_name": site["governorate_name"],
                "delegation_code": site["delegation_code"],
                "delegation_name": site["delegation_name"],
                "sector_count": n_sectors,
                "bands": "|".join(sorted(bands)),
            }
        )
        for s in range(1, n_sectors + 1):
            az = (offset + (s - 1) * 360 / n_sectors) % 360
            sector_mult = math.exp(rng.gauss(0, 0.25))
            height = rng.uniform(h_lo, h_hi)
            for band in sorted(bands):
                heavy_tilt = rng.random() < 0.12
                tilt = rng.uniform(6.0, 9.0) if heavy_tilt else rng.uniform(2.0, 5.0)
                max_p = MAX_POWER[band]
                power = max_p - (
                    rng.uniform(3.0, 4.5) if rng.random() < 0.07 else rng.choice((0.0, 0.0, 1.0))
                )
                base = demand * sector_mult * math.exp(rng.gauss(0, 0.18))
                if band == "L800":
                    base *= 1.12  # low band carries the indoor/edge traffic
                if TECH[band] == "5G":
                    base *= 0.75
                cells.append(
                    {
                        "cell_key": f"{sid}-S{s}-{band}",
                        "site_id": sid,
                        "sector": s,
                        "technology": TECH[band],
                        "band": band,
                        "true_azimuth": az,
                        "azimuth_deg": _r((az + rng.gauss(0, 8)) % 360, 1),
                        "tilt_deg": _r(tilt, 1),
                        "height_m": _r(height, 1),
                        "power_dbm": _r(power, 1),
                        "max_power_dbm": max_p,
                        "bandwidth_mhz": BANDWIDTH[band],
                        "longitude": lon,
                        "latitude": lat,
                        "urban_class": uc,
                        "_base": min(base, 85.0),
                        "_cong_days": 0,
                        "_cqi": rng.uniform(9.0, 11.5),
                        "_ta": None,
                        "_s1": 99.6,
                        "_locked": False,
                    }
                )

    by_site: dict[str, list[dict]] = defaultdict(list)
    for c in cells:
        by_site[c["site_id"]].append(c)

    class _Cfg:  # minimal shim so SiteIndex.build can read positions
        def __init__(self, c: dict) -> None:
            self.site_id = c["site_id"]
            self.longitude = c["longitude"]
            self.latitude = c["latitude"]

    sindex = SiteIndex.build(_Cfg(c) for c in cells)
    for c in cells:
        near = sindex.nearest_m.get(c["site_id"], 2000.0)
        near = near if math.isfinite(near) else 4000.0
        c["_ta"] = near * rng.uniform(0.28, 0.6)

    def facing_cells(hot: dict, max_back: float, max_out: float) -> list[tuple[dict, float]]:
        out = []
        for other_site, _dist in sindex.neighbours.get(hot["site_id"], ()):
            olon, olat = sindex.positions[other_site]
            to_other = bearing_deg(hot["longitude"], hot["latitude"], olon, olat)
            if angle_diff(hot["true_azimuth"], to_other) > max_out:
                continue
            back = (to_other + 180) % 360
            for oc in by_site[other_site]:
                if oc["technology"] != hot["technology"]:
                    continue
                d = angle_diff(oc["true_azimuth"], back)
                if d <= max_back:
                    out.append((oc, d))
        return out

    def load(c: dict, lo: float, hi: float) -> None:
        c["_base"] = rng.uniform(lo, hi)
        c["_locked"] = True

    # 3. Plant scenarios.
    labels: list[dict] = []
    planted = Counter()
    for sid, scen in scenario_of.items():
        site_cells = by_site[sid]
        if scen == "add_band":
            pool = [c for c in site_cells if c["technology"] == "4G"]
        elif rng.random() < 0.12 and scen not in ("add_sector", "new_site"):
            pool = [c for c in site_cells if c["technology"] == "5G"] or site_cells
        else:
            pool = [c for c in site_cells if c["band"] in ("L1800", "L2100", "L800")] or site_cells
        pool = [c for c in pool if not c["_locked"]]
        if not pool:
            continue
        hot = rng.choice(pool)
        sisters = [
            c
            for c in site_cells
            if c["sector"] == hot["sector"]
            and c["technology"] == hot["technology"]
            and c is not hot
        ]
        overlap = facing_cells(hot, BEAM_HALF_ANGLE + 15, BEAM_HALF_ANGLE + 15)

        ok = True
        if scen == "interband_balancing":
            ok = bool(sisters) and all(not s["_locked"] for s in sisters)
        elif scen == "neighbour_offload":
            ok = any(
                d <= BEAM_HALF_ANGLE - 15
                and angle_diff(
                    hot["true_azimuth"],
                    bearing_deg(hot["longitude"], hot["latitude"], oc["longitude"], oc["latitude"]),
                )
                <= BEAM_HALF_ANGLE - 15
                for oc, d in overlap
            )
        elif scen == "uptilt_facing":
            ok = any(
                d <= 30
                and angle_diff(
                    hot["true_azimuth"],
                    bearing_deg(hot["longitude"], hot["latitude"], oc["longitude"], oc["latitude"]),
                )
                <= BEAM_HALF_ANGLE - 15
                for oc, d in overlap
            )
        if not ok or any(oc["_locked"] for oc, _ in overlap):
            continue

        hot["_locked"] = True
        hot["_base"] = rng.uniform(86.0, 96.0)
        hot["_cong_days"] = rng.randint(MIN_PLANTED_DAYS, args.days)
        hot["tilt_deg"] = _r(rng.uniform(3.5, 5.0), 1)
        hot["power_dbm"] = hot["max_power_dbm"]
        near = sindex.nearest_m.get(sid, 2000.0)
        near = near if math.isfinite(near) else 4000.0
        hot["_ta"] = near * rng.uniform(0.3, 0.55)
        # Default: no OPEX helper anywhere (loaded sisters and neighbours).
        for s in sisters:
            load(s, 71.0, 74.0)
        for oc, _ in overlap:
            load(oc, 71.0, 74.0)
            if oc["tilt_deg"] >= 6.0:
                oc["tilt_deg"] = _r(rng.uniform(3.0, 5.0), 1)

        helpers: list[str] = []
        if scen == "interband_balancing":
            for s in sisters:
                load(s, 18.0, 45.0)
                helpers.append(s["cell_key"])
        elif scen == "neighbour_offload":
            free = [
                oc
                for oc, d in overlap
                if d <= BEAM_HALF_ANGLE - 15
                and angle_diff(
                    hot["true_azimuth"],
                    bearing_deg(hot["longitude"], hot["latitude"], oc["longitude"], oc["latitude"]),
                )
                <= BEAM_HALF_ANGLE - 15
            ]
            rng.shuffle(free)
            for oc in free[: max(1, len(free) // 2)]:
                load(oc, 20.0, 48.0)
                oc["tilt_deg"] = _r(rng.uniform(2.0, 4.5), 1)
                helpers.append(oc["cell_key"])
        elif scen == "uptilt_facing":
            facing = min(
                (
                    (oc, d)
                    for oc, d in overlap
                    if d <= 30
                    and angle_diff(
                        hot["true_azimuth"],
                        bearing_deg(
                            hot["longitude"], hot["latitude"], oc["longitude"], oc["latitude"]
                        ),
                    )
                    <= BEAM_HALF_ANGLE - 15
                ),
                key=lambda t: t[1],
            )[0]
            load(facing, 20.0, 45.0)
            facing["tilt_deg"] = _r(rng.uniform(7.0, 9.5), 1)
            helpers.append(facing["cell_key"])
        elif scen == "downtilt":
            hot["tilt_deg"] = _r(rng.uniform(0.5, 2.5), 1)
            hot["_ta"] = near * rng.uniform(1.15, 1.7)
        elif scen == "tilt_power":
            hot["_ta"] = near * rng.uniform(1.15, 1.7)
        elif scen == "exclude_coverage":
            hot["_cqi"] = rng.uniform(4.8, 6.3)
        elif scen == "exclude_core":
            hot["_s1"] = rng.uniform(86.0, 93.0)
        planted[scen] += 1
        labels.append(
            {
                "cell_key": hot["cell_key"],
                "site_id": sid,
                "technology": hot["technology"],
                "band": hot["band"],
                "best_action": scen,
                "planted_congested_days": hot["_cong_days"],
                "helper_cells": "|".join(helpers),
            }
        )

    # 4. Daily busy-hour KPIs.
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    # Written last: a stopped run must not leave an old manifest next to new files.
    (out_dir / "manifest.json").unlink(missing_ok=True)
    day_rows = 0
    weekday = [dt.date.fromisoformat(d).weekday() for d in days]
    with gzip.open(out_dir / "cell_day.csv.gz", "wt", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(
            [
                "cell_key",
                "day",
                "prb",
                "throughput_kbps",
                "users",
                "traffic_gb",
                "cqi",
                "ta_p90_m",
                "s1_success",
                "rrc_success",
            ]
        )
        for c in cells:
            bw = c["bandwidth_mhz"]
            cap_kbps = bw * (1_500.0 if c["technology"] == "4G" else 3_000.0)
            n_hot = c["_cong_days"]
            hot_days = set(rng.sample(range(len(days)), n_hot)) if n_hot else set()
            for i, day in enumerate(days):
                if rng.random() < 0.01:
                    continue  # missing busy-hour row
                wk = 1.06 if weekday[i] in (4, 5) else (0.97 if weekday[i] == 6 else 1.0)
                if c["_cong_days"]:
                    prb = rng.uniform(84, 99) if i in hot_days else rng.uniform(62, 79)
                else:
                    prb = c["_base"] * wk + rng.gauss(0, 4.0)
                prb = max(1.0, min(99.5, prb))
                users = max(
                    0.2,
                    0.4
                    + prb
                    / 100
                    * (bw / 20.0 if c["technology"] == "4G" else 2.2)
                    * 8.5
                    * rng.uniform(0.85, 1.15),
                )
                free = max(0.04, 1.0 - 0.9 * prb / 100.0)
                thp = cap_kbps * free / max(users, 1.0) * rng.uniform(0.85, 1.15)
                if c["_cong_days"] and i in hot_days:
                    thp = min(
                        thp, (2_400 if c["technology"] == "4G" else 8_000) * rng.uniform(0.5, 1.0)
                    )
                    users = max(users, 3.2)
                traffic = prb / 100.0 * bw * 1.8 * rng.uniform(0.9, 1.1)
                w.writerow(
                    [
                        c["cell_key"],
                        day,
                        _r(prb, 1),
                        _r(thp, 0),
                        _r(users, 2),
                        _r(traffic, 2),
                        _r(c["_cqi"] + rng.gauss(0, 0.4), 1),
                        _r(c["_ta"] * rng.uniform(0.9, 1.1), 0),
                        _r(min(100.0, c["_s1"] + rng.gauss(0, 0.3)), 2),
                        _r(min(100.0, 99.4 + rng.gauss(0, 0.2)), 2),
                    ]
                )
                day_rows += 1

    # 5. OMC record errors: the engine reads the recorded snapshot, not the truth.
    record_errors = Counter()
    for c in cells:
        if rng.random() < args.azimuth_error_share:
            c["azimuth_deg"] = _r(
                (c["true_azimuth"] + rng.choice((-1, 1)) * rng.uniform(60, 180)) % 360, 1
            )
            record_errors["azimuth"] += 1
        if rng.random() < args.tilt_error_share:
            c["tilt_deg"] = _r(
                max(0.0, c["tilt_deg"] + rng.choice((-1, 1)) * rng.uniform(1.5, 3.0)), 1
            )
            record_errors["tilt"] += 1

    cell_cols = [
        "cell_key",
        "site_id",
        "sector",
        "technology",
        "band",
        "azimuth_deg",
        "tilt_deg",
        "height_m",
        "power_dbm",
        "max_power_dbm",
        "bandwidth_mhz",
        "longitude",
        "latitude",
    ]
    with (out_dir / "cells.csv").open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=cell_cols, extrasaction="ignore")
        w.writeheader()
        w.writerows(cells)
    with (out_dir / "sites.csv").open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(site_rows[0]))
        w.writeheader()
        w.writerows(site_rows)
    with (out_dir / "labels.csv").open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(labels[0]) if labels else ["cell_key"])
        w.writeheader()
        w.writerows(labels)

    digest = hashlib.sha256(f"{days[0]} {len(days)}".encode())
    for name in ("cells.csv", "sites.csv", "labels.csv"):
        digest.update((out_dir / name).read_bytes())
    manifest = {
        "is_synthetic": True,
        "generator_revision": GENERATOR_REVISION,
        "dataset_revision": f"{GENERATOR_REVISION}-s{args.seed}-{digest.hexdigest()[:10]}",
        "seed": args.seed,
        "start": days[0],
        "end": days[-1],
        "days": len(days),
        "governorates": sorted(args.governorate) if args.governorate else "all",
        "sites": len(site_rows),
        "cells": len(cells),
        "cells_by_technology": dict(Counter(c["technology"] for c in cells)),
        "cells_by_band": dict(sorted(Counter(c["band"] for c in cells).items())),
        "cell_day_rows": day_rows,
        "planted_scenarios": dict(sorted(planted.items())),
        "omc_record_errors": dict(record_errors),
        "note": "Synthetic data. Busy-hour KPI per cell and day; labels.csv is the hidden "
        "answer key and must not be read by the engine.",
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(json.dumps(manifest, indent=2))


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--out", default=str(ROOT / "data" / "local" / "v3_synthetic"))
    p.add_argument("--seed", type=int, default=20261220)
    p.add_argument("--start", default="2026-11-23")
    p.add_argument("--days", type=int, default=28)
    p.add_argument(
        "--hotspot-share",
        type=float,
        default=0.12,
        help="share of sites receiving a planted scenario",
    )
    p.add_argument(
        "--azimuth-error-share",
        type=float,
        default=0.04,
        help="share of cells whose recorded azimuth is wrong by 60-180 degrees",
    )
    p.add_argument(
        "--tilt-error-share",
        type=float,
        default=0.08,
        help="share of cells whose recorded tilt is off by 1.5-3 degrees",
    )
    p.add_argument(
        "--governorate",
        action="append",
        help="restrict to a governorate code, e.g. TN51 (repeatable)",
    )
    args = p.parse_args()
    if args.days < MIN_PLANTED_DAYS:
        p.error(f"--days must be at least {MIN_PLANTED_DAYS}")
    build(args)


if __name__ == "__main__":
    main()
