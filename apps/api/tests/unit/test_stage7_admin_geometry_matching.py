from __future__ import annotations

import importlib.util
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = REPO_ROOT / "scripts/reconcile_stage7_admin.py"
SPEC = importlib.util.spec_from_file_location("reconcile_stage7_admin", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def _unit(
    *,
    code: str,
    name: str,
    parent_code: str | None,
    level: str = "imada",
) -> dict[str, str | None]:
    return {
        "code": code,
        "numeric_code": code.removeprefix("TN"),
        "name_fr": name,
        "parent_code": parent_code,
        "level": level,
    }


def test_same_name_geometry_is_not_reused_across_known_parent_change() -> None:
    current = _unit(code="TN335854", name="Ghedabna", parent_code="TN3358")
    previous = _unit(code="TN336156", name="Ghedabna", parent_code="TN3361")

    result = MODULE.find_geometry_match(
        current,
        {previous["code"]: previous},
        {"imada": [previous]},
        {"TN3358": "TN3358"},
    )

    assert result[0] is None
    assert result[1] == "parent_mismatch"
    assert "TN336156" in (result[2] or "")
    assert "TN3361" in (result[2] or "")


def test_stable_code_does_not_override_a_known_parent_change() -> None:
    current = _unit(code="TN335854", name="Ghedabna", parent_code="TN3358")
    previous = _unit(code="TN335854", name="Ghedabna", parent_code="TN3361")

    result = MODULE.find_geometry_match(
        current,
        {previous["code"]: previous},
        {"imada": [previous]},
        {"TN3358": "TN3358"},
    )

    assert result[0] is None
    assert result[1] == "parent_mismatch"


def test_same_name_geometry_is_reused_when_legacy_parent_matches() -> None:
    current = _unit(code="TN335854", name="Ghedabna", parent_code="TN3361")
    previous = _unit(code="TN336156", name="Ghedabna", parent_code="TN3361")

    result = MODULE.find_geometry_match(
        current,
        {previous["code"]: previous},
        {"imada": [previous]},
        {"TN3361": "TN3361"},
    )

    assert result == ("TN336156", "normalized_name_with_parent", None)


def test_unique_child_geometry_can_match_under_a_new_parent() -> None:
    current = _unit(code="TN336251", name="Rejiche", parent_code="TN3362")
    previous = _unit(code="TN335154", name="Rejiche", parent_code="TN3351")

    result = MODULE.find_geometry_match(
        current,
        {previous["code"]: previous},
        {"imada": [previous]},
        {"TN33": "TN33"},
    )

    assert result == ("TN335154", "normalized_name_without_legacy_parent", None)


def test_unreconciled_existing_parent_cannot_be_treated_as_new() -> None:
    current = _unit(code="TN336251", name="Rejiche", parent_code="TN3358")
    previous = _unit(code="TN335154", name="Rejiche", parent_code="TN3351")
    previous_parent = _unit(
        code="TN3358", name="Chebba", parent_code="TN33", level="delegation"
    )

    result = MODULE.find_geometry_match(
        current,
        {previous["code"]: previous, previous_parent["code"]: previous_parent},
        {"imada": [previous]},
        {},
    )

    assert result[0] is None
    assert result[1] == "parent_mismatch"
