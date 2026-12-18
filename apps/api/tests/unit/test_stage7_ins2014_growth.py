from __future__ import annotations

import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from publish_stage7_ins2014_growth import (  # noqa: E402
    AMBIGUOUS,
    EXACT_STABLE_CODE,
    SPATIAL_MERGE,
    SPATIAL_ONE_TO_ONE,
    SPATIAL_SPLIT,
    UNAVAILABLE,
    classify_crosswalk,
    growth_metrics,
    normalized_name,
)


def test_official_hierarchy_names_are_normalized_without_losing_identity() -> None:
    assert normalized_name("Gouvernorat de L’Ariana") == "ariana"
    assert normalized_name("Délégation de Sidi Bou Saïd") == "sidi bou said"
    assert normalized_name("Bab El Bhar") == normalized_name("Bab Bhar")


def test_population_growth_metrics_use_the_full_ten_year_interval() -> None:
    metrics = growth_metrics(100.0, 121.0)
    assert metrics["population_change_2014_2024"] == 21.0
    assert metrics["population_growth_pct_2014_2024"] == pytest.approx(21.0)
    assert round(metrics["population_cagr_pct_2014_2024"], 6) == 1.924488


def test_growth_is_null_when_the_official_baseline_is_not_defensible() -> None:
    assert all(value is None for value in growth_metrics(None, 100.0).values())
    assert all(value is None for value in growth_metrics(0.0, 100.0).values())


def test_crosswalk_classification_requires_one_to_one_geometry() -> None:
    assert classify_crosswalk(
        ["TN-1"], {"TN-1": ["TN-1"]}, {"TN-1": ["TN-1"]}
    ) == (EXACT_STABLE_CODE, "TN-1")
    assert classify_crosswalk(
        ["TN-1"], {"TN-1": ["TN-2"]}, {"TN-2": ["TN-1"]}
    ) == (SPATIAL_ONE_TO_ONE, "TN-2")
    assert classify_crosswalk(
        ["TN-1"],
        {"TN-1": ["TN-2", "TN-3"]},
        {"TN-2": ["TN-1"], "TN-3": ["TN-1"]},
    ) == (SPATIAL_SPLIT, None)
    assert classify_crosswalk(
        ["TN-1"],
        {"TN-1": ["TN-2"], "TN-4": ["TN-2"]},
        {"TN-2": ["TN-1", "TN-4"]},
    ) == (SPATIAL_MERGE, None)
    assert classify_crosswalk(["TN-1", "TN-2"], {}, {}) == (AMBIGUOUS, None)
    assert classify_crosswalk(["TN-1"], {}, {}) == (UNAVAILABLE, None)
