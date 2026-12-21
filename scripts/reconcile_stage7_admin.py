#!/usr/bin/env python3
"""Reconcile the current INS RGPH hierarchy with the Ministry/DGAR catalog.

The Ministry open-data pages and the INS RGPH 2024 workbook currently expose
different administrative counts.  This script preserves that distinction in
machine-readable evidence instead of guessing which source is newer.  The
current statistical hierarchy is the INS-coded hierarchy because it is the
source used by the current RGPH values; Ministry/DGAR remains an independent
administrative reference and is reported as a conflict when its counts differ.

The geometry is deliberately labelled provisional_reconciled. Existing
polygons come from the supplied boundary baseline, reconciled by stable code
or parent-aware name matches. New delegations are reconstructed only where a
reviewed crosswalk explicitly authorizes a union of current INS imadas and
cites the legal decree. No official Ministry geometry claim is made and no
geometry is inferred for an unresolved match or changed known parent.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import html
import json
import re
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from openpyxl import load_workbook
from shapely import wkb
from shapely.geometry import MultiPolygon, Polygon, mapping, shape
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union
from shapely.validation import explain_validity

REVISION = "stage7-admin-rgph2024-reconciled-v1"
PARENTHOOD_TOLERANCE_DEGREES = 1e-9
CENSUS_EXEMPT_ADMIN_CODES = {"TN175163", "TN535756", "TN625553"}
CROSSWALK_UNION_METHOD = "ST_Union(constituent_sectors)"
INS_URL = "https://www.ins.tn/sites/default/files-ftp3/files/2025-05/Population_Secteur_Age_Sexe_Dynamique.xlsx"
INS_LANDING = "https://www.ins.tn/enquetes/recensement-general-de-la-population-et-de-lhabitat-2024"
MINISTRY_URLS = {
    "delegation_counts": "https://opendata.interieur.gov.tn/fr/catalog/nombre-de-delegations-par-gouvernorat/downloads.html",
    "delegations": "https://opendata.interieur.gov.tn/fr/catalog/delegations-par-gouvernorats-de-la-republique",
    "sector_counts": "https://opendata.interieur.gov.tn/fr/catalog/nombre-de-secteurs-par-gouvernorat/downloads.html",
    "sectors": "https://opendata.interieur.gov.tn/ar/catalog/secteurs-territoriaux-par-gouvernorat-et-delegation",
}
OSM_URL = "https://download.geofabrik.de/africa/tunisia-latest.osm.pbf"

LEVELS = ("governorate", "delegation", "imada")
LEVEL_CONFIG = {
    "governorate": ("governorates.geojson", "adm2_pcode", "adm2_name", "adm2_name1"),
    "delegation": ("delegations.geojson", "adm3_pcode", "adm3_name", "adm3_name1"),
    "imada": ("imadas.geojson", "adm4_pcode", "adm4_name", "adm4_name1"),
}

# These are explicit, source-reviewed transliteration/code changes between the
# supplied 2022 boundary baseline and the current INS RGPH 2024 hierarchy.
# They are intentionally not folded into normalize_name(): a broad fuzzy match
# would make an administrative identity look stable when it is not.
CONTROLLED_NAME_ALIASES = {
    "TN236252": "TN235355",  # Mallela <- Mellala
    "TN416252": "TN415557",  # Djebel Oueslat <- Djebel Oouestat
    "TN616351": "TN616153",  # Zanouch <- Sanouche
    "TN616352": "TN616154",  # El jedida <- Djedida
    "TN616353": "TN616155",  # Abdessadek <- Abdessadok
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def normalize_name(value: object) -> str:
    text = str(value or "").strip().casefold().replace("’", "'")
    text = unicodedata.normalize("NFKD", text)
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = text.replace("œ", "oe").replace("æ", "ae")
    text = re.sub(r"^delegation\s+(de|du|d')?\s*", "", text)
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return " ".join(token for token in text.split() if token not in {"de", "du", "des", "le", "la", "les", "el", "l"})


def numeric_code(value: object) -> str:
    text = str(value or "").strip()
    return text.removeprefix("TN")


def full_code(value: object) -> str:
    return "TN" + numeric_code(value)


def source_timestamp(path: Path) -> str:
    return datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat()


def html_text(value: str) -> str:
    value = re.sub(r"<[^>]+>", " ", value)
    return re.sub(r"\s+", " ", html.unescape(value)).strip()


def ministry_modified(path: Path) -> str | None:
    content = path.read_text(encoding="utf-8", errors="replace")
    match = re.search(
        r"(?:Date de modification|تاريخ التعديل).*?<td>\s*([^<]+)",
        content,
        re.IGNORECASE | re.DOTALL,
    )
    return html_text(match.group(1)) if match else None


GOVERNORATE_CODES = {
    normalize_name(name): code
    for name, code in {
        "Tunis": "11", "Ariana": "12", "Ben Arous": "13", "Manouba": "14",
        "Nabeul": "15", "Zaghouan": "16", "Bizerte": "17", "Beja": "21",
        "Béja": "21", "Jendouba": "22", "Le Kef": "23", "Kef": "23", "ElKef": "23",
        "Siliana": "24", "Sousse": "31", "Monastir": "32", "Mahdia": "33", "Sfax": "34", "Kairouan": "41",
        "Kasserine": "42", "Sidi Bouzid": "43", "Gabes": "51", "Gabès": "51",
        "Medenine": "52", "Médenine": "52", "Tataouine": "53", "Gafsa": "61",
        "Tozeur": "62", "Kebili": "63", "Kébili": "63",
    }.items()
}


def ministry_count_rows(path: Path) -> dict[str, int]:
    """Read the published governorate count table without trusting row order."""
    content = path.read_text(encoding="utf-8", errors="replace")
    rows: dict[str, int] = {}
    for first, second in re.findall(
        r"<tr[^>]*>\s*<td[^>]*>(.*?)</td>\s*<td[^>]*>(.*?)</td>",
        content,
        re.IGNORECASE | re.DOTALL,
    ):
        name = normalize_name(html_text(first))
        number = re.search(r"\b(\d{1,4})\b", html_text(second))
        code = GOVERNORATE_CODES.get(name)
        if code and number:
            rows[code] = int(number.group(1))
    return rows


def load_old_geometry(root: Path) -> dict[str, dict[str, Any]]:
    output: dict[str, dict[str, Any]] = {}
    for level, (filename, code_key, name_key, arabic_key) in LEVEL_CONFIG.items():
        payload = json.loads((root / filename).read_text(encoding="utf-8"))
        for feature in payload.get("features", []):
            properties = feature.get("properties", {})
            source_code = properties.get(code_key)
            code_digits = {"governorate": 2, "delegation": 4, "imada": 6}[level]
            if not isinstance(source_code, str) or not re.fullmatch(
                rf"TN[0-9]{{{code_digits}}}", source_code
            ):
                raise ValueError(
                    f"invalid legacy {level} geometry code in {filename}: {source_code!r}"
                )
            numeric = numeric_code(source_code)
            code = full_code(numeric)
            if code in output:
                previous_level = output[code]["level"]
                raise ValueError(
                    f"duplicate legacy administrative geometry code {code}: "
                    f"{previous_level} and {level}"
                )
            output[code] = {
                "code": full_code(numeric),
                "numeric_code": numeric,
                "level": level,
                "name_fr": str(properties.get(name_key) or "").strip(),
                "name_ar": str(properties.get(arabic_key) or "").strip() or None,
                "parent_code": (
                    full_code(properties.get("adm2_pcode")) if level == "delegation" else
                    full_code(properties.get("adm3_pcode")) if level == "imada" else None
                ),
                "geometry": shape(feature["geometry"]),
            }
    return output


def load_ins_hierarchy(path: Path) -> dict[str, dict[str, dict[str, Any]]]:
    workbook = load_workbook(path, read_only=True, data_only=True)
    units: dict[str, dict[str, dict[str, Any]]] = {level: {} for level in LEVELS}
    def record_unit(
        level: str,
        numeric: str,
        name_fr: str,
        name_ar: str | None,
        parent_code: str | None,
    ) -> None:
        code = full_code(numeric)
        unit = {
            "code": code,
            "numeric_code": numeric,
            "level": level,
            "name_fr": name_fr,
            "name_ar": name_ar,
            "parent_code": parent_code,
        }
        existing = units[level].get(code)
        if existing is not None:
            conflicts = [
                field
                for field in ("name_fr", "name_ar", "parent_code")
                if existing[field] != unit[field]
            ]
            if conflicts:
                raise ValueError(
                    f"conflicting INS hierarchy identity for {level} {code}: "
                    + ", ".join(conflicts)
                )
            return
        units[level][code] = unit

    try:
        sheet = workbook["Population"]
        for row_number, row in enumerate(
            sheet.iter_rows(min_row=2, values_only=True), start=2
        ):
            gov = numeric_code(row[3])
            delegation = numeric_code(row[6])
            imada = numeric_code(row[9])
            codes = (gov, delegation, imada)
            if not all(codes):
                if any(codes):
                    raise ValueError(
                        f"incomplete INS hierarchy codes at workbook row {row_number}"
                    )
                continue
            for level, code, expected_length in (
                ("governorate", gov, 2),
                ("delegation", delegation, 4),
                ("imada", imada, 6),
            ):
                if not code.isdigit() or len(code) != expected_length:
                    raise ValueError(
                        f"invalid INS hierarchy code for {level}: {full_code(code)}"
                    )
            if not delegation.startswith(gov):
                raise ValueError(
                    f"INS delegation {full_code(delegation)} does not belong to "
                    f"governorate {full_code(gov)}"
                )
            if not imada.startswith(delegation):
                raise ValueError(
                    f"INS imada {full_code(imada)} does not belong to "
                    f"delegation {full_code(delegation)}"
                )
            record_unit(
                "governorate", gov, str(row[4] or "").strip(),
                str(row[5] or "").strip() or None, None,
            )
            record_unit(
                "delegation", delegation, str(row[7] or "").strip(),
                str(row[8] or "").strip() or None, full_code(gov),
            )
            record_unit(
                "imada", imada, str(row[10] or "").strip(),
                str(row[11] or "").strip() or None, full_code(delegation),
            )
    finally:
        workbook.close()
    return units


def find_geometry_match(
    current: dict[str, Any], old_by_code: dict[str, dict[str, Any]], old_by_level: dict[str, list[dict[str, Any]]],
    current_to_old: dict[str, str],
) -> tuple[str | None, str, str | None]:
    def parent_matches(previous: dict[str, Any]) -> bool:
        if current["level"] == "governorate":
            return True
        current_parent = current.get("parent_code")
        if not current_parent:
            return not previous.get("parent_code")
        previous_parent = current_to_old.get(current_parent)
        if previous_parent is not None:
            return previous.get("parent_code") == previous_parent
        # Permit a unique child match under a genuinely new parent, but do not
        # reuse geometry from another parent when the current parent exists in
        # the legacy reference and failed reconciliation.
        return current_parent not in old_by_code

    direct = old_by_code.get(current["code"])
    if direct and direct["level"] == current["level"]:
        if parent_matches(direct):
            return direct["code"], "exact_code", None
        return None, "parent_mismatch", (
            f"stable-code geometry belongs to legacy parent {direct.get('parent_code')}; "
            f"current parent maps to {current_to_old.get(current.get('parent_code', ''))}"
        )
    alias = CONTROLLED_NAME_ALIASES.get(current["code"])
    if alias:
        previous = old_by_code.get(alias)
        if previous and previous["level"] == current["level"]:
            if parent_matches(previous):
                return alias, "controlled_verified_alias", "Explicit INS/baseline transliteration correspondence."
            return None, "parent_mismatch", (
                f"controlled alias geometry belongs to legacy parent {previous.get('parent_code')}; "
                f"current parent maps to {current_to_old.get(current.get('parent_code', ''))}"
            )
    current_name = normalize_name(current["name_fr"])
    gov_code = current["numeric_code"][:2]
    candidates = [
        item for item in old_by_level[current["level"]]
        if normalize_name(item["name_fr"]) == current_name
        and (item["numeric_code"][:2] == gov_code or current["level"] == "governorate")
    ]
    candidates_for_other_parents = candidates
    candidates = [item for item in candidates if parent_matches(item)]
    if not candidates and candidates_for_other_parents:
        previous_parent = current_to_old.get(current.get("parent_code", ""))
        previous_parents = sorted({str(item.get("parent_code")) for item in candidates_for_other_parents})
        previous_codes = sorted(item["code"] for item in candidates_for_other_parents)
        return None, "parent_mismatch", (
            f"same-name legacy geometry candidate(s) {', '.join(previous_codes)} belong to "
            f"parent(s) {', '.join(previous_parents)}; "
            f"current parent maps to {previous_parent}"
        )
    if len(candidates) == 1:
        method = (
            "normalized_name" if current["level"] == "governorate"
            else "normalized_name_with_parent" if current_to_old.get(current.get("parent_code", ""))
            else "normalized_name_without_legacy_parent"
        )
        return candidates[0]["code"], method, None
    if len(candidates) > 1:
        return None, "ambiguous", ";".join(item["code"] for item in candidates)
    return None, "unavailable", "no stable code or collision-safe name match"


def as_multipolygon(geometry: BaseGeometry) -> MultiPolygon | None:
    if geometry.is_empty:
        return None
    fixed = geometry.buffer(0) if not geometry.is_valid else geometry
    if fixed.is_empty:
        return None
    if isinstance(fixed, Polygon):
        return MultiPolygon([fixed])
    if isinstance(fixed, MultiPolygon):
        return fixed
    polygons = [part for part in getattr(fixed, "geoms", []) if isinstance(part, Polygon)]
    return MultiPolygon(polygons) if polygons else None


def outside_parent_issue(
    code: str,
    geometry: BaseGeometry,
    parent_code: str,
    parent_geometry: BaseGeometry,
    tolerance_degrees: float = PARENTHOOD_TOLERANCE_DEGREES,
) -> dict[str, Any] | None:
    if (
        geometry.is_empty
        or parent_geometry.is_empty
        or not geometry.is_valid
        or not parent_geometry.is_valid
        or parent_geometry.buffer(tolerance_degrees).covers(geometry)
    ):
        return None
    outside_area = geometry.difference(parent_geometry).area
    return {
        "code": code,
        "issue": "outside_parent",
        "parent_code": parent_code,
        "outside_area_degrees2": outside_area,
        "outside_area_fraction": outside_area / geometry.area if geometry.area else None,
    }


def load_delegation_crosswalk(path: Path) -> dict[str, dict[str, str]]:
    """Load reviewed delegation decisions; never infer reconstruction permission."""
    if not path.is_file():
        raise FileNotFoundError(f"delegation reconstruction crosswalk is required: {path}")

    rows: dict[str, dict[str, str]] = {}
    with path.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            code = full_code(row.get("current_code"))
            if code in rows:
                raise ValueError(f"duplicate delegation crosswalk code: {code}")
            row["current_code"] = code
            rows[code] = row
    return rows


def reconstruct_crosswalk_delegation(
    delegation: dict[str, Any],
    crosswalk_row: dict[str, str] | None,
    current_imadas: list[dict[str, Any]],
    geometry_by_code: dict[str, BaseGeometry],
) -> tuple[MultiPolygon | None, list[str], str | None]:
    """Union matched current INS imadas only when the reviewed crosswalk authorizes it.

    Governorate containment is audited after reconstruction, not used to clip
    the union: the independent governorate baseline is provisional and must not
    trim source-sector geometry.
    """
    if not crosswalk_row or crosswalk_row.get("status") != "NEW_RECONSTRUCTED_DELEGATION":
        return None, [], "crosswalk does not classify this as a new reconstructed delegation"
    if crosswalk_row.get("current_code") != delegation.get("code"):
        return None, [], "crosswalk code does not match the current INS delegation"
    if crosswalk_row.get("reconstruction_method") != CROSSWALK_UNION_METHOD:
        return None, [], "crosswalk does not authorize constituent-sector union"
    if not crosswalk_row.get("legal_decree_source", "").strip():
        return None, [], "crosswalk reconstruction has no legal decree provenance"
    if crosswalk_row.get("governorate_code") != delegation.get("parent_code"):
        return None, [], "crosswalk governorate does not match the current delegation parent"

    children = sorted(
        (item for item in current_imadas if item.get("parent_code") == delegation.get("code")),
        key=lambda item: item["code"],
    )
    if not children:
        return None, [], "reconstruction has no current INS constituent imadas"
    child_codes = [item["code"] for item in children]
    missing = [code for code in child_codes if code not in geometry_by_code]
    if missing:
        return None, child_codes, f"constituent imada geometry is missing: {', '.join(missing)}"

    child_geometries = [geometry_by_code[code] for code in child_codes]
    if any(geometry.is_empty or not geometry.is_valid for geometry in child_geometries):
        return None, child_codes, "constituent imada geometry is empty or invalid"
    geometry = as_multipolygon(unary_union(child_geometries))
    if geometry is None or geometry.is_empty or not geometry.is_valid:
        return None, child_codes, "constituent-sector union is empty or invalid"

    parent_geometry = geometry_by_code.get(delegation.get("parent_code", ""))
    if parent_geometry is None:
        return None, child_codes, "current governorate geometry is unavailable"
    return geometry, child_codes, None


def subtract_reassigned_sectors(
    legacy_parent_geometry: BaseGeometry,
    reassigned_sector_geometries: list[BaseGeometry],
) -> tuple[MultiPolygon | None, float, str | None]:
    """Remove crosswalk-reassigned sectors from the surviving legacy parent polygon."""
    if legacy_parent_geometry.is_empty or not legacy_parent_geometry.is_valid:
        return None, 0.0, "surviving legacy parent geometry is empty or invalid"
    if not reassigned_sector_geometries or any(
        geometry.is_empty or not geometry.is_valid for geometry in reassigned_sector_geometries
    ):
        return None, 0.0, "reassigned constituent-sector geometry is missing or invalid"

    reassigned = unary_union(reassigned_sector_geometries)
    removed_area = legacy_parent_geometry.intersection(reassigned).area
    remainder = as_multipolygon(legacy_parent_geometry.difference(reassigned))
    if remainder is None or remainder.is_empty or not remainder.is_valid:
        return None, removed_area, "reassignment removes the entire surviving legacy parent polygon"
    return remainder, removed_area, None


def subtract_crosswalk_sibling_overlaps(
    delegations: dict[str, dict[str, Any]],
    geometries: dict[str, BaseGeometry],
    reconstructed_codes: set[str],
    tolerance: float = 1e-12,
) -> tuple[dict[str, BaseGeometry], list[dict[str, Any]], list[str]]:
    """Trim legacy sibling polygons only where authorized reconstructed units overlap them."""
    reconstructed_by_parent: dict[str, list[tuple[str, BaseGeometry]]] = defaultdict(list)
    for code in sorted(reconstructed_codes):
        unit = delegations.get(code)
        geometry = geometries.get(code)
        if unit and unit.get("parent_code") and geometry is not None:
            reconstructed_by_parent[unit["parent_code"]].append((code, geometry))

    adjusted_geometries: dict[str, BaseGeometry] = {}
    adjustments: list[dict[str, Any]] = []
    errors: list[str] = []
    for parent_code, reconstructed in sorted(reconstructed_by_parent.items()):
        reconstructed_union = unary_union([geometry for _, geometry in reconstructed])
        for code, unit in sorted(delegations.items()):
            if unit.get("parent_code") != parent_code or code in reconstructed_codes:
                continue
            legacy_geometry = geometries.get(code)
            if legacy_geometry is None:
                continue
            overlapping_codes = [
                reconstructed_code
                for reconstructed_code, geometry in reconstructed
                if legacy_geometry.intersection(geometry).area > tolerance
            ]
            if not overlapping_codes:
                continue

            remainder, removed_area, error = subtract_reassigned_sectors(
                legacy_geometry,
                [reconstructed_union],
            )
            if error or remainder is None:
                errors.append(f"{code}: cannot exclude overlapping crosswalk geometry: {error}")
                continue
            adjusted_geometries[code] = remainder
            adjustments.append({
                "parent_code": parent_code,
                "surviving_current_code": code,
                "reconstructed_current_codes": overlapping_codes,
                "removed_area_degrees2": removed_area,
            })
    return adjusted_geometries, adjustments, errors


def load_tunisia_country_boundary(path: Path) -> tuple[MultiPolygon, dict[str, Any]]:
    """Read Tunisia's admin-level-2 OSM relation from the already-acquired PBF."""
    if not path.is_file():
        raise FileNotFoundError(f"national boundary source is required: {path}")

    from osmium import FileProcessor
    from osmium import geom as osmium_geom

    factory = osmium_geom.WKBFactory()
    matches: list[tuple[int, bytes, dict[str, str]]] = []
    for obj in FileProcessor(str(path)).with_areas():
        if not obj.is_area() or obj.from_way():
            continue
        tags = dict(obj.tags)
        country_codes = set((tags.get("ISO3166-1") or "").split(";"))
        if (
            tags.get("boundary") == "administrative"
            and tags.get("admin_level") == "2"
            and "TN" in country_codes
        ):
            # Pyosmium objects are iterator-backed; serialize while this object is valid.
            matches.append((obj.orig_id(), factory.create_multipolygon(obj), tags))

    if len(matches) != 1:
        raise ValueError(f"expected one Tunisia admin_level=2 relation in {path}, found {len(matches)}")

    relation_id, geometry_wkb, tags = matches[0]
    geometry = as_multipolygon(wkb.loads(geometry_wkb))
    if geometry is None or not geometry.is_valid or geometry.is_empty:
        raise ValueError(f"Tunisia relation {relation_id} has no valid polygon geometry")

    snapshot_match = re.search(r"-(\d{6})\.osm\.pbf$", path.name)
    snapshot_date = (
        datetime.strptime(snapshot_match.group(1), "%y%m%d")
        .replace(tzinfo=timezone.utc)
        .date()
        .isoformat()
        if snapshot_match
        else None
    )
    properties = {
        "country_code": "TN",
        "source_relation_id": relation_id,
        "source_provider": "OpenStreetMap contributors via Geofabrik",
        "source_url": OSM_URL,
        "source_snapshot_date": snapshot_date,
        "source_pbf_local_path": str(path),
        "source_pbf_sha256": sha256(path),
        "source_geometry_role": "admin polygon clipping only; never used as the filled land mask",
        "source_tags": {
            key: tags[key]
            for key in ("boundary", "admin_level", "ISO3166-1", "name", "name:en")
            if key in tags
        },
    }
    return geometry, properties


def write_csv(path: Path, rows: list[dict[str, Any]], fieldnames: list[str]) -> None:
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--population-workbook", type=Path, default=Path("external/phase7/admin/ins/Population_Secteur_Age_Sexe_Dynamique.xlsx"))
    parser.add_argument("--old-dir", type=Path, default=Path("data/stage2/provisional"))
    parser.add_argument("--ministry-dir", type=Path, default=Path("external/phase7/admin/ministry"))
    parser.add_argument("--osm-pbf", type=Path, default=Path("data/stage4/phase3/tunisia-260831.osm.pbf"))
    parser.add_argument("--delegation-crosswalk", type=Path, default=Path("data/stage2/delegation_crosswalk.csv"))
    parser.add_argument("--out-dir", type=Path, default=Path("external/phase7/admin"))
    args = parser.parse_args()
    args.out_dir.mkdir(parents=True, exist_ok=True)

    country_boundary, boundary_properties = load_tunisia_country_boundary(args.osm_pbf)
    old = load_old_geometry(args.old_dir)
    old_by_level = {level: [item for item in old.values() if item["level"] == level] for level in LEVELS}
    current = load_ins_hierarchy(args.population_workbook)
    delegation_crosswalk = load_delegation_crosswalk(args.delegation_crosswalk)
    current_delegation_codes = set(current["delegation"])
    unrecognized_reconstruction_codes = sorted(
        code for code, row in delegation_crosswalk.items()
        if row.get("status") == "NEW_RECONSTRUCTED_DELEGATION"
        and code not in current_delegation_codes
    )
    if unrecognized_reconstruction_codes:
        raise ValueError(
            "delegation crosswalk contains reconstruction codes absent from the current INS hierarchy: "
            + ", ".join(unrecognized_reconstruction_codes)
        )
    current_flat = [item for level in LEVELS for item in current[level].values()]
    old_by_code = old
    current_to_old: dict[str, str] = {}
    match_rows: list[dict[str, Any]] = []
    for level in LEVELS:
        for item in sorted(current[level].values(), key=lambda value: value["code"]):
            old_code, method, note = find_geometry_match(item, old_by_code, old_by_level, current_to_old)
            if old_code:
                current_to_old[item["code"]] = old_code
            match_rows.append({
                "level": level, "previous_code": old_code or "", "current_code": item["code"],
                "previous_name_fr": old.get(old_code, {}).get("name_fr", "") if old_code else "",
                "current_name_fr": item["name_fr"], "previous_parent_code": old.get(old_code, {}).get("parent_code", "") if old_code else "",
                "current_parent_code": item["parent_code"] or "", "match_method": method,
                "relation": "exact_stable_code" if method == "exact_code" and old.get(old_code, {}).get("parent_code") == item["parent_code"] and normalize_name(old.get(old_code, {}).get("name_fr")) == normalize_name(item["name_fr"]) else "reconciled_alias" if method == "controlled_verified_alias" else "reconciled_name" if old_code else "new_current_unit",
                "notes": note or "",
            })
    for item in sorted(old.values(), key=lambda value: value["code"]):
        if item["code"] not in current_to_old.values():
            census_exempt = item["code"] in CENSUS_EXEMPT_ADMIN_CODES
            match_rows.append({
                "level": item["level"], "previous_code": item["code"], "current_code": "",
                "previous_name_fr": item["name_fr"], "current_name_fr": "", "previous_parent_code": item.get("parent_code") or "",
                "current_parent_code": item.get("parent_code") if census_exempt else "",
                "match_method": "census_exempt_admin_geometry" if census_exempt else "removed_previous_unit",
                "relation": "census_exempt_admin_geometry" if census_exempt else "removed_previous_unit",
                "notes": (
                    "Administrative territory retained for map coverage; RGPH 2024 population value is unavailable."
                    if census_exempt else "No current INS RGPH 2024 code matched this previous geometry row."
                ),
            })

    old_geometry_by_current: dict[str, BaseGeometry] = {
        code: old[old_code]["geometry"] for code, old_code in current_to_old.items()
    }
    # Keep each matched source polygon's internal partition intact and clip
    # only to the independently sourced national relation. Rebuilding a parent
    # from current INS children is incorrect here: the RGPH hierarchy has a
    # different code/count set from the supplied cartographic baseline, so a
    # child union silently clips valid parent territory (notably in southern
    # governorates). Parent/child consistency is audited below.
    geometry_rows: list[dict[str, Any]] = []
    geojson_features: list[dict[str, Any]] = []
    clipped_geometry_count = 0
    removed_area_degrees2 = 0.0
    for item in current_flat:
        source_geometry = (
            as_multipolygon(old_geometry_by_current[item["code"]])
            if item["code"] in old_geometry_by_current
            else None
        )
        geometry = None
        if source_geometry is not None:
            clipped = source_geometry.intersection(country_boundary)
            removed_area = max(0.0, source_geometry.area - clipped.area)
            removed_area_degrees2 += removed_area
            clipped_geometry_count += removed_area > 1e-12
            geometry = as_multipolygon(clipped)
        status = "provisional_reconciled" if geometry else "unavailable"
        provider = "legacy_boundary_reconciled_by_ins_code_or_name" if geometry else "unavailable"
        row = {
            **item,
            "revision": REVISION,
            "is_current": True,
            "geometry_status": status,
            "geometry_provider": provider,
            "geometry_authority": "provisional_derived",
            "geometry_available": bool(geometry),
            "national_boundary_clip_relation_id": boundary_properties["source_relation_id"],
            "geometry_reconstruction_method": "",
            "geometry_reconstruction_source": "",
            "geometry_reconstruction_children": "",
        }
        geometry_rows.append(row)
        if geometry:
            geojson_features.append({"type": "Feature", "properties": {key: value for key, value in row.items() if key not in {"geometry"}}, "geometry": mapping(geometry)})

    geometry_issues: list[dict[str, Any]] = []
    geom_map = {feature["properties"]["code"]: shape(feature["geometry"]) for feature in geojson_features}
    by_code = {row["code"]: row for row in geometry_rows}
    feature_by_code = {feature["properties"]["code"]: feature for feature in geojson_features}

    reconstructed_delegations = 0
    reconstruction_failures: list[str] = []
    reconstructed_units: list[tuple[dict[str, Any], dict[str, str], list[str]]] = []
    for item in current["delegation"].values():
        crosswalk_row = delegation_crosswalk.get(item["code"])
        if not crosswalk_row or crosswalk_row.get("status") != "NEW_RECONSTRUCTED_DELEGATION":
            continue
        row = by_code[item["code"]]
        if row["geometry_available"]:
            raise ValueError(
                f"crosswalk marks {item['code']} as new, but a legacy geometry match was also found"
            )
        geometry, child_codes, error = reconstruct_crosswalk_delegation(
            item,
            crosswalk_row,
            list(current["imada"].values()),
            geom_map,
        )
        if geometry is None:
            reconstruction_failures.append(f"{item['code']}: {error}")
            continue

        row.update(
            geometry_status="provisional_reconciled",
            geometry_provider="verified_decree_crosswalk_constituent_sector_union",
            geometry_available=True,
            geometry_reconstruction_method=CROSSWALK_UNION_METHOD,
            geometry_reconstruction_source=crosswalk_row["legal_decree_source"].strip(),
            geometry_reconstruction_children=";".join(child_codes),
        )
        geom_map[item["code"]] = geometry
        feature = {
            "type": "Feature",
            "properties": {key: value for key, value in row.items() if key != "geometry"},
            "geometry": mapping(geometry),
        }
        geojson_features.append(feature)
        feature_by_code[item["code"]] = feature
        reconciliation = next(
            match for match in match_rows
            if match["level"] == "delegation" and match["current_code"] == item["code"]
        )
        reconciliation["match_method"] = "crosswalk_constituent_sector_union"
        reconciliation["notes"] = (
            f"New current INS unit; geometry is the union of {len(child_codes)} matched current INS "
            f"imadas under {CROSSWALK_UNION_METHOD}. Legal basis: "
            f"{crosswalk_row['legal_decree_source'].strip()}. Geometry remains provisional."
        )
        reconstructed_delegations += 1
        reconstructed_units.append((item, crosswalk_row, child_codes))

    if reconstruction_failures:
        raise ValueError(
            "approved delegation reconstructions failed validation: "
            + " | ".join(reconstruction_failures)
        )

    current_delegations_by_previous_code: dict[str, list[str]] = defaultdict(list)
    for current_code, previous_code in current_to_old.items():
        if current_code in current["delegation"]:
            current_delegations_by_previous_code[previous_code].append(current_code)

    parent_adjustments: list[dict[str, Any]] = []
    for new_delegation, crosswalk_row, child_codes in reconstructed_units:
        child_codes_by_previous_parent: dict[str, list[str]] = defaultdict(list)
        for child_code in child_codes:
            reconciliation = next(
                match for match in match_rows
                if match["level"] == "imada" and match["current_code"] == child_code
            )
            previous_parent_code = reconciliation["previous_parent_code"]
            if previous_parent_code:
                child_codes_by_previous_parent[previous_parent_code].append(child_code)

        for previous_parent_code, moved_child_codes in sorted(child_codes_by_previous_parent.items()):
            target_codes = current_delegations_by_previous_code.get(previous_parent_code, [])
            if len(target_codes) > 1:
                reconstruction_failures.append(
                    f"{new_delegation['code']}: previous parent {previous_parent_code} maps to multiple current delegations {target_codes}"
                )
                continue
            if not target_codes:
                parent_adjustments.append({
                    "previous_parent_code": previous_parent_code,
                    "surviving_current_code": None,
                    "reassigned_to": new_delegation["code"],
                    "constituent_imada_codes": sorted(moved_child_codes),
                    "removed_area_degrees2": 0.0,
                    "note": "no current delegation retains this previous parent geometry",
                })
                continue

            target_code = target_codes[0]
            if target_code == new_delegation["code"]:
                reconstruction_failures.append(
                    f"{new_delegation['code']}: reassigned sectors resolve back to the new delegation"
                )
                continue
            target_row = by_code[target_code]
            target_geometry = geom_map.get(target_code)
            if target_geometry is None:
                reconstruction_failures.append(
                    f"{new_delegation['code']}: surviving previous parent {target_code} has no geometry to adjust"
                )
                continue

            sector_geometries = [geom_map[code] for code in moved_child_codes]
            adjusted_geometry, removed_area, error = subtract_reassigned_sectors(
                target_geometry,
                sector_geometries,
            )
            if error or adjusted_geometry is None:
                reconstruction_failures.append(
                    f"{new_delegation['code']}: cannot adjust surviving parent {target_code}: {error}"
                )
                continue

            parent_adjustments.append({
                "previous_parent_code": previous_parent_code,
                "surviving_current_code": target_code,
                "reassigned_to": new_delegation["code"],
                "constituent_imada_codes": sorted(moved_child_codes),
                "removed_area_degrees2": removed_area,
            })
            if removed_area <= 1e-12:
                continue

            target_row.update(
                geometry_provider="verified_crosswalk_reassigned_sector_subtraction",
                geometry_reconstruction_method="ST_Difference(legacy_parent, ST_Union(reassigned_constituent_sectors))",
            )
            existing_sources = [
                value for value in target_row["geometry_reconstruction_source"].split(" | ") if value
            ]
            source = crosswalk_row["legal_decree_source"].strip()
            target_row["geometry_reconstruction_source"] = " | ".join(dict.fromkeys([*existing_sources, source]))
            existing_children = [
                value for value in target_row["geometry_reconstruction_children"].split(";") if value
            ]
            target_row["geometry_reconstruction_children"] = ";".join(
                sorted(set(existing_children + moved_child_codes))
            )
            geom_map[target_code] = adjusted_geometry
            feature = feature_by_code[target_code]
            feature["geometry"] = mapping(adjusted_geometry)
            feature["properties"] = {
                key: value for key, value in target_row.items() if key != "geometry"
            }

            previous_match = next(
                match for match in match_rows
                if match["level"] == "delegation" and match["current_code"] == target_code
            )
            note = (
                f"Legacy polygon subtracts {len(moved_child_codes)} current imada reassigned to "
                f"{new_delegation['code']} under the cited crosswalk decree; geometry remains provisional."
            )
            previous_match["notes"] = "; ".join(filter(None, [previous_match["notes"], note]))

    reconstructed_codes = {item["code"] for item, _, _ in reconstructed_units}
    sibling_geometry_updates, sibling_overlap_adjustments, sibling_overlap_errors = (
        subtract_crosswalk_sibling_overlaps(
            current["delegation"],
            geom_map,
            reconstructed_codes,
        )
    )
    reconstruction_failures.extend(sibling_overlap_errors)
    reconstructed_metadata = {
        item["code"]: (crosswalk_row, child_codes)
        for item, crosswalk_row, child_codes in reconstructed_units
    }
    for adjustment in sibling_overlap_adjustments:
        target_code = adjustment["surviving_current_code"]
        target_row = by_code[target_code]
        reconstructed_sources = [
            reconstructed_metadata[code][0]["legal_decree_source"].strip()
            for code in adjustment["reconstructed_current_codes"]
        ]
        reconstructed_children = [
            child_code
            for code in adjustment["reconstructed_current_codes"]
            for child_code in reconstructed_metadata[code][1]
        ]
        target_row.update(
            geometry_provider="verified_crosswalk_sibling_overlap_subtraction",
            geometry_reconstruction_method=(
                "ST_Difference(legacy_sibling, ST_Union(crosswalk_reconstructed_delegations))"
            ),
        )
        existing_sources = [
            value for value in target_row["geometry_reconstruction_source"].split(" | ") if value
        ]
        target_row["geometry_reconstruction_source"] = " | ".join(
            dict.fromkeys([*existing_sources, *reconstructed_sources])
        )
        existing_children = [
            value for value in target_row["geometry_reconstruction_children"].split(";") if value
        ]
        target_row["geometry_reconstruction_children"] = ";".join(
            sorted(set(existing_children + reconstructed_children))
        )
        geom_map[target_code] = sibling_geometry_updates[target_code]
        feature = feature_by_code[target_code]
        feature["geometry"] = mapping(sibling_geometry_updates[target_code])
        feature["properties"] = {
            key: value for key, value in target_row.items() if key != "geometry"
        }

        previous_match = next(
            match for match in match_rows
            if match["level"] == "delegation" and match["current_code"] == target_code
        )
        note = (
            "Legacy sibling polygon excludes areas covered by crosswalk-authorized reconstructed "
            f"delegations {', '.join(adjustment['reconstructed_current_codes'])}; geometry remains provisional."
        )
        previous_match["notes"] = "; ".join(filter(None, [previous_match["notes"], note]))

    if reconstruction_failures:
        raise ValueError(
            "crosswalk reassignment adjustments failed validation: "
            + " | ".join(reconstruction_failures)
        )
    expected_reconstructions = sum(
        row.get("status") == "NEW_RECONSTRUCTED_DELEGATION"
        for row in delegation_crosswalk.values()
    )
    if reconstructed_delegations != expected_reconstructions:
        raise ValueError(
            f"reconstructed {reconstructed_delegations} of {expected_reconstructions} crosswalk-authorized delegations"
        )

    for row in geometry_rows:
        geometry = geom_map.get(row["code"])
        if geometry is None:
            geometry_issues.append({"code": row["code"], "issue": "geometry_unavailable"})
            continue
        if not geometry.is_valid:
            geometry_issues.append({"code": row["code"], "issue": "invalid", "detail": explain_validity(geometry)})
        parent_code = row.get("parent_code")
        parent_geometry = geom_map.get(parent_code)
        if parent_geometry is not None:
            issue = outside_parent_issue(
                row["code"], geometry, parent_code, parent_geometry
            )
            if issue:
                geometry_issues.append(issue)
    overlap_summary: dict[str, Any] = {}
    overlap_pairs: dict[str, list[dict[str, Any]]] = {}
    for parent_level, child_level in (("governorate", "delegation"), ("delegation", "imada")):
        overlap_area = 0.0
        child_area = 0.0
        level_pairs: list[dict[str, Any]] = []
        for parent in current[parent_level].values():
            children = [child for child in current[child_level].values() if child["parent_code"] == parent["code"] and child["code"] in geom_map]
            geoms = [geom_map[child["code"]] for child in children]
            child_area += sum(geometry.area for geometry in geoms)
            overlap_area += max(0.0, sum(geom.area for geom in geoms) - unary_union(geoms).area) if geoms else 0.0
            for index, first in enumerate(children):
                for second in children[index + 1:]:
                    pair_overlap = geom_map[first["code"]].intersection(geom_map[second["code"]]).area
                    if pair_overlap > 1e-12:
                        level_pairs.append({
                            "parent_code": parent["code"],
                            "code_a": first["code"],
                            "code_b": second["code"],
                            "overlap_area_degrees2": pair_overlap,
                        })
        overlap_summary[f"{parent_level}_to_{child_level}"] = {"overlap_area_degrees2": overlap_area, "child_area_degrees2": child_area, "tolerance_degrees2": 1e-10}
        overlap_pairs[f"{parent_level}_to_{child_level}"] = level_pairs
        if overlap_area > 1e-10:
            reconstruction_failures.append(
                f"{parent_level}/{child_level} sibling overlap {overlap_area:.12g} exceeds 1e-10 degrees squared"
            )
    if reconstruction_failures:
        raise ValueError(
            "crosswalk geometry topology validation failed: "
            + " | ".join(reconstruction_failures)
        )

    counts = {level: len(current[level]) for level in LEVELS}
    old_counts = Counter(item["level"] for item in old.values())
    ministry_counts = {
        "delegation": ministry_count_rows(args.ministry_dir / "delegation_counts.html"),
        "imada": ministry_count_rows(args.ministry_dir / "sector_counts.html"),
    }
    ministry_observed = {"governorate": 24, "delegation": sum(ministry_counts["delegation"].values()), "imada": sum(ministry_counts["imada"].values())}
    osm_counts: dict[str, int] = {}
    if args.osm_pbf.exists():
        try:
            from osmium import FileProcessor
            osm_counter = Counter()
            for obj in FileProcessor(str(args.osm_pbf)):
                if type(obj).__name__ == "Relation" and obj.tags.get("boundary") == "administrative" and obj.tags.get("admin_level") in {"4", "5", "6"} and obj.tags.get("ref:tn:codegeo"):
                    osm_counter[obj.tags.get("admin_level")] += 1
            osm_counts = {"governorate": osm_counter.get("4", 0), "delegation": osm_counter.get("5", 0), "imada": osm_counter.get("6", 0)}
        except (ImportError, OSError, RuntimeError, ValueError) as exc:  # pragma: no cover - optional local source
            osm_counts = {"error": str(exc)}

    manifest_sources = []
    files = [
        ("ins_rgph2024_population", args.population_workbook, INS_URL, "INS", "current statistical hierarchy and population authority", "official_tunisia"),
        ("ministry_delegation_counts", args.ministry_dir / "delegation_counts.html", MINISTRY_URLS["delegation_counts"], "Direction Générale des Affaires Régionales", "administrative count reference", "official_tunisia"),
        ("ministry_sector_counts", args.ministry_dir / "sector_counts.html", MINISTRY_URLS["sector_counts"], "Direction Générale des Affaires Régionales", "sector count reference", "official_tunisia"),
        ("ministry_delegations", args.ministry_dir / "delegations.html", MINISTRY_URLS["delegations"], "Direction Générale des Affaires Régionales", "delegation name reference", "official_tunisia"),
        ("ministry_sectors", args.ministry_dir / "sectors_ar.html", MINISTRY_URLS["sectors"], "Direction Générale des Affaires Régionales", "sector name reference", "official_tunisia"),
        ("delegation_geometry_crosswalk", args.delegation_crosswalk, "INS hierarchy and cited Tunisian government decrees", "Smart CapEx reviewed crosswalk", "explicit authority for reconstructing new delegation geometry from constituent INS imadas", "provisional_derived"),
        ("previous_geometry", args.old_dir / "imadas.geojson", "supplied tun_admin_boundaries.geojson.zip", "Smart CapEx Stage 2", "previous geometry baseline", "provisional_derived"),
        ("osm_relation_audit", args.osm_pbf, OSM_URL, "OpenStreetMap contributors via Geofabrik", "relation-count audit and country clipping geometry from the Tunisia admin_level=2 relation", "community_mapped_non_official"),
    ]
    for source_id, path, url, provider, role, authority in files:
        entry = {"id": source_id, "url": url, "provider": provider, "source_role": role, "authority_category": authority, "local_path": str(path), "retrieved_at": source_timestamp(path) if path.exists() else None, "file_sha256": sha256(path) if path.exists() else None, "bytes": path.stat().st_size if path.exists() else None, "status": "acquired" if path.exists() else "missing"}
        if path.suffix == ".html" and path.exists():
            entry["source_modified"] = ministry_modified(path)
        if source_id == "osm_relation_audit" and path.exists():
            entry["selected_country_relation_id"] = boundary_properties["source_relation_id"]
            entry["selected_country_relation_tags"] = boundary_properties["source_tags"]
        manifest_sources.append(entry)

    output_manifest = {
        "revision": REVISION,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "landing_pages": {"ins": INS_LANDING, "ministry": "https://opendata.interieur.gov.tn/fr/datas/index/source:4"},
        "sources": manifest_sources,
        "coverage": {
            "country": "Tunisia",
            "crs": "EPSG:4326",
            "geometry_extent": "legacy administrative polygons clipped to the OpenStreetMap Tunisia country relation; no official delimitation claim",
            "national_boundary_clip": boundary_properties,
            "clip_use_note": "The OSM relation can include offshore water and is used only to trim admin polygons; the map land mask remains based on the land-only governorate union.",
        },
        "delegation_geometry_reconstruction": {
            "method": CROSSWALK_UNION_METHOD,
            "crosswalk": str(args.delegation_crosswalk),
            "units_reconstructed": reconstructed_delegations,
            "codes": sorted(
                row["code"] for row in geometry_rows
                if row["geometry_reconstruction_method"] == CROSSWALK_UNION_METHOD
            ),
            "geometry_authority": "provisional_derived",
            "surviving_parent_adjustments": parent_adjustments,
            "sibling_overlap_adjustments": sibling_overlap_adjustments,
            "current_parent_units_adjusted": sorted({
                row["surviving_current_code"] for row in parent_adjustments
                if row["surviving_current_code"] and row["removed_area_degrees2"] > 1e-12
            }),
            "current_sibling_units_adjusted": sorted({
                row["surviving_current_code"] for row in sibling_overlap_adjustments
                if row["removed_area_degrees2"] > 1e-12
            }),
        },
        "observed_counts": {"previous_geometry": dict(old_counts), "ins_current": counts, "ministry_dgar": ministry_observed, "osm_relation_audit": osm_counts},
        "count_conflicts": [
            {"level": level, "ins_current": counts[level], "ministry_dgar": ministry_observed.get(level), "delta": counts[level] - ministry_observed.get(level, counts[level])}
            for level in ("governorate", "delegation", "imada") if counts[level] != ministry_observed.get(level)
        ],
        "license": {"ins": "Public official statistical resource; selected resource does not state a separate redistribution license", "ministry": "Creative Commons Attribution 3.0 non transposé as shown on the Ministry portal", "geometry": "legacy baseline terms not supplied; OSM boundary source available under ODbL 1.0; geometry remains provisional and non-official"},
    }

    write_csv(args.out_dir / "current_hierarchy.csv", geometry_rows, ["code", "numeric_code", "level", "name_fr", "name_ar", "parent_code", "revision", "is_current", "geometry_status", "geometry_provider", "geometry_authority", "geometry_available", "national_boundary_clip_relation_id", "geometry_reconstruction_method", "geometry_reconstruction_source", "geometry_reconstruction_children"])
    write_csv(args.out_dir / "admin_crosswalk_previous_current.csv", match_rows, ["level", "previous_code", "current_code", "previous_name_fr", "current_name_fr", "previous_parent_code", "current_parent_code", "match_method", "relation", "notes"])
    (args.out_dir / "source_manifest.json").write_text(json.dumps(output_manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (args.out_dir / "hierarchy_diff.json").write_text(json.dumps({
        "revision": REVISION, "previous_revision": "stage2.tunisia.admin.provisional.v1", "counts": {"previous": dict(old_counts), "current": counts, "ministry_dgar_reference": ministry_observed},
        "current_only": [row for row in match_rows if row["relation"] == "new_current_unit"],
        "previous_only": [row for row in match_rows if row["relation"] == "removed_previous_unit"],
        "reconciled_name_or_parent_changes": [row for row in match_rows if row["relation"] in {"reconciled_name", "reconciled_alias"}],
        "conflicts": output_manifest["count_conflicts"],
    }, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (args.out_dir / "geometry_audit.json").write_text(json.dumps({
        "revision": REVISION,
        "geometry_status": "provisional_reconciled",
        "geometry_provider": "legacy_boundary_reconciled_by_ins_code_or_name",
        "geometry_provider_counts": dict(Counter(row["geometry_provider"] for row in geometry_rows)),
        "delegation_geometry_reconstruction": output_manifest["delegation_geometry_reconstruction"],
        "units_total": len(geometry_rows),
        "units_with_geometry": sum(1 for row in geometry_rows if row["geometry_available"]),
        "units_without_geometry": sum(1 for row in geometry_rows if not row["geometry_available"]),
        "issues": geometry_issues,
        "overlap_summary": overlap_summary,
        "overlap_pairs": overlap_pairs,
        "parenthood_tolerance": "1e-9 degrees buffer",
        "national_boundary_clip": {
            "source_relation_id": boundary_properties["source_relation_id"],
            "units_clipped": clipped_geometry_count,
            "removed_area_degrees2": removed_area_degrees2,
            "offshore_water_used_as_fill": False,
        },
        "national_coverage_note": "No official current polygon source was available; legacy administrative geometry is clipped to the community-mapped OSM country relation, which is not an official delimitation.",
    }, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (args.out_dir / "current_hierarchy.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": geojson_features}, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    (args.out_dir / "tunisia_country_boundary.geojson").write_text(json.dumps({
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "properties": boundary_properties,
            "geometry": mapping(country_boundary),
        }],
    }, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")

    print(json.dumps({"revision": REVISION, "previous_counts": dict(old_counts), "ins_current_counts": counts, "ministry_dgar_counts": ministry_observed, "geometry_available": sum(1 for row in geometry_rows if row["geometry_available"]), "geometry_unavailable": sum(1 for row in geometry_rows if not row["geometry_available"]), "crosswalk_reconstructed_delegations": reconstructed_delegations, "crosswalk_adjusted_legacy_delegations": len(output_manifest["delegation_geometry_reconstruction"]["current_parent_units_adjusted"]), "crosswalk_adjusted_sibling_delegations": len(output_manifest["delegation_geometry_reconstruction"]["current_sibling_units_adjusted"]), "country_boundary_relation_id": boundary_properties["source_relation_id"], "units_clipped": clipped_geometry_count, "removed_area_degrees2": removed_area_degrees2, "crosswalk_rows": len(match_rows), "count_conflicts": output_manifest["count_conflicts"]}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
