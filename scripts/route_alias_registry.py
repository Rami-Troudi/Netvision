"""Checksum-governed route semantics; parsing has no database dependency."""
from __future__ import annotations

import csv
import hashlib
import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from types import MappingProxyType
from typing import Mapping

NORMALIZATION_VERSION = "governed-route-aliases-v1"
ROOT = Path(__file__).resolve().parents[1]
CANONICAL_SYSTEMS = frozenset({"A", "RN", "RR", "RL", "X", "Z", "C", "CW"})


def system_token(value: str) -> str:
    return re.sub(r"\s+", "", value).upper()


@dataclass(frozen=True)
class RouteAliasRegistry:
    systems: Mapping[str, str]
    rows: tuple[Mapping[str, str], ...]
    sha256: str


def load_route_alias_registry(path: Path, expected_sha256: str) -> RouteAliasRegistry:
    payload = path.read_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    if digest != expected_sha256:
        raise ValueError("Alias registry checksum mismatch")
    rows = list(csv.DictReader(payload.decode("utf-8-sig").splitlines()))
    if not rows:
        raise ValueError("Empty alias registry")
    systems: dict[str, str] = {}
    for row in rows:
        required = ("raw_system", "raw_ref", "canonical_system", "canonical_ref",
                    "authority", "evidence_source", "confidence")
        if any(not row.get(key) for key in required) or None in row:
            raise ValueError("Malformed alias rule")
        raw = system_token(row["raw_system"])
        canonical = row["canonical_system"]
        if (not raw.isalpha() or not re.fullmatch(r"[A-Z]+", canonical)
                or system_token(row["raw_ref"]) != raw + "*"
                or system_token(row["canonical_ref"]) != canonical + "*"
                or row["confidence"] not in {"high", "medium", "low"}):
            raise ValueError("Malformed prefix rule")
        if raw in systems:
            raise ValueError("Duplicate/conflicting alias rule")
        if raw in CANONICAL_SYSTEMS and raw != canonical:
            raise ValueError("Canonical route families cannot be equated")
        systems[raw] = canonical
    # Rules are direct mappings, never order-dependent transitive rewrites.
    if any(target in systems and systems[target] != target for target in systems.values()):
        raise ValueError("Alias chains are not supported")
    return RouteAliasRegistry(MappingProxyType(systems),
                              tuple(MappingProxyType(row) for row in rows), digest)


@lru_cache(maxsize=1)
def default_route_alias_registry() -> RouteAliasRegistry:
    contract = json.loads((ROOT / "analysis/reference/tunisia_road_semantic_sources.json").read_text())
    rule = contract["alias_registry"]
    return load_route_alias_registry(ROOT / "analysis/reference" / rule["filename"], rule["sha256"])


def parse_route_reference(raw: object) -> tuple[str, str] | None:
    """Recognize raw syntax; the registry alone assigns canonical meaning.

    Preserve the existing primary-reference precedence for compound OSM refs.
    This parser does not infer additional memberships from route descriptions.
    """
    if not isinstance(raw, str) or any(char in raw for char in "=!"):
        return None
    value = raw.strip().translate(str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789"))
    # All groups capture the actual source spelling, including historic systems.
    # No pattern contains a canonical replacement.
    patterns = (
        r"(طريق\s*سيارة|ط\s*س)\s*(?:رقم\s*)?([1-9]\d?)",
        r"(طريق\s*وطنية|ط\s*و)\s*(?:رقم\s*)?([1-9]\d?[A-Za-z]?)",
        r"(طريق\s*جهوية|ط\s*ج)\s*(?:رقم\s*)?([1-9]\d{1,2}[A-Za-z]?)",
        r"(طريق\s*محلية|ط\s*م)\s*(?:رقم\s*)?([1-9]\d{2,3}[A-Za-z]?)",
        r"\b(Autoroute|A)\s*[-–_.]?\s*([1-9]\d?)\b",
        r"\b(Route\s*Nationale|RN|GP)\s*[-–_.]?\s*([1-9]\d?[A-Za-z]?)\b",
        r"\b(Route\s*Régionale|Route\s*Regionale|RR|MC)\s*[-–_.]?\s*([1-9]\d{1,2}[A-Za-z]?)\b",
        r"\b(Route\s*Locale|RL|PC|VIC)\s*[-–_.]?\s*([1-9]\d{2,3}[A-Za-z]?)\b",
        r"\b([XZC]|CW)\s*[-–_.]?\s*(\d+[A-Za-z]?)\b",
    )
    for pattern in patterns:
        match = re.search(pattern, value, flags=re.I)
        if match:
            return match[1], match[2].upper()
    # Single compact raw references permit governed fixture systems as well.
    match = re.fullmatch(r"([^\d\W_]+(?:\s+[^\d\W_]+)*)\s*[-–_.]?\s*([0-9]+[A-Za-z]?)", value)
    return (match[1], match[2].upper()) if match else None


def canonicalize_route_reference(parsed: tuple[str, str] | None,
                                 registry: RouteAliasRegistry) -> str | None:
    if parsed is None:
        return None
    raw, number = parsed
    token = system_token(raw)
    canonical = registry.systems.get(token)
    if canonical is None and token in CANONICAL_SYSTEMS:
        canonical = token
    return canonical + number if canonical else None


def normalize_route_ref(raw: object, registry: RouteAliasRegistry | None = None) -> str | None:
    registry = registry if registry is not None else default_route_alias_registry()
    return canonicalize_route_reference(parse_route_reference(raw), registry)
