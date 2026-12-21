"""V3 Radio recommender: congestion assessment, neighbour candidates and actions.

Pure functions over plain data, so the rules can be tested without a database.
``radio_build`` loads the active revision, runs them and writes the results.

Rules (cahier "project brief" and the V3 brief):

* D1 congestion on a busy hour: PRB > 80 %, DL user throughput below the
  technology limit (3 Mbps 4G, 10 Mbps 5G) and active DL users > 2.5.
* A cell is chronic when D1 holds on at least 5 of the last 28 days.
* P0: users >= 8, throughput < 2/3 of the limit, PRB > 90 (medians over congested
  days). P1: users >= 4, throughput < 4/3 of the limit, PRB > 80. Other chronic
  cells are P2.
* Actions are limited to the cahier: downtilt and power (O1/O3), facing-site
  uptilt (O2), inter-band balancing (O4), neighbour offload (O5), then the CAPEX
  ladder add band, add sector, new site, with the cahier's recovery rates.
* No money: actions are ranked by UE recovered, then GB recovered per month.
"""

from __future__ import annotations

import math
import statistics
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field

D1_LIMITS = {
    "4G": {"thr_mbps": 3.0, "users": 2.5, "prb": 80.0},
    "5G": {"thr_mbps": 10.0, "users": 2.5, "prb": 80.0},
}
CHRONIC_DAYS = 5
WINDOW_DAYS = 28
HEADROOM_PRB = 70.0  # a partner below this can take traffic (cahier)
# Evidence needed for an action to become the primary one. Tuned on half of the
# synthetic planted cells and checked on the other half; recheck on real data.
SISTER_PRIMARY_PRB = 50.0
ADJACENT_PRIMARY_PRB = 65.0
OVERSHOOT_TA_RATIO = 1.5
OVERSHOOT_CQI_DROP = 1.2
OVERSHOOT_UL_RISE_DB = 3.0
RECOVERY = {
    "downtilt": 0.15,
    "power_reduction": 0.15,
    "facing_uptilt": 0.35,
    "inter_band_lb": 0.40,
    "neighbour_offload": 0.35,
    "add_band": 0.50,
    "add_sector": 0.85,
    "new_site": 0.90,
}
KIND = {a: ("CAPEX" if a in ("add_band", "add_sector", "new_site") else "OPEX") for a in RECOVERY}
HORIZON = {
    "downtilt": "short",
    "power_reduction": "short",
    "facing_uptilt": "short",
    "inter_band_lb": "short",
    "neighbour_offload": "short",
    "add_band": "medium",
    "add_sector": "long",
    "new_site": "long",
}
# Antenna geometry used for facing tests (a typical 65 degree panel).
HPBW_DEG = 65.0
BEAM_HALF_DEG = 60.0
MAX_TILT_DEG = 12.0
MIN_POWER_FOR_REDUCTION_DBM = 43.0


@dataclass
class DayRow:
    prb: float | None = None
    thr_mbps: float | None = None
    users: float | None = None
    bh_traffic_gb: float | None = None
    day_traffic_gb: float | None = None
    ta_m: float | None = None
    cqi: float | None = None
    setup_success: float | None = None
    rrc_success: float | None = None
    ul_interference_dbm: float | None = None


@dataclass
class CellInput:
    cell_key: str
    technology: str
    site_code: str | None
    band: str | None = None
    sector: int | None = None
    azimuth_deg: float | None = None
    tilt_deg: float | None = None
    max_power_dbm: float | None = None
    lat: float | None = None
    lon: float | None = None
    days: list[DayRow] = field(default_factory=list)


@dataclass
class Assessment:
    cell_key: str
    technology: str
    days_observed: int
    congested_days: int
    chronic: bool
    priority: str | None
    prb_p95: float | None
    headroom_pct: float | None
    congested_prb: float | None
    congested_throughput_mbps: float | None
    congested_users: float | None
    ue_affected: float | None
    gb_lost_month: float | None
    ta_median_m: float | None
    cqi_median: float | None
    setup_median: float | None = None
    rrc_median: float | None = None
    ul_interference_median: float | None = None
    overshoot: bool = False
    coverage_limited: bool = False
    core_limited: bool = False


@dataclass
class Neighbour:
    cell_key: str
    neighbour_cell_key: str
    relation: str
    distance_m: float
    neighbour_prb_p95: float | None
    has_headroom: bool


@dataclass
class Recommendation:
    cell_key: str
    action: str
    is_primary: bool
    recovery_rate: float
    ue_recovered: float | None
    gb_recovered_month: float | None
    after_prb: float | None
    clears_congestion: bool
    rationale: dict
    national_rank: int | None = None

    @property
    def kind(self) -> str:
        return KIND[self.action]

    @property
    def horizon(self) -> str:
        return HORIZON[self.action]


# --------------------------------------------------------------------------- helpers


def _finite(values: Iterable[float | None]) -> list[float]:
    return [float(v) for v in values if v is not None and math.isfinite(v)]


def _median(values: Iterable[float | None]) -> float | None:
    clean = _finite(values)
    return statistics.median(clean) if clean else None


def _mean(values: Iterable[float | None]) -> float | None:
    clean = _finite(values)
    return sum(clean) / len(clean) if clean else None


def percentile(values: Iterable[float | None], q: float) -> float | None:
    clean = sorted(_finite(values))
    if not clean:
        return None
    pos = (len(clean) - 1) * q
    lo, hi = math.floor(pos), math.ceil(pos)
    return clean[lo] + (clean[hi] - clean[lo]) * (pos - lo)


def is_d1(row: DayRow, technology: str) -> bool:
    lim = D1_LIMITS[technology]
    if row.prb is None or row.thr_mbps is None or row.users is None:
        return False
    return row.prb > lim["prb"] and row.thr_mbps < lim["thr_mbps"] and row.users > lim["users"]


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(x, y)) + 360.0) % 360.0


def angle_diff(a: float, b: float) -> float:
    d = abs(a - b) % 360.0
    return min(d, 360.0 - d)


# --------------------------------------------------------------------------- assessment


def assess(cell: CellInput) -> Assessment:
    tech = cell.technology
    lim = D1_LIMITS[tech]
    rows = cell.days[-WINDOW_DAYS:]
    congested = [r for r in rows if is_d1(r, tech)]
    n_cong = len(congested)
    chronic = n_cong >= CHRONIC_DAYS
    prb_p95 = percentile((r.prb for r in rows), 0.95)
    c_prb = _median(r.prb for r in congested)
    c_thr = _median(r.thr_mbps for r in congested)
    c_users = _median(r.users for r in congested)
    priority = None
    if chronic and c_prb is not None and c_thr is not None and c_users is not None:
        scale = lim["thr_mbps"] / 3.0
        if c_users >= 8 and c_thr < 2.0 * scale and c_prb > 90:
            priority = "P0"
        elif c_users >= 4 and c_thr < 4.0 * scale and c_prb > 80:
            priority = "P1"
        else:
            priority = "P2"
    days_observed = len(rows)
    gb_lost = None
    if congested and days_observed:
        bh = [r.bh_traffic_gb for r in congested]
        if any(v is not None for v in bh):
            gb_lost = sum(_finite(bh)) * 30.0 / days_observed
    return Assessment(
        cell_key=cell.cell_key,
        technology=tech,
        days_observed=days_observed,
        congested_days=n_cong,
        chronic=chronic,
        priority=priority,
        prb_p95=prb_p95,
        headroom_pct=(lim["prb"] - prb_p95) if prb_p95 is not None else None,
        congested_prb=c_prb,
        congested_throughput_mbps=c_thr,
        congested_users=c_users,
        ue_affected=_mean(r.users for r in congested),
        gb_lost_month=gb_lost,
        ta_median_m=_median(r.ta_m for r in rows),
        cqi_median=_median(r.cqi for r in rows),
        setup_median=_median(r.setup_success for r in rows),
        rrc_median=_median(r.rrc_success for r in rows),
        ul_interference_median=_median(r.ul_interference_dbm for r in rows),
    )


def flag_exclusions(cells: Sequence[CellInput], assessments: Mapping[str, Assessment]) -> None:
    """Set overshoot, coverage-limited and core-limited flags in place.

    Overshoot compares a cell with the other cells of its own site: farther users
    (timing advance), clearly worse CQI and higher uplink interference together
    point at a beam reaching too far, which downtilt or power reduction fixes. Coverage-limited
    cells are far-reaching and poor everywhere on the site: capacity actions
    would not help, so they are left out. Core-limited cells fail call setup
    while RRC succeeds: the problem is behind the radio.
    """
    by_site: dict[tuple[str | None, str], list[str]] = defaultdict(list)
    for c in cells:
        by_site[(c.site_code, c.technology)].append(c.cell_key)
    ta_all = [a.ta_median_m for a in assessments.values()]
    cqi_all = [a.cqi_median for a in assessments.values()]
    ta_p90, ta_mid = percentile(ta_all, 0.90), _median(ta_all)
    cqi_p10, cqi_mid = percentile(cqi_all, 0.10), _median(cqi_all)
    for c in cells:
        a = assessments[c.cell_key]
        peers = [assessments[k] for k in by_site[(c.site_code, c.technology)] if k != c.cell_key]
        peer_ta = _median(p.ta_median_m for p in peers)
        peer_cqi = _median(p.cqi_median for p in peers)
        peer_ul = _median(p.ul_interference_median for p in peers)
        # TA is missing for some cells; CQI and uplink interference must both agree.
        ta_far = (
            a.ta_median_m is None
            or peer_ta is None
            or a.ta_median_m >= OVERSHOOT_TA_RATIO * peer_ta
        )
        a.overshoot = bool(
            ta_far
            and a.cqi_median is not None
            and peer_cqi is not None
            and a.cqi_median <= peer_cqi - OVERSHOOT_CQI_DROP
            and a.ul_interference_median is not None
            and peer_ul is not None
            and a.ul_interference_median >= peer_ul + OVERSHOOT_UL_RISE_DB
        )
        if not a.overshoot and a.ta_median_m is not None and a.cqi_median is not None:
            # Strictly worse than the median too, so a uniform network flags nobody.
            a.coverage_limited = (
                a.ta_median_m >= ta_p90
                and a.ta_median_m > ta_mid
                and a.cqi_median <= cqi_p10
                and a.cqi_median < cqi_mid
            )
        if a.setup_median is not None and a.rrc_median is not None:
            a.core_limited = a.setup_median < 94.0 and a.rrc_median >= 97.0


# --------------------------------------------------------------------------- neighbours


def find_neighbours(
    cells: Sequence[CellInput], assessments: Mapping[str, Assessment], max_sites: int = 6
) -> list[Neighbour]:
    """Geometric neighbour candidates (no Orange neighbour list exists).

    * sister_band: same site and sector, other band (inter-band balancing);
    * same_site_sector: same site and band, other sector (offload to the adjacent sector);
    * first_tier: a same-band sector of one of the nearest sites whose beam
      points at the cell's site;
    * facing: among those, the sector of the nearest site lying in the cell's own beam
      that points back at it within half the antenna beamwidth (uptilt candidate).
    """
    out: list[Neighbour] = []
    sites: dict[str, tuple[float, float]] = {}
    by_site: dict[str, list[CellInput]] = defaultdict(list)
    for c in cells:
        if c.site_code is None:
            continue
        by_site[c.site_code].append(c)
        if c.lat is not None and c.lon is not None:
            sites[c.site_code] = (c.lat, c.lon)

    def p95(key: str) -> float | None:
        a = assessments.get(key)
        return a.prb_p95 if a else None

    def add(c: CellInput, n: CellInput, relation: str, dist: float) -> None:
        q = p95(n.cell_key)
        out.append(
            Neighbour(
                c.cell_key,
                n.cell_key,
                relation,
                round(dist, 1),
                q,
                q is not None and q < HEADROOM_PRB,
            )
        )

    # A coarse grid keeps the nearest-site search linear.
    cell_deg = 0.1
    grid: dict[tuple[int, int], list[str]] = defaultdict(list)
    for code, (lat, lon) in sites.items():
        grid[(int(lat // cell_deg), int(lon // cell_deg))].append(code)

    def nearest_sites(code: str) -> list[tuple[float, str]]:
        lat, lon = sites[code]
        gy, gx = int(lat // cell_deg), int(lon // cell_deg)
        found: list[tuple[float, str]] = []
        for ring in range(0, 6):
            for dy in range(-ring, ring + 1):
                for dx in range(-ring, ring + 1):
                    if max(abs(dy), abs(dx)) != ring:
                        continue
                    for other in grid.get((gy + dy, gx + dx), ()):
                        if other != code:
                            found.append((haversine_m(lat, lon, *sites[other]), other))
            if len(found) >= max_sites and ring >= 1:
                break
        found.sort()
        return found[:max_sites]

    for code, members in by_site.items():
        near = nearest_sites(code) if code in sites else []
        for c in members:
            family = c.technology
            for n in members:
                if n is c or n.technology != family:
                    continue
                if c.sector is not None and n.sector == c.sector and n.band != c.band:
                    add(c, n, "sister_band", 0.0)
                elif n.band == c.band and n.sector != c.sector:
                    add(c, n, "same_site_sector", 0.0)
            if code not in sites:
                continue
            lat, lon = sites[code]
            facing_done = False
            for dist, other in near:
                olat, olon = sites[other]
                back = bearing_deg(olat, olon, lat, lon)
                towards = bearing_deg(lat, lon, olat, olon)
                in_beam = (
                    c.azimuth_deg is not None
                    and angle_diff(c.azimuth_deg, towards) <= BEAM_HALF_DEG
                )
                for n in by_site[other]:
                    if n.technology != family or n.azimuth_deg is None or n.band != c.band:
                        continue
                    diff = angle_diff(n.azimuth_deg, back)
                    if diff > BEAM_HALF_DEG:
                        continue
                    add(c, n, "first_tier", dist)
                    if not facing_done and in_beam and diff <= HPBW_DEG / 2:
                        add(c, n, "facing", dist)
                        facing_done = True
    return out


# --------------------------------------------------------------------------- actions


def recommend(
    cells: Sequence[CellInput],
    assessments: Mapping[str, Assessment],
    neighbours: Sequence[Neighbour],
) -> list[Recommendation]:
    """Eligible actions for every chronic cell, and the primary one.

    The primary action follows the cahier's order: fix an overshooting beam
    first, then move traffic to a sister band, then to a neighbour, then add a
    missing band, and only then add a sector or a site. An OPEX action needs
    strong evidence to be primary; weaker ones stay listed as alternatives.
    """
    by_cell: dict[str, list[Neighbour]] = defaultdict(list)
    for n in neighbours:
        by_cell[n.cell_key].append(n)
    by_site: dict[tuple[str | None, str], list[CellInput]] = defaultdict(list)
    for c in cells:
        by_site[(c.site_code, c.technology)].append(c)
    recs: list[Recommendation] = []
    for c in cells:
        a = assessments[c.cell_key]
        if not a.chronic or a.core_limited or a.coverage_limited:
            continue
        nb = by_cell[c.cell_key]
        site_cells = by_site[(c.site_code, c.technology)]
        options: list[tuple[str, dict]] = []
        strong: list[str] = []
        if a.overshoot:
            if c.tilt_deg is None or c.tilt_deg + 2 <= MAX_TILT_DEG:
                options.append(("downtilt", {"ta_median_m": a.ta_median_m, "tilt_deg": c.tilt_deg}))
            if c.max_power_dbm is None or c.max_power_dbm >= MIN_POWER_FOR_REDUCTION_DBM:
                options.append(
                    (
                        "power_reduction",
                        {"ta_median_m": a.ta_median_m, "max_power_dbm": c.max_power_dbm},
                    )
                )
        strong += [action for action, _ in options]
        sisters = [n for n in nb if n.relation == "sister_band" and n.has_headroom]
        if sisters:
            best = min(sisters, key=lambda n: n.neighbour_prb_p95 or 0)
            options.append(
                (
                    "inter_band_lb",
                    {"partner": best.neighbour_cell_key, "partner_prb_p95": best.neighbour_prb_p95},
                )
            )
            if (best.neighbour_prb_p95 or 0) < SISTER_PRIMARY_PRB:
                strong.append("inter_band_lb")
        adjacent = [
            n for n in nb if n.relation in ("same_site_sector", "first_tier") and n.has_headroom
        ]
        facing = [n for n in nb if n.relation == "facing" and n.has_headroom]
        if adjacent:
            best = min(adjacent, key=lambda n: (n.distance_m, n.neighbour_prb_p95 or 0))
            options.append(
                (
                    "neighbour_offload",
                    {
                        "partner": best.neighbour_cell_key,
                        "partner_prb_p95": best.neighbour_prb_p95,
                        "candidates": len(adjacent),
                    },
                )
            )
            if (
                best.relation == "same_site_sector"
                and (best.neighbour_prb_p95 or 0) < ADJACENT_PRIMARY_PRB
            ):
                strong.append("neighbour_offload")
        if facing:
            best = facing[0]
            options.append(
                (
                    "facing_uptilt",
                    {
                        "partner": best.neighbour_cell_key,
                        "partner_prb_p95": best.neighbour_prb_p95,
                        "distance_m": best.distance_m,
                    },
                )
            )
        if c.sector is not None and c.band is not None:
            sector_bands = {s.band for s in site_cells if s.sector == c.sector}
            site_bands = {s.band for s in site_cells if s.band}
            missing = sorted(site_bands - sector_bands)
            if missing:
                options.append(("add_band", {"missing_bands": missing}))
                strong.append("add_band")
        n_sectors = len({s.sector for s in site_cells if s.sector is not None})
        hot = [
            s.cell_key
            for s in site_cells
            if s is not c and (assessments[s.cell_key].prb_p95 or 0) > 80
        ]
        if n_sectors and n_sectors < 4:
            options.append(("add_sector", {"sectors": n_sectors, "hot_site_cells": len(hot)}))
        else:
            options.append(("new_site", {"sectors": n_sectors, "hot_site_cells": len(hot)}))
        primary = strong[0] if strong else options[-1][0]
        for action, why in options:
            r = RECOVERY[action]
            after = a.congested_prb * (1 - r) if a.congested_prb is not None else None
            recs.append(
                Recommendation(
                    cell_key=c.cell_key,
                    action=action,
                    is_primary=action == primary,
                    recovery_rate=r,
                    ue_recovered=round(r * a.ue_affected, 3) if a.ue_affected is not None else None,
                    gb_recovered_month=round(r * a.gb_lost_month, 3)
                    if a.gb_lost_month is not None
                    else None,
                    after_prb=round(after, 2) if after is not None else None,
                    clears_congestion=after is not None and after <= D1_LIMITS[c.technology]["prb"],
                    rationale={**why, "congested_days": a.congested_days, "priority": a.priority},
                )
            )
    primaries = sorted(
        (r for r in recs if r.is_primary),
        key=lambda r: (-(r.ue_recovered or 0), -(r.gb_recovered_month or 0), r.cell_key),
    )
    for rank, r in enumerate(primaries, start=1):
        r.national_rank = rank
    return recs


def run(
    cells: Sequence[CellInput],
) -> tuple[dict[str, Assessment], list[Neighbour], list[Recommendation]]:
    assessments = {c.cell_key: assess(c) for c in cells}
    flag_exclusions(cells, assessments)
    neighbours = find_neighbours(cells, assessments)
    return assessments, neighbours, recommend(cells, assessments, neighbours)
