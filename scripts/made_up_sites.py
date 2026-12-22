"""Seeded, made-up radio sites for a network without a site inventory.

No site, town centre or distance here is real. Sites are spread by the 2024
population of each delegation (data/ins/rgph_delegation_population.csv) around
random centres, inside the governorate outlines the web app ships. The place of
a delegation inside its governorate is therefore made up too.
"""

from __future__ import annotations

import csv
import json
import math
import random
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTLINES = ROOT / "apps" / "web" / "src" / "assets" / "tunisiaGeography.ts"
POPULATION = ROOT / "data" / "ins" / "rgph_delegation_population.csv"

# The outlines are Web Mercator drawings (x = X0 + SCALE * lon, y = Y0 - SCALE * lat).
SCALE, X0, Y0 = 5051.5148, -643.3392, 3613.8255
PEOPLE_PER_SITE = 8_000
PEOPLE_PER_KM2_IN_TOWN = 4_000
TOWN_SHARE = 0.8
MIN_SPACING_M = 300.0

Ring = list[tuple[float, float]]


def to_drawing(lon: float, lat: float) -> tuple[float, float]:
    y = math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    return X0 + SCALE * math.radians(lon), Y0 - SCALE * y


def to_lonlat(x: float, y: float) -> tuple[float, float]:
    lat = 2 * math.atan(math.exp((Y0 - y) / SCALE)) - math.pi / 2
    return math.degrees((x - X0) / SCALE), math.degrees(lat)


def read_outlines() -> dict[str, tuple[str, list[Ring]]]:
    """Governorate code -> name and rings, in drawing units."""
    text = OUTLINES.read_text(encoding="utf-8")
    items = json.loads(re.search(r"GovernorateGeometry\[\] = (\[.*\]);", text, re.S).group(1))
    out = {}
    for item in items:
        rings = [
            [tuple(map(float, point.split(","))) for point in ring.lstrip("M").split("L")]
            for ring in item["path"].split("Z")
            if ring
        ]
        out[item["code"]] = (item["name"], rings)
    return out


def inside(rings: list[Ring], x: float, y: float) -> bool:
    hit = False
    for ring in rings:
        x1, y1 = ring[-1]
        for x2, y2 in ring:
            if (y1 > y) != (y2 > y) and x < (x1 - x2) * (y - y2) / (y1 - y2) + x2:
                hit = not hit
            x1, y1 = x2, y2
    return hit


def random_point(rng: random.Random, rings: list[Ring]) -> tuple[float, float]:
    xs = [p[0] for ring in rings for p in ring]
    ys = [p[1] for ring in rings for p in ring]
    while True:
        x, y = rng.uniform(min(xs), max(xs)), rng.uniform(min(ys), max(ys))
        if inside(rings, x, y):
            return x, y


def urban_class(distance_m: float, town_radius_m: float, population: int) -> str:
    if distance_m <= town_radius_m:
        if distance_m > 0.7 * town_radius_m:
            return "URBAN"
        return "DENSE_URBAN" if population >= 40_000 else "URBAN"
    if distance_m <= 2.5 * town_radius_m:
        return "PERI_URBAN"
    return "RURAL" if distance_m <= 12_000 else "SPARSE_RURAL"


def made_up_sites(seed: int) -> list[dict]:
    rng = random.Random(f"made-up-sites-{seed}")
    outlines = read_outlines()
    with POPULATION.open(newline="", encoding="utf-8") as fh:
        rows = [r for r in csv.DictReader(fh) if r["map_match"] == "exact_code"]
    sites: list[dict] = []
    for code, (name, rings) in sorted(outlines.items()):
        towns = []
        for r in rows:
            if r["map_code"].startswith(code):
                people = int(r["population_2024"])
                radius = 1000 * math.sqrt(people / (math.pi * PEOPLE_PER_KM2_IN_TOWN))
                towns.append((r, people, radius, *random_point(rng, rings)))
        # metres per drawing unit, at the latitude of the governorate
        unit_m = 6_371_000 / SCALE * math.cos(math.radians(to_lonlat(0, towns[0][4])[1]))
        placed: list[tuple[float, float]] = []
        for town in towns:
            _, people, radius, cx, cy = town
            for _ in range(max(1, round(people / PEOPLE_PER_SITE))):
                for _attempt in range(200):
                    if rng.random() < TOWN_SHARE:
                        d = radius * math.sqrt(rng.random()) / unit_m
                        angle = rng.uniform(0, 2 * math.pi)
                        x, y = cx + d * math.cos(angle), cy + d * math.sin(angle)
                        if not inside(rings, x, y):
                            continue
                    else:
                        x, y = random_point(rng, rings)
                    if all(math.dist((x, y), p) * unit_m >= MIN_SPACING_M for p in placed):
                        break
                else:
                    continue
                placed.append((x, y))
                near = min(towns, key=lambda t: math.dist((x, y), (t[3], t[4])))
                lon, lat = to_lonlat(x, y)
                number = f"{len(sites) + 1:06d}"
                sites.append(
                    {
                        "site_id": f"TN-DEMO-{number}",
                        "site_name": f"Site synthétique {number}",
                        "latitude": f"{lat:.6f}",
                        "longitude": f"{lon:.6f}",
                        "urban_class": urban_class(
                            math.dist((x, y), (near[3], near[4])) * unit_m, near[2], near[1]
                        ),
                        "governorate_code": code,
                        "governorate_name": name,
                        "delegation_code": near[0]["map_code"],
                        "delegation_name": near[0]["name_fr"],
                    }
                )
    return sites
