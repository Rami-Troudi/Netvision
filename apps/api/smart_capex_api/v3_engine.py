"""NetVision V3 core: per-cell congestion and rule-based recommendations.

Pure functions, no database access. The same code runs on synthetic and on
real (Orange) inputs as long as they follow the dataclasses below.

Rules in force (decided for V3):

* Congestion is Orange's "Threshold and KPIs" rule as Smart CapEx applies it,
  evaluated once per cell and day at the cell's busy hour: PRB > 80 %, user
  DL throughput below 3 Mbps (4G) or 10 Mbps (5G), and more than 2.5 users.
* OPEX actions are limited to the cahier's list (downtilt, uptilt of the
  facing site, tilt/power, inter-band balancing, neighbour offload) and apply
  to 4G and 5G. CAPEX is the simple ladder band -> sector -> new site.
* No monetisation. Gains are users (UE) and traffic (GB) recovered per month;
  costs are never part of the ranking.

Thresholds that the cahier does not fix (chronic days, P0 cut-off, spare
capacity, facing angles) are module constants so they can be tuned in one
place; they are engineering defaults, not Orange-confirmed values.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace

# --- Congestion rule -------------------------------------------------------

PRB_CONGESTED = 80.0
USERS_HIGH = 2.5
THROUGHPUT_LOW_KBPS = {"4G": 3_000.0, "5G": 10_000.0}
PRB_HELPER_MAX = 70.0
"""A helper cell (sister band, neighbour, facing cell) must stay below this PRB."""

CHRONIC_MIN_DAYS = 5
"""Chronic congestion: congested on at least 5 of the observed days (5 of 28)."""
P0_MIN_SHARE = 0.75
P0_MIN_PRB = 90.0
"""P0: congested on >= 75 % of observed days with mean congested PRB >= 90 %."""
MONTH_DAYS = 30.0

# --- Exclusions ------------------------------------------------------------

COVERAGE_LIMITED_CQI = 7.0
"""Median busy-hour CQI below this means the cell is coverage limited."""
CORE_LIMITED_S1 = 95.0
CORE_HEALTHY_RRC = 98.0

# --- Geometry --------------------------------------------------------------

NEIGHBOUR_MAX_SITES = 6
NEIGHBOUR_RADIUS_FACTOR = 2.5
NEIGHBOUR_RADIUS_MIN_M = 1_500.0
BEAM_HALF_ANGLE = 60.0
FACING_HALF_ANGLE = 45.0
OVERLAP_MAX_TILT = 5.0
"""A neighbour tilted more than this does not overlap the congested cell today."""
UPTILT_MIN_TILT = 6.0
"""Only a facing cell tilted at least this much has room for an uptilt."""
DOWNTILT_MAX_TILT = 3.0
OVERSHOOT_TA_FACTOR = 1.5
"""Overshooting: busy-hour TA p90 above 1.5x half the distance to the nearest site."""
TRIAL_TILT_DEG = 2.0
TRIAL_POWER_DB = -3.0
"""The changes tried in the radio model before a downtilt or a lower power is put forward."""

# --- Actions ---------------------------------------------------------------

ACTION_PRIORS: dict[str, tuple[str, float | None, str]] = {
    "interband_balancing": ("OPEX", 0.40, "Équilibrage de charge inter-bandes"),
    "neighbour_offload": ("OPEX", 0.35, "Délestage vers les voisines"),
    "uptilt_facing": ("OPEX", 0.15, "Uptilt du site en vis-à-vis"),
    "downtilt": ("OPEX", 0.15, "Downtilt de la cellule"),
    "tilt_power": ("OPEX", 0.15, "Ajustement tilt / puissance"),
    "add_band": ("CAPEX", 0.50, "Ajout de bande / porteuse"),
    "add_sector": ("CAPEX", 0.85, "Ajout de secteur"),
    "new_site": ("CAPEX", None, "Nouveau site"),
}
EVIDENCE_ORDER = ("validated", "estimate", "physics")


def evidence(action_id: str, technology: str) -> str:
    """How far real data backs the effect of an OPEX action.

    validated: tested on real cases. physics: a model or formula that real data did not
    confirm. ``OpexModel.evidence`` adds estimate: a tested action, by formula only.
    """
    if technology == "4G" and action_id == "interband_balancing":
        return "validated"
    if technology in ("4G", "5G") and action_id == "neighbour_offload":
        return "validated"
    return "physics"


CAPEX_LADDER = ("add_band", "add_sector", "new_site")
BANDS_4G = ("L800", "L1800", "L2100", "L2600")
MAX_SECTORS = 4


@dataclass(frozen=True)
class CellConfig:
    cell_key: str
    site_id: str
    sector: int
    technology: str
    band: str
    azimuth_deg: float
    tilt_deg: float
    """Total downtilt (mechanical + electrical)."""
    height_m: float
    power_dbm: float
    max_power_dbm: float
    bandwidth_mhz: float
    longitude: float
    latitude: float


@dataclass(frozen=True)
class CellDay:
    cell_key: str
    day: str
    prb: float | None
    throughput_kbps: float | None
    users: float | None
    traffic_gb: float | None
    cqi: float | None = None
    ta_p90_m: float | None = None
    s1_success: float | None = None
    rrc_success: float | None = None


@dataclass
class CellCongestion:
    cell_key: str
    technology: str
    days_observed: int
    days_congested: int
    chronic: bool
    priority: str | None
    mean_prb_congested: float | None
    lost_users_month: float
    lost_gb_month: float
    median_cqi: float | None
    median_ta_p90_m: float | None
    exclusion: str | None
    congested_days: tuple[str, ...] = ()


@dataclass
class ActionCandidate:
    action_id: str
    family: str
    label: str
    recovery_rate: float | None
    feasibility: float
    recovered_users_month: float | None
    recovered_gb_month: float | None
    helpers: tuple[str, ...] = ()
    reason: str = ""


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


# --- Congestion ------------------------------------------------------------


def is_congested(technology: str, day: CellDay) -> bool:
    if day.prb is None or day.throughput_kbps is None or day.users is None:
        return False
    limit = THROUGHPUT_LOW_KBPS.get(technology.upper(), THROUGHPUT_LOW_KBPS["4G"])
    return day.prb > PRB_CONGESTED and day.throughput_kbps < limit and day.users > USERS_HIGH


def excess_share(prb: float | None) -> float:
    if prb is None or prb <= PRB_CONGESTED:
        return 0.0
    return (prb - PRB_CONGESTED) / prb


def _median(values: Iterable[float | None]) -> float | None:
    data = sorted(v for v in values if v is not None and math.isfinite(v))
    if not data:
        return None
    mid = len(data) // 2
    return data[mid] if len(data) % 2 else (data[mid - 1] + data[mid]) / 2


def classify_cell(technology: str, days: Sequence[CellDay]) -> CellCongestion:
    observed = [d for d in days if d.prb is not None]
    congested = [d for d in observed if is_congested(technology, d)]
    n_obs = len(observed)
    n_cong = len(congested)
    chronic = n_cong >= CHRONIC_MIN_DAYS
    mean_prb = sum(d.prb for d in congested) / n_cong if n_cong else None  # type: ignore[misc]
    priority = None
    if chronic:
        share = n_cong / n_obs if n_obs else 0.0
        priority = "P0" if share >= P0_MIN_SHARE and (mean_prb or 0) >= P0_MIN_PRB else "P1"
    scale = MONTH_DAYS / n_obs if n_obs else 0.0
    lost_users = sum((d.users or 0.0) * excess_share(d.prb) for d in congested) * scale
    lost_gb = sum((d.traffic_gb or 0.0) * excess_share(d.prb) for d in congested) * scale
    median_cqi = _median(d.cqi for d in observed)
    median_ta = _median(d.ta_p90_m for d in observed)
    exclusion = None
    if median_cqi is not None and median_cqi < COVERAGE_LIMITED_CQI:
        exclusion = "coverage_limited"
    s1 = _median(d.s1_success for d in observed)
    rrc = _median(d.rrc_success for d in observed)
    if s1 is not None and rrc is not None and s1 < CORE_LIMITED_S1 and rrc >= CORE_HEALTHY_RRC:
        exclusion = "core_limited"
    return CellCongestion(
        cell_key=days[0].cell_key if days else "",
        technology=technology,
        days_observed=n_obs,
        days_congested=n_cong,
        chronic=chronic,
        priority=priority,
        mean_prb_congested=mean_prb,
        lost_users_month=lost_users,
        lost_gb_month=lost_gb,
        median_cqi=median_cqi,
        median_ta_p90_m=median_ta,
        exclusion=exclusion,
        congested_days=tuple(d.day for d in congested),
    )


# --- Geometry helpers ------------------------------------------------------


def distance_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    r = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def bearing_deg(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(x, y)) + 360.0) % 360.0


def angle_diff(a: float, b: float) -> float:
    return abs((a - b + 180.0) % 360.0 - 180.0)


@dataclass
class SiteIndex:
    """Site positions, nearest-site distances and neighbour lists."""

    positions: dict[str, tuple[float, float]]
    neighbours: dict[str, list[tuple[str, float]]]
    nearest_m: dict[str, float]

    @classmethod
    def build(cls, cells: Iterable[CellConfig]) -> SiteIndex:
        positions: dict[str, tuple[float, float]] = {}
        for cell in cells:
            positions.setdefault(cell.site_id, (cell.longitude, cell.latitude))
        # Grid bucket (~0.05 deg) to keep the neighbour search near-linear.
        step = 0.05
        buckets: dict[tuple[int, int], list[str]] = defaultdict(list)
        for site, (lon, lat) in positions.items():
            buckets[(int(lon // step), int(lat // step))].append(site)
        neighbours: dict[str, list[tuple[str, float]]] = {}
        nearest: dict[str, float] = {}
        for site, (lon, lat) in positions.items():
            bx, by = int(lon // step), int(lat // step)
            # A ring of n grid cells holds every site closer than n steps, not further.
            step_m = step * 111_000.0 * math.cos(math.radians(abs(lat) + step))
            found: list[tuple[str, float]] = []
            ring = 1
            while True:
                found = []
                for dx in range(-ring, ring + 1):
                    for dy in range(-ring, ring + 1):
                        for other in buckets.get((bx + dx, by + dy), ()):
                            if other == site:
                                continue
                            olon, olat = positions[other]
                            found.append((other, distance_m(lon, lat, olon, olat)))
                found.sort(key=lambda item: item[1])
                enough = len(found) >= NEIGHBOUR_MAX_SITES
                if ring >= 6 or (enough and found[NEIGHBOUR_MAX_SITES - 1][1] <= ring * step_m):
                    break
                ring += 1
            nearest[site] = found[0][1] if found else float("inf")
            radius = max(NEIGHBOUR_RADIUS_MIN_M, NEIGHBOUR_RADIUS_FACTOR * nearest[site])
            neighbours[site] = [f for f in found[:NEIGHBOUR_MAX_SITES] if f[1] <= radius]
        return cls(positions=positions, neighbours=neighbours, nearest_m=nearest)


# --- Recommendation rules --------------------------------------------------


def _mean_prb_on(
    days_by_cell: Mapping[str, Mapping[str, CellDay]], cell_key: str, on_days: Sequence[str]
) -> float | None:
    by_day = days_by_cell.get(cell_key, {})
    values = [by_day[d].prb for d in on_days if d in by_day and by_day[d].prb is not None]
    if not values:
        return None
    return sum(values) / len(values)  # type: ignore[arg-type]


def _spare(helper_prb: float | None, helper_bw: float, own_bw: float) -> float:
    """Spare capacity of a helper, in units of the congested cell's capacity."""
    if helper_prb is None or helper_prb >= PRB_HELPER_MAX:
        return 0.0
    return (PRB_HELPER_MAX - helper_prb) / 100.0 * (helper_bw / max(own_bw, 1e-6))


def _candidate(
    action_id: str,
    feasibility: float,
    cong: CellCongestion,
    helpers: Sequence[str] = (),
    reason: str = "",
) -> ActionCandidate:
    family, rate, label = ACTION_PRIORS[action_id]
    feasibility = max(0.0, min(1.0, feasibility))
    if rate is None:
        users = gb = None
    else:
        users = cong.lost_users_month * rate * feasibility
        gb = cong.lost_gb_month * rate * feasibility
    return ActionCandidate(
        action_id=action_id,
        family=family,
        label=label,
        recovery_rate=rate,
        feasibility=feasibility,
        recovered_users_month=users,
        recovered_gb_month=gb,
        helpers=tuple(helpers),
        reason=reason,
    )


def _sheds_users(cell: CellConfig, changed: CellConfig, configs: Iterable[CellConfig]) -> bool:
    """Whether the radio model finds fewer users on the cell, wherever they stand."""
    from .antenna_model import users_kept  # it needs this module
    from .capex_model import PredictionUnavailable

    try:
        return users_kept(configs, cell, changed)[1] < 1
    except PredictionUnavailable:
        return False


def candidate_actions(
    cell: CellConfig,
    cong: CellCongestion,
    configs: Mapping[str, CellConfig],
    cells_by_site: Mapping[str, Sequence[str]],
    days_by_cell: Mapping[str, Mapping[str, CellDay]],
    sites: SiteIndex,
) -> list[ActionCandidate]:
    on_days = cong.congested_days
    own_prb = cong.mean_prb_congested or PRB_CONGESTED
    excess = max(own_prb - PRB_CONGESTED, 1.0) / 100.0
    out: list[ActionCandidate] = []
    same_site = [configs[k] for k in cells_by_site.get(cell.site_id, ()) if k != cell.cell_key]

    # Inter-band balancing: sister cells of the same sector and technology.
    sisters = [c for c in same_site if c.sector == cell.sector and c.technology == cell.technology]
    spare = 0.0
    helpers: list[str] = []
    for sister in sisters:
        s = _spare(
            _mean_prb_on(days_by_cell, sister.cell_key, on_days),
            sister.bandwidth_mhz,
            cell.bandwidth_mhz,
        )
        if s > 0:
            spare += s
            helpers.append(sister.cell_key)
    if helpers:
        out.append(
            _candidate(
                "interband_balancing",
                spare / excess,
                cong,
                helpers,
                f"{len(helpers)} bande(s) sœur(s) sous {PRB_HELPER_MAX:.0f} % PRB",
            )
        )

    # Neighbour offload and facing-site uptilt use the surrounding sites.
    lon, lat = cell.longitude, cell.latitude
    overlap_spare = 0.0
    overlap_helpers: list[str] = []
    facing_best: tuple[float, str] | None = None
    for other_site, dist in sites.neighbours.get(cell.site_id, ()):
        olon, olat = sites.positions[other_site]
        to_other = bearing_deg(lon, lat, olon, olat)
        if angle_diff(cell.azimuth_deg, to_other) > BEAM_HALF_ANGLE:
            continue
        back = (to_other + 180.0) % 360.0
        for key in cells_by_site.get(other_site, ()):
            other = configs[key]
            if other.technology != cell.technology:
                continue
            points_back = angle_diff(other.azimuth_deg, back)
            if points_back > BEAM_HALF_ANGLE:
                continue
            prb = _mean_prb_on(days_by_cell, key, on_days)
            s = _spare(prb, other.bandwidth_mhz, cell.bandwidth_mhz)
            if s <= 0:
                continue
            if other.tilt_deg <= OVERLAP_MAX_TILT:
                overlap_spare += s
                overlap_helpers.append(key)
            elif other.tilt_deg >= UPTILT_MIN_TILT and points_back <= FACING_HALF_ANGLE:
                score = s / (1.0 + dist / 1000.0)
                if facing_best is None or score > facing_best[0]:
                    facing_best = (score, key)
    if overlap_helpers:
        out.append(
            _candidate(
                "neighbour_offload",
                overlap_spare / excess,
                cong,
                overlap_helpers,
                f"{len(overlap_helpers)} voisine(s) en recouvrement sous "
                f"{PRB_HELPER_MAX:.0f} % PRB",
            )
        )
    if facing_best is not None:
        out.append(
            _candidate(
                "uptilt_facing",
                1.0,
                cong,
                [facing_best[1]],
                f"cellule en vis-à-vis inclinée ≥ {UPTILT_MIN_TILT:.0f}° et peu chargée",
            )
        )

    # Overshooting cell: more tilt when it has little, or less power. Only when the radio
    # model agrees: on some cells a small downtilt brings users instead of moving them away.
    nearest = sites.nearest_m.get(cell.site_id, float("inf"))
    if (
        cong.median_ta_p90_m is not None
        and math.isfinite(nearest)
        and cong.median_ta_p90_m > OVERSHOOT_TA_FACTOR * nearest / 2
    ):
        far = f"TA p90 {cong.median_ta_p90_m:.0f} m pour un site voisin à {nearest:.0f} m"
        lower = replace(cell, tilt_deg=cell.tilt_deg + TRIAL_TILT_DEG)
        if cell.tilt_deg <= DOWNTILT_MAX_TILT and _sheds_users(cell, lower, configs.values()):
            reason = f"{far}, tilt {cell.tilt_deg:.1f}°"
            out.append(_candidate("downtilt", 1.0, cong, (), reason))
        weaker = replace(cell, power_dbm=cell.power_dbm + TRIAL_POWER_DB)
        if _sheds_users(cell, weaker, configs.values()):
            reason = f"{far}, puissance {cell.power_dbm:.1f} dBm à baisser"
            out.append(_candidate("tilt_power", 1.0, cong, (), reason))

    # CAPEX ladder: band, then sector, then new site.
    site_bands = {c.band for c in same_site if c.technology == cell.technology} | {cell.band}
    sectors = {c.sector for c in same_site} | {cell.sector}
    if cell.technology == "4G" and any(b not in site_bands for b in BANDS_4G):
        missing = [b for b in BANDS_4G if b not in site_bands]
        out.append(_candidate("add_band", 1.0, cong, (), "bande absente : " + ", ".join(missing)))
    elif len(sectors) < MAX_SECTORS:
        out.append(_candidate("add_sector", 1.0, cong, (), f"{len(sectors)} secteurs sur le site"))
    else:
        out.append(_candidate("new_site", 1.0, cong, (), "bandes et secteurs déjà au maximum"))
    return out


def choose_action(
    candidates: Sequence[ActionCandidate],
    technology: str,
) -> tuple[ActionCandidate | None, list[ActionCandidate]]:
    """OPEX first when one is feasible, else the first CAPEX rung.

    Among feasible OPEX actions the one best backed by real data wins, then the one
    recovering the most users, then GB.
    """

    def key(c: ActionCandidate) -> tuple[int, float, float]:
        backed = EVIDENCE_ORDER.index(evidence(c.action_id, technology))
        return (backed, -(c.recovered_users_month or 0.0), -(c.recovered_gb_month or 0.0))

    opex = sorted((c for c in candidates if c.family == "OPEX"), key=key)
    capex = [c for c in candidates if c.family == "CAPEX"]
    capex.sort(key=lambda c: CAPEX_LADDER.index(c.action_id))
    ordered = opex + capex
    return (ordered[0] if ordered else None), ordered[1:]


def recommend(
    configs: Sequence[CellConfig],
    days: Iterable[CellDay],
) -> tuple[dict[str, CellCongestion], list[Recommendation]]:
    """Classify every cell and recommend one action per chronic, non-excluded cell.

    Recommendations come back ranked network-wide by users recovered per month,
    then GB, then lost users (new-site recommendations carry no estimate).
    """
    config_by_key = {c.cell_key: c for c in configs}
    days_by_cell: dict[str, dict[str, CellDay]] = defaultdict(dict)
    for d in days:
        if d.cell_key in config_by_key:
            days_by_cell[d.cell_key][d.day] = d
    cells_by_site: dict[str, list[str]] = defaultdict(list)
    for c in configs:
        cells_by_site[c.site_id].append(c.cell_key)
    sites = SiteIndex.build(configs)

    congestion: dict[str, CellCongestion] = {}
    recs: list[Recommendation] = []
    for key, cfg in config_by_key.items():
        series = sorted(days_by_cell.get(key, {}).values(), key=lambda d: d.day)
        if not series:
            continue
        cong = classify_cell(cfg.technology, series)
        congestion[key] = cong
        if not cong.chronic:
            continue
        base = dict(
            cell_key=key,
            site_id=cfg.site_id,
            technology=cfg.technology,
            band=cfg.band,
            priority=cong.priority,
            days_congested=cong.days_congested,
            days_observed=cong.days_observed,
            lost_users_month=cong.lost_users_month,
            lost_gb_month=cong.lost_gb_month,
        )
        if cong.exclusion:
            recs.append(Recommendation(**base, action=None, exclusion=cong.exclusion))
            continue
        cands = candidate_actions(cfg, cong, config_by_key, cells_by_site, days_by_cell, sites)
        action, alternatives = choose_action(cands, cfg.technology)
        recs.append(Recommendation(**base, action=action, alternatives=alternatives))

    def rank_key(r: Recommendation) -> tuple[int, float, float, float]:
        a = r.action
        excluded = 1 if a is None else 0
        return (
            excluded,
            -(a.recovered_users_month or 0.0) if a else 0.0,
            -(a.recovered_gb_month or 0.0) if a else 0.0,
            -r.lost_users_month,
        )

    recs.sort(key=rank_key)
    for i, r in enumerate(recs, start=1):
        r.rank = i if r.action is not None else None
    return congestion, recs
