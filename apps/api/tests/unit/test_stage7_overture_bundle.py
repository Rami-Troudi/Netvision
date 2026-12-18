from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPTS = REPO_ROOT / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

from stage7_overture_buildings_contract import (  # noqa: E402
    load_manifest,
    validate_manifest_payload,
    verify_artifact,
)


def manifest_payload(
    *, path: str = "external/phase3/overture_buildings.parquet", release: str = "2026-08-19.0"
) -> dict:
    return {
        "manifest_version": "test",
        "sources": [
            {
                "role": "candidate",
                "provider": "Overture Maps Foundation",
                "theme": "buildings",
                "type": "building",
                "release": release,
                "source_uri": (
                    f"s3://overturemaps-us-west-2/release/{release}/"
                    "theme=buildings/type=building/*"
                ),
                "license": "ODbL",
                "schema_identity": {"geometry_encoding": "WKB"},
                "artifact": {"path": path, "sha256": "a" * 64, "bytes": 1},
                "extraction": {
                    "bbox": [7.4, 30.1, 11.7, 37.6],
                    "exact_geometry_authority": "provisional_derived",
                },
            }
        ],
    }


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (
            {"artifact": {"path": "../private.parquet", "sha256": "a" * 64, "bytes": 1}},
            "under external/phase3",
        ),
        (
            {"artifact": {"path": "external/phase3/a.parquet", "sha256": "A" * 64, "bytes": 1}},
            "lowercase hexadecimal",
        ),
        (
            {"artifact": {"path": "external/phase3/a.parquet", "sha256": "a" * 64, "bytes": 0}},
            "positive integer",
        ),
    ],
)
def test_manifest_rejects_unsafe_or_incomplete_artifact_contract(
    change: dict, message: str
) -> None:
    payload = manifest_payload()
    payload["sources"][0]["artifact"] = change["artifact"]
    with pytest.raises(ValueError, match=message):
        validate_manifest_payload(payload)


def test_manifest_rejects_release_uri_or_geography_mismatch() -> None:
    payload = manifest_payload(release="2026-09-16.0")
    payload["sources"][0]["source_uri"] = "s3://untrusted.example/release/latest"
    with pytest.raises(ValueError, match="source_uri"):
        validate_manifest_payload(payload)

    payload = manifest_payload()
    payload["sources"][0]["extraction"]["bbox"] = [0, 0, 1, 1]
    with pytest.raises(ValueError, match="bbox"):
        validate_manifest_payload(payload)


def test_artifact_verification_checks_bundle_path_size_and_sha256(tmp_path: Path) -> None:
    content = b"fixture only; no Overture data"
    artifact = tmp_path / "external/phase3/overture_buildings.parquet"
    artifact.parent.mkdir(parents=True)
    artifact.write_bytes(content)
    payload = manifest_payload()
    source = payload["sources"][0]
    source["artifact"].update(
        bytes=len(content), sha256=hashlib.sha256(content).hexdigest()
    )
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(json.dumps(payload), encoding="utf-8")
    selected = validate_manifest_payload(load_manifest(manifest_path))
    assert verify_artifact(tmp_path, selected) == artifact

    artifact.write_bytes(b"corrupted")
    with pytest.raises(ValueError, match="size mismatch|checksum mismatch"):
        verify_artifact(tmp_path, selected)


def test_artifact_verification_rejects_symlink_outside_bundle(tmp_path: Path) -> None:
    bundle = tmp_path / "bundle"
    external = tmp_path / "outside.parquet"
    (bundle / "external/phase3").mkdir(parents=True)
    external.write_bytes(b"not a bundle artifact")
    (bundle / "external/phase3/escape.parquet").symlink_to(external)
    payload = manifest_payload(path="external/phase3/escape.parquet")
    payload["sources"][0]["artifact"].update(
        bytes=external.stat().st_size,
        sha256=hashlib.sha256(external.read_bytes()).hexdigest(),
    )
    with pytest.raises(ValueError, match="outside the selected bundle"):
        verify_artifact(bundle, validate_manifest_payload(payload))
