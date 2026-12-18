#!/usr/bin/env python3
"""Atomically publish a governed GHS-POP statistical-dot artifact."""

from __future__ import annotations

import argparse
import asyncio
import csv
import gzip
import hashlib
import json
import math
import os
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from generate_population_dots import (
    BASE_UNIT,
    BOUNDARY_CELL_POPULATION_POLICY,
    BOUNDARY_METHOD,
    DEFAULT_BOUNDARY,
    METHOD_VERSION,
    load_boundary_geometry,
)

REQUIRED_CSV_COLUMNS = [
    "ordinal",
    "stable_id",
    "cohort",
    "longitude",
    "latitude",
    "source_cell_id",
    "source_cell_value",
]


def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    """Compute SHA-256 hex digest of a file."""
    if not path.exists():
        raise FileNotFoundError(f"File not found for checksum calculation: {path}")
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def is_valid_sha256(val: Any) -> bool:
    """Verify string is a 64-character lowercase hex SHA-256."""
    return isinstance(val, str) and bool(re.fullmatch(r"[0-9a-f]{64}", val))


def verify_manifest(
    source: Path,
    manifest_path: Path,
    source_raster: Path,
    boundary: Path,
) -> dict[str, Any]:
    """Strictly validate population-dot publication manifest before any database mutation."""
    if source_raster is None or not isinstance(source_raster, Path):
        raise ValueError("source_raster is mandatory for population-dot publication")
    if boundary is None or not isinstance(boundary, Path):
        raise ValueError("boundary is mandatory for population-dot publication")
    if not manifest_path.exists():
        raise FileNotFoundError(f"Manifest file not found: {manifest_path}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    # Method and base unit contract
    if manifest.get("method_version") != METHOD_VERSION:
        raise ValueError(
            f"Population-dot method_version '{manifest.get('method_version')}' is not governed; expected '{METHOD_VERSION}'"
        )
    if manifest.get("base_unit") != BASE_UNIT:
        raise ValueError(
            f"Population-dot base_unit '{manifest.get('base_unit')}' is not governed; expected {BASE_UNIT}"
        )

    # Source revision
    source_revision = manifest.get("source_revision")
    if not isinstance(source_revision, str) or not source_revision.strip():
        raise ValueError("Manifest source_revision must be a non-empty string")

    # Output checksum validation
    output_sha256 = manifest.get("output_sha256")
    if not is_valid_sha256(output_sha256):
        raise ValueError(
            "Manifest output_sha256 must be a valid 64-character hex SHA-256"
        )
    if not source.exists():
        raise FileNotFoundError(f"Population-dot source CSV file not found: {source}")
    actual_output_sha = sha256_file(source)
    if actual_output_sha != output_sha256:
        raise ValueError(
            f"Population-dot output checksum mismatch: file={actual_output_sha} manifest={output_sha256}"
        )

    # Source raster checksum validation (MANDATORY)
    source_sha256 = manifest.get("source_sha256")
    if not is_valid_sha256(source_sha256):
        raise ValueError(
            "Manifest source_sha256 must be a valid 64-character hex SHA-256"
        )
    if not source_raster.exists():
        raise FileNotFoundError(f"Source raster file not found: {source_raster}")
    actual_source_sha = sha256_file(source_raster)
    if actual_source_sha != source_sha256:
        raise ValueError(
            f"Source raster checksum mismatch: file={actual_source_sha} manifest={source_sha256}"
        )

    # Boundary checksum and method validation (MANDATORY)
    boundary_sha256 = manifest.get("boundary_sha256")
    if not is_valid_sha256(boundary_sha256):
        raise ValueError(
            "Manifest boundary_sha256 must be a valid 64-character hex SHA-256"
        )
    if not boundary.exists():
        raise FileNotFoundError(f"Boundary file not found: {boundary}")
    actual_boundary_sha = sha256_file(boundary)
    if actual_boundary_sha != boundary_sha256:
        raise ValueError(
            f"Boundary file checksum mismatch: file={actual_boundary_sha} manifest={boundary_sha256}"
        )

    if manifest.get("boundary_method") != BOUNDARY_METHOD:
        raise ValueError(
            f"Manifest boundary_method '{manifest.get('boundary_method')}' does not match governed '{BOUNDARY_METHOD}'"
        )

    # Exact boundary policy match (MANDATORY)
    if (
        manifest.get("boundary_cell_population_policy")
        != BOUNDARY_CELL_POPULATION_POLICY
    ):
        raise ValueError(
            f"Manifest boundary_cell_population_policy '{manifest.get('boundary_cell_population_policy')}' "
            f"does not match governed '{BOUNDARY_CELL_POPULATION_POLICY}'"
        )

    # Mass accounting invariants
    source_pop_val = manifest.get("source_population")
    if (
        not isinstance(source_pop_val, (int, float))
        or isinstance(source_pop_val, bool)
        or not math.isfinite(source_pop_val)
        or source_pop_val <= 0
    ):
        raise ValueError("Manifest source_population must be a positive finite number")
    source_population = float(source_pop_val)

    dot_count_val = manifest.get("base_dot_count")
    if (
        not isinstance(dot_count_val, int)
        or isinstance(dot_count_val, bool)
        or dot_count_val <= 0
    ):
        raise ValueError("Manifest base_dot_count must be a positive integer")
    count = int(dot_count_val)

    rep_pop_val = manifest.get("represented_population")
    if (
        not isinstance(rep_pop_val, int)
        or isinstance(rep_pop_val, bool)
        or rep_pop_val != count * BASE_UNIT
    ):
        raise ValueError(
            f"Manifest represented_population ({rep_pop_val}) must equal base_dot_count * {BASE_UNIT} ({count * BASE_UNIT})"
        )

    residual_val = manifest.get("residual_population")
    if (
        not isinstance(residual_val, (int, float))
        or isinstance(residual_val, bool)
        or not math.isfinite(residual_val)
        or not (0.0 <= float(residual_val) < float(BASE_UNIT))
    ):
        raise ValueError(
            f"Manifest residual_population ({residual_val}) must satisfy 0 <= residual < {BASE_UNIT}"
        )
    residual = float(residual_val)

    if not math.isclose(
        source_population, float(count * BASE_UNIT) + residual, abs_tol=1e-3
    ):
        raise ValueError(
            f"Population-dot mass accounting invariant violated: source_population ({source_population}) "
            f"!= represented ({count * BASE_UNIT}) + residual ({residual})"
        )

    # Nested display unit counts
    if manifest.get("dot_count_100") != count:
        raise ValueError(
            f"Manifest dot_count_100 ({manifest.get('dot_count_100')}) must equal base_dot_count ({count})"
        )
    if manifest.get("dot_count_500") != count // 5:
        raise ValueError(
            f"Manifest dot_count_500 ({manifest.get('dot_count_500')}) must equal {count // 5}"
        )
    if manifest.get("dot_count_1000") != count // 10:
        raise ValueError(
            f"Manifest dot_count_1000 ({manifest.get('dot_count_1000')}) must equal {count // 10}"
        )

    return manifest


def validate_and_stream_rows(
    source_csv_gz: Path,
    boundary_geom: Any,
    manifest: dict[str, Any],
) -> Iterator[tuple[str, int, int, str, float, float, float]]:
    """Strictly validate CSV row contract and stream records for database staging."""
    from shapely.geometry import Point
    from shapely.prepared import prep

    prep_boundary = prep(boundary_geom)

    expected_ordinal = 1
    actual_base_dot_count = 0
    actual_dot_count_100 = 0
    actual_dot_count_500 = 0
    actual_dot_count_1000 = 0

    with gzip.open(source_csv_gz, "rt", encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        if not reader.fieldnames:
            raise ValueError("Population-dot CSV is empty or has no header row")

        for col in REQUIRED_CSV_COLUMNS:
            if col not in reader.fieldnames:
                raise ValueError(
                    f"Population-dot CSV header missing required column '{col}'. Present: {reader.fieldnames}"
                )

        for row in reader:
            # 1. Ordinal validation (strictly contiguous 1..N)
            try:
                ordinal = int(row["ordinal"])
            except (ValueError, TypeError) as err:
                raise ValueError(
                    f"Row ordinal '{row.get('ordinal')}' is not an integer at position {expected_ordinal}"
                ) from err

            if ordinal != expected_ordinal:
                raise ValueError(
                    f"Row ordinal sequence error: expected {expected_ordinal}, got {ordinal}"
                )

            # 2. Stable ID validation
            expected_stable_id = f"ghspop100:{ordinal:012d}"
            actual_stable_id = row.get("stable_id", "")
            if actual_stable_id != expected_stable_id:
                raise ValueError(
                    f"Row stable_id mismatch at ordinal {ordinal}: expected '{expected_stable_id}', got '{actual_stable_id}'"
                )

            # 3. Cohort validation
            try:
                cohort = int(row["cohort"])
            except (ValueError, TypeError) as err:
                raise ValueError(
                    f"Row cohort '{row.get('cohort')}' is not an integer at ordinal {ordinal}"
                ) from err

            expected_cohort = ordinal % 10
            if cohort != expected_cohort:
                raise ValueError(
                    f"Row cohort mismatch at ordinal {ordinal}: expected {expected_cohort}, got {cohort}"
                )

            # 4. Source cell ID validation
            source_cell_id = row.get("source_cell_id", "")
            if not source_cell_id or not source_cell_id.strip():
                raise ValueError(f"Row source_cell_id is empty at ordinal {ordinal}")

            # 5. Source cell value validation
            try:
                source_cell_value = float(row["source_cell_value"])
            except (ValueError, TypeError) as err:
                raise ValueError(
                    f"Row source_cell_value '{row.get('source_cell_value')}' is not a float at ordinal {ordinal}"
                ) from err

            if not math.isfinite(source_cell_value) or source_cell_value <= 0:
                raise ValueError(
                    f"Row source_cell_value ({source_cell_value}) must be a positive finite number at ordinal {ordinal}"
                )

            # 6. Coordinate validation (finite, WGS84, strictly covered by Tunisia geometry)
            try:
                lon = float(row["longitude"])
                lat = float(row["latitude"])
            except (ValueError, TypeError) as err:
                raise ValueError(
                    f"Row non-numeric coordinates ({row.get('longitude')}, {row.get('latitude')}) at ordinal {ordinal}"
                ) from err

            if not math.isfinite(lon) or not math.isfinite(lat):
                raise ValueError(
                    f"Row non-finite coordinates ({lon}, {lat}) at ordinal {ordinal}"
                )

            if not (-180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0):
                raise ValueError(
                    f"Row coordinates ({lon}, {lat}) outside WGS84 range at ordinal {ordinal}"
                )

            pt = Point(lon, lat)
            if not (prep_boundary.contains(pt) or boundary_geom.covers(pt)):
                raise ValueError(
                    f"Row {ordinal} point ({lon}, {lat}) is not covered by the governed Tunisia boundary geometry"
                )

            # Recompute counts
            actual_base_dot_count += 1
            actual_dot_count_100 += 1
            if ordinal % 5 == 0:
                actual_dot_count_500 += 1
            if ordinal % 10 == 0:
                actual_dot_count_1000 += 1

            expected_ordinal += 1

            yield (
                actual_stable_id,
                ordinal,
                cohort,
                source_cell_id,
                source_cell_value,
                lon,
                lat,
            )

    # Validate recomputed counts against manifest
    expected_base_count = int(manifest["base_dot_count"])
    if actual_base_dot_count != expected_base_count:
        raise ValueError(
            f"Streamed row count ({actual_base_dot_count}) does not match manifest base_dot_count ({expected_base_count})"
        )
    if actual_dot_count_100 != manifest["dot_count_100"]:
        raise ValueError(
            f"Streamed dot_count_100 ({actual_dot_count_100}) does not match manifest dot_count_100 ({manifest['dot_count_100']})"
        )
    if actual_dot_count_500 != manifest["dot_count_500"]:
        raise ValueError(
            f"Streamed dot_count_500 ({actual_dot_count_500}) does not match manifest dot_count_500 ({manifest['dot_count_500']})"
        )
    if actual_dot_count_1000 != manifest["dot_count_1000"]:
        raise ValueError(
            f"Streamed dot_count_1000 ({actual_dot_count_1000}) does not match manifest dot_count_1000 ({manifest['dot_count_1000']})"
        )


async def ingest(args: argparse.Namespace) -> dict[str, Any]:
    """Atomically ingest and publish governed population dots."""
    import shapely

    if getattr(args, "source_raster", None) is None:
        raise ValueError("source_raster is mandatory for population-dot publication")
    if getattr(args, "boundary", None) is None:
        raise ValueError("boundary is mandatory for population-dot publication")

    source = args.source.resolve()
    manifest_path = args.manifest.resolve()
    source_raster = args.source_raster.resolve()
    boundary_path = args.boundary.resolve()

    # Step 1: Strict candidate manifest validation
    manifest = verify_manifest(
        source=source,
        manifest_path=manifest_path,
        source_raster=source_raster,
        boundary=boundary_path,
    )

    # Step 2: Load boundary geometry for exact Python and PostGIS validation
    boundary_geom = load_boundary_geometry(boundary_path)
    boundary_geojson_str = shapely.to_geojson(boundary_geom)

    database_url = args.database_url or os.environ.get("DATABASE_URL")
    if not database_url:
        raise ValueError("DATABASE_URL is required for population-dot publication")

    import asyncpg

    connection = await asyncpg.connect(database_url)
    revision = (
        f"ghs-pop-dots-{manifest['source_revision']}-{manifest['output_sha256'][:12]}"
    )

    try:
        # Step 3: Temporary staging table (session-scoped)
        await connection.execute("""
            CREATE TEMP TABLE population_dot_stage (
                id text,
                ordinal integer,
                cohort smallint,
                source_cell_id text,
                source_cell_value numeric,
                longitude double precision,
                latitude double precision
            )
        """)

        # Step 4: Stream and validate rows into staging
        staged = 0
        batch: list[tuple[Any, ...]] = []
        for record in validate_and_stream_rows(source, boundary_geom, manifest):
            batch.append(record)
            if len(batch) >= args.batch_size:
                await connection.copy_records_to_table(
                    "population_dot_stage", records=batch
                )
                staged += len(batch)
                batch = []
        if batch:
            await connection.copy_records_to_table(
                "population_dot_stage", records=batch
            )
            staged += len(batch)

        if staged != int(manifest["base_dot_count"]):
            raise ValueError(
                f"Staged population-dot count ({staged}) does not match manifest base_dot_count ({manifest['base_dot_count']})"
            )

        # Step 5: Atomic single-transaction live replacement
        async with connection.transaction():
            await connection.execute("TRUNCATE stage4.population_dot")
            await connection.execute(
                """
                WITH boundary AS (
                    SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS geom
                )
                INSERT INTO stage4.population_dot (
                    id, ordinal, cohort, source_cell_id, source_cell_value,
                    source_revision, dataset_revision, geom
                )
                SELECT s.id, s.ordinal, s.cohort, s.source_cell_id, s.source_cell_value,
                       $2, $3, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)
                FROM population_dot_stage s, boundary b
                WHERE ST_Covers(b.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326))
                """,
                boundary_geojson_str,
                manifest["source_revision"],
                revision,
            )

            published = int(
                await connection.fetchval("SELECT count(*) FROM stage4.population_dot")
            )
            if published != staged:
                raise ValueError(
                    f"Population-dot PostGIS boundary gate mismatch: published {published} != staged {staged}"
                )

            await connection.execute(
                """
                INSERT INTO stage4.population_dot_publication (
                    dataset_id, source_revision, dataset_revision,
                    source_checksum_sha256, output_checksum_sha256,
                    boundary_checksum_sha256, boundary_method, boundary_cell_population_policy,
                    method_version, base_unit, source_population,
                    base_dot_count, residual_population, published_at
                ) VALUES (
                    'stage4.ghsl.population-dots', $1, $2,
                    $3, $4,
                    $5, $6, $7,
                    $8, 100, $9,
                    $10, $11, now()
                )
                ON CONFLICT (dataset_id) DO UPDATE SET
                    source_revision = EXCLUDED.source_revision,
                    dataset_revision = EXCLUDED.dataset_revision,
                    source_checksum_sha256 = EXCLUDED.source_checksum_sha256,
                    output_checksum_sha256 = EXCLUDED.output_checksum_sha256,
                    boundary_checksum_sha256 = EXCLUDED.boundary_checksum_sha256,
                    boundary_method = EXCLUDED.boundary_method,
                    boundary_cell_population_policy = EXCLUDED.boundary_cell_population_policy,
                    method_version = EXCLUDED.method_version,
                    source_population = EXCLUDED.source_population,
                    base_dot_count = EXCLUDED.base_dot_count,
                    residual_population = EXCLUDED.residual_population,
                    published_at = EXCLUDED.published_at
                """,
                manifest["source_revision"],
                revision,
                manifest["source_sha256"],
                manifest["output_sha256"],
                manifest["boundary_sha256"],
                manifest["boundary_method"],
                manifest["boundary_cell_population_policy"],
                manifest["method_version"],
                manifest["source_population"],
                published,
                manifest["residual_population"],
            )

        result = {
            "status": "published",
            "dataset_revision": revision,
            "base_dot_count": staged,
            "source_revision": manifest["source_revision"],
        }
        print(json.dumps(result, indent=2))
        return result
    finally:
        await connection.close()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Atomically publish a governed GHS-POP statistical-dot artifact."
    )
    parser.add_argument(
        "--source",
        type=Path,
        required=True,
        help="Path to generated population-dot .csv.gz",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        required=True,
        help="Path to generated manifest JSON",
    )
    parser.add_argument(
        "--source-raster",
        type=Path,
        required=True,
        help="Path to source GHS-POP COG used for generation",
    )
    parser.add_argument(
        "--boundary",
        type=Path,
        default=DEFAULT_BOUNDARY,
        help=f"Path to Tunisia processing boundary GeoJSON (default: {DEFAULT_BOUNDARY})",
    )
    parser.add_argument(
        "--database-url",
        help="Database connection URL (defaults to DATABASE_URL env var)",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=25_000,
        help="Batch size for database staging",
    )
    args = parser.parse_args()
    asyncio.run(ingest(args))


if __name__ == "__main__":
    main()
