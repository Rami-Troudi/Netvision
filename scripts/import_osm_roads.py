#!/usr/bin/env python3
"""Ingest Tunisia OpenStreetMap road network into PostGIS with zoom-dependent LOD."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import asyncpg
import osmium
import osmium.geom
from dotenv import dotenv_values
from stage7_osm_contract import load_osm_acquisition_manifest

PBF_DEFAULT_PATH = Path("data/stage4/phase3/tunisia-260831.osm.pbf")
MANIFEST_DEFAULT_PATH = Path("data/stage4/phase3/osm_roads_manifest.json")
EXPECTED_PBF_SHA256 = "6f052652cc70be023113253fa974712c2e2a6a62a22034ed2976f369813320a0"

MAJOR_HIGHWAYS = {
    "motorway",
    "motorway_link",
    "trunk",
    "trunk_link",
    "primary",
    "primary_link",
}
SECONDARY_HIGHWAYS = {"secondary", "secondary_link", "tertiary", "tertiary_link"}
LOCAL_HIGHWAYS = {"residential", "living_street", "unclassified", "road"}
SERVICE_TRACK_HIGHWAYS = {"service", "track"}
NON_MOTOR_HIGHWAYS = {"pedestrian", "footway", "path", "cycleway", "steps", "bridleway"}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def normalize_road_class(highway: str) -> str:
    raw = highway.strip().lower()
    if raw in ("motorway", "motorway_link"):
        return "motorway"
    if raw in ("trunk", "trunk_link"):
        return "trunk"
    if raw in ("primary", "primary_link"):
        return "primary"
    if raw in ("secondary", "secondary_link"):
        return "secondary"
    if raw in ("tertiary", "tertiary_link"):
        return "tertiary"
    if raw in ("residential", "living_street", "unclassified", "road"):
        return "local"
    if raw in (
        "track",
        "footway",
        "path",
        "cycleway",
        "pedestrian",
        "steps",
        "bridleway",
    ):
        return "path"
    return "unknown"


def classify_highway(highway: str) -> str:
    raw = highway.strip().lower()
    if raw in MAJOR_HIGHWAYS:
        return "MAJOR"
    if raw in SECONDARY_HIGHWAYS:
        return "SECONDARY"
    if raw in LOCAL_HIGHWAYS:
        return "LOCAL"
    if raw in SERVICE_TRACK_HIGHWAYS:
        return "SERVICE_TRACK"
    if raw in NON_MOTOR_HIGHWAYS:
        return "NON_MOTOR"
    return "OTHER"


def normalize_osm_bool(
    value: str | None, *, true_values: set[str] | None = None
) -> bool | None:
    """Normalize only explicit OSM boolean values; absent/unusual values stay unknown."""
    if value is None:
        return None
    normalized = value.strip().lower()
    if normalized == "-1" and true_values is None:
        return True
    if normalized in (true_values or {"yes", "true", "1"}):
        return True
    if normalized in {"no", "false", "0"}:
        return False
    return None


def normalize_oneway_direction(value: str | None) -> str | None:
    """Preserve OSM's reverse geometry meaning without inventing a direction."""
    if value is None:
        return None
    normalized = value.strip().lower()
    if normalized == "-1":
        return "reverse"
    if normalized in {"yes", "true", "1"}:
        return "forward"
    if normalized in {"no", "false", "0"}:
        return "both"
    return None


def verify_pbf_checksum(path: Path, expected: str = EXPECTED_PBF_SHA256) -> str:
    actual = sha256_file(path)
    if expected and actual != expected:
        raise ValueError(
            f"OSM PBF checksum mismatch: expected {expected}, got {actual}; publication refused"
        )
    return actual


def is_arabic(text: str | None) -> bool:
    return bool(text and any("؀" <= c <= "ۿ" for c in text))


def is_latin(text: str | None) -> bool:
    return bool(text and any("a" <= c.lower() <= "z" for c in text))


class OsmRoadExtractor(osmium.SimpleHandler):
    def __init__(self) -> None:
        super().__init__()
        self.wkb_fac = osmium.geom.WKBFactory()
        self.records: list[tuple[Any, ...]] = []
        self.skipped_geometry = 0

    def way(self, w: osmium.osm.Way) -> None:
        hw = w.tags.get("highway")
        if not hw:
            return

        try:
            wkb_hex = self.wkb_fac.create_linestring(w)
        except RuntimeError:
            self.skipped_geometry += 1
            return

        way_id = w.id
        ref = (
            w.tags.get("ref")
            or w.tags.get("int_ref")
            or w.tags.get("nat_ref")
            or w.tags.get("reg_ref")
        )
        name_fr = w.tags.get("name:fr")
        name_ar = w.tags.get("name:ar")
        name = w.tags.get("name")

        if not name_fr and name and is_latin(name):
            name_fr = name
        if not name_ar and name and is_arabic(name):
            name_ar = name

        surface = w.tags.get("surface")
        access = w.tags.get("access")
        service = w.tags.get("service")
        tracktype = w.tags.get("tracktype")
        bridge = w.tags.get("bridge")
        tunnel = w.tags.get("tunnel")
        oneway = w.tags.get("oneway")
        lanes_raw = w.tags.get("lanes")
        lanes = (
            int(lanes_raw)
            if lanes_raw and lanes_raw.isdigit() and len(lanes_raw) <= 2
            else None
        )
        maxspeed = w.tags.get("maxspeed")
        if maxspeed and len(maxspeed) > 30:
            maxspeed = maxspeed[:30]

        road_class = normalize_road_class(hw)
        generalized_class = classify_highway(hw)

        self.records.append(
            (
                f"osm_way_{way_id}",
                way_id,
                hw,
                road_class,
                ref,
                name,
                name_fr,
                name_ar,
                surface,
                access,
                service,
                tracktype,
                bridge,
                tunnel,
                oneway,
                normalize_osm_bool(bridge, true_values={"yes", "true", "1", "viaduct"}),
                normalize_osm_bool(tunnel, true_values={"yes", "true", "1", "culvert"}),
                normalize_osm_bool(oneway),
                normalize_oneway_direction(oneway),
                lanes,
                maxspeed,
                generalized_class,
                wkb_hex,
            )
        )


def resolve_database_url() -> str:
    configured = os.environ.get("DATABASE_URL")
    if configured:
        return configured

    env_config = dotenv_values(".env")
    configured = env_config.get("DATABASE_URL")
    if configured:
        return configured

    pg_user = os.environ.get("POSTGRES_USER") or env_config.get("POSTGRES_USER") or "smart_capex"
    pg_pass = os.environ.get("POSTGRES_PASSWORD") or env_config.get("POSTGRES_PASSWORD") or "stage1_local_only"
    pg_db = os.environ.get("POSTGRES_DB") or env_config.get("POSTGRES_DB") or "smart_capex"
    pg_host = os.environ.get("POSTGRES_HOST") or env_config.get("POSTGRES_HOST") or "127.0.0.1"
    pg_port = os.environ.get("POSTGRES_PORT") or env_config.get("POSTGRES_PORT") or "5432"
    return f"postgresql://{pg_user}:{pg_pass}@{pg_host}:{pg_port}/{pg_db}"


async def import_osm_roads(
    pbf_path: Path,
    manifest_path: Path,
    acquisition_manifest_path: Path | None = None,
) -> dict[str, Any]:
    t0 = time.time()
    if not pbf_path.exists():
        raise FileNotFoundError(f"OSM PBF extract not found at {pbf_path}")

    acquisition_manifest_path = acquisition_manifest_path or (
        pbf_path.parent / "osm_acquisition_manifest.json"
    )
    acquisition = None
    if acquisition_manifest_path.is_file():
        acquisition = load_osm_acquisition_manifest(
            acquisition_manifest_path, expected_filename=pbf_path.name
        )

    print(f"[1/5] Verifying PBF checksum for {pbf_path}...")
    pbf_sha256 = verify_pbf_checksum(
        pbf_path,
        acquisition["sha256"] if acquisition else EXPECTED_PBF_SHA256,
    )
    print(f"      SHA256: {pbf_sha256}")

    print("[2/5] Parsing OSM highway ways with pyosmium...")
    extractor = OsmRoadExtractor()
    extractor.apply_file(str(pbf_path), locations=True)
    total_parsed = len(extractor.records)
    print(
        f"      Extracted {total_parsed:,} valid road geometries ({extractor.skipped_geometry:,} skipped without geometry)."
    )

    print("[3/5] Connecting to PostgreSQL database...")
    conn = await asyncpg.connect(resolve_database_url())
    try:
        async with conn.transaction():
            print(
                f"[4/5] Staging and inserting {total_parsed:,} road features into PostGIS..."
            )
            await conn.execute("""
                CREATE TEMP TABLE osm_road_stage (
                    id text,
                    osm_id bigint,
                    highway text,
                    road_class text,
                    ref text,
                    name text,
                    name_fr text,
                    name_ar text,
                    surface text,
                    access text,
                    service text,
                    tracktype text,
                    bridge text,
                    tunnel text,
                    oneway text,
                    bridge_normalized boolean,
                    tunnel_normalized boolean,
                    oneway_normalized boolean,
                    oneway_direction text,
                    lanes smallint,
                    maxspeed text,
                    generalized_class text,
                    wkb_hex text
                ) ON COMMIT DROP;
            """)

            # Batch copy to staging table
            batch_size = 50_000
            for i in range(0, total_parsed, batch_size):
                chunk = extractor.records[i : i + batch_size]
                await conn.copy_records_to_table(
                    "osm_road_stage",
                    records=chunk,
                    columns=[
                        "id",
                        "osm_id",
                        "highway",
                        "road_class",
                        "ref",
                        "name",
                        "name_fr",
                        "name_ar",
                        "surface",
                        "access",
                        "service",
                        "tracktype",
                        "bridge",
                        "tunnel",
                        "oneway",
                        "bridge_normalized",
                        "tunnel_normalized",
                        "oneway_normalized",
                        "oneway_direction",
                        "lanes",
                        "maxspeed",
                        "generalized_class",
                        "wkb_hex",
                    ],
                )
                print(
                    f"      Staged {min(i + batch_size, total_parsed):,}/{total_parsed:,} records..."
                )

            print(
                "      Transferring from stage to stage4.osm_road with geometry decoding..."
            )
            await conn.execute(
                "TRUNCATE stage4.osm_road, stage4.osm_road_major, stage4.osm_road_regional;"
            )

            await conn.execute("""
                INSERT INTO stage4.osm_road (
                    id, osm_id, highway, road_class, ref, name, name_fr, name_ar,
                    surface, access, service, tracktype, bridge, tunnel, oneway,
                    bridge_normalized, tunnel_normalized, oneway_normalized,
                    oneway_direction,
                    lanes, maxspeed, generalized_class, geom
                )
                SELECT
                    id, osm_id, highway, road_class, ref, name, name_fr, name_ar,
                    surface, access, service, tracktype, bridge, tunnel, oneway,
                    bridge_normalized, tunnel_normalized, oneway_normalized,
                    oneway_direction,
                    lanes, maxspeed, generalized_class,
                    ST_Multi(ST_GeomFromWKB(decode(wkb_hex, 'hex'), 4326))
                FROM osm_road_stage
                ON CONFLICT (id) DO NOTHING;
            """)

            print("      Populating LOD table stage4.osm_road_major (z < 10)...")
            await conn.execute("""
                INSERT INTO stage4.osm_road_major (
                    id, osm_id, highway, road_class, ref, name, name_fr, name_ar,
                    surface, access, service, tracktype, bridge, tunnel, oneway,
                       bridge_normalized, tunnel_normalized, oneway_normalized,
                       oneway_direction,
                       lanes, maxspeed, generalized_class, geom
                )
                SELECT id, osm_id, highway, road_class, ref, name, name_fr, name_ar,
                       surface, access, service, tracktype, bridge, tunnel, oneway,
                       bridge_normalized, tunnel_normalized, oneway_normalized,
                       oneway_direction,
                       lanes, maxspeed, generalized_class,
                       ST_Multi(ST_CollectionExtract(ST_SimplifyPreserveTopology(geom, 0.0025), 2))
                FROM stage4.osm_road
                WHERE generalized_class = 'MAJOR'
                  AND NOT ST_IsEmpty(ST_SimplifyPreserveTopology(geom, 0.0025));
            """)

            print("      Populating LOD table stage4.osm_road_regional (z 10-13)...")
            await conn.execute("""
                INSERT INTO stage4.osm_road_regional (
                    id, osm_id, highway, road_class, ref, name, name_fr, name_ar,
                    surface, access, service, tracktype, bridge, tunnel, oneway,
                       bridge_normalized, tunnel_normalized, oneway_normalized,
                       oneway_direction,
                    lanes, maxspeed, generalized_class, geom
                )
                SELECT id, osm_id, highway, road_class, ref, name, name_fr, name_ar,
                       surface, access, service, tracktype, bridge, tunnel, oneway,
                       bridge_normalized, tunnel_normalized, oneway_normalized,
                       oneway_direction,
                       lanes, maxspeed, generalized_class,
                       ST_Multi(ST_CollectionExtract(ST_SimplifyPreserveTopology(geom, 0.0005), 2))
                FROM stage4.osm_road
                WHERE generalized_class IN ('MAJOR', 'SECONDARY')
                  AND NOT ST_IsEmpty(ST_SimplifyPreserveTopology(geom, 0.0005));
            """)

            # Collect summary statistics
            counts = await conn.fetchrow("""
                SELECT
                    count(*) AS total,
                    count(*) FILTER (WHERE generalized_class = 'MAJOR') AS major,
                    count(*) FILTER (WHERE generalized_class = 'SECONDARY') AS secondary,
                    count(*) FILTER (WHERE generalized_class = 'LOCAL') AS local,
                    count(*) FILTER (WHERE generalized_class = 'SERVICE_TRACK') AS service_track,
                    count(*) FILTER (WHERE generalized_class = 'NON_MOTOR') AS non_motor
                FROM stage4.osm_road;
            """)

            major_lod_count = await conn.fetchval(
                "SELECT count(*) FROM stage4.osm_road_major;"
            )
            regional_lod_count = await conn.fetchval(
                "SELECT count(*) FROM stage4.osm_road_regional;"
            )

            revision = (
                acquisition["dataset_revision"]
                if acquisition
                else "osm-tunisia-260831-v1"
            )
            release = acquisition["release"] if acquisition else "2026-08-31"
            source_page = (
                acquisition.get("source_page")
                if acquisition
                else "https://download.geofabrik.de/africa/tunisia.html"
            )
            source_dataset = (
                acquisition.get("source_dataset")
                if acquisition
                else "Tunisia OSM Road Infrastructure (Geofabrik extract)"
            )
            license_name = (
                acquisition.get("license")
                if acquisition
                else "Open Database License (ODbL) 1.0"
            )
            attribution = (
                acquisition.get("attribution")
                if acquisition
                else "© OpenStreetMap contributors (ODbL)"
            )

            manifest_payload = {
                "dataset_id": "stage4.roads.osm",
                "source_provider": "OpenStreetMap Contributors",
                "source_dataset": source_dataset,
                "source_url": source_page,
                "source_download_url": acquisition.get("download_url") if acquisition else source_page,
                "source_release": release,
                "dataset_revision": revision,
                "artifact_filename": pbf_path.name,
                "artifact_checksum_sha256": pbf_sha256,
                "license": license_name,
                "attribution": attribution,
                "feature_count": int(counts["total"]),
                "classes": {
                    "major": int(counts["major"]),
                    "secondary": int(counts["secondary"]),
                    "local": int(counts["local"]),
                    "service_track": int(counts["service_track"]),
                    "non_motor": int(counts["non_motor"]),
                },
                "lod_features": {
                    "major_z_under_10": int(major_lod_count),
                    "regional_z_10_13": int(regional_lod_count),
                    "detail_z_13_plus": int(counts["total"]),
                },
                "ingested_at": datetime.now(timezone.utc).isoformat(),
            }

            await conn.execute(
                """
                INSERT INTO stage4.osm_road_publication (
                    dataset_id, source_provider, source_dataset, source_release,
                    dataset_revision, artifact_checksum_sha256, feature_count,
                    major_count, regional_count, local_count, access_count,
                    service_track_count, non_motor_count,
                    license, attribution, min_zoom, max_zoom, published_at, source_manifest
                ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 4, 22, now(), $16::jsonb
                )
                ON CONFLICT (dataset_id) DO UPDATE SET
                    feature_count = EXCLUDED.feature_count,
                    major_count = EXCLUDED.major_count,
                    regional_count = EXCLUDED.regional_count,
                    local_count = EXCLUDED.local_count,
                    access_count = EXCLUDED.access_count,
                    service_track_count = EXCLUDED.service_track_count,
                    non_motor_count = EXCLUDED.non_motor_count,
                    artifact_checksum_sha256 = EXCLUDED.artifact_checksum_sha256,
                    published_at = now(),
                    source_manifest = EXCLUDED.source_manifest;
            """,
                "stage4.roads.osm",
                manifest_payload["source_provider"],
                manifest_payload["source_dataset"],
                release,
                revision,
                pbf_sha256,
                manifest_payload["feature_count"],
                manifest_payload["classes"]["major"],
                manifest_payload["classes"]["secondary"],
                manifest_payload["classes"]["local"],
                0,  # legacy access_count is deprecated; classes are published separately
                manifest_payload["classes"]["service_track"],
                manifest_payload["classes"]["non_motor"],
                manifest_payload["license"],
                manifest_payload["attribution"],
                json.dumps(manifest_payload),
            )

        print(f"[5/5] Writing manifest to {manifest_path}...")
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(
            json.dumps(manifest_payload, indent=2) + "\n", encoding="utf-8"
        )

    finally:
        await conn.close()

    elapsed = time.time() - t0
    print(f"\n=== OSM Roads Ingestion Complete in {elapsed:.1f}s ===")
    print(f"Total roads: {total_parsed:,}")
    print(f"  MAJOR: {counts['major']:,} (LOD z<10 simplified: {major_lod_count:,})")
    print(
        f"  SECONDARY: {counts['secondary']:,} (LOD z10-13 simplified: {regional_lod_count:,})"
    )
    print(f"  LOCAL: {counts['local']:,}")
    print(f"  SERVICE_TRACK: {counts['service_track']:,}")
    print(f"  NON_MOTOR: {counts['non_motor']:,}")
    return manifest_payload


def main() -> None:
    parser = argparse.ArgumentParser(description="Import Tunisia OSM road network")
    parser.add_argument("--pbf", type=Path)
    parser.add_argument("--manifest", type=Path, default=MANIFEST_DEFAULT_PATH)
    parser.add_argument(
        "--acquisition-manifest",
        type=Path,
        default=Path("data/stage4/phase3/osm_acquisition_manifest.json"),
    )
    args = parser.parse_args()
    pbf_path = args.pbf
    if pbf_path is None and args.acquisition_manifest.is_file():
        acquisition = load_osm_acquisition_manifest(args.acquisition_manifest)
        pbf_path = args.acquisition_manifest.parent / acquisition["filename"]
    if pbf_path is None:
        pbf_path = PBF_DEFAULT_PATH
    asyncio.run(
        import_osm_roads(pbf_path, args.manifest, args.acquisition_manifest)
    )


if __name__ == "__main__":
    main()
