from __future__ import annotations

import sys
from datetime import datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO_ROOT / "scripts"))
sys.path.insert(0, str(REPO_ROOT / "apps" / "api"))

from publish_stage7_morphology_metrics import metric_rows  # noqa: E402

from smart_capex_api.morphology import (  # noqa: E402
    summarize_buildings,
    summarize_roads,
)


def test_missing_and_partial_coverage_have_explicit_status_and_nulls() -> None:
    unavailable = metric_rows(
        "TN-X", "governorate", None, 0.0, None, 100.0, datetime.now()
    )
    assert all(row[5] is None and row[7] == "unavailable" and row[12] == 0.0 for row in unavailable)
    partial = metric_rows(
        "TN-X",
        "governorate",
        {
            "building_count": 2,
            "building_density_per_km2": 4,
            "footprint_area_m2": 1000,
            "gsi": 0.002,
            "footprint_median_m2": 500,
            "footprint_iqr_m2": 100,
            "height_known_count": 0,
            "height_coverage_pct": None,
            "height_median_m": None,
            "height_p90_m": None,
            "height_iqr_m": None,
            "weighted_verticality_m": None,
            "built_volume_m3": None,
            "built_volume_intensity_m3_per_m2": None,
        },
        0.5,
        0.2,
        100.0,
        datetime.now(),
    )
    footprint_rows = [row for row in partial if row[0] not in {
        "height_known_count", "building_height_coverage_pct", "building_height_median_m",
        "building_height_p90_m", "building_height_iqr_m", "building_weighted_verticality_m",
        "built_volume_m3", "built_volume_intensity",
    }]
    height_rows = [row for row in partial if row[0] in {
        "height_known_count", "building_height_coverage_pct", "building_height_median_m",
        "building_height_p90_m", "building_height_iqr_m", "building_weighted_verticality_m",
        "built_volume_m3", "built_volume_intensity",
    }]
    assert all(
        row[7] == "partial" and row[12] == 0.5
        for row in footprint_rows
        if row[5] is not None
    )
    assert all(row[7] == "partial" and row[12] == 0.2 for row in height_rows if row[5] is not None)
    assert partial[0][13] == "Calcul limité à la zone couverte par la source GBA disponible."


def test_built_volume_is_published_with_height_coverage_semantics() -> None:
    rows = metric_rows(
        "TN-X",
        "governorate",
        {
            "building_count": 2,
            "building_density_per_km2": 4.0,
            "footprint_area_m2": 1_000.0,
            "gsi": 0.002,
            "footprint_median_m2": 500.0,
            "footprint_iqr_m2": 100.0,
            "height_known_count": 1,
            "height_coverage_pct": 50.0,
            "height_median_m": 8.0,
            "height_p90_m": 8.0,
            "height_iqr_m": 0.0,
            "weighted_verticality_m": 8.0,
            "built_volume_m3": 8_000.0,
            "built_volume_intensity_m3_per_m2": 0.0008,
        },
        0.5,
        0.2,
        100.0,
        datetime.now(),
    )
    volume = next(row for row in rows if row[0] == "built_volume_m3")
    assert volume[5] == 8_000.0
    assert volume[6] == "m³"
    assert volume[7] == "partial"
    assert volume[12] == 0.2


def test_clipped_area_drives_gsi_but_full_footprint_drives_distribution() -> None:
    result = summarize_buildings([
        {"footprint_area_m2": 100.0, "clipped_footprint_area_m2": 25.0, "height_m": 8.0},
        {"footprint_area_m2": 400.0, "clipped_footprint_area_m2": 400.0, "height_m": None},
    ], 1.0)
    assert result["footprint_area_m2"] == 425.0
    assert result["gsi"] == 0.000425
    assert result["footprint_median_m2"] == 250.0


def test_height_missing_keeps_verticality_and_volume_null() -> None:
    result = summarize_buildings([{"footprint_area_m2": 100.0, "height_m": None}], 1.0)
    assert result["weighted_verticality_m"] is None
    assert result["built_volume_intensity_m3_per_m2"] is None


def test_assignment_and_intersection_paths_keep_crossing_buildings_counted_once() -> None:
    crossing = {"footprint_area_m2": 100.0, "height_m": 8.0}
    assigned_unit = summarize_buildings(
        [crossing],
        1.0,
        assigned_buildings=[crossing],
        area_contributions=[{**crossing, "clipped_footprint_area_m2": 70.0}],
        footprint_coverage_ratio=0.5,
        height_coverage_ratio=0.2,
        height_area_km2=0.2,
    )
    unassigned_unit = summarize_buildings(
        [],
        1.0,
        assigned_buildings=[],
        area_contributions=[{**crossing, "clipped_footprint_area_m2": 30.0}],
        footprint_coverage_ratio=0.5,
        height_coverage_ratio=0.2,
        height_area_km2=0.2,
    )
    assert assigned_unit["building_count"] == 1
    assert unassigned_unit["building_count"] == 0
    assert assigned_unit["footprint_area_m2"] == 70.0
    assert unassigned_unit["footprint_area_m2"] == 30.0
    assert assigned_unit["observed_height_building_ratio"] == 1.0
    assert assigned_unit["height_spatial_coverage_ratio"] == 0.2


def test_road_shares_use_only_canonical_motorized_classes() -> None:
    result = summarize_roads([
        {"length_m": 1000.0, "generalized_class": "MAJOR"},
        {"length_m": 2000.0, "generalized_class": "SECONDARY"},
        {"length_m": 7000.0, "generalized_class": "LOCAL"},
        {"length_m": 9000.0, "generalized_class": "SERVICE_TRACK"},
        {"length_m": 1000.0, "generalized_class": "NON_MOTOR"},
    ])
    shares = result["road_class_shares_pct"]
    assert round(sum(value for value in shares.values() if value is not None), 6) == 100.0
    assert result["coverage_ratio"] is None
