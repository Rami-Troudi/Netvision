#!/usr/bin/env python3
"""Import official INS RGPH 2024 housing workbooks into PostgreSQL.

Reads 6 official INS housing workbooks:
  - Pourcentage logements type.xlsx
  - Pourcentage logements date construction.xlsx
  - Pourcentage logements nombre pieces.xlsx
  - Pourcentage logements superficie.xlsx
  - Pourcentage logements mode occupation.xlsx
  - Pourcentage logements raccordement.xlsx

Each sheet 'Secteurs' contains 2,082 imada-grain sector records with 'Total' row percentages.
Values are verified against Stage 2 administrative units (imada grain).
Indicators are upserted to stage4.ins_indicator (theme: 'housing', unit: '%').
Values are upserted to stage4.ins_value.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import asyncpg
import openpyxl

SOURCE_DIR = Path("external/phase7/ins")

# The source contract is explicit per workbook.  The values in the currently
# acquired INS files are percentages on a 0..100 scale; values such as 0.4,
# 17 and 62 therefore remain 0.4, 17 and 62.  A fraction-scaled workbook may
# only be admitted when its schema declares that convention explicitly.
WORKBOOK_SCHEMAS: dict[str, dict[str, str]] = {
    "Pourcentage logements type.xlsx": {"value_scale": "percent_0_100", "family_id": "type_habitat", "family_label": "Type d’habitat"},
    "Pourcentage logements date construction.xlsx": {"value_scale": "percent_0_100", "family_id": "construction", "family_label": "Construction"},
    "Pourcentage logements nombre pieces.xlsx": {"value_scale": "percent_0_100", "family_id": "rooms_area", "family_label": "Pièces & superficie"},
    "Pourcentage logements superficie.xlsx": {"value_scale": "percent_0_100", "family_id": "rooms_area", "family_label": "Pièces & superficie"},
    "Pourcentage logements mode occupation.xlsx": {"value_scale": "percent_0_100", "family_id": "occupation", "family_label": "Occupation"},
    "Pourcentage logements raccordement.xlsx": {"value_scale": "percent_0_100", "family_id": "connection", "family_label": "Raccordement & équipement"},
}

COLUMN_MAPPINGS: dict[str, tuple[str, str, str]] = {
    # Type de logement
    "villa ou étage de villa": (
        "dwelling_type_villa_pct",
        "Part villas ou étages de villa",
        "Pourcentage des logements de type villa ou étage de villa au RGPH 2024.",
    ),
    "logement ou étage jumelé": (
        "dwelling_type_jumele_pct",
        "Part logements jumelés",
        "Pourcentage des logements de type logement ou étage jumelé au RGPH 2024.",
    ),
    "appartement": (
        "dwelling_type_appartement_pct",
        "Part appartements",
        "Pourcentage des logements de type appartement au RGPH 2024.",
    ),
    "dar arbi": (
        "dwelling_type_dar_arbi_pct",
        "Part dar arbi",
        "Pourcentage des logements traditionnels (dar arbi) au RGPH 2024.",
    ),
    "logement rudimentaire": (
        "dwelling_type_rudimentaire_pct",
        "Part logements rudimentaires",
        "Pourcentage des logements rudimentaires au RGPH 2024.",
    ),
    # Date construction
    "avant 1955": (
        "dwelling_const_before_1955_pct",
        "Part logements avant 1955",
        "Pourcentage des logements construits avant 1955 au RGPH 2024.",
    ),
    "1956_1971": (
        "dwelling_const_1956_1971_pct",
        "Part logements 1956-1971",
        "Pourcentage des logements construits entre 1956 et 1971 au RGPH 2024.",
    ),
    "1972_1986": (
        "dwelling_const_1972_1986_pct",
        "Part logements 1972-1986",
        "Pourcentage des logements construits entre 1972 et 1986 au RGPH 2024.",
    ),
    "1987_1999": (
        "dwelling_const_1987_1999_pct",
        "Part logements 1987-1999",
        "Pourcentage des logements construits entre 1987 et 1999 au RGPH 2024.",
    ),
    "2000_2014": (
        "dwelling_const_2000_2014_pct",
        "Part logements 2000-2014",
        "Pourcentage des logements construits entre 2000 et 2014 au RGPH 2024.",
    ),
    "2015_2024": (
        "dwelling_const_2015_2024_pct",
        "Part logements 2015-2024",
        "Pourcentage des logements construits entre 2015 et 2024 au RGPH 2024.",
    ),
    # Nombre pieces
    "une piéce": (
        "dwelling_rooms_1_pct",
        "Part logements 1 pièce",
        "Pourcentage des logements d'une pièce au RGPH 2024.",
    ),
    "deux piéces": (
        "dwelling_rooms_2_pct",
        "Part logements 2 pièces",
        "Pourcentage des logements de deux pièces au RGPH 2024.",
    ),
    "trois piéces": (
        "dwelling_rooms_3_pct",
        "Part logements 3 pièces",
        "Pourcentage des logements de trois pièces au RGPH 2024.",
    ),
    "quatre piéces": (
        "dwelling_rooms_4_pct",
        "Part logements 4 pièces",
        "Pourcentage des logements de quatre pièces au RGPH 2024.",
    ),
    "cinq piéces et plus": (
        "dwelling_rooms_5plus_pct",
        "Part logements 5 pièces et plus",
        "Pourcentage des logements de cinq pièces et plus au RGPH 2024.",
    ),
    # Superficie
    "moins 50m2": (
        "dwelling_area_lt_50m2_pct",
        "Part logements < 50 m²",
        "Pourcentage des logements de superficie couverte inférieure à 50 m² au RGPH 2024.",
    ),
    "50_99m2": (
        "dwelling_area_50_99m2_pct",
        "Part logements 50-99 m²",
        "Pourcentage des logements de 50 à 99 m² au RGPH 2024.",
    ),
    "100_149m2": (
        "dwelling_area_100_149m2_pct",
        "Part logements 100-149 m²",
        "Pourcentage des logements de 100 à 149 m² au RGPH 2024.",
    ),
    "150_199m2": (
        "dwelling_area_150_199m2_pct",
        "Part logements 150-199 m²",
        "Pourcentage des logements de 150 à 199 m² au RGPH 2024.",
    ),
    "200m2 et plus": (
        "dwelling_area_200m2_plus_pct",
        "Part logements ≥ 200 m²",
        "Pourcentage des logements de 200 m² et plus au RGPH 2024.",
    ),
    # Mode occupation
    "logements occupés": (
        "dwelling_occ_occupied_pct",
        "Part logements occupés",
        "Pourcentage des logements occupés comme résidence principale au RGPH 2024.",
    ),
    "logements occupés avec des non résidents": (
        "dwelling_occ_non_residents_pct",
        "Part logements avec non-résidents",
        "Pourcentage des logements occupés par des non résidents au RGPH 2024.",
    ),
    "logements pour ménages à l'étranger": (
        "dwelling_occ_abroad_households_pct",
        "Part logements ménages à l'étranger",
        "Pourcentage des logements pour ménages résidant à l'étranger au RGPH 2024.",
    ),
    "logements secondaires": (
        "dwelling_occ_secondary_pct",
        "Part résidences secondaires",
        "Pourcentage des résidences secondaires au RGPH 2024.",
    ),
    "logements vacants": (
        "dwelling_occ_vacant_pct",
        "Part logements vacants",
        "Pourcentage des logements vacants au RGPH 2024.",
    ),
    # Raccordement
    "steg": (
        "dwelling_conn_steg_pct",
        "Taux raccordement électricité (STEG)",
        "Pourcentage des logements raccordés au réseau électrique STEG au RGPH 2024.",
    ),
    "sonede": (
        "dwelling_conn_sonede_pct",
        "Taux raccordement eau (SONEDE)",
        "Pourcentage des logements raccordés au réseau d'eau potable SONEDE au RGPH 2024.",
    ),
    "gaz naturel": (
        "dwelling_conn_gas_pct",
        "Taux raccordement gaz naturel",
        "Pourcentage des logements raccordés au réseau de gaz naturel au RGPH 2024.",
    ),
}

# The source workbook exposes five mutually exclusive housing-type shares.
# The order is the governed tie-break order: a tie is not resolved by source
# column order or by an observed row order.
HOUSING_TYPE_CATEGORIES: tuple[tuple[str, str, int], ...] = (
    ("dwelling_type_villa_pct", "Villa / étage de villa", 1),
    ("dwelling_type_jumele_pct", "Logement jumelé", 2),
    ("dwelling_type_appartement_pct", "Appartement", 3),
    ("dwelling_type_dar_arbi_pct", "Dar arbi", 4),
    ("dwelling_type_rudimentaire_pct", "Logement rudimentaire", 5),
)
DOMINANT_HOUSING_TYPE_ID = "dominant_housing_type"
DOMINANT_HOUSING_TYPE_LABEL = "Type d’habitat dominant"
DOMINANT_HOUSING_TYPE_DESCRIPTION = (
    "Catégorie dominante calculée à partir des cinq parts de types de logement INS; "
    "les parts sources restent disponibles séparément."
)


def dominant_housing_type(values: Mapping[str, float | None]) -> dict[str, Any] | None:
    """Return a deterministic categorical winner and its source distribution.

    Values are percentages on the governed 0..100 scale. Missing values do not
    compete; equal maxima use the explicit category order above.
    """
    valid = [
        (indicator_id, label, code, float(values[indicator_id]))
        for indicator_id, label, code in HOUSING_TYPE_CATEGORIES
        if values.get(indicator_id) is not None
    ]
    if not valid:
        return None
    winner = max(valid, key=lambda item: item[3])
    return {
        "indicator_id": winner[0],
        "category_label": winner[1],
        "category_code": winner[2],
        "share_pct": round(winner[3], 4),
        "distribution": {
            label: round(value, 4)
            for _indicator_id, label, _code, value in valid
        },
    }


def normalize_declared_percentage(value: float, declared_scale: str) -> float:
    """Validate and normalize one percentage using an explicit source schema."""
    if declared_scale == "percent_0_100":
        normalized = value
    elif declared_scale == "fraction_0_1":
        normalized = value * 100.0
    else:
        raise ValueError(f"Unsupported declared percentage scale: {declared_scale}")
    if normalized < 0.0 or normalized > 100.0:
        raise ValueError(
            f"Percentage value {value} violates declared {declared_scale} scale"
        )
    return round(normalized, 4)


def normalize_header(header: str) -> str:
    return re.sub(r"\s+", " ", header.strip().lower())


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


async def import_housing_workbooks(db_url: str, source_dir: Path = SOURCE_DIR) -> dict[str, int]:
    conn = await asyncpg.connect(db_url)
    try:
        # Load valid stage2 imada codes for validation
        rows = await conn.fetch(
            "SELECT code, SUBSTRING(code FROM 3) AS numeric_code FROM stage2.admin_unit WHERE admin_level = 'imada'"
        )
        stage2_numeric_codes = {row["numeric_code"]: row["code"] for row in rows}

        # Load official acquisition manifest for truthful source URLs
        manifest_path = source_dir / "acquisition_manifest.json"
        manifest_urls: dict[str, str] = {}
        if manifest_path.exists():
            try:
                manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
                for wb_meta in manifest_data.get("workbooks", []):
                    fn = wb_meta.get("filename")
                    url = wb_meta.get("final_url") or wb_meta.get("source_url")
                    if fn and url:
                        manifest_urls[fn] = url
            except (OSError, json.JSONDecodeError) as e:
                print(f"Warning: could not read {manifest_path}: {e}")

        files = sorted(source_dir.glob("Pourcentage logements *.xlsx"))
        if not files:
            raise FileNotFoundError(f"No housing workbooks found in {source_dir}")

        total_indicators_upserted = 0
        total_values_inserted = 0

        for file_path in files:
            schema = WORKBOOK_SCHEMAS.get(file_path.name)
            if schema is None:
                raise ValueError(f"No explicit INS workbook schema registered for {file_path.name}")
            file_sha = sha256_file(file_path)
            official_url = manifest_urls.get(file_path.name)
            if not official_url or not official_url.startswith(("https://", "http://")):
                raise ValueError(f"Official INS source URL missing from acquisition manifest for {file_path.name}")
            wb = openpyxl.load_workbook(file_path, read_only=True, data_only=True)
            if "Secteurs" not in wb.sheetnames:
                print(f"Skipping {file_path.name}: sheet 'Secteurs' not found")
                continue

            sheet = wb["Secteurs"]

            # Row 4 (0-indexed) has the column headers
            header_row: list[str] = []
            col_to_indicator: dict[int, tuple[str, str, str]] = {}

            # We will collect indicator metadata and values
            indicator_values: dict[str, list[dict[str, Any]]] = {}
            seen_indicator_admin_keys: dict[tuple[str, str], int] = {}

            current_code: str | None = None
            current_name: str | None = None

            raw_records_by_ind: dict[str, list[dict[str, Any]]] = {}

            for r_idx, row in enumerate(sheet.iter_rows(values_only=True)):
                row_num = r_idx + 1
                if r_idx == 4:
                    header_row = [str(c) if c is not None else "" for c in row]
                    for col_idx, col_name in enumerate(header_row):
                        if not col_name.strip():
                            continue
                        normalized = normalize_header(col_name)
                        if normalized in COLUMN_MAPPINGS:
                            col_to_indicator[col_idx] = COLUMN_MAPPINGS[normalized]
                            ind_id = COLUMN_MAPPINGS[normalized][0]
                            indicator_values[ind_id] = []
                            raw_records_by_ind[ind_id] = []
                    continue

                if r_idx < 5:
                    continue

                val0 = str(row[0]).strip() if row[0] is not None else ""
                if "--" in val0:
                    parts = val0.split("--", 1)
                    current_code = parts[0].strip()
                    current_name = parts[1].strip() if len(parts) > 1 else ""
                elif val0.lower() == "total" and current_code:
                    for col_idx, (ind_id, _, _) in col_to_indicator.items():
                        key = (ind_id, current_code)
                        if key in seen_indicator_admin_keys:
                            prev_row = seen_indicator_admin_keys[key]
                            raise ValueError(
                                f"Duplicate key (indicator_id, source_admin_code) found in {file_path.name}: "
                                f"indicator='{ind_id}', admin_code='{current_code}', rows={prev_row} and {row_num}"
                            )
                        seen_indicator_admin_keys[key] = row_num

                        if col_idx < len(row):
                            raw_val = row[col_idx]
                            raw_float: float | None = None
                            if raw_val is not None:
                                try:
                                    raw_float = float(raw_val)
                                except (ValueError, TypeError):
                                    raw_float = None

                            is_matched = current_code in stage2_numeric_codes
                            mapped_code = current_code if is_matched else None
                            match_status = "exact_code" if is_matched else "unmatched"

                            source_gov = current_code[:2] if len(current_code) >= 2 else None
                            source_del = current_code[:4] if len(current_code) >= 4 else None

                            raw_records_by_ind[ind_id].append({
                                "admin_code": current_code,
                                "source_name": current_name,
                                "raw_val": raw_float,
                                "source_governorate_code": source_gov,
                                "source_delegation_code": source_del,
                                "source_parent_code": source_del,
                                "mapped_stage2_code": mapped_code,
                                "match_status": match_status,
                            })

            # Validate values against the explicit workbook schema.  Do not
            # infer a scale from the observed maximum: 0.4 can be a valid
            # 0.4-percent value on the governed 0..100 source scale.
            workbook_numeric_values = [
                rec["raw_val"]
                for recs in raw_records_by_ind.values()
                for rec in recs
                if rec["raw_val"] is not None
            ]
            if not workbook_numeric_values:
                raise ValueError(f"No numeric values found in workbook {file_path.name}")

            declared_scale = schema["value_scale"]
            for raw_value in workbook_numeric_values:
                try:
                    normalize_declared_percentage(raw_value, declared_scale)
                except ValueError as error:
                    raise ValueError(f"Invalid percentage scale in workbook {file_path.name}: {error}") from error

            # Apply only the declared scale and validate 0 <= value <= 100.
            for ind_id, recs in raw_records_by_ind.items():
                for rec in recs:
                    raw_f = rec["raw_val"]
                    if raw_f is not None:
                        scaled_val = normalize_declared_percentage(raw_f, declared_scale)
                    else:
                        scaled_val = None

                    indicator_values[ind_id].append({
                        "admin_code": rec["admin_code"],
                        "source_name": rec["source_name"],
                        "value": scaled_val,
                        "source_governorate_code": rec["source_governorate_code"],
                        "source_delegation_code": rec["source_delegation_code"],
                        "source_parent_code": rec["source_parent_code"],
                        "mapped_stage2_code": rec["mapped_stage2_code"],
                        "match_status": rec["match_status"],
                    })

            derived_indicator_definitions: list[tuple[str, str, str, str]] = []
            if file_path.name == "Pourcentage logements type.xlsx":
                records_by_indicator_and_code = {
                    indicator_id: {record["admin_code"]: record for record in records}
                    for indicator_id, records in raw_records_by_ind.items()
                }
                all_codes = sorted({
                    code
                    for records in records_by_indicator_and_code.values()
                    for code in records
                })
                derived_records: list[dict[str, Any]] = []
                for admin_code in all_codes:
                    source_records = [
                        records_by_indicator_and_code.get(indicator_id, {}).get(admin_code)
                        for indicator_id, _label, _code in HOUSING_TYPE_CATEGORIES
                    ]
                    category_values = {
                        indicator_id: record.get("raw_val") if record else None
                        for (indicator_id, _label, _code), record in zip(HOUSING_TYPE_CATEGORIES, source_records)
                    }
                    category = dominant_housing_type(category_values)
                    first_record = next((record for record in source_records if record), None)
                    if first_record is None:
                        continue
                    derived_records.append({
                        "admin_code": admin_code,
                        "source_name": first_record["source_name"],
                        "value": category["category_code"] if category else None,
                        "category": category,
                        "source_governorate_code": first_record["source_governorate_code"],
                        "source_delegation_code": first_record["source_delegation_code"],
                        "source_parent_code": first_record["source_parent_code"],
                        "mapped_stage2_code": first_record["mapped_stage2_code"],
                        "match_status": first_record["match_status"],
                    })
                indicator_values[DOMINANT_HOUSING_TYPE_ID] = derived_records
                derived_indicator_definitions.append((
                    DOMINANT_HOUSING_TYPE_ID,
                    DOMINANT_HOUSING_TYPE_LABEL,
                    DOMINANT_HOUSING_TYPE_DESCRIPTION,
                    "housing_type",
                ))

            indicator_definitions = [
                (ind_id, label, desc, "%")
                for ind_id, label, desc in col_to_indicator.values()
            ] + derived_indicator_definitions

            async with conn.transaction():
                for ind_id, label, desc, unit in indicator_definitions:
                    # 1. Upsert indicator with official HTTP URL
                    await conn.execute(
                        """
                        INSERT INTO stage4.ins_indicator (
                            id, label, theme, unit, source_admin_level, reference_year,
                            authority_category, description, source_resource_url,
                            source_file_sha256, acquisition_status
                        ) VALUES ($1, $2, 'housing', $3, 'imada', 2024, 'official_tunisia', $4, $5, $6, 'acquired')
                        ON CONFLICT (id) DO UPDATE SET
                            label = EXCLUDED.label,
                            theme = EXCLUDED.theme,
                            unit = EXCLUDED.unit,
                            source_admin_level = EXCLUDED.source_admin_level,
                            reference_year = EXCLUDED.reference_year,
                            description = EXCLUDED.description,
                            source_resource_url = EXCLUDED.source_resource_url,
                            source_file_sha256 = EXCLUDED.source_file_sha256,
                            acquisition_status = 'acquired'
                        """,
                        ind_id,
                        label,
                        unit,
                        desc,
                        official_url,
                        file_sha,
                    )
                    total_indicators_upserted += 1

                    # 2. Upsert values
                    val_records = indicator_values.get(ind_id, [])
                    for rec in val_records:
                        await conn.execute(
                            """
                            INSERT INTO stage4.ins_value (
                                indicator_id, admin_code, source_admin_code, source_admin_level,
                                source_parent_code, source_delegation_code, source_governorate_code,
                                mapped_stage2_code, match_status, source_name, value, source_revision
                            ) VALUES ($1, $2, $3, 'imada', $4, $5, $6, $7, $8, $9, $10, $11)
                            ON CONFLICT (indicator_id, admin_code) DO UPDATE SET
                                source_admin_code = EXCLUDED.source_admin_code,
                                source_admin_level = EXCLUDED.source_admin_level,
                                source_parent_code = EXCLUDED.source_parent_code,
                                source_delegation_code = EXCLUDED.source_delegation_code,
                                source_governorate_code = EXCLUDED.source_governorate_code,
                                mapped_stage2_code = EXCLUDED.mapped_stage2_code,
                                match_status = EXCLUDED.match_status,
                                source_name = EXCLUDED.source_name,
                                value = EXCLUDED.value,
                                source_revision = EXCLUDED.source_revision
                            """,
                            ind_id,
                            rec["admin_code"],
                            rec["admin_code"],
                            rec["source_parent_code"],
                            rec["source_delegation_code"],
                            rec["source_governorate_code"],
                            rec["mapped_stage2_code"],
                            rec["match_status"],
                            rec["source_name"],
                            rec["value"],
                            file_sha,
                        )
                        total_values_inserted += 1

                    # 3. Register in catalog.dataset_version and catalog.artifact with quantile breaks
                    matched_vals = [
                        r["value"]
                        for r in val_records
                        if r.get("match_status") == "exact_code" and r.get("value") is not None
                    ]
                    legend_breaks = []
                    if ind_id == DOMINANT_HOUSING_TYPE_ID:
                        colors = ["#dbeafe", "#93c5fd", "#60a5fa", "#2563eb", "#1e3a8a"]
                        legend_breaks = [
                            {"min": code, "max": code, "label": label, "color": colors[code - 1]}
                            for _indicator_id, label, code in HOUSING_TYPE_CATEGORIES
                        ]
                    elif matched_vals:
                        sorted_vals = sorted(matched_vals)
                        n_vals = len(sorted_vals)
                        amber_ramp = ["#fffbeb", "#fde68a", "#f59e0b", "#d97706", "#92400e"]
                        for b_idx in range(5):
                            i_min = int(b_idx * n_vals / 5)
                            i_max = min(int((b_idx + 1) * n_vals / 5) - 1, n_vals - 1)
                            v_min = sorted_vals[i_min]
                            v_max = sorted_vals[i_max]
                            legend_breaks.append({
                                "min": round(v_min, 2),
                                "max": round(v_max, 2),
                                "label": f"{v_min:.1f}% – {v_max:.1f}%",
                                "color": amber_ramp[b_idx % len(amber_ramp)],
                            })

                    dver_id = f"stage4.ins.rgph2024.{ind_id}.v1"
                    dver_version = f"{ind_id}-v1"
                    await conn.execute(
                        """
                        INSERT INTO catalog.dataset_version (
                            id, dataset_id, version, reference_date, transformation_history
                        ) VALUES ($1, 'stage4.ins.rgph2024', $2, '2024-01-01', '[]'::jsonb)
                        ON CONFLICT (id) DO UPDATE SET
                            reference_date = EXCLUDED.reference_date
                        """,
                        dver_id,
                        dver_version,
                    )

                    art_id = f"ins-rgph2024-{ind_id}-v1"
                    art_meta = {
                        "indicator_id": ind_id,
                        "admin_level": "imada",
                        "reference_year": 2024,
                        "legend_breaks": legend_breaks,
                        "color_ramp": "categorical-blue" if ind_id == DOMINANT_HOUSING_TYPE_ID else "amber",
                        "derivation": (
                            {
                                "method": "maximum share with explicit category-order tie break",
                                "version": "stage7-dominant-housing-type-v1",
                                "categories": [
                                    {"id": indicator_id, "label": label, "code": code}
                                    for indicator_id, label, code in HOUSING_TYPE_CATEGORIES
                                ],
                            }
                            if ind_id == DOMINANT_HOUSING_TYPE_ID
                            else None
                        ),
                        "match_stats": {
                            "total_source_rows": len(val_records),
                            "matched_rows": len(matched_vals),
                            "unmatched_rows": len(val_records) - len(matched_vals),
                            "match_rate_pct": round(len(matched_vals) / max(len(val_records), 1) * 100.0, 2),
                        },
                    }
                    await conn.execute(
                        """
                        INSERT INTO catalog.artifact (
                            id, dataset_version_id, artifact_type, uri,
                            checksum_sha256, crs, metadata
                        ) VALUES (
                            $1, $2, 'vector-table', 'postgis://stage4/ins_value',
                            $3, 'OGC:CRS84', $4::jsonb
                        ) ON CONFLICT (id) DO UPDATE SET
                            checksum_sha256 = EXCLUDED.checksum_sha256,
                            metadata = EXCLUDED.metadata
                        """,
                        art_id,
                        dver_id,
                        file_sha,
                        json.dumps(art_meta),
                    )

            print(f"Imported {file_path.name}: {len(col_to_indicator)} indicators, {len(val_records)} sectors each.")

        return {
            "indicators_upserted": total_indicators_upserted,
            "values_inserted": total_values_inserted,
        }
    finally:
        await conn.close()


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--db-url",
        default=os.environ.get(
            "DATABASE_URL",
            "postgresql://smart_capex:smart_capex@localhost:5432/smart_capex",
        ),
    )
    parser.add_argument(
        "--source-dir",
        type=Path,
        default=SOURCE_DIR,
        help="Path to directory containing official INS Excel workbooks",
    )
    args = parser.parse_args()
    res = await import_housing_workbooks(args.db_url, args.source_dir)
    print(f"Total: {res['indicators_upserted']} indicators upserted, {res['values_inserted']} values inserted.")


if __name__ == "__main__":
    asyncio.run(main())
