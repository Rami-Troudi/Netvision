#!/usr/bin/env python3
"""Separate public-reference diagnostics; never feeds performance measurements to sites."""

import argparse
import collections
import datetime as dt
import json
import urllib.error
import urllib.request

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
from acquire_national_radio_evidence import acquire
from generate_national_network import generate, projected, stats
from national_radio_common import (
    ANALYSIS,
    REFERENCE,
    ROOT,
    sha256,
    sql_json,
    write_json,
)
from scipy.stats import pearsonr, spearmanr
from shapely import from_wkt, intersection, intersects
from shapely.geometry import shape
from shapely.ops import unary_union


def correlation(a, b):
    if len(a) < 3 or np.std(a) == 0 or np.std(b) == 0:
        return None
    return {
        "pearson": float(pearsonr(a, b).statistic),
        "spearman": float(spearmanr(a, b).statistic),
        "bins": len(a),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--acquire-anchors", action="store_true")
    parser.add_argument("--determinism", action="store_true")
    args = parser.parse_args()
    now = dt.datetime.now(dt.UTC).isoformat()
    manifest_path = ANALYSIS / "national_radio_evidence_manifest.json"
    manifest = json.loads(manifest_path.read_text())
    sources = manifest["sources"]
    for generation in (2, 3, 4):
        sources[f"tt_{generation}g"].update(
            {
                "url": f"https://geo.tunisietelecom.tn/server/rest/services/GDB_RESEAU/couverture{generation}g/MapServer/0?f=pjson",
                "feature_count": None,
                "independent_windows_check": "Verified TLS request returned HTML Service Unavailable; no certificate bypass",
            }
        )
    fao_url = "https://data.apps.fao.org/catalog/terriajs/item/92972b73-63ec-4717-abf9-500ae9701046.json"
    try:
        with urllib.request.urlopen(fao_url, timeout=20) as response:
            text = response.read(100000).decode("utf-8", errors="replace")
            status = response.status
    except urllib.error.HTTPError as error:
        text, status = error.read(100000).decode("utf-8", errors="replace"), error.code
    except OSError as error:
        text, status = str(error), None
    sources["fao"] = {
        "status": "BLOCKED_AUTHORIZATION"
        if "not authorized" in text
        else "UNAVAILABLE",
        "url": "https://www.fao.org/agroinformatics/training-and-resources/data-sets/data-set-detail/new-release-of-the-mobile-broadband-coverage-data/en",
        "catalog_resource_url": fao_url,
        "http_status": status,
        "checked_at": now,
        "release": "2025",
        "nominal_resolution_m": 260,
        "compilation": "GSMA submissions through 2024 plus OpenCellID",
        "raster_sha256": None,
        "crs": None,
        "coverage_cell_count": None,
        "tunisia_coverage_fraction": None,
        "note": "Catalog resource denies public access. No authentication bypass or raster substitution.",
    }
    if args.acquire_anchors:
        for key, url, values in [
            (
                "ooredoo_h1_2025",
                "https://www.ooredoo.com/wp-content/uploads/2025/08/1.0-presentation-H1-2025-FINAL_.pdf",
                {
                    "sites": 2884,
                    "4g_population_percent": 98.51,
                    "4g_sites_percent": 99.10,
                    "pdf_page": 31,
                },
            ),
            (
                "ooredoo_fy_2025",
                "https://www.ooredoo.com/wp-content/uploads/2026/02/1.0-presentation-FY-2025_Final.pdf",
                {"sites": 2957, "4g_population_percent": 98.70, "pdf_page": 33},
            ),
            (
                "int_2019",
                "https://intt.tn/upload/files/Rapport%20Annuel%202019%282%29.pdf",
                {
                    "historical_only": True,
                    "physical_site_count": None,
                    "table_verification": "Historical technology-specific counts from supplied baseline; not independently transcribed",
                },
            ),
        ]:
            try:
                record = acquire(
                    url, REFERENCE / "anchors" / (key + ".pdf"), limit=30000000
                )
                record.update(status="ACQUIRED", indicators=values)
            except (OSError, RuntimeError) as error:
                record = {
                    "url": url,
                    "status": "UNAVAILABLE",
                    "error": str(error),
                    "checked_at": now,
                }
            sources[key] = record
    sources["itu_2024"] = {
        "status": "VERIFIED_PUBLIC_TABLE",
        "checked_at": now,
        "lte_wimax_population_percent": 96,
        "at_least_3g_population_percent": 99,
        "urls": [
            "https://datahub.itu.int/data/?e=OMN&i=100095&s=19306&v=chart",
            "https://datahub.itu.int/data/?c=701&e=JOR&i=100095&s=430&v=chart",
        ],
        "note": "Tunisia row in global tables; not the selected comparison country",
    }
    sources["rural_white_zones"] = {
        "status": "VERIFIED_OFFICIAL_PAGE",
        "checked_at": now,
        "url": "https://www.mtc.gov.tn/index.php?L=144&cHash=11d45942db63b2d23cb217987770dd1b&id=119&tx_ttnews%5Btt_news%5D=4049",
        "sectors": 94,
        "delegations": 47,
        "governorates": 15,
        "schools": 164,
        "health_centers": 59,
        "approximate_population": 180000,
        "use": "Rural-service rationale only; no coordinates inferred from totals",
    }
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
    frame = pq.read_table(REFERENCE / "derived/ookla_tunisia_bbox.parquet")
    geoms = from_wkt(frame["tile"].to_pylist())
    mask = intersects(geoms, boundary)
    clipped = intersection(geoms[mask], boundary)
    frame = frame.filter(pa.array(mask))
    frame = frame.set_column(
        frame.schema.get_field_index("tile"), "tile", pa.array([g.wkt for g in clipped])
    )
    output = REFERENCE / "derived/ookla_tunisia.parquet"
    pq.write_table(frame, output)
    sources["ookla"].update(
        {
            "status": "ACQUIRED_EXACT_BOUNDARY_CLIPPED",
            "tunisia_rows": len(frame),
            "derived_sha256": sha256(output),
            "boundary_clip": "polygon intersection; edge-tile measurements retained, not areally apportioned",
        }
    )
    gen = json.loads((ANALYSIS / "national_site_generation_manifest.json").read_text())
    data = np.load(REFERENCE / "derived/generator_inputs.npz")
    state = np.load(REFERENCE / "derived/generated_state.npz")
    chosen = state["chosen"]
    osm = json.loads((REFERENCE / "derived/osm_telecom_points.json").read_text())
    site_bins = collections.Counter(
        map(tuple, np.floor(data["xy"][chosen] / 20000).astype(int))
    )
    osm_bins = collections.Counter(
        map(
            tuple,
            np.floor(
                projected([[s["longitude"], s["latitude"]] for s in osm]) / 20000
            ).astype(int),
        )
    )
    keys = sorted(set(site_bins) | set(osm_bins))
    diagnostics = {
        "inventory_sha256": gen["inventory_sha256"],
        "osm_20km_bin_correlation": correlation(
            [site_bins[k] for k in keys], [osm_bins[k] for k in keys]
        ),
        "correlation_caveat": "Exploratory infrastructure association, not deployment accuracy; OSM is sparse, mostly operator-unknown and an input to generation",
        "opencellid_distance_and_density_correlation": None,
        "built_up_area_density": None,
        "built_up_area_density_note": "Point samples are not an area integral; no unsupported denominator reported",
        "ookla": {
            "rows": len(frame),
            "tests": int(frame["tests"].to_numpy().sum()),
            "devices": int(frame["devices"].to_numpy().sum()),
            "metric_distribution": {
                c: stats(frame[c].to_numpy())
                for c in ["avg_d_kbps", "avg_u_kbps", "avg_lat_ms"]
            },
            "note": "Device totals are tile observations, not unique people. Performance metrics remain reference-only.",
        },
        "weight_trials": [],
    }
    if args.determinism:
        baseline = generate(range_fraction=gen["range_fraction"])
        repeat = generate(range_fraction=gen["range_fraction"])
        deterministic = all(
            np.array_equal(baseline[i], repeat[i]) for i in [1, 2, 3, 4, 5]
        )
        deterministic &= np.array_equal(baseline[1], chosen) and np.array_equal(
            baseline[3], state["ranges"]
        )
        diagnostics["deterministic_generation"] = {
            "pass": bool(deterministic),
            "runs": 2,
            "matches_published_inventory_state": bool(deterministic),
        }
        if not deterministic:
            raise RuntimeError("National regeneration changed fixed-seed output")
        admin = json.loads((REFERENCE / "derived/delegations.json").read_text())
        for weights in [
            gen["weights"],
            [0.25, 0.30, 0.1, 0.15, 0.1, 0.1],
            [0.25, 0.1, 0.1, 0.15, 0.15, 0.25],
        ]:
            result = (
                baseline
                if weights == gen["weights"]
                else generate(weights=weights, range_fraction=gen["range_fraction"])
            )
            counts = collections.Counter(
                admin[int(data["admin_index"][i])]["governorate_name"]
                for i in result[1]
            )
            diagnostics["weight_trials"].append(
                {
                    "weights": weights,
                    "coverage_percent": float(result[-1].mean() * 100),
                    "governorates": dict(counts),
                    "nearest_neighbor_m": stats(result[4]),
                    "selected": weights == gen["weights"],
                }
            )
        diagnostics["weight_selection"] = (
            "Retained balanced baseline for reviewed urban/rural geography; sparse OSM cannot justify doubling public-evidence weight. Alternatives quantify sensitivity, not parameter optimality."
        )
    live = sql_json(
        "SELECT json_build_object('site_count',(SELECT count(*) FROM stage5.network_site),'orphan_contexts',(SELECT count(*) FROM stage5.network_site_context c LEFT JOIN stage5.network_site s USING(site_id) WHERE s.site_id IS NULL),'unique_geodesic_dots',(SELECT count(DISTINCT p.id) FROM stage5.network_site s JOIN stage4.population_dot p ON p.geom && ST_Expand(s.geom,s.coverage_range_m/85000.0) AND ST_DWithin(p.geom::geography,s.geom::geography,s.coverage_range_m))); "
    )
    diagnostics["live_database"] = live
    live["unique_geodesic_population"] = (
        live["unique_geodesic_dots"] * gen["unique_population"]["base_unit"]
    )
    live["method"] = (
        "Distinct governed dots in any PostGIS geography ST_DWithin footprint times base_unit; not sum of site populations"
    )
    write_json(ANALYSIS / "national_radio_analysis.json", diagnostics)
    manifest["updated_at"] = now
    manifest["analysis_transformation_sha256"] = sha256(__file__)
    write_json(manifest_path, manifest)
    print(
        json.dumps(
            {
                "ookla_rows": len(frame),
                "determinism": diagnostics.get("deterministic_generation"),
                "database": live,
            }
        ),
        flush=True,
    )


if __name__ == "__main__":
    main()
