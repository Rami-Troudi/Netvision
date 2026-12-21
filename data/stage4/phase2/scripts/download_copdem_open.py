#!/usr/bin/env python3
"""Download the Copernicus DEM GLO-30 tiles covering Tunisia from the open AWS bucket.

No account or key is needed. The files are the same as the Copernicus Data Space
ones. Finished tiles are kept, and the manifest is written once all are present.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from urllib.request import urlopen

BUCKET_URL = "https://copernicus-dem-30m.s3.amazonaws.com"
BBOX = (7.4, 30.1, 11.7, 37.6)


def tile_ids(bbox: tuple[float, float, float, float] = BBOX) -> list[str]:
    west, south, east, north = (int(value) for value in bbox)
    return [
        f"Copernicus_DSM_COG_10_N{lat:02d}_00_E{lon:03d}_00_DEM"
        for lat in range(south, north + 1)
        for lon in range(west, east + 1)
    ]


def download(url: str, target: Path) -> None:
    partial = target.with_suffix(".part")
    with urlopen(url, timeout=120) as response, partial.open("wb") as stream:
        expected = int(response.headers["Content-Length"])
        while chunk := response.read(1024 * 1024):
            stream.write(chunk)
    if partial.stat().st_size != expected:
        raise RuntimeError(f"incomplete download: {url}")
    partial.replace(target)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("data/stage4/phase2/raw/copdem"))
    parser.add_argument(
        "--manifest",
        type=Path,
        default=Path("data/stage4/phase2/manifests/copdem_source_manifest.json"),
    )
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    products = []
    for tile in tile_ids():
        url = f"{BUCKET_URL}/{tile}/{tile}.tif"
        target = args.output / f"{tile}.tif"
        if not target.exists():
            download(url, target)
        with target.open("rb") as stream:
            checksum = hashlib.file_digest(stream, "sha256").hexdigest()
        products.append({
            "product_id": tile, "local_file": target.name, "source_url": url,
            "sha256": checksum, "size_bytes": target.stat().st_size, "status": "SOURCE_ACQUIRED",
        })
        print(tile, flush=True)
    args.manifest.parent.mkdir(parents=True, exist_ok=True)
    args.manifest.write_text(json.dumps({
        "acquisition_status": "ACQUIRED", "collection": "cop-dem-glo-30-dged-cog",
        "access": "AWS Open Data, bucket copernicus-dem-30m, no account",
        "coverage_bbox_wgs84": BBOX, "product_count": len(products), "products": products,
    }, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
