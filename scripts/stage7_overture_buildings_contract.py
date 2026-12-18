"""Validate the bundle-selected Overture Buildings source and local artifact."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path, PurePosixPath
from typing import Any

RELEASE_PATTERN = re.compile(r"^20\d{2}-\d{2}-\d{2}\.\d+$")
SHA256_PATTERN = re.compile(r"^[0-9a-f]{64}$")
EXPECTED_PROVIDER = "Overture Maps Foundation"
EXPECTED_BBOX = [7.4, 30.1, 11.7, 37.6]


def _read_manifest(path: Path) -> dict[str, Any]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read Overture Buildings manifest: {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError("Overture Buildings manifest must be a JSON object")  # noqa: TRY004 -- config error
    return payload


def validate_manifest_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Return the sole candidate after enforcing the supported source contract."""
    sources = payload.get("sources")
    if not isinstance(sources, list):
        raise ValueError("manifest sources must be a list")  # noqa: TRY004 -- config error
    candidates = [
        source
        for source in sources
        if isinstance(source, dict)
        and source.get("role") == "candidate"
        and source.get("theme") == "buildings"
    ]
    if len(candidates) != 1:
        raise ValueError("manifest must contain exactly one Overture buildings candidate")
    source = candidates[0]
    if source.get("provider") != EXPECTED_PROVIDER or source.get("type") != "building":
        raise ValueError("candidate must identify Overture Maps Foundation buildings")
    release = source.get("release")
    if not isinstance(release, str) or not RELEASE_PATTERN.fullmatch(release):
        raise ValueError("candidate release must be a pinned Overture release identifier")
    expected_uri = (
        "s3://overturemaps-us-west-2/release/"
        f"{release}/theme=buildings/type=building/*"
    )
    if source.get("source_uri") != expected_uri:
        raise ValueError("candidate source_uri does not match its pinned release and theme")
    if source.get("license") != "ODbL":
        raise ValueError("candidate license must remain ODbL")
    schema = source.get("schema_identity")
    if not isinstance(schema, dict) or schema.get("geometry_encoding") != "WKB":
        raise ValueError("candidate must declare the supported WKB geometry encoding")

    artifact = source.get("artifact")
    if not isinstance(artifact, dict):
        raise ValueError("candidate requires artifact metadata")  # noqa: TRY004 -- config error
    artifact_path = artifact.get("path")
    if not isinstance(artifact_path, str) or "\\" in artifact_path:
        raise ValueError("artifact path must be a safe repository-relative POSIX path")
    relative = PurePosixPath(artifact_path)
    if (
        relative.is_absolute()
        or any(part in {"", ".", ".."} for part in relative.parts)
        or relative.parts[:2] != ("external", "phase3")
        or relative.suffix != ".parquet"
    ):
        raise ValueError("artifact path must be a .parquet file under external/phase3")
    digest = artifact.get("sha256")
    if not isinstance(digest, str) or not SHA256_PATTERN.fullmatch(digest):
        raise ValueError("artifact sha256 must be lowercase hexadecimal")
    byte_count = artifact.get("bytes")
    if isinstance(byte_count, bool) or not isinstance(byte_count, int) or byte_count <= 0:
        raise ValueError("artifact bytes must be a positive integer")

    extraction = source.get("extraction")
    if not isinstance(extraction, dict) or extraction.get("bbox") != EXPECTED_BBOX:
        raise ValueError("candidate extraction bbox must match the supported Tunisia bbox")
    if extraction.get("exact_geometry_authority") != "provisional_derived":
        raise ValueError("candidate must retain provisional-derived boundary authority")
    return source


def load_manifest(path: Path) -> dict[str, Any]:
    payload = _read_manifest(path)
    validate_manifest_payload(payload)
    return payload


def verify_artifact(root: Path, source: dict[str, Any]) -> Path:
    """Verify selected bundle artifact path, exact size, and SHA-256."""
    bundle_root = root.resolve(strict=True)
    relative = Path(*PurePosixPath(source["artifact"]["path"]).parts)
    artifact_path = (bundle_root / relative).resolve(strict=True)
    if not artifact_path.is_relative_to(bundle_root):
        raise ValueError("artifact resolves outside the selected bundle root")
    if not artifact_path.is_file():
        raise ValueError(f"artifact is not a regular file: {relative.as_posix()}")
    expected_bytes = source["artifact"]["bytes"]
    actual_bytes = artifact_path.stat().st_size
    if actual_bytes != expected_bytes:
        raise ValueError(f"artifact size mismatch: expected {expected_bytes}, got {actual_bytes}")
    digest = hashlib.sha256()
    with artifact_path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    actual_sha = digest.hexdigest()
    expected_sha = source["artifact"]["sha256"]
    if actual_sha != expected_sha:
        raise ValueError(f"artifact checksum mismatch: expected {expected_sha}, got {actual_sha}")
    return artifact_path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--root", type=Path, default=Path.cwd())
    parser.add_argument("--verify-artifact", action="store_true")
    args = parser.parse_args()
    try:
        source = validate_manifest_payload(_read_manifest(args.manifest))
        if args.verify_artifact:
            path = verify_artifact(args.root, source)
            print(f"Overture Buildings artifact: PASS ({path})")
        else:
            print(
                "Overture Buildings source contract: PASS "
                f"(release {source['release']}, {source['artifact']['path']})"
            )
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
