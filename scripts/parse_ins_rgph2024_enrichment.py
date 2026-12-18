#!/usr/bin/env python3
"""Parse official INS RGPH 2024 sector workbooks into importable indicators."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any

from openpyxl import load_workbook

SOURCES = {
    "dwellings_total": (
        "Nombre de Logements par Secteurs.xlsx",
        "Logements_Totaux",
        "Total des logements",
    ),
    "dwellings_occupied": (
        "Nombre de Logements par Secteurs.xlsx",
        "Logements_Habités",
        "Logements habités",
    ),
    "households_total": (
        "Nombre de menages par Secteurs.xlsx",
        "menage_total",
        "Total des ménages",
    ),
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _stage2_codes(stage2_path: Path) -> set[str]:
    payload = json.loads(stage2_path.read_text(encoding="utf-8"))
    return {
        str(feature.get("properties", {}).get("adm4_pcode", "")).removeprefix("TN")
        for feature in payload.get("features", [])
    }


def parse_indicator(
    indicator_id: str,
    source_path: Path,
    source_url: str,
    value_column: str,
    label: str,
    stage2_codes: set[str],
) -> dict[str, Any]:
    workbook = load_workbook(source_path, read_only=True, data_only=True)
    sheet_name = "Logements" if "Logements" in workbook.sheetnames else "Ménages"
    sheet = workbook[sheet_name]
    header = next(sheet.iter_rows(values_only=True))
    columns = [str(value).strip() if value is not None else "" for value in header]
    code_index = columns.index("Code_Secteur")
    name_index = columns.index("Secteurs")
    value_index = columns.index(value_column)
    parent_gov_index = columns.index("Code_Gouvernorat")
    parent_del_index = columns.index("Code_Delegation")
    values: dict[str, dict[str, Any]] = {}
    for row in sheet.iter_rows(min_row=2, values_only=True):
        code_value = row[code_index] if code_index < len(row) else None
        if code_value is None:
            continue
        code = str(code_value).strip().removesuffix(".0")
        raw_value = row[value_index] if value_index < len(row) else None
        if raw_value is None:
            continue
        record = values.setdefault(
            code,
            {
                "admin_code": code,
                "source_code": code,
                "source_name": str(row[name_index]).strip(),
                "source_parent_code": str(row[parent_del_index])
                .strip()
                .removesuffix(".0"),
                "source_delegation_code": str(row[parent_del_index])
                .strip()
                .removesuffix(".0"),
                "source_governorate_code": str(row[parent_gov_index])
                .strip()
                .removesuffix(".0"),
                "match_status": "exact_code" if code in stage2_codes else "unmatched",
                "value": 0.0,
            },
        )
        record["value"] += float(raw_value)
    normalized_values = sorted(
        [{**record, "value": round(record["value"], 4)} for record in values.values()],
        key=lambda record: record["admin_code"],
    )
    payload = {
        "indicator_id": indicator_id,
        "label": label,
        "theme": "housing",
        "unit": "dwellings" if indicator_id.startswith("dwellings") else "households",
        "admin_level": "imada",
        "reference_year": 2024,
        "raw_source_sha256": sha256(source_path),
        "source_url": source_url,
        "source_file": source_path.name,
        "description": f"Donnée officielle INS RGPH 2024 publiée au niveau des secteurs (imadas): {label}.",
        "values": normalized_values,
    }
    canonical = json.dumps(
        payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    )
    payload["normalized_payload_sha256"] = hashlib.sha256(
        canonical.encode("utf-8")
    ).hexdigest()
    return payload


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Parse official INS RGPH 2024 sector counts"
    )
    parser.add_argument("--input", type=Path, default=Path("external/phase7/ins"))
    parser.add_argument(
        "--output", type=Path, default=Path("external/phase7/ins/parsed")
    )
    parser.add_argument(
        "--stage2", type=Path, default=Path("data/stage2/provisional/imadas.geojson")
    )
    parser.add_argument("--acquisition-manifest", type=Path)
    args = parser.parse_args()
    manifest_path = (
        args.acquisition_manifest or args.input / "acquisition_manifest.json"
    )
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    source_urls = {
        item["filename"]: item.get("source_url", "")
        for item in manifest["workbooks"]
        if item.get("status", "acquired") == "acquired"
    }
    stage2_codes = _stage2_codes(args.stage2)
    args.output.mkdir(parents=True, exist_ok=True)
    for indicator_id, (filename, value_column, label) in SOURCES.items():
        source_path = args.input / filename
        if filename not in source_urls or not source_path.exists():
            raise FileNotFoundError(f"No verified acquisition for {filename}")
        payload = parse_indicator(
            indicator_id,
            source_path,
            source_urls[filename],
            value_column,
            label,
            stage2_codes,
        )
        target = args.output / f"ins_{indicator_id}.json"
        target.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(
            f"wrote {target} rows={len(payload['values'])} sha={payload['raw_source_sha256']}"
        )


if __name__ == "__main__":
    main()
