#!/usr/bin/env python3
"""Publish the reconciled current administrative hierarchy transactionally.

The generated hierarchy is the INS RGPH 2024 statistical identity surface,
with Ministry/DGAR counts and the provisional geometry audit retained in
provenance. The previous database rows are copied to the versioned history
table before the current surface is replaced. A missing polygon stays NULL;
this script never invents a boundary.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import hashlib
import json
import os
import re
from collections import Counter
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

import asyncpg

REVISION = "stage7-admin-rgph2024-reconciled-v1"
SOURCE_DATE = date(2024, 1, 1)
SOURCE_NAME = "INS RGPH 2024 + Ministry/DGAR reconciliation"
EXPECTED_COUNTS = {"governorate": 24, "delegation": 279, "imada": 2082}
CROSSWALK_RECONSTRUCTION_METHOD = "ST_Union(constituent_sectors)"
EXPECTED_CROSSWALK_RECONSTRUCTION_CODES = frozenset({
    "TN2362", "TN3362", "TN3363", "TN4162", "TN4163", "TN4363", "TN4364",
    "TN5161", "TN5162", "TN5163", "TN5358", "TN6162", "TN6163", "TN6256", "TN6357",
})


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_rows(csv_path: Path, geojson_path: Path) -> list[dict[str, Any]]:
    with csv_path.open(encoding="utf-8", newline="") as stream:
        rows = list(csv.DictReader(stream))
    payload = json.loads(geojson_path.read_text(encoding="utf-8"))
    geometries = {
        feature["properties"]["code"]: feature["geometry"]
        for feature in payload.get("features", [])
    }
    for row in rows:
        row["is_current"] = row["is_current"].lower() == "true"
        row["geometry_available"] = row["geometry_available"].lower() == "true"
        row["geometry"] = geometries.get(row["code"])
        if row["geometry_available"] != (row["geometry"] is not None):
            raise ValueError(f"geometry audit mismatch for {row['code']}")
    return rows


def load_manifest(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def validate_crosswalk_reconstruction(rows: list[dict[str, Any]], manifest: dict[str, Any]) -> None:
    """Reject stale hierarchy bundles that omit reviewed delegation reconstructions."""
    reconstruction = manifest.get("delegation_geometry_reconstruction")
    if reconstruction is None:
        raise ValueError("delegation reconstruction is missing from the reconciliation manifest")
    if not isinstance(reconstruction, dict):
        raise TypeError("delegation reconstruction must be an object in the reconciliation manifest")

    source = next(
        (item for item in manifest.get("sources", []) if item.get("id") == "delegation_geometry_crosswalk"),
        None,
    )
    if (
        not source
        or source.get("status") != "acquired"
        or not isinstance(source.get("file_sha256"), str)
        or not re.fullmatch(r"[a-f0-9]{64}", source["file_sha256"])
    ):
        raise ValueError("delegation reconstruction crosswalk provenance is missing or invalid")

    codes = reconstruction.get("codes")
    if (
        reconstruction.get("method") != CROSSWALK_RECONSTRUCTION_METHOD
        or not isinstance(codes, list)
        or any(not isinstance(code, str) for code in codes)
        or len(codes) != len(set(codes))
        or set(codes) != EXPECTED_CROSSWALK_RECONSTRUCTION_CODES
        or reconstruction.get("units_reconstructed") != len(EXPECTED_CROSSWALK_RECONSTRUCTION_CODES)
    ):
        raise ValueError("delegation reconstruction manifest does not match the reviewed crosswalk contract")

    reconstructed = {
        row["code"]: row
        for row in rows
        if row.get("level") == "delegation"
        and row.get("geometry_reconstruction_method") == CROSSWALK_RECONSTRUCTION_METHOD
    }
    if set(reconstructed) != EXPECTED_CROSSWALK_RECONSTRUCTION_CODES or any(
        not row.get("geometry_available") or row.get("geometry") is None
        for row in reconstructed.values()
    ):
        raise ValueError("current hierarchy is missing crosswalk-reconstructed delegation geometry")


def load_country_boundary(path: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    features = payload.get("features", [])
    if payload.get("type") != "FeatureCollection" or len(features) != 1:
        raise ValueError("national boundary artifact must contain exactly one GeoJSON feature")
    feature = features[0]
    properties = feature.get("properties") or {}
    geometry = feature.get("geometry") or {}
    relation_id = properties.get("source_relation_id")
    source_checksum = properties.get("source_pbf_sha256")
    if properties.get("country_code") != "TN" or not isinstance(relation_id, int) or relation_id <= 0:
        raise ValueError("national boundary must identify the Tunisia OSM relation")
    if geometry.get("type") not in {"Polygon", "MultiPolygon"} or not geometry.get("coordinates"):
        raise ValueError("national boundary geometry is empty or not polygonal")
    if not isinstance(source_checksum, str) or not re.fullmatch(r"[a-f0-9]{64}", source_checksum):
        raise ValueError("national boundary is missing its source PBF checksum")
    sources = manifest.get("sources", [])
    source = next((item for item in sources if item.get("id") == "osm_relation_audit"), None)
    if not source or source.get("status") != "acquired" or source.get("file_sha256") != source_checksum:
        raise ValueError("national boundary source checksum does not match the reconciliation manifest")
    selected_id = source.get("selected_country_relation_id")
    manifest_clip = manifest.get("coverage", {}).get("national_boundary_clip", {})
    if selected_id != relation_id or manifest_clip.get("source_relation_id") != relation_id:
        raise ValueError("national boundary relation identity does not match the reconciliation manifest")
    if manifest_clip.get("source_pbf_sha256") != source_checksum:
        raise ValueError("national boundary artifact and manifest have different source checksums")
    return feature


async def publish(
    database_url: str,
    rows: list[dict[str, Any]],
    manifest: dict[str, Any],
    geojson_path: Path,
    country_boundary_path: Path,
    country_boundary: dict[str, Any],
) -> dict[str, Any]:
    validate_crosswalk_reconstruction(rows, manifest)
    counts: dict[str, int] = {}
    for row in rows:
        counts[row["level"]] = counts.get(row["level"], 0) + 1
        if not row["is_current"] or row["revision"] != REVISION:
            raise ValueError(f"non-current or wrong revision row: {row['code']}")
    if counts != EXPECTED_COUNTS:
        raise ValueError(f"unexpected current hierarchy counts: {counts}")
    codes = {row["code"] for row in rows}
    if len(codes) != len(rows):
        raise ValueError("duplicate administrative codes in current hierarchy")
    if any(row["parent_code"] and row["parent_code"] not in codes for row in rows):
        raise ValueError("current hierarchy contains an orphan parent code")

    conflict_summary = manifest.get("count_conflicts", [])
    provenance_base = {
        "admin_revision": REVISION,
        "statistical_authority": "INS RGPH 2024 Population workbook",
        "administrative_reference": "Ministry/DGAR open-data catalog",
        "geometry_authority": "provisional_derived",
        "source_count_conflicts": conflict_summary,
        "reconciliation_manifest": str(geojson_path.parent / "source_manifest.json"),
        "national_boundary_clip": country_boundary["properties"],
    }
    boundary_properties = country_boundary["properties"]
    boundary_geometry_json = json.dumps(country_boundary["geometry"], separators=(",", ":"))
    conn = await asyncpg.connect(database_url)
    try:
        async with conn.transaction():
            await conn.execute(
                """
                INSERT INTO stage2.admin_national_boundary (
                    country_code, source_relation_id, source_snapshot_date,
                    source_provider, source_url, source_checksum_sha256, provenance, geom
                )
                VALUES (
                    $1, $2, $3, $4, $5, $6, $7::jsonb,
                    ST_Multi(ST_CollectionExtract(
                        ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($8), 4326)), 3
                    ))
                )
                ON CONFLICT (country_code) DO UPDATE SET
                    source_relation_id = EXCLUDED.source_relation_id,
                    source_snapshot_date = EXCLUDED.source_snapshot_date,
                    source_provider = EXCLUDED.source_provider,
                    source_url = EXCLUDED.source_url,
                    source_checksum_sha256 = EXCLUDED.source_checksum_sha256,
                    provenance = EXCLUDED.provenance,
                    geom = EXCLUDED.geom,
                    updated_at = now()
                """,
                "TN",
                boundary_properties["source_relation_id"],
                date.fromisoformat(boundary_properties["source_snapshot_date"])
                if boundary_properties.get("source_snapshot_date")
                else None,
                boundary_properties["source_provider"],
                boundary_properties["source_url"],
                boundary_properties["source_pbf_sha256"],
                json.dumps(boundary_properties, ensure_ascii=False),
                boundary_geometry_json,
            )

            await conn.execute(
                """
                INSERT INTO stage2.admin_unit_history (
                    revision, code, name_fr, name_ar, admin_level, parent_code,
                    geometry_status, source_name, source_date, provenance, geom,
                    valid_from, valid_to
                )
                SELECT admin_revision, code, name_fr, name_ar, admin_level, parent_code,
                       geometry_status, source_name, source_date, provenance, geom,
                       valid_from, valid_to
                FROM stage2.admin_unit
                ON CONFLICT (revision, code) DO NOTHING
                """
            )
            # The legacy summary surface is tied directly to the replaced
            # geometry and has no independent governed publisher.
            await conn.execute("DELETE FROM stage4.territorial_summary_metric")
            # Stage 7 metrics are independently published by derivation. Do
            # not wipe a valid current-revision publication during an admin
            # re-run; invalidate only rows produced for an older revision.
            await conn.execute(
                "DELETE FROM stage4.stage7_metric_public WHERE admin_revision <> $1",
                REVISION,
            )
            # Retain current code rows so foreign keys and stable database IDs
            # survive an idempotent republication. Remove only codes absent
            # from the validated replacement hierarchy.
            await conn.execute(
                "DELETE FROM stage2.admin_unit WHERE code <> ALL($1::text[])",
                sorted(codes),
            )

            insert_sql = """
                INSERT INTO stage2.admin_unit (
                    code, name_fr, name_ar, admin_level, parent_code,
                    geometry_status, source_name, source_date, provenance, geom,
                    admin_revision, is_current, valid_from, valid_to,
                    geometry_provider, geometry_authority
                )
                VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb,
                    CASE WHEN $10::text IS NULL THEN NULL ELSE
                      ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Intersection(
                        ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($10), 4326)),
                        (SELECT geom FROM stage2.admin_national_boundary WHERE country_code = 'TN')
                      )), 3))
                    END,
                    $11, true, $12, NULL, $13, $14
                )
                ON CONFLICT (code) DO UPDATE SET
                    name_fr = EXCLUDED.name_fr,
                    name_ar = EXCLUDED.name_ar,
                    admin_level = EXCLUDED.admin_level,
                    parent_code = EXCLUDED.parent_code,
                    geometry_status = EXCLUDED.geometry_status,
                    source_name = EXCLUDED.source_name,
                    source_date = EXCLUDED.source_date,
                    provenance = EXCLUDED.provenance,
                    geom = EXCLUDED.geom,
                    admin_revision = EXCLUDED.admin_revision,
                    is_current = EXCLUDED.is_current,
                    valid_from = EXCLUDED.valid_from,
                    valid_to = EXCLUDED.valid_to,
                    geometry_provider = EXCLUDED.geometry_provider,
                    geometry_authority = EXCLUDED.geometry_authority
            """
            for row in rows:
                provenance = {
                    **provenance_base,
                    "current_code": row["code"],
                    "previous_geometry_match": row["geometry_provider"],
                    "geometry_available": row["geometry_available"],
                    "geometry_status": row["geometry_status"],
                }
                if row.get("geometry_reconstruction_method"):
                    provenance["geometry_reconstruction"] = {
                        "method": row["geometry_reconstruction_method"],
                        "legal_decree_source": row.get("geometry_reconstruction_source", ""),
                        "constituent_imada_codes": [
                            code for code in row.get("geometry_reconstruction_children", "").split(";")
                            if code
                        ],
                    }
                await conn.execute(
                    insert_sql,
                    row["code"],
                    row["name_fr"],
                    row["name_ar"] or None,
                    row["level"],
                    row["parent_code"] or None,
                    row["geometry_status"],
                    SOURCE_NAME,
                    SOURCE_DATE,
                    json.dumps(provenance, ensure_ascii=False),
                    json.dumps(row["geometry"], separators=(",", ":"))
                    if row["geometry"] is not None
                    else None,
                    REVISION,
                    SOURCE_DATE,
                    row["geometry_provider"],
                    row["geometry_authority"],
                )

            # Rebuild the shared-edge-only vector product after admin geometry
            # publication so the basemap remains the sole source of national borders.
            await conn.execute(
                "REFRESH MATERIALIZED VIEW stage2.administrative_internal_boundaries"
            )

            # Existing official INS indicators may have been imported by an
            # earlier parser that is not part of the current 13-file refresh.
            # Reclassify those rows by stable source code so no valid current
            # indicator is left carrying the superseded admin revision.
            await conn.execute(
                """
                UPDATE stage4.ins_value i
                SET admin_revision = $1,
                    match_status = 'exact_code',
                    mapped_stage2_code = substring(u.code from 3)
                FROM stage2.admin_unit u
                WHERE regexp_replace(i.admin_code, '^TN', '') = substring(u.code from 3)
                  AND i.source_admin_level = u.admin_level
                """,
                REVISION,
            )

            artifact_checksum = sha256(geojson_path)
            await conn.execute(
                """
                INSERT INTO catalog.dataset (id, title, source, provenance, license)
                VALUES ($1, $2, $3, $4, $5)
                ON CONFLICT (id) DO UPDATE SET
                    title = EXCLUDED.title, source = EXCLUDED.source,
                    provenance = EXCLUDED.provenance, license = EXCLUDED.license
                """,
                "stage2.tunisia.admin.reconciled",
                "Tunisia current reconciled administrative hierarchy",
                "INS RGPH 2024 and Ministry/DGAR open-data catalog",
                "Current INS statistical codes with Ministry/DGAR count conflict retained; polygon geometry remains provisional_reconciled.",
                "INS public official resource; Ministry/DGAR portal Creative Commons Attribution 3.0 non transposé; geometry baseline terms not supplied",
            )
            await conn.execute(
                """
                INSERT INTO catalog.dataset_version (
                    id, dataset_id, version, reference_date, transformation_history
                )
                VALUES ($1, $2, $3, $4, $5::jsonb)
                ON CONFLICT (id) DO UPDATE SET
                    reference_date = EXCLUDED.reference_date,
                    transformation_history = EXCLUDED.transformation_history
                """,
                f"stage2.tunisia.admin.reconciled.{REVISION}",
                "stage2.tunisia.admin.reconciled",
                REVISION,
                SOURCE_DATE.isoformat(),
                json.dumps([
                    "INS RGPH 2024 workbook hierarchy parsed by stable administrative code",
                    "Ministry/DGAR counts retained as an independent reconciliation reference",
                    "legacy geometry matched by stable code, explicit reviewed alias, or collision-safe name",
                    "new delegation geometry reconstructed only by crosswalk-authorized union of constituent INS imadas with cited legal decrees",
                    "unresolved geometry retained as unavailable; no polygon fabricated",
                ]),
            )
            await conn.execute(
                """
                INSERT INTO catalog.artifact (
                    id, dataset_version_id, artifact_type, uri,
                    checksum_sha256, crs, metadata
                )
                VALUES ($1, $2, 'vector-table', 'postgis://stage2/admin_unit', $3, $4, $5::jsonb)
                ON CONFLICT (id) DO UPDATE SET
                    dataset_version_id = EXCLUDED.dataset_version_id,
                    checksum_sha256 = EXCLUDED.checksum_sha256,
                    metadata = EXCLUDED.metadata
                """,
                "stage2-admin-rgph2024-reconciled-v1",
                f"stage2.tunisia.admin.reconciled.{REVISION}",
                artifact_checksum,
                "EPSG:4326",
                json.dumps({
                    "admin_revision": REVISION,
                    "geometry_status": "provisional_reconciled",
                    "geometry_unavailable": sum(not row["geometry_available"] for row in rows),
                    "geometry_provider_counts": dict(Counter(row["geometry_provider"] for row in rows)),
                    "delegation_geometry_reconstruction": manifest.get("delegation_geometry_reconstruction", {}),
                    "expected_counts": EXPECTED_COUNTS,
                    "observed_counts": manifest.get("observed_counts", {}),
                    "count_conflicts": conflict_summary,
                }),
            )

            db_counts = {
                row["admin_level"]: int(row["count"])
                for row in await conn.fetch(
                    "SELECT admin_level, count(*)::int AS count FROM stage2.admin_unit GROUP BY admin_level"
                )
            }
            invalid = await conn.fetchval(
                "SELECT count(*) FROM stage2.admin_unit WHERE geom IS NOT NULL AND (NOT ST_IsValid(geom) OR ST_IsEmpty(geom))"
            )
            orphans = await conn.fetchval(
                """
                SELECT count(*) FROM stage2.admin_unit child
                LEFT JOIN stage2.admin_unit parent ON parent.code = child.parent_code
                WHERE child.parent_code IS NOT NULL AND parent.code IS NULL
                """
            )
            if db_counts != EXPECTED_COUNTS or invalid or orphans:
                raise RuntimeError(
                    f"published hierarchy validation failed: counts={db_counts}, invalid={invalid}, orphans={orphans}"
                )
            outside_country = await conn.fetchval(
                """
                SELECT count(*)
                FROM stage2.admin_unit AS unit
                CROSS JOIN stage2.admin_national_boundary AS boundary
                WHERE unit.geom IS NOT NULL
                  AND boundary.country_code = 'TN'
                  AND NOT ST_CoveredBy(unit.geom, ST_Buffer(boundary.geom, 1e-9))
                """
            )
            if outside_country:
                raise RuntimeError(f"published admin geometries outside the national clip boundary: {outside_country}")

            await conn.execute(
                """
                INSERT INTO catalog.artifact (
                    id, dataset_version_id, artifact_type, uri,
                    checksum_sha256, crs, metadata
                )
                VALUES ($1, $2, 'vector-table', 'postgis://stage2/admin_national_boundary', $3, $4, $5::jsonb)
                ON CONFLICT (id) DO UPDATE SET
                    dataset_version_id = EXCLUDED.dataset_version_id,
                    checksum_sha256 = EXCLUDED.checksum_sha256,
                    metadata = EXCLUDED.metadata
                """,
                f"stage2-admin-national-boundary-osm-{boundary_properties['source_relation_id']}",
                f"stage2.tunisia.admin.reconciled.{REVISION}",
                sha256(country_boundary_path),
                "EPSG:4326",
                json.dumps({
                    "country_code": "TN",
                    "source_relation_id": boundary_properties["source_relation_id"],
                    "source_snapshot_date": boundary_properties.get("source_snapshot_date"),
                    "source_provider": boundary_properties["source_provider"],
                    "source_checksum_sha256": boundary_properties["source_pbf_sha256"],
                    "use": "clip-only; excluded from land-mask fill",
                }),
            )
    finally:
        await conn.close()

    return {
        "revision": REVISION,
        "counts": counts,
        "geometry_unavailable": sum(not row["geometry_available"] for row in rows),
        "published_at": datetime.now(timezone.utc).isoformat(),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    parser.add_argument("--admin-dir", type=Path, default=Path("external/phase7/admin"))
    args = parser.parse_args()
    if not args.database_url:
        parser.error("DATABASE_URL is required")
    rows = load_rows(args.admin_dir / "current_hierarchy.csv", args.admin_dir / "current_hierarchy.geojson")
    manifest = load_manifest(args.admin_dir / "source_manifest.json")
    country_boundary_path = args.admin_dir / "tunisia_country_boundary.geojson"
    country_boundary = load_country_boundary(country_boundary_path, manifest)
    result = asyncio.run(publish(
        args.database_url,
        rows,
        manifest,
        args.admin_dir / "current_hierarchy.geojson",
        country_boundary_path,
        country_boundary,
    ))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
