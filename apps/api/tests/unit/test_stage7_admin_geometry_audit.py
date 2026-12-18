from __future__ import annotations

import importlib.util
from pathlib import Path

from shapely.geometry import box

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = REPO_ROOT / "scripts/reconcile_stage7_admin.py"
SPEC = importlib.util.spec_from_file_location("reconcile_stage7_admin", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def test_outside_parent_issue_reports_area_and_fraction() -> None:
    issue = MODULE.outside_parent_issue(
        "TN1101",
        box(0, 0, 2, 1),
        "TN11",
        box(0, 0, 1, 1),
    )

    assert issue == {
        "code": "TN1101",
        "issue": "outside_parent",
        "parent_code": "TN11",
        "outside_area_degrees2": 1.0,
        "outside_area_fraction": 0.5,
    }


def test_outside_parent_issue_respects_configured_edge_tolerance() -> None:
    issue = MODULE.outside_parent_issue(
        "TN1101",
        box(0, 0, 1 + MODULE.PARENTHOOD_TOLERANCE_DEGREES / 2, 1),
        "TN11",
        box(0, 0, 1, 1),
    )

    assert issue is None
