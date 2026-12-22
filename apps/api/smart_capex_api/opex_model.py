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
"""

from __future__ import annotations

import csv
import json
import math
from collections.abc import Sequence
from dataclasses import replace
from functools import lru_cache
from pathlib import Path

import numpy as np

from .capex_model import CapexCell, CapexPrediction, PredictionUnavailable
from .v3_engine import ACTION_PRIORS, CellConfig

OPEX_ACTIONS = tuple(a for a, prior in ACTION_PRIORS.items() if prior[0] == "OPEX")
NOT_INSTALLED = "le modèle OPEX n’est pas installé sur ce serveur."
NOT_VALIDATED = "l’effet de cette action n’est pas validé."
NO_KPI = "cette cellule n’a pas les KPI nécessaires."
TOO_LIGHT = "la charge de cette cellule est trop faible."
MIN_PRB_5G = 10.0
MIN_SHARE_5G = 0.10
"""Smallest load and loss of users in the real 5G cases."""
HIGH_PRB = 80.0
LARGER_ERROR = f"Au-dessus de {HIGH_PRB:.0f} % de PRB, l’erreur est plus grande."
MIN_GAIN = 1.1
"""Smallest growth in users of a receiving band in the real cases, unless the folder says."""
MIN_ACTIVE = 0.05
"""Below this many active users, throughput and active users have no prediction."""


def evidence(action_id: str, technology: str) -> str:
    """How far an OPEX action is backed by data: validated, estimate or none."""
    if technology == "4G" and action_id == "interband_balancing":
        return "validated"
    if technology in ("4G", "5G") and action_id == "neighbour_offload":
        return "validated"
    if technology == "4G" and action_id == "downtilt":
        return "estimate"
    return "none"


class OpexModel:
    def __init__(self, folder: Path) -> None:
        import lightgbm as lgb

        meta = json.loads((folder / "model.json").read_text(encoding="utf-8"))
        if "opex" not in meta:
            raise PredictionUnavailable(NOT_INSTALLED)
        opex = meta["opex"]
        self._per_degree = float(opex["downtilt"]["points_per_degree"])
        self.period = str(meta["period"])
        self._cells = _read_cells(folder / "sectors.csv")
        # A folder made before these methods has no entry for them.
        self._busy = opex.get("busy_hour_4g")
        self._busy_cells: dict[str, dict[str, float]] = {}
        self._busy_bands: dict[str, dict[str, float]] = {}
        self._sector_of: dict[str, str] = {}
        if self._busy:
            self._busy_models = {
                output: (
                    list(self._busy[output]["features"]),
                    [lgb.Booster(model_file=str(folder / f)) for f in self._busy[output]["files"]],
                )
                for output in ("prb", "ln_throughput", "ln_active")
            }
            self._busy_cells = _read_cells(folder / "busy_cells_4g.csv")
            self._busy_bands = _read_cells(folder / "busy_bands_4g.csv", self._sector_of)
        self._nr = opex.get("neighbour_offload", {}).get("5G")
        self._cells_5g = _read_cells(folder / "sectors_5g.csv") if self._nr else {}

    def predict(
        self,
        configs: Sequence[CellConfig],
        target: str,
        action_id: str,
        share: float | None = None,
        tilt_delta_deg: float | None = None,
    ) -> CapexPrediction:
        cell = next(c for c in configs if c.cell_key == target)
        if evidence(action_id, cell.technology) == "none":
            raise PredictionUnavailable(NOT_VALIDATED)
        if action_id == "downtilt":
            return self._downtilt(cell, 2.0 if tilt_delta_deg is None else tilt_delta_deg)
        if cell.technology == "5G":
            return self._offload_5g(cell, share)
        if not self._busy:
            raise PredictionUnavailable(NOT_INSTALLED)
        if action_id == "neighbour_offload":
            return self._offload_4g(cell, share)
        return self._balancing(cell, share)

    def _downtilt(self, cell: CellConfig, degrees: float) -> CapexPrediction:
        if cell.cell_key not in self._cells:
            raise PredictionUnavailable(NO_KPI)
        before = self._cells[cell.cell_key]["prb0"]
        after = min(100.0, max(0.0, before - self._per_degree * degrees))
        cells = [CapexCell(cell.cell_key, "target", round(before, 1), round(after, 1))]
        notes = [f"downtilt de {degrees:g}°", f"KPI de départ : {self.period}"]
        return CapexPrediction("downtilt", cell.cell_key, cells, None, notes, validated=False)

    def _offload_5g(self, cell: CellConfig, share: float | None) -> CapexPrediction:
        if not self._nr:
            raise PredictionUnavailable(NOT_INSTALLED)
        if cell.cell_key not in self._cells_5g:
            raise PredictionUnavailable(NO_KPI)
        share = _checked_share(share, MIN_SHARE_5G, float(self._nr["max_share"]))
        before = self._cells_5g[cell.cell_key]["prb0"]
        if not before >= MIN_PRB_5G:
            raise PredictionUnavailable(TOO_LIGHT)
        few = f"Peu de cas réels au-dessus de {HIGH_PRB:.0f} % de PRB : ce résultat est moins sûr."
        return CapexPrediction(
            "neighbour_offload",
            cell.cell_key,
            [_cell(cell.cell_key, "target", before, -share * before)],
            float(self._nr["test_error_points"]),
            [f"{100 * share:.0f} % des utilisateurs quittent la cellule"],
            warnings=[few] if before > HIGH_PRB else [],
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

    def _offload_4g(self, cell: CellConfig, share: float | None) -> CapexPrediction:
        limits = self._busy["neighbour_offload"]
        kpi = self._busy_cells.get(cell.cell_key)
        if kpi is None:
            raise PredictionUnavailable(NO_KPI)
        share = _checked_share(share, float(limits["min_share"]), float(limits["max_share"]))
        before = kpi["prb0"]
        if not before >= limits["min_prb0"]:
            raise PredictionUnavailable(TOO_LIGHT)
        high = before > HIGH_PRB
        ratio = 1 - share
        result = CapexPrediction(
            "neighbour_offload",
            cell.cell_key,
            [_cell(cell.cell_key, "target", before, self._busy_change("prb", kpi, ratio))],
            float(limits["test_error_points_over_80" if high else "test_error_points"]),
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

    def _balancing(self, cell: CellConfig, share: float | None) -> CapexPrediction:
        limits = self._busy["interband_balancing"]
        kpi = self._busy_bands.get(cell.cell_key)
        if kpi is None:
            raise PredictionUnavailable(NO_KPI)
        least = float(self._busy["neighbour_offload"]["min_share"])
        share = _checked_share(share, least, float(limits["max_loss"]))
        before = kpi["prb0"]
        if not before >= limits["min_prb0"]:
            raise PredictionUnavailable(TOO_LIGHT)
        sector = self._sector_of[cell.cell_key]
        bands = {
            k: v
            for k, v in self._busy_bands.items()
            if self._sector_of[k] == sector and k != cell.cell_key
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
        known = {k: v for k, v in bands.items() if limits["min_prb0"] <= v["prb0"] <= HIGH_PRB}
        helpers = []
        if gain < limits.get("min_gain_factor", MIN_GAIN):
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
            float(
                limits["test_error_points_giving_over_80" if high else "test_error_points_giving"]
            ),
            [
                f"{100 * share:.0f} % des utilisateurs quittent la cellule",
                "répartis entre les autres bandes selon leurs utilisateurs actuels",
            ],
            warnings=warnings,
            busy_hour=True,
        )


def _cell(key: str, role: str, before: float, change: float) -> CapexCell:
    after = min(100.0, max(0.0, before + change))
    return CapexCell(key, role, round(before, 1), round(after, 1))


def _checked_share(share: float | None, least: float, most: float) -> float:
    if share is None:
        raise PredictionUnavailable("indiquez la part des utilisateurs à déplacer.")
    if not least - 1e-9 <= share <= most + 1e-9:
        raise PredictionUnavailable(
            "cette action n’a été testée que pour "
            f"{100 * least:.0f} à {100 * most:.0f} % des utilisateurs."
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
def _load(folder: str) -> OpexModel:
    return OpexModel(Path(folder))


def opex_model(folder: str) -> OpexModel:
    """The model of a private folder, read once. Raises when none is installed."""
    if not folder or not (Path(folder) / "sectors.csv").is_file():
        raise PredictionUnavailable(NOT_INSTALLED)
    return _load(folder)
