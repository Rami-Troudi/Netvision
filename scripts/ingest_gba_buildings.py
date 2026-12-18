#!/usr/bin/env python3
"""Ingest acquired GBA footprint tiles without touching other building sources."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import time
from pathlib import Path
from typing import Any

import asyncpg
from stage7_gba_contract import load_gba_acquisition_manifest

SOURCE_PROVIDER = "TUM / Global Building Atlas"
SOURCE_DATASET = "GBA.ODbLPolygon"
SOURCE_RELEASE = "2024"
DATASET_REVISION = "stage7-gba-v1"
DEFAULT_SOURCE = Path("external/phase7/gba/e005_n35_e010_n30.geojson")
TILE_BOUNDS: dict[str, tuple[float, float, float, float]] = {
    "e005_n35_e010_n30": (5.0, 30.0, 10.0, 35.0),
    "e005_n40_e010_n35": (5.0, 35.0, 10.0, 40.0),
    "e010_n35_e015_n30": (10.0, 30.0, 15.0, 35.0),
    "e010_n40_e015_n35": (10.0, 35.0, 15.0, 40.0),
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def tile_name(path: Path) -> str:
    return path.stem.removesuffix(".geojson")


def tile_bounds_from_manifest(
    manifest: dict[str, object],
) -> dict[str, tuple[float, float, float, float]]:
    tiles = manifest["tiles"]
    return {
        str(tile["name"]): tuple(float(value) for value in tile["bbox_wgs84"])
        for tile in tiles
    }


async def ingest_gba(
    db_url: str,
    source_paths: list[Path] | None = None,
    batch_size: int = 10000,
    acquisition_manifest_path: Path | None = None,
    source_root: Path = Path("external/phase7/gba"),
) -> dict[str, Any]:
    acquisition = None
    if acquisition_manifest_path is not None:
        acquisition = load_gba_acquisition_manifest(acquisition_manifest_path)
        contract_tiles = acquisition["tiles"]
        tile_names = [str(tile["name"]) for tile in contract_tiles]
        if source_paths is None:
            source_paths = [source_root / f"{name}.geojson" for name in tile_names]
        elif [tile_name(path) for path in source_paths] != tile_names:
            raise ValueError("GBA source paths must follow the verified acquisition manifest tile set")
        tile_contracts = {str(tile["name"]): tile for tile in contract_tiles}
        tile_bounds = tile_bounds_from_manifest(acquisition)
        source_provider = SOURCE_PROVIDER
        source_dataset = SOURCE_DATASET
        source_release = str(acquisition["source_release"])
        dataset_revision = str(acquisition["dataset_revision"])
    else:
        tile_contracts = {}
        tile_bounds = TILE_BOUNDS
        source_provider = SOURCE_PROVIDER
        source_dataset = SOURCE_DATASET
        source_release = SOURCE_RELEASE
        dataset_revision = DATASET_REVISION
    if source_paths is None:
        source_paths = [DEFAULT_SOURCE]
    if not source_paths:
        raise ValueError("At least one GBA source tile is required")
    for path in source_paths:
        if not path.exists():
            raise FileNotFoundError(f"Source file not found: {path}")
    checksums = {path: sha256_file(path) for path in source_paths}
    if acquisition is not None:
        for path in source_paths:
            tile_contract = tile_contracts[tile_name(path)]
            expected = str(tile_contract["sha256"])
            expected_size = int(tile_contract["bytes"])
            if path.stat().st_size != expected_size:
                raise ValueError(
                    f"GBA size mismatch for {path.name}: expected {expected_size}, "
                    f"got {path.stat().st_size}; publication refused"
                )
            if checksums[path] != expected:
                raise ValueError(
                    f"GBA checksum mismatch for {path.name}: expected {expected}, "
                    f"got {checksums[path]}; publication refused"
                )
    conn = await asyncpg.connect(db_url)
    try:
        await conn.execute("""
            DROP TABLE IF EXISTS stage4.building_stage;
            CREATE UNLOGGED TABLE stage4.building_stage (
                canonical_id text NOT NULL, source_feature_id text NOT NULL,
                source_provider text NOT NULL, source_dataset text NOT NULL,
                source_release text NOT NULL, upstream_dataset text,
                dataset_revision text NOT NULL, geom_geojson text NOT NULL
            );
            DROP TABLE IF EXISTS stage4.gba_coverage_stage;
            CREATE UNLOGGED TABLE stage4.gba_coverage_stage (
                tile_name text NOT NULL, west double precision NOT NULL,
                south double precision NOT NULL, east double precision NOT NULL,
                north double precision NOT NULL
            );
        """)
        staged: list[tuple[object, ...]] = []
        total_staged = 0
        started = time.perf_counter()
        for path in source_paths:
            name = tile_name(path)
            bounds = tile_bounds.get(name)
            if bounds is None:
                raise ValueError(f"No governed GBA tile bounds for {name}")
            await conn.execute("INSERT INTO stage4.gba_coverage_stage VALUES ($1,$2,$3,$4,$5)", name, *bounds)
            with path.open("r", encoding="utf-8") as stream:
                for raw_line in stream:
                    line = raw_line.strip().rstrip(",")
                    if not line.startswith("{"):
                        continue
                    try:
                        feature = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if feature.get("type") != "Feature":
                        continue
                    props = feature.get("properties") or {}
                    source_id = str(props.get("id", ""))
                    if not source_id:
                        continue
                    staged.append((f"gba:{source_id}", source_id, source_provider, source_dataset,
                                   source_release, props.get("source"), dataset_revision,
                                   json.dumps(feature.get("geometry") or {})))
                    if len(staged) >= batch_size:
                        await conn.copy_records_to_table("building_stage", schema_name="stage4", records=staged,
                                                         columns=["canonical_id", "source_feature_id", "source_provider", "source_dataset", "source_release", "upstream_dataset", "dataset_revision", "geom_geojson"])
                        total_staged += len(staged)
                        staged = []
        if staged:
            await conn.copy_records_to_table("building_stage", schema_name="stage4", records=staged,
                                             columns=["canonical_id", "source_feature_id", "source_provider", "source_dataset", "source_release", "upstream_dataset", "dataset_revision", "geom_geojson"])
            total_staged += len(staged)
        print(f"Staged {total_staged:,} GBA features in {time.perf_counter() - started:.1f}s.", flush=True)

        combined_checksum = hashlib.sha256("".join(checksums[path] for path in source_paths).encode()).hexdigest()
        publication_limitations = [{"code": "height_nullable_outside_integrated_tiles", "description": "La hauteur est nulle hors de la couverture raster GBA intégrée."},
                                    {"code": "acquired_tiles", "description": "Empreintes limitées aux tuiles GBA effectivement acquises et listées dans le manifeste."}]
        async with conn.transaction():
            # Source-specific refresh: Overture and any other provider remain untouched.
            await conn.execute("DELETE FROM stage4.building WHERE source_provider = $1 AND dataset_revision = $2", source_provider, dataset_revision)
            await conn.execute("""
                INSERT INTO stage4.building (canonical_id, source_feature_id, source_provider, source_dataset,
                    source_release, upstream_dataset, dataset_revision, footprint_area_m2, geom, height_m, height_source, height_quality)
                SELECT DISTINCT ON (source_feature_id) canonical_id, source_feature_id, source_provider, source_dataset,
                    source_release, upstream_dataset, dataset_revision, ST_Area(ST_Transform(g, 32632)),
                    ST_Multi(ST_Transform(g, 4326)), NULL, NULL, 'unknown'
                FROM (SELECT *, ST_SetSRID(ST_GeomFromGeoJSON(geom_geojson), 3857) AS g FROM stage4.building_stage) staged
                WHERE ST_IsValid(g) AND NOT ST_IsEmpty(g)
                ORDER BY source_feature_id, canonical_id
            """)
            final_count = await conn.fetchval("SELECT COUNT(*) FROM stage4.building WHERE source_provider = $1 AND dataset_revision = $2", source_provider, dataset_revision)
            await conn.execute("DELETE FROM stage4.building_source_coverage WHERE source_provider = $1 AND source_dataset = $2 AND dataset_revision = $3 AND coverage_type = 'footprint'", source_provider, source_dataset, dataset_revision)
            await conn.execute("""
                INSERT INTO stage4.building_source_coverage (source_provider, source_dataset, dataset_revision, coverage_geom, coverage_area_km2, coverage_type, metadata)
                SELECT $1, $2, $3,
                       ST_Multi(ST_Intersection(ST_UnaryUnion(ST_Collect(ST_MakeEnvelope(west,south,east,north,4326))),
                           (SELECT ST_UnaryUnion(ST_Collect(geom)) FROM stage2.admin_unit))),
                       ST_Area(ST_Transform(ST_Intersection(ST_UnaryUnion(ST_Collect(ST_MakeEnvelope(west,south,east,north,4326))),
                           (SELECT ST_UnaryUnion(ST_Collect(geom)) FROM stage2.admin_unit)), 32632)) / 1000000.0,
                       'footprint', jsonb_build_object('tiles', jsonb_agg(tile_name), 'tile_checksums', $4::jsonb)
                FROM stage4.gba_coverage_stage;
            """, source_provider, source_dataset, dataset_revision, json.dumps({tile_name(path): checksums[path] for path in source_paths}))
            await conn.execute("""
                INSERT INTO stage4.building_publication (dataset_id, source_provider, source_dataset, source_release,
                    dataset_revision, artifact_checksum_sha256, feature_count, min_zoom, max_zoom, tile_schema_version,
                    published_at, provenance, limitations)
                VALUES ($1,$2,$3,$4,$5,$6,$7,15,22,'v1',now(),$8,$9::jsonb)
                ON CONFLICT (dataset_id) DO UPDATE SET artifact_checksum_sha256=EXCLUDED.artifact_checksum_sha256,
                    feature_count=EXCLUDED.feature_count, published_at=now(), provenance=EXCLUDED.provenance, limitations=EXCLUDED.limitations
            """, dataset_revision, source_provider, source_dataset, source_release, dataset_revision,
                combined_checksum, final_count, f"Global Building Atlas (TUM) ODbL polygon release {source_release}.", json.dumps(publication_limitations))
            await conn.execute("""
                UPDATE stage4.building_publication
                SET height_known_count = 0,
                    height_coverage_ratio = 0,
                    height_coverage_area_km2 = 0
                WHERE dataset_id = $1
            """, dataset_revision)
            await conn.execute("DROP TABLE stage4.building_stage")
            await conn.execute("DROP TABLE stage4.gba_coverage_stage")
        print(f"Published {final_count:,} GBA buildings from {len(source_paths)} tile(s).", flush=True)
        return {"feature_count": int(final_count), "tiles": [tile_name(path) for path in source_paths], "checksum": combined_checksum}
    finally:
        await conn.close()


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-url", default=os.environ.get("DATABASE_URL", "postgresql://smart_capex:smart_capex@localhost:5432/smart_capex"))
    parser.add_argument("--source", action="append", type=Path, dest="sources", help="Acquired GBA tile; repeat per tile")
    parser.add_argument("--acquisition-manifest", type=Path)
    parser.add_argument("--source-root", type=Path, default=Path("external/phase7/gba"))
    args = parser.parse_args()
    await ingest_gba(
        args.db_url,
        args.sources,
        acquisition_manifest_path=args.acquisition_manifest,
        source_root=args.source_root,
    )


if __name__ == "__main__":
    asyncio.run(main())
