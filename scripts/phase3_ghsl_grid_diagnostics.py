#!/usr/bin/env python3
"""Join the Phase 3 gate grid to governed GHS-BUILT-S and GHS-SMOD rasters."""
from __future__ import annotations

import csv
import json
from collections import Counter
from pathlib import Path

import rasterio
from pyproj import Transformer

SMOD_LABELS = {
    10: "water",
    11: "very_low_density_rural",
    12: "low_density_rural",
    13: "rural_cluster",
    21: "suburban_or_peri_urban",
    22: "semi_dense_urban_cluster",
    23: "dense_urban_cluster",
    30: "urban_centre",
}


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--grid", type=Path, default=Path("analysis/phase3/overture_grid_summary.csv"))
    parser.add_argument("--out", type=Path, default=Path("analysis/phase3"))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    transformer = Transformer.from_crs("EPSG:4326", "ESRI:54009", always_xy=True)
    built_path = Path("data/stage4/phase2/final/stage4-ghsl-builts-2025-v1.tif")
    smod_path = Path("data/stage4/phase2/final/stage4-ghsl-smod-2025-v2.tif")
    rows = list(csv.DictReader(args.grid.open()))
    joined = []
    with rasterio.open(built_path) as built, rasterio.open(smod_path) as smod:
        for row in rows:
            lon, lat = float(row["lon"]), float(row["lat"])
            x0, y0 = transformer.transform(lon, lat)
            x1, y1 = transformer.transform(lon + 0.25, lat + 0.25)
            window = rasterio.windows.from_bounds(x0, y0, x1, y1, built.transform).round_offsets().round_lengths()
            b = built.read(1, window=window, masked=True)
            s = smod.read(1, window=rasterio.windows.from_bounds(x0, y0, x1, y1, smod.transform).round_offsets().round_lengths(), masked=True)
            built_mean = float(b.mean()) if b.count() else None
            smod_values = [int(v) for v in s.compressed()]
            mode = Counter(smod_values).most_common(1)[0][0] if smod_values else None
            row = dict(row)
            row.update({
                "ghsl_built_mean_raw": built_mean,
                "ghsl_built_present": bool(built_mean is not None and built_mean > 0),
                "ghsl_smod_mode": mode,
                "ghsl_smod_label": SMOD_LABELS.get(mode, "unknown") if mode is not None else None,
            })
            joined.append(row)

    built_cells = [r for r in joined if r["ghsl_built_present"]]
    absent_or_sparse = sorted(
        (r for r in built_cells if int(r["footprint_count"]) < 10),
        key=lambda r: (-float(r["ghsl_built_mean_raw"] or 0), r["cell"]),
    )
    summary = {
        "reference_artifacts": {
            "built": "data/stage4/phase2/provenance/stage4-ghsl-builts-2025-v1.json",
            "smod": "data/stage4/phase2/provenance/stage4-ghsl-smod-2025-v2.json",
        },
        "grid_cells": len(joined),
        "built_present_cells": len(built_cells),
        "built_present_but_under_10_footprints": len(absent_or_sparse),
        "smod_class_counts_at_grid_modes": dict(Counter(r["ghsl_smod_label"] for r in joined)),
        "interpretation": "GHS-BUILT-S is a 100m built-surface fraction raster and is not expected to equal vector footprint area; diagnostics identify disagreement and holes only.",
    }
    (args.out / "ghsl_grid_diagnostics.json").write_text(json.dumps(summary, indent=2) + "\n")
    with (args.out / "overture_grid_ghsl_join.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=joined[0].keys())
        writer.writeheader(); writer.writerows(joined)
    with (args.out / "suspicious_built_without_footprints.csv").open("w", newline="") as stream:
        fields = joined[0].keys()
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader(); writer.writerows(absent_or_sparse[:100])
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
