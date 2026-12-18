"""Validation helpers for bundle-selected, checksum-pinned GBA footprint tiles."""

from __future__ import annotations

import argparse
import json
import math
import re
from pathlib import Path
from urllib.parse import urlparse

TILE_NAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$")
REVISION_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
SHA256_PATTERN = re.compile(r"^[0-9a-f]{64}$")
ALLOWED_TILE_HOST = "huggingface.co"
ALLOWED_TILE_PATH = "/datasets/zhu-xlab/GBA.ODbLPolygon/resolve/"
VERIFIED_TILE_STATUSES = {
    "present_verified",
    "acquired_and_verified",
    "resumed_and_verified",
}


def _read_json(path: Path, label: str) -> dict[str, object]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"cannot read {label}: {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError(f"{label} must contain a JSON object")  # noqa: TRY004 -- config error
    return payload


def validate_gba_source_manifest(path: Path) -> dict[str, object]:
    """Validate the TUM GBA contract without accessing the network or datasets."""
    payload = _read_json(path, "GBA source manifest")
    validate_gba_source_manifest_payload(payload)
    return payload


def validate_gba_source_manifest_payload(
    payload: dict[str, object], *, require_verified_tiles: bool = False
) -> None:
    """Apply source-contract rules to parsed JSON and acquisition receipts."""
    if payload.get("schema_version") != 1:
        raise ValueError("GBA source manifest schema_version must be 1")
    for key in ("source_provider", "source_dataset", "dataset_revision", "license", "crs"):
        if not isinstance(payload.get(key), str) or not payload[key].strip():
            raise ValueError(f"GBA source manifest requires {key}")
    if payload["source_provider"] != "TUM" or payload["source_dataset"] != "Global Building Atlas":
        raise ValueError("GBA source manifest must identify the TUM Global Building Atlas")
    if payload["license"] != "ODbL" or payload["crs"] != "EPSG:3857":
        raise ValueError("GBA footprint license and source CRS must remain ODbL and EPSG:3857")
    if payload["dataset_revision"] != "stage7-gba-v1":
        raise ValueError("GBA dataset_revision must match the supported stage7-gba-v1 product contract")
    release = payload.get("source_release")
    if release != "2024":
        raise ValueError("GBA source_release must match the supported 2024 product contract")

    tiles = payload.get("tiles")
    if not isinstance(tiles, list) or not tiles:
        raise ValueError("GBA source manifest must contain at least one tile")
    names: set[str] = set()
    for index, tile in enumerate(tiles):
        if not isinstance(tile, dict):
            raise ValueError(f"GBA tile {index} must be an object")  # noqa: TRY004 -- config error
        name = tile.get("name")
        if not isinstance(name, str) or not TILE_NAME_PATTERN.fullmatch(name):
            raise ValueError(f"GBA tile {index} has an unsafe name")
        if name in names:
            raise ValueError(f"GBA tile name is duplicated: {name}")
        names.add(name)

        source_url = tile.get("url")
        parsed = urlparse(source_url) if isinstance(source_url, str) else None
        if (
            parsed is None
            or parsed.scheme != "https"
            or parsed.hostname != ALLOWED_TILE_HOST
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
            or not parsed.path.startswith(ALLOWED_TILE_PATH)
            or Path(parsed.path).name != f"{name}.geojson"
        ):
            raise ValueError(f"GBA tile {name} must use its direct HTTPS file in the approved dataset")

        checksum = tile.get("sha256")
        if not isinstance(checksum, str) or not SHA256_PATTERN.fullmatch(checksum):
            raise ValueError(f"GBA tile {name} requires a lowercase SHA-256")
        for key in ("bytes", "feature_count"):
            value = tile.get(key)
            if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
                raise ValueError(f"GBA tile {name} requires a positive integer {key}")

        bounds = tile.get("bbox_wgs84")
        if (
            not isinstance(bounds, list)
            or len(bounds) != 4
            or any(isinstance(value, bool) or not isinstance(value, (int, float)) for value in bounds)
            or not all(math.isfinite(value) for value in bounds)
        ):
            raise ValueError(f"GBA tile {name} bbox_wgs84 must contain four finite coordinates")
        west, south, east, north = bounds
        if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
            raise ValueError(f"GBA tile {name} bbox_wgs84 is outside valid geographic bounds")
        status = tile.get("status")
        if require_verified_tiles and status not in VERIFIED_TILE_STATUSES:
            raise ValueError(f"GBA tile {name} has no verified acquisition status")
        if status is not None and status not in VERIFIED_TILE_STATUSES:
            raise ValueError(f"GBA tile {name} has an invalid acquisition status")


def load_gba_acquisition_manifest(path: Path) -> dict[str, object]:
    """Load only a completed acquisition manifest with validated tile contracts."""
    payload = _read_json(path, "GBA acquisition manifest")
    if payload.get("acquisition_status") != "ACQUIRED":
        raise ValueError("GBA acquisition manifest is not complete")
    validate_gba_source_manifest_payload(payload, require_verified_tiles=True)
    return payload


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    try:
        manifest = validate_gba_source_manifest(args.manifest)
    except ValueError as exc:
        parser.error(str(exc))
    print(
        "GBA source manifest: PASS "
        f"({manifest['dataset_revision']}, {len(manifest['tiles'])} tile(s))"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
