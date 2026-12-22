import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / "scripts"))

from made_up_sites import inside, made_up_sites, read_outlines, to_drawing  # noqa: E402


def test_made_up_sites_are_seeded_and_inside_their_governorate() -> None:
    sites = made_up_sites(7)
    assert sites == made_up_sites(7)
    assert sites != made_up_sites(8)
    assert len({s["site_id"] for s in sites}) == len(sites) > 1_000
    assert all(s["site_id"].startswith("TN-DEMO-") for s in sites)
    outlines = read_outlines()
    assert {s["governorate_code"] for s in sites} == set(outlines)
    for s in sites:
        x, y = to_drawing(float(s["longitude"]), float(s["latitude"]))
        assert inside(outlines[s["governorate_code"]][1], x, y)
        assert s["delegation_code"].startswith(s["governorate_code"])


def test_outlines_are_where_the_cities_are() -> None:
    outlines = read_outlines()
    cities = {"TN11": (10.18, 36.80), "TN42": (8.83, 35.17), "TN53": (10.45, 32.93)}
    for code, (lon, lat) in cities.items():
        assert inside(outlines[code][1], *to_drawing(lon, lat))
