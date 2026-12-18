#!/usr/bin/env python3
"""Offline 100m relative overlap field. Finite range, bounded accumulation, no RF."""

import json
import math

import numpy as np
import rasterio
from generate_national_network import FORWARD, projected
from national_radio_common import ANALYSIS, ROOT, disk_guard, sha256, write_json
from rasterio.features import rasterize
from rasterio.shutil import copy as rio_copy
from rasterio.transform import from_origin
from rasterio.windows import Window
from shapely.geometry import shape
from shapely.ops import transform, unary_union


def main():
    disk_guard()
    sites = json.loads(
        (ROOT / "data/mock/current_network/tunisia_sites_v2.geojson").read_text()
    )["features"]
    manifest = json.loads(
        (ANALYSIS / "national_site_generation_manifest.json").read_text()
    )
    boundary = unary_union(
        [
            shape(f["geometry"])
            for f in json.loads(
                (
                    ROOT / "data/stage4/phase2/work/tunisia-processing-boundary.geojson"
                ).read_text()
            )["features"]
        ]
    )
    geom = transform(FORWARD.transform, boundary)
    xmin, ymin, xmax, ymax = geom.bounds
    resolution = 100
    xmin = math.floor(xmin / resolution) * resolution
    ymax = math.ceil(ymax / resolution) * resolution
    width, height = (
        math.ceil((xmax - xmin) / resolution),
        math.ceil((ymax - ymin) / resolution),
    )
    affine = from_origin(xmin, ymax, resolution, resolution)
    grid = np.zeros((height, width), np.float32)
    xy = projected([s["geometry"]["coordinates"] for s in sites])
    for (x, y), site in zip(xy, sites, strict=True):
        radius = site["properties"]["coverage_range_m"]
        c0 = max(0, int((x - radius - xmin) / resolution))
        c1 = min(width, int((x + radius - xmin) / resolution) + 1)
        r0 = max(0, int((ymax - y - radius) / resolution))
        r1 = min(height, int((ymax - y + radius) / resolution) + 1)
        xs = xmin + (np.arange(c0, c1) + 0.5) * resolution
        ys = ymax - (np.arange(r0, r1) + 0.5) * resolution
        u2 = ((xs[None, :] - x) ** 2 + (ys[:, None] - y) ** 2) / radius**2
        grid[r0:r1, c0:c1] += np.maximum(0, 1 - u2) ** 2
    ramp = np.array(
        [
            [37, 99, 235],
            [6, 182, 212],
            [34, 197, 94],
            [234, 179, 8],
            [249, 115, 22],
            [220, 38, 38],
        ]
    )
    out = ROOT / "data/mock/current_network/coverage"
    out.mkdir(parents=True, exist_ok=True)
    intermediate = out / "relative-overlap.work.tif"
    profile = {
        "driver": "GTiff",
        "width": width,
        "height": height,
        "count": 4,
        "dtype": "uint8",
        "crs": "EPSG:32632",
        "transform": affine,
        "tiled": True,
        "blockxsize": 512,
        "blockysize": 512,
        "compress": "deflate",
        "photometric": "RGB",
    }
    with rasterio.open(intermediate, "w", **profile) as dst:
        dst.colorinterp = (
            rasterio.enums.ColorInterp.red,
            rasterio.enums.ColorInterp.green,
            rasterio.enums.ColorInterp.blue,
            rasterio.enums.ColorInterp.alpha,
        )
        for row in range(0, height, 512):
            for col in range(0, width, 512):
                win = Window(col, row, min(512, width - col), min(512, height - row))
                raw = grid[row : row + int(win.height), col : col + int(win.width)]
                val = 1 - np.exp(-0.75 * raw)
                land = rasterize(
                    [(geom, 1)],
                    out_shape=raw.shape,
                    transform=dst.window_transform(win),
                    dtype="uint8",
                )
                rgba = np.zeros((4, *raw.shape), np.uint8)
                for band in range(3):
                    rgba[band] = np.interp(
                        val, np.linspace(0, 1, 6), ramp[:, band]
                    ).astype("uint8")
                rgba[3] = (
                    np.minimum(1, val * 2.8) * 225 * (raw > 0.005) * land
                ).astype("uint8")
                dst.write(rgba, window=win)
    cog = out / (manifest["generator_revision"] + ".tif")
    rio_copy(
        intermediate,
        cog,
        driver="COG",
        compress="DEFLATE",
        blocksize=512,
        overview_resampling="average",
    )
    artifact = "stage5-network-" + sha256(cog)[:16]
    manifest["coverage_artifact"] = {
        "id": artifact,
        "path": str(cog.relative_to(ROOT)),
        "sha256": sha256(cog),
        "bytes": cog.stat().st_size,
        "crs": "EPSG:32632",
        "resolution_m": 100,
        "width": width,
        "height": height,
        "method": "sum(max(0,1-(distance/range)^2)^2), bounded by 1-exp(-0.75*sum); clipped to processing boundary",
        "source_inventory_sha256": manifest["inventory_sha256"],
    }
    write_json(ANALYSIS / "national_site_generation_manifest.json", manifest)
    print(json.dumps(manifest["coverage_artifact"]), flush=True)


if __name__ == "__main__":
    main()
