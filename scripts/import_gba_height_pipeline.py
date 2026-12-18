#!/usr/bin/env python3
"""Run the bounded, resumable GBA building-height acquisition and import.

The height index is large and the upstream rsync service is not guaranteed to
be reachable from a deployment host.  This command therefore records every
planned, acquired, skipped and failed tile in an ignored manifest, enforces a
tile/byte budget, and never substitutes a height when the source is absent.
Acquired rasters are integrated one at a time using the median of valid pixels
covered by each building footprint.  Existing observed values are retained so
resuming the pipeline is deterministic and idempotent.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import asyncpg
import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.features import geometry_mask
from rasterio.warp import transform_bounds
from rasterio.windows import from_bounds
from shapely.geometry import shape

SOURCE_PROVIDER = "TUM / Global Building Atlas"
SOURCE_DATASET = "GBA.ODbLPolygon"
DATASET_REVISION = "stage7-gba-v1"
HEIGHT_SOURCE_ROOT = "rsync://m1782307.rep@dataserv.ub.tum.de/m1782307.rep/"
DEFAULT_INDEX = Path("external/phase7/gba/height_tif.geojson")
DEFAULT_BOUNDARY = Path("data/stage4/phase2/work/tunisia-processing-boundary.geojson")
DEFAULT_MANIFEST = Path("external/phase7/gba/height_pipeline_manifest.json")
DEFAULT_DOWNLOAD_DIR = Path("external/phase7/gba/height_tiles")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _transform_geometry(geometry: dict[str, Any], transformer: Transformer) -> dict[str, Any]:
    def coords(value: Any) -> Any:
        if isinstance(value, (list, tuple)) and value and isinstance(value[0], (int, float)):
            return list(transformer.transform(value[0], value[1]))
        return [coords(item) for item in value]

    return {**geometry, "coordinates": coords(geometry["coordinates"])}


def _height_for_geometry(
    source: rasterio.DatasetReader,
    geometry: dict[str, Any],
    to_raster: Transformer,
) -> float | None:
    projected = _transform_geometry(geometry, to_raster)
    pairs: list[tuple[float, float]] = []

    def collect(value: Any) -> None:
        if isinstance(value, (list, tuple)) and len(value) >= 2 and isinstance(value[0], (int, float)):
            pairs.append((float(value[0]), float(value[1])))
        elif isinstance(value, (list, tuple)):
            for item in value:
                collect(item)

    collect(projected["coordinates"])
    if not pairs:
        return None
    left, bottom = min(x for x, _ in pairs), min(y for _, y in pairs)
    right, top = max(x for x, _ in pairs), max(y for _, y in pairs)
    try:
        window = from_bounds(left, bottom, right, top, source.transform).round_offsets().round_lengths()
        window = window.intersection(rasterio.windows.Window(0, 0, source.width, source.height))
    except (ValueError, rasterio.errors.WindowError):
        return None
    if window.width <= 0 or window.height <= 0:
        return None
    values = source.read(1, window=window, masked=False)
    mask = geometry_mask(
        [projected],
        out_shape=values.shape,
        transform=source.window_transform(window),
        invert=True,
        all_touched=True,
    )
    valid = values[mask & np.isfinite(values)]
    if source.nodata is not None:
        valid = valid[valid != source.nodata]
    return float(np.median(valid)) if valid.size else None


def load_index(index_path: Path, boundary_path: Path) -> list[dict[str, Any]]:
    index = json.loads(index_path.read_text(encoding="utf-8"))
    boundary_payload = json.loads(boundary_path.read_text(encoding="utf-8"))
    boundary = shape(
        boundary_payload["features"][0]["geometry"]
        if boundary_payload.get("type") == "FeatureCollection"
        else boundary_payload
    )
    tiles: list[dict[str, Any]] = []
    for feature in index.get("features", []):
        properties = feature.get("properties") or {}
        path = str(properties.get("path") or "").strip()
        zipfile_path = str(properties.get("zipfile_path") or "").strip()
        geometry = feature.get("geometry")
        if not path or not geometry:
            continue
        tile_geometry = shape(geometry)
        if tile_geometry.intersection(boundary).area <= 0:
            continue
        tiles.append({
            "path": path,
            "zipfile_path": zipfile_path,
            "bbox_wgs84": list(tile_geometry.bounds),
            "status": "pending",
        })
    return sorted(tiles, key=lambda tile: tile["path"])


def load_or_create_manifest(
    manifest_path: Path,
    index_path: Path,
    boundary_path: Path,
) -> dict[str, Any]:
    index_sha = sha256_file(index_path)
    if manifest_path.exists():
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
        if data.get("index_sha256") == index_sha:
            return data
    return {
        "schema_version": 1,
        "generated_at": utc_now(),
        "index": str(index_path),
        "index_sha256": index_sha,
        "boundary": str(boundary_path),
        "source_root": HEIGHT_SOURCE_ROOT,
        "source_provider": SOURCE_PROVIDER,
        "source_dataset": SOURCE_DATASET,
        "dataset_revision": DATASET_REVISION,
        "tiles": load_index(index_path, boundary_path),
    }


def write_manifest(manifest_path: Path, manifest: dict[str, Any]) -> None:
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest["updated_at"] = utc_now()
    temporary = manifest_path.with_name(f".{manifest_path.name}.tmp")
    temporary.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    temporary.replace(manifest_path)


def local_tile_path(download_dir: Path, source_path: str) -> Path:
    relative = source_path.removeprefix("./")
    return download_dir / (relative.replace("/", "__"))


def acquire_tile(
    tile: dict[str, Any],
    download_dir: Path,
    remaining_bytes: int,
    timeout_seconds: int,
) -> tuple[str, str | None, int, str | None]:
    source_path = str(tile["path"])
    local_path = local_tile_path(download_dir, source_path)
    local_path.parent.mkdir(parents=True, exist_ok=True)
    if remaining_bytes <= 0:
        return "budget_skipped", None, 0, "Bounded height byte budget exhausted."
    remote = HEIGHT_SOURCE_ROOT + source_path.removeprefix("./")
    command = [
        "rsync", "--archive", "--partial", "--timeout", str(timeout_seconds),
        f"--max-size={remaining_bytes}", remote, str(local_path),
    ]
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            stdin=subprocess.DEVNULL,
            text=True,
            timeout=timeout_seconds + 10,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return "failed", None, 0, f"rsync failed or timed out: {error}"
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout or f"rsync exit {completed.returncode}").strip()
        return "failed", None, 0, detail[-1000:]
    if not local_path.exists() or local_path.stat().st_size == 0:
        return "budget_skipped", None, 0, "Remote tile exceeded the remaining bounded byte budget or was not returned."
    size = local_path.stat().st_size
    if size > remaining_bytes:
        return "budget_skipped", None, size, "Downloaded tile exceeded bounded byte budget."
    return "acquired", sha256_file(local_path), size, None


async def upsert_height_coverage(
    conn: asyncpg.Connection,
    bounds_wgs84: tuple[float, float, float, float],
    raster_path: Path,
    source_url: str,
) -> None:
    left, bottom, right, top = bounds_wgs84
    await conn.execute(
        """
        INSERT INTO stage4.building_source_coverage
            (source_provider, source_dataset, dataset_revision, coverage_geom,
             coverage_area_km2, coverage_type, metadata)
        VALUES ($1, $2, $3,
                ST_Multi(ST_MakeEnvelope($4, $5, $6, $7, 4326)),
                ST_Area(ST_Transform(ST_MakeEnvelope($4, $5, $6, $7, 4326), 32632)) / 1000000.0,
                'height_raster', $8::jsonb)
        ON CONFLICT (source_provider, source_dataset, dataset_revision, coverage_type)
        DO UPDATE SET
            coverage_geom = ST_Multi(ST_UnaryUnion(ST_Collect(
                stage4.building_source_coverage.coverage_geom,
                EXCLUDED.coverage_geom
            ))),
            coverage_area_km2 = ST_Area(ST_Transform(ST_Multi(ST_UnaryUnion(ST_Collect(
                stage4.building_source_coverage.coverage_geom,
                EXCLUDED.coverage_geom
            ))), 32632)) / 1000000.0,
            metadata = EXCLUDED.metadata,
            generated_at = now()
        """,
        SOURCE_PROVIDER,
        SOURCE_DATASET,
        DATASET_REVISION,
        left,
        bottom,
        right,
        top,
        json.dumps({
            "product": "GBA building-height raster pipeline",
            "source_url": source_url,
            "processed_tile": raster_path.name,
            "height_semantics": "median valid raster height over footprint",
        }),
    )


async def import_raster(
    conn: asyncpg.Connection,
    raster_path: Path,
    source_url: str,
    overwrite_existing: bool = False,
) -> dict[str, int | str]:
    with rasterio.open(raster_path) as source:
        if source.crs is None or source.crs.to_epsg() != 32632:
            raise ValueError(f"Expected EPSG:32632 height raster, got {source.crs}")
        bounds_wgs84 = transform_bounds(source.crs, "EPSG:4326", *source.bounds)
        await upsert_height_coverage(conn, bounds_wgs84, raster_path, source_url)
        to_raster = Transformer.from_crs("EPSG:4326", source.crs, always_xy=True)
        rows = await conn.fetch(
            """
            SELECT canonical_id, ST_AsGeoJSON(geom)::json AS geometry
            FROM stage4.building
            WHERE source_provider = $1 AND dataset_revision = $2
              AND geom && ST_MakeEnvelope($3, $4, $5, $6, 4326)
              AND ST_Intersects(geom, ST_MakeEnvelope($3, $4, $5, $6, 4326))
            """,
            SOURCE_PROVIDER,
            DATASET_REVISION,
            *bounds_wgs84,
        )
        updates: list[tuple[float, str, str, str]] = []
        for row in rows:
            geometry = row["geometry"]
            if isinstance(geometry, str):
                geometry = json.loads(geometry)
            height = _height_for_geometry(source, geometry, to_raster)
            if height is not None and height >= 0:
                updates.append((
                    height,
                    f"GBA official height raster · {raster_path.name}",
                    "observed_raster_median",
                    row["canonical_id"],
                ))
    async with conn.transaction():
        await conn.executemany(
            """
            UPDATE stage4.building
            SET height_m = $1, height_source = $2, height_quality = $3
            WHERE canonical_id = $4 AND source_provider = $5 AND dataset_revision = $6
              AND ($7::boolean OR height_m IS NULL)
            """,
            [(*update, SOURCE_PROVIDER, DATASET_REVISION, overwrite_existing) for update in updates],
        )
        # Refresh publication facts from the imported rows. This is the only
        # authority consumed by the UI capability resolver; total footprint
        # count is intentionally not used as a height proxy.
        await conn.execute(
            """
            UPDATE stage4.building_publication AS publication
            SET height_known_count = evidence.height_known_count,
                height_coverage_ratio = CASE
                    WHEN publication.feature_count = 0 THEN 0
                    ELSE evidence.height_known_count::double precision / publication.feature_count
                END,
                height_coverage_area_km2 = COALESCE(coverage.coverage_area_km2, 0)
            FROM (
                SELECT count(*) FILTER (WHERE height_m IS NOT NULL)::integer AS height_known_count
                FROM stage4.building
                WHERE source_provider = $1 AND dataset_revision = $2
            ) AS evidence
            LEFT JOIN (
                SELECT coverage_area_km2
                FROM stage4.building_source_coverage
                WHERE source_provider = $1 AND source_dataset = $3
                  AND dataset_revision = $2 AND coverage_type = 'height_raster'
            ) AS coverage ON TRUE
            WHERE publication.dataset_id = $2
            """,
            SOURCE_PROVIDER,
            DATASET_REVISION,
            SOURCE_DATASET,
        )
    return {
        "tile": raster_path.name,
        "buildings_considered": len(rows),
        "buildings_with_valid_height": len(updates),
    }


def update_tile_status(tile: dict[str, Any], status: str, **details: Any) -> None:
    tile.update({"status": status, "updated_at": utc_now(), **details})


async def run(args: argparse.Namespace) -> dict[str, Any]:
    index_path = args.index.resolve()
    boundary_path = args.boundary.resolve()
    manifest_path = args.manifest.resolve()
    download_dir = args.download_dir.resolve()
    manifest = load_or_create_manifest(manifest_path, index_path, boundary_path)
    write_manifest(manifest_path, manifest)

    acquired_bytes = sum(
        int(tile.get("bytes", 0))
        for tile in manifest["tiles"]
        if tile.get("status") == "acquired"
    )
    attempted = 0
    for tile in manifest["tiles"]:
        if tile.get("status") == "acquired":
            continue
        if attempted >= args.max_tiles:
            break
        attempted += 1
        status, checksum, size, error = acquire_tile(
            tile, download_dir, args.max_bytes - acquired_bytes, args.timeout_seconds
        )
        if status == "acquired":
            acquired_bytes += size
            update_tile_status(tile, status, local_path=str(local_tile_path(download_dir, tile["path"])), sha256=checksum, bytes=size, error=None)
        else:
            update_tile_status(tile, status, bytes=size, error=error)
        write_manifest(manifest_path, manifest)

    database_url = args.database_url or os.environ.get("DATABASE_URL")
    if not database_url:
        raise ValueError("DATABASE_URL must be specified or set in environment")
    imported: list[dict[str, int | str]] = []
    conn = await asyncpg.connect(database_url)
    try:
        for raster in args.raster:
            imported.append(await import_raster(conn, raster.resolve(), str(raster.resolve()), overwrite_existing=True))
        for tile in manifest["tiles"]:
            if tile.get("status") != "acquired":
                continue
            local_path = Path(str(tile["local_path"]))
            if not local_path.exists():
                update_tile_status(tile, "failed", error="Manifest points to a missing local raster.")
                continue
            imported.append(await import_raster(conn, local_path, str(tile["path"])))
        write_manifest(manifest_path, manifest)
    finally:
        await conn.close()

    statuses = {str(tile.get("status")) for tile in manifest["tiles"]}
    if statuses and statuses <= {"acquired"}:
        pipeline_status = "complete"
    elif "acquired" in statuses:
        pipeline_status = "partial"
    elif any(status in statuses for status in ("failed", "budget_skipped")):
        pipeline_status = "blocked_access"
    else:
        pipeline_status = "planned"
    manifest["status"] = pipeline_status
    manifest["acquired_tile_count"] = sum(tile.get("status") == "acquired" for tile in manifest["tiles"])
    manifest["intersecting_tile_count"] = len(manifest["tiles"])
    manifest["acquired_bytes"] = acquired_bytes
    manifest["bounded_max_tiles"] = args.max_tiles
    manifest["bounded_max_bytes"] = args.max_bytes
    manifest["imported_rasters"] = imported
    write_manifest(manifest_path, manifest)
    print(json.dumps({
        "status": pipeline_status,
        "intersecting_tile_count": len(manifest["tiles"]),
        "acquired_tile_count": manifest["acquired_tile_count"],
        "acquired_bytes": acquired_bytes,
        "imported_rasters": imported,
        "manifest": str(manifest_path),
    }, indent=2, ensure_ascii=False))
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", type=Path, default=DEFAULT_INDEX)
    parser.add_argument("--boundary", type=Path, default=DEFAULT_BOUNDARY)
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--download-dir", type=Path, default=DEFAULT_DOWNLOAD_DIR)
    parser.add_argument("--database-url", default=None)
    parser.add_argument("--raster", action="append", type=Path, default=[], help="Already acquired EPSG:32632 raster to import; repeatable")
    parser.add_argument("--max-tiles", type=int, default=8)
    parser.add_argument("--max-bytes", type=int, default=2_000_000_000)
    parser.add_argument("--timeout-seconds", type=int, default=30)
    args = parser.parse_args()
    if args.max_tiles < 0 or args.max_bytes < 0:
        raise ValueError("bounded tile and byte budgets must be non-negative")
    asyncio.run(run(args))


if __name__ == "__main__":
    main()
