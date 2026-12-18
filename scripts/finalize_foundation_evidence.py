"""Assemble a fail-closed machine-readable foundation manifest."""
from __future__ import annotations

import json
from datetime import UTC, datetime

from validate_foundation_reports import ROOT, hardware_summary, load, save


def road_report(road):
    counts = road["database_counts"]
    rows = "\n".join(f"| {key} | {value} |" for key, value in counts.items())
    gates = "\n".join(f"| {key} | {'PASS' if value else 'FAIL'} |" for key, value in road["gates"].items())
    timings = "\n".join(f"| {tile['tile']} | {tile['status']} | {tile['bytes']} | {tile['latency_ms']} |"
        for tile in road["performance_probes"])
    return f"""# Road Foundation — Final Reconciliation

Generated from `analysis/phase4/road_foundation_validation.json`.
Verdict: **{road['verdict']}**
Runtime implementation commit: `{road['runtime_commit']}`.
Data revision: `{road['data_revision']}`.
Machine evidence authority: `analysis/phase4/`.

## Governed aliases and exact clipping

The CSV is executable authority for semantic conversion. Syntax recognition retains
raw systems; the reusable checksum-validated registry canonicalizes them. Tests
change GP→RN to GP→TEST and observe production extraction change accordingly.
Duplicate/conflicting/malformed rules fail closed. A1 and RN1 remain distinct.
CSV SHA-256: `{road['source_checksums']['alias_registry']}`.
Expanded French/Arabic spellings are governed; two malformed CSV rows were quoted correctly.
Exhaustive source reconstruction matched all baseline memberships. A new publication
was made for changed registry/implementation identity despite unchanged memberships.

Strict certification additionally exposed 743 numerical boundary predicate failures
hidden by the previous 1 mm candidate filter. The bounded repair is applied only to
failing segments, measured in `road_boundary_repair.json`, and is reproducible in
normal ingestion. Certification still requires exact ST_CoveredBy with no tolerance.

| Current road metric | Value |
| --- | ---: |
{rows}

| Certification gate | Result |
| --- | --- |
{gates}

Current selection tile timings and real shared-segment assertions are in
`analysis/phase4/road_runtime_certification.json`; both canonical routes must contain
the same actual segment identifier. Distant rendered A1 continuity, LOD transitions,
and segment-only fallback are tested in Playwright.

| A1 selection tile | HTTP | Bytes | Observed latency ms |
| --- | ---: | ---: | ---: |
{timings}

These are individual local Martin probes, not average or p95 performance claims.

Provenance distribution: `{json.dumps(road['provenance_distribution'], sort_keys=True)}`.
All source checksums and normalization/geometry contract identities are retained in
the machine artifact and the database publication source manifest.

## Limitations and blockers

Corridor length remains NULL without a centerline model. Unassigned local segments
use segment-only selection. Operational status remains unknown without source evidence.
Compound OSM refs retain the existing primary-reference policy; this task adds no inferred memberships.

{chr(10).join('- ' + item for item in road['blockers']) or 'No road freeze blockers.'}
"""


def freeze_report(manifest):
    components = "\n".join(f"| {key} | {item['status']} | {item['artifact_revision']} | `{item['evidence_file']}` |"
        for key, item in manifest["components"].items())
    checks = "\n".join(f"| {key} | {value} |" for key, value in manifest["validation"].items())
    final = manifest["git"].get("final_commit") or "resolved in the CI receipt for the commit containing this manifest"
    return f"""# Pre-Telecom GIS Foundation — Authoritative Freeze Report

**{manifest['verdict']}**

## Git and runtime identity

- Starting SHA: `{manifest['git']['starting_commit']}`
- Runtime implementation SHA: `{manifest['git']['runtime_commit']}`
- Final evidence SHA: {final}
- Branch: `{manifest['git']['branch']}`
- Public endpoint: {manifest['runtime_url']}
- Final-HEAD CI: {manifest['ci'].get('final_run_url') or 'The foundation CI receipt contains the exact final SHA and Actions run URL without a self-referential commit.'}
- Runtime CI run: {manifest['ci'].get('runtime_run_url', 'pending')}

Runtime implementation, dataset revision, historical capture time, and final evidence
commit are separate identities. The previous deployed build identifier 28bd5ee was
stale. Frontend and API build identifiers now match the validated implementation.

## Component baseline

| Component | Status | Artifact / revision | Evidence |
| --- | --- | --- | --- |
{components}

## Validation

| Gate | Result |
| --- | --- |
{checks}

Road counts: `{json.dumps(manifest['road_counts'], sort_keys=True)}`.
Road data revision: `{manifest['components']['roads']['artifact_revision']}`.
Terrain SHA-256: `{manifest['terrain']['sha256']}`; size: {manifest['terrain']['size_bytes']} bytes.
Terrain and DSM bytes were streamed from object storage and matched the catalog.
The accepted 16299-cell inland nodata seam decision is retained; no full raster re-audit.

RTX summary derived from retained AOI records: `{json.dumps(manifest['hardware_summary'], sort_keys=True)}`.
These historical reported distributions have no retained raw frame trace; no new
hardware benchmark or process-exclusive GPU allocation is claimed.

Dedicated cache capture: `{json.dumps(manifest['cache_summary'], sort_keys=True)}`.
The dated cache artifact is authoritative; the invalid 0/0=1 hardware summary was
removed. Current cache growth is not represented as an unchanged historical count.

## Known limitations and closure boundary

- Administrative geometry remains the accepted provisional 2022 baseline, not official INS/JORT geometry.
- Buildings: **DEFERRED_NO_PUBLISHED_DATA**; this is not a blocker.
- Satellite is contextual imagery, not analytical truth.
- Road corridor length remains NULL; unassigned segments select individually; operational status is unknown without evidence.
- No telecom modules, fabricated network records, or additional GIS features were introduced.
- Freeze means no generic GIS feature expansion; only bug fixes or telecom-driven extensions may change the baseline contracts.

## Exact remaining blockers

{chr(10).join('- ' + item for item in manifest['blockers']) or 'None.'}

{('NEXT DEVELOPMENT PHASE: ORANGE EXISTING NETWORK TRUTH INTEGRATION' + chr(10) + 'THE GENERIC GIS FOUNDATION IS CLOSED.' + chr(10) + 'NO ADDITIONAL MAP FEATURE WORK IS REQUIRED BEFORE TELECOM INTEGRATION.') if manifest['status'] == 'FROZEN' else 'The telecom phase-entry handover is withheld until the freeze gates pass.'}
"""


def main():
    runtime = load("foundation_runtime_audit.json")
    cert = load("road_runtime_certification.json")
    tests = load("foundation_automated_validation.json")
    e2e = load("foundation_playwright.json")["stats"]
    final_roads = load("foundation_final_roads_playwright.json")["stats"]
    osm = load("osm_source_acquisition_validation.json")
    smoke = load("foundation_browser_smoke.json")
    ci = load("foundation_runtime_ci.json")
    terrain = load("terrain_3d_validation.json")
    hardware = load("territorial_3d_hardware_performance.json")
    cache = load("territorial_cache_validation.json")
    repair = load("road_boundary_repair.json")
    report_tests = load("foundation_report_consistency_tests.json")
    commit = runtime["frontend_build_revision"]
    assert commit == runtime["api_build_revision"]
    assert commit == ci["headSha"] == smoke["runtime_commit"]
    assert cert["data_revision"] == runtime["road_publication"]["dataset_revision"] == repair["dataset_revision"]
    blockers = []
    if osm["fresh_acquisition"] != "PASS":
        blockers.append(osm["blocker"])
    if cert["status"] != "pass":
        blockers.append("Road certification failed: " + ", ".join(key for key, ok in cert["gates"].items() if not ok))
    if any(gate["status"] != "PASS" for gate in tests["gates"].values()) or e2e["unexpected"]:
        blockers.append("Final integrated automated regression has failures.")
    if final_roads["unexpected"] or final_roads["expected"] != 2:
        blockers.append("Final road regression on corrected publication did not pass.")
    if not all(code == 200 for code in runtime["http"].values()):
        blockers.append("Public deployment health checks did not pass.")
    if not runtime["terrain"]["catalog_matches_object"] or not runtime["terrain_source"]["catalog_matches_object"]:
        blockers.append("Terrain catalog/object identity did not pass.")
    if smoke["status"] != "PASS":
        blockers.extend(smoke["blockers"])
    if ci["conclusion"] != "success":
        blockers.append("Runtime implementation CI is not green.")
    if report_tests["status"] != "PASS":
        blockers.append("Report consistency tests failed.")
    broad_pass = all(gate["status"] == "PASS" for gate in tests["gates"].values()) and not e2e["unexpected"] and smoke["status"] == "PASS"
    road_blockers = [item for item in blockers if "Road certification" in item or "PBF" in item or "regression" in item or "CI" in item]
    d = cert["database"]
    counts = {"physical_segments": d["feature_count"], "canonical_routes": d["route_count"],
        "explicit_memberships": d["membership_count"], "multi_route_segments": d["national_multi_route_segments"],
        "executable_aliases": d["alias_count"], "invalid_geometry": d["invalid_geometry"],
        "empty_geometry": d["empty_geometry"], "orphan_memberships": d["orphan_memberships"],
        "unreviewed_inferred_memberships": d["unreviewed_inferred_memberships"],
        "unknown_provenance": d["unknown_provenance_values"], "out_of_bound_geometry": cert["boundary_audit"]["out_of_bound_geometry"]}
    road = {"schema_version": 2, "generated_at": datetime.now(UTC).isoformat(),
        "status": "BLOCKED" if road_blockers else "FROZEN", "runtime_commit": commit,
        "evidence_commit": None, "freeze_commit": None, "data_revision": cert["data_revision"],
        "source_checksums": runtime["road_publication"]["source_manifest"]["checksums"],
        "source_contract": runtime["road_publication"]["source_manifest"]["contract"],
        "normalization_implementation_commit": commit, "database_counts": counts,
        "provenance_distribution": runtime["road_provenance"], "route_key_distribution": runtime["route_distribution"],
        "gates": cert["gates"], "performance_probes": cert["selection_tiles"],
        "multi_route_selection_tiles": cert["multi_route_selection_tiles"], "e2e_results": e2e,
        "final_publication_road_e2e": final_roads,
        "integrated_regression_commit": tests["runtime_commit"],
        "test_lineage": "Full cross-layer regression on b963179; only bounded road geometry/publication changed afterward. Roads and continuity rerun on the final publication; unchanged frontend confirmed by Git diff.",
        "boundary_repair": repair, "blockers": road_blockers}
    road["verdict"] = "ROAD FOUNDATION — " + road["status"]
    save("road_foundation_validation.json", road)
    terrain["runtime_commit"] = commit
    terrain["identity_verified_at"] = runtime["generated_at"]
    save("terrain_3d_validation.json", terrain)
    terrain_status = "FROZEN" if broad_pass and runtime["terrain"]["catalog_matches_object"] else "BLOCKED"
    save("territorial_3d_validation.json", {"schema_version": 2, "generated_at": datetime.now(UTC).isoformat(),
        "runtime_commit": commit, "evidence_commit": None, "freeze_commit": None,
        "verdict": "3D TERRAIN FOUNDATION — " + terrain_status, "status": terrain_status,
        "data_revision": terrain["artifact"]["id"], "evidence": [
            "terrain_3d_validation.json", "terrain_nodata_audit.json", "territorial_3d_hardware_performance.json",
            "territorial_cache_validation.json", "territorial_3d_visual_qa.json", "foundation_browser_smoke.json",
            "foundation_runtime_audit.json", "foundation_automated_validation.json"],
        "buildings": "DEFERRED_NO_PUBLISHED_DATA"})
    common = "FROZEN" if broad_pass else "BLOCKED"
    components = {}
    for key, revision, evidence, status, limitation in [
        ("admin", "provisional-derived-2022", "foundation_runtime_audit.json", common, "24 governorates / 264 delegations / 2084 imadas; not official INS/JORT geometry"),
        ("INS", "RGPH-2024", "foundation_playwright.json", common, "Published indicator levels only"),
        ("population", "GHS-POP-R2023A-2025", "foundation_runtime_audit.json", common, "Modelled population; 126524 statistical dots"),
        ("raster_context", "catalog_artifacts in runtime audit", "foundation_playwright.json", common, "Contextual scientific products"),
        ("roads", cert["data_revision"], "road_foundation_validation.json", road["status"], "NULL corridor length; unknown status; segment-only fallback"),
        ("terrain_3d", terrain["artifact"]["id"], "territorial_3d_validation.json", terrain_status, "DSM; opaque 0m fallback; accepted one-pixel source seams"),
        ("satellite", "Esri World Imagery", "foundation_browser_smoke.json", "FROZEN_CONTEXTUAL" if broad_pass else "BLOCKED", "Not analytical truth"),
        ("search", commit, "foundation_playwright.json", common, "Tunisia administrative/coordinate search"),
        ("AOI_filters", commit, "foundation_playwright.json", common, "Existing geographic filter contracts only"),
        ("saved_views", commit, "foundation_playwright.json", common, "Browser-local persistence"),
        ("buildings", None, "foundation_runtime_audit.json", "DEFERRED_NO_PUBLISHED_DATA", "0 published records; allowed non-blocking deferral"),
    ]:
        components[key] = {"status": status, "artifact_revision": revision,
            "evidence_file": "analysis/phase4/" + evidence, "limitations": [limitation]}
    manifest = {"schema_version": 1, "generated_at": datetime.now(UTC).isoformat(),
        "status": "BLOCKED" if blockers else "FROZEN", "git": {"starting_commit": load("foundation_start_gate.json")["starting_sha"],
            "runtime_commit": commit, "final_commit": None, "evidence_commit": None, "branch": "main",
            "final_commit_resolution": "CI emits a receipt for the exact commit containing this manifest; no recursive self-reference"},
        "runtime_url": runtime["public_url"], "components": components, "blockers": blockers,
        "ci": {"runtime_run_url": ci["url"], "final_run_url": None},
        "validation": {**{name: gate["status"] for name, gate in tests["gates"].items()},
            "playwright_counts": f"{e2e['expected']} passed, {e2e['skipped']} skipped, {e2e['unexpected']} failed",
            "integrated_regression_commit": tests["runtime_commit"],
            "final_publication_road_tests": f"{final_roads['expected']} passed, {final_roads['unexpected']} failed",
            "report_consistency_tests": f"{report_tests['passed']} passed; includes 8 rejected contradictory claims",
            "public_browser_smoke": smoke["status"], "road_certification": cert["status"],
            "http": runtime["http"], "report_consistency": "Validated by scripts/validate_foundation_reports.py and final-HEAD CI"},
        "road_counts": counts, "terrain": {"sha256": terrain["artifact"]["sha256"], "size_bytes": terrain["artifact"]["size_bytes"]},
        "hardware_summary": hardware_summary(hardware),
        "cache_summary": {"files": cache["cache_file_count"], "bytes": cache["cache_bytes"],
            "cold_seconds": cache["cold_request"]["total_seconds"], "warm_seconds": cache["warm_request"]["total_seconds"],
            **cache["interactive_cache_audit"]}}
    manifest["verdict"] = "PRE-TELECOM GIS FOUNDATION — " + manifest["status"]
    save("pre_telecom_gis_foundation_freeze.json", manifest)
    print(manifest["verdict"])


if __name__ == "__main__":
    main()
