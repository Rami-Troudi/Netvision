"""The simulators: what each action does to the load of a cell, and what backs it.

* Balancing between the bands of a 4G sector, and offload of a 4G cell to its
  neighbours: you give the share of the cell's users that leaves. Gradient boosted
  trees with linear leaves (LightGBM, Ke et al., NeurIPS 2017; Shi, Li and Li, IJCAI
  2019) give the new busy-hour PRB of the cell that loses the users, and of the bands
  of the sector that receive them. They start from the processor sharing queue, active
  users = load / (1 - load). For offload, two more sets give the user throughput and
  the active users of the cell; in balancing these were not proven, so they are left out.
* Offload in 5G: the same kind of trees, for PRB and throughput. Active users follow
  the users that stay. For a synthetic dataset on a server without the trees: load in
  proportion to users, after the load equation of Siomina and Yuan (arXiv 1201.4116),
  which has no fitted value. It is then returned as not validated.
  All were tested on areas left out, inside the limits that the folder gives. Outside
  them, or when the trees give an effect in the wrong direction, there is no number.
  The load added to neighbour sites could not be tested: it is an estimate of the radio
  model of ``antenna_model``, which finds where the users that leave go.
* Balancing and offload in 4G without the trees: two load formulas without any fitted
  value. A cell that loses users is loaded while at least one user is active, and the
  number of active users is Poisson (M/G/infinity queue, Takacs, 1962): load =
  1 - exp(-active users). A band that gains users follows the processor sharing queue.
  Always returned as not validated, without an error or a range.
* Downtilt, power and uptilt of the facing cell: the radio model of ``antenna_model``
  gives the users that stay, and the load formulas give the new PRB. Always a range,
  returned as not validated: no dated change was available to check it, and comparing
  real sectors could not confirm it. So the range always includes no change.
* Added band, sector and site, when the learned CAPEX model is not installed: the users
  spread over the bandwidths of the sector, or the radio model with the new cells. The
  added band and the new site closer than 1.5 km did better than no change on real cases,
  the others are not confirmed.
* Balancing in 5G: the same formulas as in 4G and load in proportion to users, which
  give the two ends of a range. Never checked on real cases.

The trees and the KPIs are confidential. They are read
from the same private folder as the CAPEX model (``CAPEX_MODEL_DIR``):

    model.json          "opex": "busy_hour_4g" ("prb_v2", "ln_throughput" and
                        "ln_active": features and files; limits per action;
                        "min_gain_factor_v2", "errors_v2", "range_9_in_10" and
                        "below_80"), "busy_hour_5g" ("prb", "ln_throughput" and the
                        limits, errors and range of "neighbour_offload")
    <name>.txt          LightGBM models
    busy_cells_4g.csv   cell_key, prb0, usr0, act0, thr0: PRB, connected users,
                        active users and throughput (kbps) of the 4G cells, mean
                        of the cell's own 4 busiest hours
    busy_bands_4g.csv   the same with a sector_key, mean of the 4 busiest hours of
                        the sector
    busy_cells_5g.csv   the same for the 5G cells, with their band

For a synthetic dataset the CSV files are not used: the KPIs are the means of the
cell's own days in the dataset, which has one busy hour a day. A real dataset does
this only for the formulas, on a server without the trees: the trees expect KPIs
that are defined in another way.

Every number of the private folder reaches the page only as a result, an error or a
limit; none is written here.
"""

from __future__ import annotations

import csv
import json
import logging
import math
from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field, replace
from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np

from .antenna_model import (
    MOST_OFFSET_DB,
    Bands,
    Moves,
    ServiceArea,
    best_new_sector,
    best_new_site,
)
from .capex_model import CapexCell, CapexPrediction, PredictionUnavailable, load_trees
from .v3_engine import (
    ACTION_PRIORS,
    BANDS_4G,
    CHRONIC_MIN_DAYS,
    TRIAL_POWER_DB,
    TRIAL_TILT_DEG,
    CellConfig,
    CellDay,
    distance_m,
    evidence,
)

logger = logging.getLogger(__name__)

OPEX_ACTIONS = tuple(a for a, prior in ACTION_PRIORS.items() if prior[0] == "OPEX")
NOT_INSTALLED = "le modèle OPEX entraîné n’est pas installé sur ce serveur."
UNREADABLE = "le modèle OPEX de ce serveur est incomplet ou endommagé."
NO_KPI = "cette cellule n’a pas les KPI nécessaires."
TOO_LIGHT = "la charge de cette cellule est trop faible."
WRONG_SIGN = "le modèle ne trouve pas d’effet net dans le sens attendu pour cette cellule."
HIGH_PRB = 80.0
MIN_PRB_FORMULA = 10.0
MIN_SHARE_FORMULA = 0.10
MAX_SHARE_FORMULA = 0.70
"""Limits of the formulas, when no folder gives those of the real cases. They are a
choice, not a measurement: the shares that the simulator of the page lets you enter."""
FORMULA_4G: dict[str, Any] = {
    "neighbour_offload": {
        "min_prb0": MIN_PRB_FORMULA,
        "min_share": MIN_SHARE_FORMULA,
        "max_share": MAX_SHARE_FORMULA,
    },
    "interband_balancing": {
        "min_prb0": MIN_PRB_FORMULA,
        "max_loss": MAX_SHARE_FORMULA,
        "min_gain_factor": 1.1,
        "max_gain_factor": 2.0,
    },
    "below_80": {
        "target_prb": HIGH_PRB,
        "safer_kept_factor": None,
        "min_prb0": HIGH_PRB,
        "min_share": MIN_SHARE_FORMULA,
        "max_share": MAX_SHARE_FORMULA,
        "share_step": 0.01,
    },
}
"""The same entries as the folder has for 4G, without errors and ranges."""
ANTENNA_ACTIONS = ("downtilt", "tilt_power", "uptilt_facing")
CAPEX_ACTIONS = tuple(a for a, prior in ACTION_PRIORS.items() if prior[0] == "CAPEX")
NEW_BAND_MHZ = {"L800": 10.0, "L1800": 20.0, "L2100": 15.0, "L2600": 20.0}
"""Usual bandwidth of an added 4G carrier."""
RECEIVERS_SHOWN = 6
MORE_POWER = (
    "Plus de puissance attire des utilisateurs : la charge de cette cellule monte. Pour la "
    "soulager, baissez la puissance."
)
FIXED_BEAM = "En 5G, le modèle radio suppose un faisceau fixe."
ERROR_ON_4_HOURS = (
    "L’erreur a été mesurée sur les 4 heures les plus chargées, pas sur une heure de pointe "
    "par jour comme ici."
)
SECTOR_FULL = (
    f"Une autre bande du secteur est, ou passerait, au-dessus de {HIGH_PRB:.0f} % de PRB : "
    "l’équilibrage seul ne suffit pas pour ce secteur."
)
MIN_ACTIVE = 0.05
"""Below this many active users, throughput and active users have no prediction."""
PRB_FEATURES = {"one", "rrc_d", "prb0", "ps"}
QOS_FEATURES = PRB_FEATURES | {"lt0", "la0"}
"""Inputs that the trees may use, see ``_busy_change``."""
SYNTHETIC_BANDS_5G = {"N3500": "n78"}
"""3GPP names of the 5G bands of the synthetic network."""

Kpis = dict[str, dict[str, float]]
"""prb0, usr0, act0 and thr0 by cell key."""


@dataclass(frozen=True)
class CellInputs:
    """KPIs before the action, for each method."""

    cells_4g: Kpis = field(default_factory=dict)
    bands_4g: Kpis = field(default_factory=dict)
    cells_5g: Kpis = field(default_factory=dict)
    sector_of: dict[str, str] = field(default_factory=dict)
    band_5g: dict[str, str] = field(default_factory=dict)
    days: int | None = None
    """Days of KPIs of the cell in the dataset; None when they come from the private folder."""
    synthetic: bool = False
    full: frozenset[str] = frozenset()
    """Cells of the dataset congested on too many days to take more users."""


@dataclass(frozen=True)
class Step:
    """One action with its setting."""

    action_id: str
    share: float | None = None
    tilt_delta_deg: float | None = None
    power_delta_db: float | None = None
    facing: str | None = None
    """The cell to uptilt."""


@dataclass(frozen=True)
class Effect:
    """Where the users go with one action, what was done, and what backs it if that depends."""

    moves: Moves
    done: str
    warnings: list[str] = field(default_factory=list)
    evidence: str | None = None


@dataclass(frozen=True)
class Spread:
    """Where 9 test cases in 10 fall: points around the result, by PRB before the action."""

    edges: tuple[float, ...]
    points: tuple[float | None, ...]

    def at(self, prb: float) -> float | None:
        # "Over 80" starts after 80, like the congestion rule and the errors.
        return self.points[sum(prb > edge for edge in self.edges)]


@dataclass(frozen=True)
class ShareNeeded:
    """Share of the users that must leave a cell for its PRB to go below 80 %."""

    needed: float | None
    """None when no share up to ``most`` is enough."""
    safer: float | None
    """None when it is above ``most``."""
    most: float | None
    """Largest share that can be predicted here."""
    sector_full: bool = False
    """Balancing: another band is above 80 % PRB, or would go above it."""


def dataset_kpis(days: Iterable[CellDay]) -> Kpis:
    """Means of a cell over its days, without the missing values.

    A dataset has one busy hour a day. It has no connected users: active users stand
    for them in usr0, which only weighs the bands of a sector against each other. A
    cell without any PRB is left out, a KPI without any value is NaN.
    """
    values: dict[str, dict[str, list[float]]] = {}
    for d in days:
        cell = values.setdefault(d.cell_key, {"prb0": [], "act0": [], "thr0": []})
        for name, value in (("prb0", d.prb), ("act0", d.users), ("thr0", d.throughput_kbps)):
            if value is not None and math.isfinite(value):
                cell[name].append(value)
    means = {
        key: {name: sum(v) / len(v) if v else math.nan for name, v in cell.items()}
        for key, cell in values.items()
        if cell["prb0"]
    }
    return {key: {**kpi, "usr0": kpi["act0"]} for key, kpi in means.items()}


def dataset_inputs(
    configs: Sequence[CellConfig], days: Iterable[CellDay], target: str, synthetic: bool
) -> CellInputs:
    """The inputs of a cell, of its site and of the sites around it from the dataset itself."""
    cells = {c.cell_key: c for c in configs}
    days = [d for d in days if d.cell_key in cells]
    kpis = dataset_kpis(days)
    kpis_4g = {k: v for k, v in kpis.items() if cells[k].technology == "4G"}
    over = Counter(d.cell_key for d in days if d.prb is not None and d.prb > HIGH_PRB)
    return CellInputs(
        cells_4g=kpis_4g,
        # Without users a band has no weight in its sector.
        bands_4g={k: v for k, v in kpis_4g.items() if not math.isnan(v["usr0"])},
        cells_5g={k: v for k, v in kpis.items() if cells[k].technology == "5G"},
        sector_of={k: f"{c.site_id}/{c.sector}" for k, c in cells.items() if c.technology == "4G"},
        band_5g={
            k: SYNTHETIC_BANDS_5G.get(c.band, c.band)
            for k, c in cells.items()
            if c.technology == "5G"
        },
        days=sum(d.cell_key == target and d.prb is not None for d in days),
        synthetic=synthetic,
        full=frozenset(k for k, n in over.items() if n >= CHRONIC_MIN_DAYS),
    )


class OpexModel:
    """What a private folder holds, each method on its own: one missing file stops one method.

    ``own_kpis`` is False for a synthetic dataset: the CSV files are then not read.
    """

    def __init__(self, folder: Path | None, own_kpis: bool = True) -> None:
        self._folder = folder
        self._own_kpis = own_kpis
        self._missing: dict[str, str] = {}
        """Why a method has no model."""
        self.inputs = CellInputs()
        opex = self._load("meta", self._read_meta, {}) or {}
        self._trees: dict[str, tuple[list[str], list[Any], str | None]] = {}
        self._busy = self._load("busy", self._read_busy, opex)
        self._nr = self._load("5G", self._read_5g, opex)

    def _load(self, method: str, read: Callable[[dict[str, Any]], Any], opex: dict[str, Any]):
        if method != "meta" and "meta" in self._missing:
            self._missing[method] = self._missing["meta"]
            return None
        try:
            return read(opex)
        except PredictionUnavailable as exc:
            self._missing[method] = str(exc)
        except Exception:  # any damaged file: no prediction, never a failed request
            logger.exception("OPEX model: %s cannot be read", method)
            self._missing[method] = UNREADABLE
        return None

    def _read_meta(self, _: dict[str, Any]) -> dict[str, Any]:
        if self._folder is None or not (self._folder / "model.json").is_file():
            raise PredictionUnavailable(NOT_INSTALLED)
        meta = json.loads((self._folder / "model.json").read_text(encoding="utf-8"))
        # A folder made before these methods has no entry for them.
        opex = dict(meta.get("opex") or {})
        return opex

    def _read_trees(self, name: str, entry: dict[str, Any], known: set[str]) -> None:
        """``start``: the input that the trees correct, when they do not give the whole change."""
        features, start = list(entry["features"]), entry.get("start")
        boosters = [load_trees(self._folder / f) for f in entry["files"]]
        if not boosters or not known.issuperset(features) or (start and start not in known):
            raise ValueError(f"{name}: no trees, or unknown features")
        if any(b.num_feature() != len(features) for b in boosters):
            raise ValueError(f"{name}: the trees expect other features")
        self._trees[name] = (features, boosters, start)

    def _read_5g(self, opex: dict[str, Any]) -> dict[str, Any]:
        busy = _entry(opex, "busy_hour_5g")
        block = _entry(busy, "neighbour_offload")
        names = ("min_prb0", "max_prb0", "min_users", "min_share", "max_share")
        names += ("max_share_over_80", "test_error_points", "test_error_points_over_80")
        names += ("test_cells_over_80", "throughput_percent", "throughput_percent_over_80")
        names += ("active_percent",)
        limits: dict[str, Any] = {k: _number(block, k) for k in names}
        limits["bands"] = [str(b) for b in block["bands"]]
        limits["bands_over_80"] = [str(b) for b in block["bands_over_80"]]
        limits["range"] = _read_range(block["range_9_in_10"], "losing")
        self._read_trees("prb_5g", busy["prb"], PRB_FEATURES)
        self._read_trees("ln_throughput_5g", busy["ln_throughput"], QOS_FEATURES)
        if self._own_kpis:
            band_5g: dict[str, str] = {}
            cells = _read_cells(self._folder / "busy_cells_5g.csv", band_5g, "band")
            self.inputs = replace(self.inputs, cells_5g=cells, band_5g=band_5g)
        return limits

    def _read_busy(self, opex: dict[str, Any]) -> dict[str, Any]:
        busy = _entry(opex, "busy_hour_4g")
        _entry(busy, "prb_v2")  # an older folder: not installed, rather than damaged
        balancing = ("min_prb0", "max_loss", "max_gain_factor")
        errors = ("offload", "offload_over_80", "giving", "giving_over_80", "receiving")
        errors += ("throughput_percent", "throughput_percent_over_80", "active_percent")
        below = ("target_prb", "safer_kept_factor", "min_prb0", "min_share", "max_share")
        limits: dict[str, Any] = {
            "neighbour_offload": {
                k: _number(busy["neighbour_offload"], k)
                for k in ("min_prb0", "min_share", "max_share")
            },
            "interband_balancing": {k: _number(busy["interband_balancing"], k) for k in balancing},
            "errors": {k: _number(busy["errors_v2"], k) for k in errors},
            "below_80": {k: _number(busy["below_80"], k) for k in (*below, "share_step")},
            "losing": _read_range(busy["range_9_in_10"], "losing"),
            "gaining": _read_range(busy["range_9_in_10"], "gaining"),
        }
        limits["interband_balancing"]["min_gain_factor"] = _number(busy, "min_gain_factor_v2")
        self._read_trees("prb", busy["prb_v2"], PRB_FEATURES)
        self._read_trees("ln_throughput", busy["ln_throughput"], QOS_FEATURES)
        self._read_trees("ln_active", busy["ln_active"], QOS_FEATURES)
        if self._own_kpis:
            sector_of: dict[str, str] = {}
            cells = _read_cells(self._folder / "busy_cells_4g.csv")
            bands = _read_cells(self._folder / "busy_bands_4g.csv", sector_of, "sector_key")
            # Without users a band has no weight in its sector.
            bands = {k: v for k, v in bands.items() if not math.isnan(v["usr0"])}
            self.inputs = replace(self.inputs, cells_4g=cells, bands_4g=bands, sector_of=sector_of)
        return limits

    def _require(self, method: str) -> None:
        if method in self._missing:
            raise PredictionUnavailable(self._missing[method])

    def _own(self, action_id: str, cell: CellConfig, dataset: CellInputs | None) -> CellInputs:
        """The KPIs to start from. A real dataset gives its own for the formulas only."""
        if dataset is None or dataset.synthetic:
            return dataset or self.inputs
        method = "5G" if cell.technology == "5G" else "busy"
        formula = self._missing.get(method) == NOT_INSTALLED
        return dataset if formula else self.inputs

    def _limits_4g(self, kpis: CellInputs) -> dict[str, Any] | None:
        """Limits of the trees or, without them, of the formulas; None when neither can be used."""
        if self._busy:
            return self._busy
        formula = kpis.days is not None and self._missing.get("busy") == NOT_INSTALLED
        return FORMULA_4G if formula else None

    def evidence(
        self,
        cell: CellConfig,
        action_id: str,
        dataset: CellInputs | None = None,
    ) -> str:
        """An action backed by real cases is only an estimate where a formula replaces the trees."""
        found = evidence(action_id, cell.technology)
        if found != "validated" or self._own(action_id, cell, dataset).days is None:
            return found
        trees = self._nr if cell.technology == "5G" else self._busy
        return found if trees else "estimate"

    def predict(
        self,
        configs: Sequence[CellConfig],
        target: str,
        action_id: str,
        share: float | None = None,
        tilt_delta_deg: float | None = None,
        dataset: CellInputs | None = None,
        power_delta_db: float | None = None,
        facing: str | None = None,
    ) -> CapexPrediction:
        """``dataset``: the KPIs of the dataset itself, see ``_own``. ``facing``: the cell to
        uptilt."""
        cell = next(c for c in configs if c.cell_key == target)
        kpis = self._own(action_id, cell, dataset)
        if action_id in (*ANTENNA_ACTIONS, *CAPEX_ACTIONS):
            before = self._load_before(cell, kpis)
            step = Step(action_id, None, tilt_delta_deg, power_delta_db, facing)
            effect = self._moves(configs, cell, step, kpis)
            result = self._from_moves(
                action_id, cell, before, effect.moves, configs, kpis, effect.done, effect.warnings
            )
            result = replace(result, evidence=effect.evidence)
        elif cell.technology == "5G" and action_id == "interband_balancing":
            result = self._balancing_5g(configs, cell, share, kpis)
        elif cell.technology == "5G":
            result = self._offload_5g(cell, share, kpis)
        else:
            if self._limits_4g(kpis) is None:
                self._require("busy")
            method = self._offload_4g if action_id == "neighbour_offload" else self._balancing
            result = method(cell, share, kpis)
            if not self._busy:
                result = replace(result, validated=False)
        if action_id == "neighbour_offload":
            result = self._with_neighbours(result, configs, cell, share, kpis)
        if kpis.days is None:
            return result
        if result.error_points is not None:
            result = replace(result, warnings=[*result.warnings, ERROR_ON_4_HOURS])
        source = "synthétiques" if kpis.synthetic else "du réseau importé"
        note = f"KPI {source}, moyenne de {kpis.days} jours à l’heure de pointe"
        return replace(result, notes=[*result.notes, note])

    def share_range(
        self, cell: CellConfig, action_id: str, dataset: CellInputs | None = None
    ) -> tuple[float, float] | None:
        """Smallest and largest share that ``predict`` accepts; None without a prediction."""
        if action_id not in ("neighbour_offload", "interband_balancing"):
            return None
        kpis = self._own(action_id, cell, dataset)
        if cell.technology == "5G":
            if self._nr and action_id == "neighbour_offload":
                high = kpis.cells_5g.get(cell.cell_key, {}).get("prb0", 0) > HIGH_PRB
                most = self._nr["max_share_over_80" if high else "max_share"]
                return self._nr["min_share"], most
            untested = (MIN_SHARE_FORMULA, MAX_SHARE_FORMULA)
            return None if kpis.days is None and not self._nr else untested
        limits = self._limits_4g(kpis)
        if limits is None:
            return None
        offload = limits["neighbour_offload"]
        if action_id == "neighbour_offload":
            return offload["min_share"], offload["max_share"]
        if action_id == "interband_balancing":
            return offload["min_share"], limits["interband_balancing"]["max_loss"]
        return None

    def share_needed(
        self, cell: CellConfig, action_id: str, dataset: CellInputs | None = None
    ) -> ShareNeeded | None:
        """For a 4G cell above 80 % PRB: the smallest share that brings it below, if any.

        For a downtilt it is the target, the same as for an offload. None when the
        question does not apply: other actions, a lighter cell, no model.
        """
        # The target of a downtilt comes from the offload method, with the KPIs of that method.
        method = "neighbour_offload" if action_id == "downtilt" else action_id
        kpis = self._own(method, cell, dataset)
        limits = self._limits_4g(kpis)
        if cell.technology != "4G" or limits is None:
            return None
        if method == "neighbour_offload":
            table, most = kpis.cells_4g, limits["neighbour_offload"]["max_share"]
        elif method == "interband_balancing":
            table, most = kpis.bands_4g, limits["interband_balancing"]["max_loss"]
        else:
            return None
        rule = limits["below_80"]
        kpi = table.get(cell.cell_key)
        if kpi is None or not kpi["prb0"] > rule["min_prb0"]:
            return None
        if action_id == "interband_balancing":
            others = self._other_bands(cell, kpis)
            users = sum(v["usr0"] for v in others.values())
            if not users > 0:
                return None
            room = (limits["interband_balancing"]["max_gain_factor"] - 1) * users
            most = min(most, room / kpi["usr0"]) if kpi["usr0"] > 0 else most
        step = rule["share_step"]
        first, last = round(rule["min_share"] / step), round(rule["max_share"] / step)
        shares = [n * step for n in range(first, last + 1) if n * step <= most + 1e-9]
        needed = None
        if shares:
            changes = self._changes("prb", kpi, [1 - share for share in shares])
            for share, change in zip(shares, changes, strict=True):
                if change < 0 and kpi["prb0"] + change < rule["target_prb"]:
                    needed = share
                    break
        if needed is None:
            return ShareNeeded(None, None, round(shares[-1], 2) if shares else None)
        # The margin was measured with the trees: the formula has none.
        kept = rule["safer_kept_factor"]
        safer = 1 - kept * (1 - needed) if kept else math.inf
        full = action_id == "interband_balancing" and self._sector_full(cell, needed, kpis)
        return ShareNeeded(
            round(needed, 2),
            round(safer, 2) if safer <= shares[-1] + 1e-9 else None,
            round(shares[-1], 2),
            full,
        )

    def _sector_full(self, cell: CellConfig, share: float, kpis: CellInputs) -> bool:
        try:
            return SECTOR_FULL in self._balancing(cell, share, kpis).warnings
        except PredictionUnavailable:
            return False

    def _load_before(self, cell: CellConfig, kpis: CellInputs) -> float:
        nr = cell.technology == "5G"
        if kpis.days is None:
            self._require("5G" if nr else "busy")
        table = kpis.cells_5g if nr else kpis.cells_4g
        before = table.get(cell.cell_key, {}).get("prb0", math.nan)
        if math.isnan(before):
            raise PredictionUnavailable(NO_KPI)
        if before < MIN_PRB_FORMULA:
            raise PredictionUnavailable(TOO_LIGHT)
        return before

    def predict_pair(
        self,
        configs: Sequence[CellConfig],
        target: str,
        steps: Sequence[Step],
        dataset: CellInputs | None = None,
    ) -> CapexPrediction:
        """Two actions together, always with the formulas: no real case had both."""
        cell = next(c for c in configs if c.cell_key == target)
        kpis = self._own(steps[0].action_id, cell, dataset)
        before = self._load_before(cell, kpis)
        one, two = (self._moves(configs, cell, step, kpis) for step in steps)
        done = f"{one.done} ; {two.done}"
        warnings = list(dict.fromkeys([*one.warnings, *two.warnings]))
        moves = one.moves.then(two.moves)
        result = self._from_moves(
            steps[0].action_id, cell, before, moves, configs, kpis, done, warnings
        )
        return replace(result, evidence="physics")

    def _moves(
        self, configs: Sequence[CellConfig], cell: CellConfig, step: Step, kpis: CellInputs
    ) -> Effect:
        """Where the users go with one action."""
        if step.action_id in ANTENNA_ACTIONS:
            power = step.action_id == "tilt_power"
            change = step.power_delta_db if power else step.tilt_delta_deg
            return self._antenna(configs, cell, step.action_id, change, step.facing)
        if step.action_id in CAPEX_ACTIONS:
            return self._new_cells(configs, cell, step.action_id)
        share = _checked_share(step.share, MIN_SHARE_FORMULA, MAX_SHARE_FORMULA, tested=False)
        kept = (1 - share, 1 - share)
        if step.action_id == "neighbour_offload":
            offset, moves = ServiceArea(Bands(configs), cell).offset_for(share)
            reached = 1 - sum(moves.kept) / 2
            scale = share / reached if reached > 0 else 0.0
            to = {k: (a * scale, b * scale) for k, (a, b) in moves.to.items()}
            return Effect(Moves(kept, to), f"décalage d’environ {offset:.1f} dB vers les voisines")
        sector = (cell.site_id, cell.sector, cell.technology)
        table = kpis.cells_5g if cell.technology == "5G" else kpis.bands_4g
        bands = {
            c.cell_key: table[c.cell_key]
            for c in configs
            if (c.site_id, c.sector, c.technology) == sector
            and c != cell
            and table.get(c.cell_key, {}).get("usr0", 0) > 0
        }
        bands = _with_room(bands, kpis)
        users = sum(b["usr0"] for b in bands.values())
        if not users > 0:
            raise PredictionUnavailable("aucune autre bande du secteur n’a les KPI nécessaires.")
        to = {k: (share * b["usr0"] / users,) * 2 for k, b in bands.items()}
        done = f"{100 * share:.0f} % des utilisateurs vers {len(to)} bande(s) du secteur"
        return Effect(Moves(kept, to), done)

    @staticmethod
    def _antenna(
        configs: Sequence[CellConfig],
        cell: CellConfig,
        action_id: str,
        change: float | None,
        facing: str | None,
    ) -> Effect:
        warnings = []
        if action_id == "tilt_power":
            room = cell.max_power_dbm - cell.power_dbm
            change = TRIAL_POWER_DB if change is None else change
            if change == 0:
                raise PredictionUnavailable("indiquez un changement de puissance.")
            if change > room + 0.05:
                raise PredictionUnavailable(f"la puissance peut monter de {room:.1f} dB au plus.")
            if change > 0:
                warnings.append(MORE_POWER)
        else:
            change = TRIAL_TILT_DEG if change is None else change
            if change <= 0:
                name = "downtilt" if action_id == "downtilt" else "uptilt"
                raise PredictionUnavailable(f"indiquez un {name} de plus de 0°.")
        area = ServiceArea(Bands(configs), cell)
        if action_id == "tilt_power":
            changed = replace(cell, power_dbm=cell.power_dbm + change)
            done = f"puissance {change:+g} dB"
        elif action_id == "downtilt":
            changed = replace(cell, tilt_deg=cell.tilt_deg + change)
            done = f"downtilt de {change:g}°"
        else:
            other = next((c for c in configs if c.cell_key == facing), None)
            other = other or next(iter(area.facing()), None)
            if other is None:
                raise PredictionUnavailable("aucune cellule en face.")
            # Only the cell of that sector on the same band takes over these users.
            sector = (other.site_id, other.sector, cell.technology, cell.band)
            same = (c for c in configs if (c.site_id, c.sector, c.technology, c.band) == sector)
            other = next(same, other)
            changed = replace(other, tilt_deg=other.tilt_deg - change)
            done = f"uptilt de {change:g}° de {other.cell_key}"
        moves = no_change_too(area.changed(changed))
        if cell.technology == "5G":
            warnings.append(FIXED_BEAM)
        return Effect(moves, done, warnings)

    @staticmethod
    def _new_cells(configs: Sequence[CellConfig], cell: CellConfig, action_id: str) -> Effect:
        """An added band, sector or site, from the radio model and the bandwidths."""
        site = [c for c in configs if c.site_id == cell.site_id]
        if action_id == "add_band":
            added = new_band(cell, site) if cell.technology == "4G" else None
            if added is None:
                raise PredictionUnavailable("aucune bande 4G à ajouter.")
            band, width, moves = added
            return Effect(moves, f"nouvelle porteuse {band} ({width:.0f} MHz) sur le secteur")
        area = ServiceArea(Bands(configs), cell)
        if action_id == "add_sector":
            sector, moves = best_new_sector(area, [c.azimuth_deg for c in site])
            return Effect(no_change_too(moves), f"nouveau secteur à {sector.azimuth_deg:.0f}°")
        here = (cell.longitude, cell.latitude)
        away = {c.site_id: (c.longitude, c.latitude) for c in configs}
        away.pop(cell.site_id)
        nearest = min(distance_m(*here, *there) for there in away.values())
        distance, moves = best_new_site(area, nearest)
        backed = evidence(action_id, cell.technology, distance)
        moves = no_change_too(moves) if backed == "physics" else moves
        return Effect(moves, f"nouveau site à {distance:.0f} m devant la cellule", evidence=backed)

    def _from_moves(
        self,
        action_id: str,
        cell: CellConfig,
        before: float,
        moves: Moves,
        configs: Sequence[CellConfig],
        kpis: CellInputs,
        done: str,
        warnings: list[str],
    ) -> CapexPrediction:
        receivers, full = self._receivers(cell, moves, configs, kpis)
        return CapexPrediction(
            action_id,
            cell.cell_key,
            [_estimated(cell, before, moves.kept), *receivers],
            None,
            [done],
            validated=False,
            warnings=[*warnings, *full],
            busy_hour=True,
        )

    @staticmethod
    def _receivers(
        cell: CellConfig, moves: Moves, configs: Sequence[CellConfig], kpis: CellInputs
    ) -> tuple[list[CapexCell], list[str]]:
        """The cells that take the users and their loads, and a warning for each that fills up."""
        table = kpis.cells_5g if cell.technology == "5G" else kpis.cells_4g
        users = table.get(cell.cell_key, {}).get("usr0", math.nan)
        by_key = {c.cell_key: c for c in configs}
        found, full = [], []
        for key, shares in moves.to.items():
            kpi = table.get(key)
            if key not in by_key or kpi is None or math.isnan(kpi["prb0"]):
                continue
            ratios = [receiver_ratio(share, users, kpi["usr0"]) for share in shares]
            if None in ratios:
                continue
            after = _estimated(by_key[key], kpi["prb0"], ratios, "neighbour")
            if after.prb_after_range[1] - after.prb_before < 0.1:
                continue
            found.append(after)
            if after.prb_before <= HIGH_PRB < sum(after.prb_after_range) / 2:
                full.append(f"{key} passerait au-dessus de {HIGH_PRB:.0f} % de PRB.")
        found.sort(key=lambda c: (c.prb_before - c.prb_after_range[1], c.cell_key))
        return found[:RECEIVERS_SHOWN], full

    def _with_neighbours(
        self,
        result: CapexPrediction,
        configs: Sequence[CellConfig],
        cell: CellConfig,
        share: float,
        kpis: CellInputs,
    ) -> CapexPrediction:
        """An offload with the neighbours that the radio model sends the users to."""
        try:
            offset, moves = ServiceArea(Bands(configs), cell).offset_for(share)
        except PredictionUnavailable:
            return result
        reached = 1 - sum(moves.kept) / 2
        warnings = list(result.warnings)
        if reached < share - 0.02:
            warnings.append(
                f"Avec {MOST_OFFSET_DB:.0f} dB de décalage, le modèle radio ne déplace "
                f"qu’environ {100 * reached:.0f} % des utilisateurs."
            )
        # The share asked for leaves the cell, even past what the offset reaches.
        scale = share / reached if reached > 0 else 0.0
        moves = Moves(moves.kept, {k: (a * scale, b * scale) for k, (a, b) in moves.to.items()})
        receivers, full = self._receivers(cell, moves, configs, kpis)
        notes = [*result.notes, f"décalage d’environ {offset:.1f} dB vers les voisines"]
        cells = [*result.cells, *receivers]
        return replace(result, cells=cells, notes=notes, warnings=[*warnings, *full])

    def _balancing_5g(
        self,
        configs: Sequence[CellConfig],
        cell: CellConfig,
        share: float | None,
        kpis: CellInputs,
    ) -> CapexPrediction:
        before = self._load_before(cell, kpis)
        share = _checked_share(share, MIN_SHARE_FORMULA, MAX_SHARE_FORMULA, tested=False)
        sector = (cell.site_id, cell.sector, "5G")
        keys = {c.cell_key for c in configs if (c.site_id, c.sector, c.technology) == sector}
        keys.discard(cell.cell_key)
        known = {k: kpis.cells_5g[k] for k in keys if k in kpis.cells_5g}
        known = {k: b for k, b in known.items() if b["usr0"] > 0 and not math.isnan(b["prb0"])}
        bands = list(_with_room(known, kpis).values())
        users = kpis.cells_5g[cell.cell_key]["usr0"]
        if not bands or math.isnan(users):
            raise PredictionUnavailable("aucune autre bande du secteur n’a les KPI nécessaires.")
        gain = 1 + share * users / sum(b["usr0"] for b in bands)
        full = any(max(_formula_loads("5G", b["prb0"], gain)) > HIGH_PRB for b in bands)
        return CapexPrediction(
            "interband_balancing",
            cell.cell_key,
            [_estimated(cell, before, (1 - share,))],
            None,
            [f"{100 * share:.0f} % des utilisateurs quittent la cellule"],
            validated=False,
            warnings=[SECTOR_FULL] if full else [],
            busy_hour=True,
        )

    def _offload_5g(
        self, cell: CellConfig, share: float | None, kpis: CellInputs
    ) -> CapexPrediction:
        if self._nr is None:
            # Load in proportion to users needs no file, only the KPIs of the dataset.
            if kpis.days is None:
                self._require("5G")
            return self._proportional_5g(cell, share, kpis)
        limits = self._nr
        kpi = kpis.cells_5g.get(cell.cell_key)
        if kpi is None or math.isnan(kpi["prb0"]) or math.isnan(kpi["usr0"]):
            raise PredictionUnavailable(NO_KPI)
        before = kpi["prb0"]
        high = before > HIGH_PRB
        if before < limits["min_prb0"] or kpi["usr0"] < limits["min_users"]:
            raise PredictionUnavailable(TOO_LIGHT)
        bands = limits["bands_over_80" if high else "bands"]
        if before > limits["max_prb0"] or kpis.band_5g.get(cell.cell_key) not in bands:
            raise PredictionUnavailable("aucun cas réel comparable à cette cellule 5G.")
        most = limits["max_share_over_80" if high else "max_share"]
        share = _checked_share(share, limits["min_share"], most)
        ratio = 1 - share
        few = (
            f"Au-dessus de {HIGH_PRB:.0f} % de PRB, le test n’a porté que sur "
            f"{limits['test_cells_over_80']:.0f} cellules 5G."
        )
        result = CapexPrediction(
            "neighbour_offload",
            cell.cell_key,
            [self._moved(cell.cell_key, "target", kpi, ratio, limits["range"], "prb_5g")],
            limits["test_error_points_over_80" if high else "test_error_points"],
            [f"{100 * share:.0f} % des utilisateurs quittent la cellule"],
            warnings=[few] if high else [],
            busy_hour=True,
        )
        if not (kpi["thr0"] > 0 and kpi["act0"] > MIN_ACTIVE):
            return result
        after = kpi["thr0"] * math.exp(self._changes("ln_throughput_5g", kpi, [ratio])[0])
        return replace(
            result,
            throughput_kbps=(round(kpi["thr0"]), round(after)),
            active_users=(round(kpi["act0"], 2), round(kpi["act0"] * ratio, 2)),
            throughput_error_percent=limits[
                "throughput_percent_over_80" if high else "throughput_percent"
            ],
            active_error_percent=limits["active_percent"],
        )

    def _proportional_5g(
        self, cell: CellConfig, share: float | None, kpis: CellInputs
    ) -> CapexPrediction:
        if cell.cell_key not in kpis.cells_5g:
            raise PredictionUnavailable(NO_KPI)
        share = _checked_share(share, MIN_SHARE_FORMULA, MAX_SHARE_FORMULA, tested=False)
        before = kpis.cells_5g[cell.cell_key]["prb0"]
        if not before >= MIN_PRB_FORMULA:
            raise PredictionUnavailable(TOO_LIGHT)
        after = CapexCell(cell.cell_key, "target", round(before, 1), _percent(before * (1 - share)))
        if before > HIGH_PRB:
            # The proportion promises too much relief on a full cell: it is only one end.
            after = _estimated(cell, before, (1 - share,))
        return CapexPrediction(
            "neighbour_offload",
            cell.cell_key,
            [after],
            None,
            [f"{100 * share:.0f} % des utilisateurs quittent la cellule"],
            validated=False,
            busy_hour=True,
        )

    def _changes(self, output: str, kpi: dict[str, float], ratios: Sequence[float]) -> list[float]:
        """Effect of multiplying the connected users of a cell by each ratio, at the busy hours.

        PRB: change in points. Throughput and active users: ln(after / before).
        """
        prb = kpi["prb0"]
        p = min(max(prb / 100, 0.001), 0.995)
        if output not in self._trees:
            return [_formula_change(prb, p, ratio) for ratio in ratios]
        features, boosters, start = self._trees[output]
        rows, base = [], []
        for ratio in ratios:
            active = p / (1 - p) * ratio
            x = {
                "one": min(prb * ratio, 100.0) - prb,
                "rrc_d": math.log(ratio),
                "prb0": prb,
                "ps": 100 * active / (1 + active) - prb,
            }
            if "lt0" in features or "la0" in features:
                x |= {"lt0": math.log(kpi["thr0"]), "la0": math.log(kpi["act0"])}
            rows.append([x[f] for f in features])
            base.append(x[start] if start else 0.0)
        found = np.mean([b.predict(np.array(rows)) for b in boosters], axis=0)
        return [float(b + f) for b, f in zip(base, found, strict=True)]

    def _moved(
        self,
        key: str,
        role: str,
        kpi: dict[str, float],
        ratio: float,
        spread: Spread,
        output: str = "prb",
    ) -> CapexCell:
        """New PRB of a cell whose users are multiplied by ratio, and where 9 cases in 10 fall."""
        before = kpi["prb0"]
        change = self._changes(output, kpi, [ratio])[0]
        # More load with fewer users, or the reverse, is not an effect: no number.
        if change * (ratio - 1) <= 0:
            raise PredictionUnavailable(WRONG_SIGN)
        after = before + change
        width = spread.at(before)
        around = None if width is None else (_percent(after - width), _percent(after + width))
        return CapexCell(key, role, round(before, 1), _percent(after), around)

    def _offload_4g(
        self, cell: CellConfig, share: float | None, kpis: CellInputs
    ) -> CapexPrediction:
        busy = self._limits_4g(kpis)
        limits, errors = busy["neighbour_offload"], busy.get("errors", {})
        kpi = kpis.cells_4g.get(cell.cell_key)
        if kpi is None:
            raise PredictionUnavailable(NO_KPI)
        tested = bool(self._busy)
        share = _checked_share(share, limits["min_share"], limits["max_share"], tested)
        before = kpi["prb0"]
        if not before >= limits["min_prb0"]:
            raise PredictionUnavailable(TOO_LIGHT)
        high = before > HIGH_PRB
        ratio = 1 - share
        result = CapexPrediction(
            "neighbour_offload",
            cell.cell_key,
            [self._moved(cell.cell_key, "target", kpi, ratio, busy.get("losing", NO_RANGE))],
            errors.get("offload_over_80" if high else "offload"),
            [f"{100 * share:.0f} % des utilisateurs quittent la cellule"],
            busy_hour=True,
        )
        if not tested or not (kpi["thr0"] > 0 and kpi["act0"] > MIN_ACTIVE):
            return result
        after = {
            name: kpi[name] * math.exp(self._changes(output, kpi, [ratio])[0])
            for name, output in (("thr0", "ln_throughput"), ("act0", "ln_active"))
        }
        return replace(
            result,
            throughput_kbps=(round(kpi["thr0"]), round(after["thr0"])),
            active_users=(round(kpi["act0"], 2), round(after["act0"], 2)),
            throughput_error_percent=errors[
                "throughput_percent_over_80" if high else "throughput_percent"
            ],
            active_error_percent=errors["active_percent"],
        )

    def _other_bands(self, cell: CellConfig, kpis: CellInputs) -> Kpis:
        sector = kpis.sector_of[cell.cell_key]
        bands = {
            k: v
            for k, v in kpis.bands_4g.items()
            if kpis.sector_of[k] == sector and k != cell.cell_key
        }
        # The trees were tested with all the bands of the sector.
        return bands if self._busy else _with_room(bands, kpis)

    def _balancing(
        self, cell: CellConfig, share: float | None, kpis: CellInputs
    ) -> CapexPrediction:
        busy = self._limits_4g(kpis)
        limits, errors = busy["interband_balancing"], busy.get("errors", {})
        kpi = kpis.bands_4g.get(cell.cell_key)
        if kpi is None:
            raise PredictionUnavailable(NO_KPI)
        least = busy["neighbour_offload"]["min_share"]
        share = _checked_share(share, least, limits["max_loss"], bool(self._busy))
        before = kpi["prb0"]
        if not before >= limits["min_prb0"]:
            raise PredictionUnavailable(TOO_LIGHT)
        bands = self._other_bands(cell, kpis)
        others = sum(v["usr0"] for v in bands.values())
        if not others > 0:
            raise PredictionUnavailable("aucune autre bande du secteur n’a les KPI nécessaires.")
        # The other bands receive the users in proportion to those they already have.
        gain = 1 + share * kpi["usr0"] / others
        if gain > limits["max_gain_factor"]:
            raise PredictionUnavailable(
                "les autres bandes recevraient trop d’utilisateurs, aucun cas réel comparable."
            )
        high = before > HIGH_PRB
        warnings = []
        full = sum(v["prb0"] > HIGH_PRB for v in bands.values())
        if full:
            warnings.append(
                f"{full} bande(s) du secteur déjà au-dessus de {HIGH_PRB:.0f} % de PRB : "
                "peu de place pour ces utilisateurs, effet non prédit."
            )
        light = sum(not v["prb0"] >= limits["min_prb0"] for v in bands.values())
        if light:
            warnings.append(
                f"{light} bande(s) du secteur sans prédiction : aucun cas réel comparable."
            )
        sector = kpis.sector_of[cell.cell_key]
        unknown = sum(s == sector for k, s in kpis.sector_of.items() if k not in kpis.bands_4g)
        if unknown:
            warnings.append(
                f"{unknown} bande(s) du secteur sans KPI : aucun utilisateur ne leur est attribué."
            )
        known = {k: v for k, v in bands.items() if limits["min_prb0"] <= v["prb0"] <= HIGH_PRB}
        helpers = []
        if gain < limits["min_gain_factor"]:
            if known:
                warnings.append(
                    f"{len(known)} bande(s) du secteur avec trop peu d’utilisateurs en plus : "
                    "effet trop faible pour être prédit."
                )
        else:
            spread = busy.get("gaining", NO_RANGE)
            for key, band in known.items():
                try:
                    helpers.append(self._moved(key, "helper", band, gain, spread))
                except PredictionUnavailable:
                    continue
            if len(helpers) < len(known):
                warnings.append(
                    f"{len(known) - len(helpers)} bande(s) du secteur : "
                    "effet trop faible pour être prédit."
                )
        helpers.sort(key=lambda c: c.prb_before - c.prb_after)
        if full or any(c.prb_after > HIGH_PRB for c in helpers):
            warnings.append(SECTOR_FULL)
        return CapexPrediction(
            "interband_balancing",
            cell.cell_key,
            [
                self._moved(cell.cell_key, "target", kpi, 1 - share, busy.get("losing", NO_RANGE)),
                *helpers,
            ],
            errors.get("giving_over_80" if high else "giving"),
            [
                f"{100 * share:.0f} % des utilisateurs quittent la cellule",
                "répartis entre les autres bandes selon leurs utilisateurs "
                + ("actuels" if kpis.days is None else "actifs"),
            ],
            warnings=warnings,
            busy_hour=True,
            helper_error_points=errors.get("receiving") if helpers else None,
        )


NO_RANGE = Spread((), (None,))


def _with_room(bands: Kpis, kpis: CellInputs) -> Kpis:
    """The bands that are not congested themselves, or all of them when each one is."""
    return {k: v for k, v in bands.items() if k not in kpis.full} or bands


def _formula_change(prb: float, p: float, ratio: float) -> float:
    """PRB change in points from the two queueing formulas; ``p`` is the load before, 0 to 1."""
    if ratio < 1:
        return 100 * (1 - (1 - p) ** ratio) - prb
    active = p / (1 - p) * ratio
    return 100 * active / (1 + active) - prb


def _formula_loads(technology: str, prb: Any, ratio: float) -> list[Any]:
    """PRB when the users are multiplied by ratio; ``prb`` is a number or an array of days.
    In 5G no formula is known to be the right one, so load in proportion to users is given too."""
    if ratio == 1:
        return [prb]
    loads = [prb + _formula_change(prb, np.clip(np.divide(prb, 100), 0.001, 0.995), ratio)]
    return [*loads, np.minimum(100.0, prb * ratio)] if technology == "5G" else loads


def simulated_loads(technology: str, prb: Any, ratios: Iterable[float]) -> tuple[Any, Any]:
    """Lowest and highest PRB that the formulas give for these changes of users."""
    loads = [load for ratio in ratios for load in _formula_loads(technology, prb, ratio)]
    return np.minimum.reduce(loads), np.maximum.reduce(loads)


def receiver_ratio(share: float, users: float, own: float) -> float | None:
    """Users after / before of a cell with ``own`` users that takes a share of ``users``."""
    if math.isnan(users) or math.isnan(own):
        return None
    return 1 + share * users / max(own, MIN_ACTIVE)


def no_change_too(moves: Moves) -> Moves:
    """Real cases did not confirm this effect: having none stays possible."""
    kept = (min(1.0, *moves.kept), max(1.0, *moves.kept))
    return Moves(kept, {k: (0.0, high) for k, (_, high) in moves.to.items()})


def new_band(cell: CellConfig, site_cells: Iterable[CellConfig]) -> tuple[str, float, Moves] | None:
    """The next 4G band for a sector, its bandwidth and the users that stay on the cell.

    At best the users spread over the bands of the sector in proportion to their bandwidth.
    On real added bands the relief was about halfway between that and none, so no change is
    the other end of the range.
    """
    same = [c for c in site_cells if c.technology == "4G"]
    band = next((b for b in BANDS_4G if b not in {cell.band, *(c.band for c in same)}), None)
    if band is None:
        return None
    width = NEW_BAND_MHZ[band]
    now = {c.band: c.bandwidth_mhz for c in same if c.sector == cell.sector}
    now[cell.band] = cell.bandwidth_mhz
    kept = sum(now.values()) / (sum(now.values()) + width)
    return band, width, Moves((kept, 1.0), {})


def _estimated(
    cell: CellConfig, before: float, ratios: Iterable[float], role: str = "target"
) -> CapexCell:
    """The range of PRB that the formulas give for these changes of users."""
    low, high = simulated_loads(cell.technology, before, ratios)
    return CapexCell(cell.cell_key, role, round(before, 1), None, (_percent(low), _percent(high)))


def _percent(value: float) -> float:
    return round(float(min(100.0, max(0.0, value))), 1)


def _entry(entries: dict[str, Any], name: str) -> dict[str, Any]:
    if name not in entries:
        raise PredictionUnavailable(NOT_INSTALLED)
    return entries[name]


def _number(entry: dict[str, Any], name: str) -> float:
    value = float(entry[name])
    if not math.isfinite(value):
        raise ValueError(f"{name} is not a number")
    return value


def _read_range(entry: dict[str, Any], direction: str) -> Spread:
    edges = tuple(float(e) for e in entry["prb_edges"])
    points = tuple(None if p is None else float(p) for p in entry[direction])
    if len(points) != len(edges) + 1:
        raise ValueError(f"{direction}: one value per PRB class is needed")
    return Spread(edges, points)


def _checked_share(share: float | None, least: float, most: float, tested: bool = True) -> float:
    if share is None:
        raise PredictionUnavailable("indiquez la part des utilisateurs à déplacer.")
    if not least - 1e-9 <= share <= most + 1e-9:
        allowed = f"{100 * least:.0f} à {100 * most:.0f} % des utilisateurs."
        raise PredictionUnavailable(
            f"cette action n’a été testée que pour {allowed}"
            if tested
            else f"la part acceptée ici va de {allowed}"
        )
    return share


def _read_cells(path: Path, names: dict[str, str] | None = None, column: str = "") -> Kpis:
    """KPIs by cell key; ``column`` goes to ``names``, as it is not a number."""
    cells = {}
    with path.open(newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            key = row.pop("cell_key")
            if names is not None:
                names[key] = row.pop(column)
            cells[key] = {k: float(v) if v else math.nan for k, v in row.items()}
    return cells


@lru_cache(maxsize=2)
def _load(folder: str, own_kpis: bool, _files: tuple[tuple[str, int, int], ...]) -> OpexModel:
    return OpexModel(Path(folder) if folder else None, own_kpis)


def _files(folder: str) -> tuple[tuple[str, int, int], ...]:
    """Name, size and date of the files, so that files added or repaired are read again."""
    try:
        entries = [(p.name, p.stat()) for p in Path(folder).iterdir()] if folder else []
    except OSError:
        return ()
    return tuple(sorted((name, st.st_size, st.st_mtime_ns) for name, st in entries))


def opex_model(folder: str, synthetic: bool = False) -> OpexModel:
    """The model of a private folder, read again only when its files change."""
    return _load(folder, not synthetic, _files(folder))
