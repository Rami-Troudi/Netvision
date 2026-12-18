#!/usr/bin/env python3
"""Validate the tracked Stage 7 rebuild contract without acquiring data."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

REQUIRED_INPUT_KEYS = {
    "id",
    "provider",
    "source_url",
    "release",
    "authority",
    "license",
    "required",
    "expected_sha256",
    "checksum_source",
    "inputs",
    "outputs",
    "database_revision",
    "artifact_ids",
    "manifest",
    "acquisition",
    "responsible_command",
}
SECRET_MARKERS = re.compile(
    r"(password|secret|token|private[_-]?key|access[_-]?key)", re.IGNORECASE
)
SCRIPT_REFERENCES = re.compile(r"\b((?:scripts|data)/[A-Za-z0-9_./-]+\.(?:py|sh))\b")


def validate(path: Path, repo_root: Path | None = None) -> list[str]:
    errors: list[str] = []
    root = (repo_root or Path.cwd()).resolve()
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return [f"cannot read manifest: {exc}"]

    if payload.get("schema_version") != 1:
        errors.append("schema_version must be 1")
    if payload.get("contract") != "smart-capex-stage7-rebuild-v1":
        errors.append("unexpected contract identifier")
    if not isinstance(payload.get("database_revision"), str) or not payload.get("database_revision"):
        errors.append("database_revision must be a non-empty string")
    if not isinstance(payload.get("artifact_ids"), list) or not payload.get("artifact_ids"):
        errors.append("artifact_ids must be a non-empty list")
    inputs = payload.get("public_inputs")
    if not isinstance(inputs, list) or not inputs:
        errors.append("public_inputs must be a non-empty list")
        inputs = []
    ids: set[str] = set()
    for item in inputs:
        if not isinstance(item, dict):
            errors.append("each public input must be an object")
            continue
        missing = REQUIRED_INPUT_KEYS - item.keys()
        if missing:
            errors.append(f"{item.get('id', '<unknown>')} missing keys: {sorted(missing)}")
        item_id = item.get("id")
        if not isinstance(item_id, str) or not item_id:
            errors.append("every public input requires a non-empty id")
        elif item_id in ids:
            errors.append(f"duplicate public input id: {item_id}")
        else:
            ids.add(item_id)
        if not isinstance(item.get("inputs"), list) or not item["inputs"]:
            errors.append(f"{item_id} inputs must be a non-empty list")
        if not isinstance(item.get("outputs"), list) or not item["outputs"]:
            errors.append(f"{item_id} outputs must be a non-empty list")
        if not isinstance(item.get("artifact_ids"), list):
            errors.append(f"{item_id} artifact_ids must be a list")
        expected_sha = item.get("expected_sha256")
        if expected_sha is not None and (not isinstance(expected_sha, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_sha)):
            errors.append(f"{item_id} expected_sha256 must be null or a lowercase SHA-256")
        for key, value in item.items():
            if key in {"credentials", "responsible_command"}:
                continue
            if isinstance(value, str) and SECRET_MARKERS.search(value):
                errors.append(f"secret-looking field in public input {item_id}: {value}")
        for field in ("acquisition", "responsible_command"):
            command = item.get(field)
            if not isinstance(command, str):
                continue
            for reference in SCRIPT_REFERENCES.findall(command):
                script_path = (root / reference).resolve()
                if not script_path.is_relative_to(root) or not script_path.is_file():
                    errors.append(
                        f"{item_id} references missing or out-of-repository script: {reference}"
                    )

    order = payload.get("publication_order")
    if not isinstance(order, list) or len(order) < 5 or not all(isinstance(x, str) for x in order):
        errors.append("publication_order must contain at least five string steps")
    confidential = payload.get("confidential_inputs", {}).get("orange", {})
    if confidential.get("required") is not False:
        errors.append("Orange must remain optional in the tracked contract")
    if confidential.get("environment") != "SMART_CAPEX_ORANGE_DATA_DIR":
        errors.append("Orange environment contract is missing or changed")
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path, default=Path("config/rebuild/stage7-manifest.json"), nargs="?")
    parser.add_argument("--root", type=Path, default=Path.cwd())
    args = parser.parse_args()
    errors = validate(args.manifest, repo_root=args.root)
    if errors:
        for error in errors:
            print(f"rebuild manifest: ERROR: {error}")
        return 1
    print(f"rebuild manifest: PASS ({args.manifest})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
