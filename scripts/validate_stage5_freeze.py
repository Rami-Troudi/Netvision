#!/usr/bin/env python3
"""Fail-closed checks for the tracked Stage 5 acceptance contract."""

import argparse
import csv
import hashlib
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PHASE5 = ROOT / "analysis/phase5"
INVENTORY = ROOT / "data/mock/current_network/tunisia_sites_v2.csv"
EXPECTED_INVENTORY_SHA = "f82ebc24ecc2770a0fd47d466b9d91b0ae53cad9452fd0ec1ac767c2cf9ca9e6"
EXPECTED_COG_SHA = "d4a8fd5c4548dfffd94a14babe0931b9fbd53a45589eabd157b037dae29bdf44"


def read_json(path: Path) -> dict:
    return json.loads(path.read_text())


def sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def require(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)


def validate_cog(path: Path) -> None:
    import rasterio

    require(path.is_file(), f"required Stage 5 COG is missing: {path}")
    require(sha256(path) == EXPECTED_COG_SHA, "coverage COG checksum mismatch")
    with rasterio.open(path) as dataset:
        require(str(dataset.crs) == "EPSG:32632", "coverage COG CRS mismatch")
        require(abs(dataset.res[0] - 100) < 1e-9 and abs(dataset.res[1] - 100) < 1e-9, "coverage COG resolution mismatch")
        require((dataset.width, dataset.height) == (3818, 8114), "coverage COG dimensions mismatch")
        require(dataset.overviews(1) == [2, 4, 8, 16], "coverage COG overviews mismatch")
        require(dataset.tags(ns="IMAGE_STRUCTURE").get("LAYOUT") == "COG", "coverage raster is not tagged as a COG")
        require(dataset.dataset_mask().any(), "coverage COG mask is empty")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--require-cog", action="store_true")
    args = parser.parse_args()

    require(sha256(INVENTORY) == EXPECTED_INVENTORY_SHA, "inventory checksum mismatch")
    with INVENTORY.open(newline="") as stream:
        rows = list(csv.DictReader(stream))
    require(len(rows) == 2884, "inventory must contain exactly 2,884 sites")
    ids = [row["site_id"] for row in rows]
    coordinates = [(row["longitude"], row["latitude"]) for row in rows]
    require(len(set(ids)) == len(ids), "duplicate site IDs found")
    require(len(set(coordinates)) == len(coordinates), "duplicate site coordinates found")
    require(all(math.isfinite(float(value)) for row in rows for value in (row["longitude"], row["latitude"])), "non-finite coordinates found")

    generation = read_json(PHASE5 / "national_site_generation_manifest.json")
    data = read_json(PHASE5 / "national_network_data_validation.json")
    outliers = read_json(PHASE5 / "national_network_outliers.json")
    opencellid = read_json(PHASE5 / "opencellid_summary.json")
    evidence = read_json(PHASE5 / "national_radio_evidence_manifest.json")
    performance = read_json(PHASE5 / "national_network_performance_profile.json")
    current_performance = read_json(PHASE5 / "national_network_current_runtime_profile.json")
    browser_selection = read_json(PHASE5 / "stage5_browser_selection_receipt.json")
    runtime_matrix = read_json(PHASE5 / "stage5_runtime_matrix.json")
    acceptance = read_json(PHASE5 / "stage5_final_acceptance.json")

    require(generation["actual_sites"] == 2884, "generation-manifest site count mismatch")
    require(generation["inventory_sha256"] == EXPECTED_INVENTORY_SHA, "generation-manifest inventory mismatch")
    require(data["status"] == "PASS" and all(data["checks"].values()), "national data validation is not fully green")
    population = generation["unique_population"]
    require(population["base_unit"] == 100, "population base unit must be 100")
    require(population["covered"] + population["uncovered"] == 12_652_400, "population union total mismatch")
    require("Unique" in population["method"] and "never sum" in population["method"], "population union semantics are missing")

    maximum = outliers["maximum_outlier_audit"]
    require(maximum["site_id"] == "TN-MOCK-002807", "maximum nearest-neighbor outlier changed")
    require(maximum["classification"] == "UNRESOLVED", "maximum outlier must remain unresolved")
    require(maximum["generator_input_context"]["status"] == "GENERATOR_CONSISTENT", "generator consistency missing")
    require(maximum["independent_external_validation"]["status"] == "NOT_AVAILABLE", "external-validation status is not truthful")
    require(all(item["classification"] not in {"SUPPORTED", "PLAUSIBLE"} for item in outliers["top_20_nearest_neighbor_sites"]), "generator inputs promoted an outlier")

    require(opencellid["status"] == "BLOCKED_NO_TOKEN", "unexpected OpenCellID status")
    canonical_counters = ("rows_total", "rows_target_mcc", "rows_filtered_other_mcc", "rows_malformed", "rows_invalid_coordinates", "rows_valid_target")
    require(all(opencellid[key] is None for key in canonical_counters), "unknown OpenCellID counters must be null")
    require(evidence["sources"]["opencellid"]["status"] == "BLOCKED_NO_TOKEN", "evidence manifest disagrees with OpenCellID status")

    coverage = generation["coverage_artifact"]
    require(coverage["sha256"] == EXPECTED_COG_SHA, "coverage manifest checksum mismatch")
    require(coverage["source_inventory_sha256"] == EXPECTED_INVENTORY_SHA, "coverage source inventory mismatch")
    require(coverage["crs"] == "EPSG:32632" and coverage["resolution_m"] == 100, "coverage metadata mismatch")
    require(performance["profile_kind"] == "PHYSICAL_GPU_REFERENCE_PROFILE", "physical profile is not reference-only")
    require(performance["renderer_type"] == "PHYSICAL_GPU", "physical reference renderer classification mismatch")
    require(current_performance["profile_kind"] == "CURRENT_RUNTIME_PROFILE", "current renderer profile kind mismatch")
    require(current_performance["renderer_type"] in {"PHYSICAL_GPU", "SOFTWARE_RENDERER", "UNKNOWN"}, "invalid current renderer classification")
    require(len(current_performance["scenes"]) == 8, "current renderer profile must contain eight scenes")
    require(browser_selection["status"] == "PASS", "browser selection receipt is not green")
    require(browser_selection["inventory_sites"] == 2884 and browser_selection["clustered_unique_physical_sites"] == 2884, "browser physical-site accounting mismatch")
    require(browser_selection["page_errors"] == [], "browser selection receipt contains page errors")
    require(browser_selection["console_errors"] == [], "browser selection receipt contains console errors")
    require(runtime_matrix["status"] == "PASS" and runtime_matrix["case_count"] == 24, "runtime matrix is incomplete")
    require(runtime_matrix["page_errors"] == [], "runtime matrix contains page errors")
    require(runtime_matrix["console_errors"] == [], "runtime matrix contains console errors")
    require(all(case["mapReady"] and case["coverageRepresentation"] and case["siteRepresentation"] and case["sourceLoaded"] for case in runtime_matrix["cases"]), "runtime matrix contains a failed case")
    require(acceptance["stage"] == 5 and acceptance["site_count"] == 2884, "acceptance scope or count mismatch")
    require(acceptance["inventory_sha256"] == EXPECTED_INVENTORY_SHA, "acceptance inventory mismatch")
    require(acceptance["coverage_cog"]["sha256"] == EXPECTED_COG_SHA, "acceptance COG mismatch")
    require(acceptance["maximum_outlier"]["classification"] == "UNRESOLVED", "acceptance outlier mismatch")
    require(acceptance["opencellid"]["status"] == "BLOCKED_NO_TOKEN", "acceptance OpenCellID mismatch")
    require(acceptance["final_acceptance"] == "STAGE 5 CURRENT NETWORK VISUALIZATION BASELINE — FROZEN", "acceptance verdict mismatch")
    require("final_sha" not in acceptance and "audited_source_sha" not in acceptance, "self-referential Git identity found")

    if args.require_cog:
        validate_cog(ROOT / coverage["path"])

    print("Stage 5 freeze artifact validation: PASS")


if __name__ == "__main__":
    main()
