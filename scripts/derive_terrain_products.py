#!/usr/bin/env python3
"""Derive neutral terrain products from a verified elevation DSM.

This command is intentionally source-driven: it never fills nodata, invents
elevation, or turns a DSM into a telecom suitability score. It writes elevation
derivatives only when the caller supplies a real, checksum-verified source.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

PROCESSING_CRS = "EPSG:32632"
DEFAULT_RESOLUTION_M = 30.0


def window_geometry(window_m: float, resolution_m: float) -> tuple[int, float, int]:
    """Return odd full-window pixels, realized width, and radius."""
    actual_pixels = max(3, 2 * round((window_m / resolution_m - 1) / 2) + 1)
    return actual_pixels, actual_pixels * resolution_m, (actual_pixels - 1) // 2


def horn_slope_degrees(elevation, x_resolution_m: float, y_resolution_m: float, valid):
    """Return Horn slope in degrees; invalid neighborhoods are masked by caller."""
    import numpy as np

    z = np.asarray(elevation, dtype="float64")
    dz_dx = (
        (z[:-2, 2:] + 2 * z[1:-1, 2:] + z[2:, 2:])
        - (z[:-2, :-2] + 2 * z[1:-1, :-2] + z[2:, :-2])
    ) / (8 * x_resolution_m)
    dz_dy = (
        (z[2:, :-2] + 2 * z[2:, 1:-1] + z[2:, 2:])
        - (z[:-2, :-2] + 2 * z[:-2, 1:-1] + z[:-2, 2:])
    ) / (8 * y_resolution_m)
    return np.degrees(np.arctan(np.hypot(dz_dx, dz_dy)))


def riley_tri(elevation):
    """Riley Terrain Ruggedness Index: sqrt(sum of squared neighbor differences)."""
    import numpy as np

    z = np.asarray(elevation, dtype="float64")
    center = z[1:-1, 1:-1]
    squared = np.zeros_like(center)
    for row_offset in (-1, 0, 1):
        for col_offset in (-1, 0, 1):
            if row_offset == 0 and col_offset == 0:
                continue
            neighbor = z[
                1 + row_offset : z.shape[0] - 1 + row_offset,
                1 + col_offset : z.shape[1] - 1 + col_offset,
            ]
            squared += (neighbor - center) ** 2
    return np.sqrt(squared)


def _window_extreme(values, size: int, reducer):
    """Separable square-window min/max without an optional SciPy dependency."""
    import numpy as np
    from numpy.lib.stride_tricks import sliding_window_view

    radius = size // 2
    padded = np.pad(values, ((radius, radius), (radius, radius)), mode="edge")
    horizontal = reducer.reduce(sliding_window_view(padded, size, axis=1), axis=-1)
    vertical = reducer.reduce(sliding_window_view(horizontal, size, axis=0), axis=-1)
    return vertical


def _window_mean_and_std(values, size: int):
    """Return a square-window mean/std using integral images."""
    import numpy as np

    radius = size // 2
    padded = np.pad(values, ((radius, radius), (radius, radius)), mode="edge")
    integral = np.pad(padded, ((1, 0), (1, 0)), mode="constant")
    integral = integral.cumsum(axis=0).cumsum(axis=1)
    integral_sq = np.pad(padded * padded, ((1, 0), (1, 0)), mode="constant")
    integral_sq = integral_sq.cumsum(axis=0).cumsum(axis=1)
    total = (
        integral[size:, size:]
        - integral[:-size, size:]
        - integral[size:, :-size]
        + integral[:-size, :-size]
    )
    total_sq = (
        integral_sq[size:, size:]
        - integral_sq[:-size, size:]
        - integral_sq[size:, :-size]
        + integral_sq[:-size, :-size]
    )
    mean_value = total / (size * size)
    variance = np.maximum(total_sq / (size * size) - mean_value * mean_value, 0.0)
    return mean_value, np.sqrt(variance)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def derivative_metadata(
    source: Path,
    source_sha256: str,
    source_crs: str,
    window_m: float,
    resolution_m: float,
) -> dict[str, object]:
    actual_pixels, actual_window_m, radius_pixels = window_geometry(window_m, resolution_m)
    return {
        "source_filename": source.name,
        "source_sha256": source_sha256,
        "source_type": "digital_surface_model",
        "source_crs": source_crs,
        "processing_crs": PROCESSING_CRS,
        "resolution_m": resolution_m,
        "method": "Reproject to metric CRS; Horn slope; local max-min; Riley TRI",
        "requested_window_m": window_m,
        "actual_window_pixels": actual_pixels,
        "actual_window_m": actual_window_m,
        "radius_pixels": radius_pixels,
        "nodata_policy": "preserve_nodata; no interpolation or synthetic fill",
        "products": [
            "elevation_m",
            "slope_degrees",
            "local_relief_m",
            "riley_tri_m",
            "ruggedness_stddev_m_compatibility",
        ],
        "canonical_ruggedness_product": "riley_tri_m",
    }


def derive(
    source: Path, output_dir: Path, expected_sha256: str, window_m: float
) -> dict[str, object]:
    import numpy as np
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.vrt import WarpedVRT
    from rasterio.warp import calculate_default_transform

    actual_sha256 = sha256_file(source)
    if actual_sha256 != expected_sha256:
        raise ValueError(
            f"Terrain source checksum mismatch: expected {expected_sha256}, got {actual_sha256}"
        )

    output_dir.mkdir(parents=True, exist_ok=True)
    with rasterio.open(source) as src:
        if src.count != 1:
            raise ValueError("Terrain source must contain exactly one elevation band")
        if src.crs is None:
            raise ValueError("Terrain source CRS is required")
        transform, width, height = calculate_default_transform(
            src.crs,
            PROCESSING_CRS,
            src.width,
            src.height,
            *src.bounds,
            resolution=DEFAULT_RESOLUTION_M,
        )
        source_nodata = src.nodata if src.nodata is not None else -9999.0
        output_nodata = -9999.0
        actual_window_pixels, _, radius = window_geometry(window_m, DEFAULT_RESOLUTION_M)
        size = actual_window_pixels
        profile = src.profile.copy()
        profile.update(
            driver="GTiff",
            crs=PROCESSING_CRS,
            transform=transform,
            width=width,
            height=height,
            count=1,
            dtype="float32",
            nodata=output_nodata,
            tiled=True,
            compress="deflate",
        )
        if width >= 16 and height >= 16:
            profile.update(
                blockxsize=max(16, min(256, (width // 16) * 16)),
                blockysize=max(16, min(256, (height // 16) * 16)),
            )
        else:
            profile.pop("tiled", None)
            profile.pop("blockxsize", None)
            profile.pop("blockysize", None)
        outputs = {
            "elevation_m": output_dir / "elevation_m.tif",
            "slope_degrees": output_dir / "slope_degrees.tif",
            "local_relief_m": output_dir / "local_relief_m.tif",
            "riley_tri_m": output_dir / "riley_tri_m.tif",
            "ruggedness_stddev_m": output_dir / "ruggedness_stddev_m.tif",
        }
        with WarpedVRT(
            src,
            crs=PROCESSING_CRS,
            transform=transform,
            width=width,
            height=height,
            resampling=Resampling.bilinear,
            src_nodata=source_nodata,
            nodata=output_nodata,
        ) as vrt:
            writers = {
                key: rasterio.open(path, "w", **profile)
                for key, path in outputs.items()
            }
            try:
                for _, window in vrt.block_windows(1):
                    halo = rasterio.windows.Window(
                        max(0, window.col_off - radius),
                        max(0, window.row_off - radius),
                        min(vrt.width, window.col_off + window.width + radius)
                        - max(0, window.col_off - radius),
                        min(vrt.height, window.row_off + window.height + radius)
                        - max(0, window.row_off - radius),
                    )
                    values = vrt.read(1, window=halo).astype("float32")
                    values[values == output_nodata] = np.nan
                    safe_values = np.nan_to_num(values, nan=0.0)
                    source_valid = np.isfinite(values)
                    valid_large_neighborhood = (
                        _window_extreme(
                            source_valid.astype("uint8"), size, np.minimum
                        )
                        > 0
                    )
                    valid_three_by_three = (
                        _window_extreme(source_valid.astype("uint8"), 3, np.minimum) > 0
                    )
                    slope = np.full_like(safe_values, np.nan, dtype="float64")
                    slope[1:-1, 1:-1] = horn_slope_degrees(
                        safe_values,
                        DEFAULT_RESOLUTION_M,
                        DEFAULT_RESOLUTION_M,
                        valid_three_by_three[1:-1, 1:-1],
                    )
                    relief = _window_extreme(
                        safe_values, size, np.maximum
                    ) - _window_extreme(safe_values, size, np.minimum)
                    _, ruggedness = _window_mean_and_std(safe_values, size)
                    tri = np.full_like(safe_values, np.nan, dtype="float64")
                    tri[1:-1, 1:-1] = riley_tri(safe_values)
                    row_start = int(window.row_off - halo.row_off)
                    col_start = int(window.col_off - halo.col_off)
                    row_end = row_start + int(window.height)
                    col_end = col_start + int(window.width)
                    product_masks = {
                        "elevation_m": source_valid,
                        "slope_degrees": valid_three_by_three,
                        "local_relief_m": valid_large_neighborhood,
                        "riley_tri_m": valid_three_by_three,
                        "ruggedness_stddev_m": valid_large_neighborhood,
                    }
                    for key, array in (
                        ("elevation_m", values),
                        ("slope_degrees", slope),
                        ("local_relief_m", relief),
                        ("riley_tri_m", tri),
                        ("ruggedness_stddev_m", ruggedness),
                    ):
                        block = array[row_start:row_end, col_start:col_end].astype(
                            "float32"
                        )
                        mask = product_masks[key][row_start:row_end, col_start:col_end]
                        block[~mask] = output_nodata
                        writers[key].write(block, 1, window=window)
            finally:
                for writer in writers.values():
                    writer.close()

    metadata = derivative_metadata(
        source,
        actual_sha256,
        str(src.crs),
        window_m,
        DEFAULT_RESOLUTION_M,
    )
    metadata["outputs"] = {
        key: {"filename": path.name, "sha256": sha256_file(path)}
        for key, path in outputs.items()
    }
    (output_dir / "terrain_derivatives_manifest.json").write_text(
        json.dumps(metadata, indent=2) + "\n", encoding="utf-8"
    )
    return metadata


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Derive neutral terrain products from a verified DSM"
    )
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--expected-sha256", required=True)
    parser.add_argument("--window-m", type=float, default=1000.0)
    args = parser.parse_args()
    print(
        json.dumps(
            derive(args.source, args.output_dir, args.expected_sha256, args.window_m),
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
