"""Pure-contract tests for the canonical population H3 publisher."""
from __future__ import annotations

import importlib.util
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
SPEC = importlib.util.spec_from_file_location(
    "publish_population_h3", REPO_ROOT / "scripts/publish_population_h3.py"
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def test_h3_aggregation_preserves_mass_without_cosmetic_thinning() -> None:
    rows = [
        ("a", 10.1815, 36.8005),
        ("b", 10.1816, 36.8006),
        ("c", 10.50, 35.80),
    ]
    aggregated = MODULE.aggregate_rows(rows, base_unit=100, resolution=7)

    assert sum(row[1] for row in aggregated) == 300
    assert sum(row[2] for row in aggregated) == len(rows)
    assert all(row[3].startswith("POLYGON((") and row[3].endswith("))") for row in aggregated)


def test_h3_checksum_is_stable_for_sorted_cells() -> None:
    rows = [
        ("b", 10.50, 35.80),
        ("a", 10.1815, 36.8005),
    ]
    first = MODULE.aggregate_rows(rows, base_unit=100, resolution=7)
    second = MODULE.aggregate_rows(list(reversed(rows)), base_unit=100, resolution=7)
    assert first == second
    assert MODULE.checksum_rows(first) == MODULE.checksum_rows(second)
