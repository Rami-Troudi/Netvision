"""Validation helpers for bundle-selected, checksum-pinned Tunisia OSM extracts."""

from __future__ import annotations

import argparse
import json
import re
from datetime import date
from pathlib import Path
from urllib.parse import urlparse

SHA256_PATTERN = re.compile(r"^[0-9a-f]{64}$")
FILENAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*\.osm\.pbf$")
REVISION_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
GEOFABRIK_HOST = "download.geofabrik.de"


def validate_osm_source_contract(path: Path) -> dict[str, str]:
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read OSM source contract: {exc}") from exc

    source = document.get("osm_pbf")
    if not isinstance(source, dict):
        raise ValueError(  # noqa: TRY004 -- callers receive a uniform config-validation error
            "OSM source contract requires an osm_pbf object"
        )
    filename = source.get("filename")
    source_url = source.get("source_url")
    checksum = source.get("sha256")
    release = source.get("release")
    revision = source.get("dataset_revision")
    if not isinstance(filename, str) or not FILENAME_PATTERN.fullmatch(filename):
        raise ValueError("OSM filename must be a safe .osm.pbf basename")
    parsed_url = urlparse(source_url) if isinstance(source_url, str) else None
    if (
        parsed_url is None
        or parsed_url.scheme != "https"
        or parsed_url.hostname != GEOFABRIK_HOST
        or parsed_url.username is not None
        or parsed_url.password is not None
        or parsed_url.query
        or parsed_url.fragment
        or Path(parsed_url.path).name != filename
    ):
        raise ValueError("OSM source URL must be a direct HTTPS Geofabrik file URL")
    if not isinstance(checksum, str) or not SHA256_PATTERN.fullmatch(checksum):
        raise ValueError("OSM source checksum must be a lowercase SHA-256")
    if not isinstance(release, str):
        raise ValueError("OSM release must be an ISO date")  # noqa: TRY004 -- config validation
    try:
        date.fromisoformat(release)
    except ValueError as exc:
        raise ValueError("OSM release must be an ISO date") from exc
    if not isinstance(revision, str) or not REVISION_PATTERN.fullmatch(revision):
        raise ValueError("OSM dataset_revision must be a non-empty identifier")
    return {
        "filename": filename,
        "source_url": source_url,
        "sha256": checksum,
        "release": release,
        "dataset_revision": revision,
    }


def load_osm_acquisition_manifest(path: Path, *, expected_filename: str | None = None) -> dict[str, str]:
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read OSM acquisition manifest: {exc}") from exc

    if manifest.get("schema_version") != 1 or manifest.get("status") not in {
        "present_verified",
        "acquired_and_verified",
    }:
        raise ValueError("OSM acquisition manifest is not verified")
    filename = manifest.get("filename")
    checksum = manifest.get("sha256")
    release = manifest.get("release")
    revision = manifest.get("dataset_revision")
    if not isinstance(filename, str) or not FILENAME_PATTERN.fullmatch(filename):
        raise ValueError("OSM acquisition manifest has an invalid filename")
    if expected_filename is not None and filename != expected_filename:
        raise ValueError("OSM acquisition manifest filename does not match the PBF")
    if not isinstance(checksum, str) or not SHA256_PATTERN.fullmatch(checksum):
        raise ValueError("OSM acquisition manifest has an invalid SHA-256")
    if not isinstance(release, str):
        raise ValueError("OSM acquisition manifest has no release")  # noqa: TRY004 -- config validation
    try:
        date.fromisoformat(release)
    except ValueError as exc:
        raise ValueError("OSM acquisition manifest has an invalid release") from exc
    if not isinstance(revision, str) or not REVISION_PATTERN.fullmatch(revision):
        raise ValueError("OSM acquisition manifest has an invalid dataset revision")
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("contract", type=Path)
    args = parser.parse_args()
    try:
        contract = validate_osm_source_contract(args.contract)
    except ValueError as exc:
        parser.error(str(exc))
    print(
        "OSM source contract: PASS "
        f"({contract['filename']}, {contract['release']}, {contract['dataset_revision']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
