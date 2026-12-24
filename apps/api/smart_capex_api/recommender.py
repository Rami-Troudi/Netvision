"""The recommendation engine: simulate every action and setting, keep the best one.

For each chronically congested cell, every action that applies is simulated with several
settings, day by day at the busy hour:

* where the users go: the radio model of ``antenna_model``, or the other bands of the
  sector in proportion to their users;
* what it does to the loads: the published load formulas of ``opex_model``, for the cell
  that loses users and for each cell that receives them.

A setting is clean when no other cell becomes chronically loaded, and none that already is
gets more congested days. The smallest clean setting that solves the cell is kept for each
action. Then the actions are ordered: those that solve the cell first, a range that includes
no change after the others; then OPEX before CAPEX; then the ones best backed by real cases.
The middle of a range is what counts.

Each step is only tried when the one before does not solve the cell: one action on the
existing site, then two of them together, and a new site last.

Only the load is simulated: a congested day is solved when its PRB is no longer above
80 %. Throughput and radio quality are not. The gains are estimates, not promises.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from itertools import combinations
from typing import Any

import numpy as np

from .antenna_model import Bands, Moves, ServiceArea, best_new_sector, best_new_site
from .capex_model import PredictionUnavailable
from .opex_model import new_band, no_change_too, receiver_ratio, simulated_loads
from .v3_engine import (
    ACTION_PRIORS,
    BANDS_4G,
    CAPEX_LADDER,
    CHRONIC_MIN_DAYS,
    EVIDENCE_ORDER,
    MAX_SECTORS,
    MONTH_DAYS,
    OVERSHOOT_TA_FACTOR,
    PRB_CONGESTED,
    CellConfig,
    CellCongestion,
    CellDay,
    classify_cell,
    evidence,
    nearest_site_m,
)

SHARES = tuple(n / 100 for n in range(10, 75, 5))
MAX_GAIN = 2.0
"""Balancing: the other bands never receive more than they already have."""
TILTS = (1.0, 2.0, 3.0, 4.0, 5.0, 6.0)
MOST_TILT = 10.0
UPTILTS = (1.0, 2.0, 3.0, 4.0)
POWERS = (-1.0, -2.0, -3.0, -4.0, -5.0, -6.0)
OFFSETS = (1.0, 2.0, 3.0, 4.0, 5.0, 6.0)
FACING_TRIED = 3
SAME_ANTENNA = {"downtilt", "tilt_power"}
"""Not tried together: the radio model gives each one alone."""
NO_SIMULATION = "no_simulation"
NOTHING_ELSE = "aucune autre action ne suffit : "
HELPERS_SHOWN = 6
MIN_SHARE_SHOWN = 0.02


@dataclass
class ActionCandidate:
    """One action with its best setting and what the simulation gives."""

    action_id: str
    family: str
    label: str
    recovery_rate: float | None = None
    """Part of the lost users that is recovered."""
    recovered_users_month: float | None = None
    recovered_gb_month: float | None = None
    helpers: tuple[str, ...] = ()
    reason: str = ""
    setting: dict[str, Any] = field(default_factory=dict)
    """What to enter in the simulator to find this result again. ``also`` holds the second
    action, with its own setting, when two are needed."""
    days_before: int | None = None
    days_after: int | None = None
    days_after_range: tuple[int, int] | None = None
    overloads: tuple[str, ...] = ()
    """Cells that would become chronically loaded, or that already are and would get worse."""

    @property
    def steps(self) -> list[str]:
        """The action, then the second one if there is one."""
        also = self.setting.get("also")
        return [self.action_id, also["action_id"]] if also else [self.action_id]

    @property
    def tier(self) -> int:
        """0 solves the cell, 1 solves it if the middle of the range is right, 2 may solve it,
        3 only helps, 4 overloads another cell, 5 unknown."""
        if self.days_after is None or self.days_after_range is None:
            return 5
        best, worst = self.days_after_range
        if self.overloads:
            return 4
        if self.days_after < CHRONIC_MIN_DAYS:
            # A range that includes no change never counts as a sure solution. The rungs of
            # the CAPEX ladder stay together, so that a new site does not pass a new band.
            return 1 if worst == self.days_before or self.family == "CAPEX" else 0
        return 2 if best < CHRONIC_MIN_DAYS else 3


@dataclass
class Recommendation:
    cell_key: str
    site_id: str
    technology: str
    band: str
    priority: str | None
    days_congested: int
    days_observed: int
    lost_users_month: float
    lost_gb_month: float
    action: ActionCandidate | None
    alternatives: list[ActionCandidate] = field(default_factory=list)
    exclusion: str | None = None
    rank: int | None = None


class Series:
    """Busy-hour PRB, active users and traffic of every cell, one column per day."""

    def __init__(self, configs: Mapping[str, CellConfig], days: Iterable[CellDay]) -> None:
        days = [d for d in days if d.cell_key in configs]
        self.days = sorted({d.day for d in days})
        column = {day: i for i, day in enumerate(self.days)}
        self.of: dict[str, np.ndarray] = {}
        for d in days:
            if d.cell_key not in self.of:
                self.of[d.cell_key] = np.full((3, len(self.days)), np.nan)
            values = [np.nan if v is None else v for v in (d.prb, d.users, d.traffic_gb)]
            self.of[d.cell_key][:, column[d.day]] = values

    def users(self, key: str) -> float:
        """Mean active users; NaN when never measured."""
        values = self.of[key][1] if key in self.of else np.empty(0)
        values = values[np.isfinite(values)]
        return float(values.mean()) if len(values) else math.nan

    def full(self, key: str) -> bool:
        """Chronically loaded: such a cell has no room for more users."""
        return key in self.of and loaded_days(self.of[key][0]) >= CHRONIC_MIN_DAYS


def loaded_days(prb: np.ndarray) -> int:
    return int((prb > PRB_CONGESTED).sum())


def _excess(prb: np.ndarray) -> np.ndarray:
    return np.where(prb > PRB_CONGESTED, (prb - PRB_CONGESTED) / np.maximum(prb, 1.0), 0.0)


class Trial:
    """One congested cell, on which actions are tried."""

    def __init__(self, cell: CellConfig, series: Series, congested: Sequence[str]) -> None:
        self.cell, self.series = cell, series
        self.prb, self.active, self.gb = series.of[cell.cell_key]
        self.hot = np.isin(series.days, congested)
        self.scale = MONTH_DAYS / max(int(np.isfinite(self.prb).sum()), 1)
        self.users = series.users(cell.cell_key)
        self.tried: dict[str, list[tuple[Moves, str, dict[str, Any]]]] = defaultdict(list)

    def run(
        self, action_id: str, moves: Moves, reason: str, setting: dict[str, Any]
    ) -> ActionCandidate:
        self.tried[action_id].append((moves, reason, setting))
        return self.result(action_id, moves, reason, setting)

    def solved(self, moves: Moves) -> bool:
        after = sum(simulated_loads(self.cell.technology, self.prb, moves.kept)) / 2
        return int((self.hot & (after > PRB_CONGESTED)).sum()) < CHRONIC_MIN_DAYS

    def pair(self) -> ActionCandidate | None:
        """The two actions that solve the cell together, with the least effort.

        Each action was tried alone first. Nothing proves on real cases that two effects
        multiply: a pair is an estimate, whatever backs its actions.
        """
        order = [a for a in ACTION_PRIORS if a in self.tried]
        found = []
        for one, two in combinations(order, 2):
            if {one, two} == SAME_ANTENNA:
                continue
            both = [
                (first.then(second), f"{why} ; {also_why}", {**setting, "also": also})
                for first, why, setting in self.tried[one]
                for second, also_why, more in self.tried[two]
                for also in [{"action_id": two, **more}]
            ]
            for moves, reason, setting in sorted(both, key=lambda b: -sum(b[0].kept)):
                if self.solved(moves):
                    result = self.result(one, moves, reason, setting)
                    if result.tier <= 1:
                        found.append(result)
                        break
        return choose_action(found, self.cell.technology)[0]

    def result(
        self, action_id: str, moves: Moves, reason: str, setting: dict[str, Any]
    ) -> ActionCandidate:
        family, label = ACTION_PRIORS[action_id]
        if "also" in setting and ACTION_PRIORS[setting["also"]["action_id"]][0] == "CAPEX":
            family = "CAPEX"
        low, high = simulated_loads(self.cell.technology, self.prb, moves.kept)
        after = (low + high) / 2
        lost = self.hot * _excess(self.prb)
        left = self.hot * _excess(after)
        users, gb = (float(np.nansum(v * (lost - left))) for v in (self.active, self.gb))
        overloads = []
        for key, shares in moves.to.items():
            if key not in self.series.of:
                continue
            prb, active, traffic = self.series.of[key]
            ratio = receiver_ratio(sum(shares) / 2, self.users, self.series.users(key))
            if ratio is None:
                continue
            fuller = sum(simulated_loads(self.cell.technology, prb, (ratio,))) / 2
            if loaded_days(fuller) >= max(CHRONIC_MIN_DAYS, loaded_days(prb) + 1):
                overloads.append(key)
            added = np.maximum(_excess(fuller) - _excess(prb), 0.0)
            users -= float(np.nansum(active * added))
            gb -= float(np.nansum(traffic * added))
        lost_users = float(np.nansum(self.active * lost))
        known = [(sum(v), k) for k, v in moves.to.items() if k in self.series.of]
        shown = [
            k for v, k in sorted(known, key=lambda x: (-x[0], x[1])) if v / 2 >= MIN_SHARE_SHOWN
        ]
        days = [int((self.hot & (v > PRB_CONGESTED)).sum()) for v in (after, low, high)]
        return ActionCandidate(
            action_id,
            family,
            label,
            users / lost_users if lost_users else None,
            users * self.scale,
            gb * self.scale,
            tuple(shown[:HELPERS_SHOWN]),
            reason,
            setting,
            int(self.hot.sum()),
            days[0],
            (days[1], days[2]),
            tuple(sorted(overloads)),
        )


def _best_setting(found: Sequence[ActionCandidate]) -> ActionCandidate | None:
    """The smallest setting that solves the cell, else the one that recovers most users."""
    useful = [c for c in found if (c.recovered_users_month or 0.0) > 1e-9]
    if not useful:
        return None
    tier = min(c.tier for c in useful)
    same = [c for c in useful if c.tier == tier]
    return same[0] if tier <= 2 else max(same, key=lambda c: c.recovered_users_month or 0.0)


def _candidates(
    cell: CellConfig,
    cong: CellCongestion,
    site_cells: Sequence[CellConfig],
    series: Series,
    bands: Bands,
    nearest_m: float,
) -> list[ActionCandidate]:
    trial = Trial(cell, series, cong.congested_days)
    out: list[ActionCandidate | None] = []
    others = [c for c in site_cells if c.technology == cell.technology and c != cell]

    # Balancing: the other bands of the sector take the users, in proportion to theirs. A band
    # that is congested itself takes none.
    sisters = {c.cell_key: series.users(c.cell_key) for c in others if c.sector == cell.sector}
    sisters = {k: v for k, v in sisters.items() if v > 0 and not series.full(k)}
    total = sum(sisters.values())
    if total > 0 and trial.users > 0:
        tried = []
        for share in SHARES:
            if share * trial.users / total > MAX_GAIN - 1:
                break
            to = {k: (share * v / total,) * 2 for k, v in sisters.items()}
            reason = f"{100 * share:.0f} % des utilisateurs vers {len(sisters)} bande(s) du secteur"
            moves = Moves((1 - share, 1 - share), to)
            tried.append(trial.run("interband_balancing", moves, reason, {"share": share}))
        out.append(_best_setting(tried))

    try:
        area = ServiceArea(bands, cell)
    except PredictionUnavailable:
        area = None
    if area is not None:
        out += _radio_candidates(trial, cong, area, nearest_m)
        turns = [c.azimuth_deg for c in site_cells]
        if len({c.sector for c in site_cells}) < MAX_SECTORS:
            sector, moves = best_new_sector(area, turns)
            reason = f"nouveau secteur à {sector.azimuth_deg:.0f}°"
            out.append(_best_setting([trial.run("add_sector", no_change_too(moves), reason, {})]))

    if cell.technology == "4G" and (added := new_band(cell, others)):
        band, width, moves = added
        reason = f"nouvelle porteuse {band} ({width:.0f} MHz) sur le secteur"
        out.append(_best_setting([trial.run("add_band", moves, reason, {})]))
    found = [c for c in out if c is not None]
    if any(c.tier <= 1 for c in found):
        return found
    if both := trial.pair():
        return [both, *found]
    # Nothing on the existing sites is enough: only now a new site.
    try:
        distance, moves = best_new_site(area, bands) if area else (0.0, None)
    except PredictionUnavailable:
        moves = None
    if moves is not None:
        if evidence("new_site", cell.technology, distance) == "physics":
            moves = no_change_too(moves)
        reason = f"{NOTHING_ELSE}nouveau site à {distance:.0f} m devant la cellule"
        site = trial.run("new_site", moves, reason, {"distance_m": round(distance)})
        found += [c for c in [_best_setting([site])] if c]
    return found


def _radio_candidates(
    trial: Trial, cong: CellCongestion, area: ServiceArea, nearest_m: float
) -> list[ActionCandidate | None]:
    """Offload, tilt, power and uptilt of a facing cell, each at its best setting."""
    cell, out = trial.cell, []
    tried = []
    for offset in OFFSETS:
        moves = area.offset(offset)
        share = 1 - sum(moves.kept) / 2
        if not SHARES[0] <= share <= SHARES[-1]:
            continue
        reason = f"décalage de {offset:.0f} dB : environ {100 * share:.0f} % des utilisateurs"
        setting = {"share": round(share, 2)}
        tried.append(trial.run("neighbour_offload", moves, reason, setting))
    out.append(_best_setting(tried))

    tried = []
    for facing in area.facing()[:FACING_TRIED]:
        for degrees in UPTILTS:
            if facing.tilt_deg - degrees < 0:
                break
            moves = no_change_too(area.changed(replace(facing, tilt_deg=facing.tilt_deg - degrees)))
            reason = f"-{degrees:.0f}° de tilt sur {facing.cell_key}"
            setting = {"tilt_delta_deg": degrees, "facing": facing.cell_key}
            found = trial.run("uptilt_facing", moves, reason, setting)
            # The cell that is tilted comes first: the simulator needs it.
            rest = tuple(k for k in found.helpers if k != facing.cell_key)
            tried.append(replace(found, helpers=(facing.cell_key, *rest)))
    out.append(_best_setting(sorted(tried, key=lambda c: c.setting["tilt_delta_deg"])))

    # Less reach only makes sense for a cell that reaches too far, as its users show.
    reach = cong.median_ta_p90_m
    if reach is None or not reach > OVERSHOOT_TA_FACTOR * nearest_m / 2:
        return out
    far = f"TA p90 {reach:.0f} m pour un site voisin à {nearest_m:.0f} m"
    for action_id, name, steps, reason in (
        ("downtilt", "tilt_deg", TILTS, "{far} : {step:+.0f}° de tilt"),
        ("tilt_power", "power_dbm", POWERS, "{far} : {step:+.0f} dB de puissance"),
    ):
        key = "tilt_delta_deg" if action_id == "downtilt" else "power_delta_db"
        tried = []
        for step in steps:
            changed = replace(cell, **{name: getattr(cell, name) + step})
            if changed.tilt_deg > max(MOST_TILT, cell.tilt_deg):
                break
            moves = no_change_too(area.changed(changed))
            text = reason.format(far=far, step=step)
            tried.append(trial.run(action_id, moves, text, {key: step}))
        out.append(_best_setting(tried))
    return out


def choose_action(
    candidates: Sequence[ActionCandidate], technology: str
) -> tuple[ActionCandidate | None, list[ActionCandidate]]:
    """The best action, then the others in order."""

    def key(c: ActionCandidate) -> tuple[int, int, int, int, int]:
        built = [a for a in c.steps if a in CAPEX_LADDER]
        # What has to be built: nothing, a band, a sector, one of them with another action,
        # both, a new site.
        effort = 0
        if built:
            effort = 5 if "new_site" in built else 2 + len(built) if len(c.steps) > 1 else 0
            effort = effort or 1 + CAPEX_LADDER.index(c.action_id)
        backed = max(EVIDENCE_ORDER.index(evidence(a, technology)) for a in c.steps)
        # Balancing comes first in the list: its users stay where they are.
        return (c.tier, effort, len(c.steps), backed, sum(order.index(a) for a in c.steps))

    order = list(ACTION_PRIORS)
    ordered = sorted(candidates, key=key)
    return (ordered[0] if ordered else None), ordered[1:]


def recommend(
    configs: Sequence[CellConfig], days: Iterable[CellDay]
) -> tuple[dict[str, CellCongestion], list[Recommendation]]:
    """Classify every cell and recommend the best action for each chronic, non-excluded cell.

    Each cell is looked at on its own, with the loads of today around it.

    Recommendations come back ranked network-wide by users recovered per month,
    then GB, then lost users.
    """
    by_key = {c.cell_key: c for c in configs}
    days = list(days)
    days_of: dict[str, dict[str, CellDay]] = defaultdict(dict)
    for d in days:
        if d.cell_key in by_key:
            days_of[d.cell_key][d.day] = d
    by_site: dict[str, list[CellConfig]] = defaultdict(list)
    for c in configs:
        by_site[c.site_id].append(c)
    series, bands, nearest_m = Series(by_key, days), Bands(configs), nearest_site_m(configs)

    congestion: dict[str, CellCongestion] = {}
    recs: list[Recommendation] = []
    for key, cell in by_key.items():
        own = sorted(days_of.get(key, {}).values(), key=lambda d: d.day)
        if not own:
            continue
        cong = classify_cell(cell.technology, own)
        congestion[key] = cong
        if not cong.chronic:
            continue
        action, rest, exclusion = None, [], cong.exclusion
        if not exclusion:
            nearest = nearest_m[cell.site_id]
            found = _candidates(cell, cong, by_site[cell.site_id], series, bands, nearest)
            action, rest = choose_action(found, cell.technology)
            exclusion = None if action else NO_SIMULATION
        recs.append(
            Recommendation(
                cell_key=key,
                site_id=cell.site_id,
                technology=cell.technology,
                band=cell.band,
                priority=cong.priority,
                days_congested=cong.days_congested,
                days_observed=cong.days_observed,
                lost_users_month=cong.lost_users_month,
                lost_gb_month=cong.lost_gb_month,
                action=action,
                alternatives=rest,
                exclusion=exclusion,
            )
        )

    def rank_key(r: Recommendation) -> tuple[bool, float, float, float]:
        users = (r.action.recovered_users_month or 0.0) if r.action else 0.0
        gb = (r.action.recovered_gb_month or 0.0) if r.action else 0.0
        return (r.action is None, -users, -gb, -r.lost_users_month)

    recs.sort(key=rank_key)
    for i, r in enumerate(recs, start=1):
        r.rank = i if r.action is not None else None
    return congestion, recs


def action_blocker(
    cell: CellConfig, site_cells: Sequence[CellConfig], action_id: str
) -> str | None:
    """Why an action cannot be applied to this cell, or None when it can."""
    same = [c for c in site_cells if c.technology == cell.technology and c != cell]
    if action_id == "add_band":
        if cell.technology != "4G":
            return "Ajout de bande : 4G uniquement."
        if {c.band for c in same} | {cell.band} >= set(BANDS_4G):
            return "Toutes les bandes 4G sont déjà sur le site."
    if action_id == "add_sector" and len({c.sector for c in site_cells}) >= MAX_SECTORS:
        return "Le site a déjà le nombre maximal de secteurs."
    if action_id == "interband_balancing" and all(c.sector != cell.sector for c in same):
        return "Aucune cellule d’appui disponible."
    return None
