import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).parents[4] / "data/stage4/phase2/scripts"))
from build_terrain_rgb import decode_terrain_rgb, encode_terrain_rgb  # noqa: E402


def test_known_elevations_round_trip_with_sub_decimetre_precision():
    source = np.ma.array([-17.0, 0.0, 1544.0, 321.7])
    encoded = encode_terrain_rgb(source)
    decoded = decode_terrain_rgb(*encoded)
    np.testing.assert_allclose(decoded.data, source.data, atol=0.1)
    assert not np.any(decoded.mask)


def test_nodata_becomes_opaque_sea_level_for_terrain_rgb_tiles():
    source = np.ma.array([-9999.0, 100.0], mask=[True, False])
    encoded = encode_terrain_rgb(source)
    assert encoded[3].tolist() == [255, 255]
    decoded = decode_terrain_rgb(*encoded[:3])
    assert pytest.approx(float(decoded[0]), abs=0.1) == 0.0
    assert pytest.approx(float(decoded[1]), abs=0.1) == 100.0


def test_nan_falls_back_to_opaque_sea_level_and_valid_negative_elevation_is_preserved():
    source = np.array([np.nan, -17.0])
    encoded = encode_terrain_rgb(source)
    decoded = decode_terrain_rgb(*encoded)
    assert decoded.mask.tolist() == [False, False]
    assert pytest.approx(float(decoded[1]), abs=0.1) == -17.0


def test_encoded_overview_resampling_must_be_nearest():
    # RGB bytes are an encoded integer, not three independent scalar bands.
    red_a, green_a, blue_a, _ = encode_terrain_rgb(np.array([100.0]))
    red_b, green_b, blue_b, _ = encode_terrain_rgb(np.array([200.0]))
    exact = decode_terrain_rgb(red_a, green_a, blue_a)[0]
    interpolated = decode_terrain_rgb(
        np.array([(int(red_a[0]) + int(red_b[0])) // 2]),
        np.array([(int(green_a[0]) + int(green_b[0])) // 2]),
        np.array([(int(blue_a[0]) + int(blue_b[0])) // 2]),
    )[0]
    assert exact != interpolated


def test_invalid_rgb_fallback_is_sea_level_if_alpha_is_ignored():
    source = np.ma.array([100.0, 0.0], mask=[False, True])
    red, green, blue, alpha = encode_terrain_rgb(source)
    decoded_without_alpha = decode_terrain_rgb(red, green, blue)
    assert pytest.approx(float(decoded_without_alpha[1]), abs=0.1) == 0.0
    assert alpha.tolist() == [255, 255]
