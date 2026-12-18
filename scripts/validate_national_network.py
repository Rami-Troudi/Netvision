#!/usr/bin/env python3
"""Independent validation of the exported site contract and population union."""

import csv
import json

import numpy as np
from generate_national_network import BANDS, CLASSES, projected, sample_raster, stats
from national_radio_common import ANALYSIS, REFERENCE, ROOT, sha256, write_json
from scipy.spatial import cKDTree
from shapely import STRtree, covers, points
from shapely.geometry import shape
from shapely.ops import unary_union

ALLOWED_REASONS = {"PUBLIC_EVIDENCE", "GIS_DEMAND", "COVERAGE_INFILL", "RURAL_SERVICE"}
ALLOWED_FIELDS = {
    "site_id",
    "site_name",
    "latitude",
    "longitude",
    "coverage_range_m",
    "urban_class",
    "generation_reason",
    "evidence_score",
    "governorate_code",
    "governorate_name",
    "delegation_code",
    "delegation_name",
    "dataset_revision",
    "generator_revision",
    "range_model_revision",
    "source_type",
    "is_synthetic",
}


def main():
    manifest = json.loads(
        (ANALYSIS / "national_site_generation_manifest.json").read_text()
    )
    path = ROOT / "data/mock/current_network/tunisia_sites_v2.csv"
    with path.open() as stream:
        sites = list(csv.DictReader(stream))
    checks = {
        "site_count": len(sites) == manifest["target_sites"],
        "unique_ids": len({s["site_id"] for s in sites}) == len(sites),
        "contract_fields": set(sites[0]) == ALLOWED_FIELDS,
        "inventory_checksum": sha256(path) == manifest["inventory_sha256"],
        "synthetic": all(
            s["is_synthetic"] == "True"
            and s["source_type"] == "SYNTHETIC_GIS_GENERATED_WITH_PUBLIC_ANCHORS"
            for s in sites
        ),
        "urban_classes": all(s["urban_class"] in CLASSES for s in sites),
        "generation_reasons": all(
            s["generation_reason"] in ALLOWED_REASONS for s in sites
        ),
        "scores": all(0 <= float(s["evidence_score"]) <= 1 for s in sites),
    }
    coords = np.array([[float(s["longitude"]), float(s["latitude"])] for s in sites])
    checks["finite_coordinates"] = bool(np.isfinite(coords).all())
    checks["duplicate_coordinates"] = len(np.unique(coords, axis=0)) == len(sites)
    checks["range_bands"] = all(
        BANDS[CLASSES.index(s["urban_class"]), 0]
        <= float(s["coverage_range_m"])
        <= BANDS[CLASSES.index(s["urban_class"]), 1]
        for s in sites
    )
    boundary = unary_union(
        [
            shape(f["geometry"])
            for f in json.loads(
                (
                    ROOT / "data/stage4/phase2/work/tunisia-processing-boundary.geojson"
                ).read_text()
            )["features"]
        ]
    )
    checks["inside_processing_boundary"] = bool(covers(boundary, points(coords)).all())
    provenance = {}
    land = sample_raster("stage4-esa-worldcover-2021-v1", coords, provenance)
    checks["not_water"] = bool((np.isfinite(land) & (land != 80)).all())
    admin = json.loads((REFERENCE / "derived/delegations.json").read_text())
    by_code = {a["code"]: a for a in admin}
    checks["admin_containment"] = all(
        shape(by_code[s["delegation_code"]]["geometry"]).covers(p)
        and by_code[s["delegation_code"]]["parent"] == s["governorate_code"]
        for s, p in zip(sites, points(coords), strict=True)
    )
    data = np.load(REFERENCE / "derived/generator_inputs.npz")
    site_xy = projected(coords)
    radii = np.array([float(s["coverage_range_m"]) for s in sites])
    # Independent nearest-candidate enumeration per dot, then each candidate's own range.
    tree = cKDTree(site_xy)
    covered = np.zeros(len(data["dot_xy"]), bool)
    for start in range(0, len(covered), 5000):
        dot_xy = data["dot_xy"][start : start + 5000]
        neighbors = tree.query_ball_point(dot_xy, float(radii.max()))
        for j, indices in enumerate(neighbors):
            if indices:
                distance = np.linalg.norm(site_xy[indices] - dot_xy[j], axis=1)
                covered[start + j] = bool(np.any(distance <= radii[indices]))
    base = manifest["unique_population"]["base_unit"]
    population = int(covered.sum()) * base
    checks["unique_population_union"] = (
        population == manifest["unique_population"]["covered"]
    )
    checks["population_base_unit"] = (
        base == manifest["input_evidence"]["population_publication"]["base_unit"]
    )
    # Regional coverage uses all modeled dots; outside provisional admin is explicit unknown.
    admin_tree = STRtree([shape(a["geometry"]) for a in admin])
    pairs = admin_tree.query(points(data["dot_coords"]), predicate="covered_by")
    dot_admin = np.full(len(covered), -1)
    for p, a in zip(*pairs, strict=True):
        if dot_admin[p] < 0 or a < dot_admin[p]:
            dot_admin[p] = a
    gov = np.array(
        [admin[int(a)]["governorate_name"] if a >= 0 else "unknown" for a in dot_admin]
    )
    smod = sample_raster("stage4-ghsl-smod-2025-v2", data["dot_coords"], provenance)
    urban = np.select(
        [smod == 30, np.isin(smod, [23, 22]), smod == 21, smod == 13],
        CLASSES[:4],
        default=CLASSES[4],
    )
    regional = {}
    for label, groups in [("governorate", gov), ("urban_class", urban)]:
        regional[label] = {}
        for group in sorted(set(groups)):
            sel = groups == group
            count = sum(
                s["governorate_name" if label == "governorate" else "urban_class"]
                == group
                for s in sites
            )
            regional[label][str(group)] = {
                "modeled_population": int(sel.sum()) * base,
                "covered_population": int((covered & sel).sum()) * base,
                "coverage_percent": float(covered[sel].mean() * 100),
                "sites": count,
                "sites_per_100k_population": count / (int(sel.sum()) * base) * 100000,
            }
    unknown = ~covered
    bins = np.floor(data["dot_xy"][unknown] / 5000).astype(int)
    keys, counts = np.unique(bins, axis=0, return_counts=True)
    gaps = [
        {"utm32_5km_bin": k.tolist(), "modeled_population": int(n) * base}
        for k, n in sorted(zip(keys, counts, strict=True), key=lambda pair: -pair[1])[
            :30
        ]
    ]
    result = {
        "inventory_sha256": sha256(path),
        "status": "PASS" if all(checks.values()) else "FAIL",
        "checks": checks,
        "national_population_coverage_percent": float(covered.mean() * 100),
        "coverage_by": regional,
        "largest_uncovered_populated_bins": gaps,
        "nearest_neighbor_m": stats(tree.query(site_xy, k=2)[0][:, 1]),
        "limitations": [
            "WorldCover water exclusion at its governed resolution and provisional administrative containment",
            "UTM32 meter distances; independent geodesic SQL audit required after publication",
        ],
    }
    write_json(ANALYSIS / "national_network_data_validation.json", result)
    print(json.dumps({"status": result["status"], "checks": checks}), flush=True)
    if not all(checks.values()):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
