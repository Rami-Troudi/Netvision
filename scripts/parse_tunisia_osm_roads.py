#!/usr/bin/env python3
"""Deterministically parse the checksummed Tunisia Geofabrik PBF road evidence."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any

import osmium
from stage7_osm_contract import load_osm_acquisition_manifest


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class RoadEvidenceHandler(osmium.SimpleHandler):
    def __init__(self) -> None:
        super().__init__()
        self.ways: dict[str, dict[str, str]] = {}
        self.relations: dict[str, dict[str, Any]] = {}
        self.way_to_relations: dict[str, list[str]] = {}

    @staticmethod
    def evidence(tags: Any) -> dict[str, str]:
        keys = ("ref", "int_ref", "nat_ref", "reg_ref", "name", "name:fr", "name:ar", "network", "wikidata")
        return {key.replace(":", "_"): tags.get(key) for key in keys if tags.get(key)}

    def way(self, way: Any) -> None:
        if way.tags.get("highway"):
            self.ways[str(way.id)] = self.evidence(way.tags)

    def relation(self, relation: Any) -> None:
        if relation.tags.get("type") != "route" or relation.tags.get("route") != "road":
            return
        relation_id = str(relation.id)
        self.relations[relation_id] = self.evidence(relation.tags)
        for member in relation.members:
            if member.type == "w":
                self.way_to_relations.setdefault(str(member.ref), []).append(relation_id)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pbf", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--acquisition-manifest",
        type=Path,
        default=Path("data/stage4/phase3/osm_acquisition_manifest.json"),
    )
    parser.add_argument("--expected-pbf-sha256")
    args = parser.parse_args()
    acquisition = None
    if args.acquisition_manifest.is_file():
        try:
            acquisition = load_osm_acquisition_manifest(
                args.acquisition_manifest,
                expected_filename=args.pbf.name if args.pbf else None,
            )
        except ValueError as exc:
            raise SystemExit(str(exc)) from exc
    expected_sha256 = args.expected_pbf_sha256
    if acquisition:
        if expected_sha256 and expected_sha256 != acquisition["sha256"]:
            raise SystemExit("provided PBF checksum conflicts with the acquisition manifest")
        expected_sha256 = acquisition["sha256"]
        if args.pbf is None:
            args.pbf = args.acquisition_manifest.parent / acquisition["filename"]
    if args.pbf is None or not expected_sha256:
        parser.error("--pbf and a verified --acquisition-manifest are required")
    actual = sha256_file(args.pbf)
    if actual != expected_sha256:
        raise SystemExit(f"PBF checksum mismatch: expected {expected_sha256}, got {actual}")

    handler = RoadEvidenceHandler()
    handler.apply_file(str(args.pbf), locations=False)
    payload = {
        "source": {"filename": args.pbf.name, "sha256": actual, "parser": "pyosmium-4.2.0"},
        "ways": dict(sorted(handler.ways.items(), key=lambda item: int(item[0]))),
        "relations": dict(sorted(handler.relations.items(), key=lambda item: int(item[0]))),
        "way_to_relations": {
            key: sorted(set(values), key=int)
            for key, values in sorted(handler.way_to_relations.items(), key=lambda item: int(item[0]))
        },
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(args.output), "sha256": sha256_file(args.output), "ways": len(handler.ways), "relations": len(handler.relations)}))


if __name__ == "__main__":
    main()
