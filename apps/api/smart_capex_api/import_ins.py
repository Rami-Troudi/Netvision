"""
import_ins.py — Real INS RGPH 2024 database import script.

PURPOSE:
    Ingest parsed INS RGPH 2024 data produced by parse_ins_rgph2024.py into
    PostgreSQL tables stage4.ins_indicator and stage4.ins_value.
    Calculates deterministic quantile breaks from actual ingested values
    and registers/updates the catalog artifact metadata using deterministic canonical checksums.

RULES:
    - UPSERTs stage4.ins_indicator BEFORE inserting values (works on a clean database).
    - Consumes ONLY parsed output from parse_ins_rgph2024.py.
    - Does NOT synthesize or interpolate values.
    - Preserves exact source granularity (Governorate, Delegation, or Sector).
    - Uses deterministic canonical normalized SHA-256 for catalog artifacts.
"""

import argparse
import asyncio
import hashlib
import json
import os
import sys
import time
from pathlib import Path

import asyncpg

# 5-class sequential color ramps for choropleth visualization
CHOROPLETH_RAMPS = {
    "blue": ["#eff6ff", "#bfdbfe", "#60a5fa", "#2563eb", "#1e3a8a"],
    "teal": ["#f0fdfa", "#99f6e4", "#2dd4bf", "#0d9488", "#115e59"],
    "amber": ["#fffbeb", "#fde68a", "#f59e0b", "#d97706", "#92400e"],
    "purple": ["#faf5ff", "#e9d5ff", "#c084fc", "#9333ea", "#581c87"],
    "emerald": ["#ecfdf5", "#a7f3d0", "#34d399", "#059669", "#064e3b"],
    "rose": ["#fff1f2", "#fecdd3", "#fb7185", "#e11d48", "#881337"],
}

THEME_RAMPS = {
    "demographics": "blue",
    "households": "teal",
    "housing": "amber",
    "employment": "purple",
    "ict": "emerald",
}


def compute_quantile_breaks(
    values: list[float], num_classes: int = 5, ramp_name: str = "blue"
) -> list[dict]:
    """Compute deterministic quantile breaks from actual values."""
    valid_vals = [float(v) for v in values if v is not None]
    if not valid_vals:
        return []
    sorted_vals = sorted(valid_vals)
    n = len(sorted_vals)
    colors = CHOROPLETH_RAMPS.get(ramp_name, CHOROPLETH_RAMPS["blue"])

    breaks = []
    for i in range(num_classes):
        idx_min = int(i * n / num_classes)
        idx_max = int((i + 1) * n / num_classes) - 1
        idx_max = min(idx_max, n - 1)
        val_min = sorted_vals[idx_min]
        val_max = sorted_vals[idx_max]

        # Format human-readable label
        if val_max >= 1_000_000:
            label = f"{val_min / 1e6:.1f}M – {val_max / 1e6:.1f}M"
        elif val_max >= 10_000:
            label = f"{val_min / 1e3:.1f}k – {val_max / 1e3:.1f}k"
        elif 0 <= val_min and val_max <= 1.0:
            label = f"{val_min * 100:.1f}% – {val_max * 100:.1f}%"
        elif val_max >= 100:
            label = f"{val_min:.0f} – {val_max:.0f}"
        else:
            label = f"{val_min:.1f} – {val_max:.1f}"

        breaks.append(
            {
                "min": round(val_min, 4),
                "max": round(val_max, 4),
                "label": label,
                "color": colors[i % len(colors)],
            }
        )
    return breaks


MATCHED_STATUSES = {
    "exact_code",
    "exact_normalized_name",
    "exact_normalized_name_with_parent",
    "manual_verified_crosswalk",
}


def _load_parsed_payload(parsed_file: Path) -> tuple[bytes, dict]:
    if not parsed_file.exists():
        raise FileNotFoundError(parsed_file)
    file_bytes = parsed_file.read_bytes()
    return file_bytes, json.loads(file_bytes.decode("utf-8"))


def _list_parsed_files(parsed_dir: Path) -> list[Path]:
    return sorted(parsed_dir.glob("ins_*.json"))


async def import_parsed_ins_file(
    db_url: str, parsed_file: Path, ramp_name: str | None = None
) -> None:
    try:
        file_bytes, data = await asyncio.to_thread(_load_parsed_payload, parsed_file)
    except FileNotFoundError:
        print(f"ERROR: Parsed INS file not found: {parsed_file}", file=sys.stderr)
        raise SystemExit(1) from None

    indicator_id = data["indicator_id"]
    label = data.get("label", indicator_id.replace("_", " ").title())
    theme = data.get("theme", "demographics")
    unit = data.get("unit", "count")
    admin_level = data["admin_level"]
    reference_year = data.get("reference_year", 2024)
    description = data.get("description", f"Official {label} from INS RGPH 2024.")
    source_url = data.get("source_url", "")
    source_file = data.get("source_file", "unknown")
    source_sha256 = data.get("raw_source_sha256")
    admin_revision = data.get("admin_revision", "stage7-admin-rgph2024-reconciled-v1")
    normalized_artifact_sha = data.get(
        "normalized_payload_sha256", hashlib.sha256(file_bytes).hexdigest()
    )
    values_list = data["values"]

    if ramp_name is None:
        ramp_name = THEME_RAMPS.get(theme, "blue")

    matched_values = [
        v["value"]
        for v in values_list
        if v.get("match_status") in MATCHED_STATUSES and v.get("value") is not None
    ]
    legend_breaks = compute_quantile_breaks(matched_values, num_classes=5, ramp_name=ramp_name)

    total_count = len(values_list)
    matched_count = sum(1 for v in values_list if v.get("match_status") in MATCHED_STATUSES)
    unmatched_count = sum(1 for v in values_list if v.get("match_status") == "unmatched")
    ambiguous_count = sum(1 for v in values_list if v.get("match_status") == "ambiguous")
    match_rate = round(matched_count / total_count * 100.0, 2) if total_count > 0 else 0.0

    conn = await asyncpg.connect(db_url)
    try:
        async with conn.transaction():
            # 1. UPSERT the indicator metadata first
            await conn.execute(
                """
                INSERT INTO stage4.ins_indicator (
                    id, label, theme, unit, source_admin_level, reference_year,
                    authority_category, description, source_resource_url,
                    source_file_sha256, acquisition_status
                )
                VALUES ($1, $2, $3, $4, $5, $6, 'official_tunisia', $7, $8, $9, 'acquired')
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
                indicator_id,
                label,
                theme,
                unit,
                admin_level,
                reference_year,
                description,
                source_url or source_file,
                source_sha256,
            )

            # 2. Replace this indicator's current revision atomically. Parsed
            # payloads are complete source snapshots; retaining old-only rows
            # would make a later hierarchy query look current when it is not.
            await conn.execute(
                "DELETE FROM stage4.ins_value WHERE indicator_id = $1",
                indicator_id,
            )

            # 3. Insert values
            for row in values_list:
                source_code = str(row.get("source_code") or row["admin_code"])
                source_code_without_prefix = source_code.removeprefix("TN")
                source_governorate = row.get("source_governorate_code") or row.get("gov_code")
                if not source_governorate and len(source_code_without_prefix) >= 2:
                    source_governorate = source_code_without_prefix[:2]
                source_delegation = row.get("source_delegation_code") or row.get("del_code")
                if (
                    not source_delegation
                    and admin_level == "imada"
                    and len(source_code_without_prefix) >= 4
                ):
                    source_delegation = source_code_without_prefix[:4]
                source_parent = row.get("source_parent_code") or row.get("parent_code")
                if not source_parent:
                    source_parent = (
                        source_delegation
                        if admin_level == "imada"
                        else source_governorate
                        if admin_level == "delegation"
                        else None
                    )
                is_matched = row.get("match_status") in MATCHED_STATUSES
                await conn.execute(
                    """
                    INSERT INTO stage4.ins_value (
                        indicator_id, admin_code, source_admin_code, source_admin_level,
                        source_parent_code, source_delegation_code, source_governorate_code,
                        mapped_stage2_code, match_status, source_name, value, source_revision,
                        admin_revision
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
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
                        source_revision = EXCLUDED.source_revision,
                        admin_revision = EXCLUDED.admin_revision
                """,
                    indicator_id,
                    row["admin_code"],
                    source_code,
                    admin_level,
                    source_parent,
                    source_delegation,
                    source_governorate,
                    row["admin_code"] if is_matched else None,
                    row["match_status"],
                    row.get("source_name"),
                    row.get("value"),
                    normalized_artifact_sha,
                    admin_revision,
                )

            # 4. Register/update dataset version & catalog artifact
            artifact_id = f"ins-rgph2024-{indicator_id}-v1"
            dataset_version_id = f"stage4.ins.rgph2024.{indicator_id}.v1"
            version_str = f"{indicator_id}-v1"
            await conn.execute(
                """
                INSERT INTO catalog.dataset_version (
                    id, dataset_id, version, reference_date, transformation_history
                )
                VALUES ($1, 'stage4.ins.rgph2024', $2, $3, $4::jsonb)
                ON CONFLICT (id) DO UPDATE SET
                    reference_date = EXCLUDED.reference_date,
                    transformation_history = EXCLUDED.transformation_history
            """,
                dataset_version_id,
                version_str,
                f"{reference_year}-01-01",
                json.dumps(
                    [
                        f"Acquired official source file: {source_file} (SHA-256: {source_sha256})",
                        f"Parsed {len(values_list)} administrative records at "
                        f"{admin_level} granularity",
                        f"Reconciled {matched_count} records with Stage 2 baseline geometry "
                        f"(match rate: {match_rate}%)",
                        f"Calculated 5-class quantile legend breaks from "
                        f"{len(matched_values)} matched values ({ramp_name} ramp)",
                        f"Source reference year: {reference_year} (stored technical date "
                        f"anchor {reference_year}-01-01 represents year-only observation; "
                        "not an official calendar date)",
                    ]
                ),
            )

            metadata = {
                "indicator_id": indicator_id,
                "admin_level": admin_level,
                "reference_year": reference_year,
                "source_reference_year": reference_year,
                "source_reference_date": None,
                "reference_date_precision": "year",
                "raw_source_sha256": source_sha256,
                "normalized_payload_sha256": normalized_artifact_sha,
                "legend_breaks": legend_breaks,
                "color_ramp": ramp_name,
                "match_stats": {
                    "total_source_rows": total_count,
                    "matched_rows": matched_count,
                    "ambiguous_rows": ambiguous_count,
                    "unmatched_rows": unmatched_count,
                    "match_rate_pct": match_rate,
                },
                "admin_revision": admin_revision,
                "imported_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            }
            await conn.execute(
                """
                INSERT INTO catalog.artifact (
                    id, dataset_version_id, artifact_type, uri,
                    checksum_sha256, crs, metadata
                )
                VALUES (
                    $1, $2, 'vector-table', 'postgis://stage4/ins_value',
                    $3, 'OGC:CRS84', $4::jsonb
                )
                ON CONFLICT (id) DO UPDATE SET
                    metadata = EXCLUDED.metadata,
                    checksum_sha256 = EXCLUDED.checksum_sha256
            """,
                artifact_id,
                dataset_version_id,
                normalized_artifact_sha,
                json.dumps(metadata),
            )

        print(f"Successfully imported indicator '{indicator_id}':")
        print(f"  Total records:         {total_count}")
        print(f"  Matched to geometry:   {matched_count} ({match_rate}%)")
        print(f"  Ambiguous records:     {ambiguous_count}")
        print(f"  Unmatched records:     {unmatched_count}")
        print(f"  Legend breaks:         {len(legend_breaks)} classes ({ramp_name})")

        print(f"  Raw Source SHA-256:    {source_sha256}")
        print(f"  Canonical SHA-256:     {normalized_artifact_sha}")
    finally:
        await conn.close()


async def import_all_parsed(db_url: str, parsed_dir: Path) -> None:
    files = await asyncio.to_thread(_list_parsed_files, parsed_dir)
    if not files:
        print(f"ERROR: No parsed INS files found in {parsed_dir}", file=sys.stderr)
        sys.exit(1)

    print(f"Importing {len(files)} parsed INS indicator files...")
    for f in files:
        await import_parsed_ins_file(db_url, f)
        print()


def main():
    parser = argparse.ArgumentParser(
        description="Import parsed INS RGPH 2024 data into PostgreSQL."
    )
    parser.add_argument("--file", type=Path, help="Parsed JSON file from parse_ins_rgph2024.py")
    parser.add_argument(
        "--dir",
        type=Path,
        default=Path("data/stage4/phase2/parsed"),
        help="Directory of parsed JSON files",
    )
    parser.add_argument(
        "--ramp",
        choices=list(CHOROPLETH_RAMPS.keys()),
        help="Color ramp for quantile breaks",
    )
    args = parser.parse_args()

    db_url = os.environ.get("DATABASE_URL")
    if not db_url:
        parser.error("DATABASE_URL is required; use the Compose-resolved database configuration")

    if args.file:
        asyncio.run(import_parsed_ins_file(db_url, args.file, ramp_name=args.ramp))
    else:
        asyncio.run(import_all_parsed(db_url, args.dir))


if __name__ == "__main__":
    main()
