from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

import pytest
from openpyxl import Workbook

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = REPO_ROOT / "scripts/reconcile_stage7_admin.py"
SPEC = importlib.util.spec_from_file_location("reconcile_stage7_admin", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def _feature(code: object) -> dict[str, object]:
    return {
        "type": "Feature",
        "properties": {
            "adm2_pcode": code,
            "adm2_name": "Tunis",
            "adm2_name1": "تونس",
        },
        "geometry": {
            "type": "Polygon",
            "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
        },
    }


def _write_layers(root: Path, features: list[dict[str, object]]) -> None:
    for filename, layer in (
        ("governorates.geojson", features),
        ("delegations.geojson", []),
        ("imadas.geojson", []),
    ):
        (root / filename).write_text(
            json.dumps({"type": "FeatureCollection", "features": layer}),
            encoding="utf-8",
        )


def test_old_geometry_loader_rejects_duplicate_codes(tmp_path: Path) -> None:
    _write_layers(tmp_path, [_feature("TN11"), _feature("TN11")])
    with pytest.raises(ValueError, match="duplicate legacy administrative geometry code"):
        MODULE.load_old_geometry(tmp_path)


@pytest.mark.parametrize("code", [None, "", "TN1", "11", 11, "TN1A"])
def test_old_geometry_loader_rejects_malformed_codes(tmp_path: Path, code: object) -> None:
    _write_layers(tmp_path, [_feature(code)])
    with pytest.raises(ValueError, match="invalid legacy governorate geometry code"):
        MODULE.load_old_geometry(tmp_path)


def _row(
    *,
    governorate: str = "11",
    delegation: str = "1101",
    imada: str = "110101",
    imada_name: str = "Carthage",
) -> list[object]:
    row: list[object] = [None] * 12
    row[3:12] = [
        governorate, "Tunis", "تونس", delegation, "Carthage", "قرطاج",
        imada, imada_name, "قرطاج",
    ]
    return row


def _write_workbook(path: Path, rows: list[list[object]]) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Population"
    sheet.append([f"column_{index}" for index in range(12)])
    for row in rows:
        sheet.append(row)
    workbook.save(path)


def test_ins_hierarchy_deduplicates_consistent_rows(tmp_path: Path) -> None:
    path = tmp_path / "population.xlsx"
    row = _row()
    _write_workbook(path, [row, row.copy()])

    hierarchy = MODULE.load_ins_hierarchy(path)

    assert tuple(map(len, (hierarchy[level] for level in MODULE.LEVELS))) == (1, 1, 1)
    assert hierarchy["imada"]["TN110101"]["parent_code"] == "TN1101"


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"governorate": "1"}, "invalid INS hierarchy code for governorate: TN1"),
        (
            {"governorate": "11", "delegation": "1201"},
            "INS delegation TN1201 does not belong to governorate TN11",
        ),
        (
            {"delegation": "1101", "imada": "110201"},
            "INS imada TN110201 does not belong to delegation TN1101",
        ),
    ],
)
def test_ins_hierarchy_rejects_invalid_or_mismatched_codes(
    tmp_path: Path,
    overrides: dict[str, str],
    message: str,
) -> None:
    path = tmp_path / "population.xlsx"
    _write_workbook(path, [_row(**overrides)])
    with pytest.raises(ValueError, match=re.escape(message)):
        MODULE.load_ins_hierarchy(path)


def test_ins_hierarchy_rejects_partially_missing_codes(tmp_path: Path) -> None:
    path = tmp_path / "population.xlsx"
    row = _row()
    row[6] = None
    _write_workbook(path, [row])
    with pytest.raises(ValueError, match="incomplete INS hierarchy codes at workbook row 2"):
        MODULE.load_ins_hierarchy(path)


def test_ins_hierarchy_rejects_conflicting_identity_for_repeated_code(
    tmp_path: Path,
) -> None:
    path = tmp_path / "population.xlsx"
    _write_workbook(path, [_row(), _row(imada_name="Renamed imada")])
    with pytest.raises(
        ValueError,
        match="conflicting INS hierarchy identity for imada TN110101",
    ):
        MODULE.load_ins_hierarchy(path)


def test_acquired_ins_hierarchy_has_expected_counts_when_available() -> None:
    path = REPO_ROOT / "external/phase7/admin/ins/Population_Secteur_Age_Sexe_Dynamique.xlsx"
    if not path.is_file():
        pytest.skip("acquired INS workbook is not present in this checkout")

    hierarchy = MODULE.load_ins_hierarchy(path)

    assert {level: len(units) for level, units in hierarchy.items()} == {
        "governorate": 24,
        "delegation": 279,
        "imada": 2082,
    }
