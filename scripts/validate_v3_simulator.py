#!/usr/bin/env python3
"""Measure the V3 simulator's convergence and how far its predictions can be off.

There is no Orange record of before/after measurements for real changes yet,
so field accuracy cannot be measured. This harness does the next best thing:
for every recommended action it plays a hidden "true" network in which each
cell's response coefficients (tilt sensitivity, share of users that really
move, spectral-efficiency slope, sector/site split) are drawn at random around
plausible ranges that differ from the simulator's defaults, adds measurement
noise, and compares the simulator's prediction with that outcome.

Reported per action: convergence (days solved, iterations), mean absolute error
of the predicted busy-hour PRB on the target and on helper cells, error in
congested days, how often "congestion solved" (fewer than 5 congested days
after the action) is predicted correctly, and the error on net users recovered.

Writes validation.json next to the dataset; load_v3_dataset.py stores it.
"""

from __future__ import annotations

import argparse
import json
import random
import statistics
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "api"))

from smart_capex_api.v3_engine import CHRONIC_MIN_DAYS, recommend  # noqa: E402
from smart_capex_api.v3_io import read_cell_days, read_cells  # noqa: E402
from smart_capex_api.v3_sim import COEFFICIENT_RANGES, Simulator  # noqa: E402

TRUTH_RANGES = COEFFICIENT_RANGES
PRB_NOISE = 3.0


def _mean(values):
    values = [v for v in values if v is not None]
    return statistics.fmean(values) if values else None


def run(data: Path, seed: int, limit: int | None) -> dict:
    rng = random.Random(seed)
    configs = read_cells(data / "cells.csv")
    days = read_cell_days(data / "cell_day.csv.gz")
    _, recs = recommend(configs, days)
    sim = Simulator(configs, days)
    per: dict[str, dict[str, list]] = defaultdict(lambda: defaultdict(list))
    started = time.time()
    targets = [r for r in recs if r.action is not None]
    if limit:
        targets = targets[:limit]
    for r in targets:
        spec = sim.default_spec(r.cell_key, r.action.action_id, r.action.helpers)
        pred = sim.simulate(r.cell_key, spec)
        truth_co = {k: rng.uniform(*v) for k, v in TRUTH_RANGES.items()}
        true = sim.simulate(r.cell_key, spec, coefficients=truth_co)
        a = r.action.action_id
        bucket = per[a]
        bucket["converged"].append(pred.converged_days == len(pred.days))
        bucket["iterations"].append(pred.max_iterations)
        bucket["residual"].append(pred.max_residual)
        true_cells = {o.cell_key: o for o in true.cells}
        for o in pred.cells:
            t = true_cells.get(o.cell_key)
            if t is None or o.role not in ("target", "helper"):
                continue
            errs = []
            for p, q in zip(o.prb_after, t.prb_after, strict=False):
                if p is None or q is None:
                    continue
                observed = min(100.0, max(0.0, q + rng.gauss(0, PRB_NOISE)))
                errs.append(abs(p - observed))
            if errs:
                bucket[f"mae_{o.role}"].append(statistics.fmean(errs))
        solved_pred = pred.target_congested_after < CHRONIC_MIN_DAYS
        solved_true = true.target_congested_after < CHRONIC_MIN_DAYS
        bucket["solved_pred"].append(solved_pred)
        bucket["solved_agree"].append(solved_pred == solved_true)
        bucket["days_err"].append(abs(pred.target_congested_after - true.target_congested_after))
        bucket["ue_err"].append(
            abs(pred.net_users_recovered_month - true.net_users_recovered_month)
        )
        bucket["ue_true"].append(true.net_users_recovered_month)
        bucket["ue_pred"].append(pred.net_users_recovered_month)
    actions = {}
    for a, b in sorted(per.items()):
        n = len(b["converged"])
        ue_true = _mean(b["ue_true"]) or 0.0
        actions[a] = {
            "cases": n,
            "converged_share": round(sum(b["converged"]) / n, 4),
            "max_iterations": max(b["iterations"]),
            "max_residual": max(b["residual"]),
            "prb_mae_target": round(_mean(b["mae_target"]) or 0.0, 2),
            "prb_mae_helpers": round(_mean(b["mae_helper"]), 2) if b["mae_helper"] else None,
            "congested_days_mae": round(_mean(b["days_err"]), 2),
            "solved_predicted_share": round(sum(b["solved_pred"]) / n, 3),
            "solved_agreement": round(sum(b["solved_agree"]) / n, 3),
            "net_users_mae": round(_mean(b["ue_err"]), 2),
            "net_users_mean_true": round(ue_true, 2),
            "net_users_mean_predicted": round(_mean(b["ue_pred"]) or 0.0, 2),
        }
    every = [x for b in per.values() for x in b["solved_agree"]]
    conv = [x for b in per.values() for x in b["converged"]]
    return {
        "method": "hidden-coefficient sensitivity test (synthetic); not field accuracy",
        "seed": seed,
        "cases": len(every),
        "converged_share": round(sum(conv) / len(conv), 4) if conv else None,
        "solved_agreement": round(sum(every) / len(every), 3) if every else None,
        "prb_mae_target": round(
            _mean([x for b in per.values() for x in b["mae_target"]]) or 0.0, 2
        ),
        "truth_ranges": TRUTH_RANGES,
        "prb_noise": PRB_NOISE,
        "seconds": round(time.time() - started, 1),
        "actions": actions,
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--data", default=str(ROOT / "data" / "local" / "v3_synthetic"))
    p.add_argument("--seed", type=int, default=7)
    p.add_argument("--limit", type=int, help="only the first N ranked recommendations")
    args = p.parse_args()
    result = run(Path(args.data), args.seed, args.limit)
    out = Path(args.data) / "validation.json"
    out.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
