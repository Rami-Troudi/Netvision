#!/usr/bin/env python3
"""Generate machine evidence first, then the pre-telecom road report from it."""
from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

import asyncpg
from shapely.geometry import shape


def fetch_tile(url: str) -> tuple[int, bytes]:
    with urlopen(url, timeout=15) as response:
        return response.status, response.read()


async def collect(database_url: str, martin_url: str, boundary_path: Path) -> dict[str, object]:
    connection = await asyncpg.connect(database_url)
    try:
        scalar_queries = {
            "feature_count": "SELECT count(*) FROM stage4.road",
            "invalid_geometry": "SELECT count(*) FROM stage4.road WHERE NOT ST_IsValid(geom)",
            "empty_geometry": "SELECT count(*) FROM stage4.road WHERE ST_IsEmpty(geom)",
            "orphan_memberships": """SELECT count(*) FROM stage4.road_route_membership m
                LEFT JOIN stage4.road r ON r.canonical_id=m.segment_canonical_id
                WHERE r.canonical_id IS NULL""",
            "unreviewed_inferred_memberships": """SELECT count(*)
                FROM stage4.road_route_membership
                WHERE identity_source='reviewed_topology_bridge' AND review_status<>'accepted'""",
            "unknown_provenance_values": """SELECT count(*) FROM stage4.road_route_membership
                WHERE identity_source NOT IN ('overture_structured_route',
                'overture_linked_osm_way_ref','overture_linked_osm_relation',
                'governed_alias_normalization','reviewed_topology_bridge')
                OR identity_source IS NULL""",
            "membership_count": "SELECT count(*) FROM stage4.road_route_membership",
            "route_count": "SELECT count(*) FROM stage4.road_route",
            "alias_count": "SELECT count(*) FROM stage4.road_route_alias",
            "national_multi_route_segments": """SELECT count(*) FROM (
                SELECT segment_canonical_id FROM stage4.road_route_membership
                GROUP BY segment_canonical_id HAVING count(*) > 1) q""",
            "dataset_revision": """SELECT dataset_revision FROM stage4.road_publication
                WHERE dataset_id='stage4.roads.overture'""",
        }
        database = {
            key: await connection.fetchval(query) for key, query in scalar_queries.items()
        }
        boundary_json = json.loads(boundary_path.read_text(encoding="utf-8"))
        boundary = shape(
            boundary_json["features"][0]["geometry"]
            if "features" in boundary_json
            else boundary_json["geometry"]
        )
        await connection.execute(
            "CREATE TEMP TABLE governed_boundary AS SELECT ST_GeomFromText($1,4326) geom",
            boundary.wkt,
        )
        await connection.execute("""CREATE TEMP TABLE boundary_parts AS
            SELECT (ST_Dump(ST_Subdivide(geom,256))).geom geom FROM governed_boundary""")
        await connection.execute("CREATE INDEX ON boundary_parts USING gist(geom); ANALYZE boundary_parts")
        await connection.execute("""CREATE TEMP TABLE boundary_candidates AS
            SELECT r.canonical_id FROM stage4.road r
            WHERE NOT EXISTS (SELECT 1 FROM boundary_parts b
                WHERE r.geom && b.geom AND ST_CoveredBy(r.geom,b.geom))""")
        out_of_bound = await connection.fetchval("""SELECT count(*) FROM stage4.road r
            JOIN boundary_candidates c USING(canonical_id)
            CROSS JOIN governed_boundary b WHERE NOT ST_CoveredBy(r.geom,b.geom)""")
        shared = dict(await connection.fetchrow("""SELECT r.canonical_id AS segment_id,
            ST_X(ST_PointOnSurface(r.geom)) longitude, ST_Y(ST_PointOnSurface(r.geom)) latitude,
            m.route_keys FROM stage4.road r JOIN (
                SELECT segment_canonical_id, array_agg(route_key ORDER BY route_key) route_keys
                FROM stage4.road_route_membership GROUP BY segment_canonical_id HAVING count(*)>1
            ) m ON m.segment_canonical_id=r.canonical_id ORDER BY r.canonical_id LIMIT 1"""))
    finally:
        await connection.close()

    revision = str(database["dataset_revision"])
    tiles: list[dict[str, object]] = []
    for z, x, y in ((6, 33, 25), (8, 135, 99), (9, 270, 199), (12, 2163, 1596)):
        query = urlencode({"route_key": "A1", "revision": revision})
        url = f"{martin_url.rstrip('/')}/road_route_selection_v2/{z}/{x}/{y}?{query}"
        started = time.perf_counter()
        status, payload = await asyncio.to_thread(fetch_tile, url)
        tiles.append({"tile": f"{z}/{x}/{y}", "status": status, "bytes": len(payload),
                      "latency_ms": round((time.perf_counter() - started) * 1000, 3)})

    shared_tiles = []
    z = 12
    x = int((shared["longitude"] + 180) / 360 * 2**z)
    y = int((1 - math.asinh(math.tan(math.radians(shared["latitude"]))) / math.pi) / 2 * 2**z)
    for route_key in shared["route_keys"]:
        query = urlencode({"route_key": route_key, "revision": revision})
        status, payload = await asyncio.to_thread(fetch_tile,
            f"{martin_url.rstrip('/')}/road_route_selection_v2/{z}/{x}/{y}?{query}")
        shared_tiles.append({"route_key": route_key, "tile": f"{z}/{x}/{y}", "status": status,
            "bytes": len(payload), "contains_shared_segment_id": shared["segment_id"].encode() in payload})
    gates = {
        "zero_invalid_geometry": database["invalid_geometry"] == 0,
        "zero_empty_geometry": database["empty_geometry"] == 0,
        "zero_orphan_memberships": database["orphan_memberships"] == 0,
        "zero_unreviewed_inferred_memberships": database["unreviewed_inferred_memberships"] == 0,
        "known_provenance_vocabulary_only": database["unknown_provenance_values"] == 0,
        "zero_out_of_bound_geometry": out_of_bound == 0,
        "representative_tiles_populated": all(
            tile["status"] == 200 and int(tile["bytes"]) > 0 for tile in tiles
        ),
        "shared_segment_selectable_in_each_route": all(
            tile["status"] == 200 and tile["contains_shared_segment_id"] for tile in shared_tiles),
    }
    return {
        "generated_at": datetime.now(UTC).isoformat(),
        "status": "pass" if all(gates.values()) else "fail",
        "database": database,
        "selection_tiles": tiles,
        "multi_route_example": shared,
        "multi_route_selection_tiles": shared_tiles,
        "gates": gates,
        "boundary_audit": {
            "method": "exact ST_CoveredBy on subdivision-identified candidates",
            "out_of_bound_geometry": out_of_bound,
        },
    }


def render_report(evidence: dict[str, object]) -> str:
    database = evidence["database"]
    tiles = evidence["selection_tiles"]
    gates = evidence["gates"]
    gate_rows = "\n".join(
        f"| {name} | {'PASS' if passed else 'FAIL'} |" for name, passed in gates.items()
    )
    tile_rows = "\n".join(
        f"| {tile['tile']} | {tile['status']} | {tile['bytes']} |" for tile in tiles
    )
    return f"""# Smart CapEx — Road Runtime Certification

Certification snapshot only; this is not the integrated foundation freeze authority.
Use the retained machine evidence under `analysis/phase4/` for the governed freeze state.

- Status: **{str(evidence['status']).upper()}**
- Dataset revision: `{database['dataset_revision']}`
- Physical segments: {database['feature_count']}
- Explicit memberships: {database['membership_count']}
- Canonical routes: {database['route_count']}
- Real national multi-route segments: {database['national_multi_route_segments']}
- Executable aliases: {database['alias_count']}
- Corridor length: **unknown** unless independently established; member and unique geometry metrics are separate database fields.

## Governed validation

| Gate | Result |
| --- | --- |
{gate_rows}

## Route-scoped selection MVT measurements

These are populated A1 tiles. HTTP 204 is never recorded as a populated pass.

| z/x/y | HTTP | bytes |
| --- | ---: | ---: |
{tile_rows}

## Truth constraints

Overture remains the physical geometry foundation. Canonical identity comes only from explicit route memberships linked through structured Overture evidence or deterministic OSM record IDs. Local names, proximity, ramps and links do not establish route identity. Route names, authority, status, continuity and corridor length remain null or unknown where route-level evidence is absent.
"""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    parser.add_argument("--martin-url", default="http://127.0.0.1:3000")
    parser.add_argument("--boundary", type=Path, required=True)
    parser.add_argument("--evidence", type=Path, default=Path("analysis/phase4/road_runtime_certification.json"))
    parser.add_argument("--report", type=Path, help="Optional standalone certification report")
    args = parser.parse_args()
    if not args.database_url:
        raise SystemExit("DATABASE_URL is required")
    evidence = asyncio.run(collect(args.database_url, args.martin_url, args.boundary))
    args.evidence.parent.mkdir(parents=True, exist_ok=True)
    args.evidence.write_text(json.dumps(evidence, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    if args.report:
        args.report.write_text(render_report(evidence), encoding="utf-8")
    print(json.dumps({"status": evidence["status"], "evidence": str(args.evidence), "report": str(args.report)}))
    if evidence["status"] != "pass":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
