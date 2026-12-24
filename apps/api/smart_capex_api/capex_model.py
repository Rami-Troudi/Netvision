"""Learned effect of two CAPEX actions on the PRB load of the cells around them.

Method: gradient boosted decision trees (LightGBM, Ke et al., NeurIPS 2017)
trained on measured before/after cases: 4G carriers added to a sector, and new
sites with neighbours closer than 1.5 km. It predicts the change of a cell's
monthly average PRB, and nothing else: no congested days, no throughput. It must
not be used for OPEX actions or for other CAPEX actions.

The trained trees and the cell KPIs they need are confidential and stay out of
this repository. ``CAPEX_MODEL_DIR`` points to a private folder with:

    model.json     feature order per model, model files, error measured in test
    <name>.txt     LightGBM models, averaged per action
    cells.csv      one row per cell: cell_key and its features before the action

Without that folder there is no prediction for these actions.
"""

from __future__ import annotations

import csv
import json
import logging
import math
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import numpy as np

from .v3_engine import BANDS_4G, CellConfig, angle_diff, bearing_deg, distance_m

logger = logging.getLogger(__name__)

LEARNED_ACTIONS = ("add_band", "new_site")
TRAINED_BANDS = {"L800": ("new_h", 10.0), "L1800": ("new_f", 20.0), "L2100": ("new_l", 15.0)}
"""Bands seen as added carriers in training: feature flag and usual bandwidth (MHz)."""
NEW_SITE_BANDS = ("L800", "L1800", "L2100")
NEW_SITE_MAX_M = 1_500.0
SITE_SPACING_M = 350.0
"""A new site is never proposed closer than this to an existing one."""
SAME_PLACE_M = 100.0
"""Sites closer than this share one place: they do not say how large an area is."""
"""The gain was only proven for neighbours closer than this."""
NEAREST_SITES = 6
UNREADABLE = "le modèle CAPEX de ce serveur est incomplet ou endommagé."


class PredictionUnavailable(Exception):
    """No prediction can be given; the message says why (shown to the user)."""


@dataclass(frozen=True)
class CapexCell:
    cell_key: str
    role: str
    prb_before: float
    prb_after: float | None
    """None when only a range can be given."""
    prb_after_range: tuple[float, float] | None = None


@dataclass(frozen=True)
class CapexPrediction:
    action_id: str
    target: str
    cells: list[CapexCell]
    error_points: float | None
    """Mean absolute PRB error in the test on unseen areas; None when never tested."""
    notes: list[str] = field(default_factory=list)
    validated: bool = True
    warnings: list[str] = field(default_factory=list)
    """Why this result deserves extra care."""
    busy_hour: bool = False
    """The PRB is the mean of the busiest hours, not an average over all hours."""
    throughput_kbps: tuple[float, float] | None = None
    active_users: tuple[float, float] | None = None
    """Of the target, before and after; None when not predicted."""
    throughput_error_percent: float | None = None
    active_error_percent: float | None = None
    """Average errors in the same test."""
    evidence: str | None = None
    """What backs the result, when it depends on more than the action and the technology."""
    helper_error_points: float | None = None
    """Average PRB error for the bands that receive the users."""


def load_trees(path: Path):
    """A LightGBM model file. LightGBM ends the whole process on a cut file, so check it first."""
    import lightgbm as lgb

    text = path.read_bytes()
    sizes = re.search(rb"^tree_sizes=([\d ]+)$", text, re.MULTILINE)
    start, end = text.find(b"Tree=0"), text.find(b"end of trees")
    if not sizes or start < 0 or sum(map(int, sizes[1].split())) != end - start:
        raise ValueError(f"{path.name} is not a complete LightGBM model")
    return lgb.Booster(model_str=text.decode("utf-8"))


class CapexModel:
    def __init__(self, folder: Path) -> None:
        meta = json.loads((folder / "model.json").read_text(encoding="utf-8"))
        self._models = {
            action: (
                list(m["features"]),
                [load_trees(folder / f) for f in m["files"]],
                float(m["test_error_points"]),
            )
            for action, m in meta["actions"].items()
        }
        if not all(boosters for _, boosters, _ in self._models.values()):
            raise ValueError("an action has no model file")
        self.period = str(meta["period"])
        with (folder / "cells.csv").open(newline="", encoding="utf-8") as fh:
            cells = {
                row.pop("cell_key"): {
                    k: x for k, v in row.items() if v and math.isfinite(x := float(v))
                }
                for row in csv.DictReader(fh)
            }
        self._cells = {key: kpi for key, kpi in cells.items() if "prb0" in kpi}

    def _predict(
        self, action_id: str, rows: Sequence[tuple[CellConfig, Mapping[str, float]]], target: str
    ) -> tuple[list[CapexCell], float]:
        try:
            features, boosters, error = self._models[action_id]
        except KeyError as exc:
            raise PredictionUnavailable(UNREADABLE) from exc
        # -1 stands for a missing value, as in training.
        x = np.array(
            [[{**self._cells[c.cell_key], **extra}.get(f, -1.0) for f in features]
             for c, extra in rows]
        )  # fmt: skip
        try:
            change = np.mean([b.predict(x) for b in boosters], axis=0)
        except Exception as exc:  # trees and feature list of two different models
            logger.exception("CAPEX model cannot predict %s", action_id)
            raise PredictionUnavailable(UNREADABLE) from exc
        cells = []
        for (c, _), d in zip(rows, change, strict=True):
            before = self._cells[c.cell_key]["prb0"]
            role = "target" if c.cell_key == target else "neighbour"
            after = min(100.0, max(0.0, before + float(d)))
            cells.append(CapexCell(c.cell_key, role, round(before, 1), round(after, 1)))
        cells.sort(key=lambda c: (c.role != "target", c.prb_after - c.prb_before))
        return cells, error

    def predict(
        self, configs: Sequence[CellConfig], target: str, action_id: str
    ) -> CapexPrediction:
        if action_id not in LEARNED_ACTIONS:
            raise ValueError(f"{action_id} is not covered by the CAPEX model")
        cell = next(c for c in configs if c.cell_key == target)
        if cell.technology != "4G":
            raise PredictionUnavailable("prédiction disponible pour la 4G uniquement.")
        if target not in self._cells:
            raise PredictionUnavailable(
                "cette cellule n’a pas les KPI mensuels nécessaires, ou sa charge est trop faible."
            )
        known = [c for c in configs if c.technology == "4G" and c.cell_key in self._cells]
        if action_id == "add_band":
            return self._add_band(configs, known, cell)
        return self._new_site(configs, known, cell)

    def _add_band(self, configs, known, cell: CellConfig) -> CapexPrediction:
        present = {c.band for c in configs if c.site_id == cell.site_id and c.technology == "4G"}
        band = next((b for b in BANDS_4G if b not in present), None)
        if band not in TRAINED_BANDS:
            raise PredictionUnavailable("aucun cas réel d’ajout de cette bande pour apprendre.")
        flag, bandwidth = TRAINED_BANDS[band]
        extra = {"new_f": 0.0, "new_h": 0.0, "new_j": 0.0, "new_l": 0.0, "newsec": 1.0}
        extra |= {flag: 1.0, "bwnew": bandwidth}
        rows = [(c, extra) for c in known if (c.site_id, c.sector) == (cell.site_id, cell.sector)]
        cells, error = self._predict("add_band", rows, cell.cell_key)
        note = f"nouvelle porteuse {band} ({bandwidth:.0f} MHz) sur le secteur"
        return CapexPrediction("add_band", cell.cell_key, cells, error, [note, self._note()])

    def _new_site(self, configs, known, cell: CellConfig) -> CapexPrediction:
        sites = {c.site_id: (c.longitude, c.latitude) for c in configs}
        away, lon, lat = new_site_places(cell, sites.values())[0]
        if away >= NEW_SITE_MAX_M:
            raise PredictionUnavailable(
                "le nouveau site serait à plus de 1,5 km, où le gain n’est pas prouvé."
            )
        ranked = sorted((distance_m(lon, lat, *p), s) for s, p in sites.items())[:NEAREST_SITES]
        place = {s: (d, r) for r, (d, s) in enumerate(ranked) if d < NEW_SITE_MAX_M}
        flags = {TRAINED_BANDS[x][0]: 1.0 for x in NEW_SITE_BANDS} | {"new_j": 0.0}
        rows = []
        for c in known:
            if c.site_id in place:
                dist, rank = place[c.site_id]
                off = angle_diff(c.azimuth_deg, bearing_deg(c.longitude, c.latitude, lon, lat))
                rows.append((c, {**flags, "dist": dist, "off": off, "rank": float(rank)}))
        if not any(c.cell_key == cell.cell_key for c, _ in rows):
            raise PredictionUnavailable("la cellule n’est pas parmi les plus proches du site.")
        cells, error = self._predict("new_site", rows, cell.cell_key)
        note = f"nouveau site {' + '.join(NEW_SITE_BANDS)} à {away:.0f} m devant la cellule"
        return CapexPrediction("new_site", cell.cell_key, cells, error, [note, self._note()])

    def _note(self) -> str:
        return f"KPI de départ : {self.period}"


def new_site_places(
    cell: CellConfig, sites: Iterable[tuple[float, float]]
) -> list[tuple[float, float, float]]:
    """Distance, longitude and latitude of the places in front of a cell for a new site.

    The farthest comes first. All keep SITE_SPACING_M from every one of the ``sites``.
    """
    sites = list(sites)
    away = [distance_m(cell.longitude, cell.latitude, *site) for site in sites]
    nearest = min((d for d in away if d >= SAME_PLACE_M), default=0.0)
    ahead = math.radians(cell.azimuth_deg)
    east = 111_320.0 * math.cos(math.radians(cell.latitude))
    found = []
    for distance in sorted({SITE_SPACING_M, *(part * nearest for part in (0.5, 0.7, 0.9))})[::-1]:
        lon = cell.longitude + distance * math.sin(ahead) / east
        lat = cell.latitude + distance * math.cos(ahead) / 111_320.0
        # One metre less: the two distances round the earth differently.
        if min(distance_m(lon, lat, *site) for site in sites) >= SITE_SPACING_M - 1:
            found.append((distance, lon, lat))
    if not found:
        raise PredictionUnavailable(
            f"aucun emplacement à {SITE_SPACING_M:.0f} m ou plus des sites existants."
        )
    return found


@lru_cache(maxsize=2)
def _load(folder: str) -> CapexModel:
    return CapexModel(Path(folder))


def capex_model(folder: str) -> CapexModel:
    """The model of a private folder, read once. Raises when none is installed."""
    # A folder made for a synthetic dataset holds the OPEX trees only, without cells.csv.
    if not folder or not all((Path(folder) / f).is_file() for f in ("model.json", "cells.csv")):
        raise PredictionUnavailable("le modèle CAPEX n’est pas installé sur ce serveur.")
    try:
        return _load(folder)
    except Exception as exc:  # the folder is filled by hand: anything can be wrong in it
        logger.exception("CAPEX model folder cannot be read")
        raise PredictionUnavailable(UNREADABLE) from exc
