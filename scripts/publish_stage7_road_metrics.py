#!/usr/bin/env python3
"""Publish descriptive road aggregates from the live OSM/PostGIS foundation."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from datetime import datetime, timezone

import asyncpg

DERIVATION_VERSION = "stage7-roads-v1"
DATASET_REVISION = "stage4-osm-roads-v2"
ADMIN_REVISION = "stage7-admin-rgph2024-reconciled-v1"


def geometry_scoped_metric(
    value: float | None, geometry_available: bool
) -> tuple[float | None, str]:
    if not geometry_available:
        return None, "unavailable"
    return value, "available"


async def publish(db_url: str) -> int:
    conn = await asyncpg.connect(db_url)
    try:
        # 1. Pre-fetch households
        hh_rows = await conn.fetch(
            "SELECT admin_code, value FROM stage4.ins_value WHERE indicator_id = 'households_total' AND value IS NOT NULL"
        )
        households = {r["admin_code"]: float(r["value"]) for r in hh_rows}

        # 2. Pre-fetch admin areas
        area_rows = await conn.fetch(
            """
            SELECT code, admin_level,
                   ST_Area(ST_Transform(geom, 32632)) / 1000000.0 AS area_km2,
                   ST_Area(ST_Transform(geom, 32632)) > 0 AS geometry_available
            FROM stage2.admin_unit
            """
        )
        admin_areas = {
            r["code"]: (
                float(r["area_km2"] or 0),
                bool(r["geometry_available"]),
            )
            for r in area_rows
        }

        records_to_insert = []
        generated_at = datetime.now(timezone.utc)
        provenance_json = json.dumps({
            "source_table": "stage4.osm_road",
            "length_crs": "EPSG:32632",
            "motorized_classes": ["MAJOR", "SECONDARY", "LOCAL"],
        })

        # Process by administrative level for performance and predictability
        for level in ["imada", "delegation", "governorate"]:
            print(f"Computing road aggregates for level '{level}'...", flush=True)
            rows = await conn.fetch(
                """
                WITH clipped AS MATERIALIZED (
                    SELECT
                        a.code,
                        a.admin_level,
                        r.id AS road_id,
                        r.highway,
                        r.generalized_class,
                        ST_Length(ST_Transform(
                            CASE WHEN ST_CoveredBy(r.geom, a.geom) THEN r.geom
                                 ELSE ST_Intersection(r.geom, a.geom)
                            END,
                            32632
                        )) / 1000.0 AS len_km
                    FROM stage2.admin_unit a
                    JOIN stage4.osm_road r ON ST_Intersects(r.geom, a.geom)
                    WHERE a.admin_level = $1
                ),
                agg AS (
                    SELECT
                        code,
                        admin_level,
                        COUNT(DISTINCT road_id)::integer AS road_feature_count,
                        COALESCE(SUM(len_km), 0) AS road_length_km,
                        COALESCE(SUM(len_km) FILTER (WHERE generalized_class IN ('MAJOR', 'SECONDARY', 'LOCAL')), 0) AS motorized_road_length_km,
                        COALESCE(SUM(len_km) FILTER (WHERE generalized_class = 'MAJOR'), 0) AS major_length_km,
                        COALESCE(SUM(len_km) FILTER (WHERE generalized_class = 'SECONDARY'), 0) AS secondary_length_km,
                        COALESCE(SUM(len_km) FILTER (WHERE generalized_class = 'LOCAL'), 0) AS local_length_km
                    FROM clipped
                    GROUP BY code, admin_level
                )
                SELECT
                    u.code,
                    u.admin_level,
                    COALESCE(a.road_feature_count, 0) AS road_feature_count,
                    COALESCE(a.road_length_km, 0) AS road_length_km,
                    COALESCE(a.motorized_road_length_km, 0) AS motorized_road_length_km,
                    COALESCE(a.major_length_km, 0) AS major_length_km,
                    COALESCE(a.secondary_length_km, 0) AS secondary_length_km,
                    COALESCE(a.local_length_km, 0) AS local_length_km
                FROM stage2.admin_unit u
                LEFT JOIN agg a ON a.code = u.code
                WHERE u.admin_level = $1
                ORDER BY u.code
                """,
                level,
            )
            print(f"  Fetched {len(rows)} units for level '{level}'.", flush=True)

            for row in rows:
                code_raw = str(row["code"])
                code_numeric = code_raw.removeprefix("TN")
                area_km2, geometry_available = admin_areas.get(code_raw, (0, False))

                road_length_km = float(row["road_length_km"] or 0)
                motorized_length_km = float(row["motorized_road_length_km"] or 0)
                major_length_km = float(row["major_length_km"] or 0)
                secondary_length_km = float(row["secondary_length_km"] or 0)
                local_length_km = float(row["local_length_km"] or 0)

                households_total = households.get(code_raw) or households.get(code_numeric)

                # Canonical motorized class shares: denominator is motorized road length (MAJOR + SECONDARY + LOCAL)
                # Excludes SERVICE_TRACK and NON_MOTOR. Shares sum to ~100%.
                motorized_total = major_length_km + secondary_length_km + local_length_km
                major_pct = (major_length_km / motorized_total * 100.0) if motorized_total > 0 else None
                secondary_pct = (secondary_length_km / motorized_total * 100.0) if motorized_total > 0 else None
                local_pct = (local_length_km / motorized_total * 100.0) if motorized_total > 0 else None

                # Residential street intensity: only computed where household data exists
                residential_intensity = (households_total / motorized_length_km) if (households_total is not None and motorized_length_km > 0) else None

                osm_limitation = (
                    "Length is clipped to the Stage 2 provisional administrative geometry; "
                    "OpenStreetMap completeness is not independently quantified."
                    if geometry_available
                    else "Administrative geometry is unavailable; spatial road metrics were not computed."
                )
                road_length, road_length_status = geometry_scoped_metric(
                    road_length_km, geometry_available
                )
                road_count, road_count_status = geometry_scoped_metric(
                    float(row["road_feature_count"]), geometry_available
                )

                values = (
                    (
                        "road_length_km",
                        "Longueur du réseau routier",
                        road_length,
                        "km",
                        road_length_status,
                        None,
                        osm_limitation,
                    ),
                    (
                        "road_feature_count",
                        "Nombre de tronçons routiers",
                        road_count,
                        "features",
                        road_count_status,
                        None,
                        osm_limitation,
                    ),
                    (
                        "motorized_road_length_per_km2",
                        "Densité de voirie motorisée",
                        motorized_length_km / area_km2 if area_km2 > 0 else None,
                        "km/km²",
                        "available" if area_km2 > 0 else "unavailable",
                        None,
                        osm_limitation,
                    ),
                    (
                        "road_class_major_pct",
                        "Part voirie majeure",
                        major_pct,
                        "%",
                        "available" if major_pct is not None else "unavailable",
                        None,
                        osm_limitation,
                    ),
                    (
                        "road_class_secondary_pct",
                        "Part voirie secondaire",
                        secondary_pct,
                        "%",
                        "available" if secondary_pct is not None else "unavailable",
                        None,
                        osm_limitation,
                    ),
                    (
                        "road_class_local_pct",
                        "Part voirie locale",
                        local_pct,
                        "%",
                        "available" if local_pct is not None else "unavailable",
                        None,
                        osm_limitation,
                    ),
                    (
                        "residential_street_intensity",
                        "Intensité résidentielle de la voirie",
                        residential_intensity,
                        "households/km",
                        "available" if residential_intensity is not None else "unavailable",
                        None,
                        "Ratio de ménages INS RGPH 2024 par km de voirie motorisée OSM; densité indicative uniquement.",
                    ),
                )

                for metric_id, label, value, unit, status, cov_ratio, lim in values:
                    records_to_insert.append((
                        metric_id,
                        row["code"],
                        row["admin_level"],
                        label,
                        value,
                        unit,
                        status,
                        DATASET_REVISION,
                        cov_ratio,
                        lim,
                        DERIVATION_VERSION,
                        provenance_json,
                        generated_at,
                        ADMIN_REVISION,
                    ))

        print(f"Deleting previous {DERIVATION_VERSION} records and inserting {len(records_to_insert)} new records...", flush=True)
        async with conn.transaction():
            await conn.execute(
                "DELETE FROM stage4.stage7_metric_public WHERE derivation_version = $1",
                DERIVATION_VERSION,
            )
            await conn.executemany(
                """
                INSERT INTO stage4.stage7_metric_public (
                    metric_id, admin_code, admin_level, label, theme, value, unit,
                    value_status, authority_category, dataset, reference_date,
                    dataset_revision, coverage_ratio, limitation, derivation_version,
                    provenance_details, generated_at, admin_revision
                ) VALUES ($1, $2, $3, $4, 'roads', $5, $6, $7,
                    'open_aggregated', 'OpenStreetMap Tunisia road foundation', '2026-09',
                    $8, $9, $10,
                    $11, $12::jsonb, $13, $14)
                """,
                records_to_insert,
            )

        print(f"Successfully published {len(records_to_insert)} road metric values.", flush=True)
        return len(records_to_insert)
    finally:
        await conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Publish real per-admin OSM road metrics"
    )
    parser.add_argument("--database-url", dest="database_url", default=None)
    parser.add_argument("--db-url", dest="database_url", default=None)
    args = parser.parse_args()
    db_url = args.database_url or os.environ.get("DATABASE_URL")
    if not db_url:
        parser.error("DATABASE_URL or --db-url / --database-url is required")
    published = asyncio.run(publish(db_url))
    print(f"published administrative road aggregates: {published}")


if __name__ == "__main__":
    main()
