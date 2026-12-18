"""Atomically republish a verified existing dataset after numerical boundary repair."""
import asyncio
import hashlib
import json
from pathlib import Path

import asyncpg
from shapely.geometry import shape

import ingest_phase3_roads as ingestion
from compare_road_normalization import local_database_url
from road_boundary_contract import BOUNDARY_CONTRACT_VERSION, enforce_boundary_contract


async def main():
    governed = ingestion.verify_semantic_sources(ingestion.DEFAULT_SOURCE_CONTRACT,
        ingestion.DEFAULT_BOUNDARY, Path("data/stage4/phase3/tunisia-260831.osm.pbf"),
        ingestion.DEFAULT_OSM_INDEX, ingestion.DEFAULT_ALIAS_CSV)
    boundary = shape(json.loads(ingestion.DEFAULT_BOUNDARY.read_text())["features"][0]["geometry"])
    connection = await asyncpg.connect(local_database_url())
    try:
        async with connection.transaction():
            await connection.execute("LOCK TABLE stage4.road_publication IN EXCLUSIVE MODE")
            publication = await connection.fetchrow("SELECT * FROM stage4.road_publication WHERE dataset_id='stage4.roads.overture'")
            source_manifest = json.loads(publication["source_manifest"])
            if any(source_manifest["checksums"].get(k) != v for k, v in governed["checksums"].items()):
                raise ValueError("Live publication differs from governed source inputs")
            inputs = {**source_manifest["checksums"],
                "transformation": ingestion.sha256_file(Path(ingestion.__file__)),
                "boundary_contract_version": BOUNDARY_CONTRACT_VERSION,
                "boundary_contract_sha256": ingestion.sha256_file(Path("scripts/road_boundary_contract.py"))}
            revision = "overture-roads-2026-08-19.0-semantic-" + hashlib.sha256(
                json.dumps(inputs, sort_keys=True).encode()).hexdigest()[:16]
            if revision == publication["dataset_revision"]:
                raise ValueError("Refuse to mutate an already published revision")
            result = await enforce_boundary_contract(connection, "stage4.road", boundary.wkt)
            for table, tolerance in (("road_major", 0.0025), ("road_regional", 0.0008)):
                await connection.execute(f"UPDATE stage4.{table} r SET geom=ST_Multi(ST_Simplify(c.geom,$1)) FROM boundary_repairs c WHERE r.id=c.canonical_id", tolerance)
            await connection.execute("""UPDATE stage4.road_route_segment r SET geom=c.geom,
                geom_z7=ST_Multi(ST_SimplifyPreserveTopology(c.geom,0.0025)),
                geom_z12=ST_Multi(ST_SimplifyPreserveTopology(c.geom,0.0008))
                FROM boundary_repairs c WHERE r.segment_id=c.canonical_id""")
            await connection.execute("""UPDATE stage4.road_route rr SET member_geometry_km=m.member_km,
                unique_geometry_km=m.unique_km, link_geometry_km=m.link_km, coverage_km=m.member_km,
                component_count=m.components FROM (
                    SELECT s.route_key, sum(ST_Length(r.geom::geography))/1000.0 member_km,
                    ST_Length(ST_UnaryUnion(ST_Collect(r.geom))::geography)/1000.0 unique_km,
                    coalesce(sum(ST_Length(r.geom::geography)) FILTER (WHERE r.is_link),0)/1000.0 link_km,
                    ST_NumGeometries(ST_LineMerge(ST_UnaryUnion(ST_Collect(r.geom)))) components
                    FROM stage4.road_route_membership s JOIN stage4.road r ON r.canonical_id=s.segment_canonical_id
                    WHERE s.route_key IN (SELECT m.route_key FROM stage4.road_route_membership m JOIN boundary_repairs b ON b.canonical_id=m.segment_canonical_id)
                    GROUP BY s.route_key) m WHERE m.route_key=rr.route_key""")
            for table in ("road", "road_major", "road_regional", "road_route_segment", "road_route_membership"):
                await connection.execute(f"UPDATE stage4.{table} SET dataset_revision=$1", revision)
            source_manifest["checksums"] = inputs
            source_manifest["boundary_repair"] = result
            await connection.execute("""UPDATE stage4.road_publication SET dataset_revision=$1,
                source_manifest=$2::jsonb,published_at=now() WHERE dataset_id='stage4.roads.overture'""",
                revision, json.dumps(source_manifest))
            result.update({"previous_revision": publication["dataset_revision"], "dataset_revision": revision,
                           "physical_segments": await connection.fetchval("SELECT count(*) FROM stage4.road"),
                           "memberships": await connection.fetchval("SELECT count(*) FROM stage4.road_route_membership"),
                           "geometry_repair_reproducible_in_normal_ingestion": True})
        Path("analysis/phase4/road_boundary_repair.json").write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps(result))
    finally:
        await connection.close()


if __name__ == "__main__":
    asyncio.run(main())
