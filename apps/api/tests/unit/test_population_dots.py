import argparse
import csv
import gzip
import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest
import rasterio
from rasterio.transform import from_bounds
from shapely.geometry import Point, box

repo_root = Path(__file__).resolve().parents[4]
scripts_dir = repo_root / "scripts"
sys.path.insert(0, str(scripts_dir))

from generate_population_dots import (  # noqa: E402
    BASE_UNIT,
    BOUNDARY_CELL_POPULATION_POLICY,
    BOUNDARY_METHOD,
    METHOD_VERSION,
    PopulationMassCell,
    generate_dots,
    manifest_counts,
    place_dot_in_cell,
    process_raster_and_write_dots,
    visible_for_unit,
)
from ingest_population_dots import (  # noqa: E402
    sha256_file,
    validate_and_stream_rows,
    verify_manifest,
)


def fixture_cells():
    return [
        PopulationMassCell("a", 40, 10, 36, 10.01, 36.01),
        PopulationMassCell("b", 520, 10.01, 36, 10.02, 36.01),
        PopulationMassCell("c", 490, 10.02, 36, 10.03, 36.01),
    ]


def test_population_dot_generation_is_deterministic_and_preserves_residual_mass():
    first = list(generate_dots(fixture_cells()))
    second = list(generate_dots(fixture_cells()))
    assert first == second
    assert len(first) == 10
    assert first[0].source_cell_id == "b"  # low-density residual from cell a is retained
    counts = manifest_counts(1050, first)
    assert counts["represented_population"] == 1000
    assert counts["residual_population"] == 50


def test_population_units_are_nested_stable_subsets():
    dots = list(generate_dots([PopulationMassCell("a", 2500, 10, 36, 11, 37)]))
    ids_100 = {dot.stable_id for dot in dots if visible_for_unit(dot, 100)}
    ids_500 = {dot.stable_id for dot in dots if visible_for_unit(dot, 500)}
    ids_1000 = {dot.stable_id for dot in dots if visible_for_unit(dot, 1000)}
    assert len(ids_100) == 25
    assert len(ids_500) == 5
    assert len(ids_1000) == 2
    assert ids_1000 < ids_500 < ids_100


def create_valid_test_bundle(tmp_path: Path, count: int = 10):
    """Helper to create a fully consistent synthetic artifact bundle for Task 2 tests."""
    boundary_path = tmp_path / "test_boundary.geojson"
    boundary_geojson = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [
                            [10.0, 36.0],
                            [10.5, 36.0],
                            [10.5, 36.5],
                            [10.0, 36.5],
                            [10.0, 36.0],
                        ]
                    ],
                },
                "properties": {"name": "test"},
            }
        ],
    }
    boundary_path.write_text(json.dumps(boundary_geojson))
    boundary_sha = sha256_file(boundary_path)

    raster_path = tmp_path / "synthetic_raster.tif"
    raster_path.write_bytes(b"synthetic_source_raster_bytes_12345")
    raster_sha = sha256_file(raster_path)

    csv_path = tmp_path / "test_dots.csv.gz"
    with gzip.open(csv_path, "wt", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(
            [
                "ordinal",
                "stable_id",
                "cohort",
                "longitude",
                "latitude",
                "source_cell_id",
                "source_cell_value",
            ]
        )
        for i in range(1, count + 1):
            # Coordinates strictly inside [10.0, 36.0, 10.5, 36.5]
            lon = 10.01 + (i * 0.01)
            lat = 36.01 + (i * 0.01)
            writer.writerow(
                [
                    i,
                    f"ghspop100:{i:012d}",
                    i % 10,
                    f"{lon:.4f}",
                    f"{lat:.4f}",
                    f"c_{i}",
                    "150.0",
                ]
            )
    output_sha = sha256_file(csv_path)

    source_pop = (count * 100) + 42.5
    manifest = {
        "method_version": METHOD_VERSION,
        "base_unit": 100,
        "source_revision": "test-rev-2026",
        "source_sha256": raster_sha,
        "output_sha256": output_sha,
        "boundary_sha256": boundary_sha,
        "boundary_method": BOUNDARY_METHOD,
        "boundary_cell_population_policy": BOUNDARY_CELL_POPULATION_POLICY,
        "source_population": source_pop,
        "base_dot_count": count,
        "represented_population": count * 100,
        "residual_population": 42.5,
        "dot_count_100": count,
        "dot_count_500": count // 5,
        "dot_count_1000": count // 10,
    }
    manifest_path = tmp_path / "test_manifest.json"
    manifest_path.write_text(json.dumps(manifest))

    return csv_path, manifest_path, raster_path, boundary_path, manifest


def test_publication_manifest_must_prove_checksum_and_mass(tmp_path):
    csv_path, manifest_path, raster_path, boundary_path, manifest = create_valid_test_bundle(
        tmp_path, count=10
    )
    verified = verify_manifest(csv_path, manifest_path, raster_path, boundary_path)
    assert verified["base_dot_count"] == 10
    assert verified["method_version"] == METHOD_VERSION

    # Tampering residual violates mass accounting
    manifest["residual_population"] = 100.0
    manifest_path.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="residual"):
        verify_manifest(csv_path, manifest_path, raster_path, boundary_path)


# ==============================================================================
# SECTION 12 & TASK 1 CORRECTION FOCUSED TESTS
# ==============================================================================


def test_exact_boundary_exclusion():
    """Cells strictly outside the boundary must produce 0 dots and 0 mass contribution."""
    poly = box(10.0, 36.0, 10.1, 36.1)
    inside_cell = PopulationMassCell("in", 150, 10.02, 36.02, 10.08, 36.08)
    outside_cell = PopulationMassCell("out", 500, 10.20, 36.02, 10.28, 36.08)

    dots = list(generate_dots([inside_cell, outside_cell], boundary=poly))
    assert len(dots) == 1
    assert dots[0].source_cell_id == "in"
    assert all(poly.contains(Point(d.longitude, d.latitude)) for d in dots)


def test_zero_area_boundary_touch_excluded_regression():
    """Regression: cells touching boundary on an edge or corner point must be rejected."""
    poly = box(10.0, 36.0, 10.1, 36.1)
    inside_cell = PopulationMassCell("in", 200, 10.02, 36.02, 10.08, 36.08)

    # Edge touch: west = 10.1 (touches east boundary x=10.1 of poly)
    edge_touch_cell = PopulationMassCell("edge_touch", 5000, 10.1, 36.0, 10.2, 36.1)
    # Corner touch: (10.1, 36.1)
    corner_touch_cell = PopulationMassCell("corner_touch", 5000, 10.1, 36.1, 10.2, 36.2)

    baseline_dots = list(generate_dots([inside_cell], boundary=poly))
    assert len(baseline_dots) == 2

    # Include edge and corner touches with huge mass (10,000)
    tested_dots = list(
        generate_dots([edge_touch_cell, inside_cell, corner_touch_cell], boundary=poly)
    )
    assert tested_dots == baseline_dots
    assert len(tested_dots) == 2
    assert all(d.source_cell_id == "in" for d in tested_dots)


def test_boundary_crossing_positive_area_cell_accepted():
    """Cells intersecting boundary with positive area must be accepted."""
    poly = box(10.0, 36.0, 10.1, 36.1)
    crossing_cell = PopulationMassCell("cross", 300, 10.05, 36.05, 10.15, 36.15)

    dots = list(generate_dots([crossing_cell], boundary=poly))
    assert len(dots) == 3
    for dot in dots:
        pt = Point(dot.longitude, dot.latitude)
        assert poly.contains(pt) or poly.intersects(pt)
        assert 10.0 <= dot.longitude <= 10.1
        assert 36.0 <= dot.latitude <= 36.1


def test_every_emitted_boundary_dot_inside_geometry():
    """All emitted dots from partially intersecting cells must lie strictly inside polygon."""
    poly = box(10.0, 36.0, 10.1, 36.1)
    cells = [
        PopulationMassCell("b1", 450, 10.08, 36.08, 10.15, 36.15),
        PopulationMassCell("b2", 350, 9.95, 35.95, 10.05, 36.05),
    ]
    dots = list(generate_dots(cells, boundary=poly))
    assert len(dots) == 8
    for dot in dots:
        pt = Point(dot.longitude, dot.latitude)
        assert poly.contains(pt) or poly.intersects(pt)
        assert 10.0 <= dot.longitude <= 10.1
        assert 36.0 <= dot.latitude <= 36.1


def test_outside_mass_cannot_shift_inside_dots():
    """Adding or modifying outside-of-boundary cells must NOT shift inside threshold dots."""
    poly = box(10.0, 36.0, 10.1, 36.1)
    inside_1 = PopulationMassCell("in1", 40, 10.01, 36.01, 10.04, 36.04)
    inside_2 = PopulationMassCell("in2", 180, 10.05, 36.05, 10.09, 36.09)

    case_only_inside = list(generate_dots([inside_1, inside_2], boundary=poly))

    outside_1 = PopulationMassCell("out1", 9999, 11.0, 37.0, 11.1, 37.1)
    outside_2 = PopulationMassCell("out2", 5000, 9.0, 35.0, 9.1, 35.1)
    outside_touch = PopulationMassCell("touch", 8888, 10.1, 36.0, 10.2, 36.1)
    case_with_outside = list(
        generate_dots([outside_1, inside_1, outside_touch, outside_2, inside_2], boundary=poly)
    )

    assert len(case_only_inside) == 2
    assert case_only_inside == case_with_outside


def test_determinism():
    """Running same input twice must yield identical IDs, coordinates, ordering."""
    poly = box(10.0, 36.0, 10.2, 36.2)
    cells = [
        PopulationMassCell("c1", 120, 10.01, 36.01, 10.05, 36.05),
        PopulationMassCell("c2", 230, 10.06, 36.06, 10.12, 36.12),
        PopulationMassCell("c3", 150, 10.15, 36.15, 10.25, 36.25),
    ]
    run1 = list(generate_dots(cells, boundary=poly))
    run2 = list(generate_dots(cells, boundary=poly))
    assert run1 == run2
    assert [d.stable_id for d in run1] == [d.stable_id for d in run2]
    assert [(d.longitude, d.latitude) for d in run1] == [(d.longitude, d.latitude) for d in run2]


def test_mass_accounting_invariants():
    """Represented population = dots * 100 and residual satisfies 0 <= residual < 100."""
    total_source_pop = 543.21
    cells = [PopulationMassCell("mass", total_source_pop, 10.0, 36.0, 10.1, 36.1)]
    dots = list(generate_dots(cells))
    assert len(dots) == 5

    counts = manifest_counts(total_source_pop, dots)
    assert counts["source_population"] == 543.21
    assert counts["base_dot_count"] == 5
    assert counts["represented_population"] == 500
    assert 0.0 <= counts["residual_population"] < float(BASE_UNIT)
    assert math.isclose(counts["residual_population"], 43.21, abs_tol=1e-4)


def test_nested_display_relationship():
    """Visible dots at 1000 must be a strict subset of 500, which is a subset of 100."""
    cells = [PopulationMassCell("dense", 5000, 10.0, 36.0, 10.1, 36.1)]
    dots = list(generate_dots(cells))
    assert len(dots) == 50

    ids_100 = {d.stable_id for d in dots if visible_for_unit(d, 100)}
    ids_500 = {d.stable_id for d in dots if visible_for_unit(d, 500)}
    ids_1000 = {d.stable_id for d in dots if visible_for_unit(d, 1000)}

    assert len(ids_100) == 50
    assert len(ids_500) == 10
    assert len(ids_1000) == 5
    assert ids_1000.issubset(ids_500)
    assert ids_500.issubset(ids_100)


def test_zero_and_nodata_cells():
    """Zero and non-finite cells produce 0 dots and do not cause errors."""
    cells = [
        PopulationMassCell("zero", 0.0, 10.0, 36.0, 10.1, 36.1),
        PopulationMassCell("nan", float("nan"), 10.0, 36.0, 10.1, 36.1),
        PopulationMassCell("neg", -200.0, 10.0, 36.0, 10.1, 36.1),
    ]
    dots = list(generate_dots(cells))
    assert len(dots) == 0
    counts = manifest_counts(0.0, dots)
    assert counts["base_dot_count"] == 0
    assert counts["represented_population"] == 0
    assert counts["residual_population"] == 0.0


def test_streaming_behavior_accepts_pure_iterator():
    """Generator accepts arbitrary stream/iterator without requiring list methods."""

    def stream_cells():
        yield PopulationMassCell("s1", 80, 10.0, 36.0, 10.1, 36.1)
        yield PopulationMassCell("s2", 130, 10.1, 36.0, 10.2, 36.1)

    cell_iterator = stream_cells()
    assert not hasattr(cell_iterator, "__len__")
    assert not hasattr(cell_iterator, "__getitem__")

    dots = list(generate_dots(cell_iterator))
    assert len(dots) == 2
    assert dots[0].source_cell_id == "s2"
    assert dots[1].source_cell_id == "s2"


def test_base_unit_rejection_and_contract():
    """Arbitrary base units must be rejected; BASE_UNIT is strictly fixed to 100."""
    with pytest.raises(ValueError, match="Governed population base unit is fixed to 100"):
        list(generate_dots(fixture_cells(), base_unit=50))
    with pytest.raises(ValueError, match="Governed population base unit is fixed to 100"):
        list(generate_dots(fixture_cells(), base_unit=200))
    with pytest.raises(ValueError, match="Governed population base unit is fixed to 100"):
        manifest_counts(1050, [], base_unit=50)
    with pytest.raises(ValueError, match="Governed population base unit is fixed to 100"):
        manifest_counts(1050, [], base_unit=200)


def test_fail_closed_on_impossible_placement():
    """Point placement must fail closed with RuntimeError if geometry is disjoint."""
    poly = box(10.0, 36.0, 10.1, 36.1)
    outside_bounds = (10.5, 36.5, 10.6, 36.6)
    with pytest.raises(RuntimeError, match="Cannot deterministically place population dot"):
        place_dot_in_cell(
            cell_bounds=outside_bounds,
            boundary_geom=poly,
            prep_boundary=None,
            is_contained=False,
            ordinal=1,
        )


def test_synthetic_raster_process_and_manifest(tmp_path):
    """End-to-end raster streaming, positive-area boundary clipping, and manifest creation test."""
    raster_path = tmp_path / "tiny_pop.tif"
    boundary_path = tmp_path / "boundary.geojson"
    output_path = tmp_path / "dots.csv.gz"

    boundary_geojson = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [
                            [10.0, 36.0],
                            [10.5, 36.0],
                            [10.5, 36.5],
                            [10.0, 36.5],
                            [10.0, 36.0],
                        ]
                    ],
                },
                "properties": {"name": "test"},
            }
        ],
    }
    boundary_path.write_text(json.dumps(boundary_geojson))

    transform = from_bounds(10.0, 36.0, 11.0, 37.0, 4, 4)
    data = np.zeros((1, 4, 4), dtype=np.float32)
    # Outside cell (top-right)
    data[0, 0, 3] = 999.0  # lat 36.75..37.0, lon 10.75..11.0 -> OUTSIDE
    # Edge-touching cell (touches boundary along line x=10.5) -> ZERO AREA -> REJECTED
    data[0, 2, 2] = 5000.0  # lon 10.5..10.75, lat 36.25..36.5 -> TOUCHES EDGE
    # Inside cells (bottom-left quadrant with positive area)
    data[0, 2, 0] = 120.0  # lat 36.25..36.5, lon 10.0..10.25 -> INSIDE
    data[0, 3, 1] = 230.0  # lat 36.0..36.25, lon 10.25..10.5 -> INSIDE

    with rasterio.open(
        raster_path,
        "w",
        driver="GTiff",
        height=4,
        width=4,
        count=1,
        dtype="float32",
        crs="EPSG:4326",
        transform=transform,
        nodata=-200.0,
    ) as dst:
        dst.write(data)

    manifest = process_raster_and_write_dots(
        source_path=raster_path,
        output_path=output_path,
        boundary_path=boundary_path,
        source_revision="test-rev-1",
    )

    assert manifest["method_version"] == METHOD_VERSION
    assert manifest["base_unit"] == 100
    # Eligible population should only sum the positive-area inside cells: 120 + 230 = 350
    assert manifest["source_population"] == 350.0
    assert manifest["base_dot_count"] == 3
    assert manifest["represented_population"] == 300
    assert math.isclose(manifest["residual_population"], 50.0, abs_tol=1e-4)
    assert manifest["dot_count_100"] == 3
    assert manifest["boundary_cell_population_policy"] == (
        "Full source-cell GHS-POP mass is accepted for a source cell having positive-area "
        "intersection with the governed Tunisia processing geometry."
    )
    assert output_path.exists()
    assert output_path.with_suffix(".manifest.json").exists()

    with gzip.open(output_path, "rt", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        rows = list(reader)
        assert len(rows) == 3
        for row in rows:
            lon = float(row["longitude"])
            lat = float(row["latitude"])
            assert 10.0 <= lon <= 10.5
            assert 36.0 <= lat <= 36.5


# ==============================================================================
# TASK 2 INGESTION & PUBLICATION FOCUSED TESTS
# ==============================================================================


def test_verify_manifest_governed_v2_accepted(tmp_path):
    """A valid Task 1 v2 manifest and consistent files are accepted."""
    csv_p, man_p, rast_p, bnd_p, _ = create_valid_test_bundle(tmp_path, count=10)
    manifest = verify_manifest(csv_p, man_p, rast_p, bnd_p)
    assert manifest["method_version"] == "ghs-pop-systematic-v2"
    assert manifest["base_unit"] == 100


def test_verify_manifest_v1_rejected(tmp_path):
    """ghs-pop-systematic-v1 must fail publication."""
    csv_p, man_p, rast_p, bnd_p, manifest = create_valid_test_bundle(tmp_path, count=10)
    manifest["method_version"] = "ghs-pop-systematic-v1"
    man_p.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="not governed"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)


def test_verify_manifest_wrong_base_unit_rejected(tmp_path):
    """Non-100 base units must fail publication."""
    csv_p, man_p, rast_p, bnd_p, manifest = create_valid_test_bundle(tmp_path, count=10)
    manifest["base_unit"] = 50
    man_p.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="not governed"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)


def test_verify_manifest_output_checksum_mismatch_rejected(tmp_path):
    """Tampered generated CSV gzip output must fail checksum verification."""
    csv_p, man_p, rast_p, bnd_p, manifest = create_valid_test_bundle(tmp_path, count=10)
    manifest["output_sha256"] = "a" * 64
    man_p.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="output checksum mismatch"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)


def test_verify_manifest_source_raster_checksum_mismatch_rejected(tmp_path):
    """Tampered or incorrect source raster COG must fail verification."""
    csv_p, man_p, rast_p, bnd_p, manifest = create_valid_test_bundle(tmp_path, count=10)
    manifest["source_sha256"] = "b" * 64
    man_p.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="Source raster checksum mismatch"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)


def test_verify_manifest_boundary_checksum_mismatch_rejected(tmp_path):
    """Tampered or incorrect boundary GeoJSON must fail verification."""
    csv_p, man_p, rast_p, bnd_p, manifest = create_valid_test_bundle(tmp_path, count=10)
    manifest["boundary_sha256"] = "c" * 64
    man_p.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="Boundary file checksum mismatch"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)


def test_verify_manifest_wrong_boundary_method_rejected(tmp_path):
    """Un-governed boundary method must fail verification."""
    csv_p, man_p, rast_p, bnd_p, manifest = create_valid_test_bundle(tmp_path, count=10)
    manifest["boundary_method"] = "arbitrary-bbox-v0"
    man_p.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="does not match governed"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)


def test_verify_manifest_wrong_boundary_policy_rejected(tmp_path):
    """Manifest with wrong or arbitrary boundary cell population policy must fail."""
    csv_p, man_p, rast_p, bnd_p, manifest = create_valid_test_bundle(tmp_path, count=10)
    manifest["boundary_cell_population_policy"] = "Arbitrary un-governed policy string"
    man_p.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="does not match governed"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)


def test_verify_manifest_missing_source_raster_rejected(tmp_path):
    """verify_manifest must reject missing or non-Path source_raster."""
    csv_p, man_p, rast_p, bnd_p, _ = create_valid_test_bundle(tmp_path, count=10)
    with pytest.raises(ValueError, match="source_raster is mandatory"):
        verify_manifest(csv_p, man_p, None, bnd_p)


def test_verify_manifest_missing_boundary_rejected(tmp_path):
    """verify_manifest must reject missing or non-Path boundary."""
    csv_p, man_p, rast_p, bnd_p, _ = create_valid_test_bundle(tmp_path, count=10)
    with pytest.raises(ValueError, match="boundary is mandatory"):
        verify_manifest(csv_p, man_p, rast_p, None)


def test_verify_manifest_dot_count_100_not_equal_base_dot_count_rejected(tmp_path):
    """Manifest where dot_count_100 != base_dot_count must be rejected."""
    csv_p, man_p, rast_p, bnd_p, manifest = create_valid_test_bundle(tmp_path, count=10)
    manifest["dot_count_100"] = 8  # base_dot_count is 10
    man_p.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="dot_count_100"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)


def test_verify_manifest_bad_mass_accounting_rejected(tmp_path):
    """Invalid mass accounting numbers must fail verification."""
    csv_p, man_p, rast_p, bnd_p, manifest = create_valid_test_bundle(tmp_path, count=10)

    # represented != base_dot_count * 100
    m1 = dict(manifest, represented_population=900)
    man_p.write_text(json.dumps(m1))
    with pytest.raises(ValueError, match="represented_population"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)

    # residual >= 100
    m2 = dict(manifest, residual_population=105.0)
    man_p.write_text(json.dumps(m2))
    with pytest.raises(ValueError, match="residual_population"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)

    # source_population != represented + residual
    m3 = dict(manifest, source_population=2000.0)
    man_p.write_text(json.dumps(m3))
    with pytest.raises(ValueError, match="mass accounting invariant"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)


def test_verify_manifest_bad_nested_counts_rejected(tmp_path):
    """Mismatched nested display unit counts must fail verification."""
    csv_p, man_p, rast_p, bnd_p, manifest = create_valid_test_bundle(tmp_path, count=10)

    # dot_count_500 wrong (should be 2 for 10 dots)
    m1 = dict(manifest, dot_count_500=5)
    man_p.write_text(json.dumps(m1))
    with pytest.raises(ValueError, match="dot_count_500"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)

    # dot_count_1000 wrong (should be 1 for 10 dots)
    m2 = dict(manifest, dot_count_1000=3)
    man_p.write_text(json.dumps(m2))
    with pytest.raises(ValueError, match="dot_count_1000"):
        verify_manifest(csv_p, man_p, rast_p, bnd_p)


def test_csv_streaming_valid_bundle_passes(tmp_path):
    """Valid CSV stream yields exact rows and matches manifest."""
    csv_p, _, _, bnd_p, manifest = create_valid_test_bundle(tmp_path, count=10)
    poly = box(10.0, 36.0, 10.5, 36.5)
    records = list(validate_and_stream_rows(csv_p, poly, manifest))
    assert len(records) == 10
    assert records[0][0] == "ghspop100:000000000001"
    assert records[0][1] == 1
    assert records[0][2] == 1


def test_csv_streaming_ordinal_starts_at_zero_fails(tmp_path):
    """Ordinal starting at 0 must fail validation."""
    csv_p = tmp_path / "bad_zero.csv.gz"
    with gzip.open(csv_p, "wt", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "ordinal",
                "stable_id",
                "cohort",
                "longitude",
                "latitude",
                "source_cell_id",
                "source_cell_value",
            ]
        )
        w.writerow(["0", "ghspop100:000000000000", "0", "10.1", "36.1", "c1", "100.0"])
    poly = box(10.0, 36.0, 10.5, 36.5)
    manifest = {"base_dot_count": 1, "dot_count_100": 1, "dot_count_500": 0, "dot_count_1000": 0}
    with pytest.raises(ValueError, match="ordinal sequence error"):
        list(validate_and_stream_rows(csv_p, poly, manifest))


def test_csv_streaming_skipped_ordinal_fails(tmp_path):
    """Non-contiguous ordinals (1, 3) must fail validation."""
    csv_p = tmp_path / "bad_skip.csv.gz"
    with gzip.open(csv_p, "wt", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "ordinal",
                "stable_id",
                "cohort",
                "longitude",
                "latitude",
                "source_cell_id",
                "source_cell_value",
            ]
        )
        w.writerow(["1", "ghspop100:000000000001", "1", "10.1", "36.1", "c1", "100.0"])
        w.writerow(["3", "ghspop100:000000000003", "3", "10.2", "36.2", "c2", "100.0"])
    poly = box(10.0, 36.0, 10.5, 36.5)
    manifest = {"base_dot_count": 2, "dot_count_100": 2, "dot_count_500": 0, "dot_count_1000": 0}
    with pytest.raises(ValueError, match="ordinal sequence error: expected 2, got 3"):
        list(validate_and_stream_rows(csv_p, poly, manifest))


def test_csv_streaming_duplicate_ordinal_fails(tmp_path):
    """Duplicate ordinals (1, 1) must fail validation."""
    csv_p = tmp_path / "bad_dup.csv.gz"
    with gzip.open(csv_p, "wt", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "ordinal",
                "stable_id",
                "cohort",
                "longitude",
                "latitude",
                "source_cell_id",
                "source_cell_value",
            ]
        )
        w.writerow(["1", "ghspop100:000000000001", "1", "10.1", "36.1", "c1", "100.0"])
        w.writerow(["1", "ghspop100:000000000001", "1", "10.2", "36.2", "c2", "100.0"])
    poly = box(10.0, 36.0, 10.5, 36.5)
    manifest = {"base_dot_count": 2, "dot_count_100": 2, "dot_count_500": 0, "dot_count_1000": 0}
    with pytest.raises(ValueError, match="ordinal sequence error: expected 2, got 1"):
        list(validate_and_stream_rows(csv_p, poly, manifest))


def test_csv_streaming_incorrect_stable_id_fails(tmp_path):
    """Mismatched stable_id must fail validation."""
    csv_p = tmp_path / "bad_id.csv.gz"
    with gzip.open(csv_p, "wt", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "ordinal",
                "stable_id",
                "cohort",
                "longitude",
                "latitude",
                "source_cell_id",
                "source_cell_value",
            ]
        )
        w.writerow(["1", "arbitrary_id_1", "1", "10.1", "36.1", "c1", "100.0"])
    poly = box(10.0, 36.0, 10.5, 36.5)
    manifest = {"base_dot_count": 1, "dot_count_100": 1, "dot_count_500": 0, "dot_count_1000": 0}
    with pytest.raises(ValueError, match="stable_id mismatch"):
        list(validate_and_stream_rows(csv_p, poly, manifest))


def test_csv_streaming_wrong_cohort_fails(tmp_path):
    """Mismatched cohort must fail validation."""
    csv_p = tmp_path / "bad_cohort.csv.gz"
    with gzip.open(csv_p, "wt", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "ordinal",
                "stable_id",
                "cohort",
                "longitude",
                "latitude",
                "source_cell_id",
                "source_cell_value",
            ]
        )
        w.writerow(["1", "ghspop100:000000000001", "7", "10.1", "36.1", "c1", "100.0"])
    poly = box(10.0, 36.0, 10.5, 36.5)
    manifest = {"base_dot_count": 1, "dot_count_100": 1, "dot_count_500": 0, "dot_count_1000": 0}
    with pytest.raises(ValueError, match="cohort mismatch"):
        list(validate_and_stream_rows(csv_p, poly, manifest))


def test_csv_streaming_nan_coordinate_fails(tmp_path):
    """Non-finite coordinates must fail validation."""
    csv_p = tmp_path / "bad_nan.csv.gz"
    with gzip.open(csv_p, "wt", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "ordinal",
                "stable_id",
                "cohort",
                "longitude",
                "latitude",
                "source_cell_id",
                "source_cell_value",
            ]
        )
        w.writerow(["1", "ghspop100:000000000001", "1", "nan", "36.1", "c1", "100.0"])
    poly = box(10.0, 36.0, 10.5, 36.5)
    manifest = {"base_dot_count": 1, "dot_count_100": 1, "dot_count_500": 0, "dot_count_1000": 0}
    with pytest.raises(ValueError, match="non-finite coordinates"):
        list(validate_and_stream_rows(csv_p, poly, manifest))


def test_csv_streaming_invalid_source_cell_value_fails(tmp_path):
    """Negative or zero source cell values must fail validation."""
    csv_p = tmp_path / "bad_val.csv.gz"
    with gzip.open(csv_p, "wt", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "ordinal",
                "stable_id",
                "cohort",
                "longitude",
                "latitude",
                "source_cell_id",
                "source_cell_value",
            ]
        )
        w.writerow(["1", "ghspop100:000000000001", "1", "10.1", "36.1", "c1", "-50.0"])
    poly = box(10.0, 36.0, 10.5, 36.5)
    manifest = {"base_dot_count": 1, "dot_count_100": 1, "dot_count_500": 0, "dot_count_1000": 0}
    with pytest.raises(ValueError, match="source_cell_value"):
        list(validate_and_stream_rows(csv_p, poly, manifest))


def test_csv_streaming_outside_exact_polygon_fails(tmp_path):
    """Points outside the exact polygon must fail validation immediately."""
    csv_p = tmp_path / "bad_outside.csv.gz"
    with gzip.open(csv_p, "wt", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "ordinal",
                "stable_id",
                "cohort",
                "longitude",
                "latitude",
                "source_cell_id",
                "source_cell_value",
            ]
        )
        w.writerow(["1", "ghspop100:000000000001", "1", "10.8", "36.8", "c1", "100.0"])
    poly = box(10.0, 36.0, 10.5, 36.5)
    manifest = {"base_dot_count": 1, "dot_count_100": 1, "dot_count_500": 0, "dot_count_1000": 0}
    with pytest.raises(ValueError, match="not covered by the governed Tunisia boundary"):
        list(validate_and_stream_rows(csv_p, poly, manifest))


def test_csv_streaming_boundary_edge_point_covers_passes(tmp_path):
    """Points on the exact polygon boundary line pass covers() validation."""
    csv_p = tmp_path / "on_boundary.csv.gz"
    with gzip.open(csv_p, "wt", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "ordinal",
                "stable_id",
                "cohort",
                "longitude",
                "latitude",
                "source_cell_id",
                "source_cell_value",
            ]
        )
        # Exactly on the edge x=10.5 of box(10.0, 36.0, 10.5, 36.5)
        w.writerow(["1", "ghspop100:000000000001", "1", "10.5", "36.2", "c1", "100.0"])
    poly = box(10.0, 36.0, 10.5, 36.5)
    manifest = {"base_dot_count": 1, "dot_count_100": 1, "dot_count_500": 0, "dot_count_1000": 0}
    records = list(validate_and_stream_rows(csv_p, poly, manifest))
    assert len(records) == 1


def test_csv_streaming_missing_header_fails(tmp_path):
    """Missing required header columns must fail validation."""
    csv_p = tmp_path / "bad_header.csv.gz"
    with gzip.open(csv_p, "wt", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        # missing cohort, cell_id, etc.
        w.writerow(["ordinal", "stable_id", "longitude", "latitude"])
        w.writerow(["1", "ghspop100:000000000001", "10.1", "36.1"])
    poly = box(10.0, 36.0, 10.5, 36.5)
    manifest = {"base_dot_count": 1, "dot_count_100": 1, "dot_count_500": 0, "dot_count_1000": 0}
    with pytest.raises(ValueError, match="missing required column"):
        list(validate_and_stream_rows(csv_p, poly, manifest))


@pytest.mark.asyncio
async def test_ingest_fails_early_on_missing_source_raster_or_boundary(tmp_path):
    """ingest() must fail before DB connection when source_raster or boundary is omitted."""
    from ingest_population_dots import ingest

    csv_p, man_p, rast_p, bnd_p, _ = create_valid_test_bundle(tmp_path, count=10)

    # Missing source_raster
    args1 = argparse.Namespace(
        source=csv_p,
        manifest=man_p,
        source_raster=None,
        boundary=bnd_p,
        database_url="postgresql://mock/test",
        batch_size=25_000,
    )
    with pytest.raises(ValueError, match="source_raster is mandatory"):
        await ingest(args1)

    # Missing boundary
    args2 = argparse.Namespace(
        source=csv_p,
        manifest=man_p,
        source_raster=rast_p,
        boundary=None,
        database_url="postgresql://mock/test",
        batch_size=25_000,
    )
    with pytest.raises(ValueError, match="boundary is mandatory"):
        await ingest(args2)


@pytest.mark.asyncio
async def test_publication_transaction_context_propagates_failure(tmp_path, monkeypatch):
    """Prove live replacement operations run in transaction context and failure propagates out."""
    from unittest.mock import AsyncMock

    from ingest_population_dots import ingest

    csv_p, man_p, rast_p, bnd_p, _ = create_valid_test_bundle(tmp_path, count=10)

    class MockTransaction:
        def __init__(self):
            self.entered = False
            self.exited = False
            self.exception = None

        async def __aenter__(self):
            self.entered = True
            return self

        async def __aexit__(self, exc_type, exc_val, exc_tb):
            self.exited = True
            self.exception = exc_val
            # Returning False propagates the exception so rollback occurs
            return False

    mock_tx = MockTransaction()

    class MockConnection:
        def __init__(self):
            self.executed_queries = []
            self.closed = False

        async def execute(self, query, *args):
            self.executed_queries.append((query.strip(), args))
            if "INSERT INTO stage4.population_dot_publication" in query:
                raise RuntimeError("Simulated failure during metadata insert")

        async def copy_records_to_table(self, table, records):
            pass

        async def fetchval(self, query, *args):
            # return staged count
            return 10

        def transaction(self):
            return mock_tx

        async def close(self):
            self.closed = True

    mock_conn = MockConnection()

    import asyncpg

    monkeypatch.setattr(asyncpg, "connect", AsyncMock(return_value=mock_conn))

    args = argparse.Namespace(
        source=csv_p,
        manifest=man_p,
        source_raster=rast_p,
        boundary=bnd_p,
        database_url="postgresql://mock/test",
        batch_size=25_000,
    )

    with pytest.raises(RuntimeError, match="Simulated failure during metadata insert"):
        await ingest(args)

    assert mock_tx.entered is True
    assert mock_tx.exited is True
    assert isinstance(mock_tx.exception, RuntimeError)
    assert mock_conn.closed is True
