from smart_capex_api.morphology import (
    classify_zone,
    safe_ratio,
    summarize_buildings,
    summarize_roads,
)


def test_safe_ratio_preserves_missingness_instead_of_turning_it_into_zero() -> None:
    assert safe_ratio(None, 10.0) is None
    assert safe_ratio(10.0, None) is None
    assert safe_ratio(10.0, 0.0) is None
    assert safe_ratio(10.0, 2.0) == 5.0


def test_morphology_is_descriptive_and_preserves_unknown_heights() -> None:
    result = summarize_buildings(
        [
            {"footprint_area_m2": 100.0, "height_m": 6.0},
            {"footprint_area_m2": 50.0, "height_m": None},
        ],
        area_km2=1.0,
    )
    assert result["building_count"] == 2
    assert result["height_known_count"] == 1
    assert result["height_unknown_count"] == 1
    assert result["gsi"] == 0.00015
    assert result["weighted_verticality_m"] == 6.0
    assert result["height_coverage_pct"] == 50.0
    assert result["built_volume_intensity_m3_per_km2"] == 600.0
    assert classify_zone(result) == "unknown"


def test_road_metrics_keep_class_breakdown_without_suitability_claims() -> None:
    result = summarize_roads(
        [
            {"length_m": 1000.0, "generalized_class": "MAJOR"},
            {"length_m": 500.0, "generalized_class": "LOCAL"},
        ]
    )
    assert result["road_length_km"] == 1.5
    assert result["road_class_counts"] == {"LOCAL": 1, "MAJOR": 1}
    enriched = summarize_roads(
        [
            {"length_m": 1000.0, "generalized_class": "MAJOR"},
            {"length_m": 500.0, "generalized_class": "NON_MOTOR"},
        ],
        area_km2=2.0,
        households=300.0,
        intersection_count=20,
    )
    assert enriched["motorized_road_length_per_km2"] == 0.5
    assert enriched["intersection_density_per_km2"] == 10.0
    assert enriched["residential_street_intensity_households_per_road_km"] == 300.0
    assert "suitability" not in result
