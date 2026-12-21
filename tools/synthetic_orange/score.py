"""Score the V3 Radio recommender against the generator's hidden truth.

    DATABASE_URL=postgresql://... python score.py --data <generated dir> [--out score.json]

The truth files (truth/scenarios.csv, truth/actions.csv) are never read by the
recommender; this script only compares its output with them:

* detection: planted congested cells flagged chronic (recall) and chronic cells
  that were planted (precision); decoys must be excluded, not recommended;
* action: the primary action against the planted best action, exactly and by
  family (downtilt ~ power reduction, neighbour offload ~ facing uptilt), since
  the generator picks within those pairs at random;
* recovery: the expected recovery rate and UE recovered against the truth for
  the planted best action.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import json
import os
import statistics
from collections import Counter, defaultdict
from pathlib import Path

import asyncpg

FAMILY = {"downtilt": "beam", "power_reduction": "beam", "neighbour_offload": "neighbour", "facing_uptilt": "neighbour"}


def family(action: str) -> str:
    return FAMILY.get(action, action)


def read_csv(path: Path) -> list[dict]:
    with path.open(encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


async def fetch(revision: str | None):
    conn = await asyncpg.connect(os.environ["DATABASE_URL"])
    try:
        revision = revision or await conn.fetchval("SELECT revision FROM orange_meta.active_publication")
        assess = await conn.fetch(
            """SELECT c.cell_name, a.chronic, a.congested_days, a.core_limited, a.coverage_limited, a.overshoot, a.priority
                 FROM orange.radio_cell_assessment a JOIN orange.cell c USING (revision, cell_key)
                WHERE a.revision=$1""", revision)
        recs = await conn.fetch(
            """SELECT c.cell_name, r.action, r.is_primary, r.recovery_rate, r.ue_recovered
                 FROM orange.radio_recommendation r JOIN orange.cell c USING (revision, cell_key)
                WHERE r.revision=$1""", revision)
        return revision, assess, recs
    finally:
        await conn.close()


def score(data: Path, revision, assess, recs) -> dict:
    scen = {r["cell_name"]: r for r in read_csv(data / "truth" / "scenarios.csv")}
    truth_actions = defaultdict(dict)
    for r in read_csv(data / "truth" / "actions.csv"):
        truth_actions[r["cell_name"]][r["action"]] = r
    a_by = {r["cell_name"]: r for r in assess}
    primary = {r["cell_name"]: r for r in recs if r["is_primary"]}
    eligible = defaultdict(set)
    for r in recs:
        eligible[r["cell_name"]].add(r["action"])

    planted = {k: v for k, v in scen.items() if v["scenario"] != "core_limited_decoy" and int(v["congested_days_planted"] or 0) >= 5}
    decoys = {k for k, v in scen.items() if v["scenario"] == "core_limited_decoy"}
    chronic = {k for k, v in a_by.items() if v["chronic"]}
    found = planted.keys() & chronic
    recall = len(found) / len(planted) if planted else None
    precision = len(chronic & set(scen)) / len(chronic) if chronic else None

    exact = fam = 0
    confusion = defaultdict(Counter)
    best_in_eligible = 0
    rate_err, ue_ratio = [], []
    for name in found:
        best = planted[name]["best_action"]
        p = primary.get(name)
        got = p["action"] if p else "excluded"
        confusion[planted[name]["scenario"]][got] += 1
        exact += got == best
        fam += family(got) == family(best)
        best_in_eligible += best in eligible[name]
        t = truth_actions[name].get(best)
        if p and t and family(got) == family(best):
            rate_err.append(abs(p["recovery_rate"] - float(t["recovery_fraction"])))
            if p["ue_recovered"] and float(t["ue_recovered"]) > 0:
                ue_ratio.append(p["ue_recovered"] / float(t["ue_recovered"]))
    n = len(found)
    decoy_rec = sum(1 for d in decoys if d in primary)
    return {
        "revision": revision,
        "detection": {"planted_congested": len(planted), "found_chronic": n, "recall": round(recall, 3) if recall is not None else None,
                      "chronic_cells": len(chronic), "precision_vs_planted": round(precision, 3) if precision is not None else None},
        "decoys": {"total": len(decoys), "flagged_core_limited": sum(1 for d in decoys if a_by.get(d) and a_by[d]["core_limited"]),
                   "recommended": decoy_rec},
        "action": {"exact": round(exact / n, 3) if n else None, "family": round(fam / n, 3) if n else None,
                   "best_among_eligible": round(best_in_eligible / n, 3) if n else None,
                   "confusion": {k: dict(v) for k, v in sorted(confusion.items())}},
        "recovery": {"mean_abs_rate_error": round(statistics.mean(rate_err), 3) if rate_err else None,
                     "median_ue_ratio": round(statistics.median(ue_ratio), 3) if ue_ratio else None},
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--revision")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    result = score(args.data, *asyncio.run(fetch(args.revision)))
    text = json.dumps(result, indent=1)
    print(text)
    if args.out:
        args.out.write_text(text, encoding="utf-8")


if __name__ == "__main__":
    main()
