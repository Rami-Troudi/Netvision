import asyncio
import hashlib
import os
import shutil
from pathlib import Path

import asyncpg
import boto3
import numpy as np
import rasterio
from botocore.config import Config
from rasterio.transform import from_bounds
from rio_cogeo.cogeo import cog_translate, cog_validate
from rio_cogeo.profiles import cog_profiles

OUTPUT = Path("/tmp/stage1-quadrants-v1.tif")
SOURCE = Path("/tmp/stage1-quadrants-v1-source.tif")
BUCKET = os.environ["S3_BUCKET"]
KEY = os.environ.get("RASTER_OBJECT_KEY", "fixtures/stage1-quadrants-v1.tif")


def build_cog() -> str:
    values = np.zeros((256, 256), dtype="uint8")
    values[:128, :128] = 10
    values[:128, 128:] = 20
    values[128:, :128] = 30
    values[128:, 128:] = 40
    profile = {
        "driver": "GTiff",
        "height": 256,
        "width": 256,
        "count": 1,
        "dtype": "uint8",
        "crs": "EPSG:4326",
        "transform": from_bounds(9.8, 36.7, 10.0, 36.9, 256, 256),
        "nodata": 0,
    }
    with rasterio.open(SOURCE, "w", **profile) as dataset:
        dataset.write(values, 1)

    cog_profile = cog_profiles.get("deflate")
    cog_profile.update({"blocksize": 128, "overview_resampling": "nearest"})
    cog_translate(SOURCE, OUTPUT, cog_profile, overview_level=2, quiet=True)
    valid, errors, warnings = cog_validate(OUTPUT, strict=True)
    if not valid:
        raise RuntimeError(f"COG validation failed: errors={errors}; warnings={warnings}")
    return hashlib.sha256(OUTPUT.read_bytes()).hexdigest()


def store_fixture() -> None:
    local_store = os.environ.get("RASTER_LOCAL_STORE")
    if local_store:
        target = Path(local_store) / BUCKET / KEY
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(OUTPUT, target)
        return
    client = boto3.client(
        "s3",
        endpoint_url=os.environ["S3_ENDPOINT_URL"],
        aws_access_key_id=os.environ["S3_ACCESS_KEY"],
        aws_secret_access_key=os.environ["S3_SECRET_KEY"],
        region_name=os.environ.get("S3_REGION", "us-east-1"),
        config=Config(signature_version="s3v4"),
    )
    client.upload_file(str(OUTPUT), BUCKET, KEY, ExtraArgs={"ContentType": "image/tiff"})
    response = client.get_object(Bucket=BUCKET, Key=KEY, Range="bytes=0-31")
    if len(response["Body"].read()) != 32:
        raise RuntimeError("object-storage range read failed")


async def main() -> None:
    checksum = build_cog()
    store_fixture()

    connection = await asyncpg.connect(os.environ["DATABASE_URL"])
    try:
        await connection.execute(
            """
            UPDATE catalog.artifact
            SET uri = $1, checksum_sha256 = $2, metadata = metadata || $3::jsonb
            WHERE id = 'stage1-quadrants-cog-v1'
            """,
            f"s3://{BUCKET}/{KEY}",
            checksum,
            '{"quadrant_values":[10,20,30,40],"synthetic":true}',
        )
    finally:
        await connection.close()
    print(f"fixture stored: s3://{BUCKET}/{KEY} sha256={checksum}")


if __name__ == "__main__":
    asyncio.run(main())
