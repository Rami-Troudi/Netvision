#!/usr/bin/env python3
"""Publish coverage-aware Stage 7 terrain and physical built-up zonal metrics."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from datetime import datetime, timezone
from pathlib import Path

import asyncpg
import numpy as np
import rasterio
from rasterio.errors import WindowError
from rasterio.mask import mask
from rasterio.warp import transform_geom

DERIVATION_VERSION = "stage7-raster-zonal-v1"
REFERENCE_DATE = "2025"
ADMIN_REVISION = "stage7-admin-rgph2024-reconciled-v1"

TERRAIN_PRODUCTS = {
    "terrain_elevation": ("external/phase7/terrain/elevation_m.tif", "Élévation", "m"),
    "terrain_slope": ("external/phase7/terrain/slope_degrees.tif", "Pente", "degrees"),
    "terrain_local_relief": ("external/phase7/terrain/local_relief_m.tif", "Relief local", "m"),
    "terrain_riley_tri": ("external/phase7/terrain/riley_tri_m.tif", "Rugosité du terrain (Riley TRI)", "m"),
}


def summarize_masked(values: np.ma.MaskedArray) -> tuple[float | None, float | None, int]:
    compressed = values.compressed()
    compressed = compressed[np.isfinite(compressed)]
    if compressed.size == 0:
        return None, None, 0
    return float(np.median(compressed)), float(np.percentile(compressed, 90)), int(compressed.size)


def safe_density(numerator: float | None, built_up_area_km2: float) -> float | None:
    if numerator is None or built_up_area_km2 <= 0:
        return None
    return float(numerator) / built_up_area_km2


def status_for(value: float | None, coverage_ratio: float) -> tuple[str, str | None]:
    if value is None or coverage_ratio <= 0:
        return "unavailable", "Aucune cellule source valide n’intersecte cette unité territoriale."
    if coverage_ratio < 0.999:
        return "partial", "Calcul limité aux cellules source valides intersectant l’unité territoriale."
    return "available", None


async def publish(db_url: str, repo_root: Path) -> int:
    connection = await asyncpg.connect(db_url)
    try:
        units = await connection.fetch(
            """
            SELECT code, admin_level,
                   ST_AsGeoJSON(ST_MakeValid(geom))::jsonb AS geometry,
                   ST_Area(ST_Transform(ST_MakeValid(geom), 32632)) AS area_m2
            FROM stage2.admin_unit
            WHERE NOT ST_IsEmpty(geom)
              AND ST_Area(ST_Transform(ST_MakeValid(geom), 32632)) > 0
            ORDER BY admin_level, code
            """
        )
        ins_rows = await connection.fetch(
            """
            SELECT a.code,
                   MAX(v.value) FILTER (WHERE v.indicator_id = 'population_total') AS population_total,
                   MAX(v.value) FILTER (WHERE v.indicator_id = 'households_total') AS households_total,
                   MAX(v.value) FILTER (WHERE v.indicator_id = 'dwellings_total') AS dwellings_total
            FROM stage2.admin_unit a
            LEFT JOIN stage4.ins_value v
              ON (v.admin_code = a.code OR 'TN' || v.admin_code = a.code)
             AND v.admin_revision = $1
            WHERE a.admin_level = 'imada'
            GROUP BY a.code
            """,
            ADMIN_REVISION,
        )
        ins_by_code = {str(row["code"]): dict(row) for row in ins_rows}
        generated_at = datetime.now(timezone.utc)
        records: list[tuple[object, ...]] = []

        for product_id, (relative_path, label, unit) in TERRAIN_PRODUCTS.items():
            path = repo_root / relative_path
            if not path.is_file():
                print(f"Deferred {product_id}: source artifact is unavailable.", flush=True)
                continue
            with rasterio.open(path) as source:
                pixel_area_m2 = abs(source.transform.a * source.transform.e)
                for unit_row in units:
                    source_geometry = unit_row["geometry"]
                    if isinstance(source_geometry, str):
                        source_geometry = json.loads(source_geometry)
                    geometry = transform_geom("EPSG:4326", source.crs, source_geometry, precision=2)
                    try:
                        data, _ = mask(source, [geometry], crop=True, filled=False, all_touched=False)
                    except (ValueError, WindowError):
                        data = np.ma.masked_all((1, 0, 0), dtype="float32")
                    median, p90, valid_count = summarize_masked(data[0])
                    coverage = min(1.0, valid_count * pixel_area_m2 / float(unit_row["area_m2"]))
                    for suffix, statistic, value in (("median", "Médiane", median), ("p90", "90e percentile", p90)):
                        metric_id = f"{product_id}_{suffix}"
                        status, limitation = status_for(value, coverage)
                        details = {
                            "source_artifact": relative_path,
                            "statistic": suffix,
                            "valid_cell_count": valid_count,
                            "pixel_area_m2": pixel_area_m2,
                            "mask_rule": "pixel center within administrative geometry",
                        }
                        records.append((metric_id, unit_row["code"], unit_row["admin_level"], f"{label} — {statistic}",
                                        "terrain", value, unit, status, "provisional_derived",
                                        "Copernicus DEM GLO-30 and governed Stage 7 derivatives", "2022", "stage7-terrain-derivatives-v1",
                                        coverage, limitation, DERIVATION_VERSION, json.dumps(details), generated_at,
                                        ADMIN_REVISION))
            print(f"Prepared {product_id} zonal statistics.", flush=True)

        built_path = repo_root / "data/stage4/phase2/final/stage4-ghsl-builts-2025-v1.tif"
        with rasterio.open(built_path) as source:
            pixel_area_m2 = abs(source.transform.a * source.transform.e)
            for unit_row in units:
                if unit_row["admin_level"] != "imada":
                    continue
                source_geometry = unit_row["geometry"]
                if isinstance(source_geometry, str):
                    source_geometry = json.loads(source_geometry)
                geometry = transform_geom("EPSG:4326", source.crs, source_geometry, precision=2)
                try:
                    data, _ = mask(source, [geometry], crop=True, filled=False, all_touched=False)
                except (ValueError, WindowError):
                    data = np.ma.masked_all((1, 0, 0), dtype="float32")
                values = data[0].compressed()
                values = values[np.isfinite(values)]
                valid_count = int(values.size)
                coverage = min(1.0, valid_count * pixel_area_m2 / float(unit_row["area_m2"]))
                built_up_area_km2 = float(np.sum(np.clip(values, 0, pixel_area_m2))) / 1_000_000 if valid_count else 0.0
                source_values = ins_by_code.get(str(unit_row["code"]), {})
                metric_values = [
                    ("built_up_area_km2", "Surface physiquement bâtie", built_up_area_km2 if valid_count else None, "km²"),
                    ("effective_population_density_per_built_km2", "Densité effective de population", safe_density(source_values.get("population_total"), built_up_area_km2), "people/built-km²"),
                    ("effective_household_density_per_built_km2", "Densité effective de ménages", safe_density(source_values.get("households_total"), built_up_area_km2), "households/built-km²"),
                    ("effective_dwelling_density_per_built_km2", "Densité effective de logements", safe_density(source_values.get("dwellings_total"), built_up_area_km2), "dwellings/built-km²"),
                ]
                for metric_id, label, value, unit_name in metric_values:
                    status, limitation = status_for(value, coverage)
                    details = {
                        "source_artifact": "stage4-ghsl-builts-2025-v1",
                        "built_up_denominator_km2": built_up_area_km2,
                        "valid_cell_count": valid_count,
                        "source_semantics": "sum of GHS-BUILT-S built-up square metres per source cell",
                        "mask_rule": "pixel center within administrative geometry",
                    }
                    records.append((metric_id, unit_row["code"], "imada", label, "settlement", value, unit_name, status,
                                    "provisional_derived", "JRC GHS-BUILT-S R2023A epoch 2025 + INS RGPH 2024", REFERENCE_DATE,
                                    "stage4-ghsl-builts-2025-v1", coverage, limitation, DERIVATION_VERSION,
                                    json.dumps(details), generated_at, ADMIN_REVISION))

        async with connection.transaction():
            await connection.execute("DELETE FROM stage4.stage7_metric_public WHERE derivation_version = $1", DERIVATION_VERSION)
            await connection.executemany(
                """INSERT INTO stage4.stage7_metric_public
                (metric_id, admin_code, admin_level, label, theme, value, unit, value_status,
                 authority_category, dataset, reference_date, dataset_revision, coverage_ratio,
                 limitation, derivation_version, provenance_details, generated_at, admin_revision)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18)""",
                records,
            )
        print(f"Published {len(records):,} raster-derived territorial metrics.")
        return len(records)
    finally:
        await connection.close()


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-url", default=os.environ.get("DATABASE_URL", "postgresql://smart_capex:smart_capex@localhost:5432/smart_capex"))
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parents[1])
    arguments = parser.parse_args()
    await publish(arguments.db_url, arguments.repo_root)


if __name__ == "__main__":
    asyncio.run(main())
