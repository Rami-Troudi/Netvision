#!/usr/bin/env python3
"""Generate national Mapbox Terrain-RGB COG from Copernicus DEM GLO-30 and publish to MinIO + Catalog."""
import asyncio
import hashlib
import json
import os
import time
from pathlib import Path

import asyncpg
import boto3
import numpy as np
import rasterio
from botocore.config import Config
from rasterio.enums import ColorInterp
from rio_cogeo.cogeo import cog_translate
from rio_cogeo.profiles import cog_profiles

TERRAIN_OFFSET = 10_000.0
TERRAIN_SCALE = 10.0
MAX_RGB_VALUE = 16_777_215
SEA_LEVEL_ENCODED = int(TERRAIN_OFFSET * TERRAIN_SCALE)


def encode_terrain_rgb(
    elevation: np.ndarray | np.ma.MaskedArray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Encode scalar elevations; masked cells become opaque sea-level pixels."""
    masked = np.ma.asarray(elevation, dtype=np.float64)
    values = np.asarray(masked.data, dtype=np.float64)
    invalid = np.ma.getmaskarray(masked) | ~np.isfinite(values)
    safe_values = np.where(invalid, 0.0, values)
    encoded = np.clip(np.rint((safe_values + TERRAIN_OFFSET) * TERRAIN_SCALE), 0, MAX_RGB_VALUE).astype(np.uint32)
    encoded[invalid] = SEA_LEVEL_ENCODED
    # Keep fallback RGB visible to Terrain-RGB clients that ignore alpha and to
    # tile encoders that replace RGB values underneath transparent pixels.
    alpha = np.full(masked.shape, 255, dtype=np.uint8)
    return (
        ((encoded >> 16) & 255).astype(np.uint8),
        ((encoded >> 8) & 255).astype(np.uint8),
        (encoded & 255).astype(np.uint8),
        alpha,
    )


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def required_env(name: str) -> str:
    """Return a required publication credential without unsafe repository defaults."""
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"{name} is required")
    return value


async def main():
    print("Starting National Terrain-RGB Generation Pipeline...")
    s3_endpoint = required_env("S3_ENDPOINT_URL")
    s3_access = required_env("S3_ACCESS_KEY")
    s3_secret = required_env("S3_SECRET_KEY")
    s3_bucket = os.environ.get("S3_BUCKET", "smart-capex-stage1")
    db_url = required_env("DATABASE_URL")

    s3 = boto3.client(
        "s3",
        endpoint_url=s3_endpoint,
        aws_access_key_id=s3_access,
        aws_secret_access_key=s3_secret,
        region_name="us-east-1",
        config=Config(signature_version="s3v4", retries={"max_attempts": 3}),
    )

    tmp_dir = Path("/tmp/terrain_pipeline")
    tmp_dir.mkdir(parents=True, exist_ok=True)
    raw_dem_path = tmp_dir / "copdem_glo30.tif"
    inter_rgb_path = tmp_dir / "terrain_inter.tif"
    final_cog_path = tmp_dir / "copdem_terrain_rgb.tif"

    if not raw_dem_path.exists():
        print(f"Downloading s3://{s3_bucket}/stage4/copdem/copdem_glo30.tif to {raw_dem_path}...")
        s3.download_file(s3_bucket, "stage4/copdem/copdem_glo30.tif", str(raw_dem_path))
        print(f"Downloaded {raw_dem_path.stat().st_size / 1024 / 1024:.1f} MB.")

    print(f"Opening raw DEM {raw_dem_path} and converting to Terrain-RGB RGBA...")
    t0 = time.perf_counter()
    with rasterio.open(raw_dem_path) as source:
        profile = source.profile.copy()
        profile.update(
            count=4,
            dtype="uint8",
            nodata=None,
            compress="deflate",
            tiled=True,
            photometric="RGBA",
        )
        with rasterio.open(inter_rgb_path, "w", **profile) as target:
            target.colorinterp = (
                ColorInterp.red,
                ColorInterp.green,
                ColorInterp.blue,
                ColorInterp.alpha,
            )
            windows = list(source.block_windows(1))
            total_windows = len(windows)
            for idx, (_, window) in enumerate(windows):
                encoded = encode_terrain_rgb(source.read(1, window=window, masked=True))
                for band, values in enumerate(encoded, start=1):
                    target.write(values, band, window=window)
                if (idx + 1) % 50 == 0 or idx == total_windows - 1:
                    print(f"  Encoded {idx + 1}/{total_windows} blocks ({((idx + 1) / total_windows * 100):.1f}%)...", flush=True)

    print(f"Building Cloud-Optimized GeoTIFF with nearest-neighbor overviews...")
    cog_translate(
        inter_rgb_path,
        final_cog_path,
        cog_profiles.get("deflate"),
        in_memory=False,
        quiet=False,
        overview_resampling="nearest",
    )
    duration = time.perf_counter() - t0
    print(f"COG generation complete in {duration:.1f}s. Output size: {final_cog_path.stat().st_size / 1024 / 1024:.1f} MB.")

    # Compute Checksum
    print("Computing SHA-256...")
    sha256 = sha256_file(final_cog_path)
    print(f"SHA-256: {sha256}")

    # Upload to MinIO
    s3_key = "stage4/copdem/copdem_terrain_rgb.tif"
    print(f"Uploading to s3://{s3_bucket}/{s3_key}...")
    s3.upload_file(
        str(final_cog_path),
        s3_bucket,
        s3_key,
        ExtraArgs={"Metadata": {"sha256": sha256}},
    )
    print("Upload complete.")

    # Register in PostgreSQL catalog
    artifact_id = "stage4-copdem-terrain-rgb-v1"
    dataset_id = "stage4.copernicus.dem.glo30"
    version_id = f"{dataset_id}.v1"
    s3_uri = f"s3://{s3_bucket}/{s3_key}"

    print(f"Registering artifact '{artifact_id}' in catalog.artifact...")
    conn = await asyncpg.connect(db_url)
    try:
        async with conn.transaction():
            await conn.execute("""
                INSERT INTO catalog.dataset_version (
                    id, dataset_id, version, reference_date, transformation_history
                )
                VALUES ($1, $2, 'v1', '2024-07-01', $3::jsonb)
                ON CONFLICT (id) DO UPDATE SET
                    reference_date = EXCLUDED.reference_date,
                    transformation_history = EXCLUDED.transformation_history;
            """, version_id, dataset_id, json.dumps([
                {
                    "step": "terrain_rgb_encoding",
                    "method": "mapbox_terrain_rgb_rgba",
                    "offset": TERRAIN_OFFSET,
                    "scale": TERRAIN_SCALE,
                    "nodata_alpha": True,
                    "overview_resampling": "nearest",
                }
            ]))

            await conn.execute("""
                INSERT INTO catalog.artifact (
                    id, dataset_version_id, artifact_type, uri, checksum_sha256, crs, metadata
                )
                VALUES ($1, $2, 'cog', $3, $4, 'EPSG:4326', $5::jsonb)
                ON CONFLICT (id) DO UPDATE SET
                    uri = EXCLUDED.uri,
                    checksum_sha256 = EXCLUDED.checksum_sha256,
                    crs = EXCLUDED.crs,
                    metadata = EXCLUDED.metadata;
            """, artifact_id, version_id, s3_uri, sha256, json.dumps({
                "storage_uri": s3_uri,
                "artifact_sha256": sha256,
                "crs": "EPSG:4326",
                "encoding": "mapbox",
                "offset": -10000.0,
                "scale": 0.1,
                "resolution": "30m",
                "vertical_units": "meters",
                "published_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "render_metadata": {"resampling": "nearest", "rescale": None, "colormap": None, "colormap_name": None, "nodata": None},
            }))
        print(f"Catalog artifact '{artifact_id}' registered successfully.")
    finally:
        await conn.close()

    # Clean up temp files
    if inter_rgb_path.exists():
        inter_rgb_path.unlink()
    print("National Terrain-RGB generation and registration finished successfully!")

if __name__ == "__main__":
    asyncio.run(main())
