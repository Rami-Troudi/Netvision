#!/usr/bin/env python3
"""Publish defensible INS 2014 to current INS 2024 growth metrics.

The 2014 workbook does not expose geographic codes. Its names are therefore
used only to discover candidates in the versioned previous geometry. A metric
is publishable only after the candidate has a one-to-one spatial relationship
with the current polygon; a name match by itself is never a publication rule.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import hashlib
import json
import os
import re
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import asyncpg
from openpyxl import load_workbook
from shapely.geometry import shape
from shapely.strtree import STRtree

EXPECTED_SHA256 = "b58de7635bcdeb5a5d48acf6eeda2223535513a2379d3c836e2b03f428f79fc4"
DERIVATION_VERSION = "stage7-ins-growth-v2-crosswalk"
ADMIN_REVISION = "stage7-admin-rgph2024-reconciled-v1"
HISTORICAL_GEOMETRY_REVISION = "stage2-admin-2022-provisional-v1"
SOURCE_URL = "https://ins.tn/sites/default/files-ftp3/files/2021-03/fr_population_logement_menages_par_secteurs_2014.xlsx"

EXACT_STABLE_CODE = "EXACT_STABLE_CODE"
OFFICIAL_SUCCESSOR = "OFFICIAL_SUCCESSOR"
SPATIAL_ONE_TO_ONE = "SPATIAL_ONE_TO_ONE"
SPATIAL_SPLIT = "SPATIAL_SPLIT"
SPATIAL_MERGE = "SPATIAL_MERGE"
AMBIGUOUS = "AMBIGUOUS"
UNAVAILABLE = "UNAVAILABLE"
PUBLISHABLE_METHODS = {EXACT_STABLE_CODE, OFFICIAL_SUCCESSOR, SPATIAL_ONE_TO_ONE}


def normalized_name(value: object) -> str:
    raw = str(value or "").replace("’", "'")
    text = unicodedata.normalize("NFKD", raw).encode("ascii", "ignore").decode("ascii").casefold()
    text = re.sub(r"^(gouvernorat|delegation)\s+(de|du|d')\s*", "", text)
    tokens = re.sub(r"[^a-z0-9]+", " ", text).strip().split()
    return " ".join(token for token in tokens if token not in {"de", "du", "el", "la", "le", "les", "l"})


def growth_metrics(population_2014: float | None, population_2024: float | None) -> dict[str, float | None]:
    if population_2014 is None or population_2024 is None or population_2014 <= 0:
        return {"population_change_2014_2024": None, "population_growth_pct_2014_2024": None, "population_cagr_pct_2014_2024": None}
    ratio = population_2024 / population_2014
    return {
        "population_change_2014_2024": population_2024 - population_2014,
        "population_growth_pct_2014_2024": (ratio - 1) * 100,
        "population_cagr_pct_2014_2024": (ratio ** (1 / 10) - 1) * 100,
    }


def measure_growth(base: float | None, current: float | None, prefix: str) -> dict[str, float | None]:
    if base is None or current is None or base <= 0:
        return {f"{prefix}_change_2014_2024": None, f"{prefix}_growth_pct_2014_2024": None, f"{prefix}_cagr_pct_2014_2024": None}
    ratio = current / base
    return {
        f"{prefix}_change_2014_2024": current - base,
        f"{prefix}_growth_pct_2014_2024": (ratio - 1) * 100,
        f"{prefix}_cagr_pct_2014_2024": (ratio ** (1 / 10) - 1) * 100,
    }


def classify_crosswalk(
    old_candidates: list[str],
    old_to_current: dict[str, list[str]],
    current_to_old: dict[str, list[str]],
) -> tuple[str, str | None]:
    """Classify a candidate relationship without using names as proof."""
    if len(old_candidates) != 1:
        return (AMBIGUOUS if old_candidates else UNAVAILABLE), None
    old_code = old_candidates[0]
    current_candidates = old_to_current.get(old_code, [])
    if not current_candidates:
        return UNAVAILABLE, None
    if len(current_candidates) > 1:
        return SPATIAL_SPLIT, None
    current_code = current_candidates[0]
    if len(current_to_old.get(current_code, [])) > 1:
        return SPATIAL_MERGE, None
    if old_code == current_code:
        return EXACT_STABLE_CODE, current_code
    return SPATIAL_ONE_TO_ONE, current_code


def parse_sector_rows(path: Path) -> list[dict[str, object]]:
    workbook = load_workbook(path, read_only=True, data_only=True)
    worksheet = workbook[workbook.sheetnames[0]]
    governorate: str | None = None
    delegation: str | None = None
    sectors: list[dict[str, object]] = []
    for row_number, row in enumerate(worksheet.iter_rows(min_row=5, values_only=True), start=5):
        name = str(row[0] or "").strip()
        normalized = normalized_name(name)
        if not normalized:
            continue
        folded = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii").casefold()
        if folded.startswith("gouvernorat"):
            governorate, delegation = normalized, None
            continue
        if folded.startswith("delegation"):
            delegation = normalized
            continue
        if governorate and delegation and row[11] is not None:
            sectors.append({
                "row_number": row_number,
                "governorate": governorate,
                "delegation": delegation,
                "sector": normalized,
                "source_name": name,
                "population_2014": float(row[11]),
                "households_2014": float(row[14]) if row[14] is not None else None,
                "dwellings_2014": float(row[15]) if row[15] is not None else None,
            })
    workbook.close()
    return sectors


def load_previous_imadas(path: Path) -> list[dict[str, Any]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    return [
        {
            "code": str(feature["properties"]["adm4_pcode"]),
            "name": str(feature["properties"].get("adm4_name") or ""),
            "parent_code": str(feature["properties"].get("adm3_pcode") or ""),
            "geometry": shape(feature["geometry"]),
        }
        for feature in payload.get("features", [])
    ]


def build_geometry_crosswalk(
    previous: list[dict[str, Any]],
    current: list[dict[str, Any]],
) -> tuple[dict[str, list[str]], dict[str, list[str]], dict[str, dict[str, float]]]:
    current_geometries = [row["geometry"] for row in current if row["geometry"] is not None]
    current_rows = [row for row in current if row["geometry"] is not None]
    tree = STRtree(current_geometries)
    old_to_current: dict[str, list[str]] = {}
    overlap_ratios: dict[str, dict[str, float]] = {}
    for row in previous:
        geometry = row["geometry"]
        if geometry.is_empty:
            old_to_current[row["code"]] = []
            continue
        old_area = max(geometry.area, 1e-12)
        candidates: list[str] = []
        ratios: dict[str, float] = {}
        for index in tree.query(geometry):
            current_row = current_rows[int(index)]
            intersection_area = geometry.intersection(current_row["geometry"]).area
            if intersection_area > max(old_area * 1e-9, 1e-12):
                code = str(current_row["code"])
                candidates.append(code)
                ratios[code] = intersection_area / old_area
        old_to_current[row["code"]] = sorted(set(candidates))
        overlap_ratios[row["code"]] = ratios
    current_to_old: dict[str, list[str]] = defaultdict(list)
    for old_code, current_codes in old_to_current.items():
        for current_code in current_codes:
            current_to_old[current_code].append(old_code)
    return old_to_current, dict(current_to_old), overlap_ratios


def write_crosswalk(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fieldnames = ["source_row", "source_name", "previous_code", "current_code", "method", "overlap_ratio", "notes"]
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


async def publish(db_url: str, workbook_path: Path, dry_run: bool, crosswalk_path: Path) -> int:
    checksum = hashlib.sha256(workbook_path.read_bytes()).hexdigest()
    if checksum != EXPECTED_SHA256:
        raise ValueError(f"Unexpected INS 2014 workbook checksum: {checksum}")
    sectors = parse_sector_rows(workbook_path)
    previous = load_previous_imadas(Path("data/stage2/provisional/imadas.geojson"))
    connection = await asyncpg.connect(db_url)
    try:
        rows = await connection.fetch(
            """SELECT code, parent_code, name_fr, ST_AsGeoJSON(geom) AS geometry
               FROM stage2.admin_unit WHERE admin_level = 'imada' ORDER BY code"""
        )
        current = [
            {**dict(row), "geometry": shape(json.loads(row["geometry"])) if row["geometry"] else None}
            for row in rows
        ]
        old_to_current, current_to_old, overlap_ratios = build_geometry_crosswalk(previous, current)
        previous_by_parent_name = {}
        previous_delegations = {row["code"]: row for row in await connection.fetch(
            "SELECT code, name_fr, parent_code FROM stage2.admin_unit_history WHERE revision = $1 AND admin_level = 'delegation'",
            HISTORICAL_GEOMETRY_REVISION,
        )}
        for row in previous:
            parent = previous_delegations.get(row["parent_code"])
            key = (normalized_name(parent["name_fr"]) if parent else "", normalized_name(row["name"]))
            previous_by_parent_name.setdefault(key, []).append(row["code"])
        previous_by_name: dict[str, list[str]] = defaultdict(list)
        for row in previous:
            previous_by_name[normalized_name(row["name"])].append(row["code"])

        current_by_code = {str(row["code"]): row for row in current}
        crosswalk_rows: list[dict[str, Any]] = []
        source_to_current: dict[str, dict[str, Any]] = {}
        method_counts: Counter[str] = Counter()
        for source in sectors:
            key = (str(source["delegation"]), str(source["sector"]))
            candidates = previous_by_parent_name.get(key, [])
            if not candidates:
                candidates = previous_by_name.get(str(source["sector"]), [])
            method, current_code = classify_crosswalk(candidates, old_to_current, current_to_old)
            ratio = None
            if len(candidates) == 1 and current_code:
                ratio = overlap_ratios.get(candidates[0], {}).get(current_code)
            note = "Name used only to discover the versioned previous geometry candidate."
            if method in PUBLISHABLE_METHODS and current_code:
                source_to_current[current_code] = source
            else:
                note += " No one-to-one spatial correspondence; metric withheld."
            method_counts[method] += 1
            crosswalk_rows.append({
                "source_row": source["row_number"],
                "source_name": source["source_name"],
                "previous_code": candidates[0] if len(candidates) == 1 else "",
                "current_code": current_code or "",
                "method": method,
                "overlap_ratio": ratio if ratio is not None else "",
                "notes": note,
            })

        current_rows = await connection.fetch(
            """SELECT a.code, max(v.value) FILTER (WHERE v.indicator_id = 'population_total') AS population_2024,
                      max(v.value) FILTER (WHERE v.indicator_id = 'households_total') AS households_2024,
                      max(v.value) FILTER (WHERE v.indicator_id = 'dwellings_total') AS dwellings_2024
               FROM stage2.admin_unit a
               LEFT JOIN stage4.ins_value v
                 ON regexp_replace(v.admin_code, '^TN', '') = substring(a.code from 3)
                AND v.source_admin_level = a.admin_level
               WHERE a.admin_level = 'imada'
               GROUP BY a.code"""
        )
        current_values = {str(row["code"]): dict(row) for row in current_rows}
        diagnostics = {
            "source_rows": len(sectors),
            "publishable_spatial_rows": sum(method_counts[method] for method in PUBLISHABLE_METHODS),
            "method_counts": dict(method_counts),
            "workbook_sha256": checksum,
            "source_url": SOURCE_URL,
            "historical_geometry_revision": HISTORICAL_GEOMETRY_REVISION,
            "current_admin_revision": ADMIN_REVISION,
        }
        write_crosswalk(crosswalk_path, crosswalk_rows)
        print(json.dumps(diagnostics, ensure_ascii=False), flush=True)
        if dry_run:
            return diagnostics["publishable_spatial_rows"]

        labels = {
            "population_change_2014_2024": ("Variation de population 2014–2024", "habitants", "population"),
            "population_growth_pct_2014_2024": ("Croissance de population 2014–2024", "%", "population"),
            "population_cagr_pct_2014_2024": ("Croissance annuelle moyenne 2014–2024", "%/an", "population"),
            "households_change_2014_2024": ("Variation des ménages 2014–2024", "ménages", "households"),
            "households_growth_pct_2014_2024": ("Croissance des ménages 2014–2024", "%", "households"),
            "households_cagr_pct_2014_2024": ("Croissance annuelle moyenne des ménages", "%/an", "households"),
            "dwellings_change_2014_2024": ("Variation des logements 2014–2024", "logements", "dwellings"),
            "dwellings_growth_pct_2014_2024": ("Croissance des logements 2014–2024", "%", "dwellings"),
            "dwellings_cagr_pct_2014_2024": ("Croissance annuelle moyenne des logements", "%/an", "dwellings"),
        }
        generated_at = datetime.now(timezone.utc)
        records: list[tuple[object, ...]] = []
        for code in current_by_code:
            source = source_to_current.get(code)
            current_value = current_values.get(code, {})
            measures = {
                **measure_growth(source.get("population_2014") if source else None, current_value.get("population_2024"), "population"),
                **measure_growth(source.get("households_2014") if source else None, current_value.get("households_2024"), "households"),
                **measure_growth(source.get("dwellings_2014") if source else None, current_value.get("dwellings_2024"), "dwellings"),
            }
            crosswalk = next((row for row in crosswalk_rows if row["current_code"] == code and row["method"] in PUBLISHABLE_METHODS), None)
            method = crosswalk["method"] if crosswalk else UNAVAILABLE
            for metric_id, value in measures.items():
                available = value is not None and method in PUBLISHABLE_METHODS
                details = {
                    **diagnostics,
                    "crosswalk_method": method,
                    "source_row": crosswalk["source_row"] if crosswalk else None,
                    "source_sector_name": crosswalk["source_name"] if crosswalk else None,
                    "population_2014": source.get("population_2014") if source else None,
                    "population_2024": current_value.get("population_2024"),
                    "households_2014": source.get("households_2014") if source else None,
                    "households_2024": current_value.get("households_2024"),
                    "dwellings_2014": source.get("dwellings_2014") if source else None,
                    "dwellings_2024": current_value.get("dwellings_2024"),
                }
                records.append((
                    metric_id, code, "imada", labels[metric_id][0], "demographics", value if available else None,
                    labels[metric_id][1], "available" if available else "unavailable", "provisional_derived",
                    "INS RGPH 2014 + INS RGPH 2024", "2014–2024", "ins-rgph2014-2024-growth-v2",
                    1.0 if available else 0.0,
                    None if available else "Cross-year spatial crosswalk is not defensible for this unit.",
                    DERIVATION_VERSION, json.dumps(details, ensure_ascii=False), generated_at, ADMIN_REVISION,
                ))
        async with connection.transaction():
            await connection.execute("DELETE FROM stage4.stage7_metric_public WHERE derivation_version = $1", DERIVATION_VERSION)
            await connection.executemany(
                """INSERT INTO stage4.stage7_metric_public
                (metric_id, admin_code, admin_level, label, theme, value, unit, value_status,
                 authority_category, dataset, reference_date, dataset_revision, coverage_ratio,
                 limitation, derivation_version, provenance_details, generated_at, admin_revision)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18)""",
                records,
            )
        print(f"Published {len(records):,} derived INS growth rows.")
        return len(records)
    finally:
        await connection.close()


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-url", default=os.environ.get("DATABASE_URL", "postgresql://smart_capex:smart_capex@localhost:5432/smart_capex"))
    parser.add_argument("--workbook", type=Path, default=Path("external/phase7/ins2014/ins-rgph2014-secteurs.xlsx"))
    parser.add_argument("--crosswalk-out", type=Path, default=Path("external/phase7/admin/crosswalk_2014_2024.csv"))
    parser.add_argument("--dry-run", action="store_true")
    arguments = parser.parse_args()
    await publish(arguments.db_url, arguments.workbook, arguments.dry_run, arguments.crosswalk_out)


if __name__ == "__main__":
    asyncio.run(main())
