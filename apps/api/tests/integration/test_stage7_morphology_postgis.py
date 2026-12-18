"""Opt-in PostGIS contract tests for Stage 7 morphology aggregation."""

from __future__ import annotations

import os

import asyncpg
import pytest

pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(
        os.getenv("RUN_STAGE7_POSTGIS") != "1" or not os.getenv("DATABASE_URL"),
        reason="opt-in PostGIS morphology contract test",
    ),
]


async def test_crossing_building_is_counted_once_and_area_is_split_70_30() -> None:
    connection = await asyncpg.connect(os.environ["DATABASE_URL"])
    try:
        row = await connection.fetchrow(
            """
            WITH admins AS (
                SELECT 'left'::text AS code,
                       ST_MakeEnvelope(0, 0, 7, 10, 32632) AS geom
                UNION ALL
                SELECT 'right'::text,
                       ST_MakeEnvelope(7, 0, 10, 10, 32632)
            ), building AS (
                SELECT 'crossing-1'::text AS canonical_id,
                       ST_MakeEnvelope(0, 0, 10, 10, 32632) AS geom
            ), assigned AS (
                SELECT DISTINCT ON (b.canonical_id)
                       b.canonical_id, a.code
                FROM admins a
                JOIN building b ON ST_Intersects(a.geom, b.geom)
                WHERE ST_Covers(a.geom, ST_PointOnSurface(b.geom))
                ORDER BY b.canonical_id, a.code
            ), contributions AS (
                SELECT a.code,
                       ST_Area(ST_Intersection(a.geom, b.geom)) AS area_m2
                FROM admins a CROSS JOIN building b
                WHERE ST_Intersects(a.geom, b.geom)
            )
            SELECT
                (SELECT count(*) FROM assigned) AS assigned_count,
                (SELECT code FROM assigned) AS assigned_code,
                (SELECT count(*) FROM contributions) AS contribution_count,
                (SELECT area_m2 FROM contributions WHERE code = 'left') AS left_area_m2,
                (SELECT area_m2 FROM contributions WHERE code = 'right') AS right_area_m2
            """
        )
        assert row["assigned_count"] == 1
        assert row["assigned_code"] == "left"
        assert row["contribution_count"] == 2
        assert row["left_area_m2"] == pytest.approx(70.0)
        assert row["right_area_m2"] == pytest.approx(30.0)
    finally:
        await connection.close()


async def test_partial_zero_and_height_coverage_remain_distinct() -> None:
    connection = await asyncpg.connect(os.environ["DATABASE_URL"])
    try:
        row = await connection.fetchrow(
            """
            WITH admin AS (
                SELECT ST_MakeEnvelope(0, 0, 10, 10, 32632) AS geom
            ), footprint AS (
                SELECT ST_MakeEnvelope(0, 0, 5, 10, 32632) AS geom
            ), height AS (
                SELECT ST_MakeEnvelope(0, 0, 2, 10, 32632) AS geom
            ), outside AS (
                SELECT ST_MakeEnvelope(20, 20, 21, 21, 32632) AS geom
            )
            SELECT
                ST_Area(ST_Intersection(admin.geom, footprint.geom))
                    / ST_Area(admin.geom) AS footprint_ratio,
                ST_Area(ST_Intersection(admin.geom, height.geom))
                    / ST_Area(admin.geom) AS height_ratio,
                ST_Area(ST_Intersection(admin.geom, outside.geom)) AS zero_area
            FROM admin CROSS JOIN footprint CROSS JOIN height CROSS JOIN outside
            """
        )
        assert row["footprint_ratio"] == pytest.approx(0.5)
        assert row["height_ratio"] == pytest.approx(0.2)
        assert row["zero_area"] == pytest.approx(0.0)
    finally:
        await connection.close()


async def test_partial_coverage_denominator_uses_covered_area() -> None:
    connection = await asyncpg.connect(os.environ["DATABASE_URL"])
    try:
        row = await connection.fetchrow(
            """
            WITH admin AS (
                SELECT ST_MakeEnvelope(0, 0, 10, 10, 32632) AS geom
            ), coverage AS (
                SELECT ST_MakeEnvelope(0, 0, 5, 10, 32632) AS geom
            ), buildings AS (
                SELECT ST_MakeEnvelope(0, 0, 1, 1, 32632) AS geom
                UNION ALL
                SELECT ST_MakeEnvelope(1, 0, 2, 1, 32632)
            ), summary AS (
                SELECT
                    ST_Area(ST_Intersection(admin.geom, coverage.geom)) AS covered_area_m2,
                    SUM(ST_Area(ST_Intersection(buildings.geom, coverage.geom))) AS footprint_m2,
                    count(*) FILTER (WHERE ST_Covers(coverage.geom, ST_PointOnSurface(buildings.geom))) AS building_count
                FROM admin CROSS JOIN coverage CROSS JOIN buildings
                GROUP BY admin.geom, coverage.geom
            )
            SELECT covered_area_m2,
                   footprint_m2 / covered_area_m2 AS gsi,
                   building_count / (covered_area_m2 / 1000000.0) AS density_per_km2
            FROM summary
            """
        )
        assert row["covered_area_m2"] == pytest.approx(50.0)
        assert row["gsi"] == pytest.approx(0.04)
        assert row["density_per_km2"] == pytest.approx(40_000.0)
    finally:
        await connection.close()


async def test_cross_boundary_edge_cases_preserve_assignment_and_area_rules() -> None:
    connection = await asyncpg.connect(os.environ["DATABASE_URL"])
    try:
        row = await connection.fetchrow(
            """
            WITH admins AS (
                SELECT 'left'::text AS code, ST_MakeEnvelope(0, 0, 5, 10, 32632) AS geom
                UNION ALL
                SELECT 'right', ST_MakeEnvelope(5, 0, 10, 10, 32632)
            ), raw_buildings(canonical_id, geom) AS (
                VALUES
                  ('half', ST_MakeEnvelope(0, 0, 10, 10, 32632)),
                  ('touch', ST_MakeEnvelope(-1, 1, 0, 2, 32632)),
                  ('multipart', ST_Collect(ST_MakeEnvelope(1, 1, 2, 2, 32632), ST_MakeEnvelope(8, 1, 9, 2, 32632))),
                  ('invalid', ST_GeomFromText('POLYGON((1 1,4 4,1 4,4 1,1 1))', 32632)),
                  ('zero', ST_GeomFromText('POLYGON((1 1,1 1,1 1,1 1))', 32632))
            ), buildings AS (
                SELECT canonical_id,
                       CASE WHEN ST_IsValid(geom) THEN geom ELSE ST_MakeValid(geom) END AS geom
                FROM raw_buildings
            ), assigned AS (
                SELECT DISTINCT ON (b.canonical_id) b.canonical_id, a.code
                FROM admins a
                JOIN buildings b ON b.geom && a.geom AND ST_Covers(a.geom, ST_PointOnSurface(b.geom))
                WHERE NOT ST_IsEmpty(b.geom) AND ST_Area(b.geom) > 0
                ORDER BY b.canonical_id, a.code
            ), contributions AS (
                SELECT b.canonical_id, a.code, ST_Area(ST_Intersection(a.geom, b.geom)) AS area_m2
                FROM admins a
                JOIN buildings b ON ST_Intersects(a.geom, b.geom)
                WHERE NOT ST_IsEmpty(b.geom) AND ST_Area(b.geom) > 0
                  AND ST_Area(ST_Intersection(a.geom, b.geom)) > 0
            )
            SELECT
              (SELECT count(*) FROM assigned WHERE canonical_id = 'half') AS half_assignments,
              (SELECT area_m2 FROM contributions WHERE canonical_id = 'half' AND code = 'left') AS half_left,
              (SELECT area_m2 FROM contributions WHERE canonical_id = 'half' AND code = 'right') AS half_right,
              (SELECT COALESCE(sum(area_m2), 0) FROM contributions WHERE canonical_id = 'touch') AS touch_area,
              (SELECT count(*) FROM contributions WHERE canonical_id = 'multipart' AND area_m2 > 0) AS multipart_parts,
              (SELECT count(*) FROM assigned WHERE canonical_id = 'invalid') AS invalid_assignments,
              (SELECT count(*) FROM contributions WHERE canonical_id = 'zero') AS zero_contributions
            """
        )
        assert row["half_assignments"] == 1
        assert row["half_left"] == pytest.approx(50.0)
        assert row["half_right"] == pytest.approx(50.0)
        assert row["touch_area"] == pytest.approx(0.0)
        assert row["multipart_parts"] == 2
        assert row["invalid_assignments"] == 1
        assert row["zero_contributions"] == 0
    finally:
        await connection.close()
# ruff: noqa: E501
