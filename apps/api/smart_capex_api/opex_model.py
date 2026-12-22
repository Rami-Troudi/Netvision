"""What measured data supports for the OPEX actions of a cell.

* Balancing between the bands of a sector: gradient boosted decision trees
  (LightGBM, Ke et al., NeurIPS 2017) trained on real, lasting shifts of users
  between bands. They turn the share of users moved into a change of the monthly
  average PRB, and were tested on areas left out of the training.
* Offload to the neighbours: you give the share of the cell's users that leaves,
  the model gives the new load of that cell. In 4G, gradient boosted trees with
  linear leaves (Shi, Li and Li, IJCAI 2019) trained on cells that lost users for
  good. In 5G, load in proportion to users, after the load equation of Siomina and
  Yuan (arXiv 1201.4116), which has no fitted value. Both were tested on areas left
  out. The load added to the neighbours could not be predicted and is not given.
* Downtilt: one average effect per degree, seen when comparing sectors that have
  different tilts. No dated tilt change was available to check it, so it is an
  estimate and is always returned as not validated.
* Power, uptilt of the facing cell, and every other action in 5G: nothing was
  validated, so no number is given.

The trees, the effect per degree and the KPIs are confidential. They are read
from the same private folder as the CAPEX model (``CAPEX_MODEL_DIR``):

    model.json     "opex": features, files and test error of the balancing
                   model, the effect per degree of tilt, and for each technology
                   of "neighbour_offload" the test error and the largest share of
                   users tested, with features and files in 4G
    <name>.txt     LightGBM model
    sectors.csv    cell_key, prb0, usr0, cqi0, bw, li: monthly averages of every
                   4G cell, its bandwidth and its layer number in training
    sectors_5g.csv cell_key, prb0: average PRB of the 5G cells over 21 days, all hours
"""

from __future__ import annotations

import csv
import json
import math
from collections.abc import Sequence
from functools import lru_cache
from pathlib import Path

import numpy as np

from .capex_model import CapexCell, CapexPrediction, PredictionUnavailable
from .v3_engine import ACTION_PRIORS, CellConfig

OPEX_ACTIONS = tuple(a for a, prior in ACTION_PRIORS.items() if prior[0] == "OPEX")
NOT_INSTALLED = "le modèle OPEX n’est pas installé sur ce serveur."
NOT_VALIDATED = "l’effet de cette action n’est pas validé."
MIN_PRB = 20.0
"""The balancing model was trained and tested on cells above this load."""
MIN_SECTOR_SHARE = 0.12
"""Smallest real shift in training, as a share of the sector's users."""
OFFLOAD_MIN_PRB = {"4G": 20.0, "5G": 10.0}
OFFLOAD_MIN_SHARE = 0.10
"""Smallest loss of users in the real cases, as a share of the cell's users."""
FEW_CASES_PRB = 80.0
"""Almost no real case started above this load."""


def evidence(action_id: str, technology: str) -> str:
    """How far an OPEX action is backed by data: validated, estimate or none."""
    if technology == "4G" and action_id == "interband_balancing":
        return "validated"
    if technology in OFFLOAD_MIN_PRB and action_id == "neighbour_offload":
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
        shift = opex["interband_balancing"]
        self._features = list(shift["features"])
        self._boosters = [lgb.Booster(model_file=str(folder / f)) for f in shift["files"]]
        self._error = float(shift["test_error_points"])
        self._per_degree = float(opex["downtilt"]["points_per_degree"])
        # A folder made before the offload method has no entry for it.
        self._offload = opex.get("neighbour_offload", {})
        self._offload_boosters = [
            lgb.Booster(model_file=str(folder / f))
            for f in self._offload.get("4G", {}).get("files", [])
        ]
        self.period = str(meta["period"])
        self._cells = _read_cells(folder / "sectors.csv")
        nr = folder / "sectors_5g.csv"
        self._cells_5g = _read_cells(nr) if nr.is_file() else {}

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
        if action_id == "neighbour_offload":
            return self._neighbour_offload(cell, share)
        if target not in self._cells:
            raise PredictionUnavailable("cette cellule n’a pas les KPI mensuels nécessaires.")
        if action_id == "downtilt":
            return self._downtilt(cell, 2.0 if tilt_delta_deg is None else tilt_delta_deg)
        return self._balancing(configs, cell, share)

    def _downtilt(self, cell: CellConfig, degrees: float) -> CapexPrediction:
        before = self._cells[cell.cell_key]["prb0"]
        after = min(100.0, max(0.0, before - self._per_degree * degrees))
        cells = [CapexCell(cell.cell_key, "target", round(before, 1), round(after, 1))]
        notes = [f"downtilt de {degrees:g}°", f"KPI de départ : {self.period}"]
        return CapexPrediction("downtilt", cell.cell_key, cells, None, notes, validated=False)

    def _neighbour_offload(self, cell: CellConfig, share: float | None) -> CapexPrediction:
        method = self._offload.get(cell.technology)
        if method is None:
            raise PredictionUnavailable(NOT_INSTALLED)
        kpi = (self._cells if cell.technology == "4G" else self._cells_5g).get(cell.cell_key)
        if kpi is None:
            raise PredictionUnavailable("cette cellule n’a pas les KPI mensuels nécessaires.")
        if share is None:
            raise PredictionUnavailable("indiquez la part des utilisateurs à déplacer.")
        most = float(method["max_share"])
        if not OFFLOAD_MIN_SHARE - 1e-9 <= share <= most + 1e-9:
            raise PredictionUnavailable(
                "cette action n’a été testée que pour "
                f"{100 * OFFLOAD_MIN_SHARE:.0f} à {100 * most:.0f} % des utilisateurs."
            )
        before = kpi["prb0"]
        if not before >= OFFLOAD_MIN_PRB[cell.technology]:
            raise PredictionUnavailable("la charge de cette cellule est trop faible.")
        if cell.technology == "5G":
            change = -share * before
        else:
            # "one" is the change if load followed users exactly; the trees correct it.
            x = {**kpi, "m": math.log(1 - share), "one": -share * before}
            row = np.array([[x[f] for f in method["features"]]])
            change = float(np.mean([b.predict(row) for b in self._offload_boosters]))
        after = min(100.0, max(0.0, before + change))
        return CapexPrediction(
            "neighbour_offload",
            cell.cell_key,
            [CapexCell(cell.cell_key, "target", round(before, 1), round(after, 1))],
            float(method["test_error_points"]),
            [
                f"{100 * share:.0f} % des utilisateurs quittent la cellule",
                f"KPI de départ : {self.period}",
            ],
            warning=(
                f"Peu de cas réels au-dessus de {FEW_CASES_PRB:.0f} % de PRB : "
                "ce résultat est moins sûr."
                if before > FEW_CASES_PRB
                else None
            ),
        )

    def _balancing(
        self, configs: Sequence[CellConfig], cell: CellConfig, share: float | None
    ) -> CapexPrediction:
        if share is None:
            raise PredictionUnavailable("indiquez la part des utilisateurs à déplacer.")
        sector = [
            c.cell_key
            for c in configs
            if (c.site_id, c.sector, c.technology) == (cell.site_id, cell.sector, "4G")
            and c.cell_key in self._cells
        ]
        kpi = {k: self._cells[k] for k in sector}
        users = sum(v["usr0"] for v in kpi.values())
        others = users - kpi[cell.cell_key]["usr0"]
        if len(sector) < 2 or others <= 0:
            raise PredictionUnavailable("aucune autre bande du secteur n’a de KPI mensuels.")
        if kpi[cell.cell_key]["prb0"] < MIN_PRB:
            raise PredictionUnavailable("la charge de cette cellule est trop faible.")
        share0 = {k: v["usr0"] / users for k, v in kpi.items()}
        own = share0[cell.cell_key]
        if share * own < MIN_SECTOR_SHARE - 1e-9:
            needed = math.ceil(100 * MIN_SECTOR_SHARE / own)
            if needed > 90:
                raise PredictionUnavailable("cette cellule porte trop peu d’utilisateurs.")
            raise PredictionUnavailable(
                f"aucun cas réel aussi petit : déplacez au moins {needed} % des utilisateurs."
            )
        rows, keys, light = [], [], 0
        for k, v in kpi.items():
            if v["prb0"] < MIN_PRB:
                light += 1
                continue
            # The other bands receive the users in proportion to those they already have.
            moved = -share * own if k == cell.cell_key else share * own * v["usr0"] / others
            x = {
                **v,
                "share0": share0[k],
                "ds": moved,
                "m": math.log(max(share0[k] + moved, 0.01) / max(share0[k], 0.01)),
                "oprb": sum(o["prb0"] for j, o in kpi.items() if j != k) / (len(kpi) - 1),
                "nl": float(len(kpi)),
            }
            rows.append([x[f] for f in self._features])
            keys.append(k)
        change = np.mean([b.predict(np.array(rows)) for b in self._boosters], axis=0)
        cells = []
        for k, d in zip(keys, change, strict=True):
            before = kpi[k]["prb0"]
            after = min(100.0, max(0.0, before + float(d)))
            role = "target" if k == cell.cell_key else "helper"
            cells.append(CapexCell(k, role, round(before, 1), round(after, 1)))
        cells.sort(key=lambda c: (c.role != "target", c.prb_before - c.prb_after))
        notes = [
            f"{100 * share:.0f} % des utilisateurs déplacés vers les autres bandes",
            f"KPI de départ : {self.period}",
        ]
        if light:
            notes.append(f"{light} bande(s) sous {MIN_PRB:.0f} % de PRB sans prédiction")
        return CapexPrediction("interband_balancing", cell.cell_key, cells, self._error, notes)


def _read_cells(path: Path) -> dict[str, dict[str, float]]:
    with path.open(newline="", encoding="utf-8") as fh:
        return {
            row.pop("cell_key"): {k: float(v) if v else math.nan for k, v in row.items()}
            for row in csv.DictReader(fh)
        }


@lru_cache(maxsize=2)
def _load(folder: str) -> OpexModel:
    return OpexModel(Path(folder))


def opex_model(folder: str) -> OpexModel:
    """The model of a private folder, read once. Raises when none is installed."""
    if not folder or not (Path(folder) / "sectors.csv").is_file():
        raise PredictionUnavailable(NOT_INSTALLED)
    return _load(folder)
