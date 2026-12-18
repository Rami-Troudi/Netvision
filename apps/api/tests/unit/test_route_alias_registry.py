import hashlib
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "scripts"))
from route_alias_registry import load_route_alias_registry, normalize_route_ref  # noqa: E402


def registry(tmp_path: Path, rows: str):
    path = tmp_path / "aliases.csv"
    path.write_text(
        "raw_system,raw_ref,canonical_system,canonical_ref,authority,evidence_source,confidence\n"
        + rows
    )
    return load_route_alias_registry(path, hashlib.sha256(path.read_bytes()).hexdigest())


def test_configuration_controls_production_canonicalization(tmp_path):
    first = registry(tmp_path, "GP,GP*,RN,RN*,fixture,fixture,high\n")
    second = registry(tmp_path, "GP,GP*,TEST,TEST*,fixture,fixture,high\n")
    assert normalize_route_ref("GP 12", first) == "RN12"
    assert normalize_route_ref("GP 12", second) == "TEST12"
    assert normalize_route_ref("MC12", first) is None
    from ingest_phase3_roads import extract_names_and_routes

    row = {"names": {}, "routes": [{"ref": "GP 12"}]}
    assert extract_names_and_routes(row, alias_registry=second)["route_keys"] == ["TEST12"]


@pytest.mark.parametrize(
    "rows",
    [
        "GP,GP*,RN,RN*,fixture,fixture,high\nGP,GP*,RN,RN*,fixture,fixture,high\n",
        "GP,GP*,RN,RN*,fixture,fixture,high\nGP,GP*,RR,RR*,fixture,fixture,high\n",
        "GP,GP*,RN,A*,fixture,fixture,high\n",
        "A,A*,RN,RN*,fixture,fixture,high\n",
        "GP,GP*,RN,RN*,fixture,,high\n",
    ],
)
def test_bad_rules_fail_closed(tmp_path, rows):
    with pytest.raises(ValueError):
        registry(tmp_path, rows)


def test_checksum_is_mandatory(tmp_path):
    path = tmp_path / "aliases.csv"
    path.write_text("bad")
    with pytest.raises(ValueError, match="checksum"):
        load_route_alias_registry(path, "0" * 64)
