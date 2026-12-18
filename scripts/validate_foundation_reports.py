"""Validate retained machine evidence and fail closed on disagreement."""
from __future__ import annotations

import argparse
import json
import struct
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PHASE = ROOT / "analysis/phase4"


def load(name):
    return json.loads((PHASE / name).read_text(encoding="utf-8-sig"))


def save(name, value):
    (PHASE / name).write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def hardware_summary(hardware):
    keys = ("fps_median", "fps_p10", "frame_time_median_ms", "frame_time_p90_ms",
            "vram_used_mb", "gpu_util_percent", "cpu_util_percent", "js_heap_used_mb")
    result = {}
    for key in keys:
        values = [row["metrics"][key] for row in hardware["aoi_measurements"] if row["metrics"].get(key) is not None]
        result[key + "_range"] = [min(values), max(values)] if values else None
    result["long_tasks_total"] = sum(row["metrics"]["long_tasks"] for row in hardware["aoi_measurements"])
    return result


def reconcile_hardware():
    hardware = load("territorial_3d_hardware_performance.json")
    hardware.pop("interactive_cache_audit", None)
    hardware["cache_evidence"] = "analysis/phase4/territorial_cache_validation.json"
    hardware["measurement_lineage"] = {
        "source": "9d83eb3520991bb67291d80677fbeb11df6bce3c:analysis/phase4/territorial_3d_hardware_performance.json",
        "authority": "Retained AOI-level machine measurements; prose and legacy summary are derived, not independent measurements",
        "raw_frame_samples": None,
        "limitations": ["Raw frame traces and per-AOI GPU sample timestamps were not retained; historical distributions cannot be independently recomputed.",
                        "CPU/GPU/VRAM values are host telemetry snapshots, not process-exclusive allocation or load averages.",
                        "No new hardware benchmark is claimed by this reconciliation."],
    }
    for row in hardware["aoi_measurements"]:
        row["screenshot"] = row["screenshot"].replace("-1366-1366x768", "-1366x768")
        for key in ("terrain_cache_hits", "terrain_cache_misses", "terrain_requests_count", "network_transferred_bytes"):
            row["metrics"].pop(key, None)
    hardware["summary"] = hardware_summary(hardware)
    hardware["reconciled_at"] = datetime.now(UTC).isoformat()
    save("territorial_3d_hardware_performance.json", hardware)


def terrain_report():
    h = load("territorial_3d_hardware_performance.json")
    t = load("terrain_3d_validation.json")["artifact"]
    c = load("territorial_cache_validation.json")
    visual = load("territorial_3d_visual_qa.json")
    rows = []
    for a in h["aoi_measurements"]:
        m, v = a["metrics"], a["viewport"]
        rows.append("| " + " | ".join(str(x) for x in (a["id"], f"{v['width']}x{v['height']}",
            m["fps_median"], m["fps_p10"], m["frame_time_median_ms"], m["frame_time_p90_ms"],
            m["vram_used_mb"], m["gpu_util_percent"], m["cpu_util_percent"], m["js_heap_used_mb"], m["long_tasks"])) + " |")
    s = hardware_summary(h)
    audit = c["interactive_cache_audit"]
    return f"""# National 2D / 3D Territorial Exploration — Reconciled Evidence

Generated from retained machine artifacts. This historical measurement is not an
independent freeze declaration.

## Artifact and terrain policy

- Terrain artifact: `{t['id']}`
- Terrain SHA-256: `{t['sha256']}`
- Terrain size: {t['size_bytes']} bytes
- DSM source SHA-256: `{t['source_sha256']}`
- Opaque zero-metre nodata fallback; nearest-neighbour encoded overviews and serving; exaggeration 1.0.
- The accepted inland audit found 16299 cells in two one-pixel seams (0.00833034% of land cells), no missing basins. Source identity is checked separately; the full cell audit is not repeated.
- Default pitch 50 degrees; maximum pitch 70 degrees; bearing preserved; 2D maxPitch constraint delayed until transition completion.
- Buildings: **DEFERRED_NO_PUBLISHED_DATA**. Satellite is contextual imagery, not analytical truth.

## Recorded hardware measurements

Capture timestamp: `{h['generated_at']}`. Renderer: `{h['environment']['gpu']['angle_renderer']}`.
The retained AOI JSON is authoritative over the old hand-copied report and summary.
Raw frame traces and per-AOI GPU timestamps were not retained, so these are historical reported measurements, not newly reproduced distributions.
CPU/GPU/VRAM are host snapshots; no process-exclusive allocation claim is made.

| AOI | Viewport | FPS median | FPS p10 | Frame median ms | Frame p90 ms | VRAM MB | GPU % | CPU % | Heap MB | Long tasks |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
{chr(10).join(rows)}

Derived ranges: median FPS {s['fps_median_range']}; p10 FPS {s['fps_p10_range']}; median frame ms {s['frame_time_median_ms_range']}; p90 frame ms {s['frame_time_p90_ms_range']}; VRAM MB {s['vram_used_mb_range']}; total long tasks {s['long_tasks_total']}.
The former 52–60 FPS / 21.2 ms summary and differing VRAM/GPU table were not supported by these AOI records and have been removed.

## Dedicated cache capture

Source: `analysis/phase4/territorial_cache_validation.json`, captured `{c['generated_at']}`.
This is a dated capture, not a claim that a growing cache has the same current file count.

| Cache metric | Recorded value |
| --- | ---: |
| Directory | `{c['cache_location']}` |
| Files | {c['cache_file_count']} |
| Bytes | {c['cache_bytes']} |
| Cold latency seconds | {c['cold_request']['total_seconds']} |
| Warm latency seconds | {c['warm_request']['total_seconds']} |
| Requests | {audit['total_terrain_requests']} |
| Cold hits | {audit['cold_interactive_navigation_hits']} |
| Cold misses | {audit['cold_interactive_navigation_misses']} |
| Cold interactive hit ratio | {audit['cold_interactive_hit_ratio']} |
| Warm revisit hit ratio | {audit['warm_interactive_revisit_hit_ratio']} |
| Duplicate URLs | {audit['duplicate_urls_count']} |

The invalid hardware-artifact 0/0 = 1 summary is removed. The cache artifact is the only cache truth.
Zero transferred bytes is not used to infer zero network traffic.

## Visual evidence

{len(visual['screenshots']['captured'])} retained screenshots; camera and viewport recorded per AOI.
Satellite captures exist for Tunis and Djebel Chambi. Two 1366x768 filename references were corrected to the actual files.
Current runtime commit, deployed build identity, final regression and CI are recorded by the integrated freeze artifacts; the old “Latest Verified Commit” label is retired.
"""


def validate():
    h = load("territorial_3d_hardware_performance.json")
    c = load("territorial_cache_validation.json")
    assert h["summary"] == hardware_summary(h), "Hardware summary differs from AOI records"
    assert "interactive_cache_audit" not in h, "Duplicate cache authority"
    assert h["cache_evidence"] == "analysis/phase4/territorial_cache_validation.json"
    a = c["interactive_cache_audit"]
    total = a["cold_interactive_navigation_hits"] + a["cold_interactive_navigation_misses"]
    assert total == a["total_terrain_requests"] and total > 0
    assert round(a["cold_interactive_navigation_hits"] / total, 4) == a["cold_interactive_hit_ratio"]
    assert 0 <= a["warm_interactive_revisit_hit_ratio"] <= 1
    t = load("terrain_3d_validation.json")["artifact"]
    assert c["artifact_refresh"]["sha256"] == t["sha256"]
    assert load("terrain_nodata_audit.json")["dem_source"]["sha256"] == t["source_sha256"]
    for row in h["aoi_measurements"]:
        path = PHASE / "screenshots/3d" / row["screenshot"]
        if path.exists():
            with path.open("rb") as stream:
                header = stream.read(24)
            assert header[:8] == b"\x89PNG\r\n\x1a\n"
            assert struct.unpack(">II", header[16:24]) == (row["viewport"]["width"], row["viewport"]["height"]), path
        for key in ("fps_median", "fps_p10", "frame_time_median_ms", "frame_time_p90_ms", "long_tasks"):
            assert row["metrics"][key] >= 0
    if (PHASE / "pre_telecom_gis_foundation_freeze.json").exists():
        manifest = load("pre_telecom_gis_foundation_freeze.json")
        road = load("road_foundation_validation.json")
        runtime = load("foundation_runtime_audit.json")
        cert = load("road_runtime_certification.json")
        ci = load("foundation_runtime_ci.json")
        smoke = load("foundation_browser_smoke.json")
        d = cert["database"]
        expected_counts = {
            "physical_segments": d["feature_count"], "canonical_routes": d["route_count"],
            "explicit_memberships": d["membership_count"], "multi_route_segments": d["national_multi_route_segments"],
            "executable_aliases": d["alias_count"], "invalid_geometry": d["invalid_geometry"],
            "empty_geometry": d["empty_geometry"], "orphan_memberships": d["orphan_memberships"],
            "unreviewed_inferred_memberships": d["unreviewed_inferred_memberships"],
            "unknown_provenance": d["unknown_provenance_values"],
            "out_of_bound_geometry": cert["boundary_audit"]["out_of_bound_geometry"],
        }
        assert manifest["road_counts"] == road["database_counts"] == expected_counts
        assert manifest["components"]["roads"]["artifact_revision"] == road["data_revision"] == cert["data_revision"] == runtime["road_publication"]["dataset_revision"]
        assert road["gates"] == cert["gates"]
        assert (cert["status"] == "pass") == all(cert["gates"].values())
        commit = manifest["git"]["runtime_commit"]
        assert commit == road["runtime_commit"] == runtime["frontend_build_revision"] == runtime["api_build_revision"] == cert["runtime_commit"] == ci["headSha"] == smoke["runtime_commit"]
        assert manifest["terrain"] == {"sha256": t["sha256"], "size_bytes": t["size_bytes"]}
        assert t["sha256"] == runtime["terrain"]["object_sha256"] == runtime["terrain"]["checksum_sha256"]
        assert t["size_bytes"] == runtime["terrain"]["object_size_bytes"]
        assert t["source_sha256"] == runtime["terrain_source"]["object_sha256"]
        assert manifest["hardware_summary"] == hardware_summary(h)
        assert manifest["cache_summary"] == {
            "files": c["cache_file_count"], "bytes": c["cache_bytes"],
            "cold_seconds": c["cold_request"]["total_seconds"], "warm_seconds": c["warm_request"]["total_seconds"],
            **c["interactive_cache_audit"],
        }
        assert manifest["status"] == ("BLOCKED" if manifest["blockers"] else "FROZEN")
        assert manifest["verdict"] == "PRE-TELECOM GIS FOUNDATION — " + manifest["status"]
        assert manifest["components"]["roads"]["status"] == road["status"] == ("BLOCKED" if road["blockers"] else "FROZEN")
        assert road["verdict"] == "ROAD FOUNDATION — " + road["status"]
        assert manifest["components"]["terrain_3d"]["status"] == load("territorial_3d_validation.json")["status"]
        assert manifest["components"]["buildings"]["status"] == "DEFERRED_NO_PUBLISHED_DATA"
        if manifest["status"] == "FROZEN":
            assert cert["status"] == "pass" and ci["conclusion"] == "success" and smoke["status"] == "PASS"
            assert load("osm_source_acquisition_validation.json")["fresh_acquisition"] == "PASS"
            assert all(gate["status"] == "PASS" for gate in load("foundation_automated_validation.json")["gates"].values())
            assert load("foundation_final_roads_playwright.json")["stats"]["unexpected"] == 0
            assert all(status == 200 for status in runtime["http"].values())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--reconcile-hardware", action="store_true")
    args = parser.parse_args()
    if args.reconcile_hardware:
        reconcile_hardware()
    validate()
    print("Foundation report consistency: PASS")


if __name__ == "__main__":
    main()
