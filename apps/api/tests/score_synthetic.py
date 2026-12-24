"""How often the engine finds the planted action of the synthetic network.

uv run python -m netvision.synthetic /tmp/network
uv run python -m tests.score_synthetic /tmp/network
"""

from __future__ import annotations

import argparse
import csv
import json
from collections import Counter, defaultdict
from pathlib import Path

from netvision.load import read_cell_days, read_cells
from netvision.recommender import recommend


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("network", type=Path)
    data = p.parse_args().network

    configs = read_cells(data / "cells.csv")
    days = read_cell_days(data / "cell_day.csv.gz")
    congestion, recs = recommend(configs, days)

    with (data / "labels.csv").open(newline="", encoding="utf-8") as fh:
        labels = {row["cell_key"]: row["best_action"] for row in csv.DictReader(fh)}

    predicted = {}
    for r in recs:
        if r.exclusion:
            predicted[r.cell_key] = (
                "exclude_coverage" if r.exclusion == "coverage_limited" else "exclude_core"
            )
        elif r.action:
            predicted[r.cell_key] = r.action.action_id

    confusion: dict[str, Counter] = defaultdict(Counter)
    hit = 0
    for key, truth in labels.items():
        guess = predicted.get(key, "not_chronic")
        confusion[truth][guess] += 1
        hit += guess == truth
    chronic = [c for c in congestion.values() if c.chronic]
    summary = {
        "cells": len(configs),
        "cell_days": len(days),
        "chronic_cells": len(chronic),
        "p0": sum(c.priority == "P0" for c in chronic),
        "p1": sum(c.priority == "P1" for c in chronic),
        "recommendations": sum(r.action is not None for r in recs),
        "excluded": sum(r.exclusion is not None for r in recs),
        "actions": dict(Counter(r.action.action_id for r in recs if r.action).most_common()),
        "labelled_cells": len(labels),
        "labelled_correct": hit,
        "accuracy": round(hit / len(labels), 4) if labels else None,
        "per_action_recall": {
            truth: round(row[truth] / sum(row.values()), 3)
            for truth, row in sorted(confusion.items())
        },
        "confusion": {truth: dict(row.most_common()) for truth, row in sorted(confusion.items())},
    }
    print(json.dumps(summary, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
