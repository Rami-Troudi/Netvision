#!/usr/bin/env python3
"""Publish canonical local urban morphology grid (H3 resolution 8).

Computes neighbourhood-scale morphology directly from building geometries:
  - ground_space_index (GSI)       = sum(footprint_m2) / cell_area_m2
  - building_density_per_km2       = building_count / (cell_area_m2 / 1,000,000)
  - height_mean_m                  = mean observed height where known

Varies within an Imada at neighbourhood resolution (~460m across, 0.74 km²).
Publication version: stage7-local-morphology-v2
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import asyncpg
from h3 import cell_area, cell_to_boundary, geo_to_cells, grid_disk, latlng_to_cell
from pyproj import Transformer
from shapely.geometry import shape
from shapely.ops import transform as transform_geometry

DATASET_ID = "stage4.morphology.local-h3"
DEFAULT_RESOLUTION = 8
METHOD_VERSION = "stage7-local-morphology-v2"


def polygon_wkt(cell: str) -> str:
    """Return a closed EPSG:4326 polygon in PostGIS lon/lat order."""
    boundary = cell_to_boundary(cell)
    coordinates = [(float(lon), float(lat)) for lat, lon in boundary]
    coordinates.append(coordinates[0])
    return "POLYGON((" + ",".join(f"{lon:.12f} {lat:.12f}" for lon, lat in coordinates) + "))"


def aggregate_building_points(
    buildings: list[tuple[float, float, float, float | None]],
    resolution: int = DEFAULT_RESOLUTION,
) -> list[dict[str, object]]:
    """Aggregate individual building points into H3 morphology records."""
    cells: dict[str, dict[str, object]] = {}
    for lon, lat, footprint, height in buildings:
        cell = latlng_to_cell(float(lat), float(lon), resolution)
        if cell not in cells:
            area_m2 = cell_area(cell, unit="m^2")
            cells[cell] = {
                "cell": cell,
                "building_count": 0,
                "footprint_area_m2": 0.0,
                "cell_area_m2": area_m2,
                "height_sum": 0.0,
                "height_count": 0,
            }
        c = cells[cell]
        c["building_count"] += 1
        c["footprint_area_m2"] += float(footprint)
        if height is not None and height > 0:
            c["height_sum"] += float(height)
            c["height_count"] += 1

    results = []
    for cell, data in sorted(cells.items()):
        cell_m2 = float(data["cell_area_m2"])
        footprint_m2 = float(data["footprint_area_m2"])
        count = int(data["building_count"])
        h_count = int(data["height_count"])
        h_sum = float(data["height_sum"])

        gsi = min(1.0, footprint_m2 / cell_m2) if cell_m2 > 0 else 0.0
        area_km2 = cell_m2 / 1_000_000.0
        density = count / area_km2 if area_km2 > 0 else 0.0
        mean_height = (h_sum / h_count) if h_count > 0 else None

        results.append({
            "cell": cell,
            "resolution": resolution,
            "building_count": count,
            "footprint_area_m2": footprint_m2,
            "cell_area_m2": cell_m2,
            "ground_space_index": gsi,
            "building_density_per_km2": density,
            "height_known_count": h_count,
            "height_mean_m": mean_height,
            "geometry_wkt": polygon_wkt(cell),
        })
    return results


def aggregate_building_geometries(
    buildings: list[tuple[dict[str, object], float | None]],
    resolution: int = DEFAULT_RESOLUTION,
) -> list[dict[str, object]]:
    """Allocate footprint area by H3 polygon intersection.

    A building is counted and its height statistic assigned to the H3 cell
    containing its representative point. Footprint area is different: every
    H3 cell receives only the metric-CRS area of its actual polygon
    intersection. This preserves area across cell boundaries and avoids the
    old centroid-area inflation.
    """
    to_metric = Transformer.from_crs("EPSG:4326", "EPSG:32632", always_xy=True).transform
    cells: dict[str, dict[str, object]] = {}
    for geometry, height in buildings:
        source = shape(geometry)
        if source.is_empty or source.area <= 0:
            continue
        representative = source.representative_point()
        centroid_cell = latlng_to_cell(representative.y, representative.x, resolution)
        # geo_to_cells covers ordinary candidates; the disk also retains cells
        # touched only at an edge where the H3 centre is outside the footprint.
        candidate_cells = set(geo_to_cells(geometry, resolution)) | set(grid_disk(centroid_cell, 1))
        metric_source = transform_geometry(to_metric, source)
        for cell in candidate_cells:
            cell_polygon = shape({"type": "Polygon", "coordinates": [[list(point)[::-1] for point in cell_to_boundary(cell)] + [list(cell_to_boundary(cell)[0])[::-1]]]})
            intersection_area = metric_source.intersection(transform_geometry(to_metric, cell_polygon)).area
            if intersection_area <= 0:
                continue
            if cell not in cells:
                metric_cell = transform_geometry(to_metric, cell_polygon)
                cell_area_m2 = metric_cell.area
                cells[cell] = {
                    "cell": cell, "building_count": 0, "footprint_area_m2": 0.0,
                    "cell_area_m2": cell_area_m2, "height_sum": 0.0, "height_count": 0,
                }
            record = cells[cell]
            record["footprint_area_m2"] += intersection_area
            if cell == centroid_cell:
                record["building_count"] += 1
                if height is not None and height > 0:
                    record["height_sum"] += float(height)
                    record["height_count"] += 1

    results = []
    for cell, data in sorted(cells.items()):
        cell_area_m2 = float(data["cell_area_m2"])
        footprint_area_m2 = float(data["footprint_area_m2"])
        height_count = int(data["height_count"])
        results.append({
            "cell": cell, "resolution": resolution,
            "building_count": int(data["building_count"]),
            "footprint_area_m2": footprint_area_m2,
            "cell_area_m2": cell_area_m2,
            "ground_space_index": footprint_area_m2 / cell_area_m2 if cell_area_m2 else 0.0,
            "building_density_per_km2": int(data["building_count"]) / (cell_area_m2 / 1_000_000.0) if cell_area_m2 else 0.0,
            "height_known_count": height_count,
            "height_mean_m": float(data["height_sum"]) / height_count if height_count else None,
            "geometry_wkt": polygon_wkt(cell),
        })
    return results


async def publish(
    db_url: str,
    output_manifest: Path,
    resolution: int = DEFAULT_RESOLUTION,
    limit: int | None = None,
) -> dict[str, object]:
    conn = await asyncpg.connect(db_url)
    try:
        query = """
            SELECT ST_AsGeoJSON(geom)::json AS geometry,
                   height_m
            FROM stage4.building
            WHERE source_provider = 'TUM / Global Building Atlas'
        """
        if limit:
            query += f" LIMIT {limit}"

        print("Fetching building geometries for local morphology...")
        rows = await conn.fetch(query)
        print(f"Fetched {len(rows)} buildings. Aggregating into H3 res {resolution}...")

        building_geometries = [
            (r["geometry"], float(r["height_m"]) if r["height_m"] is not None else None)
            for r in rows
        ]
        aggregated = aggregate_building_geometries(building_geometries, resolution)
        print(f"Aggregated into {len(aggregated)} local morphology cells.")

        generated_at = datetime.now(timezone.utc)
        async with conn.transaction():
            await conn.execute("TRUNCATE TABLE stage4.morphology_local_h3")
            await conn.executemany(
                """
                INSERT INTO stage4.morphology_local_h3 (
                    h3_index, h3_resolution, building_count, footprint_area_m2,
                    cell_area_m2, ground_space_index, building_density_per_km2,
                    height_known_count, height_mean_m, geom, generated_at
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ST_GeomFromText($10, 4326), $11)
                """,
                [
                    (
                        item["cell"],
                        item["resolution"],
                        item["building_count"],
                        item["footprint_area_m2"],
                        item["cell_area_m2"],
                        item["ground_space_index"],
                        item["building_density_per_km2"],
                        item["height_known_count"],
                        item["height_mean_m"],
                        item["geometry_wkt"],
                        generated_at,
                    )
                    for item in aggregated
                ],
            )

        result = {
            "status": "complete",
            "dataset_id": DATASET_ID,
            "h3_resolution": resolution,
            "cell_count": len(aggregated),
            "input_building_count": len(rows),
            "method_version": METHOD_VERSION,
            "published_at": generated_at.isoformat(),
        }
        output_manifest.parent.mkdir(parents=True, exist_ok=True)
        output_manifest.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(result, indent=2))
        return result
    finally:
        await conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--db-url",
        default=os.environ.get("DATABASE_URL"),
    )
    parser.add_argument(
        "--output-manifest",
        type=Path,
        default=Path("data/derived/stage7/local_morphology_manifest.json"),
    )
    parser.add_argument("--resolution", type=int, default=DEFAULT_RESOLUTION)
    parser.add_argument("--limit", type=int, default=None)
    args = parser.parse_args()

    if not args.db_url:
        print(
            "ERROR: DATABASE_URL environment variable is required (or pass --db-url).",
            file=sys.stderr,
        )
        sys.exit(1)

    asyncio.run(publish(args.db_url, args.output_manifest, args.resolution, args.limit))


if __name__ == "__main__":
    main()
