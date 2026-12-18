#!/usr/bin/env python3
"""Write a non-sensitive receipt for a completed Stage 7 rebuild."""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import subprocess
from datetime import datetime, timezone
from pathlib import Path

SOURCE_MANIFESTS = (
    "config/rebuild/stage7-manifest.json",
    "config/rebuild/gba-footprint-manifest.json",
    "analysis/reference/tunisia_road_semantic_sources.json",
    "data/stage4/phase3/osm_source_contract.json",
    "data/stage4/phase3/gba-footprint-manifest.json",
    "data/stage4/phase2/manifests/ins_source_manifest.json",
    "data/stage4/phase2/manifests/ghsl_source_manifest.json",
    "data/stage4/phase2/manifests/worldcover_source_manifest.json",
    "data/stage4/phase2/manifests/copdem_source_manifest.json",
    "data/stage4/phase3/osm_acquisition_manifest.json",
    "external/phase7/admin/source_manifest.json",
    "external/phase7/admin/ministry_acquisition_manifest.json",
    "external/phase7/ins2014/acquisition_manifest.json",
    "external/phase7/ins/acquisition_manifest.json",
    "external/phase7/gba/footprint_acquisition_manifest.json",
    "external/phase7/gba/height_pipeline_manifest.json",
)
GENERATED_ARTIFACTS = (
    "external/phase7/admin/current_hierarchy.geojson",
    "external/phase7/derived/ins_constrained_population_2024.tif",
    "data/stage4/phase2/final/stage4-ghsl-pop-2025-v1.tif",
    "data/stage4/phase2/final/stage4-ghsl-builts-2025-v1.tif",
    "data/stage4/phase2/final/stage4-ghsl-smod-2025-v2.tif",
    "data/stage4/phase2/final/stage4-esa-worldcover-2021-v1.tif",
    "data/stage4/phase2/final/stage4-copdem-glo30-v1.tif",
    "external/phase7/terrain/elevation_m.tif",
    "external/phase7/terrain/slope_degrees.tif",
    "external/phase7/terrain/local_relief_m.tif",
    "external/phase7/terrain/riley_tri_m.tif",
    "data/stage4/phase2/work/ghsl_population_dots.csv.gz",
    "data/stage4/phase2/work/ghsl_population_dots.csv.manifest.json",
    "external/phase7/derived/population_h3_manifest.json",
)


def sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def checksums(
    root: Path, paths: tuple[str, ...], *, data_root: Path | None = None
) -> dict[str, str]:
    data_root = data_root or root
    return {
        path: sha256((root if path.startswith(("config/", "analysis/")) else data_root) / path)
        for path in paths
        if ((root if path.startswith(("config/", "analysis/")) else data_root) / path).is_file()
    }


def command(args: list[str]) -> str:
    result = subprocess.run(args, capture_output=True, text=True, check=False)
    return (result.stdout or result.stderr).strip()


def capability(
    root: Path,
    name: str,
    *,
    required: bool,
    paths: tuple[str, ...],
    resume: str,
) -> dict[str, object]:
    missing = [path for path in paths if not (root / path).exists()]
    return {
        "status": "complete" if not missing else "deferred",
        "required": required,
        "paths": list(paths),
        "missing": missing,
        "resume": resume if missing else None,
    }


def capability_matrix(root: Path, *, orange_provided: bool) -> dict[str, dict[str, object]]:
    matrix = {
        "administrative_reference": capability(
            root,
            "administrative_reference",
            required=True,
            paths=("external/phase7/admin/current_hierarchy.geojson", "external/phase7/admin/source_manifest.json"),
            resume="make rebuild-stage7 (administrative acquisition/reconciliation)",
        ),
        "ins_rgph2024": capability(
            root,
            "ins_rgph2024",
            required=True,
            paths=("external/phase7/admin/parsed",),
            resume="make rebuild-stage7 (INS parsing and current-revision import)",
        ),
        "public_rasters": capability(
            root,
            "public_rasters",
            required=True,
            paths=(
                "data/stage4/phase2/final/stage4-ghsl-pop-2025-v1.tif",
                "data/stage4/phase2/final/stage4-ghsl-builts-2025-v1.tif",
                "data/stage4/phase2/final/stage4-ghsl-smod-2025-v2.tif",
                "data/stage4/phase2/final/stage4-esa-worldcover-2021-v1.tif",
            ),
            resume="make rebuild-stage7 (pinned GHSL/WorldCover acquisition)",
        ),
        "constrained_population": capability(
            root,
            "constrained_population",
            required=True,
            paths=("external/phase7/derived/ins_constrained_population_2024.tif",),
            resume="make rebuild-stage7 (INS-constrained publication)",
        ),
        "population_dots": capability(
            root,
            "population_dots",
            required=True,
            paths=(
                "data/stage4/phase2/work/ghsl_population_dots.csv.gz",
                "data/stage4/phase2/work/ghsl_population_dots.csv.manifest.json",
            ),
            resume="make rebuild-stage7 (GHS-POP dot generation and ingestion)",
        ),
        "population_h3": capability(
            root,
            "population_h3",
            required=True,
            paths=("external/phase7/derived/population_h3_manifest.json",),
            resume="make rebuild-stage7 (canonical H3 publication)",
        ),
        "building_footprints": capability(
            root,
            "building_footprints",
            required=True,
            paths=("external/phase7/gba/footprint_acquisition_manifest.json",),
            resume="make rebuild-stage7 (GBA footprint acquisition)",
        ),
        "terrain": capability(
            root,
            "terrain",
            required=False,
            paths=(
                "external/phase7/terrain/elevation_m.tif",
                "external/phase7/terrain/slope_degrees.tif",
                "external/phase7/terrain/local_relief_m.tif",
                "external/phase7/terrain/riley_tri_m.tif",
            ),
            resume="export CDSE_S3_ACCESS_KEY/CDSE_S3_SECRET_KEY and rerun make rebuild-stage7",
        ),
        "gba_height": capability(
            root,
            "gba_height",
            required=False,
            paths=("external/phase7/gba/height_pipeline_manifest.json",),
            resume="provide the governed GBA height index/access and rerun make rebuild-stage7",
        ),
        "orange_private": {
            "status": "complete" if orange_provided else "not_provided",
            "required": False,
            "paths": [],
            "missing": [] if orange_provided else ["SMART_CAPEX_ORANGE_DATA_DIR"],
            "resume": None if orange_provided else "set SMART_CAPEX_ORANGE_DATA_DIR to an authorized external directory and rerun",
        },
    }
    parsed_dir = root / "external/phase7/admin/parsed"
    if not any(parsed_dir.glob("ins_*.json")):
        matrix["ins_rgph2024"].update(
            status="deferred",
            missing=["external/phase7/admin/parsed/ins_*.json"],
            resume="make rebuild-stage7 (INS parsing and current-revision import)",
        )

    for name, manifest_path, success_status in (
        ("building_footprints", "external/phase7/gba/footprint_acquisition_manifest.json", "ACQUIRED"),
    ):
        path = root / manifest_path
        if path.is_file():
            try:
                manifest = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                manifest = {}
            if manifest.get("acquisition_status") != success_status:
                matrix[name].update(status="deferred", missing=[manifest_path], resume="make rebuild-stage7 (GBA footprint acquisition)")

    height_manifest = root / "external/phase7/gba/height_pipeline_manifest.json"
    if height_manifest.is_file():
        try:
            height_payload = json.loads(height_manifest.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            height_payload = {}
        if height_payload.get("status") != "complete":
            matrix["gba_height"].update(status="deferred", missing=["external/phase7/gba/height_pipeline_manifest.json"], resume="provide the governed GBA height index/access and rerun make rebuild-stage7")

    for entry in matrix.values():
        paths = entry.get("paths", [])
        if paths and any(path.endswith("/") for path in paths):
            missing_dirs = [path for path in paths if not (root / path).is_dir()]
            if missing_dirs:
                entry["status"] = "deferred"
                entry["missing"] = missing_dirs
    return matrix


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("."))
    parser.add_argument("--data-root", type=Path)
    parser.add_argument("--output", type=Path, default=Path("external/phase7/rebuild-receipt.json"))
    parser.add_argument("--profile", default="public")
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--orange-provided", action="store_true")
    args = parser.parse_args()
    root = args.root.resolve()
    data_root = args.data_root.resolve() if args.data_root else root
    capabilities = capability_matrix(data_root, orange_provided=args.orange_provided)
    required_incomplete = [
        name for name, details in capabilities.items()
        if details["required"] and details["status"] != "complete"
    ]
    optional_incomplete = [
        name for name, details in capabilities.items()
        if not details["required"] and details["status"] != "complete"
    ]
    if required_incomplete or optional_incomplete:
        status = "BLOCKED" if args.strict and (required_incomplete or optional_incomplete) else "PARTIAL"
    else:
        status = "COMPLETE"
    payload = {
        "schema_version": 2,
        "contract": "smart-capex-stage7-rebuild-v1",
        "status": status,
        "profile": args.profile,
        "strict": args.strict,
        "git_sha": command(["git", "-C", str(root), "rev-parse", "HEAD"]),
        "completed_at": datetime.now(timezone.utc).isoformat(),
        "platform": platform.platform(),
        "tools": {
            "python": platform.python_version(),
            "node": command(["node", "--version"]),
            "docker_compose": command(["docker", "compose", "version"]),
            "uv": command(["uv", "--version"]),
        },
        "capabilities": capabilities,
        "incomplete_required_capabilities": required_incomplete,
        "incomplete_optional_capabilities": optional_incomplete,
        "database": {
            "admin_revision": "stage7-admin-rgph2024-reconciled-v1",
            "artifact_ids": [
                "stage7-ins-population-constrained-2024-v1",
                "stage4-ghsl-pop-2025-v1",
                "stage4-ghsl-builts-2025-v1",
                "stage4-ghsl-smod-2025-v2",
                "stage4-esa-worldcover-2021-v1",
                "stage7-population-h3-r7",
            ],
        },
        "source_manifest_sha256": checksums(root, SOURCE_MANIFESTS, data_root=data_root),
        "generated_artifact_sha256": checksums(data_root, GENERATED_ARTIFACTS),
        "confidential_orange": {
            "provided": args.orange_provided,
            "source_path_recorded": False,
        },
        "note": "Raw sources, credentials, and generated products remain outside Git.",
    }
    target = (data_root / args.output).resolve() if not args.output.is_absolute() else args.output
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".tmp")
    temporary.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    temporary.replace(target)
    print(f"wrote {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
