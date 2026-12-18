#!/usr/bin/env python3
"""Acquire separate public references. No private inventory is read.

Run using apps/api/.venv/bin/python from the native WSL checkout.
TT pages are requested through verified TLS; unavailable sources stay unavailable.
"""

import argparse
import collections
import datetime as dt
import json
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

import osmium
from national_radio_common import (
    ANALYSIS,
    REFERENCE,
    ROOT,
    disk_guard,
    sha256,
    write_json,
)
from shapely.geometry import Point, shape
from shapely.ops import unary_union

NOW = dt.datetime.now(dt.UTC).isoformat()


def acquire(url, path, limit=250_000_000):
    disk_guard()
    path.parent.mkdir(parents=True, exist_ok=True)
    # Existing references are immutable within a run; explicit refresh uses a new directory.
    if not path.exists():
        request = urllib.request.Request(
            url, headers={"User-Agent": "SmartCapEx-public-reference/1.0"}
        )
        with (
            urllib.request.urlopen(request, timeout=30) as response,
            path.with_suffix(".part").open("wb") as out,
        ):
            size = 0
            while chunk := response.read(1024 * 1024):
                size += len(chunk)
                if size > limit:
                    raise RuntimeError("Download exceeds bounded acquisition size")
                out.write(chunk)
            if response.headers.get("Content-Length") and size != int(
                response.headers["Content-Length"]
            ):
                raise RuntimeError("Truncated download; reference not accepted")
        path.with_suffix(".part").rename(path)
    return {
        "url": url,
        "path": str(path.relative_to(ROOT)),
        "sha256": sha256(path),
        "bytes": path.stat().st_size,
        "acquired_at": dt.datetime.fromtimestamp(path.stat().st_mtime, dt.UTC).isoformat(),
        "checked_at": NOW,
    }


def osm_reference():
    contract = json.loads(
        (ROOT / "analysis/reference/tunisia_road_semantic_sources.json").read_text()
    )
    pbf = ROOT / "data/stage4/phase3" / contract["osm_pbf"]["filename"]
    if sha256(pbf) != contract["osm_pbf"]["sha256"]:
        raise RuntimeError("Governed OSM PBF checksum mismatch")
    boundary_path = ROOT / "data/stage4/phase2/work/tunisia-processing-boundary.geojson"
    if sha256(boundary_path) != contract["boundary"]["sha256"]:
        raise RuntimeError("Governed boundary checksum mismatch")
    boundary_json = json.loads(boundary_path.read_text())
    boundary = unary_union([shape(f["geometry"]) for f in boundary_json["features"]])
    points, settlements = [], []

    class Handler(osmium.SimpleHandler):
        def capture(self, obj, kind, lon, lat):
            tags = dict(obj.tags)
            if not (
                tags.get("man_made") in {"mast", "tower", "communications_tower"}
                or tags.get("telecom")
                or tags.get("communication:mobile_phone")
                or tags.get("place") in {"city", "town", "village", "hamlet"}
                or tags.get("amenity") in {"school", "hospital", "clinic"}
            ):
                return
            if not boundary.covers(Point(lon, lat)):
                return
            mobile = tags.get("communication:mobile_phone") == "yes"
            structure = tags.get("man_made") in {
                "mast",
                "tower",
                "communications_tower",
            }
            telecom = tags.get("telecom") in {"antenna", "mast", "tower"}
            if (
                mobile
                or telecom
                or (
                    structure
                    and (
                        tags.get("tower:type") == "communication"
                        or tags.get("communication") == "yes"
                        or tags.get("man_made") == "communications_tower"
                    )
                )
            ):
                points.append(
                    {
                        "osm_type": kind,
                        "osm_id": obj.id,
                        "longitude": lon,
                        "latitude": lat,
                        "tags": tags,
                        "mobile_explicit": mobile,
                        "confidence": 1.0 if mobile else 0.5,
                    }
                )
            if kind == "node" and (
                tags.get("place") in {"city", "town", "village", "hamlet"}
                or tags.get("amenity") in {"school", "hospital", "clinic"}
            ):
                settlements.append(
                    {
                        "osm_id": obj.id,
                        "longitude": lon,
                        "latitude": lat,
                        "name": tags.get("name"),
                        "place": tags.get("place"),
                        "amenity": tags.get("amenity"),
                    }
                )

        def node(self, obj):
            if obj.location.valid():
                self.capture(obj, "node", obj.location.lon, obj.location.lat)

        def way(self, obj):
            tags = dict(obj.tags)
            if not (
                tags.get("man_made") in {"mast", "tower", "communications_tower"}
                or tags.get("telecom")
                or tags.get("communication:mobile_phone")
            ):
                return
            coords = [(n.lon, n.lat) for n in obj.nodes if n.location.valid()]
            if coords:
                self.capture(
                    obj,
                    "way",
                    sum(x for x, _ in coords) / len(coords),
                    sum(y for _, y in coords) / len(coords),
                )

    Handler().apply_file(str(pbf), locations=True, idx="flex_mem")
    points.sort(key=lambda p: (p["osm_type"], p["osm_id"]))
    settlements.sort(key=lambda p: p["osm_id"])
    path = REFERENCE / "derived/osm_telecom_points.json"
    write_json(path, points)
    write_json(REFERENCE / "derived/osm_settlements_services.json", settlements)
    return {
        "status": "ACQUIRED",
        "source_url": contract["osm_pbf"]["source_url"],
        "source_sha256": sha256(pbf),
        "acquired_at": NOW,
        "derived_sha256": sha256(path),
        "objects": len(points),
        "settlements_services": len(settlements),
        "operator_names": dict(
            collections.Counter(p["tags"].get("operator", "unknown") for p in points)
        ),
        "tags": dict(
            collections.Counter(
                k + "=" + v for p in points for k, v in p["tags"].items()
            )
        ),
        "duplicate_coordinates": len(points)
        - len({(p["longitude"], p["latitude"]) for p in points}),
        "invalid_geometry": 0,
        "rule": "Explicit mobile or antenna; communications masts/towers retained at lower confidence. Generic observation/water towers excluded.",
    }


def tt_reference(generation):
    base = f"https://geo.tunisietelecom.tn/server/rest/services/GDB_RESEAU/couverture{generation}g/MapServer/0"
    meta_path = REFERENCE / f"tt_coverage/{generation}g_layer.json"
    source = acquire(base + "?f=pjson", meta_path)
    meta = json.loads(meta_path.read_text())
    if "error" in meta:
        raise RuntimeError(str(meta["error"]))
    ids_path = REFERENCE / f"tt_coverage/{generation}g_ids.json"
    acquire(
        base
        + "/query?"
        + urllib.parse.urlencode(
            {"where": "1=1", "returnIdsOnly": "true", "f": "json"}
        ),
        ids_path,
    )
    ids = sorted(json.loads(ids_path.read_text())["objectIds"])
    features = []
    for offset in range(0, len(ids), min(500, meta.get("maxRecordCount", 1000))):
        chunk = ids[offset : offset + min(500, meta.get("maxRecordCount", 1000))]
        query = {
            "objectIds": ",".join(map(str, chunk)),
            "outFields": "*",
            "outSR": "4326",
            "f": "geojson",
        }
        page = REFERENCE / f"tt_coverage/{generation}g_{offset}.geojson"
        acquire(base + "/query?" + urllib.parse.urlencode(query), page)
        features.extend(json.loads(page.read_text())["features"])
    if len(features) != len(ids):
        raise RuntimeError("TT feature count differs from object ID enumeration")
    path = REFERENCE / f"tt_coverage/{generation}g.geojson"
    write_json(path, {"type": "FeatureCollection", "features": features})
    geoms = [shape(f["geometry"]) for f in features]
    return source | {
        "status": "ACQUIRED",
        "feature_count": len(features),
        "invalid_geometry": sum(not g.is_valid for g in geoms),
        "empty_geometry": sum(g.is_empty for g in geoms),
        "output_sha256": sha256(path),
        "bounds": list(unary_union(geoms).bounds),
    }


def ookla_reference():
    url = "https://ookla-open-data.s3.amazonaws.com/?list-type=2&prefix=parquet/performance/type=mobile/year=2026/"
    path = REFERENCE / "ookla/listing.xml"
    acquire(url, path, 2_000_000)
    root = ET.fromstring(path.read_bytes())
    ns = {"s": "http://s3.amazonaws.com/doc/2006-03-01/"}
    keys = [
        e.text
        for e in root.findall("s:Contents/s:Key", ns)
        if e.text.endswith(".parquet")
    ]
    if not keys:
        return {"status": "UNAVAILABLE_NO_COMPLETE_2026_QUARTER"}
    key = max(keys)
    expected_size = next(
        int(e.find("s:Size", ns).text)
        for e in root.findall("s:Contents", ns)
        if e.find("s:Key", ns).text == key
    )
    local = REFERENCE / "ookla/mobile.parquet"
    if local.exists() and local.stat().st_size != expected_size:
        local.rename(local.with_suffix(".incomplete"))
    quarter = int(key.split("quarter=")[1][0])
    now = dt.datetime.now(dt.UTC)
    if quarter >= (now.month - 1) // 3 + 1:
        raise RuntimeError("Latest quarter not complete")
    # 185 MB bounded download; spatial clipping is performed immediately after reading.
    artifact = acquire(
        "https://ookla-open-data.s3.amazonaws.com/" + key,
        REFERENCE / "ookla/mobile.parquet",
    )
    if local.stat().st_size != expected_size:
        raise RuntimeError("Ookla byte count differs from published S3 listing")
    import pyarrow as pa
    import pyarrow.parquet as pq

    parquet = pq.ParquetFile(REFERENCE / "ookla/mobile.parquet")
    from shapely import box, from_wkt, intersects

    parts = []
    rows = 0
    for batch in parquet.iter_batches(batch_size=20000):
        table = pa.Table.from_batches([batch])
        rows += len(table)
        geoms = from_wkt(table["tile"].to_numpy())
        selected = intersects(geoms, box(7.4, 30.1, 11.7, 37.6))
        parts.append(table.filter(selected))
    clipped = pa.concat_tables(parts)
    pq.write_table(clipped, REFERENCE / "derived/ookla_tunisia_bbox.parquet")
    return artifact | {
        "status": "ACQUIRED_BBOX_CLIPPED",
        "quarter": f"2026Q{quarter}",
        "global_rows": rows,
        "tunisia_bbox_rows": len(clipped),
        "use": "Secondary geography reference only; exact boundary clip during analysis",
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--only", nargs="*", default=["osm", "tt", "ookla", "opencellid"]
    )
    args = parser.parse_args()
    manifest_path = ANALYSIS / "national_radio_evidence_manifest.json"
    manifest = (
        json.loads(manifest_path.read_text())
        if manifest_path.exists()
        else {"sources": {}}
    )
    manifest.update(
        {
            "schema_version": 1,
            "updated_at": NOW,
            "transformation_sha256": sha256(__file__),
        }
    )
    jobs = {}
    if "osm" in args.only:
        jobs["osm_telecom"] = osm_reference
    if "tt" in args.only:
        jobs.update({f"tt_{g}g": lambda g=g: tt_reference(g) for g in (2, 3, 4)})
    if "ookla" in args.only:
        jobs["ookla"] = ookla_reference
    if "opencellid" in args.only:
        from opencellid_pipeline import run_opencellid_pipeline
        jobs["opencellid"] = run_opencellid_pipeline
    for name, job in jobs.items():
        try:
            manifest["sources"][name] = job()
        except (OSError, ValueError, KeyError, RuntimeError) as error:
            manifest["sources"][name] = {
                "status": "UNAVAILABLE",
                "error": str(error),
                "checked_at": NOW,
            }
        write_json(manifest_path, manifest)
        print(name, manifest["sources"][name]["status"], flush=True)
    write_json(manifest_path, manifest)


if __name__ == "__main__":
    main()
