#!/usr/bin/env python3
"""Refresh parsed INS payloads against the current governed admin revision.

The source values are copied unchanged. Matching is code-first: current INS
codes become exact_code even when their polygon is unavailable. No fuzzy or
name-only match is promoted into the published payload.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
from pathlib import Path
from typing import Any

REVISION = "stage7-admin-rgph2024-reconciled-v1"


def canonical_hash(payload: dict[str, Any]) -> str:
    body = {key: value for key, value in payload.items() if key != "normalized_payload_sha256"}
    encoded = json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()


def load_current_codes(path: Path) -> tuple[set[str], dict[str, Any]]:
    codes: set[str] = set()
    counts: dict[str, int] = {}
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            numeric = row["numeric_code"]
            codes.add(numeric)
            counts[row["level"]] = counts.get(row["level"], 0) + 1
    return codes, counts


def refresh(source_dir: Path, output_dir: Path, hierarchy_path: Path) -> dict[str, Any]:
    current_codes, counts = load_current_codes(hierarchy_path)
    output_dir.mkdir(parents=True, exist_ok=True)
    summary: dict[str, Any] = {"revision": REVISION, "current_counts": counts, "files": []}
    for source_path in sorted(source_dir.glob("ins_*.json")):
        payload = json.loads(source_path.read_text(encoding="utf-8"))
        exact = 0
        unavailable = 0
        for value in payload.get("values", []):
            source_code = str(value.get("source_code") or value.get("admin_code") or "").removeprefix("TN")
            value["source_code"] = source_code
            value["admin_revision"] = REVISION
            if source_code in current_codes:
                value["admin_code"] = source_code
                value["mapped_stage2_code"] = source_code
                value["match_status"] = "exact_code"
                exact += 1
            else:
                value["admin_code"] = source_code
                value["mapped_stage2_code"] = None
                value["match_status"] = "unmatched"
                unavailable += 1
        payload["admin_revision"] = REVISION
        payload["reconciliation_audit"] = {
            "method": "stable_source_code_against_current_hierarchy",
            "name_only_match_promoted": False,
            "current_hierarchy_csv": "external/phase7/admin/current_hierarchy.csv",
            "current_counts": counts,
            "exact_code_rows": exact,
            "unavailable_code_rows": unavailable,
        }
        payload["normalized_payload_sha256"] = canonical_hash(payload)
        output_path = output_dir / source_path.name
        output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        summary["files"].append({"file": source_path.name, "exact_code_rows": exact, "unavailable_code_rows": unavailable})
    (output_dir / "reconciliation_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, default=Path("data/stage4/phase2/parsed"))
    parser.add_argument("--output-dir", type=Path, default=Path("external/phase7/admin/parsed"))
    parser.add_argument("--hierarchy", type=Path, default=Path("external/phase7/admin/current_hierarchy.csv"))
    args = parser.parse_args()
    print(json.dumps(refresh(args.source_dir, args.output_dir, args.hierarchy), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
