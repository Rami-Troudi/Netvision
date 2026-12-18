"""Smoke tests for the Stage 7 metric quality audit script."""
from __future__ import annotations

import inspect
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from audit_stage7_metric_quality import audit, build_spearman_audit, spearman  # noqa: E402


def test_audit_function_is_importable() -> None:
    """The audit function must be importable without a live DB."""
    sig = inspect.signature(audit)
    assert "db_url" in sig.parameters


def test_spearman_redundancy_audit_is_descriptive() -> None:
    assert spearman([1, 2, 3, 4, 5], [10, 20, 30, 40, 50]) == 1.0
    rows = [
        {"metric_id": metric, "admin_level": "governorate", "admin_code": f"TN{i}", "value": i}
        for metric in ("a", "b") for i in range(1, 7)
    ]
    report = build_spearman_audit(rows)
    assert report["high_redundancy_pairs"][0]["paired_units"] == 6
    assert report["redundancy_groups"] == [{
        "admin_level": "governorate",
        "metric_ids": ["a", "b"],
        "pair_count": 1,
        "max_abs_rho": 1.0,
    }]


def test_quality_audit_expected_count_is_grain_specific() -> None:
    rows = [
        {"metric_id": "a", "admin_level": "governorate", "admin_code": "TN1", "value": 1},
        {"metric_id": "a", "admin_level": "governorate", "admin_code": "TN2", "value": 2},
    ]
    report = build_spearman_audit(rows)
    assert report["matrix"]["governorate"] == {}
