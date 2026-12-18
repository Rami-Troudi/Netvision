from __future__ import annotations

import sys
import types
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPTS = REPO_ROOT / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

from stage7_overture_roads_contract import (  # noqa: E402
    validate_manifest_payload,
    verify_artifact,
)


def manifest_payload(
    *, release: str = "2026-08-19.0", path: str | None = None
) -> dict:
    selected_path = path or f"external/phase3/roads-{release}/"
    return {
        "manifest_version": "test",
        "sources": [
            {
                "role": "candidate",
                "provider": "Overture Maps Foundation",
                "theme": "transportation",
                "type": "segment",
                "release": release,
                "release_resolution": "explicitly pinned",
                "source_uri": (
                    f"s3://overturemaps-us-west-2/release/{release}/"
                    "theme=transportation/type=segment/*"
                ),
                "license": "ODbL",
                "schema_identity": {
                    "official_schema_version": f"release-{release}",
                    "geometry_encoding": "WKB",
                    "required_normalized_fields": [
                        "id",
                        "geometry",
                        "road_class",
                        "road_name",
                        "surface",
                        "access",
                        "is_bridge",
                        "is_tunnel",
                    ],
                },
                "artifact": {
                    "path": selected_path,
                    "sha256": "a" * 64,
                    "bytes": 100,
                    "rows_before_exact_tunisia_filter": 50,
                    "rows_after_exact_tunisia_intersection": 40,
                },
                "extraction": {
                    "bbox": [7.4, 30.1, 11.7, 37.6],
                    "exact_geometry_authority": "provisional_derived",
                    "filter": "geometry intersects Tunisia processing polygon",
                },
            }
        ],
    }


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"release": "latest"}, "pinned Overture release"),
        ({"source_uri": "s3://untrusted.example/latest"}, "source_uri"),
        ({"license": "proprietary"}, "ODbL"),
        ({"artifact": {"path": "../outside"}}, "artifact path"),
        ({"extraction": {"bbox": [0, 0, 1, 1]}}, "bbox"),
    ],
)
def test_contract_rejects_unpinned_or_unsafe_road_sources(change: dict, message: str) -> None:
    payload = manifest_payload()
    source = payload["sources"][0]
    for key, value in change.items():
        if key == "artifact":
            source[key].update(value)
        elif key == "extraction":
            source[key].update(value)
        else:
            source[key] = value
    with pytest.raises(ValueError, match=message):
        validate_manifest_payload(payload)


def test_verification_delegates_directory_inventory_and_expected_provenance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bundle = tmp_path / "bundle"
    artifact_dir = bundle / "external/phase3/roads-2026-09-16.0"
    artifact_dir.mkdir(parents=True)
    expected = {
        "release": "2026-09-16.0",
        "checksum_sha256": "a" * 64,
        "parts": [],
    }
    observed: dict[str, object] = {}

    def verify_directory(path: Path, **kwargs: object) -> dict:
        observed["path"] = path
        observed.update(kwargs)
        return expected

    fake_ingest = types.ModuleType("ingest_phase3_roads")
    fake_ingest.verify_acquisition_directory = verify_directory  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "ingest_phase3_roads", fake_ingest)

    source = validate_manifest_payload(manifest_payload(release="2026-09-16.0"))
    assert verify_artifact(bundle, source) == expected
    assert observed == {
        "path": artifact_dir.resolve(),
        "expected_release": "2026-09-16.0",
        "expected_checksum": "a" * 64,
        "expected_bytes": 100,
    }


def test_verification_rejects_road_artifact_symlink_outside_bundle(tmp_path: Path) -> None:
    bundle = tmp_path / "bundle"
    target = tmp_path / "external-data"
    (bundle / "external/phase3").mkdir(parents=True)
    target.mkdir()
    (bundle / "external/phase3/roads-2026-08-19.0").symlink_to(target)
    source = validate_manifest_payload(manifest_payload())
    with pytest.raises(ValueError, match="outside the selected bundle"):
        verify_artifact(bundle, source)
