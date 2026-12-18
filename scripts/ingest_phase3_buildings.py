#!/usr/bin/env python3
"""Ingest the pinned Overture Buildings release into the Phase 3A PostGIS table.

The source parquet stays outside Git. This loader verifies artifact checksum and
release provenance, keeps canonical provider semantics, computes metric footprint
area, and performs streaming batch insertion with atomic catalog publication.
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import time
from pathlib import Path
from typing import Any

EXPECTED_RELEASE = "2026-08-19.0"
EXPECTED_CHECKSUM = "c60b03de0d8f5d605fa1370e8786172aa5d3b8ca97621eb2b1c24f3298a57390"
DEFAULT_MANIFEST = Path("analysis/phase3/phase3_source_manifest.json")
DEFAULT_BOUNDARY = Path("data/stage4/phase2/work/tunisia-processing-boundary.geojson")


def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def extract_upstream_dataset(sources: list[dict[str, Any]] | None) -> str | None:
    if not sources:
        return None
    first = sources[0]
    raw = first.get("dataset") or first.get("provider")
    return str(raw).strip() if raw else None


def verify_source_artifact(
    source_path: Path,
    manifest_path: Path | None = None,
    expected_checksum: str = EXPECTED_CHECKSUM,
    expected_release: str = EXPECTED_RELEASE,
    skip_checksum: bool = False,
) -> dict[str, Any]:
    if not source_path.exists():
        raise FileNotFoundError(f"Source artifact does not exist: {source_path}")

    actual_checksum = None
    if not skip_checksum:
        actual_checksum = sha256_file(source_path)
        if actual_checksum != expected_checksum:
            raise ValueError(
                f"Source artifact checksum mismatch: expected {expected_checksum}, got {actual_checksum}"
            )

    manifest_release = None
    if manifest_path and manifest_path.exists():
        manifest_data = json.loads(manifest_path.read_text())
        for src in manifest_data.get("sources", []):
            if src.get("role") == "candidate" and src.get("theme") == "buildings":
                manifest_release = src.get("release")
                manifest_sha = src.get("artifact", {}).get("sha256")
                if manifest_release and manifest_release != expected_release:
                    raise ValueError(
                        f"Manifest candidate release ({manifest_release}) does not match expected ({expected_release})"
                    )
                if manifest_sha and manifest_sha != expected_checksum:
                    raise ValueError(
                        f"Manifest candidate checksum ({manifest_sha}) does not match expected ({expected_checksum})"
                    )

    return {
        "source_path": str(source_path),
        "checksum_sha256": actual_checksum or expected_checksum,
        "release": expected_release,
        "manifest_release": manifest_release or expected_release,
    }


async def ingest(args: argparse.Namespace) -> dict[str, Any]:
    t0 = time.perf_counter()
    source = Path(args.source).resolve()
    manifest_path = Path(args.manifest).resolve() if args.manifest else DEFAULT_MANIFEST
    boundary_path = Path(args.boundary).resolve()

    print("Verifying source artifact provenance and checksum...", flush=True)
    verification = verify_source_artifact(
        source_path=source,
        manifest_path=manifest_path,
        expected_checksum=args.expected_checksum,
        expected_release=args.release,
        skip_checksum=args.skip_checksum,
    )
    print(f"Verified artifact: {source.name} (SHA-256: {verification['checksum_sha256'][:16]}...)", flush=True)

    import asyncpg
    import pyarrow.parquet as pq
    from shapely.geometry import shape

    boundary_data = json.loads(boundary_path.read_text())
    boundary = shape(
        boundary_data["features"][0]["geometry"]
        if boundary_data.get("type") == "FeatureCollection"
        else boundary_data
    )
    boundary_wkb = boundary.wkb
    minx, miny, maxx, maxy = boundary.bounds

    parquet = pq.ParquetFile(source)
    num_source_rows = parquet.metadata.num_rows
    print(f"Opening GeoParquet with {num_source_rows:,} total bbox rows", flush=True)

    database_url = args.database_url or os.environ.get("DATABASE_URL")
    if not database_url:
        raise ValueError("DATABASE_URL must be specified or set in environment")

    connection = await asyncpg.connect(database_url)
    try:
        # Step 1: Ensure publication table and working table exist
        await connection.execute("""
            CREATE TABLE IF NOT EXISTS stage4.building (
                canonical_id text PRIMARY KEY,
                source_feature_id text NOT NULL,
                source_provider text NOT NULL DEFAULT 'Overture Maps Foundation',
                source_dataset text NOT NULL DEFAULT 'Overture Buildings',
                source_release text NOT NULL,
                upstream_dataset text,
                dataset_revision text NOT NULL,
                footprint_area_m2 double precision NOT NULL CHECK (footprint_area_m2 >= 0),
                geom geometry(MULTIPOLYGON, 4326) NOT NULL,
                ingested_at timestamptz NOT NULL DEFAULT now(),
                UNIQUE (source_provider, source_feature_id, source_release)
            );

            CREATE TABLE IF NOT EXISTS stage4.building_publication (
                dataset_id text PRIMARY KEY,
                source_provider text NOT NULL,
                source_dataset text NOT NULL,
                source_release text NOT NULL,
                dataset_revision text NOT NULL,
                artifact_checksum_sha256 text NOT NULL,
                feature_count integer NOT NULL,
                min_zoom integer NOT NULL DEFAULT 15,
                max_zoom integer NOT NULL DEFAULT 22,
                tile_schema_version text NOT NULL DEFAULT 'v1',
                published_at timestamptz NOT NULL DEFAULT now(),
                provenance text NOT NULL,
                limitations jsonb NOT NULL DEFAULT '[]'::jsonb
            );

            DROP TABLE IF EXISTS stage4.overture_building_stage;
            CREATE UNLOGGED TABLE stage4.overture_building_stage (
                canonical_id text NOT NULL,
                source_feature_id text NOT NULL,
                source_provider text NOT NULL,
                source_dataset text NOT NULL,
                source_release text NOT NULL,
                upstream_dataset text,
                dataset_revision text NOT NULL,
                geom_wkb bytea NOT NULL
            );
        """)

        revision = f"overture-buildings-{args.release}"
        canonical_provider = "Overture Maps Foundation"
        canonical_dataset = "Overture Buildings"

        total_inserted = 0
        staged_batch: list[tuple] = []

        async def flush_batch() -> int:
            nonlocal staged_batch
            if not staged_batch:
                return 0
            await connection.copy_records_to_table(
                "overture_building_stage", schema_name="stage4", records=staged_batch
            )
            inserted_count = len(staged_batch)
            staged_batch = []
            return inserted_count

        for batch in parquet.iter_batches(
            batch_size=args.batch_size, columns=["id", "sources", "geometry", "bbox"]
        ):
            data = batch.to_pydict()
            for feature_id, sources, raw_geometry, bbox in zip(
                data["id"], data["sources"], data["geometry"], data["bbox"]
            ):
                if not bbox or bbox["xmax"] < minx or bbox["xmin"] > maxx or bbox["ymax"] < miny or bbox["ymin"] > maxy:
                    continue

                upstream = extract_upstream_dataset(sources)
                canonical_id = f"overture:{args.release}:{feature_id}"
                staged_batch.append((
                    canonical_id,
                    str(feature_id),
                    canonical_provider,
                    canonical_dataset,
                    args.release,
                    upstream,
                    revision,
                    bytes(raw_geometry),
                ))

                if len(staged_batch) >= args.copy_batch:
                    c = await flush_batch()
                    total_inserted += c
                    if total_inserted % 500_000 < args.copy_batch:
                        print(f"Inserted {total_inserted:,} building footprints into PostGIS...", flush=True)

        if staged_batch:
            c = await flush_batch()
            total_inserted += c

        print(f"Staged {total_inserted:,} candidate building footprints; publishing atomically...", flush=True)

        # Replace the live table and catalog together. If validation, geometry
        # conversion, indexing, or catalog publication fails, the transaction
        # rolls back and the previously published release remains intact.
        async with connection.transaction():
            # Overture is one provider in a shared table. Refresh only this
            # provider/dataset so it cannot delete GBA or another source.
            await connection.execute(
                "DELETE FROM stage4.building WHERE source_provider = $1 AND source_dataset = $2",
                canonical_provider,
                canonical_dataset,
            )
            await connection.execute("""
                INSERT INTO stage4.building
                  (canonical_id, source_feature_id, source_provider, source_dataset,
                   source_release, upstream_dataset, dataset_revision, footprint_area_m2, geom)
                SELECT canonical_id, source_feature_id, source_provider, source_dataset,
                       source_release, upstream_dataset, dataset_revision,
                       ST_Area(ST_Transform(geom, 6933)), geom
                FROM (
                  SELECT canonical_id, source_feature_id, source_provider, source_dataset,
                         source_release, upstream_dataset, dataset_revision,
                         ST_Multi(ST_Force2D(ST_SetSRID(ST_GeomFromWKB(geom_wkb), 4326))) AS geom
                  FROM stage4.overture_building_stage
                ) prepared
                WHERE ST_IsValid(geom)
                  AND ST_Intersects(geom, ST_SetSRID(ST_GeomFromWKB($1), 4326))
                ON CONFLICT (canonical_id) DO NOTHING;
            """, boundary_wkb)
            published_count = int(await connection.fetchval(
                "SELECT count(*) FROM stage4.building WHERE source_provider = $1 AND source_dataset = $2",
                canonical_provider,
                canonical_dataset,
            ))
            if published_count == 0:
                raise ValueError("No valid building footprints intersect the Tunisia processing boundary")
            await connection.execute("""
                CREATE INDEX IF NOT EXISTS building_geom_gix ON stage4.building USING gist (geom);
                CREATE INDEX IF NOT EXISTS building_revision_idx ON stage4.building (dataset_revision);
            """)
            # Catalog publication is in the same transaction as the table
            # replacement. Readers see either the previous release or the new
            # release, never a table/catalog mismatch.
            await connection.execute("""
            INSERT INTO stage4.building_publication (
                dataset_id, source_provider, source_dataset, source_release,
                dataset_revision, artifact_checksum_sha256, feature_count,
                min_zoom, max_zoom, tile_schema_version, published_at,
                provenance, limitations
            )
            VALUES (
                'stage4.buildings.overture',
                'Overture Maps Foundation',
                'Overture Buildings',
                $1,
                $2,
                $3,
                $4,
                15,
                22,
                'v1',
                now(),
                'Contexte bâti modélisé à partir d’une source globale; Overture Buildings n’est pas une preuve cadastrale ni une preuve de faisabilité rooftop.',
                '["Couverture et précision variables selon les sources contributives et les régions.", "Les empreintes individuelles sont indicatives à partir de z15 et ne remplacent pas une source locale vérifiée.", "Non utilisable comme preuve cadastrale ou de faisabilité rooftop."]'::jsonb
            )
            ON CONFLICT (dataset_id) DO UPDATE SET
                source_provider = EXCLUDED.source_provider,
                source_dataset = EXCLUDED.source_dataset,
                source_release = EXCLUDED.source_release,
                dataset_revision = EXCLUDED.dataset_revision,
                artifact_checksum_sha256 = EXCLUDED.artifact_checksum_sha256,
                feature_count = EXCLUDED.feature_count,
                min_zoom = EXCLUDED.min_zoom,
                max_zoom = EXCLUDED.max_zoom,
                published_at = EXCLUDED.published_at,
                provenance = EXCLUDED.provenance,
                limitations = EXCLUDED.limitations;
            """, args.release, revision, verification["checksum_sha256"], published_count)

        pub_row = await connection.fetchrow("""
            SELECT dataset_id, source_provider, source_dataset, source_release,
                   dataset_revision, artifact_checksum_sha256, feature_count,
                   published_at
            FROM stage4.building_publication
            WHERE dataset_id = 'stage4.buildings.overture'
        """)

        duration = round(time.perf_counter() - t0, 2)
        result = {
            "status": "published",
            "feature_count": pub_row["feature_count"],
            "dataset_revision": pub_row["dataset_revision"],
            "source_release": pub_row["source_release"],
            "checksum_sha256": pub_row["artifact_checksum_sha256"],
            "published_at": pub_row["published_at"].isoformat(),
            "duration_seconds": duration,
        }
        print(json.dumps(result, indent=2), flush=True)
        return result
    finally:
        await connection.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest pinned Overture Buildings release into PostGIS")
    parser.add_argument("--source", type=Path, required=True, help="Path to Overture GeoParquet extract")
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST, help="Path to source manifest")
    parser.add_argument("--boundary", type=Path, default=DEFAULT_BOUNDARY, help="Path to Tunisia processing boundary")
    parser.add_argument("--database-url", default=None, help="PostgreSQL connection string")
    parser.add_argument("--release", default=EXPECTED_RELEASE, help="Expected Overture release string")
    parser.add_argument("--expected-checksum", default=EXPECTED_CHECKSUM, help="Expected SHA256 hex string")
    parser.add_argument("--skip-checksum", action="store_true", help="Skip full checksum computation (fixtures only)")
    parser.add_argument("--batch-size", type=int, default=100_000)
    parser.add_argument("--copy-batch", type=int, default=50_000)
    args = parser.parse_args()

    asyncio.run(ingest(args))


if __name__ == "__main__":
    main()
