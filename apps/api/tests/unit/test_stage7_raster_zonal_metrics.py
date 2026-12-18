from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from publish_stage7_raster_zonal_metrics import (  # noqa: E402
    safe_density,
    status_for,
    summarize_masked,
)


def test_zonal_summary_ignores_masked_and_non_finite_cells() -> None:
    values = np.ma.array([[1.0, 2.0], [np.nan, 100.0]], mask=[[False, False], [False, True]])
    median, p90, count = summarize_masked(values)
    assert median == 1.5
    assert p90 == 1.9
    assert count == 2


def test_effective_density_uses_physical_built_up_denominator() -> None:
    assert safe_density(1_000.0, 2.0) == 500.0
    assert safe_density(1_000.0, 0.0) is None
    assert safe_density(None, 2.0) is None


def test_coverage_status_is_explicit() -> None:
    assert status_for(1.0, 1.0) == ("available", None)
    assert status_for(1.0, 0.5)[0] == "partial"
    assert status_for(None, 1.0)[0] == "unavailable"
