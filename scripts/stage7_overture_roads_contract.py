"""Validate a bundle-selected Overture Transportation road source."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path, PurePosixPath
from typing import Any

RELEASE_PATTERN = re.compile(r"^20\d{2}-\d{2}-\d{2}\.\d+$")
SHA256_PATTERN = re.compile(r"^[0-9a-f]{64}$")
EXPECTED_PROVIDER = "Overture Maps Foundation"
EXPECTED_BBOX = [7.4, 30.1, 11.7, 37.6]
REQUIRED_FIELDS = {
    "id",
    "geometry",
    "road_class",
    "road_name",
    "surface",
    "access",
    "is_bridge",
    "is_tunnel",
}


def _read_manifest(path: Path) -> dict[str, Any]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read Overture Roads manifest: {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError("Overture Roads manifest must be a JSON object")  # noqa: TRY004 -- config error
    return payload


def validate_manifest_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Return the sole candidate after enforcing the supported road contract."""
    sources = payload.get("sources")
    if not isinstance(sources, list):
        raise ValueError("manifest sources must be a list")  # noqa: TRY004 -- config error
    candidates = [
        source
        for source in sources
        if isinstance(source, dict)
        and source.get("role") == "candidate"
        and source.get("theme") == "transportation"
    ]
    if len(candidates) != 1:
        raise ValueError("manifest must contain exactly one Overture transportation candidate")
    source = candidates[0]
    if source.get("provider") != EXPECTED_PROVIDER or source.get("type") != "segment":
        raise ValueError("candidate must identify Overture Maps Foundation road segments")
    release = source.get("release")
    if not isinstance(release, str) or not RELEASE_PATTERN.fullmatch(release):
        raise ValueError("candidate release must be a pinned Overture release identifier")
    expected_uri = (
        "s3://overturemaps-us-west-2/release/"
        f"{release}/theme=transportation/type=segment/*"
    )
    if source.get("source_uri") != expected_uri:
        raise ValueError("candidate source_uri does not match its pinned release and theme")
    if source.get("license") != "ODbL":
        raise ValueError("candidate license must remain ODbL")

    schema = source.get("schema_identity")
    if (
        not isinstance(schema, dict)
        or schema.get("official_schema_version") != f"release-{release}"
        or schema.get("geometry_encoding") != "WKB"
    ):
        raise ValueError("candidate schema identity must match the pinned WKB release")
    fields = schema.get("required_normalized_fields")
    if not isinstance(fields, list) or not REQUIRED_FIELDS.issubset(fields):
        raise ValueError("candidate schema is missing required normalized road fields")

    artifact = source.get("artifact")
    if not isinstance(artifact, dict):
        raise ValueError("candidate requires artifact metadata")  # noqa: TRY004 -- config error
    artifact_path = artifact.get("path")
    if not isinstance(artifact_path, str) or "\\" in artifact_path:
        raise ValueError("artifact path must be a safe repository-relative POSIX path")
    relative = PurePosixPath(artifact_path)
    expected_path = PurePosixPath("external", "phase3", f"roads-{release}")
    if (
        relative.is_absolute()
        or any(part in {"", ".", ".."} for part in relative.parts)
        or relative != expected_path
    ):
        raise ValueError(f"artifact path must be external/phase3/roads-{release}/")
    digest = artifact.get("sha256")
    if not isinstance(digest, str) or not SHA256_PATTERN.fullmatch(digest):
        raise ValueError("artifact sha256 must be lowercase hexadecimal")
    byte_count = artifact.get("bytes")
    if isinstance(byte_count, bool) or not isinstance(byte_count, int) or byte_count <= 0:
        raise ValueError("artifact bytes must be a positive integer")
    for key in ("rows_before_exact_tunisia_filter", "rows_after_exact_tunisia_intersection"):
        value = artifact.get(key)
        if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
            raise ValueError(f"artifact {key} must be a positive integer")

    extraction = source.get("extraction")
    if not isinstance(extraction, dict) or extraction.get("bbox") != EXPECTED_BBOX:
        raise ValueError("candidate extraction bbox must match the supported Tunisia bbox")
    if extraction.get("exact_geometry_authority") != "provisional_derived":
        raise ValueError("candidate must retain provisional-derived boundary authority")
    if extraction.get("filter") != "geometry intersects Tunisia processing polygon":
        raise ValueError("candidate must use exact Tunisia geometry intersection")
    return source


def load_manifest(path: Path) -> dict[str, Any]:
    payload = _read_manifest(path)
    validate_manifest_payload(payload)
    return payload


def verify_artifact(root: Path, source: dict[str, Any]) -> dict[str, Any]:
    """Validate the resumable tile directory and its aggregate manifest/checksum."""
    bundle_root = root.resolve(strict=True)
    relative = Path(*PurePosixPath(source["artifact"]["path"]).parts)
    artifact_dir = (bundle_root / relative).resolve(strict=True)
    if not artifact_dir.is_relative_to(bundle_root):
        raise ValueError("artifact resolves outside the selected bundle root")
    if not artifact_dir.is_dir():
        raise ValueError(f"artifact is not a directory: {relative.as_posix()}")

    # Import only in the pinned runner environment, which has the GIS dependencies.
    from ingest_phase3_roads import verify_acquisition_directory

    result = verify_acquisition_directory(
        artifact_dir,
        expected_release=source["release"],
        expected_checksum=source["artifact"]["sha256"],
        expected_bytes=source["artifact"]["bytes"],
    )
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--root", type=Path, default=Path.cwd())
    parser.add_argument("--verify-artifact", action="store_true")
    args = parser.parse_args()
    try:
        source = validate_manifest_payload(_read_manifest(args.manifest))
        if args.verify_artifact:
            verify_artifact(args.root, source)
            print(
                "Overture Roads artifact: PASS "
                f"(release {source['release']}, checksum and tile inventory verified)"
            )
        else:
            print(
                "Overture Roads source contract: PASS "
                f"(release {source['release']}, {source['artifact']['path']})"
            )
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
