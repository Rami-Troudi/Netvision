from smart_capex_api.main import _metric_level_status


def test_metric_catalog_keeps_a_partially_covered_grain_selectable() -> None:
    assert _metric_level_status(
        expected_units=10, non_null_units=10, available_units=0
    ) == "partial"


def test_metric_catalog_marks_an_empty_grain_unavailable() -> None:
    assert _metric_level_status(
        expected_units=10, non_null_units=0, available_units=0
    ) == "unavailable"


def test_metric_catalog_marks_full_coverage_available() -> None:
    assert _metric_level_status(
        expected_units=10, non_null_units=10, available_units=10
    ) == "available"
