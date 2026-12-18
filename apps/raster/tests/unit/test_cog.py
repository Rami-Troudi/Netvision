from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import from_bounds
from rio_cogeo.cogeo import cog_validate


def test_plain_geotiff_is_not_silently_accepted_as_cog(tmp_path: Path) -> None:
    invalid = tmp_path / "invalid.tif"
    with rasterio.open(
        invalid,
        "w",
        driver="GTiff",
        width=1024,
        height=1024,
        count=1,
        dtype="uint8",
        crs="EPSG:4326",
        transform=from_bounds(9.8, 36.7, 10.0, 36.9, 1024, 1024),
    ) as dataset:
        dataset.write(np.ones((1024, 1024), dtype="uint8"), 1)

    valid, errors, _ = cog_validate(invalid, strict=True)
    assert not valid
    assert errors
