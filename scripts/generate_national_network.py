#!/usr/bin/env python3
"""Deterministic synthetic physical sites from governed GIS and public geography.

No pilot inventory or confidential sample is read. Intermediate evidence is private
to data/reference/radio; only explicit site-level fields reach the final inventory.
"""

import argparse
import collections
import csv
import json

import numpy as np
import rasterio
from national_radio_common import (
    ANALYSIS,
    REFERENCE,
    ROOT,
    disk_guard,
    sha256,
    sql_json,
    write_json,
)
from pyproj import Transformer
from scipy.spatial import cKDTree
from shapely import STRtree, covers, points
from shapely.geometry import shape
from shapely.ops import unary_union

SEED = 6052026
TARGET = 2884
REVISION = "tn-public-gis-v2"
RANGE_REVISION = "morphology-spacing-v2"
DETERMINISTIC_RANGE_FRACTION = 0.55
SOURCE_TYPE = "SYNTHETIC_GIS_GENERATED_WITH_PUBLIC_ANCHORS"
CLASSES = ["DENSE_URBAN", "URBAN", "PERI_URBAN", "RURAL", "SPARSE_RURAL"]
BANDS = np.array([[800, 1500], [1200, 2500], [2000, 4000], [3000, 8000], [5000, 10000]])
SPACING = np.array([350, 500, 900, 1600, 2500])
FORWARD = Transformer.from_crs(4326, 32632, always_xy=True)
INVERSE = Transformer.from_crs(32632, 4326, always_xy=True)


def projected(coords):
    coords = np.asarray(coords)
    return np.column_stack(FORWARD.transform(coords[:, 0], coords[:, 1]))


def stats(values):
    values = np.asarray(values, dtype=float)
    if not len(values):
        return None
    return dict(
        zip(
            ["min", "p10", "median", "p90", "max"],
            map(float, np.percentile(values, [0, 10, 50, 90, 100])),
            strict=True,
        )
    )


def normalize(values):
    values = np.maximum(np.asarray(values, dtype=float), 0)
    high = np.percentile(values, 95)
    return np.clip(values / max(high, 1e-9), 0, 1)


def read_cache(name, query):
    path = REFERENCE / "derived" / name
    if not path.exists():
        write_json(path, sql_json(query))
    return json.loads(path.read_text())


def sample_raster(name, coords, provenance):
    path = ROOT / f"data/stage4/phase2/final/{name}.tif"
    meta = json.loads((ROOT / f"data/stage4/phase2/provenance/{name}.json").read_text())
    checksum = sha256(path)
    if checksum != meta.get("artifact_sha256", meta.get("final_cog_sha256")):
        raise RuntimeError(f"Frozen raster checksum mismatch: {name}")
    with rasterio.open(path) as src:
        trans = Transformer.from_crs(4326, src.crs, always_xy=True)
        samples = np.array(
            [
                v[0]
                for v in src.sample(
                    zip(*trans.transform(coords[:, 0], coords[:, 1]), strict=True)
                )
            ]
        )
        provenance[name] = {
            "sha256": checksum,
            "crs": str(src.crs),
            "resolution": list(src.res),
            "nodata": src.nodata,
            "unknown_samples": int(np.sum(samples == src.nodata)),
        }
        return np.where(samples == src.nodata, np.nan, samples)


def prepare():
    disk_guard()
    pub = sql_json(
        "SELECT row_to_json(p) FROM stage4.population_dot_publication p WHERE dataset_id='stage4.ghsl.population-dots';"
    )
    if not pub or pub["base_unit"] != 100:
        raise RuntimeError("Governed population publication missing/invalid")
    dot_coords = np.array(
        read_cache(
            "population_coordinates.json",
            "SELECT json_agg(ARRAY[ST_X(geom),ST_Y(geom)] ORDER BY ordinal) FROM stage4.population_dot;",
        )
    )
    if len(dot_coords) != pub["base_dot_count"]:
        raise RuntimeError("Cached population differs from live publication")
    admin = read_cache(
        "delegations.json",
        "SELECT json_agg(json_build_object('code',d.code,'name',d.name_fr,'parent',d.parent_code,'governorate_name',g.name_fr,'geometry',ST_AsGeoJSON(d.geom)::json) ORDER BY d.code) FROM stage2.delegations d JOIN stage2.governorates g ON g.code=d.parent_code;",
    )
    road_coords = np.array(
        read_cache(
            "road_representatives.json",
            "SELECT json_agg(ARRAY[ST_X(ST_PointOnSurface(geom)),ST_Y(ST_PointOnSurface(geom))] ORDER BY canonical_id) FROM stage4.road;",
        )
    )
    osm = json.loads((REFERENCE / "derived/osm_telecom_points.json").read_text())
    settlements = json.loads(
        (REFERENCE / "derived/osm_settlements_services.json").read_text()
    )
    boundary_path = ROOT / "data/stage4/phase2/work/tunisia-processing-boundary.geojson"
    contract = json.loads(
        (ROOT / "analysis/reference/tunisia_road_semantic_sources.json").read_text()
    )
    if sha256(boundary_path) != contract["boundary"]["sha256"]:
        raise RuntimeError("Frozen processing boundary checksum mismatch")
    boundary = unary_union(
        [
            shape(f["geometry"])
            for f in json.loads(boundary_path.read_text())["features"]
        ]
    )
    rng = np.random.default_rng(SEED)
    # Statistical dots supply inhabited geography, not population weights copied from source cells.
    xy = projected(dot_coords)
    bins = np.floor(xy / 150).astype(int)
    _, indices = np.unique(bins, axis=0, return_index=True)
    base = xy[np.sort(indices)]
    extra = projected([[s["longitude"], s["latitude"]] for s in settlements + osm])
    candidates = np.vstack([base, extra])
    # Jitter makes the synthetic locations distinct from all reference coordinates.
    candidates += rng.uniform(-90, 90, size=candidates.shape)
    coords = np.column_stack(INVERSE.transform(candidates[:, 0], candidates[:, 1]))
    provenance = {
        "population_publication": pub,
        "boundary_sha256": sha256(boundary_path),
    }
    smod = sample_raster("stage4-ghsl-smod-2025-v2", coords, provenance)
    built = sample_raster("stage4-ghsl-builts-2025-v1", coords, provenance)
    land = sample_raster("stage4-esa-worldcover-2021-v1", coords, provenance)
    sample_raster("stage4-ghsl-pop-2025-v1", coords, provenance)
    sample_raster("stage4-copdem-glo30-v1", coords, provenance)
    admin_geoms = [shape(a["geometry"]) for a in admin]
    tree = STRtree(admin_geoms)
    pairs = tree.query(points(coords), predicate="covered_by")
    admin_index = np.full(len(coords), -1, dtype=int)
    # Stable code ordering resolves boundary coincidences without a geographic fallback.
    for p, a in zip(*pairs, strict=True):
        if admin_index[p] < 0 or a < admin_index[p]:
            admin_index[p] = a
    valid = (
        covers(boundary, points(coords))
        & (admin_index >= 0)
        & np.isfinite(smod)
        & np.isfinite(built)
        & np.isfinite(land)
        & (land != 80)
        & (smod != 10)
    )
    coords, candidates, smod, built, admin_index = [
        a[valid] for a in (coords, candidates, smod, built, admin_index)
    ]
    classes = np.select(
        [smod == 30, np.isin(smod, [23, 22]), smod == 21, smod == 13],
        [0, 1, 2, 3],
        default=4,
    )
    pop_tree = cKDTree(xy)
    density = (
        pop_tree.query_ball_point(candidates, 1000, return_length=True)
        * pub["base_unit"]
    )
    osm_xy = projected([[s["longitude"], s["latitude"]] for s in osm])
    if len(osm):
        osm_dist, osm_nearest = cKDTree(osm_xy).query(candidates)
        osm_quality = np.array([p["confidence"] for p in osm])[osm_nearest]
    else:
        osm_dist = np.full(len(coords), np.inf)
        osm_quality = np.zeros(len(coords))
    service_dist = cKDTree(
        projected([[s["longitude"], s["latitude"]] for s in settlements])
    ).query(candidates)[0]
    road_dist = cKDTree(projected(road_coords)).query(candidates)[0]
    components = np.column_stack(
        [
            normalize(np.log1p(density)),
            osm_quality * np.exp(-osm_dist / 1500),
            1 - classes / 4,
            normalize(built),
            np.exp(-road_dist / 1000),
            np.exp(-service_dist / 2000),
        ]
    )
    # Sparse candidates need affirmative habitation/service evidence.
    eligible = (
        (density >= 200)
        | (service_dist < 1000)
        | ((osm_dist < 1000) & (density >= 100))
    )
    np.savez_compressed(
        REFERENCE / "derived/generator_inputs.npz",
        coords=coords[eligible],
        xy=candidates[eligible],
        classes=classes[eligible],
        admin_index=admin_index[eligible],
        components=components[eligible],
        osm_dist=osm_dist[eligible],
        density=density[eligible],
        dot_xy=xy,
        dot_coords=dot_coords,
    )
    provenance.update(
        {
            "candidate_count": int(sum(eligible)),
            "rejected_candidates": int(len(valid) - sum(valid)),
            "osm_telecom_sha256": sha256(REFERENCE / "derived/osm_telecom_points.json"),
            "osm_settlements_sha256": sha256(
                REFERENCE / "derived/osm_settlements_services.json"
            ),
            "road_distance_method": "Nearest physical-segment representative; approximate accessibility only",
            "components": dict(
                zip(
                    [
                        "population_log_density",
                        "public_infrastructure",
                        "smod",
                        "built",
                        "roads",
                        "settlement_service",
                    ],
                    [stats(components[eligible, i]) for i in range(6)],
                    strict=True,
                )
            ),
        }
    )
    write_json(REFERENCE / "derived/generator_inputs_manifest.json", provenance)
    print("Prepared candidates:", sum(eligible), flush=True)


def population_mask(dot_xy, site_xy, ranges):
    tree = cKDTree(dot_xy)
    mask = np.zeros(len(dot_xy), dtype=bool)
    for xy, radius in zip(site_xy, ranges, strict=True):
        mask[tree.query_ball_point(xy, float(radius))] = True
    return mask


def generate(weights=(0.35, 0.15, 0.1, 0.15, 0.1, 0.15), range_fraction=0.55):
    data = np.load(REFERENCE / "derived/generator_inputs.npz")
    xy, classes = data["xy"], data["classes"]
    rng = np.random.default_rng(SEED)
    score = data["components"] @ np.asarray(weights)
    # One candidate per ~150m inhabited bin prevents resolution alone setting allocations.
    score *= np.sqrt(np.maximum(data["density"], 100) / 100)
    ranks = np.argsort(
        -np.log(rng.uniform(1e-12, 1, len(xy))) / np.maximum(score, 1e-9), kind="stable"
    )
    tree = cKDTree(xy)
    excluded = np.zeros(len(xy), bool)
    chosen = []
    reasons = []
    for idx in ranks:
        if excluded[idx]:
            continue
        chosen.append(int(idx))
        reasons.append(
            "PUBLIC_EVIDENCE" if data["components"][idx, 1] > 0.5 else "GIS_DEMAND"
        )
        excluded[tree.query_ball_point(xy[idx], float(SPACING[classes[idx]]))] = True
        if len(chosen) == int(TARGET * 0.9):
            break
    if len(chosen) != int(TARGET * 0.9):
        raise RuntimeError("Insufficient spaced candidates")
    # Protect dispersed inhabited gaps using union semantics, without city quotas.
    initial_ranges = (
        BANDS[classes[chosen], 0]
        + range_fraction * np.diff(BANDS[classes[chosen]], axis=1).ravel()
    )
    covered = population_mask(data["dot_xy"], xy[chosen], initial_ranges)
    dot_tree = cKDTree(data["dot_xy"])
    while len(chosen) < TARGET:
        uncovered = np.where(~covered)[0]
        if not len(uncovered):
            idx = next(int(i) for i in ranks if not excluded[i])
        else:
            # Candidate neighborhoods around every remaining uncovered statistical dot.
            _, near = tree.query(data["dot_xy"][uncovered])
            candidates = np.unique(near[~excluded[near]])
            if not len(candidates):
                candidates = np.array([i for i in ranks if not excluded[i]][:2000])
            un_tree = cKDTree(data["dot_xy"][uncovered])
            radii = (
                BANDS[classes[candidates], 0]
                + range_fraction * np.diff(BANDS[classes[candidates]], axis=1).ravel()
            )
            gain = un_tree.query_ball_point(xy[candidates], radii, return_length=True)
            utility = gain * (0.8 + 0.2 * data["components"][candidates, 5])
            idx = int(candidates[np.argmax(utility)])
        chosen.append(idx)
        reasons.append("RURAL_SERVICE" if classes[idx] >= 3 else "COVERAGE_INFILL")
        excluded[tree.query_ball_point(xy[idx], float(SPACING[classes[idx]]))] = True
        radius = BANDS[classes[idx], 0] + range_fraction * (
            BANDS[classes[idx], 1] - BANDS[classes[idx], 0]
        )
        covered[dot_tree.query_ball_point(xy[idx], float(radius))] = True
    chosen = np.array(chosen)
    nearest = cKDTree(xy[chosen]).query(xy[chosen], k=2)[0][:, 1]
    lo, hi = BANDS[classes[chosen]].T
    variation = rng.uniform(-0.075, 0.075, TARGET)
    spacing_term = np.clip(nearest / np.maximum(lo, 1) - 1, -1, 1) * 0.10
    fraction = np.clip(range_fraction + variation + spacing_term, 0, 1)
    ranges = np.round(lo + (hi - lo) * fraction, 1)
    mask = population_mask(data["dot_xy"], xy[chosen], ranges)
    return data, chosen, reasons, ranges, nearest, mask


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--prepare", action="store_true")
    args = parser.parse_args()
    if args.prepare:
        prepare()
    # Range is determined deterministically from morphology bands and local spacing.
    # Coverage is calculated once as an output metric; parameters are never target-fitted.
    data, chosen, reasons, ranges, nearest, mask = generate(
        range_fraction=DETERMINISTIC_RANGE_FRACTION
    )
    coverage = float(mask.mean() * 100)
    print(
        f"Deterministic generation: fraction={DETERMINISTIC_RANGE_FRACTION}, "
        f"resulting_coverage={coverage:.2f}%",
        flush=True,
    )
    admin = json.loads((REFERENCE / "derived/delegations.json").read_text())
    provenance = json.loads(
        (REFERENCE / "derived/generator_inputs_manifest.json").read_text()
    )
    revision = REVISION + "-" + sha256(__file__)[:12]
    sites = []
    for i, (idx, reason, radius) in enumerate(
        zip(chosen, reasons, ranges, strict=True), 1
    ):
        a = admin[int(data["admin_index"][idx])]
        sites.append(
            {
                "site_id": f"TN-MOCK-{i:06d}",
                "site_name": f"Site synthétique {i:06d}",
                "latitude": round(float(data["coords"][idx, 1]), 7),
                "longitude": round(float(data["coords"][idx, 0]), 7),
                "coverage_range_m": float(radius),
                "urban_class": CLASSES[int(data["classes"][idx])],
                "generation_reason": reason,
                "evidence_score": round(
                    float(
                        data["components"][idx]
                        @ np.array([0.35, 0.15, 0.1, 0.15, 0.1, 0.15])
                    ),
                    6,
                ),
                "governorate_code": a["parent"],
                "governorate_name": a["governorate_name"],
                "delegation_code": a["code"],
                "delegation_name": a["name"],
                "dataset_revision": revision,
                "generator_revision": revision,
                "range_model_revision": RANGE_REVISION,
                "source_type": SOURCE_TYPE,
                "is_synthetic": True,
            }
        )
    out = ROOT / "data/mock/current_network"
    with (out / "tunisia_sites_v2.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(sites[0]))
        writer.writeheader()
        writer.writerows(sites)
    write_json(
        out / "tunisia_sites_v2.geojson",
        {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "id": s["site_id"],
                    "geometry": {
                        "type": "Point",
                        "coordinates": [s["longitude"], s["latitude"]],
                    },
                    "properties": s,
                }
                for s in sites
            ],
        },
    )
    np.savez_compressed(
        REFERENCE / "derived/generated_state.npz",
        chosen=chosen,
        ranges=ranges,
        covered=mask,
    )
    pub = provenance["population_publication"]
    manifest = {
        "status": "GENERATED_PENDING_INDEPENDENT_VALIDATION",
        "seed": SEED,
        "generator_revision": revision,
        "range_model_revision": RANGE_REVISION,
        "target_sites": TARGET,
        "actual_sites": len(sites),
        "input_evidence": provenance,
        "weights": [0.35, 0.15, 0.1, 0.15, 0.1, 0.15],
        "range_fraction": DETERMINISTIC_RANGE_FRACTION,
        "range_model_rationale": "Fixed morphology band center-offset (0.55) with local inter-site spacing modulation; evaluated without target fitting",
        "range_m": stats(ranges),
        "nearest_neighbor_m": stats(nearest),
        "evidence_score": stats([s["evidence_score"] for s in sites]),
        "counts": {
            key: dict(collections.Counter(s[key] for s in sites))
            for key in [
                "governorate_name",
                "delegation_name",
                "urban_class",
                "generation_reason",
            ]
        },
        "unique_population": {
            "base_unit": pub["base_unit"],
            "covered": int(mask.sum()) * pub["base_unit"],
            "uncovered": int((~mask).sum()) * pub["base_unit"],
            "percent": float(mask.mean() * 100),
            "method": "Unique statistical dots within at least one projected meter footprint, times governed base_unit; never sum site populations",
        },
        "inventory_sha256": sha256(out / "tunisia_sites_v2.csv"),
        "osm_distance_m_public_evidence": stats(
            data["osm_dist"][chosen][np.array(reasons) == "PUBLIC_EVIDENCE"]
        ),
        "fao_overlap": None,
        "tt_4g_overlap": None,
        "visual_qa": "PENDING",
        "tests": "PENDING",
    }
    write_json(ANALYSIS / "national_site_generation_manifest.json", manifest)
    print(
        json.dumps(
            {
                k: manifest[k]
                for k in [
                    "actual_sites",
                    "range_m",
                    "nearest_neighbor_m",
                    "unique_population",
                    "counts",
                ]
            },
            ensure_ascii=False,
        ),
        flush=True,
    )


if __name__ == "__main__":
    main()
