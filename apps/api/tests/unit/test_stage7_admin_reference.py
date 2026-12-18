from __future__ import annotations

import csv
import json
from pathlib import Path

import pytest
from shapely.geometry import shape

REPO_ROOT = Path(__file__).resolve().parents[4]
ADMIN_DIR = REPO_ROOT / "external/phase7/admin"
REVISION = "stage7-admin-rgph2024-reconciled-v1"


def _current_rows() -> list[dict[str, str]]:
    path = ADMIN_DIR / "current_hierarchy.csv"
    if not path.exists():
        pytest.skip("local Stage 7 administrative acquisition is not present")
    with path.open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def test_acquired_current_reference_matches_its_manifest() -> None:
    manifest_path = ADMIN_DIR / "source_manifest.json"
    if not manifest_path.exists():
        pytest.skip("local Stage 7 administrative acquisition is not present")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert manifest["revision"] == REVISION
    assert manifest["observed_counts"]["ins_current"] == {
        "governorate": 24,
        "delegation": 279,
        "imada": 2082,
    }
    assert manifest["observed_counts"]["ministry_dgar"] == {
        "governorate": 24,
        "delegation": 274,
        "imada": 2084,
    }


def test_current_reference_has_unique_codes_and_complete_parent_chains() -> None:
    rows = _current_rows()
    assert len(rows) == 24 + 279 + 2082
    by_code = {row["code"]: row for row in rows}
    assert len(by_code) == len(rows)
    assert all(row["revision"] == REVISION and row["is_current"] == "True" for row in rows)

    expected_counts = {"governorate": 24, "delegation": 279, "imada": 2082}
    for level, expected in expected_counts.items():
        assert sum(row["level"] == level for row in rows) == expected
    for row in rows:
        parent = row["parent_code"]
        if row["level"] == "governorate":
            assert not parent
        elif row["level"] == "delegation":
            assert by_code[parent]["level"] == "governorate"
        else:
            assert by_code[parent]["level"] == "delegation"


def test_admin_republisher_invalidates_only_stale_metric_revisions() -> None:
    publisher = (REPO_ROOT / "scripts/publish_stage7_admin.py").read_text(encoding="utf-8")
    assert "DELETE FROM stage4.stage7_metric_public WHERE admin_revision <> $1" in publisher
    assert 'DELETE FROM stage4.stage7_metric_public")' not in publisher


def test_admin_republication_preserves_stable_code_rows() -> None:
    publisher = (REPO_ROOT / "scripts/publish_stage7_admin.py").read_text(encoding="utf-8")
    assert "DELETE FROM stage2.admin_unit WHERE code <> ALL($1::text[])" in publisher
    assert "ON CONFLICT (code) DO UPDATE SET" in publisher
    assert 'DELETE FROM stage2.admin_unit")' not in publisher


def test_reconciled_parent_boundaries_are_not_clipped_by_ins_child_union() -> None:
    baseline_path = REPO_ROOT / "data/stage2/provisional/governorates.geojson"
    current_path = ADMIN_DIR / "current_hierarchy.geojson"
    if not baseline_path.exists() or not current_path.exists():
        pytest.skip("local Stage 7 administrative acquisition is not present")

    baseline = json.loads(baseline_path.read_text(encoding="utf-8"))
    current = json.loads(current_path.read_text(encoding="utf-8"))
    baseline_by_code = {
        feature["properties"]["adm2_pcode"]: shape(feature["geometry"])
        for feature in baseline["features"]
    }
    current_by_code = {
        feature["properties"]["code"]: shape(feature["geometry"])
        for feature in current["features"]
        if feature["properties"]["level"] == "governorate"
    }

    assert set(current_by_code) == set(baseline_by_code)
    # The source parent geometry is authoritative. In particular, the old
    # implementation clipped Tataouine when the current INS children did not
    # cover the legacy cartographic partition exactly.
    for code, baseline_geometry in baseline_by_code.items():
        assert current_by_code[code].symmetric_difference(baseline_geometry).area < 1e-9
