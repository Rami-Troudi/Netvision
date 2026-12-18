"""Acquire the contract-pinned PBF; mismatches never replace a governed file."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SOURCE_CONTRACT = Path("analysis/reference/tunisia_road_semantic_sources.json")
PROFILE_SOURCE_CONTRACT = Path("data/stage4/phase3/osm_source_contract.json")
DEFAULT_OUTPUT_DIR = Path("data/stage4/phase3")
from stage7_osm_contract import validate_osm_source_contract


def checksum(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write_acquisition_manifest(
    rule: dict[str, str],
    target: Path,
    manifest_path: Path,
    *,
    status: str,
    acquired_at: str | None = None,
) -> None:
    payload = {
        "schema_version": 1,
        "status": status,
        "acquisition_mode": "PINNED_REPRODUCTION",
        "provider": "Geofabrik GmbH / OpenStreetMap contributors",
        "source_page": "https://download.geofabrik.de/africa/tunisia.html",
        "download_url": rule["source_url"],
        "source_dataset": "Tunisia OSM Road Infrastructure (Geofabrik extract)",
        "release": rule["release"],
        "dataset_revision": rule["dataset_revision"],
        "filename": target.name,
        "size_bytes": target.stat().st_size,
        "sha256": checksum(target),
        "license": "Open Database License (ODbL) 1.0",
        "attribution": "© OpenStreetMap contributors (ODbL)",
        "acquired_at": acquired_at,
        "verified_at": datetime.now(timezone.utc).isoformat(),
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(
        json.dumps(payload, indent=2) + "\n", encoding="utf-8"
    )


def acquire_osm_source(
    rule: dict[str, str], output_dir: Path, *, verify_only: bool = False
) -> Path:
    target = output_dir / rule["filename"]
    acquisition_manifest = output_dir / "osm_acquisition_manifest.json"
    if target.exists():
        if checksum(target) != rule["sha256"]:
            raise SystemExit(
                "Existing PBF checksum mismatch; preserved for investigation"
            )
        write_acquisition_manifest(
            rule,
            target,
            acquisition_manifest,
            status="present_verified",
        )
        print("Pinned PBF already present; checksum verified")
        return target
    if verify_only:
        raise SystemExit(f"OSM PBF is missing in verify-only mode: {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix="osm-download-", dir=target.parent)
    temporary = Path(name)
    try:
        acquired_at = datetime.now(timezone.utc).isoformat()
        with (
            os.fdopen(fd, "wb") as output,
            urlopen(rule["source_url"], timeout=60) as source,
        ):
            final_url = urlparse(source.geturl())
            if final_url.scheme != "https" or final_url.hostname != "download.geofabrik.de":
                raise SystemExit("OSM download redirected outside the approved Geofabrik host")
            while chunk := source.read(1024 * 1024):
                output.write(chunk)
        if checksum(temporary) != rule["sha256"]:
            raise SystemExit("Downloaded PBF checksum mismatch; publication refused")
        temporary.rename(target)
        write_acquisition_manifest(
            rule,
            target,
            acquisition_manifest,
            status="acquired_and_verified",
            acquired_at=acquired_at,
        )
        print("Pinned PBF acquired and checksum verified")
        return target
    finally:
        temporary.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--contract", type=Path)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()

    profile_contract = ROOT / PROFILE_SOURCE_CONTRACT
    contract_path = args.contract
    if contract_path is None:
        contract_path = (
            profile_contract
            if profile_contract.is_file()
            else ROOT / DEFAULT_SOURCE_CONTRACT
        )
    elif not contract_path.is_absolute():
        contract_path = ROOT / contract_path
    output_dir = args.output_dir
    if not output_dir.is_absolute():
        output_dir = ROOT / output_dir
    try:
        rule = validate_osm_source_contract(contract_path)
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc
    acquire_osm_source(rule, output_dir, verify_only=args.verify_only)


if __name__ == "__main__":
    main()
