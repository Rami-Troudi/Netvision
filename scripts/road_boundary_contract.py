"""Strict boundary coverage with measured repair of sub-millimetre GEOS residue."""
from __future__ import annotations

BOUNDARY_CONTRACT_VERSION = "exact-coveredby-residue-v1"
INSET_DEGREES = 1e-12
MAX_REPAIR_METRES = 0.001


async def enforce_boundary_contract(connection, table: str, boundary_wkt: str) -> dict:
    if table not in {"road_stage", "stage4.road"}:
        raise ValueError("Unsupported road staging table")
    await connection.execute("CREATE TEMP TABLE clip_boundary AS SELECT ST_GeomFromText($1,4326) geom", boundary_wkt)
    await connection.execute("ALTER TABLE clip_boundary ADD COLUMN interior geometry")
    await connection.execute("UPDATE clip_boundary SET interior=ST_Buffer(geom,$1)", -INSET_DEGREES)
    await connection.execute("CREATE TEMP TABLE clip_parts AS SELECT (ST_Dump(ST_Subdivide(geom,256))).geom geom FROM clip_boundary")
    await connection.execute("CREATE INDEX ON clip_parts USING gist(geom); ANALYZE clip_parts")
    await connection.execute(f"""CREATE TEMP TABLE boundary_repairs AS
        SELECT r.canonical_id, r.geom old_geom,
            ST_Multi(ST_CollectionExtract(ST_Intersection(r.geom,b.interior),2)) geom
        FROM {table} r CROSS JOIN clip_boundary b
        WHERE NOT EXISTS (SELECT 1 FROM clip_parts p WHERE r.geom && p.geom AND ST_CoveredBy(r.geom,p.geom))
            AND NOT ST_CoveredBy(r.geom,b.geom)""")
    result = dict(await connection.fetchrow("""SELECT count(*) repaired_segments,
        coalesce(max(ST_HausdorffDistance(ST_Transform(r.old_geom,32632),ST_Transform(r.geom,32632))),0) max_displacement_metres,
        count(*) FILTER (WHERE ST_IsEmpty(r.geom) OR NOT ST_IsValid(r.geom) OR NOT ST_CoveredBy(r.geom,b.geom)) invalid_repairs
        FROM boundary_repairs r CROSS JOIN clip_boundary b"""))
    if result["invalid_repairs"] or result["max_displacement_metres"] > MAX_REPAIR_METRES:
        raise ValueError(f"Boundary correction exceeds measured numerical-residue contract: {result}")
    await connection.execute(f"UPDATE {table} r SET geom=c.geom FROM boundary_repairs c WHERE r.canonical_id=c.canonical_id")
    return {**result, "version": BOUNDARY_CONTRACT_VERSION, "inset_degrees": INSET_DEGREES,
            "acceptance": "Exact ST_CoveredBy; no tolerance in certification"}
