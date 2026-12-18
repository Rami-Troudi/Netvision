import sys
from pathlib import Path

# Ensure scripts directory is importable
repo_root = Path(__file__).resolve().parents[4]
if str(repo_root / "scripts") not in sys.path:
    sys.path.insert(0, str(repo_root / "scripts"))

from phase3_visual_qa import pixel  # noqa: E402


def test_pixel_projection_is_bounds_specific():
    coord = (10.18, 36.8)

    # AOI 1: Greater Tunis (around 10.18, 36.8)
    bounds_tunis = (10.18 - 0.0125, 36.8 - 0.009, 10.18 + 0.0125, 36.8 + 0.009)
    # The coordinate is in the exact center of AOI 1 -> (200, 150)
    x1, y1 = pixel(coord, bounds_tunis, width=400, height=300)
    assert abs(x1 - 200) <= 1
    assert abs(y1 - 150) <= 1

    # AOI 2: Sfax (around 10.75, 34.74)
    bounds_sfax = (10.75 - 0.0125, 34.74 - 0.009, 10.75 + 0.0125, 34.74 + 0.009)
    # The coordinate is far outside AOI 2, so projecting it with Sfax bounds
    # should yield completely different values
    x2, y2 = pixel(coord, bounds_sfax, width=400, height=300)

    # Invariant: projection MUST NOT yield the same pixel when bounds differ
    assert (x1, y1) != (x2, y2)


def test_pixel_corner_bounds():
    bounds = (10.0, 35.0, 11.0, 36.0)

    # Top-Left (minx, maxy) -> pixel (0, 0)
    assert pixel((10.0, 36.0), bounds, width=400, height=300) == (0, 0)

    # Bottom-Right (maxx, miny) -> pixel (399, 299)
    assert pixel((11.0, 35.0), bounds, width=400, height=300) == (399, 299)

    # Center (10.5, 35.5) -> pixel (200, 150)
    px = pixel((10.5, 35.5), bounds, width=400, height=300)
    assert abs(px[0] - 200) <= 1
    assert abs(px[1] - 150) <= 1
