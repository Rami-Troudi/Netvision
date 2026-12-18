"""Exhaustive, read-only comparison on every published physical segment."""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import subprocess
import types
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

import asyncpg
import pyarrow.parquet as pq

import ingest_phase3_roads as current


def local_database_url() -> str:
    if os.environ.get("DATABASE_URL"):
        return os.environ["DATABASE_URL"]
    # Use existing local Compose credentials without printing or persisting them.
    def command(*args: str) -> str:
        return subprocess.check_output(args, text=True).strip()
    url = command("docker", "compose", "exec", "-T", "api", "printenv", "DATABASE_URL")
    cid = command("docker", "compose", "ps", "-q", "postgres")
    ip = command("docker", "inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", cid)
    return url.replace("@postgres:", f"@{ip}:")


def stats(memberships: dict[str, list[tuple[str, str, str | None]]]) -> dict:
    routes = Counter()
    provenance = Counter()
    for entries in memberships.values():
        for key, source, _ in entries:
            routes[key] += 1
            provenance[source] += 1
    encoded = json.dumps(memberships, sort_keys=True, ensure_ascii=False).encode()
    return {"physical_segments": len(memberships), "membership_count": sum(routes.values()),
            "canonical_route_count": len(routes),
            "multi_route_segments": sum(len(rows) > 1 for rows in memberships.values()),
            "route_key_distribution": dict(sorted(routes.items())),
            "provenance_distribution": dict(sorted(provenance.items())),
            "membership_digest": hashlib.sha256(encoded).hexdigest()}


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", default="9d83eb3520991bb67291d80677fbeb11df6bce3c")
    parser.add_argument("--publish", action="store_true", help="Publish through the normal atomic ingestion pipeline after comparison")
    parser.add_argument("--output", type=Path, default=Path("analysis/phase4/road_alias_comparison.json"))
    args = parser.parse_args()
    conn = await asyncpg.connect(local_database_url())
    try:
        ids = {row["source_feature_id"] for row in await conn.fetch("SELECT source_feature_id FROM stage4.road")}
        db = {fid: [] for fid in ids}
        for row in await conn.fetch("""SELECT r.source_feature_id, m.route_key, m.identity_source,
            m.source_record_id FROM stage4.road_route_membership m JOIN stage4.road r
            ON r.canonical_id=m.segment_canonical_id"""):
            db[row["source_feature_id"]].append((row["route_key"], row["identity_source"], row["source_record_id"]))
        revision = await conn.fetchval("SELECT dataset_revision FROM stage4.road_publication WHERE dataset_id='stage4.roads.overture'")
    finally:
        await conn.close()
    old = types.ModuleType("baseline_roads")
    old.__file__ = current.__file__
    code = subprocess.check_output(["git", "show", f"{args.baseline}:scripts/ingest_phase3_roads.py"], text=True)
    exec(compile(code, "baseline_roads", "exec"), old.__dict__)
    source = Path("external/phase3/roads-2026-08-19.0")
    acquisition = current.verify_acquisition_directory(source, current.EXPECTED_RELEASE)
    contract = current.verify_semantic_sources(current.DEFAULT_SOURCE_CONTRACT, current.DEFAULT_BOUNDARY,
        Path("data/stage4/phase3/tunisia-260831.osm.pbf"), current.DEFAULT_OSM_INDEX, current.DEFAULT_ALIAS_CSV)
    osm = json.loads(current.DEFAULT_OSM_INDEX.read_text())
    before, after = {}, {}
    changes = []
    for part in acquisition["parts"]:
        for row in pq.read_table(part, columns=["id", "names", "routes", "sources"]).to_pylist():
            fid = row["id"]
            if fid not in ids or fid in before:
                continue
            call = (row["names"], row["routes"], osm["ways"], osm["relations"], osm["way_to_relations"], row["sources"])
            def entries(module):
                return sorted({(m["route_key"], m["identity_source"], m["source_record_id"])
                               for m in module.extract_names_and_routes(*call)["memberships"]})
            before[fid], after[fid] = entries(old), entries(current)
            if before[fid] != after[fid]:
                changes.append({"source_feature_id": fid, "before": before[fid], "after": after[fid],
                                "structured_routes": row["routes"], "sources": row["sources"]})
    db = {key: sorted(value) for key, value in db.items()}
    if before.keys() != ids or before != db:
        raise RuntimeError("Baseline reconstruction does not exactly match current DB; publication must stop")
    result = {"generated_at": datetime.now(UTC).isoformat(), "baseline_commit": args.baseline,
              "data_revision_before": revision, "source_checksums": contract["checksums"],
              "overture_sha256": acquisition["checksum_sha256"],
              "baseline_matches_runtime_memberships": True,
              "geometry_scope": "Every actual published source ID; geometry pipeline unchanged",
              "before": stats(before), "after": stats(after), "changed_segments": len(changes),
              "changes": changes,
              "result": "SEMANTIC_IMPLEMENTATION_RECONCILED_NO_DATA_CHANGE" if not changes else "SEMANTIC_DELTA_REQUIRES_NEW_REVISION"}
    args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps({key: result[key] for key in ("result", "changed_segments", "data_revision_before")}))
    if args.publish:
        if changes:
            raise SystemExit("Review semantic deltas before publishing")
        publication = await current.ingest(argparse.Namespace(
            source=source, boundary=current.DEFAULT_BOUNDARY, osm_index=current.DEFAULT_OSM_INDEX,
            osm_pbf=Path("data/stage4/phase3/tunisia-260831.osm.pbf"),
            alias_csv=current.DEFAULT_ALIAS_CSV, source_contract=current.DEFAULT_SOURCE_CONTRACT,
            release=current.EXPECTED_RELEASE, database_url=local_database_url(),
            manifest=current.DEFAULT_MANIFEST, copy_batch=50_000, batch_size=100_000))
        result["publication"] = publication
        args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    asyncio.run(main())
