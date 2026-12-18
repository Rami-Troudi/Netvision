"""Measure strict boundary failures before choosing any geometry correction."""
import asyncio
import json
from pathlib import Path

import asyncpg
from shapely.geometry import shape

from compare_road_normalization import local_database_url


async def main():
    data = json.loads(Path("data/stage4/phase2/work/tunisia-processing-boundary.geojson").read_text())
    boundary = shape(data["features"][0]["geometry"])
    conn = await asyncpg.connect(local_database_url())
    try:
        await conn.execute("CREATE TEMP TABLE b AS SELECT ST_GeomFromText($1,4326) geom", boundary.wkt)
        await conn.execute("CREATE TEMP TABLE parts AS SELECT (ST_Dump(ST_Subdivide(geom,256))).geom geom FROM b")
        await conn.execute("CREATE INDEX ON parts USING gist(geom); ANALYZE parts")
        await conn.execute("""CREATE TEMP TABLE failures AS SELECT r.* FROM stage4.road r CROSS JOIN b
            WHERE NOT EXISTS (SELECT 1 FROM parts p WHERE r.geom && p.geom AND ST_CoveredBy(r.geom,p.geom))
            AND NOT ST_CoveredBy(r.geom,b.geom)""")
        measurements = dict(await conn.fetchrow("""SELECT count(*) failures,
            max(ST_Length(ST_Difference(r.geom,b.geom)::geography)) max_outside_m,
            sum(ST_Length(ST_Difference(r.geom,b.geom)::geography)) total_outside_m,
            count(*) FILTER (WHERE ST_CoveredBy(ST_Intersection(r.geom,b.geom),b.geom)) repaired_by_reintersection,
            count(*) FILTER (WHERE ST_CoveredBy(ST_Intersection(r.geom,ST_Buffer(b.geom,-1e-10)),b.geom)) repaired_by_interior_clip,
            count(*) FILTER (WHERE ST_IsEmpty(ST_Intersection(r.geom,ST_Buffer(b.geom,-1e-10)))) empty_after_interior_clip
            FROM failures r CROSS JOIN b"""))
        examples = [dict(row) for row in await conn.fetch("""SELECT r.canonical_id,
            ST_Length(ST_Difference(r.geom,b.geom)::geography) outside_m,
            ST_AsText(ST_Difference(r.geom,b.geom)) outside_wkt
            FROM failures r CROSS JOIN b ORDER BY outside_m DESC LIMIT 5""")]
        result = {"measurements": measurements, "examples": examples}
        Path("analysis/phase4/road_boundary_residue_audit.json").write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps(measurements))
    finally:
        await conn.close()


if __name__ == "__main__":
    asyncio.run(main())
