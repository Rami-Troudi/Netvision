"""Unit tests for INS housing import logic and column mappings."""
from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from import_ins_housing import (  # noqa: E402
    COLUMN_MAPPINGS,
    HOUSING_TYPE_CATEGORIES,
    WORKBOOK_SCHEMAS,
    dominant_housing_type,
    normalize_declared_percentage,
    normalize_header,
)


def test_normalize_header() -> None:
    assert normalize_header("  Logements   Vacants  ") == "logements vacants"
    assert normalize_header("STEG") == "steg"
    assert normalize_header("une piéce") == "une piéce"


def test_column_mappings_completeness() -> None:
    # 29 indicators mapped across 6 housing dimensions
    assert len(COLUMN_MAPPINGS) == 29

    indicator_ids = set()
    for _raw_name, (ind_id, label, desc) in COLUMN_MAPPINGS.items():
        assert ind_id.startswith("dwelling_")
        assert ind_id.endswith("_pct")
        assert len(label) > 0
        assert len(desc) > 0
        indicator_ids.add(ind_id)

    assert len(indicator_ids) == 29


def test_key_housing_indicators_present() -> None:
    indicator_ids = {v[0] for v in COLUMN_MAPPINGS.values()}
    # Types
    assert "dwelling_type_villa_pct" in indicator_ids
    assert "dwelling_type_appartement_pct" in indicator_ids
    assert "dwelling_type_dar_arbi_pct" in indicator_ids
    # Connections
    assert "dwelling_conn_steg_pct" in indicator_ids
    assert "dwelling_conn_sonede_pct" in indicator_ids
    assert "dwelling_conn_gas_pct" in indicator_ids
    # Surface & rooms
    assert "dwelling_area_lt_50m2_pct" in indicator_ids
    assert "dwelling_rooms_1_pct" in indicator_ids
    # Occupancy & construction
    assert "dwelling_occ_occupied_pct" in indicator_ids
    assert "dwelling_const_2015_2024_pct" in indicator_ids


def test_production_percentage_scale_is_explicit_and_preserves_small_percentages() -> None:
    assert len(WORKBOOK_SCHEMAS) == 6
    assert all(schema["value_scale"] == "percent_0_100" for schema in WORKBOOK_SCHEMAS.values())
    assert normalize_declared_percentage(0.4, "percent_0_100") == 0.4
    assert normalize_declared_percentage(17.0, "percent_0_100") == 17.0
    assert normalize_declared_percentage(62.0, "percent_0_100") == 62.0
    assert normalize_declared_percentage(0.62, "fraction_0_1") == 62.0


def test_declared_percentage_scale_rejects_out_of_contract_values() -> None:
    try:
        normalize_declared_percentage(1.01, "fraction_0_1")
    except ValueError as error:
        assert "declared fraction_0_1 scale" in str(error)
    else:
        raise AssertionError("fraction values above one must be rejected")


def test_dominant_housing_type_is_categorical_and_tie_break_is_governed() -> None:
    result = dominant_housing_type({
        "dwelling_type_villa_pct": 42.0,
        "dwelling_type_jumele_pct": 42.0,
        "dwelling_type_appartement_pct": 10.0,
    })
    assert result is not None
    assert result["category_code"] == HOUSING_TYPE_CATEGORIES[0][2]
    assert result["category_label"] == "Villa / étage de villa"
    assert result["distribution"] == {
        "Villa / étage de villa": 42.0,
        "Logement jumelé": 42.0,
        "Appartement": 10.0,
    }


def test_dominant_housing_type_ignores_missing_categories() -> None:
    result = dominant_housing_type({
        "dwelling_type_villa_pct": None,
        "dwelling_type_appartement_pct": 63.5,
    })
    assert result == {
        "indicator_id": "dwelling_type_appartement_pct",
        "category_label": "Appartement",
        "category_code": 3,
        "share_pct": 63.5,
        "distribution": {"Appartement": 63.5},
    }
