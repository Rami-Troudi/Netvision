#!/usr/bin/env python3
"""Bounded source gate for the external Phase 3 road artifact.

It validates the pinned manifest without downloading data. Supplying a local
artifact additionally verifies its SHA-256 and release before ingestion.
"""
from __future__ import annotations

import argparse
from pathlib import Path

from stage7_overture_roads_contract import (
    load_manifest,
    validate_manifest_payload,
    verify_artifact,
)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", type=Path, default=Path("analysis/phase3/phase3_road_source_manifest.json"))
    parser.add_argument("--source", type=Path)
    parser.add_argument("--root", type=Path, default=Path.cwd())
    args = parser.parse_args()
    manifest = load_manifest(args.manifest)
    candidate = validate_manifest_payload(manifest)
    release = candidate["release"]
    if not args.source:
        print(f"DEFERRED_PENDING_EXTERNAL_ARTIFACT release={release} checksum=recorded")
        return 0
    expected_source = (args.root / candidate["artifact"]["path"]).resolve()
    if args.source.resolve() != expected_source:
        raise SystemExit("source path does not match the selected road manifest")
    result = verify_artifact(args.root, candidate)
    print(f"SOURCE_ARTIFACT_VERIFIED release={release} sha256={result['checksum_sha256']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
