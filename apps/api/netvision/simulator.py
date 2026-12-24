"""The simulator: what each action does to the load of a cell and of the cells around it.

Everything starts from the network itself: the KPIs of a cell are the means of its busy
hours. No result was checked on this network, so each one is an estimate.

* Balancing between the bands of a 4G sector, and offload of a 4G or 5G cell to its
  neighbours: you give the share of the cell's users that leaves. The trained models of
  ``trees`` give the new PRB and, for an offload, the throughput and the active users.
  Where the users of an offload go is found by the radio model of ``antenna_model``.
* Balancing in 5G: two load formulas give the two ends of a range.
* Downtilt, power and uptilt of the facing cell: the radio model gives the users that
  stay and the load formulas give the new PRB, as a range that includes no change.
* Added band: the users spread over the bandwidths of the sector. Added sector and new
  site: the radio model with the new cells.
* Two actions together: the formulas only.

The load formulas have no fitted value. A cell that loses users is loaded while at least
one user is active, and the number of active users is Poisson (M/G/infinity queue,
Takacs, 1962): load = 1 - exp(-active users). A cell that gains users follows the
processor sharing queue: active users = load / (1 - load). In 5G no formula is known to
be the right one, so load in proportion to users is the other end of the range (load
equation of Siomina and Yuan, arXiv 1201.4116).
"""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field, replace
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
from .engine import (
    BANDS_4G,
    CHRONIC_MIN_DAYS,
    TRIAL_POWER_DB,
    TRIAL_TILT_DEG,
    CellConfig,
    CellDay,
    evidence,
)
from .prediction import CellLoad, Prediction, PredictionUnavailable
from .trees import change as trained_change

SHARE_ACTIONS = ("neighbour_offload", "interband_balancing")
ANTENNA_ACTIONS = ("downtilt", "tilt_power", "uptilt_facing")
NO_KPI = "cette cellule n’a pas les KPI nécessaires."
NO_OTHER_BAND = "aucune autre bande du secteur n’a les KPI nécessaires."
TOO_LIGHT = "la charge de cette cellule est trop faible."
WRONG_SIGN = "le modèle ne trouve pas d’effet net dans le sens attendu pour cette cellule."

# Limits of the simulator. They are choices, not measurements.
HIGH_PRB = 80.0
MIN_PRB = 10.0
MIN_SHARE, MAX_SHARE, SHARE_STEP = 0.10, 0.70, 0.01
MAX_SHARE_FULL_5G = 0.50
MIN_GAIN, MAX_GAIN = 1.1, 2.0
"""Balancing: users after / before of the other bands."""
MIN_ACTIVE = 0.05
"""Below this many active users, throughput and active users have no prediction."""
NEW_BAND_MHZ = {"L800": 10.0, "L1800": 20.0, "L2100": 15.0, "L2600": 20.0}
"""Usual bandwidth of an added 4G carrier."""
RECEIVERS_SHOWN = 6

MORE_POWER = (
    "Plus de puissance attire des utilisateurs : la charge de cette cellule monte. Pour la "
    "soulager, baissez la puissance."
)
FIXED_BEAM = "En 5G, le modèle radio suppose un faisceau fixe."
SECTOR_FULL = (
    f"Une autre bande du secteur est, ou passerait, au-dessus de {HIGH_PRB:.0f} % de PRB : "
    "l’équilibrage seul ne suffit pas pour ce secteur."
)


@dataclass(frozen=True)
class Kpi:
    """Means of a cell over its days; NaN when never measured."""

    prb: float
    users: float
    throughput: float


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
    """Where the users go with one action, and what was done."""

    moves: Moves
    done: str
    warnings: list[str] = field(default_factory=list)
    evidence: str = "physics"


@dataclass(frozen=True)
class ShareNeeded:
    """Share of the users that must leave a cell for its PRB to go below 80 %."""

    needed: float | None
    """None when no share up to ``most`` is enough."""
    most: float | None
    """Largest share that can be predicted here."""
    sector_full: bool = False
    """Balancing: another band is above 80 % PRB, or would go above it."""


def cell_kpis(days: Iterable[CellDay]) -> dict[str, Kpi]:
    """Means of each cell without the missing values. A cell without any PRB is left out."""
    values: dict[str, tuple[list[float], ...]] = {}
    for d in days:
        kept = values.setdefault(d.cell_key, ([], [], []))
        for found, value in zip(kept, (d.prb, d.users, d.throughput_kbps), strict=True):
            if value is not None and math.isfinite(value):
                found.append(value)
    return {
        key: Kpi(*(sum(v) / len(v) if v else math.nan for v in kept))
        for key, kept in values.items()
        if kept[0]
    }


class Simulator:
    """The actions on one cell, with the cells around it."""

    def __init__(
        self,
        configs: Sequence[CellConfig],
        days: Iterable[CellDay],
        target: str,
        synthetic: bool = False,
    ) -> None:
        self.configs = {c.cell_key: c for c in configs}
        self.cell = self.configs[target]
        days = [d for d in days if d.cell_key in self.configs]
        self.kpis = cell_kpis(days)
        over = Counter(d.cell_key for d in days if d.prb is not None and d.prb > HIGH_PRB)
        self._full = {k for k, n in over.items() if n >= CHRONIC_MIN_DAYS}
        """Cells congested on too many days to take more users."""
        measured = sum(d.cell_key == target and d.prb is not None for d in days)
        source = "synthétiques" if synthetic else "du réseau importé"
        self._note = f"KPI {source}, moyenne de {measured} jours à l’heure de pointe"

    # --- What the page asks ----------------------------------------------------

    def predict(self, steps: Sequence[Step]) -> Prediction:
        """One action, or two together."""
        kpi, first = self._before(), steps[0]
        if "interband_balancing" in [s.action_id for s in steps] and math.isnan(kpi.users):
            raise PredictionUnavailable(NO_KPI)
        if len(steps) == 2:
            one, two = (self._effect(step) for step in steps)
            both = Effect(
                one.moves.then(two.moves),
                f"{one.done} ; {two.done}",
                list(dict.fromkeys([*one.warnings, *two.warnings])),
            )
            result = self._with_formulas(first.action_id, both)
        elif first.action_id == "neighbour_offload":
            result = self._offload(first.share)
        elif first.action_id == "interband_balancing" and self.cell.technology == "4G":
            result = self._balancing(first.share)
        else:
            result = self._with_formulas(first.action_id, self._effect(first))
        return replace(result, notes=[*result.notes, self._note])

    def share_range(self, action_id: str) -> tuple[float, float] | None:
        """Smallest and largest share of the users that ``predict`` accepts."""
        if action_id not in SHARE_ACTIONS:
            return None
        kpi = self.kpis.get(self.cell.cell_key)
        full = kpi is not None and kpi.prb > HIGH_PRB
        if self.cell.technology == "5G" and action_id == "neighbour_offload" and full:
            return MIN_SHARE, MAX_SHARE_FULL_5G
        return MIN_SHARE, MAX_SHARE

    def share_needed(self, action_id: str) -> ShareNeeded | None:
        """For a 4G cell above 80 % PRB: the smallest share that brings it below, if any.

        For a downtilt it is the target, the same as for an offload.
        """
        kpi = self.kpis.get(self.cell.cell_key)
        if self.cell.technology != "4G" or action_id not in (*SHARE_ACTIONS, "downtilt"):
            return None
        if kpi is None or not kpi.prb > HIGH_PRB:
            return None
        most = MAX_SHARE
        if action_id == "interband_balancing":
            others = sum(k.users for k in self._other_bands().values())
            if not (others > 0 and kpi.users > 0):
                return None
            most = min(most, (MAX_GAIN - 1) * others / kpi.users)
        first, last = round(MIN_SHARE / SHARE_STEP), math.floor(most / SHARE_STEP + 1e-9)
        shares = [n * SHARE_STEP for n in range(first, last + 1)]
        if not shares:
            return ShareNeeded(None, None)
        changes = trained_change("prb_4g", kpi.prb, [1 - share for share in shares])
        needed = next(
            (s for s, c in zip(shares, changes, strict=True) if c < 0 and kpi.prb + c < HIGH_PRB),
            None,
        )
        full = False
        if needed is not None and action_id == "interband_balancing":
            try:
                full = SECTOR_FULL in self._balancing(needed).warnings
            except PredictionUnavailable:
                pass
        found = None if needed is None else round(needed, 2)
        return ShareNeeded(found, round(shares[-1], 2), full)

    # --- With the trained models -----------------------------------------------

    def _offload(self, share: float | None) -> Prediction:
        kpi, share = self._before(), self._checked_share("neighbour_offload", share)
        ratio, nr = 1 - share, self.cell.technology == "5G"
        key = self.cell.cell_key
        result = Prediction(
            "neighbour_offload",
            [_moved(key, "target", kpi.prb, ratio, "prb_5g" if nr else "prb_4g")],
            "estimate",
            [_leaving(share)],
        )
        if kpi.throughput > 0 and kpi.users > MIN_ACTIVE:

            def times(output: str) -> float:
                known = (kpi.prb, [ratio], kpi.throughput, kpi.users)
                return math.exp(trained_change(output, *known)[0])

            thr = kpi.throughput * times("throughput_5g" if nr else "throughput_4g")
            # In 5G the active users follow the users that stay.
            users = kpi.users * (ratio if nr else times("active_4g"))
            result = replace(
                result,
                throughput_kbps=(round(kpi.throughput), round(thr)),
                active_users=(round(kpi.users, 2), round(users, 2)),
            )
        try:
            effect = self._offset(share)
        except PredictionUnavailable:
            return result
        receivers, full = self._receivers(effect.moves)
        return replace(
            result,
            cells=[*result.cells, *receivers],
            notes=[*result.notes, effect.done],
            warnings=[*effect.warnings, *full],
        )

    def _balancing(self, share: float | None) -> Prediction:
        kpi, share = self._before(), self._checked_share("interband_balancing", share)
        bands = self._other_bands()
        others = sum(b.users for b in bands.values())
        if not others > 0:
            raise PredictionUnavailable(NO_OTHER_BAND)
        # The other bands receive the users in proportion to those they already have.
        gain = 1 + share * kpi.users / others
        if gain > MAX_GAIN:
            raise PredictionUnavailable("les autres bandes recevraient trop d’utilisateurs.")
        target = _moved(self.cell.cell_key, "target", kpi.prb, 1 - share, "prb_4g")
        warnings, helpers = [], []
        full = sum(b.prb > HIGH_PRB for b in bands.values())
        if full:
            warnings.append(
                f"{full} bande(s) du secteur déjà au-dessus de {HIGH_PRB:.0f} % de PRB : "
                "peu de place pour ces utilisateurs, effet non prédit."
            )
        for key, band in bands.items():
            if gain < MIN_GAIN or not MIN_PRB <= band.prb <= HIGH_PRB:
                continue
            try:
                helpers.append(_moved(key, "helper", band.prb, gain, "prb_4g"))
            except PredictionUnavailable:
                continue
        weak = len(bands) - full - len(helpers)
        if weak:
            warnings.append(f"{weak} bande(s) du secteur : effet trop faible pour être prédit.")
        sisters = [c for c in self._sisters() if c.cell_key not in self.kpis]
        if sisters:
            warnings.append(
                f"{len(sisters)} bande(s) du secteur sans KPI : aucun utilisateur ne leur est "
                "attribué."
            )
        helpers.sort(key=lambda c: c.prb_before - c.prb_after)
        if full or any(c.prb_after > HIGH_PRB for c in helpers):
            warnings.append(SECTOR_FULL)
        note = "répartis entre les autres bandes selon leurs utilisateurs actifs"
        return Prediction(
            "interband_balancing",
            [target, *helpers],
            "estimate",
            [_leaving(share), note],
            warnings,
        )

    # --- With the radio model and the formulas ---------------------------------

    def _with_formulas(self, action_id: str, effect: Effect) -> Prediction:
        kpi = self._before()
        receivers, full = self._receivers(effect.moves)
        return Prediction(
            action_id,
            [_estimated(self.cell, kpi.prb, effect.moves.kept), *receivers],
            effect.evidence,
            [effect.done],
            [*effect.warnings, *full],
        )

    def _effect(self, step: Step) -> Effect:
        """Where the users go with one action."""
        action = step.action_id
        if action == "neighbour_offload":
            return self._offset(self._checked_share(action, step.share))
        if action == "interband_balancing":
            return self._spread(self._checked_share(action, step.share))
        if action in ANTENNA_ACTIONS:
            return self._antenna(step)
        return self._new_cells(action)

    def _offset(self, share: float) -> Effect:
        """A share of the users goes to the neighbours that a cell offset would reach."""
        area = ServiceArea(Bands(self.configs.values()), self.cell)
        offset, moves = area.offset_for(share)
        reached = 1 - sum(moves.kept) / 2
        warnings = []
        if reached < share - 0.02:
            warnings.append(
                f"Avec {MOST_OFFSET_DB:.0f} dB de décalage, le modèle radio ne déplace "
                f"qu’environ {100 * reached:.0f} % des utilisateurs."
            )
        # The share asked for leaves the cell, even past what the offset reaches.
        scale = share / reached if reached > 0 else 0.0
        to = {k: (a * scale, b * scale) for k, (a, b) in moves.to.items()}
        done = f"décalage d’environ {offset:.1f} dB vers les voisines"
        return Effect(Moves((1 - share, 1 - share), to), done, warnings)

    def _spread(self, share: float) -> Effect:
        """A share of the users goes to the other bands, in proportion to their users."""
        bands = self._other_bands()
        users = sum(b.users for b in bands.values())
        if not users > 0:
            raise PredictionUnavailable(NO_OTHER_BAND)
        to = {k: (share * b.users / users,) * 2 for k, b in bands.items()}
        done = f"{100 * share:.0f} % des utilisateurs vers {len(to)} bande(s) du secteur"
        gain = 1 + share * self.kpis[self.cell.cell_key].users / users
        full = any(
            max(_formula_loads(self.cell.technology, b.prb, gain)) > HIGH_PRB
            for b in bands.values()
        )
        return Effect(Moves((1 - share, 1 - share), to), done, [SECTOR_FULL] if full else [])

    def _antenna(self, step: Step) -> Effect:
        cell, configs, warnings = self.cell, self.configs, []
        power = step.action_id == "tilt_power"
        if power:
            room = cell.max_power_dbm - cell.power_dbm
            change = TRIAL_POWER_DB if step.power_delta_db is None else step.power_delta_db
            if change == 0:
                raise PredictionUnavailable("indiquez un changement de puissance.")
            if change > room + 0.05:
                raise PredictionUnavailable(f"la puissance peut monter de {room:.1f} dB au plus.")
            if change > 0:
                warnings.append(MORE_POWER)
        else:
            change = TRIAL_TILT_DEG if step.tilt_delta_deg is None else step.tilt_delta_deg
            if change <= 0:
                name = "downtilt" if step.action_id == "downtilt" else "uptilt"
                raise PredictionUnavailable(f"indiquez un {name} de plus de 0°.")
        area = ServiceArea(Bands(configs.values()), cell)
        if power:
            changed = replace(cell, power_dbm=cell.power_dbm + change)
            done = f"puissance {change:+g} dB"
        elif step.action_id == "downtilt":
            changed = replace(cell, tilt_deg=cell.tilt_deg + change)
            done = f"downtilt de {change:g}°"
        else:
            other = configs.get(step.facing or "") or next(iter(area.facing()), None)
            if other is None:
                raise PredictionUnavailable("aucune cellule en face.")
            # Only the cell of that sector on the same band takes over these users.
            sector = (other.site_id, other.sector, cell.technology, cell.band)
            other = next(
                (
                    c
                    for c in configs.values()
                    if (c.site_id, c.sector, c.technology, c.band) == sector
                ),
                other,
            )
            changed = replace(other, tilt_deg=other.tilt_deg - change)
            done = f"uptilt de {change:g}° de {other.cell_key}"
        if cell.technology == "5G":
            warnings.append(FIXED_BEAM)
        return Effect(no_change_too(area.changed(changed)), done, warnings)

    def _new_cells(self, action_id: str) -> Effect:
        """An added band, sector or site, from the bandwidths or the radio model."""
        cell = self.cell
        site = [c for c in self.configs.values() if c.site_id == cell.site_id]
        if action_id == "add_band":
            added = new_band(cell, site) if cell.technology == "4G" else None
            if added is None:
                raise PredictionUnavailable("aucune bande 4G à ajouter.")
            band, width, moves = added
            done = f"nouvelle porteuse {band} ({width:.0f} MHz) sur le secteur"
            return Effect(moves, done, evidence="estimate")
        bands = Bands(self.configs.values())
        area = ServiceArea(bands, cell)
        if action_id == "add_sector":
            sector, moves = best_new_sector(area, [c.azimuth_deg for c in site])
            return Effect(no_change_too(moves), f"nouveau secteur à {sector.azimuth_deg:.0f}°")
        distance, moves = best_new_site(area, bands)
        backed = evidence(action_id, cell.technology, distance)
        moves = no_change_too(moves) if backed == "physics" else moves
        return Effect(moves, f"nouveau site à {distance:.0f} m devant la cellule", evidence=backed)

    # --- Around the cell -------------------------------------------------------

    def _before(self) -> Kpi:
        kpi = self.kpis.get(self.cell.cell_key)
        if kpi is None:
            raise PredictionUnavailable(NO_KPI)
        if kpi.prb < MIN_PRB:
            raise PredictionUnavailable(TOO_LIGHT)
        return kpi

    def _checked_share(self, action_id: str, share: float | None) -> float:
        if share is None:
            raise PredictionUnavailable("indiquez la part des utilisateurs à déplacer.")
        least, most = self.share_range(action_id)
        if not least - 1e-9 <= share <= most + 1e-9:
            raise PredictionUnavailable(
                f"la part acceptée ici va de {100 * least:.0f} à {100 * most:.0f} % des "
                "utilisateurs."
            )
        return share

    def _sisters(self) -> list[CellConfig]:
        sector = (self.cell.site_id, self.cell.sector, self.cell.technology)
        return [
            c
            for c in self.configs.values()
            if (c.site_id, c.sector, c.technology) == sector and c != self.cell
        ]

    def _other_bands(self) -> dict[str, Kpi]:
        """The bands of the sector with users; those with room, unless none has any."""
        found = {c.cell_key: self.kpis.get(c.cell_key) for c in self._sisters()}
        found = {k: v for k, v in found.items() if v is not None and v.users > 0}
        return {k: v for k, v in found.items() if k not in self._full} or found

    def _receivers(self, moves: Moves) -> tuple[list[CellLoad], list[str]]:
        """The cells that take the users and their loads, and a warning for each that fills up."""
        own = self.kpis.get(self.cell.cell_key)
        found, full = [], []
        for key, shares in moves.to.items():
            kpi = self.kpis.get(key)
            if kpi is None or own is None:
                continue
            ratios = [receiver_ratio(share, own.users, kpi.users) for share in shares]
            if None in ratios:
                continue
            after = _estimated(self.configs[key], kpi.prb, ratios, "neighbour")
            if after.prb_after_range[1] - after.prb_before < 0.1:
                continue
            found.append(after)
            if after.prb_before <= HIGH_PRB < sum(after.prb_after_range) / 2:
                full.append(f"{key} passerait au-dessus de {HIGH_PRB:.0f} % de PRB.")
        found.sort(key=lambda c: (c.prb_before - c.prb_after_range[1], c.cell_key))
        return found[:RECEIVERS_SHOWN], full


def _leaving(share: float) -> str:
    return f"{100 * share:.0f} % des utilisateurs quittent la cellule"


def _moved(key: str, role: str, before: float, ratio: float, output: str) -> CellLoad:
    """New PRB of a cell whose users are multiplied by ratio, from the trained model."""
    found = trained_change(output, before, [ratio])[0]
    # More load with fewer users, or the reverse, is not an effect: no number.
    if found * (ratio - 1) <= 0:
        raise PredictionUnavailable(WRONG_SIGN)
    return CellLoad(key, role, round(before, 1), _percent(before + found))


def _estimated(
    cell: CellConfig, before: float, ratios: Iterable[float], role: str = "target"
) -> CellLoad:
    """The range of PRB that the formulas give for these changes of users."""
    low, high = simulated_loads(cell.technology, before, ratios)
    return CellLoad(cell.cell_key, role, round(before, 1), None, (_percent(low), _percent(high)))


def _percent(value: float) -> float:
    return round(float(min(100.0, max(0.0, value))), 1)


# --- Shared with the recommendation engine -------------------------------------


def _formula_change(prb: Any, ratio: float) -> Any:
    """PRB change in points from the two queueing formulas."""
    p = np.clip(np.divide(prb, 100), 0.001, 0.995)
    if ratio < 1:
        return 100 * (1 - (1 - p) ** ratio) - prb
    active = p / (1 - p) * ratio
    return 100 * active / (1 + active) - prb


def _formula_loads(technology: str, prb: Any, ratio: float) -> list[Any]:
    """PRB when the users are multiplied by ratio; ``prb`` is a number or an array of days."""
    if ratio == 1:
        return [prb]
    loads = [prb + _formula_change(prb, ratio)]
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
    """Nothing proves this effect on a real antenna: having none stays possible."""
    kept = (min(1.0, *moves.kept), max(1.0, *moves.kept))
    return Moves(kept, {k: (0.0, high) for k, (_, high) in moves.to.items()})


def new_band(cell: CellConfig, site_cells: Iterable[CellConfig]) -> tuple[str, float, Moves] | None:
    """The next 4G band for a sector, its bandwidth and the users that stay on the cell.

    At best the users spread over the bands of the sector in proportion to their
    bandwidth. At worst none moves: that is the other end of the range.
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
