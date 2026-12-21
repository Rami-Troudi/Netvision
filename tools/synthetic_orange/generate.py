"""Generate a seeded synthetic Orange-like radio network for NetVision.

Builds sites on real geography, sectors/bands/cells with the real mix, OMC
engineering defaults, hourly 4G/5G KPIs from a load model joined by a Gaussian
copula, then plants congestion scenarios with a hidden best action.

    python generate.py --targets <private targets.json> --geography geography.csv \
        --profile S --out <dir> [--seed 7]

The output mirrors the Orange bundle layout:
    parquet_data/{4G_FDD,4G_TDD,5G}/month=YYYY-MM/part-NNNN.parquet
    inventory/sites.csv, inventory/cells.csv, config/omc_snapshot.csv
    truth/scenarios.csv, truth/actions.csv   (hidden labels, never read by the simulator)
    manifest.json
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import string
import time
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
from scipy.spatial import cKDTree

from common import (BAND_LAYER, D1, FDD_BANDS, NR_BANDS, TDD_BANDS, QuantileFn, lonlat_to_km,
                    load_targets, nearest_psd, phi, pick, rank_gauss, spearman_to_pearson,
                    tech_family)

ACTIONS = ("downtilt", "power_reduction", "facing_uptilt", "inter_band_lb", "neighbour_offload",
           "add_band", "add_sector", "new_site")
LADDER = {action: rank for rank, action in enumerate(ACTIONS)}

# Hourly demand shape (relative), peak at 22 h with a smaller mid-afternoon bump.
PROFILE_4G = np.array([0.60, 0.44, 0.33, 0.26, 0.23, 0.24, 0.31, 0.43, 0.56, 0.66, 0.73, 0.78,
                       0.83, 0.87, 0.90, 0.88, 0.84, 0.84, 0.87, 0.93, 0.99, 1.04, 1.07, 0.88])
PROFILE_TDD = np.array([0.55, 0.40, 0.30, 0.24, 0.22, 0.24, 0.31, 0.45, 0.60, 0.72, 0.82, 0.90,
                        0.97, 1.03, 1.06, 1.06, 1.03, 0.97, 0.94, 0.95, 0.97, 0.98, 0.96, 0.78])
# Weekday factor Monday..Sunday (weekend highest, about +-5 %).
WEEKDAY = np.array([0.97, 0.96, 0.97, 0.98, 1.00, 1.04, 1.06])


# --------------------------------------------------------------------------- geography

def read_geography(path: Path):
    by_del: dict[str, dict] = {}
    with path.open(encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            entry = by_del.setdefault(row["delegation_code"], {
                "code": row["delegation_code"], "gov": row["governorate_code"],
                "name": row["delegation_name"], "gov_name": row["governorate_name"],
                "pop": float(row["population_2024"]) if row["population_2024"] else None,
                "area": float(row["area_km2"]), "pts": []})
            entry["pts"].append((float(row["lon"]), float(row["lat"])))
    dels = list(by_del.values())
    known = [d["pop"] / d["area"] for d in dels if d["pop"]]
    fallback = float(np.median(known))
    for d in dels:
        if not d["pop"]:
            d["pop"] = fallback * d["area"]
        d["density"] = d["pop"] / d["area"]
        d["pts"] = np.array(d["pts"])
    return dels


def allocate(weights: np.ndarray, total: int) -> np.ndarray:
    raw = weights / weights.sum() * total
    counts = np.floor(raw).astype(int)
    counts[np.argsort(-(raw - counts))[: total - counts.sum()]] += 1
    return counts


def place(dels, n_sites: int, alpha: float, beta: float, cover: float, spacing_km: float, spread_km: float, rng):
    """Soft Poisson-disc: every site keeps at least spacing_km, most keep a bit more."""
    weights = np.array([d["pop"] ** alpha * d["density"] ** beta + cover * d["area"] for d in dels])
    counts = np.maximum(1, allocate(weights, n_sites))
    cell = spacing_km + spread_km
    grid: dict[tuple[int, int], list[np.ndarray]] = defaultdict(list)
    chosen = []
    for index in rng.permutation(len(dels)):
        d = dels[index]
        pts = d["pts"][rng.permutation(len(d["pts"]))]
        km = lonlat_to_km(pts[:, 0], pts[:, 1])
        taken = 0
        for (lon, lat), xy in zip(pts, km):
            if taken >= counts[index]:
                break
            gx, gy = int(xy[0] // cell), int(xy[1] // cell)
            near = [p for dx in (-1, 0, 1) for dy in (-1, 0, 1) for p in grid.get((gx + dx, gy + dy), ())]
            radius = spacing_km + spread_km * rng.random()
            if near and np.min(np.hypot(*(np.array(near) - xy).T)) < radius:
                continue
            grid[(gx, gy)].append(xy)
            chosen.append((lon, lat, index))
            taken += 1
    return chosen


def nn_quantiles(chosen, levels):
    xy = lonlat_to_km(np.array([c[0] for c in chosen]), np.array([c[1] for c in chosen]))
    dist, _ = cKDTree(xy).query(xy, k=2)
    return np.quantile(dist[:, 1], levels), dist[:, 1]


def place_sites(dels, targets, rng):
    geo = targets["geography"]
    levels = geo["nearest_site_km_quantiles"]["_levels"]
    goal = np.array(geo["nearest_site_km_quantiles"]["values"])
    best = None
    grid = [(a, b, c, sp) for a in (0.8, 0.9, 1.0, 1.1) for b in (0.0, 0.2, 0.4) for c in (0.0, 10.0, 50.0, 200.0) for sp in (0.2, 0.3, 0.4, 0.5)]
    for alpha, beta, cover, spread in grid:
        if True:
            trial = place(dels, geo["sites"], alpha, beta, cover, geo["min_spacing_km"], spread, np.random.default_rng(1))
            _, nn = nn_quantiles(trial, levels)
            nn = np.sort(nn)
            score = max(abs(np.searchsorted(nn, v) / len(nn) - lv) for lv, v in zip(levels, goal))
            if best is None or score < best[0]:
                best = (score, alpha, beta, cover, spread)
    _, alpha, beta, cover, spread = best
    chosen = place(dels, geo["sites"], alpha, beta, cover, geo["min_spacing_km"], spread, rng)
    return chosen, {"population_exponent": alpha, "density_exponent": beta, "cover_per_km2": cover, "spacing_spread_km": spread}


# --------------------------------------------------------------------------- network

def prefixes_for(govs: list[str], rng) -> dict[str, str]:
    # Invented region prefixes: Q + two letters, never an Orange pattern.
    letters = [a + b for a in string.ascii_uppercase for b in string.ascii_uppercase]
    picks = rng.choice(len(letters), size=len(govs), replace=False)
    return {gov: "Q" + letters[i] for gov, i in zip(sorted(govs), picks)}


def urban_class(density: float) -> str:
    return "urban" if density >= 2000 else "suburban" if density >= 300 else "rural"


def choose_4g_bands(rng, n_bands: int, topo) -> list[str]:
    mix = topo["cell_mix_4g"]
    tdd = topo["tdd_layers"]
    weights = {"f": mix["f"], "h": mix["h"], "l": mix["l"], "j": mix["j"],
               **{k: mix["tdd"] * v for k, v in tdd.items()}}
    keys = list(weights)
    # Flatten common bands so sampling without replacement keeps the target mix.
    # Per-band correction measured at national scale (sampling without
    # replacement over-picks the rarer layers).
    fix = {"f": 1.6, "h": 1.21, "l": 0.92, "j": 0.32, "g": 0.24, "k": 0.24, "p": 0.24}
    p = (np.array([weights[k] for k in keys]) ** 1.9) * np.array([fix[k] for k in keys])
    bands = list(rng.choice(keys, size=min(n_bands, len(keys)), replace=False, p=p / p.sum()))
    if "j" in bands and "h" not in bands:
        bands[bands.index("j")] = "h"
    return bands


def build_network(dels, chosen, targets, rng):
    topo = targets["topology"]
    omc = targets["omc_defaults"]
    govs = sorted({d["gov"] for d in dels})
    prefix = prefixes_for(govs, rng)
    serial = defaultdict(lambda: 1000)
    sites, cells = [], []
    for lon, lat, d_index in chosen:
        d = dels[d_index]
        serial[d["gov"]] += int(rng.integers(1, 9))
        code = f"{prefix[d['gov']]}_{serial[d['gov']]:04d}"
        cls = urban_class(d["density"])
        status = "En service" if rng.random() < targets["geography"]["in_service_share"] else str(pick(rng, {"En cours": 0.6, "RFI": 0.4}))
        site = {"site_id": code, "lon": lon, "lat": lat, "governorate_code": d["gov"], "governorate": d["gov_name"],
                "delegation_code": d["code"], "delegation": d["name"], "urban_class": cls, "status": status,
                "enodeb": f"{code}_{''.join(rng.choice(list(string.ascii_uppercase), 2))}",
                "gnodeb": f"{code}_{''.join(rng.choice(list(string.ascii_uppercase), 2))}"}
        n_sec = int(pick(rng, topo["sectors_per_4g_site"]))
        n_bands = int(pick(rng, topo["bands_per_4g_site"]))
        bands = choose_4g_bands(rng, n_bands, topo)
        az0 = rng.uniform(0, 360)
        sector_az = [(az0 + s * 360 / n_sec + rng.uniform(-20, 20)) % 360 for s in range(n_sec)]
        has_5g = rng.random() < topo["sites_with_5g_share"]
        site["has_5g"] = has_5g
        height = rng.uniform(*omc["height_m"][cls])
        antenna = {s: f"{rng.choice(list('ABCDEFGH'))}{rng.integers(1, 99):02d}" for s in range(6)}
        for s in range(n_sec):
            for band in bands:
                same = rng.random() < topo["same_azimuth_across_bands"]["4G"]
                tech = "4G_TDD" if band in TDD_BANDS else "4G_FDD"
                cells.append(make_cell(site, tech, band, s, sector_az[s] if same else (sector_az[s] + rng.uniform(-15, 15)) % 360,
                                       antenna[s], height, cls, omc, topo["active_cell_share"]["4G"], rng))
        if has_5g:
            # The published carrier mix overshoots the active 5G cell count by ~12%;
            # second carriers are thinned so the national count matches.
            n_car = int(pick(rng, topo["nr_carriers_per_site"]))
            if n_car > 1 and rng.random() < 0.5:
                n_car -= 1
            letters = topo["nr_carrier_letters"]
            p = np.array(list(letters.values()))
            carriers = list(rng.choice(list(letters), size=n_car, replace=False, p=p / p.sum()))
            n_sec5 = int(pick(rng, topo["sectors_per_5g_site"]))
            az5 = sector_az if n_sec5 == n_sec else [(az0 + s * 360 / n_sec5 + rng.uniform(-20, 20)) % 360 for s in range(n_sec5)]
            for s in range(n_sec5):
                for band in carriers:
                    same = rng.random() < topo["same_azimuth_across_bands"]["5G"]
                    cells.append(make_cell(site, "5G", band, s, az5[s] if same else (az5[s] + rng.uniform(-15, 15)) % 360,
                                           antenna[s], height, cls, omc, topo["active_cell_share"]["5G"], rng))
        site["n_sectors"] = n_sec
        site["bands_4g"] = "".join(sorted(bands))
        sites.append(site)
    return sites, cells


def make_cell(site, tech, band, sector, azimuth, antenna, height, cls, omc, active_share, rng):
    node = site["gnodeb"] if tech == "5G" else site["enodeb"]
    name = f"{site['site_id']}_{antenna}_{rng.integers(100, 999)}_{band}{sector + 1}"
    elec = rng.uniform(*omc["elec_tilt_deg"]) + (1.5 if cls == "urban" else -1.0 if cls == "rural" else 0)
    return {
        "cell_name": name, "node_name": node, "site_id": site["site_id"], "tech": tech, "band": band,
        "layer": BAND_LAYER[band], "duplex": "TDD" if tech == "4G_TDD" or tech == "5G" and band in "ce" else "FDD",
        "sector": sector + 1, "azimuth_deg": round(azimuth, 1), "status": "active" if rng.random() < active_share else "deactivated",
        "bandwidth_mhz": float(rng.choice(omc["bandwidth_mhz"][band])),
        "tilt_mech_deg": round(float(min(rng.exponential(1.2), omc["mech_tilt_deg"][1])), 1),
        "tilt_elec_deg": round(float(np.clip(elec, *omc["elec_tilt_deg"])), 1),
        "height_m": round(float(height + rng.uniform(-1.5, 1.5)), 1),
        "max_power_dbm": round(float(rng.uniform(*omc["max_power_dbm"])), 1),
        "rs_power_dbm": round(float(rng.uniform(*omc["rs_power_dbm"])), 1),
    }


# --------------------------------------------------------------------------- scenarios (network part)

def plant_scenarios(sites, cells, targets, rng):
    sc = targets["scenarios"]
    by_site = defaultdict(list)
    for i, c in enumerate(cells):
        by_site[c["site_id"]].append(i)
    site_xy = lonlat_to_km(np.array([s["lon"] for s in sites]), np.array([s["lat"] for s in sites]))
    tree = cKDTree(site_xy)
    site_index = {s["site_id"]: k for k, s in enumerate(sites)}
    planted: dict[int, dict] = {}
    used: set[int] = set()
    removed: set[int] = set()
    for tech, share in sc["planted_cell_share"].items():
        pool = [i for i, c in enumerate(cells) if c["tech"] == tech and c["status"] == "active"]
        n_total = int(round(len(pool) * share / (1 - sc["shares"]["core_limited_decoy"])))
        order = rng.permutation(pool)
        wanted = pick(rng, sc["shares"], size=n_total)
        for scenario in wanted:
            for idx in order:
                idx = int(idx)
                if idx in used or idx in removed:
                    continue
                spec = scenario_fit(scenario, idx, cells, by_site, used, removed, site_index, sites, tree, rng)
                if spec is None:
                    continue
                planted[idx] = spec
                used.add(idx)
                used.update(spec.get("partners", []))
                if spec.get("remove") is not None:
                    removed.add(spec["remove"])
                break
    return planted, removed


def scenario_fit(scenario, idx, cells, by_site, used, removed, site_index, sites, tree, rng):
    cell = cells[idx]
    same_site = [j for j in by_site[cell["site_id"]] if j != idx and j not in removed and cells[j]["status"] == "active"]
    same_family = [j for j in same_site if tech_family(cells[j]["tech"]) == tech_family(cell["tech"])]
    if scenario == "band_imbalance":
        partners = [j for j in same_family if cells[j]["sector"] == cell["sector"] and cells[j]["band"] != cell["band"] and j not in used]
        return {"scenario": scenario, "best_action": "inter_band_lb", "partners": partners[:1]} if partners else None
    if scenario == "neighbour_headroom":
        partners = [j for j in same_family if cells[j]["band"] == cell["band"] and cells[j]["sector"] != cell["sector"] and j not in used]
        if not partners:
            return None
        k = site_index[cell["site_id"]]
        _, near = tree.query(tree.data[k], k=2)
        action = "neighbour_offload" if rng.random() < 0.5 else "facing_uptilt"
        return {"scenario": scenario, "best_action": action, "partners": partners[:1], "facing_site": sites[int(near[1])]["site_id"]}
    if scenario == "overshoot":
        return {"scenario": scenario, "best_action": "downtilt" if rng.random() < 0.5 else "power_reduction", "partners": []}
    if scenario == "missing_layer":
        other = [j for j in same_family if cells[j]["sector"] != cell["sector"] and cells[j]["band"] != cell["band"] and j not in used]
        sector_bands = {cells[j]["band"] for j in same_family if cells[j]["sector"] == cell["sector"]}
        for j in other:
            band = cells[j]["band"]
            victim = [v for v in same_family if cells[v]["sector"] == cell["sector"] and cells[v]["band"] == band and v not in used]
            if band in sector_bands and victim:
                return {"scenario": scenario, "best_action": "add_band", "partners": [], "remove": victim[0], "missing_band": band}
        return None
    if scenario == "saturated_site":
        hot = [j for j in same_family if j not in used]
        site = sites[site_index[cell["site_id"]]]
        return {"scenario": scenario, "best_action": "new_site" if site["n_sectors"] >= 4 else "add_sector", "partners": [], "hot": hot}
    if scenario == "core_limited_decoy":
        return {"scenario": scenario, "best_action": "none", "partners": []}
    return None


# --------------------------------------------------------------------------- KPIs

def correlation_model(targets):
    spec = targets["spearman_4g_fdd"]
    names = spec["order"]
    fill = {("rrc_users", "cqi"): -0.25, ("rrc_users", "ta_m"): 0.10, ("cqi", "ta_m"): -0.35}
    m = np.array([[np.nan if v is None else v for v in row] for row in spec["matrix"]], dtype=float)
    for (a, b), v in fill.items():
        i, j = names.index(a), names.index(b)
        m[i, j] = m[j, i] = v
    m = np.where(np.isnan(m), m.T, m)
    return names, nearest_psd(spearman_to_pearson(m))


def generate_tech(tech, cells_idx, cells, sites_by_id, planted, targets, days, start, rng, log):
    n, T = len(cells_idx), days * 24
    q = targets["kpi_quantiles"][tech]
    levels = targets["quantile_levels"]
    shape = targets["shape"]
    fam = tech_family(tech)
    # 1. Cell load level: site-correlated, higher in dense areas.
    site_ids = [cells[i]["site_id"] for i in cells_idx]
    uniq = {s: k for k, s in enumerate(dict.fromkeys(site_ids))}
    z_site = rng.standard_normal(len(uniq))
    shift = {"urban": 0.35, "suburban": 0.0, "rural": -0.35}
    z_cell = np.array([0.6 * z_site[uniq[s]] + 0.8 * rng.standard_normal() + shift[sites_by_id[s]["urban_class"]]
                       for s in site_ids])
    z_cell = (z_cell - z_cell.mean()) / z_cell.std()
    cm = targets["cell_mean_prb_quantiles"][tech]
    u_cell = phi(z_cell)
    # Cells planted as congested carry a high load level from the start, so the
    # rank-mapped marginals stay right once their busy windows are forced.
    for k, g in enumerate(cells_idx):
        spec = planted.get(g)
        if spec and spec["scenario"] != "core_limited_decoy":
            u_cell[k] = max(u_cell[k], rng.uniform(0.9, 0.995))
    cell_level = QuantileFn([0.05, 0.5, 0.95], cm, lower=0.5, upper=95)(u_cell)
    # 2. Hourly demand: level x daily profile x weekday x trend x AR(1) noise.
    profile = PROFILE_TDD if tech == "4G_TDD" else PROFILE_4G
    hours = np.arange(T)
    dates = [start + timedelta(days=int(h // 24)) for h in hours]
    dow = np.array([d.weekday() for d in dates])
    month_index = np.array([(d.year - start.year) * 12 + d.month - start.month + d.day / 30.0 for d in dates])
    trend = shape["monthly_trend"]["5G" if fam == "5G" else "4G"]
    base = np.log(profile[hours % 24]) + np.log(WEEKDAY[dow]) + month_index * math.log1p(trend)
    rho = shape["ar1_hourly"]
    sigma = 0.42
    ar = np.empty((n, T), dtype=np.float32)
    ar[:, 0] = rng.standard_normal(n) * sigma
    innov = math.sqrt(1 - rho * rho) * sigma
    for t in range(1, T):
        ar[:, t] = rho * ar[:, t - 1] + innov * rng.standard_normal(n).astype(np.float32)
    log_d = np.log(cell_level)[:, None] + base[None, :] + ar
    z_load = rank_gauss(log_d)
    del ar, log_d
    # 3. Cells off / idle: lowest-load hours plus short outage blocks.
    off = phi(z_load) < 0.055
    for c in rng.choice(n, size=max(1, int(n * 0.22)), replace=False):
        a = int(rng.integers(0, T - 48))
        off[c, a: a + int(rng.integers(12, 72))] = True
    log("  off share", round(float(off.mean()), 4))
    on = ~off
    # 4. Correlated residuals for the other KPIs (Gaussian copula on z_load).
    names, R = correlation_model(targets)
    others = names[1:]
    r0 = R[1:, 0]
    cond = R[1:, 1:] - np.outer(r0, r0)
    L = np.linalg.cholesky(nearest_psd_cov(cond))
    persist = {"thr_dl_kbps": 0.5, "rrc_users": 0.3, "active_dl_users": 0.2, "traffic_dl_gb": 0.3, "cqi": 0.85, "ta_m": 0.9}
    e = np.empty((len(others), n, T), dtype=np.float32)
    for k, name in enumerate(others):
        w = persist[name]
        e[k] = math.sqrt(w) * rng.standard_normal((n, 1)) + math.sqrt(1 - w) * rng.standard_normal((n, T))
    y = {}
    for k, name in enumerate(others):
        acc = r0[k] * z_load
        for j in range(len(others)):
            if L[k, j] != 0:
                acc = acc + L[k, j] * e[j]
        y[name] = acc.astype(np.float32)
    del e
    out: dict[str, np.ndarray] = {}

    def mapped(latent, key, zero_floor=False, lower=0.0, upper=None):
        qf = QuantileFn(levels, q[key], lower=lower, upper=upper)
        values = np.full((n, T), np.nan, dtype=np.float32)
        u = phi(rank_gauss(latent[on]))
        if zero_floor:
            u = shape["zero_traffic_share"] + (1 - shape["zero_traffic_share"]) * u
        values[on] = qf(u)
        if zero_floor:
            values[off] = 0.0
        return values

    out["prb_dl"] = mapped(z_load, "prb_dl", upper=100.0)
    out["active_dl_users"] = mapped(y["active_dl_users"], "active_dl_users", zero_floor=True)
    out["rrc_users"] = mapped(y["rrc_users"], "rrc_users", zero_floor=True)
    if fam == "4G":
        out["rrc_users"] = np.maximum(out["rrc_users"], out["active_dl_users"])
    out["traffic_dl_gb"] = mapped(y["traffic_dl_gb"], "traffic_dl_gb", zero_floor=True)
    out["cqi"] = mapped(y["cqi"], "cqi", lower=1.0, upper=15.0)
    if fam == "5G":
        # 5G throughput rises then falls with load.
        prb = out["prb_dl"]
        hump = np.interp(np.nan_to_num(prb), [0, 5, 15, 30, 50, 80, 95, 100],
                         np.log([16, 22, 60, 52, 35, 21, 17, 15]))
        hump = (hump - np.nanmean(hump)) / np.nanstd(hump)
        cq = (np.nan_to_num(out["cqi"], nan=11.3) - 11.3) / 1.2
        lat = 0.62 * hump + 0.3 * cq + 0.65 * rng.standard_normal((n, T)).astype(np.float32)
        out["thr_dl_kbps"] = mapped(lat, "thr_dl_kbps", lower=300.0)
    else:
        out["thr_dl_kbps"] = mapped(y["thr_dl_kbps"], "thr_dl_kbps", lower=300.0)
        # Measured curve: throughput keeps falling at very high load (FDD), flatter on TDD.
        knots = [0, 70, 85, 95, 100]
        factor = [1, 1, 0.82, 0.63, 0.57] if tech == "4G_FDD" else [1, 1, 1.1, 1.25, 1.3]
        out["thr_dl_kbps"] *= np.interp(np.nan_to_num(out["prb_dl"]), knots, factor).astype(np.float32)
    if "ta_m" in q:
        out["ta_m"] = mapped(y["ta_m"], "ta_m", lower=78.0)
    z_ul = 0.6 * z_load + 0.8 * rng.standard_normal((n, T)).astype(np.float32)
    out["prb_ul"] = mapped(z_ul, "prb_ul", upper=100.0)
    z_int = 0.25 * z_load + 0.9 * rng.standard_normal((n, 1)).astype(np.float32) + 0.35 * rng.standard_normal((n, T)).astype(np.float32)
    out["ul_interference_dbm"] = mapped(z_int, "ul_interference_dbm", lower=-125.0, upper=-80.0)
    ul_ratio = rng.uniform(0.07, 0.14, size=(n, 1)).astype(np.float32)
    out["traffic_ul_gb"] = out["traffic_dl_gb"] * ul_ratio
    # Accessibility / retainability.
    if fam == "4G":
        cell_drop = np.where(rng.random((n, 1)) < 0.35, 0.0, rng.lognormal(math.log(0.25), 0.8, (n, 1)))
        drop = np.where(rng.random((n, T)) < 0.45, 0.0, cell_drop * rng.lognormal(0, 0.5, (n, T)))
    else:
        drop = rng.lognormal(math.log(shape["drop_rate_median_5g_pct"]), 0.35, (n, 1)) * rng.lognormal(0, 0.45, (n, T))
    out["drop_rate"] = drop.astype(np.float32)
    out["s1_sr"] = (100 - np.abs(rng.normal(0, 0.35, (n, T)))).astype(np.float32)
    out["rrc_sr"] = (100 - np.abs(rng.normal(0, 0.45, (n, T)))).astype(np.float32)
    for key in ("drop_rate", "s1_sr", "rrc_sr", "prb_ul", "ul_interference_dbm", "traffic_ul_gb"):
        out[key][off] = np.nan if key != "traffic_ul_gb" else 0.0
    del y, z_load, z_ul, z_int
    # 5. Scenario conditions, planted congestion, natural congestion control.
    truth = plant_kpis(tech, cells_idx, cells, planted, out, on, targets, rng, log)
    # 6. Glitches: empty KPI values while traffic is present, and absurd counters.
    empty = on & (rng.random((n, T)) < shape["empty_kpi_share"]) & ~truth["protect"]
    for key in ("prb_dl", "thr_dl_kbps", "cqi", "ta_m"):
        if key in out:
            out[key][empty] = np.nan
    absurd = on & (rng.random((n, T)) < shape["absurd_counter_share"])
    out["drop_rate"][absurd] = rng.uniform(120, 5000, int(absurd.sum())).astype(np.float32)
    out["ues_queued_dl"] = out["active_dl_users"]
    return out, truth


def nearest_psd_cov(cov: np.ndarray) -> np.ndarray:
    values, vectors = np.linalg.eigh((cov + cov.T) / 2)
    return vectors @ np.diag(np.clip(values, 1e-5, None)) @ vectors.T


def busy_hours(traffic: np.ndarray) -> np.ndarray:
    n, T = traffic.shape
    days = traffic.reshape(n, T // 24, 24)
    return np.nan_to_num(days, nan=-1).argmax(axis=2)


def d1_mask(fam, out) -> np.ndarray:
    thr, users, prb = D1[fam]
    with np.errstate(invalid="ignore"):
        return (out["thr_dl_kbps"] < thr) & (out["active_dl_users"] > users) & (out["prb_dl"] > prb)


def plant_kpis(tech, cells_idx, cells, planted, out, on, targets, rng, log):
    n, T = out["prb_dl"].shape
    D = T // 24
    fam = tech_family(tech)
    thr_lim, user_lim, prb_lim = D1[fam]
    local = {g: k for k, g in enumerate(cells_idx)}
    protect = np.zeros((n, T), dtype=bool)
    cong = targets["congestion_d1"]
    qt = targets["kpi_quantiles"][tech]
    levels = targets["quantile_levels"]
    q_traffic = QuantileFn(levels, qt["traffic_dl_gb"])
    q_rrc = QuantileFn(levels, qt["rrc_users"])
    q_users = QuantileFn(levels, qt["active_dl_users"])
    profile_rank = np.argsort(-(PROFILE_TDD if tech == "4G_TDD" else PROFILE_4G))

    def break_d1(mask):
        # Lower the active users just under the rule; throughput and PRB keep their curve.
        idx = np.nonzero(mask)
        out["active_dl_users"][idx] = rng.uniform(1.6, user_lim, len(idx[0]))

    # Partner conditions (apply before congestion so partners stay calm).
    for g, spec in planted.items():
        if g not in local:
            continue
        c = local[g]
        for p in spec.get("partners", []):
            if p in local:
                cap = rng.uniform(25, 48) if spec["scenario"] == "band_imbalance" else rng.uniform(40, 65)
                k = local[p]
                peak = np.nanmax(out["prb_dl"][k]) if np.isfinite(out["prb_dl"][k]).any() else 0.0
                scale = float(np.clip(cap / peak, 0, 1)) if peak > 0 else 1.0
                for key in ("prb_dl", "active_dl_users", "rrc_users", "traffic_dl_gb", "traffic_ul_gb"):
                    out[key][k] *= scale
        if spec["scenario"] == "overshoot" and "ta_m" in out:
            out["ta_m"][c] *= rng.uniform(2.5, 4.0)
            out["cqi"][c] = np.maximum(out["cqi"][c] - 1.6, 2.0)
            out["ul_interference_dbm"][c] += 5.0
        if spec["scenario"] == "overshoot" and "ta_m" not in out:
            out["cqi"][c] = np.maximum(out["cqi"][c] - 1.6, 2.0)
            out["ul_interference_dbm"][c] += 5.0
        if spec["scenario"] == "core_limited_decoy":
            out["s1_sr"][c] = rng.uniform(80, 92, T)
            out["drop_rate"][c] = out["drop_rate"][c] * 6 + 2
            out["prb_dl"][c] = np.minimum(out["prb_dl"][c], rng.uniform(45, 60))

    # Natural congestion: keep it sporadic (fewer than 5 congested busy hours per cell).
    planted_local = {local[g] for g, s in planted.items() if g in local and s["scenario"] != "core_limited_decoy"}
    if cong["cells_5_of_28_share"][tech] == 0:
        break_d1(d1_mask(fam, out))
    bh = busy_hours(out["traffic_dl_gb"])
    d1 = d1_mask(fam, out)
    bh_flags = np.take_along_axis(d1.reshape(n, D, 24), bh[:, :, None], axis=2)[:, :, 0]
    for c in np.nonzero(bh_flags.sum(axis=1) >= 5)[0]:
        if c in planted_local:
            continue
        days = np.nonzero(bh_flags[c])[0]
        for day in rng.permutation(days)[: len(days) - int(rng.integers(0, 5))]:
            mask = np.zeros((n, T), dtype=bool)
            mask[c, day * 24 + bh[c, day]] = True
            break_d1(mask)
    # Thin sporadic congestion so the planted cells carry most of it.
    keep_share = 0.3 if fam == "4G" else 0.62
    nat = d1_mask(fam, out)
    current = float(nat[on].mean())
    goal_nat = keep_share * cong["cell_hour_share"][tech]
    if current > goal_nat > 0:
        break_d1(nat & (rng.random((n, T)) > goal_nat / current))
    natural_ch = float(d1_mask(fam, out)[on].mean())
    natural_bh = float(np.take_along_axis(d1_mask(fam, out).reshape(n, D, 24), busy_hours(out["traffic_dl_gb"])[:, :, None], axis=2).mean())
    # Planted congestion: enough congested hours per day to reach the target cell-hour share.
    share = len(planted_local) / max(n, 1)
    target_ch = cong["cell_hour_share"][tech]
    mean_days_frac = 15 / 28
    k_hours = int(np.clip(round((target_ch - natural_ch) / max(share * mean_days_frac, 1e-6) * 24), 2, 20)) if share else 0
    log(f"  natural D1: cell-hours {natural_ch:.4f}, busy hours {natural_bh:.4f}; planted cells {len(planted_local)} ({share:.3%}), window {k_hours} h")
    windows = {}
    for c in planted_local:
        n_days = int(rng.integers(5, min(26, D + 1)))
        days = np.sort(rng.choice(D, size=min(n_days, D), replace=False))
        width = int(np.clip(rng.normal(k_hours, 2), 2, 22))
        hours = np.sort(profile_rank[:width])
        windows[c] = (days, hours)
        for day in days:
            t = day * 24 + hours
            m = len(t)
            out["prb_dl"][c, t] = rng.uniform(81, 99.5, m)
            out["active_dl_users"][c, t] = np.maximum(np.nan_to_num(out["active_dl_users"][c, t]), np.maximum(q_users(rng.uniform(0.87, 0.995, m)), 2.6))
            out["thr_dl_kbps"][c, t] = rng.uniform(900, 2950, m) if fam == "4G" else rng.uniform(6000, 9900, m)
            out["traffic_dl_gb"][c, t] = q_traffic(rng.uniform(0.86, 0.995, m))
            out["traffic_ul_gb"][c, t] = out["traffic_dl_gb"][c, t] * rng.uniform(0.07, 0.14)
            out["rrc_users"][c, t] = np.maximum(q_rrc(rng.uniform(0.85, 0.99, m)), out["active_dl_users"][c, t])
            out["cqi"][c, t] = np.nan_to_num(out["cqi"][c, t], nan=9.0)
            day_slice = slice(day * 24, day * 24 + 24)
            top = t[np.argmax(out["traffic_dl_gb"][c, t])]
            out["traffic_dl_gb"][c, top] = max(float(np.nanmax(out["traffic_dl_gb"][c, day_slice])) * 1.03, float(out["traffic_dl_gb"][c, top]))
            on[c, t] = True
            protect[c, t] = True
        # Saturated site: the site's other cells run hot in the same windows, without D1.
        spec = planted[cells_idx[c]]
        if spec["scenario"] == "saturated_site":
            for h in spec.get("hot", []):
                if h in local and local[h] not in planted_local:
                    k = local[h]
                    for day in days:
                        t = day * 24 + hours
                        out["prb_dl"][k, t] = np.maximum(np.nan_to_num(out["prb_dl"][k, t]), rng.uniform(81, 95, len(t)))
                        out["thr_dl_kbps"][k, t] = np.maximum(np.nan_to_num(out["thr_dl_kbps"][k, t]), thr_lim * rng.uniform(1.1, 1.6, len(t)))
                        protect[k, t] = True
    return {"windows": windows, "protect": protect, "local": local}


# --------------------------------------------------------------------------- hidden truth

def hidden_truth(tech, cells_idx, cells, planted, out, windows, targets, rng):
    rates = targets["scenarios"]["recovery_rate"]
    fam = tech_family(tech)
    local = {g: k for k, g in enumerate(cells_idx)}
    scen_rows, action_rows = [], []
    for g, spec in planted.items():
        if g not in local:
            continue
        c = local[g]
        cell = cells[g]
        if c in windows:
            days, hours = windows[c]
            t = (days[:, None] * 24 + hours[None, :]).ravel()
            base = {k: float(np.nanmean(out[k][c, t])) for k in ("prb_dl", "thr_dl_kbps", "active_dl_users", "traffic_dl_gb")}
            n_days = len(days)
        else:
            base = {k: float(np.nanmean(out[k][c])) for k in ("prb_dl", "thr_dl_kbps", "active_dl_users", "traffic_dl_gb")}
            n_days = 0
        best = spec["best_action"]
        scen_rows.append({"cell_name": cell["cell_name"], "site_id": cell["site_id"], "tech": tech, "band": cell["band"],
                          "scenario": spec["scenario"], "best_action": best, "congested_days_planted": n_days,
                          "partner_cells": ";".join(cells[p]["cell_name"] for p in spec.get("partners", [])),
                          "facing_site": spec.get("facing_site", ""), "missing_band": spec.get("missing_band", "")})
        for action in ACTIONS:
            if best == "none":
                r = rng.uniform(0.0, 0.03)
            elif action == best or LADDER[action] > LADDER[best]:
                r = rates[action] * rng.uniform(0.85, 1.15)
            else:
                r = rng.uniform(0.0, 0.05)
            r = float(min(r, 0.97))
            after_prb = base["prb_dl"] * (1 - r)
            after_thr = base["thr_dl_kbps"] / max(1 - r, 0.08)
            action_rows.append({"cell_name": cell["cell_name"], "tech": tech, "action": action, "is_best": action == best,
                                "recovery_fraction": round(r, 4),
                                "before_prb": round(base["prb_dl"], 2), "after_prb": round(after_prb, 2),
                                "before_thr_kbps": round(base["thr_dl_kbps"], 1), "after_thr_kbps": round(after_thr, 1),
                                "ue_recovered": round(r * base["active_dl_users"], 3),
                                "gb_recovered": round(r * base["traffic_dl_gb"], 4),
                                "still_congested_after": bool(after_prb > D1[fam][2] and after_thr < D1[fam][0])})
    return scen_rows, action_rows


# --------------------------------------------------------------------------- output

def write_csv(path: Path, rows: list[dict]):
    path.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        path.write_text("", encoding="utf-8")
        return
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def write_parquet(out_dir: Path, tech, cells_idx, cells, out, start: date, chunk=2000):
    n, T = out["prb_dl"].shape
    times = np.array([np.datetime64(datetime.combine(start, datetime.min.time())) + np.timedelta64(h, "h") for h in range(T)])
    months = np.array([str(t)[:7] for t in times])
    keys = [k for k in ("prb_dl", "prb_ul", "thr_dl_kbps", "active_dl_users", "ues_queued_dl", "rrc_users", "traffic_dl_gb",
                        "traffic_ul_gb", "cqi", "ta_m", "ul_interference_dbm", "drop_rate", "s1_sr", "rrc_sr") if k in out]
    part = 0
    for month in sorted(set(months)):
        tsel = np.nonzero(months == month)[0]
        folder = out_dir / "parquet_data" / tech / f"month={month}"
        folder.mkdir(parents=True, exist_ok=True)
        for a in range(0, n, chunk):
            rows = np.arange(a, min(a + chunk, n))
            m = len(rows)
            table = {
                "time": np.tile(times[tsel], m),
                "node_name": np.repeat([cells[cells_idx[r]]["node_name"] for r in rows], len(tsel)),
                "cell_name": np.repeat([cells[cells_idx[r]]["cell_name"] for r in rows], len(tsel)),
            }
            for k in keys:
                table[k] = out[k][rows][:, tsel].ravel()
            pq.write_table(pa.table(table), folder / f"part-{part:04d}.parquet", compression="zstd")
            part += 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--targets", type=Path, required=True)
    ap.add_argument("--geography", type=Path, required=True)
    ap.add_argument("--profile", choices=["S", "M", "L"], default="S")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--seed", type=int, default=7)
    args = ap.parse_args()
    t0 = time.time()

    def log(*parts):
        print(f"[{time.time() - t0:7.1f}s]", *parts, flush=True)

    targets = load_targets(args.targets)
    prof = targets["profiles"][args.profile]
    rng = np.random.default_rng(args.seed)
    dels = read_geography(args.geography)
    chosen, placement = place_sites(dels, targets, rng)
    log("sites placed", len(chosen), placement)
    sites, cells = build_network(dels, chosen, targets, rng)
    planted, removed = plant_scenarios(sites, cells, targets, rng)
    cells = [c for i, c in enumerate(cells)]
    for i in removed:
        cells[i]["status"] = "removed"
    log("network", len(sites), "sites,", sum(c["status"] == "active" for c in cells), "active cells,", len(planted), "planted")
    scope = set(prof["governorates"]) if prof["governorates"] != "all" else {s["governorate_code"] for s in sites}
    sites_scope = [s for s in sites if s["governorate_code"] in scope]
    scope_ids = {s["site_id"] for s in sites_scope}
    sites_by_id = {s["site_id"]: s for s in sites}
    start = date.fromisoformat(prof["start"])
    days = prof["days"]
    out_dir = args.out
    out_dir.mkdir(parents=True, exist_ok=True)
    scen_all, act_all = [], []
    stats = {}
    for tech in ("4G_FDD", "4G_TDD", "5G"):
        idx = [i for i, c in enumerate(cells) if c["tech"] == tech and c["status"] == "active" and c["site_id"] in scope_ids]
        log(tech, len(idx), "cells x", days * 24, "hours")
        local_rng = np.random.default_rng([args.seed, {"4G_FDD": 1, "4G_TDD": 2, "5G": 3}[tech]])
        out, truth = generate_tech(tech, idx, cells, sites_by_id, planted, targets, days, start, local_rng, log)
        scen, act = hidden_truth(tech, idx, cells, planted, out, truth["windows"], targets, local_rng)
        scen_all += scen
        act_all += act
        write_parquet(out_dir, tech, idx, cells, out, start)
        stats[tech] = {"cells": len(idx), "cell_hours": len(idx) * days * 24}
        log(tech, "written")
        del out, truth
    write_csv(out_dir / "inventory" / "sites.csv", [
        {k: s[k] for k in ("site_id", "status", "lon", "lat", "governorate_code", "governorate", "delegation_code", "delegation",
                           "urban_class", "enodeb", "gnodeb", "n_sectors", "bands_4g", "has_5g")} for s in sites_scope])
    in_scope_cells = [c for c in cells if c["site_id"] in scope_ids and c["status"] != "removed"]
    write_csv(out_dir / "inventory" / "cells.csv", [
        {k: c[k] for k in ("cell_name", "node_name", "site_id", "tech", "band", "layer", "duplex", "sector", "azimuth_deg", "status")}
        for c in in_scope_cells])
    write_csv(out_dir / "config" / "omc_snapshot.csv", [
        {k: c[k] for k in ("cell_name", "bandwidth_mhz", "tilt_mech_deg", "tilt_elec_deg", "height_m", "max_power_dbm", "rs_power_dbm")}
        for c in in_scope_cells])
    write_csv(out_dir / "truth" / "scenarios.csv", scen_all)
    write_csv(out_dir / "truth" / "actions.csv", act_all)
    # National placement is kept for the geography check even when the profile is one governorate.
    write_csv(out_dir / "inventory" / "national_site_positions.csv", [{"lon": s["lon"], "lat": s["lat"]} for s in sites])
    (out_dir / "manifest.json").write_text(json.dumps({
        "generator": "netvision-synthetic-orange", "profile": args.profile, "seed": args.seed, "start": prof["start"],
        "days": days, "governorates": sorted(scope), "placement": placement, "sites": len(sites_scope),
        "national_sites": len(sites), "per_technology": stats, "synthetic": True,
        "omc_status": targets["omc_defaults"]["_status"], "created_at": datetime.now().isoformat(timespec="seconds"),
    }, indent=2), encoding="utf-8")
    log("done")


if __name__ == "__main__":
    main()
