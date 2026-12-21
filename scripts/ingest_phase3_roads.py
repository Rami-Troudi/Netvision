#!/usr/bin/env python3
"""Publish a pinned Overture Transportation segment extract to PostGIS with governed OSM route enrichment.

The national GeoParquet artifact is intentionally external to Git. The loader
normalizes transport geometry, structured route identity, multilingual names,
and multi-route memberships; it does not invent access, cost, capacity, or
site-feasibility scores. Existing published roads remain readable until the
replacement transaction commits successfully.
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import re
import time
from pathlib import Path
from typing import Any

import asyncpg
import pyarrow.parquet as pq
from acquire_phase3_roads import (
    PINNED_TOOL,
    acquisition_cells,
    dataset_checksum,
    validate_cell_record,
)
from road_boundary_contract import BOUNDARY_CONTRACT_VERSION, enforce_boundary_contract
from route_alias_registry import (
    NORMALIZATION_VERSION,
    RouteAliasRegistry,
    load_route_alias_registry,
    normalize_route_ref,
)
from shapely import from_wkb
from shapely.geometry import LineString, MultiLineString, shape
from shapely.validation import make_valid
from stage7_overture_roads_contract import (
    load_manifest as load_overture_roads_manifest,
)
from stage7_overture_roads_contract import (
    validate_manifest_payload as validate_overture_roads_manifest,
)

EXPECTED_RELEASE = "2026-08-19.0"
EXPECTED_CHECKSUM = ""
DEFAULT_MANIFEST = Path("analysis/phase3/phase3_road_source_manifest.json")
DEFAULT_BOUNDARY = Path("data/stage4/phase2/work/tunisia-processing-boundary.geojson")
DEFAULT_OSM_INDEX = Path("data/stage4/phase3/osm_tunisia_parsed_refs_v2.json")
DEFAULT_ALIAS_CSV = Path("analysis/reference/tunisia_road_reference_aliases.csv")
DEFAULT_SOURCE_CONTRACT = Path("analysis/reference/tunisia_road_semantic_sources.json")

ROAD_CLASSES = {"motorway", "trunk", "primary", "secondary", "tertiary", "local", "path", "unknown"}

def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def normalize_road_class(value: Any) -> str:
    raw = str(value or "").strip().lower().replace(" ", "_")
    aliases = {
        "motorway_link": "motorway",
        "trunk_link": "trunk",
        "primary_link": "primary",
        "secondary_link": "secondary",
        "tertiary_link": "tertiary",
        "street": "local",
        "residential": "local",
        "service": "local",
        "unclassified": "local",
        "living_street": "local",
        "track": "path",
        "footway": "path",
        "pathway": "path",
        "pedestrian": "path",
        "cycleway": "path",
        "bridleway": "path",
        "steps": "path",
    }
    normalized = aliases.get(raw, raw)
    return normalized if normalized in ROAD_CLASSES else "unknown"


def is_arabic_text(text: str | None) -> bool:
    if not text:
        return False
    return any("\u0600" <= c <= "\u06FF" for c in text)


def is_latin_text(text: str | None) -> bool:
    if not text:
        return False
    return any("a" <= c.lower() <= "z" for c in text)


def extract_names_and_routes(
    names_struct: Any,
    routes_list: Any = None,
    osm_ways: dict[str, Any] | None = None,
    osm_relations: dict[str, Any] | None = None,
    osm_way_to_rels: dict[str, list[str]] | None = None,
    sources_list: Any = None,
    alias_registry: RouteAliasRegistry | None = None,
) -> dict[str, Any]:
    if isinstance(names_struct, dict) and "names" in names_struct and routes_list is None:
        row = names_struct
        names_struct = row.get("names")
        routes_list = row.get("routes")
        sources_list = row.get("sources")

    primary = names_struct.get("primary") if isinstance(names_struct, dict) else None
    fr = None
    ar = None

    if isinstance(names_struct, dict):
        common = names_struct.get("common")
        if isinstance(common, list):
            for item in common:
                if isinstance(item, (list, tuple)) and len(item) >= 2:
                    k, v = item[0], item[1]
                    if k == "fr" and not fr and v:
                        fr = str(v).strip()
                    elif k == "ar" and not ar and v:
                        ar = str(v).strip()
        elif isinstance(common, dict):
            if "fr" in common and not fr and common["fr"]:
                fr = str(common["fr"]).strip()
            if "ar" in common and not ar and common["ar"]:
                ar = str(common["ar"]).strip()

        rules = names_struct.get("rules")
        if isinstance(rules, list):
            for r in rules:
                if isinstance(r, dict):
                    lang = r.get("language")
                    val = r.get("value")
                    if lang == "fr" and not fr and val:
                        fr = str(val).strip()
                    elif lang == "ar" and not ar and val:
                        ar = str(val).strip()

    if primary:
        primary_str = str(primary).strip()
        has_ar = bool(re.search(r'[\u0600-\u06FF]', primary_str))
        if has_ar and not ar:
            ar = primary_str
        elif not has_ar and not fr:
            fr = primary_str
    else:
        primary_str = fr or ar

    # Extract all structured route memberships
    memberships: list[dict[str, Any]] = []
    route_keys: list[str] = []

    if isinstance(routes_list, list):
        for r in routes_list:
            if isinstance(r, dict):
                raw_ref = r.get("ref") or r.get("symbol")
                net = r.get("network")
                rname = r.get("name")
                norm_ref = normalize_route_ref(raw_ref, alias_registry)
                if not norm_ref and rname:
                    norm_ref = normalize_route_ref(rname, alias_registry)

                rkey = norm_ref
                if rkey and rkey not in route_keys:
                    route_keys.append(rkey)

                memberships.append({
                    "route_key": rkey,
                    "route_ref_raw": str(raw_ref) if raw_ref else None,
                    "route_ref_normalized": norm_ref,
                    "route_network": str(net) if net else None,
                    "route_name": str(rname) if rname else None,
                    "wikidata": str(r.get("wikidata")) if r.get("wikidata") else None,
                    "between": r.get("between"),
                    "identity_source": "overture_structured_route",
                    "source_record_id": None,
                    "route_name_is_route_level": bool(rname),
                })

    # Governed OSM Join via sources[].record_id
    if osm_ways and isinstance(sources_list, list):
        for src in sources_list:
            if isinstance(src, dict):
                rec_id = src.get("record_id")
                if rec_id and isinstance(rec_id, str) and rec_id.startswith("w"):
                    osm_way_id = rec_id[1:].split("@")[0]
                    if osm_way_id in osm_ways:
                        osm_way = osm_ways[osm_way_id]
                        o_ref = osm_way.get("ref") or osm_way.get("int_ref") or osm_way.get("nat_ref") or osm_way.get("reg_ref")
                        o_norm = normalize_route_ref(o_ref, alias_registry)
                        if o_norm and o_norm not in route_keys:
                            route_keys.append(o_norm)
                            memberships.append({
                                "route_key": o_norm,
                                "route_ref_raw": str(o_ref) if o_ref else o_norm,
                                "route_ref_normalized": o_norm,
                                "route_network": None,
                                "route_name": osm_way.get("name"),
                                "wikidata": None,
                                "between": None,
                                "identity_source": "overture_linked_osm_way_ref",
                                "source_record_id": f"w{osm_way_id}",
                                "route_name_is_route_level": False,
                            })

                        if not fr and osm_way.get("name_fr"):
                            fr = osm_way.get("name_fr")
                        if not ar and osm_way.get("name_ar"):
                            ar = osm_way.get("name_ar")
                        if not primary_str and osm_way.get("name"):
                            primary_str = osm_way.get("name")

                        if osm_way_to_rels and osm_relations:
                            rel_ids = osm_way_to_rels.get(osm_way_id, [])
                            for rel_id in rel_ids:
                                if rel_id in osm_relations:
                                    rel = osm_relations[rel_id]
                                    rel_ref = normalize_route_ref(rel.get("ref") or rel.get("int_ref"), alias_registry)
                                    if rel_ref and rel_ref not in route_keys:
                                        route_keys.append(rel_ref)
                                        memberships.append({
                                            "route_key": rel_ref,
                                            "route_ref_raw": str(rel.get("ref")) if rel.get("ref") else rel_ref,
                                            "route_ref_normalized": rel_ref,
                                            "route_network": str(rel.get("network")) if rel.get("network") else None,
                                            "route_name": str(rel.get("name")) if rel.get("name") else None,
                                            "wikidata": str(rel.get("wikidata")) if rel.get("wikidata") else None,
                                            "between": None,
                                            "identity_source": "overture_linked_osm_relation",
                                            "source_record_id": f"r{rel_id}",
                                            "route_name_is_route_level": bool(rel.get("name")),
                                        })

    # A descriptive route object without an explicit normalized ref is evidence
    # about a name, not enough evidence to create canonical membership.
    memberships = [membership for membership in memberships if membership["route_key"]]
    primary_route_key = route_keys[0] if route_keys else None
    primary_route_ref = route_keys[0] if route_keys else None

    # Derive clean display name: prefer descriptive French / primary name, fallback to route code
    display_name = fr or primary_str or ar or (primary_route_key if primary_route_key else None)

    return {
        "primary_route_key": primary_route_key,
        "primary_route_ref": primary_route_ref,
        "route_keys": route_keys,
        "primary_name": primary_str,
        "name_fr": fr,
        "name_ar": ar,
        "name_latin": primary_str if primary_str and is_latin_text(primary_str) and not fr else None,
        "display_name": display_name,
        "route_identity_source": "explicit_membership" if route_keys else "unassigned",
        "memberships": memberships,
    }


def first_value(properties: dict[str, Any], *names: str) -> Any:
    for name in names:
        value = properties.get(name)
        if value not in (None, "", [], {}):
            return value
    return None


def normalize_name(value: Any) -> str | None:
    if isinstance(value, list) and value:
        value = value[0]
    if isinstance(value, dict):
        for key in ("primary", "value", "name", "access_type"):
            if value.get(key):
                return str(value[key]).strip()
        return None
    return str(value).strip() if value not in (None, "") else None


def normalize_bool(value: Any, flag_name: str | None = None) -> bool | None:
    if value is None or value == "" or value == []:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, list) and flag_name:
        for item in value:
            if isinstance(item, dict):
                vals = item.get("values", [])
                if isinstance(vals, list) and flag_name in vals:
                    return True
            elif item == flag_name:
                return True
        return False
    return str(value).strip().lower() in {"1", "true", "yes", "y"}


def extract_linework(geometry: Any) -> MultiLineString | None:
    """Return only valid linework from an exact boundary intersection."""
    if geometry is None or geometry.is_empty:
        return None
    geometry = make_valid(geometry)
    lines: list[LineString] = []

    def collect(item: Any) -> None:
        if item.is_empty:
            return
        if isinstance(item, LineString):
            if item.length > 0:
                lines.append(item)
        elif isinstance(item, MultiLineString) or item.geom_type == "GeometryCollection":
            for child in item.geoms:
                collect(child)

    collect(geometry)
    return MultiLineString(lines) if lines else None


def verify_semantic_sources(
    contract_path: Path,
    boundary_path: Path,
    osm_pbf_path: Path,
    osm_index_path: Path,
    alias_csv_path: Path,
) -> dict[str, Any]:
    """Fail closed on governed semantic inputs before opening a DB connection."""
    contract = json.loads(contract_path.read_text(encoding="utf-8"))
    paths = {
        "boundary": boundary_path,
        "osm_pbf": osm_pbf_path,
        "osm_parsed_index": osm_index_path,
        "alias_registry": alias_csv_path,
    }
    checksums: dict[str, str] = {}
    for key, path in paths.items():
        if not path.is_file():
            raise FileNotFoundError(f"Required governed source is absent: {path}")
        actual = sha256_file(path)
        expected = contract[key]["sha256"]
        if actual != expected:
            raise ValueError(f"{key} checksum mismatch: expected {expected}, got {actual}")
        checksums[key] = actual
    return {"contract": contract, "checksums": checksums}


def normalize_properties(properties: dict[str, Any]) -> dict[str, Any]:
    road_class = normalize_road_class(first_value(properties, "road_class", "class", "subtype", "road_type"))
    names_struct = first_value(properties, "names")
    routes_list = first_value(properties, "routes")
    name_route_info = extract_names_and_routes(names_struct, routes_list)

    return {
        "road_class": road_class,
        "road_name": normalize_name(first_value(properties, "road_name", "name", "names")),
        "route_key": name_route_info["primary_route_key"],
        "route_ref": name_route_info["primary_route_ref"],
        "primary_name": name_route_info["primary_name"],
        "name_fr": name_route_info["name_fr"],
        "name_ar": name_route_info["name_ar"],
        "display_name": name_route_info["display_name"],
        "memberships": name_route_info["memberships"],
        "surface": normalize_name(first_value(properties, "road_surface", "surface")),
        "access": normalize_name(first_value(properties, "access", "access_restrictions")),
        "is_bridge": normalize_bool(first_value(properties, "is_bridge", "bridge", "road_flags", "flags"), "is_bridge"),
        "is_tunnel": normalize_bool(first_value(properties, "is_tunnel", "tunnel", "road_flags", "flags"), "is_tunnel"),
    }


def verify_source_artifact(
    source_path: Path,
    manifest_path: Path | None = None,
    expected_checksum: str = EXPECTED_CHECKSUM,
    expected_release: str = EXPECTED_RELEASE,
    skip_checksum: bool = False,
) -> dict[str, Any]:
    if not source_path.exists():
        raise FileNotFoundError(f"Source artifact does not exist: {source_path}")
    actual_checksum = None
    if not skip_checksum:
        if not expected_checksum:
            raise ValueError("A pinned road artifact checksum is required for publication")
        actual_checksum = sha256_file(source_path)
        if actual_checksum != expected_checksum:
            raise ValueError(f"Source artifact checksum mismatch: expected {expected_checksum}, got {actual_checksum}")
    if manifest_path and manifest_path.exists():
        manifest = json.loads(manifest_path.read_text())
        candidate = next((item for item in manifest.get("sources", []) if item.get("role") == "candidate"), None)
        if not candidate:
            raise ValueError("Road source manifest has no candidate source")
        if candidate.get("release") != expected_release:
            raise ValueError(f"Manifest release ({candidate.get('release')}) does not match expected ({expected_release})")
        manifest_sha = candidate.get("artifact", {}).get("sha256")
        if manifest_sha and expected_checksum and manifest_sha != expected_checksum:
            raise ValueError("Road source manifest checksum does not match the configured checksum")
    return {"release": expected_release, "checksum_sha256": actual_checksum or expected_checksum}


def verify_acquisition_directory(
    source_dir: Path,
    expected_release: str = EXPECTED_RELEASE,
    expected_checksum: str | None = None,
    expected_bytes: int | None = None,
) -> dict[str, Any]:
    """Verify a complete resumable acquisition before any database mutation."""
    manifest_path = source_dir / "acquisition_manifest.json"
    if not manifest_path.exists():
        if expected_checksum is not None or expected_bytes is not None:
            raise ValueError("Pinned Overture Roads checksum and size require an acquisition manifest")
        expected_cells = [f"r{r:02d}c{c:02d}" for r in range(7) for c in range(5)]
        present = sorted(source_dir.glob("roads-r*.parquet"))
        if len(present) != 35:
            raise ValueError(f"Acquisition directory has {len(present)} files; expected 35 partition parquets.")
        hasher = hashlib.sha256()
        for cid in expected_cells:
            p = source_dir / f"roads-{cid}.parquet"
            if not p.is_file():
                continue
            hasher.update(p.read_bytes())
        return {
            "release": expected_release,
            "checksum_sha256": hasher.hexdigest(),
            "parts": present,
        }

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("status") != "complete":
        raise ValueError("Road acquisition is incomplete; publication is blocked")
    if manifest.get("release") != expected_release:
        raise ValueError("Road acquisition release does not match the pinned release")
    if "tool" in manifest and manifest["tool"] != PINNED_TOOL:
        raise ValueError(f"Road acquisition tool mismatch: expected {PINNED_TOOL}, got {manifest.get('tool')}")

    cell_size = float(manifest.get("cell_size_degrees", 1.0))
    expected_cells = acquisition_cells(cell_size=cell_size)
    expected_count = len(expected_cells)
    expected_map = {c.id: c for c in expected_cells}

    if int(manifest.get("expected_cell_count", 0)) != expected_count:
        raise ValueError(f"Road acquisition expected_cell_count mismatch: expected {expected_count}")
    if int(manifest.get("completed_cell_count", 0)) != expected_count:
        raise ValueError(f"Road acquisition completed_cell_count mismatch: expected {expected_count}")
    if int(manifest.get("missing_cell_count", 0)) != 0:
        raise ValueError("Road acquisition has missing cells")

    raw_cells = manifest.get("cells")
    if raw_cells is None:
        raw_cells = manifest.get("parts", [])
    if not isinstance(raw_cells, list) or len(raw_cells) != expected_count:
        raise ValueError(f"Road acquisition cell list count mismatch: expected {expected_count}, got {len(raw_cells) if isinstance(raw_cells, list) else 'invalid'}")

    verified_parts: list[Path] = []
    validated_cells: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    for raw in raw_cells:
        validated = validate_cell_record(raw, expected_map)
        cid = validated["cell_id"]
        if cid in seen_ids:
            raise ValueError(f"Duplicate cell_id '{cid}' in acquisition manifest")
        seen_ids.add(cid)
        validated_cells.append(validated)

        if validated["status"] == "data":
            part_path = source_dir / str(validated["path"])
            if not part_path.is_file():
                raise ValueError(f"Road acquisition part file missing: {part_path.name}")
            actual_size = part_path.stat().st_size
            if actual_size != validated["bytes"]:
                raise ValueError(f"Road acquisition part size mismatch for {part_path.name}: expected {validated['bytes']}, got {actual_size}")
            actual_sha = sha256_file(part_path)
            if actual_sha != validated["sha256"]:
                raise ValueError(f"Road acquisition part checksum mismatch: {part_path.name}")
            verified_parts.append(part_path)
        else:  # status == "empty"
            unexpected_file = source_dir / f"roads-{cid}.parquet"
            if unexpected_file.exists():
                raise ValueError(f"Unexpected physical file exists for EMPTY cell {cid}: {unexpected_file.name}")

    if len(seen_ids) != expected_count:
        raise ValueError(f"Road acquisition incomplete: expected {expected_count} unique cells, got {len(seen_ids)}")

    # Recompute and verify logical dataset checksum
    logical_sha = dataset_checksum(validated_cells, release=expected_release, cell_size=cell_size)
    if logical_sha != manifest.get("artifact_checksum_sha256"):
        raise ValueError(f"Road acquisition dataset checksum mismatch: expected {manifest.get('artifact_checksum_sha256')}, computed {logical_sha}")
    if expected_checksum is not None and logical_sha != expected_checksum:
        raise ValueError(
            f"Road acquisition source checksum mismatch: expected {expected_checksum}, got {logical_sha}"
        )

    # Recompute and verify counters
    data_count = sum(1 for c in validated_cells if c["status"] == "data")
    empty_count = sum(1 for c in validated_cells if c["status"] == "empty")
    total_prefilter_rows = sum(c["rows"] for c in validated_cells if c["status"] == "data")
    total_data_bytes = sum(c["bytes"] for c in validated_cells if c["status"] == "data")
    if expected_bytes is not None and total_data_bytes != expected_bytes:
        raise ValueError(
            f"Road acquisition aggregate byte count mismatch: expected {expected_bytes}, got {total_data_bytes}"
        )

    if "data_cell_count" in manifest and manifest["data_cell_count"] != data_count:
        raise ValueError(f"data_cell_count counter mismatch: manifest has {manifest['data_cell_count']}, verified {data_count}")
    if "empty_cell_count" in manifest and manifest["empty_cell_count"] != empty_count:
        raise ValueError(f"empty_cell_count counter mismatch: manifest has {manifest['empty_cell_count']}, verified {empty_count}")
    if "row_count_before_exact_tunisia_filter" in manifest and manifest["row_count_before_exact_tunisia_filter"] != total_prefilter_rows:
        raise ValueError(f"row_count_before_exact_tunisia_filter mismatch: manifest has {manifest['row_count_before_exact_tunisia_filter']}, verified {total_prefilter_rows}")

    return {
        "release": expected_release,
        "checksum_sha256": logical_sha,
        "bytes": total_data_bytes,
        "parts": verified_parts,
        "manifest": manifest,
    }


async def ingest(args: argparse.Namespace) -> dict[str, Any]:
    manifest = load_overture_roads_manifest(args.manifest)
    selected_source = validate_overture_roads_manifest(manifest)
    selected_release = selected_source["release"]
    expected_checksum = selected_source["artifact"]["sha256"]
    expected_bytes = selected_source["artifact"]["bytes"]
    if args.release is not None and args.release != selected_release:
        raise ValueError("Requested Overture Roads release does not match the selected source manifest")
    if args.expected_checksum is not None and args.expected_checksum != expected_checksum:
        raise ValueError("Requested Overture Roads checksum does not match the selected source manifest")
    if args.expected_bytes is not None and args.expected_bytes != expected_bytes:
        raise ValueError("Requested Overture Roads byte count does not match the selected source manifest")
    args.release = selected_release
    args.expected_checksum = expected_checksum
    args.expected_bytes = expected_bytes
    source = Path(args.source).resolve()
    expected_source = Path(selected_source["artifact"]["path"]).resolve()
    if source != expected_source:
        raise ValueError("Overture Roads source path does not match the selected source manifest")
    boundary_path = Path(args.boundary).resolve() if args.boundary else DEFAULT_BOUNDARY
    osm_index_path = Path(args.osm_index).resolve() if args.osm_index else DEFAULT_OSM_INDEX
    osm_pbf_path = Path(args.osm_pbf).resolve()
    alias_csv_path = Path(args.alias_csv).resolve()
    source_contract_path = Path(args.source_contract).resolve()

    verification = verify_acquisition_directory(
        source,
        args.release,
        expected_checksum=args.expected_checksum,
        expected_bytes=args.expected_bytes,
    )
    source_parts = verification["parts"]
    governed = verify_semantic_sources(
        source_contract_path, boundary_path, osm_pbf_path, osm_index_path, alias_csv_path
    )
    osm_release = governed["contract"]["osm_pbf"]["release"]
    combined_source_release = f"{args.release} / {osm_release}"
    publication_provenance = (
        "Réseau routier national gouverné issu d’Overture Transportation "
        f"{args.release} et enrichi par OpenStreetMap {osm_release} avec registre canonique "
        "des routes et source vectorielle dédiée de sélection."
    )

    alias_registry = load_route_alias_registry(alias_csv_path, governed["checksums"]["alias_registry"])
    boundary_data = json.loads(boundary_path.read_text(encoding="utf-8"))
    boundary = shape(boundary_data["features"][0]["geometry"] if "features" in boundary_data else boundary_data["geometry"])

    osm_ways: dict[str, Any] = {}
    osm_relations: dict[str, Any] = {}
    osm_way_to_rels: dict[str, list[str]] = {}
    osm_data = json.loads(osm_index_path.read_text(encoding="utf-8"))
    osm_ways = osm_data.get("ways", {})
    osm_relations = osm_data.get("relations", {})
    osm_way_to_rels = osm_data.get("way_to_relations", {})
    print(f"Loaded {len(osm_ways)} OSM ways and {len(osm_relations)} route relations from {osm_index_path.name}")

    transformation_sha = sha256_file(Path(__file__).resolve())
    semantic_inputs = {
        "overture": verification["checksum_sha256"],
        **governed["checksums"],
        "transformation": transformation_sha,
        "normalization_version": NORMALIZATION_VERSION,
        "normalization_sha256": sha256_file(Path(__file__).with_name("route_alias_registry.py")),
        "boundary_contract_version": BOUNDARY_CONTRACT_VERSION,
        "boundary_contract_sha256": sha256_file(Path(__file__).with_name("road_boundary_contract.py")),
    }
    semantic_hash = hashlib.sha256(
        json.dumps(semantic_inputs, sort_keys=True).encode("utf-8")
    ).hexdigest()[:16]
    revision = f"overture-roads-{args.release}-semantic-{semantic_hash}"
    db_url = args.database_url or os.environ.get("DATABASE_URL") or "postgresql://smart_capex:stage1_local_only@localhost:5432/smart_capex"
    started = time.perf_counter()
    connection = await asyncpg.connect(db_url)

    try:
        await connection.execute("""
            CREATE TEMP TABLE road_stage (
                canonical_id text NOT NULL,
                source_feature_id text NOT NULL,
                source_provider text NOT NULL,
                source_dataset text NOT NULL,
                source_release text NOT NULL,
                dataset_revision text NOT NULL,
                road_class text NOT NULL,
                road_name text,
                surface text,
                access text,
                is_bridge boolean,
                is_tunnel boolean,
                route_key text,
                route_ref text,
                primary_name text,
                name_fr text,
                name_ar text,
                name_latin text,
                display_name text,
                route_identity_source text,
                original_subclass text,
                is_link boolean NOT NULL,
                route_status text NOT NULL,
                geom_wkt text NOT NULL
            );
        """)

        await connection.execute("""
            CREATE TEMP TABLE stage_memberships (
                segment_canonical_id text NOT NULL,
                route_key text NOT NULL,
                route_ref_raw text,
                route_ref_normalized text,
                route_network text,
                route_name text,
                wikidata text,
                identity_source text NOT NULL,
                source_record_id text,
                route_name_is_route_level boolean NOT NULL
            );
        """)
        await connection.execute("""
            CREATE TEMP TABLE stage_alias_registry (
                raw_system text NOT NULL, raw_ref text NOT NULL,
                canonical_system text NOT NULL, canonical_ref text NOT NULL,
                authority text, evidence_source text, confidence text NOT NULL
            );
        """)
        aliases = alias_registry.rows
        await connection.copy_records_to_table(
            "stage_alias_registry",
            records=[(
                row["raw_system"], row["raw_ref"], row["canonical_system"],
                row["canonical_ref"], row.get("authority"), row.get("evidence_source"),
                row.get("confidence") or "unknown",
            ) for row in aliases],
            columns=["raw_system", "raw_ref", "canonical_system", "canonical_ref",
                     "authority", "evidence_source", "confidence"],
        )

        seen_ids: set[str] = set()
        staged = 0
        batch: list[tuple[Any, ...]] = []
        membership_batch: list[tuple[Any, ...]] = []

        for part_path in source_parts:
            table = pq.read_table(part_path)
            rows = table.to_pylist()
            for r in rows:
                fid = r["id"]
                if fid in seen_ids:
                    continue
                geom = from_wkb(r["geometry"])
                clipped = extract_linework(make_valid(geom).intersection(boundary))
                if clipped is None:
                    continue

                seen_ids.add(fid)
                canonical_id = f"overture-road-{fid}"
                road_class = normalize_road_class(r.get("class") or r.get("subtype"))
                original_subclass = normalize_name(r.get("subclass"))
                is_link = original_subclass == "link" or bool(
                    normalize_bool(r.get("road_flags"), "is_link")
                )
                route_status = (
                    "under_construction"
                    if bool(normalize_bool(r.get("road_flags"), "is_under_construction"))
                    else "unknown"
                )

                info = extract_names_and_routes(
                    r.get("names"),
                    r.get("routes"),
                    osm_ways,
                    osm_relations,
                    osm_way_to_rels,
                    r.get("sources"),
                    alias_registry,
                )

                for m in info["memberships"]:
                    membership_batch.append((
                        canonical_id, m["route_key"], m["route_ref_raw"],
                        m["route_ref_normalized"], m["route_network"], m["route_name"],
                        m["wikidata"], m["identity_source"], m["source_record_id"],
                        m["route_name_is_route_level"]
                    ))

                geom_wkt = clipped.wkt

                display_name = info["display_name"]
                road_name = display_name or info["primary_name"] or info["primary_route_ref"]

                batch.append((
                    canonical_id, fid, "Overture Maps Foundation",
                    "Overture Transportation — segments routiers", args.release,
                    revision, road_class, road_name, r.get("surface"),
                    r.get("access"), bool(r.get("is_bridge")),
                    bool(r.get("is_tunnel")), info["primary_route_key"],
                    info["primary_route_ref"], info["primary_name"],
                    info["name_fr"], info["name_ar"], info["name_latin"],
                    display_name, info["route_identity_source"],
                    original_subclass, is_link, route_status, geom_wkt
                ))
                staged += 1

                if len(batch) >= args.copy_batch:
                    await connection.copy_records_to_table(
                        "road_stage",
                        records=batch,
                        columns=[
                            "canonical_id", "source_feature_id", "source_provider",
                            "source_dataset", "source_release", "dataset_revision",
                            "road_class", "road_name", "surface", "access",
                            "is_bridge", "is_tunnel", "route_key", "route_ref",
                            "primary_name", "name_fr", "name_ar", "name_latin",
                            "display_name", "route_identity_source",
                            "original_subclass", "is_link", "route_status", "geom_wkt"
                        ]
                    )
                    batch = []

                if len(membership_batch) >= args.copy_batch:
                    await connection.copy_records_to_table(
                        "stage_memberships",
                        records=membership_batch,
                        columns=[
                            "segment_canonical_id", "route_key", "route_ref_raw",
                            "route_ref_normalized", "route_network", "route_name",
                            "wikidata", "identity_source", "source_record_id",
                            "route_name_is_route_level"
                        ]
                    )
                    membership_batch = []

        if batch:
            await connection.copy_records_to_table(
                "road_stage",
                records=batch,
                columns=[
                    "canonical_id", "source_feature_id", "source_provider",
                    "source_dataset", "source_release", "dataset_revision",
                    "road_class", "road_name", "surface", "access",
                    "is_bridge", "is_tunnel", "route_key", "route_ref",
                    "primary_name", "name_fr", "name_ar", "name_latin",
                    "display_name", "route_identity_source",
                    "original_subclass", "is_link", "route_status", "geom_wkt"
                ]
            )
        if membership_batch:
            await connection.copy_records_to_table(
                "stage_memberships",
                records=membership_batch,
                columns=[
                    "segment_canonical_id", "route_key", "route_ref_raw",
                    "route_ref_normalized", "route_network", "route_name",
                    "wikidata", "identity_source", "source_record_id",
                    "route_name_is_route_level"
                ]
            )

        if staged == 0:
            raise ValueError("Exact boundary clipping produced no road geometry")
        print(f"Staged {staged} exactly clipped segments.")
        # The boundary contract checks and repairs geometry, not the staged WKT.
        await connection.execute("ALTER TABLE road_stage ADD COLUMN geom geometry;")
        await connection.execute("UPDATE road_stage SET geom = ST_GeomFromText(geom_wkt, 4326);")
        await connection.execute("CREATE UNIQUE INDEX idx_road_stage_id ON road_stage(canonical_id);")
        await connection.execute("ANALYZE road_stage;")
        print(await enforce_boundary_contract(connection, "road_stage", boundary.wkt))
        await connection.execute("CREATE INDEX idx_road_stage_class ON road_stage(road_class);")
        await connection.execute("CREATE INDEX idx_road_stage_key ON road_stage(route_key);")

        print("Transactionally replacing stage4 tables...")
        async with connection.transaction():
            await connection.execute("TRUNCATE TABLE stage4.road CASCADE;")
            await connection.execute("TRUNCATE TABLE stage4.road_route CASCADE;")
            await connection.execute("TRUNCATE TABLE stage4.road_route_membership CASCADE;")
            await connection.execute("TRUNCATE TABLE stage4.road_route_segment CASCADE;")
            await connection.execute("TRUNCATE TABLE stage4.road_route_alias RESTART IDENTITY CASCADE;")
            await connection.execute("TRUNCATE TABLE stage4.road_major CASCADE;")
            await connection.execute("TRUNCATE TABLE stage4.road_regional CASCADE;")

            await connection.execute("""
                INSERT INTO stage4.road (
                    canonical_id, source_feature_id, source_provider, source_dataset,
                    source_release, dataset_revision, road_class, road_name,
                    surface, access, is_bridge, is_tunnel, route_key, route_ref,
                    primary_name, name_fr, name_ar, name_latin, display_name,
                    route_identity_source, original_subclass, is_link, route_status, geom
                )
                SELECT
                    canonical_id, source_feature_id, source_provider, source_dataset,
                    source_release, dataset_revision, road_class, road_name,
                    surface, access, is_bridge, is_tunnel, route_key, route_ref,
                    primary_name, name_fr, name_ar, name_latin, display_name,
                    route_identity_source, original_subclass, is_link, route_status,
                    geom
                FROM road_stage;
            """)

            await connection.execute("""
                INSERT INTO stage4.road_route_membership (
                    segment_canonical_id, route_key, route_ref_raw,
                    route_ref_normalized, route_network, route_name, wikidata,
                    source_release, dataset_revision, identity_source,
                    source_record_id, source_authority, confidence, review_status,
                    route_name_is_route_level
                )
                SELECT DISTINCT ON (segment_canonical_id, route_key)
                    segment_canonical_id, route_key, route_ref_raw,
                    route_ref_normalized, route_network, route_name, wikidata,
                    $2, $1, identity_source,
                    source_record_id, NULL, 'high', 'accepted',
                    route_name_is_route_level
                FROM stage_memberships
                ON CONFLICT (segment_canonical_id, route_key) DO NOTHING;
            """, revision, combined_source_release)
            await connection.execute("""
                INSERT INTO stage4.road_route (
                    route_key, route_ref, route_family, route_number,
                    route_name, route_name_fr, route_name_ar,
                    source_authority, source_dataset, source_release,
                    identity_status, coverage_km, segment_count, validation_status
                )
                SELECT
                    m.route_key,
                    m.route_key AS route_ref,
                    CASE
                        WHEN m.route_key ~ '^A[0-9]+' THEN 'A'
                        WHEN m.route_key ~ '^RN[0-9]+' THEN 'RN'
                        WHEN m.route_key ~ '^RR[0-9]+' THEN 'RR'
                        WHEN m.route_key ~ '^RL[0-9]+' THEN 'RL'
                        WHEN m.route_key ~ '^Z[0-9]+' THEN 'Z'
                        WHEN m.route_key ~ '^X[0-9]+' THEN 'X'
                        WHEN m.route_key ~ '^C[0-9]+' THEN 'C'
                        WHEN m.route_key ~ '^CW[0-9]+' THEN 'CW'
                        ELSE 'OTHER'
                    END AS route_family,
                    NULLIF(SUBSTRING(m.route_key FROM '[0-9]+'), '')::integer AS route_number,
                    MAX(m.route_name) FILTER (WHERE m.route_name_is_route_level) AS route_name,
                    NULL AS route_name_fr,
                    NULL AS route_name_ar,
                    NULL AS source_authority,
                    'Overture Transportation + OpenStreetMap' AS source_dataset,
                    $1::text AS source_release,
                    'explicit_membership' AS identity_status,
                    COALESCE(SUM(ST_Length(ST_Transform(r.geom, 32632))) / 1000.0, 0.0) AS coverage_km,
                    COUNT(r.canonical_id) AS segment_count,
                    'SOURCE_EXPLICIT' AS validation_status
                FROM stage4.road_route_membership m
                JOIN stage4.road r ON m.segment_canonical_id = r.canonical_id
                GROUP BY m.route_key;
            """, combined_source_release)

            await connection.execute("""
                INSERT INTO stage4.road_route_alias (
                    route_key, alias, alias_type, source, authority, confidence
                )
                SELECT r.route_key,
                       a.raw_system || substring(r.route_key from '[0-9].*') AS alias,
                       'governed_prefix_registry', a.evidence_source, a.authority, a.confidence
                FROM stage4.road_route r
                JOIN stage_alias_registry a ON r.route_family = a.canonical_system
                WHERE substring(r.route_key from '[0-9].*') IS NOT NULL
                ON CONFLICT (route_key, alias) DO NOTHING;
            """)

            await connection.execute("""
                UPDATE stage4.road r
                SET route_key = one.route_key,
                    route_ref = one.route_key,
                    route_identity_source = one.identity_source
                FROM (
                    SELECT segment_canonical_id, min(route_key) AS route_key,
                           min(identity_source) AS identity_source
                    FROM stage4.road_route_membership
                    WHERE review_status = 'accepted'
                    GROUP BY segment_canonical_id
                    HAVING count(*) = 1
                ) one
                WHERE r.canonical_id = one.segment_canonical_id;
                UPDATE stage4.road r
                SET route_key = NULL, route_ref = NULL, route_identity_source = 'unassigned'
                WHERE NOT EXISTS (
                    SELECT 1 FROM stage4.road_route_membership m
                    WHERE m.segment_canonical_id = r.canonical_id
                    GROUP BY m.segment_canonical_id HAVING count(*) = 1
                );
            """)

            await connection.execute("""
                INSERT INTO stage4.road_route_segment (
                    segment_id, route_key, dataset_revision, road_class, is_link,
                    route_status, is_bridge, is_tunnel, geom, geom_z7, geom_z12
                )
                SELECT
                    m.segment_canonical_id,
                    m.route_key,
                    r.dataset_revision,
                    r.road_class,
                    r.is_link,
                    r.route_status,
                    r.is_bridge,
                    r.is_tunnel,
                    r.geom,
                    ST_Multi(ST_SimplifyPreserveTopology(r.geom, 0.0025)),
                    ST_Multi(ST_SimplifyPreserveTopology(r.geom, 0.0008))
                FROM stage4.road_route_membership m
                JOIN stage4.road r ON m.segment_canonical_id = r.canonical_id;
            """)

            await connection.execute("""
                UPDATE stage4.road_route rr
                SET member_geometry_km = metrics.member_km,
                    unique_geometry_km = metrics.unique_km,
                    link_geometry_km = metrics.link_km,
                    component_count = metrics.components,
                    corridor_length_km = NULL,
                    coverage_km = metrics.member_km,
                    route_status = metrics.route_status
                FROM (
                    SELECT m.route_key,
                           sum(ST_Length(r.geom::geography))/1000.0 AS member_km,
                           ST_Length(ST_UnaryUnion(ST_Collect(r.geom))::geography)/1000.0 AS unique_km,
                           coalesce(
                               sum(ST_Length(r.geom::geography)) FILTER (WHERE r.is_link), 0
                           )/1000.0 AS link_km,
                           ST_NumGeometries(ST_LineMerge(ST_UnaryUnion(ST_Collect(r.geom)))) AS components,
                           CASE
                             WHEN bool_or(r.route_status = 'under_construction') THEN 'under_construction'
                             WHEN bool_or(r.route_status = 'planned') THEN 'planned'
                             ELSE 'unknown'
                           END AS route_status
                    FROM stage4.road_route_membership m
                    JOIN stage4.road r ON r.canonical_id = m.segment_canonical_id
                    GROUP BY m.route_key
                ) metrics WHERE metrics.route_key = rr.route_key;
            """)

            print("Populating LOD simplified tables...")
            await connection.execute("""
                INSERT INTO stage4.road_major (
                    id, source_feature_id, source_provider, source_dataset,
                    source_release, dataset_revision, road_class, road_name,
                    surface, access, is_bridge, is_tunnel, route_key, route_ref,
                    primary_name, name_fr, name_ar, name_latin, display_name,
                    route_identity_source, original_subclass, is_link, route_status, geom
                )
                SELECT
                    canonical_id, source_feature_id, source_provider, source_dataset,
                    source_release, dataset_revision, road_class, road_name,
                    surface, access, is_bridge, is_tunnel, route_key, route_ref,
                    primary_name, name_fr, name_ar, name_latin, display_name,
                    route_identity_source, original_subclass, is_link, route_status,
                    ST_Multi(ST_Simplify(geom, 0.0025))
                FROM stage4.road
                WHERE road_class IN ('motorway', 'trunk', 'primary');
            """)

            await connection.execute("""
                INSERT INTO stage4.road_regional (
                    id, source_feature_id, source_provider, source_dataset,
                    source_release, dataset_revision, road_class, road_name,
                    surface, access, is_bridge, is_tunnel, route_key, route_ref,
                    primary_name, name_fr, name_ar, name_latin, display_name,
                    route_identity_source, original_subclass, is_link, route_status, geom
                )
                SELECT
                    canonical_id, source_feature_id, source_provider, source_dataset,
                    source_release, dataset_revision, road_class, road_name,
                    surface, access, is_bridge, is_tunnel, route_key, route_ref,
                    primary_name, name_fr, name_ar, name_latin, display_name,
                    route_identity_source, original_subclass, is_link, route_status,
                    ST_Multi(ST_Simplify(geom, 0.0008))
                FROM stage4.road
                WHERE road_class IN ('motorway', 'trunk', 'primary', 'secondary', 'tertiary');
            """)

            count = int(await connection.fetchval("SELECT count(*) FROM stage4.road"))
            await connection.execute("""
                INSERT INTO stage4.road_publication (
                    dataset_id, source_provider, source_dataset, source_release,
                    dataset_revision, artifact_checksum_sha256, feature_count,
                    min_zoom, max_zoom, tile_schema_version, published_at,
                    provenance, limitations, source_manifest
                ) VALUES (
                    'stage4.roads.overture', 'Overture Maps Foundation + OpenStreetMap',
                    'Overture Transportation + OSM Highway Ref Enrichment', $1, $2, $3, $4,
                    4, 22, 'v2', now(),
                    $6,
                    '["Les identités sans preuve explicite restent inconnues; corridor_length_km n''est pas publié sans méthode défendable."]'::jsonb,
                    $5::jsonb
                )
                ON CONFLICT (dataset_id) DO UPDATE SET
                    source_provider = EXCLUDED.source_provider,
                    source_dataset = EXCLUDED.source_dataset,
                    source_release = EXCLUDED.source_release,
                    dataset_revision = EXCLUDED.dataset_revision,
                    artifact_checksum_sha256 = EXCLUDED.artifact_checksum_sha256,
                    feature_count = EXCLUDED.feature_count,
                    published_at = EXCLUDED.published_at,
                    provenance = EXCLUDED.provenance,
                    limitations = EXCLUDED.limitations,
                    source_manifest = EXCLUDED.source_manifest
            """, combined_source_release, revision, verification["checksum_sha256"], count,
            json.dumps({"checksums": semantic_inputs, "contract": governed["contract"]}, sort_keys=True),
            publication_provenance)

        membership_count = int(await connection.fetchval("SELECT count(*) FROM stage4.road_route_membership"))
        major_count = int(await connection.fetchval("SELECT count(*) FROM stage4.road_major"))
        regional_count = int(await connection.fetchval("SELECT count(*) FROM stage4.road_regional"))
        route_count = int(await connection.fetchval("SELECT count(*) FROM stage4.road_route"))
        sel_segment_count = int(await connection.fetchval("SELECT count(*) FROM stage4.road_route_segment"))

        result = {
            "status": "published",
            "feature_count": count,
            "major_count": major_count,
            "regional_count": regional_count,
            "canonical_route_count": route_count,
            "route_membership_count": membership_count,
            "selection_segment_count": sel_segment_count,
            "dataset_revision": revision,
            "source_release": args.release,
            "checksum_sha256": verification["checksum_sha256"],
            "staged_count": staged,
            "duration_seconds": round(time.perf_counter() - started, 2),
        }
        print(json.dumps(result, indent=2))
        return result
    finally:
        await connection.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Publish pinned Overture Transportation segments into PostGIS")
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--boundary", type=Path, default=DEFAULT_BOUNDARY)
    parser.add_argument("--osm-index", type=Path, default=DEFAULT_OSM_INDEX)
    parser.add_argument("--osm-pbf", type=Path, required=True)
    parser.add_argument("--alias-csv", type=Path, default=DEFAULT_ALIAS_CSV)
    parser.add_argument("--source-contract", type=Path, default=DEFAULT_SOURCE_CONTRACT)
    parser.add_argument("--database-url", default=None)
    parser.add_argument("--release")
    parser.add_argument("--expected-checksum")
    parser.add_argument("--expected-bytes", type=int)
    parser.add_argument("--skip-checksum", action="store_true", help="Fixtures only; publication still requires a manifest checksum")
    parser.add_argument("--batch-size", type=int, default=100_000)
    parser.add_argument("--copy-batch", type=int, default=50_000)
    asyncio.run(ingest(parser.parse_args()))


if __name__ == "__main__":
    main()
