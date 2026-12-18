#!/usr/bin/env python3
"""Measure exposed Overture source composition by governorate.

This diagnostic uses the source feature bbox centroid for assignment. It is
intentionally separate from production ingestion and is reported as a
composition diagnostic, not a boundary-quality measurement.
"""
from __future__ import annotations

import argparse
import csv
import json
from collections import Counter, defaultdict
from pathlib import Path

import pyarrow.parquet as pq
from shapely.geometry import Point, shape
from shapely.strtree import STRtree


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=Path("analysis/phase3"))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    gov_data = json.loads(Path("data/stage2/provisional/governorates.geojson").read_text())
    governors = [(f["properties"]["adm2_name"], shape(f["geometry"])) for f in gov_data["features"]]
    tree = STRtree([geometry for _, geometry in governors])
    counts: dict[str, Counter[str]] = defaultdict(Counter)

    parquet = pq.ParquetFile(args.source)
    for batch in parquet.iter_batches(batch_size=100_000, columns=["sources", "bbox"]):
        data = batch.to_pydict()
        for sources, bbox in zip(data["sources"], data["bbox"]):
            if not bbox:
                continue
            point = Point((bbox["xmin"] + bbox["xmax"]) / 2, (bbox["ymin"] + bbox["ymax"]) / 2)
            matches = tree.query(point, predicate="within")
            if len(matches) != 1:
                continue
            governorate = governors[int(matches[0])][0]
            source_name = "NO_SOURCE_RECORD"
            if sources:
                source_name = sources[0].get("dataset") or "UNKNOWN"
            counts[governorate][source_name] += 1

    rows = []
    for governorate, _ in governors:
        values = counts[governorate]
        total = sum(values.values())
        row = {"governorate": governorate, "assigned_features": total}
        for source in sorted({key for counter in counts.values() for key in counter}):
            row[f"{source}_count"] = values[source]
            row[f"{source}_share"] = round(values[source] / total, 6) if total else None
        rows.append(row)

    output = args.out / "overture_source_composition_governorate.csv"
    fields = list(rows[0].keys()) if rows else ["governorate", "assigned_features"]
    with output.open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)
    print(json.dumps({"governorates": len(rows), "assigned_features": sum(r["assigned_features"] for r in rows), "output": str(output)}, indent=2))


if __name__ == "__main__":
    main()
