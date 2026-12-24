"""How many users a cell keeps when an antenna changes, from radio physics alone.

Every point around the site is served by the strongest cell of the band. The signal of
a cell is its power, minus the path loss of 3GPP TR 36.942 (37.6 dB per decade of
distance), minus the losses of the antenna pattern: 65 degrees wide (TR 36.942) and
10 degrees high (TR 36.814). A change of tilt or power moves the border between cells, and with it
the users. Flat ground, no buildings, and no value fitted on measurements.

Where the users stand is not known, so two cases are computed: spread evenly over the
ground, and spread evenly over the distance to the site, which puts more of them close
to it. The two results are the ends of the range.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence

import numpy as np

from .capex_model import PredictionUnavailable
from .v3_engine import CellConfig

SLOPE_DB = 37.6
WIDTH_DEG = 65.0
HEIGHT_DEG = 10.0
SIDE_LOSS_DB = 20.0
MOST_LOSS_DB = 25.0
MIN_DISTANCE_M = 35.0
USER_HEIGHT_M = 1.5
POINTS = 1200
MIN_POINTS = 25
"""A cell that serves fewer points has no area to speak of in this model."""
MIN_SITES = 3
MAX_SITES = 10
SAME_PLACE_M = 100.0
"""Sites closer than this share one place: they do not say how large the area is."""


def _signal(cell: CellConfig, x: np.ndarray, y: np.ndarray, at: tuple[float, float]) -> np.ndarray:
    dx, dy = x - at[0], y - at[1]
    distance = np.maximum(np.hypot(dx, dy), MIN_DISTANCE_M)
    aside = (np.degrees(np.arctan2(dx, dy)) - cell.azimuth_deg + 180) % 360 - 180
    below = np.degrees(np.arctan((cell.height_m - USER_HEIGHT_M) / distance))
    loss = np.minimum(12 * (aside / WIDTH_DEG) ** 2, SIDE_LOSS_DB)
    loss = loss + np.minimum(12 * ((below - cell.tilt_deg) / HEIGHT_DEG) ** 2, SIDE_LOSS_DB)
    return cell.power_dbm - SLOPE_DB * np.log10(distance) - np.minimum(loss, MOST_LOSS_DB)


def users_kept(
    configs: Iterable[CellConfig], target: CellConfig, changed: CellConfig
) -> tuple[float, float]:
    """Users of ``target`` after / before, lowest and highest of the two cases.

    ``changed`` is the target itself or another cell, with its new tilt or power.
    """
    lat = math.radians(target.latitude)

    def place(c: CellConfig) -> tuple[float, float]:
        east = math.radians(c.longitude - target.longitude) * math.cos(lat)
        return 6_371_000 * east, 6_371_000 * math.radians(c.latitude - target.latitude)

    band = [c for c in configs if (c.technology, c.band) == (target.technology, target.band)]
    distance = {c.site_id: math.hypot(*place(c)) for c in band if c.site_id != target.site_id}
    near = sorted(distance, key=lambda site: (distance[site], site))[:MAX_SITES]
    apart = [distance[site] for site in near if distance[site] >= SAME_PLACE_M]
    if len(apart) < MIN_SITES:
        raise PredictionUnavailable("trop peu de sites voisins sur cette bande.")
    kept = {target.site_id, *near}
    if all(c.cell_key != changed.cell_key for c in band):
        raise PredictionUnavailable("la cellule en face n’utilise pas la même bande.")
    # Two carriers of one sector cover the same ground: one stands for both.
    sectors = {(c.site_id, c.sector): c for c in band if c.site_id in kept}
    for c in band:
        if c.cell_key in (changed.cell_key, target.cell_key):
            sectors[c.site_id, c.sector] = c
    cells = list(sectors.values())

    # Points spread evenly over a disc (golden angle), wide enough to reach the neighbours.
    radius = min(max(1.6 * apart[0], 600.0), 15_000.0)
    n = np.arange(POINTS)
    r, angle = radius * np.sqrt((n + 0.5) / POINTS), np.radians(n * 137.508 % 360)
    x, y = r * np.sin(angle), r * np.cos(angle)

    def served(which: Sequence[CellConfig]) -> np.ndarray:
        signal = np.stack([_signal(c, x, y, place(c)) for c in which])
        return signal.argmax(0) == [c.cell_key for c in which].index(target.cell_key)

    before = served(cells)
    if before.sum() < MIN_POINTS:
        raise PredictionUnavailable("le modèle radio ne donne presque aucune zone à cette cellule.")
    after = served([changed if c.cell_key == changed.cell_key else c for c in cells])
    ratios = [
        float(weight[after].sum() / weight[before].sum())
        for weight in (np.ones(POINTS), 1 / np.maximum(r, 50.0))
    ]
    return min(ratios), max(ratios)
