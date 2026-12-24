"""NetVision V3 core: per-cell congestion, geometry and the list of actions.

Pure functions, no database access. The same code runs on synthetic and on
real (Orange) inputs as long as they follow the dataclasses below.

Rules in force (decided for V3):

* Congestion is Orange's "Threshold and KPIs" rule as Smart CapEx applies it,
  evaluated once per cell and day at the cell's busy hour: PRB > 80 %, user
  DL throughput below 3 Mbps (4G) or 10 Mbps (5G), and more than 2.5 users.
* OPEX actions are limited to the cahier's list (downtilt, uptilt of the
  facing site, tilt/power, inter-band balancing, neighbour offload) and apply
  to 4G and 5G. CAPEX is the simple ladder band -> sector -> new site. The
  choice between them is made in ``recommender``.
* No monetisation. Gains are users (UE) and traffic (GB) recovered per month;
  costs are never part of the ranking.

Thresholds that the cahier does not fix (chronic days, P0 cut-off, spare
capacity, facing angles) are module constants so they can be tuned in one
place; they are engineering defaults, not Orange-confirmed values.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

import numpy as np

# --- Congestion rule -------------------------------------------------------

PRB_CONGESTED = 80.0
USERS_HIGH = 2.5
THROUGHPUT_LOW_KBPS = {"4G": 3_000.0, "5G": 10_000.0}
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

OVERSHOOT_TA_FACTOR = 1.5
"""Overshooting: busy-hour TA p90 above 1.5x half the distance to the nearest site."""
TRIAL_TILT_DEG = 2.0
TRIAL_POWER_DB = -3.0
"""The changes simulated when none is given."""

# --- Actions ---------------------------------------------------------------

ACTION_PRIORS: dict[str, tuple[str, str]] = {
    "interband_balancing": ("OPEX", "Équilibrage de charge inter-bandes"),
    "neighbour_offload": ("OPEX", "Délestage vers les voisines"),
    "uptilt_facing": ("OPEX", "Uptilt du site en vis-à-vis"),
    "downtilt": ("OPEX", "Downtilt de la cellule"),
    "tilt_power": ("OPEX", "Ajustement tilt / puissance"),
    "add_band": ("CAPEX", "Ajout de bande / porteuse"),
    "add_sector": ("CAPEX", "Ajout de secteur"),
    "new_site": ("CAPEX", "Nouveau site"),
}
EVIDENCE_ORDER = ("validated", "estimate", "physics")


NEW_SITE_TESTED_M = 1_500.0
"""Real new sites were only a success for the radio model closer than this."""


def evidence(action_id: str, technology: str, distance_m: float = 0.0) -> str:
    """How far real data backs the effect of an action; ``distance_m``: of a new site.

    validated: the load was tested on real cases. estimate: a formula that did better than
    no change on real cases. physics: a model or formula that real data did not confirm.
    ``OpexModel.evidence`` turns validated into estimate where a formula stands in.
    """
    if technology == "4G" and action_id == "interband_balancing":
        return "validated"
    if technology in ("4G", "5G") and action_id == "neighbour_offload":
        return "validated"
    if technology == "4G" and action_id == "add_band":
        return "estimate"
    if technology == "4G" and action_id == "new_site" and distance_m < NEW_SITE_TESTED_M:
        return "estimate"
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


def nearest_site_m(cells: Iterable[CellConfig]) -> dict[str, float]:
    """Distance from each site to the closest other one; infinite when there is none."""
    positions: dict[str, tuple[float, float]] = {}
    for cell in cells:
        positions.setdefault(cell.site_id, (cell.longitude, cell.latitude))
    lon, lat = np.radians(np.array(list(positions.values()))).T
    nearest = {}
    for i, site in enumerate(positions):
        a = np.sin((lat - lat[i]) / 2) ** 2
        a += np.cos(lat) * math.cos(lat[i]) * np.sin((lon - lon[i]) / 2) ** 2
        a[i] = np.inf
        closest = float(a.min())
        nearest[site] = 2 * 6_371_000.0 * math.asin(math.sqrt(closest)) if closest < 2 else math.inf
    return nearest
