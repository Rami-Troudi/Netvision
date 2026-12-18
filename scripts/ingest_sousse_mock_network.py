#!/usr/bin/env python3
"""Ingest synthetic network sites into stage5 and compute GIS-derived context.

Loads synthetic mock sites into stage5.network_site and computes
GIS-derived context metrics (population from governed statistical dots,
road length, administrative containment) into stage5.network_site_context.

Schema definition is governed by infra/db/migrations/022_stage5_network.sql.
"""

import asyncio
import csv
import os
import sys
import time
from pathlib import Path
import asyncpg

DB_URL = os.getenv(
    "DATABASE_URL",
    "postgresql://smart_capex:stage1_local_only@127.0.0.1:5432/smart_capex"
)
CSV_PATH = Path("data/mock/current_network/sousse_sites_v1.csv")

async def get_base_population_unit(conn: asyncpg.Connection) -> int:
    row = await conn.fetchrow("""
        SELECT base_unit
        FROM stage4.population_dot_publication
        WHERE dataset_id = 'stage4.ghsl.population-dots';
    """)
    if not row or row["base_unit"] is None:
        raise RuntimeError(
            "Population dot publication contract missing or uninitialized "
            "in stage4.population_dot_publication"
        )
    return int(row["base_unit"])

async def ingest_sites(conn: asyncpg.Connection, sites: list[dict]):
    site_records = [
        (
            s["site_id"],
            s["site_name"],
            float(s["longitude"]),
            float(s["latitude"]),
            float(s["coverage_range_m"]),
            s["urban_class"],
            "SYNTHETIC",
            s.get("generator_revision", "sousse-mock-v1"),
            s.get("range_model_revision", "sousse-mock-sites-v1-2026-09-03"),
            True,
        )
        for s in sites
    ]

    insert_sql = """
        INSERT INTO stage5.network_site (
            site_id, site_name, geom, coverage_range_m, urban_class,
            source_type, generator_revision, range_model_revision, is_mock
        ) VALUES (
            $1, $2, ST_SetSRID(ST_Point($3, $4), 4326), $5, $6, $7, $8, $9, $10
        )
        ON CONFLICT (site_id) DO UPDATE SET
            site_name = EXCLUDED.site_name,
            geom = EXCLUDED.geom,
            coverage_range_m = EXCLUDED.coverage_range_m,
            urban_class = EXCLUDED.urban_class,
            source_type = EXCLUDED.source_type,
            generator_revision = EXCLUDED.generator_revision,
            range_model_revision = EXCLUDED.range_model_revision,
            is_mock = EXCLUDED.is_mock;
    """
    await conn.executemany(insert_sql, site_records)
    print(f"Ingested {len(sites)} sites into stage5.network_site.")

def calculate_population_estimate(dot_count: int | None, base_unit: int | None) -> float | None:
    if dot_count is None or base_unit is None:
        return None
    return float(dot_count * base_unit)


async def compute_context(conn: asyncpg.Connection, sites: list[dict]):
    print("Computing GIS-derived context metrics for all sites...")
    t0 = time.time()
    base_unit = await get_base_population_unit(conn)
    print(f"Governed population base unit: {base_unit} inhabitants per dot.")

    for idx, s in enumerate(sites, 1):
        sid = s["site_id"]
        lon = float(s["longitude"])
        lat = float(s["latitude"])
        rng = float(s["coverage_range_m"])
        nom_area = float(s.get("nominal_footprint_area_km2", 0))
        uclass = s["urban_class"]

        # 1. Area of circular footprint (in km2)
        calc_area = await conn.fetchval("""
            SELECT (ST_Area(ST_Buffer(ST_SetSRID(ST_Point($1, $2), 4326)::geography, $3)) / 1000000.0)::float8;
        """, lon, lat, rng)
        area_km2 = nom_area if nom_area > 0 else float(calc_area or 0.0)

        # 2. Population in footprint: count(dots inside footprint) * base_unit
        dot_count = await conn.fetchval("""
            WITH site_buf AS (
                SELECT ST_Buffer(ST_SetSRID(ST_Point($1, $2), 4326)::geography, $3)::geometry as geom
            )
            SELECT count(*)::int
            FROM stage4.population_dot p, site_buf b
            WHERE ST_Intersects(p.geom, b.geom);
        """, lon, lat, rng)
        pop = calculate_population_estimate(dot_count, base_unit)
        density = round(pop / area_km2, 1) if (pop is not None and area_km2 > 0) else None

        # 3. Road length in footprint (in km)
        road_km = await conn.fetchval("""
            WITH site_buf AS (
                SELECT ST_Buffer(ST_SetSRID(ST_Point($1, $2), 4326)::geography, $3)::geometry as geom
            )
            SELECT COALESCE(SUM(ST_Length(ST_Intersection(r.geom, b.geom)::geography)) / 1000.0, 0.0)::float8
            FROM stage4.road r, site_buf b
            WHERE ST_Intersects(r.geom, b.geom);
        """, lon, lat, rng)
        road_km = float(road_km) if road_km is not None else None

        # 4. Administrative containment (deterministic ordering, no silent fallbacks)
        gov_row = await conn.fetchrow("""
            SELECT code, name_fr
            FROM stage2.governorates
            WHERE ST_Covers(geom, ST_SetSRID(ST_Point($1, $2), 4326))
               OR ST_Intersects(geom, ST_SetSRID(ST_Point($1, $2), 4326))
            ORDER BY CASE WHEN ST_Covers(geom, ST_SetSRID(ST_Point($1, $2), 4326)) THEN 0 ELSE 1 END, code
            LIMIT 1;
        """, lon, lat)
        gov_code = gov_row["code"] if gov_row else None
        gov_name = gov_row["name_fr"] if gov_row else None

        del_row = await conn.fetchrow("""
            SELECT code, name_fr
            FROM stage2.delegations
            WHERE ST_Covers(geom, ST_SetSRID(ST_Point($1, $2), 4326))
               OR ST_Intersects(geom, ST_SetSRID(ST_Point($1, $2), 4326))
            ORDER BY CASE WHEN ST_Covers(geom, ST_SetSRID(ST_Point($1, $2), 4326)) THEN 0 ELSE 1 END, code
            LIMIT 1;
        """, lon, lat)
        del_code = del_row["code"] if del_row else None
        del_name = del_row["name_fr"] if del_row else None

        await conn.execute("""
            INSERT INTO stage5.network_site_context (
                site_id, population_in_mock_footprint, mock_footprint_area_km2,
                population_density_per_km2, built_up_area_km2, built_up_share,
                road_length_km, governorate_code, governorate_name,
                delegation_code, delegation_name, urban_class, context_revision
            ) VALUES ($1, $2, $3, $4, NULL, NULL, $5, $6, $7, $8, $9, $10, $11)
            ON CONFLICT (site_id) DO UPDATE SET
                population_in_mock_footprint = EXCLUDED.population_in_mock_footprint,
                mock_footprint_area_km2 = EXCLUDED.mock_footprint_area_km2,
                population_density_per_km2 = EXCLUDED.population_density_per_km2,
                road_length_km = EXCLUDED.road_length_km,
                governorate_code = EXCLUDED.governorate_code,
                governorate_name = EXCLUDED.governorate_name,
                delegation_code = EXCLUDED.delegation_code,
                delegation_name = EXCLUDED.delegation_name,
                urban_class = EXCLUDED.urban_class,
                context_revision = EXCLUDED.context_revision,
                updated_at = now();
        """,
            sid,
            pop,
            round(area_km2, 3),
            density,
            round(road_km, 2) if road_km is not None else None,
            gov_code,
            gov_name,
            del_code,
            del_name,
            uclass,
            "stage5-remediated-v1-2026-09-04"
        )

        if idx % 25 == 0 or idx == len(sites):
            print(f"Processed {idx}/{len(sites)} sites ({time.time() - t0:.1f}s)...")

    print(f"Completed GIS context calculation for {len(sites)} sites in {time.time() - t0:.2f}s.")

async def main():
    if not CSV_PATH.exists():
        print(f"Error: {CSV_PATH} does not exist.", file=sys.stderr)
        sys.exit(1)

    with open(CSV_PATH, encoding="utf-8") as f:
        sites = list(csv.DictReader(f))

    print(f"Loaded {len(sites)} sites from {CSV_PATH}.")
    conn = await asyncpg.connect(DB_URL)
    try:
        await ingest_sites(conn, sites)
        await compute_context(conn, sites)
    finally:
        await conn.close()

if __name__ == "__main__":
    asyncio.run(main())
