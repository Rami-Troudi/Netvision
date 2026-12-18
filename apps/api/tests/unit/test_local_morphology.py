"""Pure-contract tests for the canonical local morphology publisher."""
from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
from pyproj import Transformer
from shapely.geometry import Polygon, mapping
from shapely.ops import transform as transform_geometry

REPO_ROOT = Path(__file__).resolve().parents[4]
SPEC = importlib.util.spec_from_file_location(
    "publish_local_morphology", REPO_ROOT / "scripts/publish_local_morphology.py"
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def test_aggregate_building_points_creates_local_variation():
    # Two distinct clusters of buildings in Tunis (different H3 res 8 cells)
    # Cluster A: dense urban block with 5 buildings
    cluster_a = [
        (10.1815, 36.8065, 250.0, 12.0),
        (10.1816, 36.8066, 300.0, 15.0),
        (10.1814, 36.8064, 180.0, 9.0),
        (10.1817, 36.8067, 400.0, 18.0),
        (10.1813, 36.8063, 220.0, None),
    ]
    # Cluster B: sparse suburban block ~1.5km away (different cell in same city/imada)
    cluster_b = [
        (10.1980, 36.8150, 150.0, 6.0),
    ]

    all_buildings = cluster_a + cluster_b
    results = MODULE.aggregate_building_points(all_buildings, resolution=8)

    # Must produce multiple distinct cells (varying locally)
    assert len(results) >= 2

    cell_a = next(r for r in results if r["building_count"] == 5)
    cell_b = next(r for r in results if r["building_count"] == 1)

    # Verify GSI and building density are computed correctly
    assert cell_a["ground_space_index"] > cell_b["ground_space_index"]
    assert cell_a["building_density_per_km2"] > cell_b["building_density_per_km2"]
    assert cell_a["building_count"] == 5
    assert cell_a["footprint_area_m2"] == pytest.approx(1350.0)

    # Height mean is computed only from buildings with height evidence
    assert cell_a["height_known_count"] == 4
    assert cell_a["height_mean_m"] == pytest.approx((12.0 + 15.0 + 9.0 + 18.0) / 4)

    assert cell_b["height_known_count"] == 1
    assert cell_b["height_mean_m"] == pytest.approx(6.0)

    # Geometries are valid closed WKT polygons
    assert cell_a["geometry_wkt"].startswith("POLYGON((")
    assert cell_a["geometry_wkt"].endswith("))")


def test_crossing_building_allocates_intersection_area_without_centroid_inflation():
    geometry = mapping(Polygon([
        (10.18, 36.80), (10.19, 36.80), (10.19, 36.81), (10.18, 36.81),
    ]))
    records = MODULE.aggregate_building_geometries([(geometry, 12.0)], resolution=8)
    assert len(records) > 1
    assert sum(int(record["building_count"]) for record in records) == 1

    to_metric = Transformer.from_crs("EPSG:4326", "EPSG:32632", always_xy=True).transform
    source_area = transform_geometry(to_metric, Polygon(geometry["coordinates"][0])).area
    allocated_area = sum(float(record["footprint_area_m2"]) for record in records)
    assert allocated_area == pytest.approx(source_area, rel=1e-6)
    assert all(0 <= float(record["ground_space_index"]) <= 1 for record in records)
