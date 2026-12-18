#!/usr/bin/env python3
"""OpenCellID evidence acquisition and deterministic clustering for Tunisia (MCC 605).

Applies per-MNC grouping, diameter-bounded metric clustering (preventing single-linkage chaining),
and distinct cross-operator proximity analysis. Never labels clusters as 'confirmed towers'.
Fails gracefully in the absence of API credentials.
"""

import csv
import gzip
import hashlib
import json
import os
import urllib.error
import urllib.request
from collections import defaultdict
from pathlib import Path
from typing import Any, TextIO

import numpy as np
from pyproj import Transformer
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parent.parent
ANALYSIS_DIR = ROOT / "analysis/phase5"
DATA_DIR = ROOT / "data/reference/radio"
RAW_DIR = DATA_DIR / "raw"
DERIVED_DIR = DATA_DIR / "derived"

MCC_TUNISIA = 605
LON_MIN, LON_MAX = 7.0, 12.0
LAT_MIN, LAT_MAX = 30.0, 38.0

CLUSTER_DISTANCE_THRESHOLD_M = 50.0
MAX_CLUSTER_DIAMETER_M = 50.0
COLOCATION_DISTANCE_THRESHOLD_M = 50.0

FORWARD_UTM32 = Transformer.from_crs("EPSG:4326", "EPSG:32632", always_xy=True)
INVERSE_UTM32 = Transformer.from_crs("EPSG:32632", "EPSG:4326", always_xy=True)


def get_token() -> str | None:
    token = os.environ.get("OPENCELLID_TOKEN") or os.environ.get("OPENCELLID_API_KEY")
    if token and token.strip():
        return token.strip()
    return None


def download_opencellid_mcc(token: str, target_path: Path) -> str:
    url = f"https://opencellid.org/ocid/downloads?token={token}&type=mcc&file={MCC_TUNISIA}.csv.gz"
    target_path.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "SmartCapEx-Tunisia-Pipeline/1.0"},
    )
    with urllib.request.urlopen(req, timeout=30) as response, target_path.open("wb") as out_file:
        chunk = response.read(65536)
        hasher = hashlib.sha256()
        while chunk:
            hasher.update(chunk)
            out_file.write(chunk)
            chunk = response.read(65536)
    return hasher.hexdigest()


def parse_and_filter_records(
    stream: TextIO, target_mcc: int = MCC_TUNISIA
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    reader = csv.DictReader(stream)
    valid_records: list[dict[str, Any]] = []

    rows_total = 0
    rows_target_mcc = 0
    rows_filtered_other_mcc = 0
    rows_malformed = 0
    rows_invalid_coordinates = 0
    rows_valid_target = 0
    rows_invalid_target = 0
    rows_by_mnc: dict[str, int] = {}
    rows_by_rat: dict[str, int] = {}

    for row in reader:
        rows_total += 1
        mcc_str = row.get("mcc") or row.get("MCC")
        try:
            mcc = int(mcc_str) if mcc_str is not None else -1
        except ValueError:
            rows_malformed += 1
            continue

        if mcc != target_mcc:
            rows_filtered_other_mcc += 1
            continue
        rows_target_mcc += 1

        radio = (row.get("radio") or row.get("Radio") or "UNKNOWN").upper()
        rows_by_rat[radio] = rows_by_rat.get(radio, 0) + 1

        mnc_str = str(row.get("net") or row.get("mnc") or row.get("MNC") or "UNKNOWN")
        rows_by_mnc[mnc_str] = rows_by_mnc.get(mnc_str, 0) + 1

        lon_str = row.get("lon") or row.get("longitude") or row.get("Longitude")
        lat_str = row.get("lat") or row.get("latitude") or row.get("Latitude")

        try:
            lon = float(lon_str) if lon_str is not None else float("nan")
            lat = float(lat_str) if lat_str is not None else float("nan")
        except ValueError:
            rows_malformed += 1
            rows_invalid_target += 1
            continue

        if not (np.isfinite(lon) and np.isfinite(lat)):
            rows_invalid_coordinates += 1
            rows_invalid_target += 1
            continue

        if not (LON_MIN <= lon <= LON_MAX and LAT_MIN <= lat <= LAT_MAX):
            rows_invalid_coordinates += 1
            rows_invalid_target += 1
            continue

        rows_valid_target += 1
        valid_records.append({
            "radio": radio,
            "mcc": mcc,
            "mnc": mnc_str,
            "cell": row.get("cell") or row.get("cellid") or "",
            "area": row.get("area") or row.get("lac") or row.get("tac") or "",
            "lon": lon,
            "lat": lat,
            "range": float(row.get("range", 0) or 0),
            "samples": int(row.get("samples", 0) or 0),
        })

    stats = {
        # Canonical counters (Part B1)
        "rows_total": rows_total,
        "rows_target_mcc": rows_target_mcc,
        "rows_filtered_other_mcc": rows_filtered_other_mcc,
        "rows_malformed": rows_malformed,
        "rows_invalid_coordinates": rows_invalid_coordinates,
        "rows_valid_target": rows_valid_target,
        "rows_invalid_target": rows_invalid_target,
        "rows_by_mnc": rows_by_mnc,
        "rows_by_rat": rows_by_rat,
        # Backward compatibility aliases (documented for legacy consumers only)
        "rows_mcc605": rows_target_mcc,
        "valid_rows": rows_valid_target,
        "invalid_rows": rows_filtered_other_mcc + rows_malformed + rows_invalid_coordinates,
    }
    return valid_records, stats


def cluster_operator_sites(
    records: list[dict[str, Any]],
    distance_threshold_m: float = CLUSTER_DISTANCE_THRESHOLD_M,
    max_cluster_diameter_m: float = MAX_CLUSTER_DIAMETER_M,
    colocation_threshold_m: float = COLOCATION_DISTANCE_THRESHOLD_M,
) -> tuple[list[dict[str, Any]], int]:
    """Deterministic per-MNC clustering of logical cell observations into probable operator-site clusters.

    Enforces maximum cluster diameter to prevent single-linkage chaining,
    and analyzes cross-operator colocation without merging distinct MNCs.
    """
    if not records:
        return [], 0

    # Step 1: Group observations by MNC
    by_mnc: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in records:
        by_mnc[str(r["mnc"])].append(r)

    all_clusters: list[dict[str, Any]] = []

    # Step 2: Deterministic diameter-bounded radius clustering within each MNC
    for mnc in sorted(by_mnc.keys()):
        mnc_records = by_mnc[mnc]
        # Sort records deterministically by lat, lon, cell, radio
        mnc_records.sort(
            key=lambda r: (
                round(float(r["lat"]), 7),
                round(float(r["lon"]), 7),
                str(r.get("cell", "")),
                str(r.get("radio", "")),
            )
        )

        coords = np.array([[r["lon"], r["lat"]] for r in mnc_records], dtype=float)
        utm_x, utm_y = FORWARD_UTM32.transform(coords[:, 0], coords[:, 1])
        xy = np.column_stack([utm_x, utm_y])
        n_pts = len(mnc_records)

        unassigned = list(range(n_pts))
        mnc_clusters: list[dict[str, Any]] = []

        while unassigned:
            # Seed cluster with the first unassigned point
            seed_idx = unassigned.pop(0)
            cluster_members = [seed_idx]
            cluster_pts = [xy[seed_idx]]

            # Find candidates within distance_threshold_m of any existing cluster member
            # while strictly enforcing pairwise distance <= max_cluster_diameter_m
            candidates_to_check = list(unassigned)
            for cand_idx in candidates_to_check:
                cand_pt = xy[cand_idx]
                # Check maximum distance to all current members in the cluster
                distances = [float(np.hypot(cand_pt[0] - m[0], cand_pt[1] - m[1])) for m in cluster_pts]
                if distances and min(distances) <= distance_threshold_m and max(distances) <= max_cluster_diameter_m:
                    cluster_members.append(cand_idx)
                    cluster_pts.append(cand_pt)
                    unassigned.remove(cand_idx)

            # Compute cluster centroid, diameter, and statistics
            pts_arr = np.array(cluster_pts)
            cx = float(pts_arr[:, 0].mean())
            cy = float(pts_arr[:, 1].mean())
            c_lon, c_lat = INVERSE_UTM32.transform(cx, cy)

            member_records = [mnc_records[idx] for idx in cluster_members]
            rats = sorted({r["radio"] for r in member_records})
            sample_count = sum(r["samples"] for r in member_records)

            # Member distances and cluster diameter
            dists_to_centroid = [float(np.hypot(p[0] - cx, p[1] - cy)) for p in cluster_pts]
            max_member_dist = max(dists_to_centroid) if dists_to_centroid else 0.0

            if len(cluster_pts) > 1:
                pairwise = [
                    float(np.hypot(cluster_pts[a][0] - cluster_pts[b][0], cluster_pts[a][1] - cluster_pts[b][1]))
                    for a in range(len(cluster_pts))
                    for b in range(a + 1, len(cluster_pts))
                ]
                cluster_diameter = max(pairwise)
            else:
                cluster_diameter = 0.0

            mnc_clusters.append({
                "mnc": mnc,
                "rats": rats,
                "cell_count": len(member_records),
                "longitude": round(float(c_lon), 7),
                "latitude": round(float(c_lat), 7),
                "centroid": {
                    "longitude": round(float(c_lon), 7),
                    "latitude": round(float(c_lat), 7),
                },
                "centroid_utm": (cx, cy),
                "max_member_distance_m": round(max_member_dist, 2),
                "cluster_diameter_m": round(cluster_diameter, 2),
                "sample_count": sample_count,
                "source": "OPENCELLID",
                "nature": "PROBABLE_OPERATOR_SITE_CLUSTER",
                "cluster_nature": "PROBABLE_OPERATOR_SITE_CLUSTER",
                "mncs": [mnc],
            })

        # Assign deterministic per-MNC cluster IDs
        for c_idx, c in enumerate(mnc_clusters, 1):
            c["cluster_id"] = f"OCID-OP-{mnc}-{c_idx:05d}"
            all_clusters.append(c)

    # Step 3: Cross-operator proximity analysis (possible co-location)
    if len(all_clusters) > 1:
        centroids_xy = np.array([c["centroid_utm"] for c in all_clusters])
        tree = cKDTree(centroids_xy)
        pairs = tree.query_pairs(r=colocation_threshold_m, output_type="ndarray")

        for c in all_clusters:
            c["possible_co_location"] = False
            c["possible_colocation_with"] = []

        if len(pairs) > 0:
            for idx_a, idx_b in pairs:
                ca = all_clusters[idx_a]
                cb = all_clusters[idx_b]
                # Only flag cross-operator colocation if MNCs differ
                if ca["mnc"] != cb["mnc"]:
                    dist_m = float(np.hypot(
                        ca["centroid_utm"][0] - cb["centroid_utm"][0],
                        ca["centroid_utm"][1] - cb["centroid_utm"][1],
                    ))
                    ca["possible_co_location"] = True
                    ca["possible_colocation_with"].append({
                        "cluster_id": cb["cluster_id"],
                        "mnc": cb["mnc"],
                        "distance_m": round(dist_m, 1),
                    })
                    cb["possible_co_location"] = True
                    cb["possible_colocation_with"].append({
                        "cluster_id": ca["cluster_id"],
                        "mnc": ca["mnc"],
                        "distance_m": round(dist_m, 1),
                    })
    else:
        for c in all_clusters:
            c["possible_co_location"] = False
            c["possible_colocation_with"] = []

    # Clean up internal temporary key
    for c in all_clusters:
        c.pop("centroid_utm", None)

    # Sort all clusters deterministically by cluster_id
    all_clusters.sort(key=lambda c: c["cluster_id"])
    return all_clusters, len(all_clusters)


def cluster_infrastructure(
    records: list[dict[str, Any]],
    distance_threshold_m: float = CLUSTER_DISTANCE_THRESHOLD_M,
) -> tuple[list[dict[str, Any]], int]:
    """Compatibility alias for cluster_operator_sites."""
    return cluster_operator_sites(records, distance_threshold_m=distance_threshold_m)


def run_opencellid_pipeline(
    raw_path: Path | None = None,
    output_summary_path: Path | None = None,
) -> dict[str, Any]:
    """Execute OpenCellID acquisition and analysis or record BLOCKED_NO_TOKEN gracefully."""
    summary_path = output_summary_path or (ANALYSIS_DIR / "opencellid_summary.json")
    summary_path.parent.mkdir(parents=True, exist_ok=True)
    file_sha256 = None

    token = get_token()

    target_path = raw_path or (RAW_DIR / f"opencellid_{MCC_TUNISIA}.csv.gz")

    if not target_path.exists():
        if not token:
            summary = {
                "status": "BLOCKED_NO_TOKEN",
                "rows_total": None,
                "rows_target_mcc": None,
                "rows_filtered_other_mcc": None,
                "rows_malformed": None,
                "rows_invalid_coordinates": None,
                "rows_valid_target": None,
                "rows_invalid_target": None,
                "rows_mcc605": None,
                "rows_by_mnc": None,
                "rows_by_rat": None,
                "valid_rows": None,
                "invalid_rows": None,
                "cluster_count": None,
                "cluster_method": "DETERMINISTIC_PER_MNC_DIAMETER_BOUNDED_RADIUS_CLUSTERING",
                "cluster_parameters": {
                    "distance_threshold_m": CLUSTER_DISTANCE_THRESHOLD_M,
                    "max_cluster_diameter_m": MAX_CLUSTER_DIAMETER_M,
                    "colocation_threshold_m": COLOCATION_DISTANCE_THRESHOLD_M,
                    "projection": "EPSG:32632",
                },
                "source_checksum": None,
                "note": "OpenCellID token not configured in environment (OPENCELLID_TOKEN / OPENCELLID_API_KEY). Pipeline is implemented and verified via unit tests.",
            }
            summary_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n")
            return summary

        try:
            file_sha256 = download_opencellid_mcc(token, target_path)
        except (urllib.error.URLError, OSError) as err:
            summary = {
                "status": "DOWNLOAD_FAILED",
                "error": str(err),
                "rows_total": None,
                "rows_target_mcc": None,
                "rows_filtered_other_mcc": None,
                "rows_malformed": None,
                "rows_invalid_coordinates": None,
                "rows_valid_target": None,
                "rows_invalid_target": None,
                "rows_mcc605": None,
                "rows_by_mnc": None,
                "rows_by_rat": None,
                "valid_rows": None,
                "invalid_rows": None,
                "cluster_count": None,
                "cluster_method": "DETERMINISTIC_PER_MNC_DIAMETER_BOUNDED_RADIUS_CLUSTERING",
                "cluster_parameters": {
                    "distance_threshold_m": CLUSTER_DISTANCE_THRESHOLD_M,
                    "max_cluster_diameter_m": MAX_CLUSTER_DIAMETER_M,
                    "colocation_threshold_m": COLOCATION_DISTANCE_THRESHOLD_M,
                    "projection": "EPSG:32632",
                },
                "source_checksum": None,
            }
            summary_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n")
            return summary
    else:
        file_sha256 = hashlib.sha256(target_path.read_bytes()).hexdigest()

    if target_path.suffix == ".gz":
        with gzip.open(target_path, "rt", encoding="utf-8", errors="replace") as stream:
            records, stats = parse_and_filter_records(stream, MCC_TUNISIA)
    else:
        with open(target_path, "r", encoding="utf-8", errors="replace") as stream:
            records, stats = parse_and_filter_records(stream, MCC_TUNISIA)

    clusters, cluster_count = cluster_operator_sites(
        records,
        distance_threshold_m=CLUSTER_DISTANCE_THRESHOLD_M,
        max_cluster_diameter_m=MAX_CLUSTER_DIAMETER_M,
        colocation_threshold_m=COLOCATION_DISTANCE_THRESHOLD_M,
    )

    DERIVED_DIR.mkdir(parents=True, exist_ok=True)
    clusters_path = DERIVED_DIR / "opencellid_clusters.json"
    clusters_path.write_text(json.dumps(clusters, indent=2, ensure_ascii=False) + "\n")

    summary = {
        "status": "ACQUIRED_AND_CLUSTERED",
        "source_checksum": file_sha256,
        "rows_total": stats["rows_total"],
        "rows_target_mcc": stats["rows_target_mcc"],
        "rows_filtered_other_mcc": stats["rows_filtered_other_mcc"],
        "rows_malformed": stats["rows_malformed"],
        "rows_invalid_coordinates": stats["rows_invalid_coordinates"],
        "rows_valid_target": stats["rows_valid_target"],
        "rows_invalid_target": stats["rows_invalid_target"],
        "rows_mcc605": stats["rows_mcc605"],
        "rows_by_mnc": stats["rows_by_mnc"],
        "rows_by_rat": stats["rows_by_rat"],
        "valid_rows": stats["valid_rows"],
        "invalid_rows": stats["invalid_rows"],
        "cluster_count": cluster_count,
        "cluster_method": "DETERMINISTIC_PER_MNC_DIAMETER_BOUNDED_RADIUS_CLUSTERING",
        "cluster_parameters": {
            "distance_threshold_m": CLUSTER_DISTANCE_THRESHOLD_M,
            "max_cluster_diameter_m": MAX_CLUSTER_DIAMETER_M,
            "colocation_threshold_m": COLOCATION_DISTANCE_THRESHOLD_M,
            "projection": "EPSG:32632",
        },
        "terminology_guarantee": "Clusters are probable operator-site clusters from crowd-sourced logical cell observations, never confirmed towers.",
    }
    summary_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n")
    return summary


if __name__ == "__main__":
    result = run_opencellid_pipeline()
    print(json.dumps(result, indent=2))
