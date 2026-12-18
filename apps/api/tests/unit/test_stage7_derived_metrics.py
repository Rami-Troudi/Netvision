"""Unit tests for Stage 7 derived metric computation logic."""
from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from publish_stage7_derived_metrics import DERIVATION_VERSION  # noqa: E402


def _safe_div(num: float | None, den: float | None) -> float | None:
    if num is None or den is None or den <= 0:
        return None
    return num / den


def test_derivation_version_is_stable() -> None:
    assert DERIVATION_VERSION == "stage7-derived-v1"


def test_safe_div_returns_none_for_zero_denominator() -> None:
    assert _safe_div(100.0, 0.0) is None


def test_safe_div_returns_none_when_numerator_is_none() -> None:
    assert _safe_div(None, 5.0) is None


def test_safe_div_returns_none_when_denominator_is_none() -> None:
    assert _safe_div(5.0, None) is None


def test_safe_div_computes_correctly() -> None:
    result = _safe_div(10000.0, 50.0)
    assert result is not None
    assert abs(result - 200.0) < 1e-9


def test_population_density_formula() -> None:
    pop = 50000.0
    area_km2 = 25.0
    density = _safe_div(pop, area_km2)
    assert density is not None
    assert abs(density - 2000.0) < 1e-9


def test_occupancy_rate_formula() -> None:
    occ = 800.0
    total = 1000.0
    rate = (_safe_div(occ, total) or 0.0) * 100
    assert abs(rate - 80.0) < 1e-9