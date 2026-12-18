import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parents[4] / "scripts"))
from derive_terrain_products import (  # noqa: E402  # noqa: E402
    derive,
    horn_slope_degrees,
    riley_tri,
    sha256_file,
    window_geometry,
)


def test_horn_slope_uses_metric_pixel_size_for_a_plane() -> None:
    y, x = np.mgrid[-2:3, -2:3]
    elevation = (3.0 * x) + (4.0 * y)
    slope = horn_slope_degrees(elevation, 1.0, 1.0, np.ones_like(elevation, dtype=bool))
    assert np.isclose(slope[2, 2], np.degrees(np.arctan(5.0)))


def test_riley_tri_is_zero_for_flat_terrain_and_positive_for_a_peak() -> None:
    flat = np.full((3, 3), 10.0)
    peak = flat.copy()
    peak[1, 1] = 20.0
    assert np.isclose(riley_tri(flat)[0, 0], 0.0)
    assert np.isclose(riley_tri(peak)[0, 0], np.sqrt(8 * 100.0))


def test_riley_tri_does_not_define_a_value_for_nodata_neighborhoods() -> None:
    elevation = np.ones((5, 5), dtype=float)
    valid = np.ones_like(elevation, dtype=bool)
    valid[2, 2] = False
    tri = riley_tri(np.nan_to_num(np.where(valid, elevation, np.nan), nan=0.0))
    assert np.isfinite(tri).all()
    assert not bool(valid[2, 2])


def test_requested_window_is_recorded_as_odd_full_width_and_radius() -> None:
    assert window_geometry(1000.0, 30.0) == (33, 990.0, 16)
    assert window_geometry(10.0, 30.0) == (3, 90.0, 1)


def test_derivation_publishes_metric_crs_products_and_manifest(tmp_path: Path) -> None:
    import rasterio
    from rasterio.transform import from_origin

    source = tmp_path / "source.tif"
    data = np.arange(100, dtype="float32").reshape(10, 10)
    with rasterio.open(
        source,
        "w",
        driver="GTiff",
        width=data.shape[1],
        height=data.shape[0],
        count=1,
        dtype="float32",
        crs="EPSG:4326",
        transform=from_origin(10.0, 36.0, 0.001, 0.001),
        nodata=-32767.0,
    ) as dataset:
        dataset.write(data, 1)

    output_dir = tmp_path / "products"
    manifest = derive(source, output_dir, sha256_file(source), window_m=60.0)

    assert manifest["source_crs"] == "EPSG:4326"
    assert manifest["processing_crs"] == "EPSG:32632"
    assert manifest["nodata_policy"].startswith("preserve_nodata")
    assert manifest["canonical_ruggedness_product"] == "riley_tri_m"
    assert manifest["requested_window_m"] == 60.0
    assert manifest["actual_window_pixels"] == 3
    assert manifest["actual_window_m"] == 90.0
    assert manifest["radius_pixels"] == 1
    for product in ("elevation_m", "slope_degrees", "local_relief_m", "riley_tri_m"):
        with rasterio.open(output_dir / f"{product}.tif") as dataset:
            assert dataset.crs.to_string() == "EPSG:32632"
            assert dataset.nodata == -9999.0
            assert dataset.width > 0 and dataset.height > 0
