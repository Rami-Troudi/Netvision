"""Shared helpers for the synthetic Orange-like network generator.

Everything here is generic: the numbers that shape the data come from a private
targets.json holding aggregate statistics only.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from scipy.special import ndtr, ndtri

TECHS = ("4G_FDD", "4G_TDD", "5G")
FDD_BANDS = ("f", "h", "j", "l")
TDD_BANDS = ("g", "k", "p")
NR_BANDS = ("a", "b", "c", "e")
# Invented NetVision frequency-layer keys for each band letter.
BAND_LAYER = {"f": "l800", "h": "l1800", "j": "l1800", "l": "l2100", "g": "ltetdd", "k": "ltetdd",
              "p": "ltetdd", "a": "nr700", "b": "nr1800", "c": "nr3500", "e": "nr3500"}
D1 = {"4G": (3000.0, 2.5, 80.0), "5G": (10000.0, 2.5, 80.0)}


def load_targets(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def tech_family(tech: str) -> str:
    return "5G" if tech == "5G" else "4G"


class QuantileFn:
    """Piecewise-linear inverse CDF through published quantiles, with gentle tails."""

    def __init__(self, levels, values, lower: float | None = 0.0, upper: float | None = None):
        levels = list(levels)
        values = [float(v) for v in values]
        lo_tail = values[0] - 0.4 * (values[1] - values[0])
        hi_tail = values[-1] + 1.2 * (values[-1] - values[-2])
        if lower is not None:
            lo_tail = max(lower, lo_tail)
        if upper is not None:
            hi_tail = min(upper, hi_tail)
        self.levels = np.array([0.0, *levels, 1.0])
        self.values = np.array([min(lo_tail, values[0]), *values, max(hi_tail, values[-1])])

    def __call__(self, u: np.ndarray) -> np.ndarray:
        return np.interp(u, self.levels, self.values)

    def cdf(self, x: np.ndarray) -> np.ndarray:
        return np.interp(x, self.values, self.levels)


def rank_gauss(x: np.ndarray) -> np.ndarray:
    """Map values to standard normal scores by rank (ties broken by order)."""
    flat = x.ravel()
    order = np.argsort(flat, kind="stable")
    ranks = np.empty(flat.size, dtype=np.float64)
    ranks[order] = (np.arange(flat.size) + 0.5) / flat.size
    return ndtri(ranks).reshape(x.shape).astype(np.float32)


def phi(z: np.ndarray) -> np.ndarray:
    return ndtr(z)


def spearman_to_pearson(rho_s: np.ndarray) -> np.ndarray:
    return 2.0 * np.sin(np.pi * rho_s / 6.0)


def nearest_psd(matrix: np.ndarray) -> np.ndarray:
    values, vectors = np.linalg.eigh((matrix + matrix.T) / 2)
    values = np.clip(values, 1e-4, None)
    fixed = vectors @ np.diag(values) @ vectors.T
    d = np.sqrt(np.diag(fixed))
    return fixed / np.outer(d, d)


def pick(rng: np.random.Generator, shares: dict[str, float], size=None):
    keys = list(shares)
    p = np.array([shares[k] for k in keys], dtype=float)
    return rng.choice(keys, size=size, p=p / p.sum())


def lonlat_to_km(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    lat0 = math.radians(34.0)
    return np.column_stack([lon * 111.32 * math.cos(lat0), lat * 110.57])


def spearman(a: np.ndarray, b: np.ndarray) -> float:
    mask = np.isfinite(a) & np.isfinite(b)
    if mask.sum() < 10:
        return float("nan")
    ra = np.argsort(np.argsort(a[mask])).astype(float)
    rb = np.argsort(np.argsort(b[mask])).astype(float)
    return float(np.corrcoef(ra, rb)[0, 1])
