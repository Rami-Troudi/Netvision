#!/usr/bin/env python3
"""Reproducible Phase 3.0 building-source acceptance analysis.

This is a source gate, not a production ingestion job. It reads one pinned
Overture GeoParquet extract and produces compact JSON/CSV diagnostics.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path

import pyarrow.parquet as pq
import shapely
from shapely.geometry import Point, shape
from shapely.strtree import STRtree

RELEASE = "2026-08-19.0"
SCHEMA = "unpublished by the official release page at retrieval time"
BBOX = (7.4, 30.1, 11.7, 37.6)
GRID_STEP = 0.25
M2_PER_DEG_LAT = 111_320.0


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def percentile(values: list[float], q: float) -> float | None:
    if not values:
        return None
    values = sorted(values)
    pos = (len(values) - 1) * q
    lo, hi = math.floor(pos), math.ceil(pos)
    if lo == hi:
        return round(values[lo], 6)
    return round(values[lo] + (values[hi] - values[lo]) * (pos - lo), 6)


def summary(values: list[float]) -> dict[str, float | int | None]:
    return {
        "n": len(values),
        "median": percentile(values, 0.5),
        "q1": percentile(values, 0.25),
        "q3": percentile(values, 0.75),
        "p05": percentile(values, 0.05),
        "p95": percentile(values, 0.95),
        "min": min(values) if values else None,
        "max": max(values) if values else None,
    }


def cell_key(point: Point) -> str:
    x = math.floor(point.x / GRID_STEP) * GRID_STEP
    y = math.floor(point.y / GRID_STEP) * GRID_STEP
    return f"{x:.2f},{y:.2f}"


def robust_rows(values: list[float]) -> dict[str, object]:
    s = summary(values)
    q1, q3 = s["q1"], s["q3"]
    iqr = (q3 - q1) if q1 is not None and q3 is not None else None
    return {**s, "iqr": iqr}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=Path("analysis/phase3"))
    parser.add_argument("--release", default=RELEASE)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    source = args.source.resolve()
    boundary_data = json.loads(Path("data/stage4/phase2/work/tunisia-processing-boundary.geojson").read_text())
    boundary = shape(boundary_data["features"][0]["geometry"])
    gov_data = json.loads(Path("data/stage2/provisional/governorates.geojson").read_text())
    governors = [(f["properties"]["adm2_name"], shape(f["geometry"])) for f in gov_data["features"]]
    gov_tree = STRtree([g[1] for g in governors])

    pf = pq.ParquetFile(source)
    source_rows = pf.metadata.num_rows
    counts = Counter()
    areas = defaultdict(float)
    cell_counts = Counter()
    cell_areas = defaultdict(float)
    cell_governor = {}
    sources = Counter()
    geometry_types = Counter()
    invalid = empty = 0
    # Keep a bounded deterministic sample for robust area summaries. Holding
    # every geometry/id in memory would make this national gate needlessly
    # expensive; duplicate IDs are reported as not measured below.
    area_values: list[float] = []
    exact_rows = 0

    for batch in pf.iter_batches(batch_size=100_000, columns=["id", "geometry", "sources", "bbox"]):
        table = batch.to_pydict()
        bboxes = table["bbox"]
        candidate = []
        for i, b in enumerate(bboxes):
            if b and not (b["xmax"] < BBOX[0] or b["xmin"] > BBOX[2] or b["ymax"] < BBOX[1] or b["ymin"] > BBOX[3]):
                candidate.append(i)
        if not candidate:
            continue
        geoms = shapely.from_wkb([table["geometry"][i] for i in candidate])
        inside = shapely.intersects(geoms, boundary)
        for local, keep in enumerate(inside):
            if not keep:
                continue
            i = candidate[local]
            geom = geoms[local]
            exact_rows += 1
            if geom.is_empty:
                empty += 1
                continue
            if not geom.is_valid:
                invalid += 1
            geometry_types[geom.geom_type] += 1
            point = geom.representative_point()
            matches = gov_tree.query(point, predicate="within")
            gov_name = governors[int(matches[0])][0] if len(matches) else "UNASSIGNED"
            lat_factor = math.cos(math.radians(point.y))
            # This is an equirectangular area approximation used consistently
            # for national diagnostics; it is not a cadastral area measure.
            area_m2 = abs(float(geom.area)) * M2_PER_DEG_LAT * M2_PER_DEG_LAT * max(0.1, lat_factor)
            key = cell_key(point)
            counts[gov_name] += 1
            areas[gov_name] += area_m2
            cell_counts[key] += 1
            cell_areas[key] += area_m2
            cell_governor[key] = gov_name
            if len(area_values) < 100_000:
                area_values.append(area_m2)
            source_list = table["sources"][i] or []
            if source_list:
                sources[source_list[0].get("dataset") or "UNKNOWN"] += 1
            else:
                sources["NO_SOURCE_RECORD"] += 1

    gov_rows = []
    for name, _ in governors:
        gov_rows.append({
            "governorate": name,
            "footprint_count": counts[name],
            "footprint_area_m2": round(areas[name], 2),
            "footprints_per_km2_of_governorate": round(counts[name] / next((float(f["properties"]["area_sqkm"]) for f in gov_data["features"] if f["properties"]["adm2_name"] == name), 1), 3),
        })

    cell_rows = []
    for key, count in sorted(cell_counts.items()):
        lon, lat = map(float, key.split(","))
        cell_rows.append({
            "cell": key,
            "lon": lon,
            "lat": lat,
            "governorate": cell_governor.get(key, "UNASSIGNED"),
            "footprint_count": count,
            "footprint_area_m2": round(cell_areas[key], 2),
        })

    national = {
        "source_rows_before_exact_tunisia_filter": source_rows,
        "footprints_after_exact_tunisia_intersection": exact_rows,
        "footprint_area_m2_approx_equirectangular": round(sum(areas.values()), 2),
        "geometry_types": dict(geometry_types),
        "invalid_geometry_count": invalid,
        "empty_geometry_count": empty,
        "duplicate_source_id_count": None,
        "spatial_extent_bbox": list(boundary.bounds),
        "footprint_area_summary_m2": robust_rows(area_values),
        "analysis_grid": {"type": "regular_lonlat", "step_degrees": GRID_STEP, "occupied_cells": len(cell_rows)},
    }
    result = {
        "gate_version": "stage4-phase3.0-v1",
        "candidate_source": {
            "provider": "Overture Maps Foundation",
            "theme": "buildings",
            "type": "building",
            "release": args.release,
            "schema": SCHEMA,
            "source_uri": f"s3://overturemaps-us-west-2/release/{args.release}/theme=buildings/type=building/*",
            "retrieved": datetime.now(UTC).date().isoformat(),
            "license": "ODbL (Overture Buildings theme)",
            "artifact_sha256": sha256_file(source),
            "artifact_bytes": source.stat().st_size,
            "extraction_bbox": list(BBOX),
            "exact_tunisia_geometry": "data/stage4/phase2/work/tunisia-processing-boundary.geojson; authority=provisional_derived",
        },
        "national": national,
        "governorates": gov_rows,
        "source_composition_first_source_dataset": dict(sources),
        "limitations": [
            "The bbox extract was intersected with the project provisional-derived Tunisia polygon; no official national boundary was substituted.",
            "Duplicate source IDs were not retained in the streaming pass; this field is null rather than inferred.",
            "Overture source composition is not independent of Google Open Buildings or Microsoft Global ML Building Footprints.",
            "Area uses a documented equirectangular approximation for diagnostics, not a cadastral measurement.",
            "Google/Microsoft pairwise comparison and visual AOI review are separate evidence gates and are not claimed unless their artifacts are present.",
        ],
    }
    (args.out / "overture_national_summary.json").write_text(json.dumps(result, indent=2) + "\n")
    with (args.out / "overture_governorate_summary.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=gov_rows[0].keys())
        writer.writeheader(); writer.writerows(gov_rows)
    with (args.out / "overture_grid_summary.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=cell_rows[0].keys() if cell_rows else ["cell"])
        writer.writeheader(); writer.writerows(cell_rows)
    print(json.dumps({"source_rows": source_rows, "exact_tunisia_rows": exact_rows, "governorates_with_data": sum(bool(counts[n]) for n, _ in governors), "invalid": invalid, "duplicates": None, "source_sha256": result["candidate_source"]["artifact_sha256"]}, indent=2))


if __name__ == "__main__":
    main()
