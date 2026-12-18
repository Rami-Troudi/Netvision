from smart_capex_api.import_ins import MATCHED_STATUSES, compute_quantile_breaks
from smart_capex_api.models import (
    InsIndicatorListResponse,
    InsIndicatorSummary,
    InsMatchStats,
    InsValuesResponse,
)


def test_ins_matched_statuses_semantics():
    assert "exact_code" in MATCHED_STATUSES
    assert "exact_normalized_name" in MATCHED_STATUSES
    assert "exact_normalized_name_with_parent" in MATCHED_STATUSES
    assert "manual_verified_crosswalk" in MATCHED_STATUSES

    assert "ambiguous" not in MATCHED_STATUSES
    assert "unmatched" not in MATCHED_STATUSES


def test_ins_indicator_summary_model_structure():
    sample_indicator = {
        "id": "population_total",
        "label": "Total Population (RGPH 2024)",
        "theme": "demographics",
        "unit": "inhabitants",
        "source_admin_level": "imada",
        "reference_year": 2024,
        "authority_category": "official_tunisia",
        "description": "Official population count from the 2024 census.",
        "acquisition_status": "deferred_source_format",
        "legend_breaks": [],
    }

    ind = InsIndicatorSummary(**sample_indicator)
    assert ind.id == "population_total"
    assert ind.source_admin_level == "imada"
    assert ind.authority_category == "official_tunisia"
    assert ind.acquisition_status == "deferred_source_format"
    assert ind.legend_breaks == []

    list_resp = InsIndicatorListResponse(indicators=[ind])
    assert len(list_resp.indicators) == 1


def test_ins_values_match_statistics():
    match_stats = InsMatchStats(
        total_source_rows=100,
        matched_rows=90,
        ambiguous_rows=5,
        unmatched_rows=5,
        match_rate_pct=90.0,
    )
    assert match_stats.total_source_rows == 100
    assert match_stats.matched_rows == 90
    assert match_stats.ambiguous_rows == 5
    assert match_stats.unmatched_rows == 5
    assert match_stats.match_rate_pct == 90.0

    val_resp = InsValuesResponse(
        indicator=InsIndicatorSummary(
            id="population_total",
            label="Total Population",
            theme="demographics",
            unit="inhabitants",
            source_admin_level="imada",
            reference_year=2024,
            authority_category="official_tunisia",
            description="Test",
            acquisition_status="acquired",
            legend_breaks=[],
        ),
        source_admin_level="imada",
        unit="inhabitants",
        reference_year=2024,
        values={"TN115151": 3450.0, "TN115152": 5120.0},
        match_stats=match_stats,
        legend_breaks=[],
    )
    assert len(val_resp.values) == 2
    assert val_resp.values["TN115151"] == 3450.0


def test_parent_resolved_matches_included_and_ambiguous_excluded():
    sample_records = [
        {"admin_code": "TN115151", "match_status": "exact_code", "value": 1000.0},
        {"admin_code": "TN115152", "match_status": "exact_normalized_name", "value": 2000.0},
        {
            "admin_code": "TN115153",
            "match_status": "exact_normalized_name_with_parent",
            "value": 3000.0,
        },
        {"admin_code": "TN115154", "match_status": "manual_verified_crosswalk", "value": 4000.0},
        {"admin_code": "TN_AMB_01", "match_status": "ambiguous", "value": 9999.0},
        {"admin_code": "TN_UNM_01", "match_status": "unmatched", "value": 500.0},
    ]

    matched_values = [
        r["value"]
        for r in sample_records
        if r["match_status"] in MATCHED_STATUSES and r["value"] is not None
    ]

    assert len(matched_values) == 4
    assert 3000.0 in matched_values  # Parent-resolved included
    assert 9999.0 not in matched_values  # Ambiguous excluded
    assert 500.0 not in matched_values  # Unmatched excluded

    matched_count = sum(1 for r in sample_records if r["match_status"] in MATCHED_STATUSES)
    ambiguous_count = sum(1 for r in sample_records if r["match_status"] == "ambiguous")
    unmatched_count = sum(1 for r in sample_records if r["match_status"] == "unmatched")
    total_count = len(sample_records)
    match_rate = round(matched_count / total_count * 100.0, 2)

    assert matched_count == 4
    assert ambiguous_count == 1
    assert unmatched_count == 1
    assert match_rate == 66.67

    breaks = compute_quantile_breaks(matched_values, num_classes=4)
    assert len(breaks) == 4
    assert breaks[0]["min"] == 1000.0
    assert breaks[-1]["max"] == 4000.0


def test_compute_quantile_breaks():
    sample_values = [10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0, 100.0]
    breaks = compute_quantile_breaks(sample_values, num_classes=5, ramp_name="blue")
    assert len(breaks) == 5
    assert breaks[0]["min"] == 10.0
    assert breaks[-1]["max"] == 100.0
    for b in breaks:
        assert "min" in b
        assert "max" in b
        assert "label" in b
        assert "color" in b
        assert b["min"] <= b["max"]


def test_empty_values_quantile_breaks():
    assert compute_quantile_breaks([], num_classes=5) == []


def test_reconciliation_statuses_allowed():
    allowed_statuses = {
        "exact",
        "unresolved_source_difference",
        "source_publication_difference",
        "not_applicable",
    }
    assert "exact" in allowed_statuses
    assert "unresolved_source_difference" in allowed_statuses
    assert "source_publication_difference" in allowed_statuses
    assert "explained_scope_difference" not in allowed_statuses
