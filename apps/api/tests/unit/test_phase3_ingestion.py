import hashlib
import json
import sys
from pathlib import Path

import pytest

# Ensure scripts directory is importable
repo_root = Path(__file__).resolve().parents[4]
if str(repo_root / "scripts") not in sys.path:
    sys.path.insert(0, str(repo_root / "scripts"))

from ingest_phase3_buildings import (  # noqa: E402
    extract_upstream_dataset,
    sha256_file,
    verify_source_artifact,
)


def test_extract_upstream_dataset():
    # Microsoft ML Buildings
    sources_ms = [{"dataset": "Microsoft ML Buildings", "provider": "Microsoft"}]
    assert extract_upstream_dataset(sources_ms) == "Microsoft ML Buildings"

    # Google Open Buildings
    sources_google = [{"dataset": "Google Open Buildings", "provider": "Google"}]
    assert extract_upstream_dataset(sources_google) == "Google Open Buildings"

    # OpenStreetMap
    sources_osm = [{"dataset": "OpenStreetMap", "provider": "OpenStreetMap Foundation"}]
    assert extract_upstream_dataset(sources_osm) == "OpenStreetMap"

    # Provider only fallback
    sources_prov = [{"provider": "Community"}]
    assert extract_upstream_dataset(sources_prov) == "Community"

    # Empty / None
    assert extract_upstream_dataset([]) is None
    assert extract_upstream_dataset(None) is None


def test_sha256_file_matches_hashlib(tmp_path: Path):
    dummy = tmp_path / "test.txt"
    content = b"Smart CapEx Tunisia Phase 3A Building Evidence"
    dummy.write_bytes(content)

    expected = hashlib.sha256(content).hexdigest()
    assert sha256_file(dummy) == expected


def test_verify_source_artifact_passes_on_valid_fixture(tmp_path: Path):
    dummy_source = tmp_path / "valid_overture.parquet"
    content = b"Valid parquet content fixture"
    dummy_source.write_bytes(content)
    expected_sha = hashlib.sha256(content).hexdigest()
    expected_rel = "2026-08-19.0"

    manifest_file = tmp_path / "manifest.json"
    manifest_file.write_text(
        json.dumps(
            {
                "sources": [
                    {
                        "role": "candidate",
                        "theme": "buildings",
                        "release": expected_rel,
                        "artifact": {"sha256": expected_sha},
                    }
                ]
            }
        )
    )

    result = verify_source_artifact(
        source_path=dummy_source,
        manifest_path=manifest_file,
        expected_checksum=expected_sha,
        expected_release=expected_rel,
    )
    assert result["checksum_sha256"] == expected_sha
    assert result["release"] == expected_rel


def test_verify_source_artifact_fails_on_checksum_mismatch(tmp_path: Path):
    dummy_source = tmp_path / "corrupted.parquet"
    dummy_source.write_bytes(b"Corrupted content")

    with pytest.raises(ValueError, match="checksum mismatch"):
        verify_source_artifact(
            source_path=dummy_source,
            expected_checksum="0000000000000000000000000000000000000000000000000000000000000000",
            expected_release="2026-08-19.0",
        )


def test_verify_source_artifact_fails_on_manifest_release_mismatch(tmp_path: Path):
    dummy_source = tmp_path / "test.parquet"
    content = b"Valid content"
    dummy_source.write_bytes(content)
    expected_sha = hashlib.sha256(content).hexdigest()

    manifest_file = tmp_path / "manifest.json"
    manifest_file.write_text(
        json.dumps(
            {
                "sources": [
                    {
                        "role": "candidate",
                        "theme": "buildings",
                        "release": "2026-07-15.0",  # Stale/wrong release
                        "artifact": {"sha256": expected_sha},
                    }
                ]
            }
        )
    )

    with pytest.raises(ValueError, match="does not match expected"):
        verify_source_artifact(
            source_path=dummy_source,
            manifest_path=manifest_file,
            expected_checksum=expected_sha,
            expected_release="2026-08-19.0",
        )
