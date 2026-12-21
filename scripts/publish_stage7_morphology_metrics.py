#!/usr/bin/env python3
"""Publish coverage-aware, descriptive building morphology metrics.

Computed from Overture Buildings: the Global Building Atlas ODbL polygons hold
only about a tenth of the buildings in Tunisia, so counts and densities built
from them are far too low.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from datetime import datetime, timezone

import asyncpg

DERIVATION_VERSION = "stage7-morphology-v3"
DATASET = "Overture Buildings"
DATASET_REVISION = "overture-buildings-2026-12-16.0"
ADMIN_REVISION = "stage7-admin-rgph2024-reconciled-v1"
SOURCE_PROVIDER = "Overture Maps Foundation"
SOURCE_DATASET = "Overture Buildings"
REFERENCE_DATE = "2026-12-16"
PARTIAL_LIMITATION = "Calcul limité à la zone couverte par la source disponible."
UNAVAILABLE_LIMITATION = "Source non disponible sur cette unité territoriale."
HEIGHT_METRIC_IDS = frozenset({
    "height_known_count",
    "building_height_coverage_pct",
    "building_height_median_m",
    "building_height_p90_m",
    "building_height_iqr_m",
    "building_weighted_verticality_m",
    "built_volume_m3",
    "built_volume_intensity",
})


def metric_rows(code: str, level: str, summary: dict[str, object] | None, coverage_ratio: float,
                height_coverage_ratio: float | None, area_km2: float,
                generated_at: datetime) -> list[tuple[object, ...]]:
    labels = {
        "building_count": "Nombre de bâtiments",
        "building_density_per_km2": "Densité de bâti",
        "building_footprint_total_m2": "Surface bâtie totale",
        "ground_space_index": "Indice d'emprise au sol (GSI)",
        "building_footprint_median_m2": "Surface médiane d'empreinte",
        "building_footprint_iqr_m2": "Écart interquartile empreinte",
        "height_known_count": "Nombre de bâtiments avec hauteur",
        "building_height_coverage_pct": "Couverture des hauteurs",
        "building_height_median_m": "Hauteur médiane observée",
        "building_height_p90_m": "Hauteur p90 observée",
        "building_height_iqr_m": "Écart interquartile des hauteurs",
        "building_weighted_verticality_m": "Verticalité pondérée",
        "built_volume_m3": "Volume bâti estimé",
        "built_volume_intensity": "Intensité volumétrique bâtie",
    }
    units = {
        "building_count": "buildings", "building_density_per_km2": "buildings/km²",
        "building_footprint_total_m2": "m²", "ground_space_index": "ratio",
        "building_footprint_median_m2": "m²", "building_footprint_iqr_m2": "m²",
        "height_known_count": "buildings", "building_height_coverage_pct": "%",
        "building_height_median_m": "m", "building_height_p90_m": "m",
        "building_height_iqr_m": "m", "building_weighted_verticality_m": "m",
        "built_volume_m3": "m³",
        "built_volume_intensity": "m³/m²",
    }
    values = {metric: None for metric in labels}
    if coverage_ratio > 0 and summary is not None:
        values.update({
            "building_count": float(summary["building_count"]),
            "building_density_per_km2": float(summary["building_density_per_km2"]),
            "building_footprint_total_m2": float(summary["footprint_area_m2"]),
            "ground_space_index": float(summary["gsi"]),
            "building_footprint_median_m2": summary["footprint_median_m2"],
            "building_footprint_iqr_m2": summary["footprint_iqr_m2"],
        })
    if height_coverage_ratio is not None and height_coverage_ratio > 0 and summary is not None:
        values.update({
            "height_known_count": float(summary["height_known_count"]),
            "building_height_coverage_pct": summary["height_coverage_pct"],
            "building_height_median_m": summary["height_median_m"],
            "building_height_p90_m": summary["height_p90_m"],
            "building_height_iqr_m": summary["height_iqr_m"],
            "building_weighted_verticality_m": summary["weighted_verticality_m"],
            "built_volume_m3": summary["built_volume_m3"],
            "built_volume_intensity": summary["built_volume_intensity_m3_per_m2"],
        })
    rows: list[tuple[object, ...]] = []
    for metric_id, value in values.items():
        metric_coverage_ratio = height_coverage_ratio if metric_id in HEIGHT_METRIC_IDS else coverage_ratio
        if metric_coverage_ratio is None or metric_coverage_ratio <= 0:
            metric_status = "unavailable"
            limitation = UNAVAILABLE_LIMITATION
        elif value is None:
            metric_status = "unavailable"
            limitation = "Aucune observation exploitable pour cette métrique sur la zone couverte."
        else:
            metric_status = "available" if metric_coverage_ratio >= 0.999999 else "partial"
            limitation = None if metric_status == "available" else PARTIAL_LIMITATION
        details = {
            "assignment_rule": "ST_PointOnSurface + ST_Covers; one building is assigned once per administrative grain",
            "area_rule": "All ST_Intersection clipped contributions in EPSG:32632",
            "footprint_spatial_coverage_ratio": coverage_ratio,
            "height_coverage_ratio": height_coverage_ratio,
            "height_spatial_coverage_ratio": height_coverage_ratio,
            "observed_height_building_ratio": summary.get("observed_height_building_ratio") if summary else None,
            "metric_coverage_ratio": metric_coverage_ratio,
            "covered_area_km2": area_km2 * metric_coverage_ratio if metric_coverage_ratio and metric_coverage_ratio > 0 else None,
        }
        rows.append((metric_id, code, level, labels[metric_id], "settlement", value, units[metric_id],
                     metric_status, "open_aggregated", DATASET, REFERENCE_DATE, DATASET_REVISION,
                     metric_coverage_ratio if metric_coverage_ratio and metric_coverage_ratio > 0 else 0.0, limitation, DERIVATION_VERSION,
                     json.dumps(details), generated_at, ADMIN_REVISION))
    return rows


async def publish(db_url: str) -> int:
    conn = await asyncpg.connect(db_url)
    try:
        # The Overture extract is clipped to the national boundary, so its
        # footprint coverage is the union of the administrative units.
        await conn.execute(
            """
            INSERT INTO stage4.building_source_coverage (source_provider, source_dataset, dataset_revision,
                coverage_geom, coverage_area_km2, coverage_type, metadata)
            SELECT $1, $2, $3, ST_Multi(g), ST_Area(ST_Transform(g, 32632)) / 1000000.0, 'footprint',
                   '{"basis": "national extract"}'::jsonb
            FROM (SELECT ST_UnaryUnion(ST_Collect(ST_MakeValid(geom))) AS g
                  FROM stage2.admin_unit WHERE admin_level = 'governorate') national
            WHERE NOT EXISTS (
                SELECT 1 FROM stage4.building_source_coverage
                WHERE source_provider = $1 AND source_dataset = $2
                  AND dataset_revision = $3 AND coverage_type = 'footprint')
            """, SOURCE_PROVIDER, SOURCE_DATASET, DATASET_REVISION)
        units = await conn.fetch(
            """
            WITH footprint_coverage AS (
                SELECT ST_UnaryUnion(ST_Collect(coverage_geom)) AS geom
                FROM stage4.building_source_coverage
                WHERE source_provider = $1 AND source_dataset = $2
                  AND dataset_revision = $3 AND coverage_type = 'footprint'
            ), height_coverage AS (
                SELECT ST_UnaryUnion(ST_Collect(coverage_geom)) AS geom
                FROM stage4.building_source_coverage
                WHERE source_provider = $1 AND source_dataset = $2
                  AND dataset_revision = $3 AND coverage_type = 'height_raster'
            )
            SELECT a.code, a.admin_level,
                   ST_Area(ST_Transform(ST_MakeValid(a.geom), 32632)) / 1000000.0 AS area_km2,
                   CASE WHEN f.geom IS NULL THEN 0.0 ELSE LEAST(1.0, GREATEST(0.0,
                     ST_Area(ST_Transform(ST_Intersection(ST_MakeValid(a.geom), f.geom), 32632))
                     / NULLIF(ST_Area(ST_Transform(ST_MakeValid(a.geom), 32632)), 0))) END AS coverage_ratio
                   ,CASE WHEN h.geom IS NULL THEN NULL ELSE LEAST(1.0, GREATEST(0.0,
                     ST_Area(ST_Transform(ST_Intersection(ST_MakeValid(a.geom), h.geom), 32632))
                     / NULLIF(ST_Area(ST_Transform(ST_MakeValid(a.geom), 32632)), 0))) END AS height_coverage_ratio
            FROM stage2.admin_unit a
            CROSS JOIN footprint_coverage f
            CROSS JOIN height_coverage h
            ORDER BY a.admin_level, a.code
            """, SOURCE_PROVIDER, SOURCE_DATASET, DATASET_REVISION)
        if not units:
            return 0

        # Materialize the valid source geometry and its point-on-surface once.
        # The previous all-grains query recomputed both expressions for every
        # admin/building candidate and spilled tens of gigabytes to temp files.
        # These temporary, indexed paths preserve the governed assignment and
        # intersection semantics while keeping the publication bounded.
        await conn.execute(
            """
            CREATE TEMP TABLE stage7_building AS
            WITH source AS MATERIALIZED (
                SELECT canonical_id, footprint_area_m2, height_m,
                       ST_Multi(ST_CollectionExtract(
                           CASE WHEN ST_IsValid(geom) THEN geom ELSE ST_MakeValid(geom) END,
                           3
                       )) AS geom
                FROM stage4.building
                WHERE source_provider = $1 AND source_dataset = $2 AND dataset_revision = $3
            ), valid_source AS (
                SELECT canonical_id, footprint_area_m2, height_m, geom
                FROM source
                WHERE NOT ST_IsEmpty(geom) AND ST_Area(geom) > 0
            )
            SELECT canonical_id, footprint_area_m2, height_m, geom,
                   ST_PointOnSurface(geom) AS point
            FROM valid_source
            """,
            SOURCE_PROVIDER,
            SOURCE_DATASET,
            DATASET_REVISION,
        )
        await conn.execute(
            "CREATE INDEX stage7_building_geom_gix ON stage7_building USING gist (geom)"
        )
        await conn.execute(
            "CREATE INDEX stage7_building_point_gix ON stage7_building USING gist (point)"
        )
        await conn.execute("ANALYZE stage7_building")

        assigned_by_level: dict[str, dict[str, dict[str, object]]] = {}
        area_by_level: dict[str, dict[str, dict[str, object]]] = {}
        assigned_query = """
            WITH assigned AS (
                SELECT DISTINCT ON (b.canonical_id)
                       a.code, b.footprint_area_m2, b.height_m
                FROM stage2.admin_unit a
                JOIN stage7_building b
                  ON b.point && a.geom
                 AND ST_Covers(a.geom, b.point)
                WHERE a.admin_level = $1
                ORDER BY b.canonical_id, a.code
            )
            SELECT code,
                   count(*)::integer AS building_count,
                   count(*) FILTER (WHERE height_m IS NOT NULL)::integer AS height_known_count,
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY footprint_area_m2) AS footprint_median_m2,
                   percentile_cont(0.75) WITHIN GROUP (ORDER BY footprint_area_m2)
                     - percentile_cont(0.25) WITHIN GROUP (ORDER BY footprint_area_m2) AS footprint_iqr_m2,
                   percentile_cont(0.5) WITHIN GROUP (ORDER BY height_m)
                     FILTER (WHERE height_m IS NOT NULL) AS height_median_m,
                   percentile_cont(0.9) WITHIN GROUP (ORDER BY height_m)
                     FILTER (WHERE height_m IS NOT NULL) AS height_p90_m,
                   percentile_cont(0.75) WITHIN GROUP (ORDER BY height_m)
                     FILTER (WHERE height_m IS NOT NULL)
                   - percentile_cont(0.25) WITHIN GROUP (ORDER BY height_m)
                     FILTER (WHERE height_m IS NOT NULL) AS height_iqr_m
            FROM assigned
            GROUP BY code
        """
        area_query = """
            WITH height_coverage AS (
                SELECT ST_UnaryUnion(ST_Collect(coverage_geom)) AS geom
                FROM stage4.building_source_coverage
                WHERE source_provider = $1 AND source_dataset = $2
                  AND dataset_revision = $3 AND coverage_type = 'height_raster'
            )
            SELECT a.code,
                   COALESCE(SUM(clipped.clipped_area_m2), 0.0) AS footprint_area_m2,
                   COALESCE(SUM(CASE WHEN b.height_m IS NOT NULL
                                     THEN clipped.height_clipped_area_m2 ELSE 0.0 END), 0.0)
                     AS height_known_area_m2,
                   COALESCE(SUM(CASE WHEN b.height_m IS NOT NULL
                                     THEN b.height_m * clipped.height_clipped_area_m2 ELSE 0.0 END), 0.0)
                     AS built_volume_m3
            FROM stage2.admin_unit a
            JOIN stage7_building b
              ON b.geom && a.geom
             AND ST_Intersects(a.geom, b.geom)
            CROSS JOIN height_coverage h
            CROSS JOIN LATERAL (
                -- Most buildings lie wholly inside one unit; only border ones need clipping.
                SELECT CASE WHEN ST_Covers(a.geom, b.geom) THEN b.geom
                            ELSE ST_Intersection(a.geom, b.geom) END AS geom
            ) intersection_result
            CROSS JOIN LATERAL (
                SELECT ST_Area(ST_Transform(intersection_result.geom, 32632)) AS clipped_area_m2,
                       CASE WHEN b.height_m IS NULL OR h.geom IS NULL THEN 0.0
                            ELSE ST_Area(ST_Transform(
                                ST_Intersection(intersection_result.geom, h.geom), 32632))
                       END AS height_clipped_area_m2
            ) clipped
            WHERE a.admin_level = $4
              AND clipped.clipped_area_m2 > 0
            GROUP BY a.code
        """
        for level in ("governorate", "delegation", "imada"):
            assigned_rows = await conn.fetch(assigned_query, level)
            assigned_by_level[level] = {str(row["code"]): dict(row) for row in assigned_rows}
            area_rows = await conn.fetch(
                area_query,
                SOURCE_PROVIDER,
                SOURCE_DATASET,
                DATASET_REVISION,
                level,
            )
            area_by_level[level] = {str(row["code"]): dict(row) for row in area_rows}

        records: list[tuple[object, ...]] = []
        generated_at = datetime.now(timezone.utc)
        for unit in units:
            area_km2 = float(unit["area_km2"] or 0)
            footprint_ratio = float(unit["coverage_ratio"] or 0)
            if area_km2 <= 0:
                footprint_ratio = 0
            height_ratio = unit["height_coverage_ratio"]
            if height_ratio is not None:
                height_ratio = min(1.0, max(0.0, float(height_ratio)))
            assigned = assigned_by_level.get(str(unit["admin_level"]), {}).get(str(unit["code"]), {})
            area = area_by_level.get(str(unit["admin_level"]), {}).get(str(unit["code"]), {})
            building_count = int(assigned.get("building_count") or 0)
            height_known_count = int(assigned.get("height_known_count") or 0)
            footprint_area_m2 = float(area.get("footprint_area_m2") or 0)
            height_known_area_m2 = float(area.get("height_known_area_m2") or 0)
            built_volume_m3 = float(area.get("built_volume_m3") or 0)
            covered_area_km2 = area_km2 * footprint_ratio
            covered_area_m2 = covered_area_km2 * 1_000_000
            height_area_m2 = area_km2 * (height_ratio or 0) * 1_000_000
            summary = {
                "building_count": building_count,
                "building_density_per_km2": building_count / covered_area_km2
                if covered_area_km2 > 0 else None,
                "footprint_area_m2": footprint_area_m2,
                "gsi": footprint_area_m2 / covered_area_m2 if covered_area_m2 > 0 else None,
                "footprint_median_m2": assigned.get("footprint_median_m2"),
                "footprint_iqr_m2": assigned.get("footprint_iqr_m2"),
                "height_known_count": height_known_count,
                "height_coverage_pct": (height_known_count / building_count * 100)
                if building_count else None,
                "observed_height_building_ratio": (height_known_count / building_count)
                if building_count else None,
                "height_spatial_coverage_ratio": height_ratio,
                "height_median_m": assigned.get("height_median_m"),
                "height_p90_m": assigned.get("height_p90_m"),
                "height_iqr_m": assigned.get("height_iqr_m"),
                "weighted_verticality_m": height_known_area_m2 and built_volume_m3 / height_known_area_m2,
                "built_volume_m3": built_volume_m3 if height_known_count else None,
                "built_volume_intensity_m3_per_m2": built_volume_m3 / height_area_m2
                if height_area_m2 > 0 and height_known_count else None,
            } if footprint_ratio > 0 else None
            records.extend(metric_rows(unit["code"], unit["admin_level"], summary, footprint_ratio,
                                        height_ratio, area_km2, generated_at))
        async with conn.transaction():
            await conn.execute("DELETE FROM stage4.stage7_metric_public WHERE derivation_version LIKE 'stage7-morphology-v%' ")
            await conn.executemany(
                """INSERT INTO stage4.stage7_metric_public
                (metric_id, admin_code, admin_level, label, theme, value, unit, value_status,
                 authority_category, dataset, reference_date, dataset_revision, coverage_ratio,
                 limitation, derivation_version, provenance_details, generated_at, admin_revision)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18)""",
                records)
        print(f"Published {len(records):,} morphology rows ({len(units):,} admin units).")
        return len(records)
    finally:
        await conn.close()


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-url", default=os.environ.get("DATABASE_URL", "postgresql://smart_capex:smart_capex@localhost:5432/smart_capex"))
    args = parser.parse_args()
    await publish(args.db_url)


if __name__ == "__main__":
    asyncio.run(main())
