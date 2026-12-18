#!/usr/bin/env python3
"""Data-driven spatial outlier audit for national synthetic network.

Computes nearest-neighbor distances, population proximity, nearest settlement/service
evidence, and nearest telecom evidence from actual governed reference inputs.
Classifies outliers using conservative rules without hardcoded place names or prose intuition.
"""

import csv
import json

import numpy as np
from national_radio_common import ANALYSIS, ROOT, sha256
from pyproj import Transformer
from scipy.spatial import cKDTree

SITES_CSV = ROOT / "data/mock/current_network/tunisia_sites_v2.csv"
INPUTS_NPZ = ROOT / "data/reference/radio/derived/generator_inputs.npz"
SETTLEMENTS_JSON = ROOT / "data/reference/radio/derived/osm_settlements_services.json"
TELECOM_JSON = ROOT / "data/reference/radio/derived/osm_telecom_points.json"

FORWARD = Transformer.from_crs("EPSG:4326", "EPSG:32632", always_xy=True)


def classify_outlier(
    governorate: str,
    delegation: str,
    generation_reason: str,
    nearest_pop_dot_m: float,
    dots_in_footprint: int,
    nearest_settlement_dist_m: float | None,
    nearest_settlement_name: str | None,
    nearest_telecom_dist_m: float | None,
    coverage_range_m: float,
) -> tuple[str, dict, dict, list[str]]:
    reasons = []

    # 1. Administrative containment
    inside_admin = bool(governorate and delegation)
    if not inside_admin:
        reasons.append("missing_or_invalid_governed_admin_boundary")
        gen_consistency = {
            "population_dots_inside_footprint": dots_in_footprint,
            "modeled_population_inside_footprint": dots_in_footprint * 100,
            "nearest_population_dot_m": round(nearest_pop_dot_m, 1),
            "generation_reason": generation_reason,
            "consistent": False,
            "status": "GENERATOR_INCONSISTENT",
            "sources": ["GHS_POP", "OSM_SETTLEMENTS_SERVICES", "OSM_TELECOM_POINTS", "MORPHOLOGY", "ROADS"],
        }
        return "REJECT", gen_consistency, {
            "status": "NOT_AVAILABLE",
            "support_level": "NONE",
            "sources": [],
            "interpretation": "No evidence independent of site generation was supplied to this audit",
        }, reasons
    reasons.append("inside_governed_admin_boundary")

    # 2. Generator-Consistency Evidence
    has_pop = False
    if dots_in_footprint > 0:
        has_pop = True
        reasons.append(f"modeled_population_dots_present_in_footprint_count_{dots_in_footprint}")
    elif nearest_pop_dot_m <= coverage_range_m:
        has_pop = True
        reasons.append(f"nearest_population_dot_within_footprint_radius_{round(nearest_pop_dot_m, 1)}m")
    elif nearest_pop_dot_m <= 5000.0:
        has_pop = True
        reasons.append(f"nearest_population_dot_within_5km_{round(nearest_pop_dot_m, 1)}m")
    else:
        reasons.append(f"no_modeled_population_within_5km_nearest_{round(nearest_pop_dot_m, 1)}m")

    valid_reasons = {"PUBLIC_EVIDENCE", "GIS_DEMAND", "COVERAGE_INFILL", "RURAL_SERVICE"}
    if generation_reason in valid_reasons:
        reasons.append(f"consistent_generation_reason_{generation_reason}")
    else:
        reasons.append(f"unrecognized_generation_reason_{generation_reason}")

    generator_consistent = bool(has_pop and inside_admin and (generation_reason in valid_reasons))
    gen_consistency = {
        "population_dots_inside_footprint": dots_in_footprint,
        "modeled_population_inside_footprint": dots_in_footprint * 100,
        "nearest_population_dot_m": round(nearest_pop_dot_m, 1),
        "generation_reason": generation_reason,
        "consistent": generator_consistent,
    }

    # OSM settlement/service and telecom inputs participated in generation.
    # They can only establish generator consistency, never external validation.
    settlement_context = "DISTANT"
    if nearest_settlement_dist_m is not None:
        if nearest_settlement_name and nearest_settlement_dist_m <= max(coverage_range_m * 1.5, 10000.0):
            settlement_context = "NEARBY_NAMED"
            reasons.append(f"nearby_named_settlement_within_{round(nearest_settlement_dist_m, 1)}m")
        elif nearest_settlement_dist_m <= 25000.0:
            settlement_context = "NEARBY"
            reasons.append(f"settlement_evidence_at_{round(nearest_settlement_dist_m, 1)}m_moderate_distance")
        else:
            reasons.append(f"sparse_settlement_evidence_nearest_at_{round(nearest_settlement_dist_m, 1)}m")

    telecom_context = "DISTANT"
    if nearest_telecom_dist_m is not None:
        if nearest_telecom_dist_m <= max(coverage_range_m, 5000.0):
            telecom_context = "NEARBY"
            reasons.append(f"nearby_public_telecom_within_{round(nearest_telecom_dist_m, 1)}m")
        elif nearest_telecom_dist_m <= 15000.0:
            telecom_context = "MODERATE_DISTANCE"
            reasons.append(f"telecom_evidence_at_{round(nearest_telecom_dist_m, 1)}m_moderate_distance")
        else:
            reasons.append(f"distant_telecom_evidence_nearest_at_{round(nearest_telecom_dist_m, 1)}m")

    gen_consistency["status"] = (
        "GENERATOR_CONSISTENT" if generator_consistent else "GENERATOR_INCONSISTENT"
    )
    gen_consistency["osm_settlement_context"] = settlement_context
    gen_consistency["osm_telecom_context"] = telecom_context
    gen_consistency["sources"] = [
        "GHS_POP",
        "OSM_SETTLEMENTS_SERVICES",
        "OSM_TELECOM_POINTS",
        "MORPHOLOGY",
        "ROADS",
    ]

    independent_validation = {
        "status": "NOT_AVAILABLE",
        "support_level": "NONE",
        "sources": [],
        "interpretation": "No evidence independent of site generation was supplied to this audit",
    }
    if generator_consistent:
        classification = "UNRESOLVED"
        reasons.append("generator_consistent_without_independent_external_validation")
    else:
        classification = "REJECT"
        reasons.append("generator_inconsistent")

    return classification, gen_consistency, independent_validation, reasons


def main():
    # Never manufacture measurements or recycle a previous report on a fresh clone.
    # All three inputs also participate in generation: they are not independent validation.
    required = (SITES_CSV, INPUTS_NPZ, SETTLEMENTS_JSON, TELECOM_JSON)
    missing = [str(path) for path in required if not path.is_file()]
    if missing:
        raise RuntimeError(f"Outlier audit requires original inputs; missing: {missing}")
    with SITES_CSV.open() as f:
        sites = list(csv.DictReader(f))
    if len(sites) < 2:
        raise RuntimeError("Outlier audit requires at least two current site records")

    inv_sha = sha256(SITES_CSV)

    coords_lonlat = np.array([[float(s["longitude"]), float(s["latitude"])] for s in sites])
    xs, ys = FORWARD.transform(coords_lonlat[:, 0], coords_lonlat[:, 1])
    xy = np.column_stack([xs, ys])

    site_tree = cKDTree(xy)
    dists, indices = site_tree.query(xy, k=2)
    nn_distances = dists[:, 1]
    nn_site_indices = indices[:, 1]

    # Load every measurement source directly. Empty inputs are invalid because
    # nearest-neighbor measurements cannot be computed truthfully from them.
    with np.load(INPUTS_NPZ) as inputs:
        if "dot_xy" not in inputs:
            raise RuntimeError("Generator inputs are missing required dot_xy data")
        dot_xy = inputs["dot_xy"]
    if len(dot_xy) == 0:
        raise RuntimeError("Generator population-dot input is empty")
    dot_tree = cKDTree(dot_xy)

    # Load settlement / service reference data
    with SETTLEMENTS_JSON.open() as f:
        settlements = json.load(f)
    if not isinstance(settlements, list) or not settlements:
        raise RuntimeError("OSM settlement/service generator input is empty or invalid")
    s_coords = np.array([[s["longitude"], s["latitude"]] for s in settlements])
    s_xs, s_ys = FORWARD.transform(s_coords[:, 0], s_coords[:, 1])
    settlement_tree = cKDTree(np.column_stack([s_xs, s_ys]))

    # Load telecom reference data
    with TELECOM_JSON.open() as f:
        telecom_points = json.load(f)
    if not isinstance(telecom_points, list) or not telecom_points:
        raise RuntimeError("OSM telecom generator input is empty or invalid")
    t_coords = np.array([[t["longitude"], t["latitude"]] for t in telecom_points])
    t_xs, t_ys = FORWARD.transform(t_coords[:, 0], t_coords[:, 1])
    telecom_tree = cKDTree(np.column_stack([t_xs, t_ys]))

    # Attach NN info
    for i, s in enumerate(sites):
        s["nn_distance_m"] = float(nn_distances[i])
        s["nn_site_id"] = sites[nn_site_indices[i]]["site_id"]
        s["nn_site_name"] = sites[nn_site_indices[i]]["site_name"]

    sorted_indices = np.argsort(-nn_distances)

    def audit_site(idx: int, rank: int | None = None) -> dict:
        s = sites[idx]
        site_xy = xy[idx]
        rng_m = float(s["coverage_range_m"])

        # Population
        pop_dist, _ = dot_tree.query(site_xy, k=1)
        dots_in_footprint = dot_tree.query_ball_point(site_xy, rng_m)
        num_dots = len(dots_in_footprint)
        modeled_pop = num_dots * 100

        # Settlement / service
        nearest_settlement = {
            "name": None,
            "type": None,
            "source": None,
            "distance_m": None,
        }
        s_dist, s_idx = settlement_tree.query(site_xy, k=1)
        item = settlements[s_idx]
        raw_name = item.get("name")
        nearest_settlement = {
            "name": raw_name.strip() if (raw_name and raw_name.strip()) else None,
            "type": item.get("place") or item.get("amenity") or "unknown",
            "source": "OSM",
            "distance_m": round(float(s_dist), 1),
        }

        # Telecom evidence
        nearest_telecom = {
            "osm_id": None,
            "operator": None,
            "distance_m": None,
        }
        t_dist, t_idx = telecom_tree.query(site_xy, k=1)
        t_item = telecom_points[t_idx]
        nearest_telecom = {
            "osm_id": t_item.get("osm_id"),
            "operator": t_item.get("tags", {}).get("operator"),
            "distance_m": round(float(t_dist), 1),
        }

        # Classification
        classification, gen_consistency, independent_validation, reasons = classify_outlier(
            governorate=s["governorate_name"],
            delegation=s["delegation_name"],
            generation_reason=s["generation_reason"],
            nearest_pop_dot_m=float(pop_dist),
            dots_in_footprint=num_dots,
            nearest_settlement_dist_m=nearest_settlement.get("distance_m"),
            nearest_settlement_name=nearest_settlement.get("name"),
            nearest_telecom_dist_m=nearest_telecom.get("distance_m"),
            coverage_range_m=rng_m,
        )

        record = {
            "site_id": s["site_id"],
            "longitude": round(float(s["longitude"]), 7),
            "latitude": round(float(s["latitude"]), 7),
            "governorate": s["governorate_name"],
            "delegation": s["delegation_name"],
            "urban_class": s["urban_class"],
            "generation_reason": s["generation_reason"],
            "coverage_range_m": round(rng_m, 1),
            "evidence_score": round(float(s["evidence_score"]), 3),
            "nearest_site_id": s["nn_site_id"],
            "nearest_neighbor_m": round(float(s["nn_distance_m"]), 1),
            "generator_input_context": {
                **gen_consistency,
                "nearest_settlement": nearest_settlement,
                "nearest_public_telecom": nearest_telecom,
            },
            "independent_external_validation": independent_validation,
            "classification": classification,
            "classification_reasons": reasons,
            # Backward-compatibility flat aliases
            "nearest_population_dot_m": round(float(pop_dist), 1),
            "population_dots_inside_footprint": num_dots,
            "modeled_population_inside_footprint": modeled_pop,
            "nearest_settlement": nearest_settlement,
            "nearest_public_telecom_evidence": nearest_telecom,
        }
        if rank is not None:
            record["rank"] = rank
        return record

    top20 = [audit_site(idx, rank=rank) for rank, idx in enumerate(sorted_indices[:20], 1)]

    over_50km_indices = [idx for idx in sorted_indices if nn_distances[idx] > 50000.0]
    sites_over_50km = [audit_site(idx) for idx in over_50km_indices]

    max_outlier = audit_site(sorted_indices[0])

    report = {
        "evidence_limitation": "GHS-POP, OSM settlements and OSM telecom points all participated in generation. Classifications measure generator consistency only; independent external validation is NOT_AVAILABLE.",
        "input_sha256": {str(path.relative_to(ROOT)): sha256(path) for path in required},
        "audit_target": "National Synthetic Current Network (2884 sites)",
        "inventory_sha256": inv_sha,
        "total_sites": len(sites),
        "nearest_neighbor_summary_m": {
            "min": round(float(np.min(nn_distances)), 1),
            "p10": round(float(np.percentile(nn_distances, 10)), 1),
            "median": round(float(np.median(nn_distances)), 1),
            "mean": round(float(np.mean(nn_distances)), 1),
            "p90": round(float(np.percentile(nn_distances, 90)), 1),
            "p99": round(float(np.percentile(nn_distances, 99)), 1),
            "max": round(float(np.max(nn_distances)), 1),
        },
        "sites_with_nn_gt_50km_count": len(sites_over_50km),
        "sites_with_nn_gt_50km": sites_over_50km,
        "top_20_nearest_neighbor_sites": top20,
        "maximum_outlier_audit": max_outlier,
    }

    out_path = ANALYSIS / "national_network_outliers.json"
    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
    print(f"Wrote data-driven outlier audit report to {out_path}")
    print(f"Max outlier: {max_outlier['site_id']} at {max_outlier['nearest_neighbor_m']} m, class: {max_outlier['classification']}, external validation: {max_outlier['independent_external_validation']['status']}")


if __name__ == "__main__":
    main()
