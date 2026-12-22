"""What measured data supports for the OPEX actions of a cell.

* Balancing between the bands of a 4G sector, and offload of a 4G cell to its
  neighbours: you give the share of the cell's users that leaves. One set of
  gradient boosted trees with linear leaves (LightGBM, Ke et al., NeurIPS 2017;
  Shi, Li and Li, IJCAI 2019) gives the new busy-hour PRB of the cell that loses
  the users, and of the bands of the sector that receive them. Load in proportion
  to users and the processor sharing queue, active users = load / (1 - load), are
  among its inputs. For offload, two more sets give the user throughput and the
  active users of the cell; in balancing these were not proven, so they are left out.
* Offload in 5G: average load in proportion to users, after the load equation of
  Siomina and Yuan (arXiv 1201.4116), which has no fitted value.
  All were tested on areas left out. The load added to neighbour sites could not
  be predicted and is not given, nor is that of a receiving band already above
  80 % PRB.
* Downtilt: one average effect per degree, seen when comparing sectors that have
  different tilts. No dated tilt change was available to check it, so it is an
  estimate and is always returned as not validated.
* Power, uptilt of the facing cell, and every other action in 5G: nothing was
  validated, so no number is given.

The trees, the effect per degree and the KPIs are confidential. They are read
from the same private folder as the CAPEX model (``CAPEX_MODEL_DIR``):

    model.json          "opex": "busy_hour_4g" (features and files per output,
                        limits of the real cases and test errors per action),
                        "neighbour_offload"."5G" (test error, largest share) and
                        "downtilt" (effect per degree)
    <name>.txt          LightGBM models
    busy_cells_4g.csv   cell_key, prb0, usr0, act0, thr0: PRB, connected users,
                        active users and throughput (kbps) of the 4G cells, mean
                        of the cell's own 4 busiest hours
    busy_bands_4g.csv   the same with a sector_key, mean of the 4 busiest hours of
                        the sector
    sectors.csv         cell_key, prb0: monthly average PRB of the 4G cells (tilt)
    sectors_5g.csv      cell_key, prb0: average PRB of the 5G cells, all hours

A synthetic dataset needs none of the CSV files: the KPIs of a cell are its means
over the days of the dataset (``synthetic_kpis``), so the folder only holds
``model.json`` and the trees. 5G offload then works without any folder, but with no
test error to show, so it is not returned as validated. For any other dataset the
CSV files stay the only source, as the KPIs above are not those of the dataset.
"""

from __future__ import annotations

import csv
import json
import logging
import math
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field, replace
from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np

from .capex_model import CapexCell, CapexPrediction, PredictionUnavailable, load_trees
from .v3_engine import ACTION_PRIORS, CellConfig, CellDay

logger = logging.getLogger(__name__)

OPEX_ACTIONS = tuple(a for a, prior in ACTION_PRIORS.items() if prior[0] == "OPEX")
NOT_INSTALLED = "le modèle OPEX entraîné n’est pas installé sur ce serveur."
UNREADABLE = "le modèle OPEX de ce serveur est incomplet ou illisible."
NOT_VALIDATED = "l’effet de cette action n’est pas validé."
NO_KPI = "cette cellule n’a pas les KPI nécessaires."
TOO_LIGHT = "la charge de cette cellule est trop faible."
MIN_PRB_5G = 10.0
MIN_SHARE_5G = 0.10
"""Smallest load and loss of users in the real 5G cases."""
MAX_SHARE_5G_UNTESTED = 0.70
"""Largest loss of users in 5G when no folder gives the limit of the real cases. It is a
choice, not a measurement: the most that both simulators of the app let you enter."""
HIGH_PRB = 80.0
LARGER_ERROR = f"Au-dessus de {HIGH_PRB:.0f} % de PRB, l’erreur est plus grande."
FEW_HIGH_5G = f"Peu de cas réels au-dessus de {HIGH_PRB:.0f} % de PRB : ce résultat est moins sûr."
TILT_ON_AVERAGES = (
    "L’effet par degré a été observé sur des charges moyennes, il est appliqué ici à l’heure "
    "de pointe."
)
ERROR_ON_4_HOURS = (
    "L’erreur a été mesurée sur les 4 heures les plus chargées, pas sur une heure de pointe "
    "par jour comme ici."
)
ERROR_ON_AVERAGES = (
    "L’erreur a été mesurée sur des charges moyennes, pas à l’heure de pointe utilisée ici."
)
MIN_GAIN = 1.1
"""Smallest growth in users of a receiving band in the real cases, unless the folder says."""
MIN_ACTIVE = 0.05
"""Below this many active users, throughput and active users have no prediction."""
BUSY_FEATURES = {"one", "rrc_d", "prb0", "ps"}
BUSY_OUTPUTS = {
    "prb": BUSY_FEATURES,
    "ln_throughput": BUSY_FEATURES | {"lt0", "la0"},
    "ln_active": BUSY_FEATURES | {"lt0", "la0"},
}
"""Inputs that each set of trees may use, see ``_busy_change``."""

Kpis = dict[str, dict[str, float]]
"""prb0, usr0, act0 and thr0 by cell key."""


def evidence(action_id: str, technology: str) -> str:
    """How far an OPEX action is backed by data: validated, estimate or none."""
    if technology == "4G" and action_id == "interband_balancing":
        return "validated"
    if technology in ("4G", "5G") and action_id == "neighbour_offload":
        return "validated"
    if technology == "4G" and action_id == "downtilt":
        return "estimate"
    return "none"


@dataclass(frozen=True)
class CellInputs:
    """KPIs before the action, for each method."""

    cells_4g: Kpis = field(default_factory=dict)
    bands_4g: Kpis = field(default_factory=dict)
    tilt_4g: Kpis = field(default_factory=dict)
    cells_5g: Kpis = field(default_factory=dict)
    sector_of: dict[str, str] = field(default_factory=dict)
    synthetic_days: int | None = None
    """Days of synthetic KPIs of the cell; None when the KPIs come from the private folder."""


def synthetic_kpis(days: Iterable[CellDay]) -> Kpis:
    """Means of a cell over its days, without the missing values.

    The dataset has one busy hour a day. It has no connected users: active users stand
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


def synthetic_inputs(
    configs: Sequence[CellConfig], days: Iterable[CellDay], target: str
) -> CellInputs:
    """The inputs of a cell and of its site from a synthetic dataset, never from a real one."""
    site = next(c.site_id for c in configs if c.cell_key == target)
    cells = {c.cell_key: c for c in configs if c.site_id == site}
    days = [d for d in days if d.cell_key in cells]
    kpis = synthetic_kpis(days)
    kpis_4g = {k: v for k, v in kpis.items() if cells[k].technology == "4G"}
    return CellInputs(
        cells_4g=kpis_4g,
        # Without users a band has no weight in its sector.
        bands_4g={k: v for k, v in kpis_4g.items() if not math.isnan(v["usr0"])},
        tilt_4g=kpis_4g,
        cells_5g={k: v for k, v in kpis.items() if cells[k].technology == "5G"},
        sector_of={k: f"{c.site_id}/{c.sector}" for k, c in cells.items() if c.technology == "4G"},
        synthetic_days=sum(d.cell_key == target and d.prb is not None for d in days),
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
        self._per_degree = self._load("tilt", self._read_tilt, opex)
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
        self.period = str(meta.get("period", ""))
        return opex

    def _read_tilt(self, opex: dict[str, Any]) -> float:
        per_degree = _number(_entry(opex, "downtilt"), "points_per_degree")
        if self._own_kpis:
            cells = _read_cells(self._folder / "sectors.csv")
            self.inputs = replace(self.inputs, tilt_4g=cells)
        return per_degree

    def _read_5g(self, opex: dict[str, Any]) -> dict[str, float]:
        limits = _entry(_entry(opex, "neighbour_offload"), "5G")
        numbers = {k: _number(limits, k) for k in ("test_error_points", "max_share")}
        if self._own_kpis:
            cells = _read_cells(self._folder / "sectors_5g.csv")
            self.inputs = replace(self.inputs, cells_5g=cells)
        return numbers

    def _read_busy(self, opex: dict[str, Any]) -> dict[str, Any]:
        busy = _entry(opex, "busy_hour_4g")
        offload = ("min_prb0", "min_share", "max_share")
        offload += ("test_error_points", "test_error_points_over_80")
        balancing = ("min_prb0", "max_loss", "max_gain_factor")
        balancing += ("test_error_points_giving", "test_error_points_giving_over_80")
        limits: dict[str, Any] = {
            "neighbour_offload": {k: _number(busy["neighbour_offload"], k) for k in offload},
            "interband_balancing": {k: _number(busy["interband_balancing"], k) for k in balancing},
        }
        least = busy["interband_balancing"].get("min_gain_factor", MIN_GAIN)
        limits["interband_balancing"]["min_gain_factor"] = float(least)
        self._busy_models = {}
        for output, known in BUSY_OUTPUTS.items():
            features = list(busy[output]["features"])
            boosters = [load_trees(self._folder / f) for f in busy[output]["files"]]
            if not boosters or not known.issuperset(features):
                raise ValueError(f"{output}: no trees, or unknown features")
            if any(b.num_feature() != len(features) for b in boosters):
                raise ValueError(f"{output}: the trees expect other features")
            self._busy_models[output] = (features, boosters)
        if self._own_kpis:
            sector_of: dict[str, str] = {}
            cells = _read_cells(self._folder / "busy_cells_4g.csv")
            bands = _read_cells(self._folder / "busy_bands_4g.csv", sector_of)
            self.inputs = replace(self.inputs, cells_4g=cells, bands_4g=bands, sector_of=sector_of)
        return limits

    def _require(self, method: str) -> None:
        if method in self._missing:
            raise PredictionUnavailable(self._missing[method])

    def predict(
        self,
        configs: Sequence[CellConfig],
        target: str,
        action_id: str,
        share: float | None = None,
        tilt_delta_deg: float | None = None,
        synthetic: CellInputs | None = None,
    ) -> CapexPrediction:
        """``synthetic``: the KPIs of a synthetic dataset, in place of those of the folder."""
        kpis = synthetic or self.inputs
        cell = next(c for c in configs if c.cell_key == target)
        if evidence(action_id, cell.technology) == "none":
            raise PredictionUnavailable(NOT_VALIDATED)
        if action_id == "downtilt":
            degrees = 2.0 if tilt_delta_deg is None else tilt_delta_deg
            result = self._downtilt(cell, degrees, kpis)
        elif cell.technology == "5G":
            result = self._offload_5g(cell, share, kpis)
        else:
            self._require("busy")
            method = self._offload_4g if action_id == "neighbour_offload" else self._balancing
            result = method(cell, share, kpis)
            if synthetic is not None:
                result = replace(result, warnings=[*result.warnings, ERROR_ON_4_HOURS])
        if synthetic is None:
            return result
        note = f"KPI synthétiques, moyenne de {kpis.synthetic_days} jours à l’heure de pointe"
        return replace(result, notes=[*result.notes, note])

    def _downtilt(self, cell: CellConfig, degrees: float, kpis: CellInputs) -> CapexPrediction:
        self._require("tilt")
        before = kpis.tilt_4g.get(cell.cell_key, {}).get("prb0", math.nan)
        if math.isnan(before):
            raise PredictionUnavailable(NO_KPI)
        cells = [_cell(cell.cell_key, "target", before, -self._per_degree * degrees)]
        notes = [f"downtilt de {degrees:g}°"]
        busy = kpis.synthetic_days is not None
        if not busy:
            notes.append(f"KPI de départ : {self.period}")
        return CapexPrediction(
            "downtilt",
            cell.cell_key,
            cells,
            None,
            notes,
            validated=False,
            warnings=[TILT_ON_AVERAGES] if busy else [],
            busy_hour=busy,
        )

    def _offload_5g(
        self, cell: CellConfig, share: float | None, kpis: CellInputs
    ) -> CapexPrediction:
        busy = kpis.synthetic_days is not None
        if not busy:  # no fitted value: synthetic KPIs are enough
            self._require("5G")
        if cell.cell_key not in kpis.cells_5g:
            raise PredictionUnavailable(NO_KPI)
        if self._nr:
            share = _checked_share(share, MIN_SHARE_5G, self._nr["max_share"])
        else:
            share = _checked_share(share, MIN_SHARE_5G, MAX_SHARE_5G_UNTESTED, tested=False)
        before = kpis.cells_5g[cell.cell_key]["prb0"]
        if not before >= MIN_PRB_5G:
            raise PredictionUnavailable(TOO_LIGHT)
        warnings = [FEW_HIGH_5G] if before > HIGH_PRB else []
        if busy and self._nr:
            warnings.append(ERROR_ON_AVERAGES)
        return CapexPrediction(
            "neighbour_offload",
            cell.cell_key,
            [_cell(cell.cell_key, "target", before, -share * before)],
            self._nr["test_error_points"] if self._nr else None,
            [f"{100 * share:.0f} % des utilisateurs quittent la cellule"],
            validated=bool(self._nr),
            warnings=warnings,
            busy_hour=busy,
        )

    def _busy_change(self, output: str, kpi: dict[str, float], ratio: float) -> float:
        """Effect of multiplying the connected users of a cell by ratio, at the busy hours.

        PRB: change in points. Throughput and active users: ln(after / before).
        """
        prb = kpi["prb0"]
        p = min(max(prb / 100, 0.001), 0.995)
        active = p / (1 - p) * ratio
        x = {
            "one": min(prb * ratio, 100.0) - prb,
            "rrc_d": math.log(ratio),
            "prb0": prb,
            "ps": 100 * active / (1 + active) - prb,
        }
        if output != "prb":
            x |= {"lt0": math.log(kpi["thr0"]), "la0": math.log(kpi["act0"])}
        features, boosters = self._busy_models[output]
        row = np.array([[x[f] for f in features]])
        return float(np.mean([b.predict(row) for b in boosters]))

    def _offload_4g(
        self, cell: CellConfig, share: float | None, kpis: CellInputs
    ) -> CapexPrediction:
        limits = self._busy["neighbour_offload"]
        kpi = kpis.cells_4g.get(cell.cell_key)
        if kpi is None:
            raise PredictionUnavailable(NO_KPI)
        share = _checked_share(share, limits["min_share"], limits["max_share"])
        before = kpi["prb0"]
        if not before >= limits["min_prb0"]:
            raise PredictionUnavailable(TOO_LIGHT)
        high = before > HIGH_PRB
        ratio = 1 - share
        result = CapexPrediction(
            "neighbour_offload",
            cell.cell_key,
            [_cell(cell.cell_key, "target", before, self._busy_change("prb", kpi, ratio))],
            limits["test_error_points_over_80" if high else "test_error_points"],
            [f"{100 * share:.0f} % des utilisateurs quittent la cellule"],
            warnings=[LARGER_ERROR] if high else [],
            busy_hour=True,
        )
        if kpi["thr0"] > 0 and kpi["act0"] > MIN_ACTIVE:
            after = {
                name: kpi[name] * math.exp(self._busy_change(output, kpi, ratio))
                for name, output in (("thr0", "ln_throughput"), ("act0", "ln_active"))
            }
            result = replace(
                result,
                throughput_kbps=(round(kpi["thr0"]), round(after["thr0"])),
                active_users=(round(kpi["act0"], 2), round(after["act0"], 2)),
            )
        return result

    def _balancing(
        self, cell: CellConfig, share: float | None, kpis: CellInputs
    ) -> CapexPrediction:
        limits = self._busy["interband_balancing"]
        kpi = kpis.bands_4g.get(cell.cell_key)
        if kpi is None:
            raise PredictionUnavailable(NO_KPI)
        least = self._busy["neighbour_offload"]["min_share"]
        share = _checked_share(share, least, limits["max_loss"])
        before = kpi["prb0"]
        if not before >= limits["min_prb0"]:
            raise PredictionUnavailable(TOO_LIGHT)
        sector = kpis.sector_of[cell.cell_key]
        bands = {
            k: v
            for k, v in kpis.bands_4g.items()
            if kpis.sector_of[k] == sector and k != cell.cell_key
        }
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
        warnings = [LARGER_ERROR] if high else []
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
        if kpis.synthetic_days is not None:
            unknown = sum(s == sector for k, s in kpis.sector_of.items() if k not in kpis.bands_4g)
            if unknown:
                warnings.append(
                    f"{unknown} bande(s) du secteur sans KPI : aucun utilisateur ne leur est "
                    "attribué."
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
            changes = {k: self._busy_change("prb", v, gain) for k, v in known.items()}
            # Less load with more users is noise, not an effect: no number, and no correction.
            helpers = [
                _cell(k, "helper", known[k]["prb0"], d) for k, d in changes.items() if d >= 0
            ]
            if len(helpers) < len(known):
                warnings.append(
                    f"{len(known) - len(helpers)} bande(s) du secteur : "
                    "effet trop faible pour être prédit."
                )
        helpers.sort(key=lambda c: c.prb_before - c.prb_after)
        change = self._busy_change("prb", kpi, 1 - share)
        return CapexPrediction(
            "interband_balancing",
            cell.cell_key,
            [_cell(cell.cell_key, "target", before, change), *helpers],
            limits["test_error_points_giving_over_80" if high else "test_error_points_giving"],
            [
                f"{100 * share:.0f} % des utilisateurs quittent la cellule",
                "répartis entre les autres bandes selon leurs utilisateurs "
                + ("actuels" if kpis.synthetic_days is None else "actifs"),
            ],
            warnings=warnings,
            busy_hour=True,
        )


def _cell(key: str, role: str, before: float, change: float) -> CapexCell:
    after = min(100.0, max(0.0, before + change))
    return CapexCell(key, role, round(before, 1), round(after, 1))


def _entry(entries: dict[str, Any], name: str) -> dict[str, Any]:
    if name not in entries:
        raise PredictionUnavailable(NOT_INSTALLED)
    return entries[name]


def _number(entry: dict[str, Any], name: str) -> float:
    value = float(entry[name])
    if not math.isfinite(value):
        raise ValueError(f"{name} is not a number")
    return value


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


def _read_cells(path: Path, sectors: dict[str, str] | None = None) -> dict[str, dict[str, float]]:
    """KPIs by cell key; a sector_key column goes to ``sectors``, as it is not a number."""
    cells = {}
    with path.open(newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            key = row.pop("cell_key")
            if sectors is not None:
                sectors[key] = row.pop("sector_key")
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
