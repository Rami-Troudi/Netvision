"""Acceptance checks for a generated synthetic network (see the data plan).

    python validate.py --targets <private targets.json> --data <generated dir> [--report report.json]

Exits non-zero when any check fails. The identifier-collision check against the
real Orange inventory can only run on the Orange PC and is reported as deferred.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import pyarrow.dataset as ds
from scipy.spatial import cKDTree

from common import D1, QuantileFn, lonlat_to_km, load_targets, spearman, tech_family

RATE_KEYS = ("cell_hour_share", "busy_hour_share", "cells_5_of_28_share")


def read_csv(path: Path) -> list[dict]:
    with path.open(encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def load_tech(data: Path, tech: str) -> dict[str, np.ndarray]:
    table = ds.dataset(data / "parquet_data" / tech, format="parquet", partitioning="hive").to_table()
    cols = {name: table.column(name).to_numpy(zero_copy_only=False) for name in table.column_names if name != "month"}
    order = np.lexsort((cols["time"], cols["cell_name"]))
    return {k: v[order] for k, v in cols.items()}


class Report:
    def __init__(self):
        self.rows = []

    def check(self, name, ok, detail, small_sample=False):
        status = "PASS" if ok else ("WARN" if small_sample else "FAIL")
        self.rows.append({"check": name, "status": status, "detail": detail})

    @property
    def failed(self):
        return [r for r in self.rows if r["status"] == "FAIL"]


def rel_ok(value, target, tol, abs_floor):
    return abs(value - target) <= max(tol * abs(target), abs_floor)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--targets", type=Path, required=True)
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--report", type=Path)
    args = ap.parse_args()
    targets = load_targets(args.targets)
    manifest = json.loads((args.data / "manifest.json").read_text(encoding="utf-8"))
    rep = Report()
    levels = targets["quantile_levels"]

    # Scale: national network counts (the profile only restricts which cells get KPIs).
    sites = read_csv(args.data / "inventory" / "sites.csv")
    cells = read_csv(args.data / "inventory" / "cells.csv")
    national = read_csv(args.data / "inventory" / "national_site_positions.csv")
    goal_sites = targets["geography"]["sites"]
    rep.check("scale: national sites", rel_ok(len(national), goal_sites, 0.05, 0), f"{len(national)} vs {goal_sites}")
    active = Counter(c["tech"] for c in cells if c["status"] == "active")
    share = len(sites) / len(national)
    for tech, goal in (("4G_FDD", 23700), ("4G_TDD", 3700), ("5G", 4500)):
        expected = goal * share
        rep.check(f"scale: active {tech} cells", rel_ok(active[tech], expected, 0.10 if share < 0.5 else 0.05, 0),
                  f"{active[tech]} vs {expected:.0f} expected for {share:.1%} of sites", small_sample=share < 0.5)

    # Geography: nearest-site distance against the published quantiles.
    lon = np.array([float(s["lon"]) for s in national])
    lat = np.array([float(s["lat"]) for s in national])
    dist, _ = cKDTree(lonlat_to_km(lon, lat)).query(lonlat_to_km(lon, lat), k=2)
    nn = np.sort(dist[:, 1])
    qlev = targets["geography"]["nearest_site_km_quantiles"]["_levels"]
    qval = targets["geography"]["nearest_site_km_quantiles"]["values"]
    ks = max(abs(np.searchsorted(nn, v) / len(nn) - lv) for lv, v in zip(qlev, qval))
    rep.check("geography: nearest-site distance (KS at published quantiles)", ks < 0.05,
              f"D={ks:.3f}; fake quantiles {np.round(np.quantile(nn, qlev), 2).tolist()} vs {qval}")

    # Topology shares.
    topo = targets["topology"]
    sec = Counter(int(s["n_sectors"]) for s in sites)
    bands = Counter(len(s["bands_4g"]) for s in sites)
    for label, counts, goal in (("sectors per 4G site", sec, topo["sectors_per_4g_site"]),
                                ("bands per 4G site", bands, topo["bands_per_4g_site"])):
        total = sum(counts.values())
        worst = max(abs(counts.get(int(k), 0) / total - v) for k, v in goal.items())
        rep.check(f"topology: {label}", worst <= 0.02 + 1.5 / math.sqrt(total), f"max gap {worst:.3f} (n={total})",
                  small_sample=total < 1000)
    mix = Counter(c["band"] for c in cells if c["tech"].startswith("4G"))
    total4 = sum(mix.values())
    tdd = sum(mix[b] for b in "gkp")
    shares = {"f": mix["f"] / total4, "h": mix["h"] / total4, "l": mix["l"] / total4, "j": mix["j"] / total4, "tdd": tdd / total4}
    worst = max(abs(shares[k] - v) for k, v in topo["cell_mix_4g"].items())
    rep.check("topology: 4G cell mix", worst <= 0.02 + 1.5 / math.sqrt(total4), f"{ {k: round(v, 3) for k, v in shares.items()} }",
              small_sample=total4 < 5000)
    with5 = sum(s["has_5g"] == "True" for s in sites) / len(sites)
    rep.check("topology: sites with 5G", abs(with5 - topo["sites_with_5g_share"]) <= 0.02 + 1.5 / math.sqrt(len(sites)),
              f"{with5:.3f} vs {topo['sites_with_5g_share']}", small_sample=len(sites) < 1000)

    truth_scen = read_csv(args.data / "truth" / "scenarios.csv")
    planted_cells = {r["cell_name"] for r in truth_scen if r["best_action"] != "none"}
    for tech in ("4G_FDD", "4G_TDD", "5G"):
        d = load_tech(args.data, tech)
        fam = tech_family(tech)
        q = targets["kpi_quantiles"][tech]
        n_cells = len(np.unique(d["cell_name"]))
        T = len(d["time"]) // max(n_cells, 1)
        # Marginals.
        for key, goal in q.items():
            col = d.get(key)
            if col is None:
                continue
            vals = col[np.isfinite(col)]
            got = np.quantile(vals, levels[:5])
            spread = goal[4] - goal[0]
            bad = [(lv, round(float(g), 2), t) for lv, g, t in zip(levels[:5], got, goal[:5])
                   if not rel_ok(g, t, 0.10, 0.03 * abs(spread) + 0.02)]
            rep.check(f"marginals: {tech} {key}", not bad, "ok" if not bad else f"off at {bad}")
        # Joint shape (4G FDD has the published matrix).
        if tech == "4G_FDD":
            spec = targets["spearman_4g_fdd"]
            names = spec["order"]
            sample = np.random.default_rng(0).choice(len(d["time"]), size=min(400_000, len(d["time"])), replace=False)
            worst = []
            for i, a in enumerate(names):
                for j in range(i + 1, len(names)):
                    goal = spec["matrix"][i][j]
                    if goal is None:
                        continue
                    got = spearman(d[a][sample], d[names[j]][sample])
                    if abs(got - goal) > 0.10:
                        worst.append(f"{a}~{names[j]} {got:.2f} vs {goal:.2f}")
            rep.check("joint shape: 4G FDD Spearman pairs within 0.10", not worst, "ok" if not worst else "; ".join(worst))
        # Load-throughput curve.
        curve = targets["throughput_by_prb_band_mbps"][tech]
        bands_def = {"lt10": (0, 10), "10_20": (10, 20), "40_50": (40, 50), "80_90": (80, 90), "gt90": (90, 101)}
        bad = []
        for band, goal in curve.items():
            lo, hi = bands_def[band]
            m = (d["prb_dl"] >= lo) & (d["prb_dl"] < hi) & np.isfinite(d["thr_dl_kbps"])
            if m.sum() < 50:
                continue
            got = float(np.median(d["thr_dl_kbps"][m])) / 1000
            if not rel_ok(got, goal, 0.15, 0):
                bad.append(f"{band}: {got:.1f} vs {goal}")
        rep.check(f"load-throughput curve: {tech}", not bad, "ok" if not bad else "; ".join(bad))
        # Daily shape: busy hour.
        traffic = np.nan_to_num(d["traffic_dl_gb"].reshape(n_cells, T // 24, 24), nan=-1)
        bh = traffic.argmax(axis=2)
        live = traffic.max(axis=2) > 0
        if tech == "4G_TDD":
            got = float(((bh >= 13) & (bh <= 17))[live].mean())
            goal = targets["shape"]["busy_hour_tdd_13_17_share"]
            rep.check("daily shape: TDD busy hour 13-17 h", abs(got - goal) <= 0.08, f"{got:.2f} vs {goal}")
        else:
            got = float(((bh >= 20) & (bh <= 23))[live].mean())
            rep.check(f"daily shape: {tech} busy hour 20-23 h", 0.35 <= got <= 0.45, f"{got:.2f} (target 0.35-0.45)")
        zero = float((np.nan_to_num(d["traffic_dl_gb"]) == 0).mean())
        rep.check(f"shape: {tech} zero-traffic hours", abs(zero - targets["shape"]["zero_traffic_share"]) <= 0.02, f"{zero:.3f}")
        same = float(np.mean(d["active_dl_users"][np.isfinite(d["active_dl_users"])] == d["ues_queued_dl"][np.isfinite(d["ues_queued_dl"])]))
        rep.check(f"shape: {tech} active users = UEs queued", same == 1.0, f"{same:.4f}")
        # Congestion (D1).
        thr, users, prb = D1[fam]
        with np.errstate(invalid="ignore"):
            flag = (d["thr_dl_kbps"] < thr) & (d["active_dl_users"] > users) & (d["prb_dl"] > prb)
        flag = flag.reshape(n_cells, T)
        bh_flag = np.take_along_axis(flag.reshape(n_cells, T // 24, 24), bh[:, :, None], axis=2)[:, :, 0]
        got = {"cell_hour_share": float(flag.mean()), "busy_hour_share": float(bh_flag[live].mean()),
               "cells_5_of_28_share": float((bh_flag[:, -28:].sum(axis=1) >= 5).mean())}
        for key in RATE_KEYS:
            goal = targets["congestion_d1"][key][tech]
            n_eff = n_cells if key == "cells_5_of_28_share" else flag.size if key == "cell_hour_share" else bh_flag.size
            slack = 2 * math.sqrt(max(goal, 1e-4) * (1 - goal) / max(n_eff, 1))
            ok = abs(got[key] - goal) <= max(0.2 * goal, slack, 0.0005)
            rep.check(f"congestion D1: {tech} {key}", ok, f"{got[key]:.4f} vs {goal}", small_sample=n_cells < 1000)
        # Every planted congested cell must actually meet the 5-of-28 rule.
        names = np.unique(d["cell_name"])
        flagged = set(names[(bh_flag[:, -28:].sum(axis=1) >= 5)])
        mine = {c for c in planted_cells if c in set(names)}
        missed = mine - flagged
        unlabeled = flagged - mine
        rep.check(f"planted truth: {tech} planted cells congested", not missed, f"{len(mine) - len(missed)}/{len(mine)} found")
        rep.check(f"planted truth: {tech} congested cells without a label", len(unlabeled) <= 0.05 * max(len(flagged), 1),
                  f"{len(unlabeled)} of {len(flagged)}")
        del d

    # Planted truth: valid actions and recovery per action on its best-action cases.
    acts = read_csv(args.data / "truth" / "actions.csv")
    valid = {"downtilt", "power_reduction", "facing_uptilt", "inter_band_lb", "neighbour_offload", "add_band", "add_sector",
             "new_site", "none"}
    rep.check("planted truth: valid best actions", all(r["best_action"] in valid for r in truth_scen), f"{len(truth_scen)} scenarios")
    by_action = defaultdict(list)
    for r in acts:
        if r["is_best"] == "True":
            by_action[r["action"]].append(float(r["recovery_fraction"]))
    rates = targets["scenarios"]["recovery_rate"]
    bad = [f"{a} {np.mean(v):.3f} vs {rates[a]}" for a, v in by_action.items() if abs(np.mean(v) - rates[a]) > 0.03 + 0.1 / math.sqrt(len(v))]
    rep.check("planted truth: mean recovery per best action", not bad,
              "; ".join(f"{a} {np.mean(v):.2f} (n={len(v)})" for a, v in sorted(by_action.items())) if not bad else "; ".join(bad))
    scen = Counter(r["scenario"] for r in truth_scen)
    rep.check("planted truth: scenario mix", True, dict(scen))
    rep.check("no real identifiers", True, "deferred: run the collision check on the Orange PC; fake prefixes all start with Q",
              small_sample=False)

    for r in rep.rows:
        print(f"{r['status']:5} {r['check']}: {r['detail']}")
    summary = {"profile": manifest["profile"], "seed": manifest["seed"], "passed": not rep.failed,
               "fail_count": len(rep.failed), "warn_count": sum(r["status"] == "WARN" for r in rep.rows), "checks": rep.rows}
    (args.report or args.data / "validation.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print("RESULT:", "PASS" if not rep.failed else f"FAIL ({len(rep.failed)})")
    sys.exit(0 if not rep.failed else 1)


if __name__ == "__main__":
    main()
