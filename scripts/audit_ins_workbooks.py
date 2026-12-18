#!/usr/bin/env python3
"""Audit official INS workbooks without changing their values or grain."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
from collections.abc import Iterable
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _nonempty(value: Any) -> bool:
    return value is not None and str(value).strip() != ""


def _column_semantics(header: str, values: list[Any]) -> dict[str, Any]:
    text = header.lower()
    nonempty = [value for value in values if _nonempty(value)]
    numeric = [
        value
        for value in nonempty
        if isinstance(value, (int, float)) and not isinstance(value, bool)
    ]
    percentage_hint = (
        "%" in text or "pourcentage" in text or "taux" in text or "part" in text
    )
    return {
        "sample_type": "numeric"
        if numeric and len(numeric) >= len(nonempty) / 2
        else "text",
        "percentage_semantics": percentage_hint,
        "unit_hint": "%"
        if percentage_hint
        else "count"
        if any(
            word in text
            for word in ("nombre", "population", "ménage", "logement", "count")
        )
        else None,
    }


def _grain_from_columns(columns: list[str]) -> tuple[str | None, list[str]]:
    text = " ".join(columns).lower()
    warnings: list[str] = []
    if any(
        token in text for token in ("code_imada", "code_secteur", "secteur", "imada")
    ):
        grain = "imada"
    elif "code_delegation" in text or "délégation" in text or "delegation" in text:
        grain = "delegation"
    elif "code_gouv" in text or "gouvernorat" in text:
        grain = "governorate"
    else:
        grain = None
        warnings.append("grain_not_determined_from_columns")
    if grain is not None and not any("code" in column.lower() for column in columns):
        warnings.append("grain_detected_without_explicit_code_column")
    return grain, warnings


def audit_rows(rows: Iterable[Iterable[Any]]) -> dict[str, Any]:
    materialized = [list(row) for row in rows]
    header_index = next(
        (
            index
            for index, row in enumerate(materialized)
            if sum(_nonempty(cell) for cell in row) >= 3
        ),
        None,
    )
    if header_index is None:
        return {
            "header_row": None,
            "total_rows": 0,
            "columns": [],
            "warnings": ["empty_sheet"],
        }
    header = [
        str(cell).strip() if _nonempty(cell) else f"column_{index + 1}"
        for index, cell in enumerate(materialized[header_index])
    ]
    data_rows = [
        row
        for row in materialized[header_index + 1 :]
        if any(_nonempty(cell) for cell in row)
    ]
    row_keys = [
        tuple(row[index] if index < len(row) else None for index in range(len(header)))
        for row in data_rows
    ]
    duplicate_count = len(row_keys) - len(set(row_keys))
    column_values = [
        [row[index] if index < len(row) else None for row in data_rows]
        for index in range(len(header))
    ]
    semantics = {
        column: _column_semantics(column, values)
        for column, values in zip(header, column_values)
    }
    code_columns = [
        column for column in header if re.search(r"code|cod|id", column, re.IGNORECASE)
    ]
    french_name_columns = [
        column
        for column in header
        if re.search(
            r"nom|libell|gouvernorat|délégation|secteur|région", column, re.IGNORECASE
        )
    ]
    arabic_name_columns = [
        column
        for column in header
        if any(part in column.lower() for part in ("arab", "arabe")) or "ع" in column
    ]
    category_columns = [
        column
        for column in header
        if re.search(
            r"type|catégorie|categorie|mode|classe|tranche|source|raccordement",
            column,
            re.IGNORECASE,
        )
    ]
    grain, grain_warnings = _grain_from_columns(header)
    percentage_columns = [
        column for column, info in semantics.items() if info["percentage_semantics"]
    ]
    percentage_sum_checks: list[dict[str, Any]] = []
    for index, row in enumerate(data_rows):
        values = [
            row[header.index(column)]
            for column in percentage_columns
            if header.index(column) < len(row)
        ]
        numeric_values = [
            float(value)
            for value in values
            if isinstance(value, (int, float)) and math.isfinite(value)
        ]
        if len(numeric_values) >= 2:
            total = sum(numeric_values)
            if 99.0 <= total <= 101.0:
                percentage_sum_checks.append(
                    {
                        "row": index + header_index + 2,
                        "sum": round(total, 6),
                        "status": "pass",
                    }
                )
    national_rows = [
        index + header_index + 2
        for index, row in enumerate(data_rows)
        if any(
            re.search(r"national|tunisie|total", str(value), re.IGNORECASE)
            for value in row
            if _nonempty(value)
        )
    ]
    code_values = [
        str(row[header.index(column)]).strip()
        for column in code_columns
        for row in data_rows
        if header.index(column) < len(row) and _nonempty(row[header.index(column)])
    ]
    joinable_code_count = sum(
        bool(re.fullmatch(r"(?:TN)?\d{2,8}", value, re.IGNORECASE))
        for value in code_values
    )
    warnings = list(grain_warnings)
    if duplicate_count:
        warnings.append("duplicate_rows_present")
    if code_values and joinable_code_count < len(code_values):
        warnings.append("some_geographic_codes_do_not_match_stage2_shape")
    return {
        "header_row": header_index + 1,
        "dimensions": {
            "rows_including_preamble": len(materialized),
            "columns": len(header),
        },
        "total_rows": len(data_rows),
        "columns": header,
        "column_semantics": semantics,
        "geographic_grain": grain,
        "geographic_code_columns": code_columns,
        "french_name_columns": french_name_columns,
        "arabic_name_columns": arabic_name_columns,
        "category_columns": category_columns,
        "missing_by_column": {
            column: sum(not _nonempty(value) for value in values)
            for column, values in zip(header, column_values)
        },
        "duplicate_row_count": duplicate_count,
        "national_or_summary_rows": national_rows,
        "percentage_sum_checks": percentage_sum_checks[:100],
        "joinability": {
            "code_value_count": len(code_values),
            "stage2_shape_match_count": joinable_code_count,
            "unmatched_shape_count": len(code_values) - joinable_code_count,
            "status": "review"
            if code_values and joinable_code_count < len(code_values)
            else "candidate",
        },
        "warnings": warnings,
    }


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def audit_workbook(
    path: Path, source_url: str | None = None, acquisition: dict[str, Any] | None = None
) -> dict[str, Any]:
    from openpyxl import load_workbook

    workbook = load_workbook(path, read_only=True, data_only=True)
    sheets = {
        sheet.title: audit_rows(sheet.iter_rows(values_only=True))
        for sheet in workbook.worksheets
    }
    return {
        "filename": path.name,
        "source_url": source_url,
        "sha256": _sha256(path),
        "size_bytes": path.stat().st_size,
        "acquisition_timestamp": acquisition.get("acquired_at")
        if acquisition
        else None,
        "publication_revision": acquisition.get("publication_revision")
        if acquisition
        else None,
        "geographic_grains_discovered": sorted(
            {
                item["geographic_grain"]
                for item in sheets.values()
                if item.get("geographic_grain")
            }
        ),
        "sheets": sheets,
    }


def audit_workbooks(
    paths: list[Path], acquisition_manifest: dict[str, Any] | None = None
) -> dict[str, Any]:
    manifest_by_filename = {
        item["filename"]: item
        for item in (acquisition_manifest or {}).get("workbooks", [])
    }
    return {
        "schema_version": 2,
        "audited_at": datetime.now(timezone.utc).isoformat(),
        "workbooks": [
            audit_workbook(
                path,
                manifest_by_filename.get(path.name, {}).get("source_url"),
                manifest_by_filename.get(path.name),
            )
            for path in paths
        ],
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Audit INS XLSX structure, semantics, and joinability"
    )
    parser.add_argument("workbooks", nargs="+", type=Path)
    parser.add_argument("--acquisition-manifest", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    manifest = (
        json.loads(args.acquisition_manifest.read_text(encoding="utf-8"))
        if args.acquisition_manifest
        else None
    )
    encoded = (
        json.dumps(
            audit_workbooks(args.workbooks, manifest), ensure_ascii=False, indent=2
        )
        + "\n"
    )
    if args.output:
        args.output.write_text(encoded, encoding="utf-8")
    else:
        print(encoded, end="")


if __name__ == "__main__":
    main()
