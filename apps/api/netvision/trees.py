"""The trained load models: gradient boosted trees with linear leaves.

Trained with LightGBM (Ke et al., NeurIPS 2017; linear leaves: Shi, Li and Li, IJCAI
2019) and kept in ``trees.json`` as plain numbers, so nothing but numpy is needed here.
A node sends a row left when its feature is at or below the threshold. A leaf holds a
constant and one coefficient per feature. The leaves of all the trees are added up.

``prb_4g`` corrects the processor sharing queue. ``prb_5g`` is the change of PRB in
points. The others are ln(after / before) of the user throughput and the active users.
"""

from __future__ import annotations

import json
import math
from collections.abc import Sequence
from functools import lru_cache
from pathlib import Path

import numpy as np

ON_TOP_OF_QUEUE = {"prb_4g"}


class Trees:
    """The trees of one output, as arrays: one line per tree."""

    def __init__(self, features: Sequence[str], trees: Sequence[dict]) -> None:
        self.features = list(features)
        nodes = max(len(t["feature"]) for t in trees)
        leaves = max(len(t["leaf"]) for t in trees)

        def table(name: str, kind: type) -> np.ndarray:
            return np.array([[*t[name], *[0] * (nodes - len(t[name]))] for t in trees], kind)

        self._feature, self._threshold = table("feature", int), table("threshold", float)
        self._left, self._right = table("left", int), table("right", int)
        self._leaf = np.zeros((len(trees), leaves, 1 + len(self.features)))
        for i, tree in enumerate(trees):
            self._leaf[i, : len(tree["leaf"])] = tree["leaf"]
        self._start = np.array([0 if t["feature"] else -1 for t in trees])

    def predict(self, rows: np.ndarray) -> np.ndarray:
        tree = np.arange(len(self._start))[:, None]
        line = np.arange(len(rows))[None, :]
        at = np.repeat(self._start[:, None], len(rows), axis=1)
        while (at >= 0).any():
            node = np.maximum(at, 0)
            low = rows[line, self._feature[tree, node]] <= self._threshold[tree, node]
            down = np.where(low, self._left[tree, node], self._right[tree, node])
            at = np.where(at >= 0, down, at)
        leaf = self._leaf[tree, -at - 1]
        return (leaf[..., 0] + (leaf[..., 1:] * rows).sum(-1)).sum(0)


@lru_cache(maxsize=1)
def _models() -> dict[str, Trees]:
    text = Path(__file__).with_name("trees.json").read_text(encoding="utf-8")
    return {name: Trees(m["features"], m["trees"]) for name, m in json.loads(text).items()}


def change(
    output: str, prb: float, ratios: Sequence[float], throughput: float = 1.0, users: float = 1.0
) -> list[float]:
    """Effect of multiplying the users of a cell by each ratio, at its busy hour.

    ``prb`` in percent, ``throughput`` in kbps and ``users`` (active) before the change.
    """
    model = _models()[output]
    p = min(max(prb / 100, 0.001), 0.995)
    rows, queue = [], []
    for ratio in ratios:
        active = p / (1 - p) * ratio
        x = {
            "one": min(prb * ratio, 100.0) - prb,
            "rrc_d": math.log(ratio),
            "prb0": prb,
            "ps": 100 * active / (1 + active) - prb,
            "lt0": math.log(throughput),
            "la0": math.log(users),
        }
        rows.append([x[f] for f in model.features])
        queue.append(x["ps"] if output in ON_TOP_OF_QUEUE else 0.0)
    return [float(v) for v in model.predict(np.array(rows)) + queue]
