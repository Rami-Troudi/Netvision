#!/usr/bin/env python3
"""Acquire the checksum-pinned Global Building Atlas footprint tiles resumably."""

from __future__ import annotations

import argparse
import hashlib
import json
import urllib.request
from pathlib import Path

from stage7_gba_contract import validate_gba_source_manifest

SOURCE_MANIFEST = Path("config/rebuild/gba-footprint-manifest.json")


def sha256(path: Path) -> str:
    return hashlib.file_digest(path.open("rb"), "sha256").hexdigest()


def download_resumable(url: str, partial: Path) -> bool:
    """Download to a durable partial file and resume when the server supports Range."""
    offset = partial.stat().st_size if partial.exists() else 0
    headers = {"User-Agent": "Smart-CapEx-Stage7-rebuild/1.0"}
    if offset:
        headers["Range"] = f"bytes={offset}-"
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, timeout=120) as response:
        status = int(response.getcode() or 200)
        resumed = offset > 0 and status == 206
        mode = "ab" if resumed else "wb"
        with partial.open(mode) as target:
            while chunk := response.read(1024 * 1024):
                target.write(chunk)
    return resumed


def acquire(
    tile: dict[str, object], output: Path, *, verify_only: bool = False
) -> dict[str, object]:
    expected = str(tile["sha256"])
    expected_bytes = int(tile["bytes"])
    if (
        output.exists()
        and output.stat().st_size == expected_bytes
        and sha256(output) == expected
    ):
        return {**tile, "status": "present_verified", "path": str(output)}
    if verify_only:
        reason = "checksum mismatch" if output.exists() else "file is missing"
        raise RuntimeError(f"GBA {reason} in verify-only mode: {output}")
    output.parent.mkdir(parents=True, exist_ok=True)
    partial = output.with_name(f".{output.name}.part")
    # A complete partial (interrupted while hashing) only needs verification; asking
    # the server for the range past its end would return HTTP 416.
    complete = partial.exists() and partial.stat().st_size == expected_bytes
    resumed = complete or download_resumable(str(tile["url"]), partial)
    actual_bytes = partial.stat().st_size
    if actual_bytes != expected_bytes:
        raise RuntimeError(
            f"size mismatch for {output.name}: expected {expected_bytes}, got {actual_bytes}; "
            f"partial download retained at {partial} for resume"
        )
    actual = sha256(partial)
    if actual != expected:
        raise RuntimeError(
            f"checksum mismatch for {output.name}: expected {expected}, got {actual}; "
            f"partial download retained at {partial} for resume"
        )
    partial.replace(output)
    return {**tile, "status": "resumed_and_verified" if resumed else "acquired_and_verified", "path": str(output)}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=SOURCE_MANIFEST)
    parser.add_argument("--output", type=Path, default=Path("external/phase7/gba"))
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    try:
        payload = validate_gba_source_manifest(args.manifest)
    except ValueError as error:
        parser.error(str(error))
    results = []
    for tile in payload.get("tiles", []):
        name = str(tile["name"])
        print(f"acquiring GBA {name}", flush=True)
        output = args.output / f"{name}.geojson"
        try:
            results.append(acquire(tile, output, verify_only=args.verify_only))
        except Exception as error:
            results.append({
                **tile,
                "status": "failed",
                "path": str(output),
                "error": str(error),
                "partial_path": str(output.with_name(f".{output.name}.part")),
            })
            updated = {**payload, "acquisition_status": "FAILED", "tiles": results}
            args.output.mkdir(parents=True, exist_ok=True)
            (args.output / "footprint_acquisition_manifest.json").write_text(
                json.dumps(updated, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
            )
            raise
    updated = {**payload, "acquisition_status": "ACQUIRED", "tiles": results}
    output_manifest = args.output / "footprint_acquisition_manifest.json"
    output_manifest.write_text(json.dumps(updated, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"GBA footprint sources verified: {len(results)} ({output_manifest})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
