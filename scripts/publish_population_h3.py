#!/usr/bin/env python3
"""Publish canonical H3 population mass from the complete governed dot set.

The dot publication is the governed source of mass.  This script computes one
record per H3 cell and source revision, then exposes the current revision as a
Martin-ready polygon view.  It deliberately never reads cosmetic thinning
parameters and never aggregates per vector-tile response.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path

import asyncpg
from h3 import cell_to_boundary, latlng_to_cell

DATASET_ID = "stage4.ghsl.population-dots"
DEFAULT_RESOLUTION = 7
METHOD_VERSION = "stage7-population-h3-v1"


def polygon_wkt(cell: str) -> str:
    """Return a closed EPSG:4326 polygon in the PostGIS lon/lat order."""
    boundary = cell_to_boundary(cell)
    coordinates = [(float(lon), float(lat)) for lat, lon in boundary]
    coordinates.append(coordinates[0])
    return "POLYGON((" + ",".join(f"{lon:.12f} {lat:.12f}" for lon, lat in coordinates) + "))"


def aggregate_rows(rows: list[tuple[str, float, float]], base_unit: int, resolution: int) -> list[tuple[str, float, int, str]]:
    """Aggregate every dot into deterministic H3 cells.

    The input tuple is `(id, longitude, latitude)` and is intentionally not
    thinned.  Sorting the output makes the receipt checksum reproducible.
    """
    cells: dict[str, int] = {}
    for _dot_id, longitude, latitude in rows:
        cell = latlng_to_cell(float(latitude), float(longitude), resolution)
        cells[cell] = cells.get(cell, 0) + 1
    return [
        (cell, float(dot_count * base_unit), dot_count, polygon_wkt(cell))
        for cell, dot_count in sorted(cells.items())
    ]


def checksum_rows(rows: list[tuple[str, float, int, str]]) -> str:
    digest = hashlib.sha256()
    for cell, mass, dot_count, _geometry in rows:
        digest.update(f"{cell}|{mass:.0f}|{dot_count}\n".encode())
    return digest.hexdigest()


async def publish(db_url: str, output_manifest: Path, resolution: int) -> dict[str, object]:
    connection = await asyncpg.connect(db_url)
    try:
        publication = await connection.fetchrow(
            """
            SELECT source_revision, dataset_revision, base_unit, base_dot_count
            FROM stage4.population_dot_publication
            WHERE dataset_id = $1
            """,
            DATASET_ID,
        )
        if not publication or int(publication["base_dot_count"] or 0) <= 0:
            raise RuntimeError("governed population dots are unavailable; generate and ingest them first")
        base_unit = int(publication["base_unit"])
        if base_unit != 100:
            raise RuntimeError(f"unexpected governed population base unit: {base_unit}")

        dot_rows = await connection.fetch(
            """
            SELECT id, ST_X(geom) AS longitude, ST_Y(geom) AS latitude
            FROM stage4.population_dot
            WHERE dataset_revision = $1
            ORDER BY ordinal
            """,
            publication["dataset_revision"],
        )
        rows = aggregate_rows(
            [(str(row["id"]), float(row["longitude"]), float(row["latitude"])) for row in dot_rows],
            base_unit,
            resolution,
        )
        input_dot_count = len(dot_rows)
        expected_dot_count = int(publication["base_dot_count"])
        if input_dot_count != expected_dot_count:
            raise RuntimeError(f"dot revision mismatch: table={input_dot_count} publication={expected_dot_count}")
        population_mass = sum(row[1] for row in rows)
        expected_mass = input_dot_count * base_unit
        if population_mass != expected_mass:
            raise RuntimeError(f"H3 mass conservation failed: {population_mass} != {expected_mass}")
        checksum = checksum_rows(rows)
        generated_at = datetime.now(timezone.utc)

        async with connection.transaction():
            await connection.execute(
                "DELETE FROM stage4.population_h3 WHERE dataset_id = $1",
                DATASET_ID,
            )
            await connection.executemany(
                """
                INSERT INTO stage4.population_h3 (
                    dataset_id, source_revision, dataset_revision, h3_resolution,
                    h3_index, population_mass, dot_count, geom, generated_at
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7,
                        ST_GeomFromText($8, 4326), $9)
                """,
                [
                    (
                        DATASET_ID,
                        publication["source_revision"],
                        publication["dataset_revision"],
                        resolution,
                        cell,
                        mass,
                        dot_count,
                        geometry,
                        generated_at,
                    )
                    for cell, mass, dot_count, geometry in rows
                ],
            )
            await connection.execute(
                """
                INSERT INTO stage4.population_h3_publication (
                    dataset_id, source_revision, dataset_revision, h3_resolution,
                    h3_cell_count, input_dot_count, population_mass,
                    output_checksum_sha256, method_version, published_at
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                ON CONFLICT (dataset_id) DO UPDATE SET
                    source_revision = EXCLUDED.source_revision,
                    dataset_revision = EXCLUDED.dataset_revision,
                    h3_resolution = EXCLUDED.h3_resolution,
                    h3_cell_count = EXCLUDED.h3_cell_count,
                    input_dot_count = EXCLUDED.input_dot_count,
                    population_mass = EXCLUDED.population_mass,
                    output_checksum_sha256 = EXCLUDED.output_checksum_sha256,
                    method_version = EXCLUDED.method_version,
                    published_at = EXCLUDED.published_at
                """,
                DATASET_ID,
                publication["source_revision"],
                publication["dataset_revision"],
                resolution,
                len(rows),
                input_dot_count,
                population_mass,
                checksum,
                METHOD_VERSION,
                generated_at,
            )

        result = {
            "status": "complete",
            "dataset_id": DATASET_ID,
            "source_revision": publication["source_revision"],
            "dataset_revision": publication["dataset_revision"],
            "h3_resolution": resolution,
            "h3_cell_count": len(rows),
            "input_dot_count": input_dot_count,
            "population_mass": population_mass,
            "output_checksum_sha256": checksum,
            "method_version": METHOD_VERSION,
        }
        output_manifest.parent.mkdir(parents=True, exist_ok=True)
        output_manifest.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(result, indent=2))
        return result
    finally:
        await connection.close()


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-url", default=os.environ.get("DATABASE_URL"))
    parser.add_argument("--resolution", type=int, default=DEFAULT_RESOLUTION)
    parser.add_argument(
        "--manifest",
        type=Path,
        default=Path("external/phase7/derived/population_h3_manifest.json"),
    )
    args = parser.parse_args()
    if not args.db_url:
        raise ValueError("DATABASE_URL is required")
    if not 0 <= args.resolution <= 15:
        raise ValueError("H3 resolution must be between 0 and 15")
    await publish(args.db_url, args.manifest, args.resolution)


if __name__ == "__main__":
    asyncio.run(main())
