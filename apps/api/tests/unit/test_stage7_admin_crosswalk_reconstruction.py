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


def _unit(code: str, parent_code: str | None, level: str) -> dict[str, str | None]:
    return {"code": code, "parent_code": parent_code, "level": level}


def _crosswalk() -> dict[str, str]:
    return {
        "current_code": "TN2362",
        "governorate_code": "TN23",
        "reconstruction_method": MODULE.CROSSWALK_UNION_METHOD,
        "status": "NEW_RECONSTRUCTED_DELEGATION",
        "legal_decree_source": "Reviewed Tunisian government decree",
    }


def test_reconstructs_only_complete_authorized_constituent_union() -> None:
    delegation = _unit("TN2362", "TN23", "delegation")
    imadas = [
        _unit("TN236251", "TN2362", "imada"),
        _unit("TN236252", "TN2362", "imada"),
    ]
    geometries = {
        "TN23": box(0, 0, 3, 2),
        "TN236251": box(0, 0, 1, 1),
        "TN236252": box(1, 0, 2, 1),
    }

    geometry, child_codes, error = MODULE.reconstruct_crosswalk_delegation(
        delegation, _crosswalk(), imadas, geometries
    )

    assert error is None
    assert geometry is not None and geometry.is_valid
    assert child_codes == ["TN236251", "TN236252"]
    assert geometry.area == 2
    assert geometries["TN23"].covers(geometry)


def test_does_not_reconstruct_without_exact_crosswalk_authority() -> None:
    entry = _crosswalk()
    entry["reconstruction_method"] = "fuzzy_name_match"

    geometry, _, error = MODULE.reconstruct_crosswalk_delegation(
        _unit("TN2362", "TN23", "delegation"),
        entry,
        [_unit("TN236251", "TN2362", "imada")],
        {"TN23": box(0, 0, 3, 2), "TN236251": box(0, 0, 1, 1)},
    )

    assert geometry is None
    assert error == "crosswalk does not authorize constituent-sector union"


def test_fails_closed_when_a_child_geometry_is_missing() -> None:
    geometry, child_codes, error = MODULE.reconstruct_crosswalk_delegation(
        _unit("TN2362", "TN23", "delegation"),
        _crosswalk(),
        [
            _unit("TN236251", "TN2362", "imada"),
            _unit("TN236252", "TN2362", "imada"),
        ],
        {"TN23": box(0, 0, 3, 2), "TN236251": box(0, 0, 1, 1)},
    )

    assert geometry is None
    assert child_codes == ["TN236251", "TN236252"]
    assert "TN236252" in (error or "")


def test_preserves_complete_union_when_provisional_governorate_does_not_cover_it() -> None:
    geometry, child_codes, error = MODULE.reconstruct_crosswalk_delegation(
        _unit("TN2362", "TN23", "delegation"),
        _crosswalk(),
        [_unit("TN236251", "TN2362", "imada")],
        {"TN23": box(0, 0, 1, 1), "TN236251": box(0.5, 0.5, 1.5, 1.5)},
    )

    assert error is None
    assert geometry is not None
    assert geometry.equals(box(0.5, 0.5, 1.5, 1.5))
    assert child_codes == ["TN236251"]


def test_rejects_crosswalk_parent_conflict() -> None:
    entry = _crosswalk()
    entry["governorate_code"] = "TN24"

    geometry, _, error = MODULE.reconstruct_crosswalk_delegation(
        _unit("TN2362", "TN23", "delegation"),
        entry,
        [_unit("TN236251", "TN2362", "imada")],
        {"TN23": box(0, 0, 3, 2), "TN236251": box(0, 0, 1, 1)},
    )

    assert geometry is None
    assert error == "crosswalk governorate does not match the current delegation parent"


def test_subtracts_reassigned_sectors_from_surviving_legacy_parent() -> None:
    parent = box(0, 0, 3, 2)
    reassigned = box(1, 0, 2, 2)

    remainder, removed_area, error = MODULE.subtract_reassigned_sectors(parent, [reassigned])

    assert error is None
    assert remainder is not None and remainder.is_valid
    assert removed_area == 2
    assert remainder.intersection(reassigned).area == 0
    assert remainder.area + removed_area == parent.area


def test_rejects_reassignment_that_erases_surviving_parent() -> None:
    parent = box(0, 0, 1, 1)

    remainder, removed_area, error = MODULE.subtract_reassigned_sectors(parent, [parent])

    assert remainder is None
    assert removed_area == 1
    assert error == "reassignment removes the entire surviving legacy parent polygon"


def test_subtracts_reconstructed_crosswalk_geometry_from_overlapping_legacy_sibling_only() -> None:
    delegations = {
        "TN5158": _unit("TN5158", "TN51", "delegation"),
        "TN5161": _unit("TN5161", "TN51", "delegation"),
        "TN5159": _unit("TN5159", "TN51", "delegation"),
        "TN4251": _unit("TN4251", "TN42", "delegation"),
    }
    geometries = {
        "TN5158": box(0, 0, 2, 1),
        "TN5161": box(1, 0, 3, 1),
        "TN5159": box(0, 1, 1, 2),
        "TN4251": box(1, 0, 2, 1),
    }

    adjusted, adjustments, errors = MODULE.subtract_crosswalk_sibling_overlaps(
        delegations,
        geometries,
        {"TN5161"},
    )

    assert errors == []
    assert set(adjusted) == {"TN5158"}
    assert adjusted["TN5158"].equals(box(0, 0, 1, 1))
    assert adjusted["TN5158"].intersection(geometries["TN5161"]).area == 0
    assert geometries["TN5161"].equals(box(1, 0, 3, 1))
    assert len(adjustments) == 1
    assert adjustments[0]["reconstructed_current_codes"] == ["TN5161"]
    assert adjustments[0]["removed_area_degrees2"] == 1


def test_fails_closed_when_sibling_overlap_would_remove_legacy_unit() -> None:
    delegations = {
        "TN5158": _unit("TN5158", "TN51", "delegation"),
        "TN5161": _unit("TN5161", "TN51", "delegation"),
    }
    geometry = box(0, 0, 1, 1)

    adjusted, adjustments, errors = MODULE.subtract_crosswalk_sibling_overlaps(
        delegations,
        {"TN5158": geometry, "TN5161": geometry},
        {"TN5161"},
    )

    assert adjusted == {}
    assert adjustments == []
    assert errors == [
        "TN5158: cannot exclude overlapping crosswalk geometry: reassignment removes "
        "the entire surviving legacy parent polygon"
    ]
