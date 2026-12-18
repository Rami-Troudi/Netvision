from __future__ import annotations

import importlib.util
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = REPO_ROOT / "scripts/publish_stage7_road_metrics.py"
SPEC = importlib.util.spec_from_file_location("publish_stage7_road_metrics", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def test_zero_road_measure_is_available_when_geometry_exists() -> None:
    assert MODULE.geometry_scoped_metric(0.0, geometry_available=True) == (
        0.0,
        "available",
    )


def test_road_measure_is_unavailable_without_administrative_geometry() -> None:
    assert MODULE.geometry_scoped_metric(0.0, geometry_available=False) == (
        None,
        "unavailable",
    )
