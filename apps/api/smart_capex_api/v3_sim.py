"""NetVision V3 what-if simulator: analytical LTE/NR load coupling.

For one action on one cell, the simulator builds a local cluster (the cell, its
site, the neighbouring sites and any helper cells), calibrates it on each
observed busy hour, applies the action and solves the coupled loads again.

Model (one busy hour, cells of one band interfere with each other only):

    SINR_i(rho) = S_i / (N_i + sum_j rho_j * I_ji)
    se_i(rho)   = min(SE_MAX, SE_SLOPE * log2(1 + SINR_i(rho)))   [bit/s/Hz]
    rho_i       = min(1, T_i / (B_i * se_i(rho)))                  (fixed point)

T_i is the offered load (Mbit/s), B_i the bandwidth (MHz). Geometry sets the
relative interference I_ji / S_i (3GPP-like horizontal antenna pattern, path
loss exponent 3.5, served area at half the nearest-site distance on the
boresight); the noise term N_i is then calibrated so the model reproduces the
cell's observed CQI at its observed PRB. T_i follows from the observed PRB.
The fixed point is a standard interference-coupled load iteration; it is
monotone and converges, and every run reports its iterations and residual.

Actions change T (load moved to sister bands, neighbours, a facing cell, a new
carrier, sector or site), S and I (power, tilt). Outputs are re-classified with
the same congestion rule as the engine, so gains are net: a helper pushed into
congestion counts against the action.

Coefficients marked "assumed" have no Orange calibration yet; the validation
harness (scripts/validate_v3_simulator.py) measures how much they matter.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field

import numpy as np

from .v3_engine import (
    BANDS_4G,
    CellConfig,
    CellDay,
    SiteIndex,
    angle_diff,
    bearing_deg,
    distance_m,
    excess_share,
    is_congested,
)

SE_SLOPE = 0.75  # attenuated Shannon, assumed
SE_MAX = 5.5  # bit/s/Hz, 64QAM/2x2-ish cap, assumed
PATHLOSS_EXP = 3.5
BEAMWIDTH = 65.0
FRONT_BACK_DB = 20.0
MIN_NOISE_SHARE = 0.30
"""Noise and other non-modelled terms are at least 30 % of interference-plus-noise (assumed)."""
RHO_MIN = 0.01
TOL = 1e-4
MAX_ITER = 300
CONGESTION_TARGET = 0.65
"""Offload defaults aim the congested cell at 65 % PRB: a margin under the 80 %
threshold for users that do not move and demand that was suppressed."""
HELPER_CEILING = 0.70

# Action sensitivities (assumed, see module docstring).
TILT_FOOTPRINT_PER_DEG = 0.04
"""Share of the cell's offered load leaving per degree of downtilt."""
UPTILT_TAKE_PER_DEG = 0.05
"""Share of the congested cell's load a facing cell takes per degree of uptilt."""
TILT_INTERFERENCE_DB_PER_DEG = 0.8
TILT_SIGNAL_DB_PER_DEG = 0.4
"""Own-area signal gain per degree of downtilt (energy kept in the served area)."""
SECTOR_SPLIT = 0.40
NEW_SITE_TAKE = 0.40
NEW_BAND_BANDWIDTH = {"L800": 10.0, "L1800": 20.0, "L2100": 15.0, "L2600": 20.0}
MONTH_DAYS = 30.0

COEFFICIENT_RANGES: dict[str, tuple[float, float]] = {
    "tilt_footprint": (0.02, 0.07),
    "uptilt_take": (0.025, 0.08),
    "tilt_interference_db": (0.4, 1.2),
    "tilt_signal_db": (0.1, 0.7),
    "se_slope": (0.62, 0.85),
    "offload_efficiency": (0.6, 1.0),
    "sector_split": (0.28, 0.5),
    "new_site_take": (0.25, 0.55),
    "latent_demand": (1.0, 1.25),
}
"""Plausible ranges for the coefficients no Orange data calibrates yet. The
ensemble and the validation harness draw from them."""


def sinr_from_cqi(cqi: float | None) -> float:
    """Linear SINR from a reported CQI (approximate LTE mapping, 2 dB per step)."""
    c = 9.0 if cqi is None or not math.isfinite(cqi) else max(1.0, min(15.0, cqi))
    return 10 ** ((-6.0 + 2.0 * (c - 1.0)) / 10.0)


def spectral_efficiency(sinr: float, slope: float = SE_SLOPE) -> float:
    return min(SE_MAX, slope * math.log2(1.0 + max(sinr, 0.0)))


def antenna_gain_db(offset_deg: float) -> float:
    return -min(12.0 * (offset_deg / BEAMWIDTH) ** 2, FRONT_BACK_DB)


@dataclass
class ActionSpec:
    action_id: str
    tilt_delta_deg: float | None = None
    power_delta_db: float | None = None
    share: float | None = None
    """Share of the target cell's offered load moved (offload actions) or split."""
    helpers: tuple[str, ...] = ()


@dataclass
class CellOutcome:
    cell_key: str
    role: str
    prb_before: list[float | None]
    prb_after: list[float | None]
    throughput_before: list[float | None]
    throughput_after: list[float | None]
    congested_before: int
    congested_after: int
    lost_users_before: float
    lost_users_after: float
    lost_gb_before: float
    lost_gb_after: float


@dataclass
class SimulationResult:
    action_id: str
    target: str
    params: dict[str, float]
    days: list[str]
    cells: list[CellOutcome]
    converged_days: int
    max_iterations: int
    max_residual: float
    net_users_recovered_month: float
    net_gb_recovered_month: float
    target_congested_before: int
    target_congested_after: int
    helpers_newly_congested: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


@dataclass
class _Node:
    key: str
    band: str
    tech: str
    bw: float
    lon: float
    lat: float
    azimuth: float
    serve_lon: float
    serve_lat: float
    power_lin: float = 1.0
    signal_scale: float = 1.0
    interference_scale: float = 1.0
    virtual: bool = False


def _offset(lon: float, lat: float, bearing: float, dist_m: float) -> tuple[float, float]:
    b = math.radians(bearing)
    dlat = dist_m * math.cos(b) / 111_320.0
    dlon = dist_m * math.sin(b) / (111_320.0 * max(math.cos(math.radians(lat)), 1e-6))
    return lon + dlon, lat + dlat


def _relative_interference(src: _Node, dst: _Node) -> float:
    """I_src->dst / S_dst at dst's served area, before power and tilt scaling."""
    r_own = max(distance_m(dst.lon, dst.lat, dst.serve_lon, dst.serve_lat), 50.0)
    d = max(distance_m(src.lon, src.lat, dst.serve_lon, dst.serve_lat), 50.0)
    toward = bearing_deg(src.lon, src.lat, dst.serve_lon, dst.serve_lat)
    g = antenna_gain_db(angle_diff(src.azimuth, toward))
    return 10 ** (g / 10.0) * (r_own / d) ** PATHLOSS_EXP


def solve_loads(
    demand: Mapping[str, float],
    bw: Mapping[str, float],
    signal: Mapping[str, float],
    noise: Mapping[str, float],
    coupling: Mapping[str, Mapping[str, float]],
    start: Mapping[str, float] | None = None,
    slope: float = SE_SLOPE,
) -> tuple[dict[str, float], int, float, bool]:
    """Fixed-point load coupling. coupling[dst][src] = I_src->dst (absolute).

    Same iteration as the scalar form, written with arrays: each step computes
    every cell's interference from the previous loads (Jacobi update).
    """
    keys = list(demand)
    index = {k: i for i, k in enumerate(keys)}
    n = len(keys)
    mat = np.zeros((n, n))
    for k, row in coupling.items():
        i = index.get(k)
        if i is None:
            continue
        for j, v in row.items():
            jj = index.get(j)
            if jj is not None:
                mat[i, jj] = v
    t = np.array([demand[k] for k in keys], dtype=float)
    cap = np.array([bw[k] for k in keys], dtype=float)
    sig = np.array([signal[k] for k in keys], dtype=float)
    nse = np.array([noise[k] for k in keys], dtype=float)
    first = start or {}
    rho0 = np.array([first.get(k, 0.5) for k in keys], dtype=float)
    rho, it, residual, ok = _fixed_point(t, cap, sig, nse, mat, rho0, slope)
    return dict(zip(keys, rho.tolist(), strict=True)), it, residual, ok


def _fixed_point(
    t: np.ndarray,
    cap: np.ndarray,
    sig: np.ndarray,
    nse: np.ndarray,
    mat: np.ndarray,
    rho: np.ndarray,
    slope: float,
) -> tuple[np.ndarray, int, float, bool]:
    """Jacobi iteration of rho = demand / (bandwidth * SE(SINR(rho)))."""
    residual = float("inf")
    for it in range(1, MAX_ITER + 1):
        sinr = sig / np.maximum(nse + mat @ rho, 1e-12)
        se = np.maximum(np.minimum(SE_MAX, slope * np.log2(1.0 + np.maximum(sinr, 0.0))), 1e-3)
        nxt = np.minimum(1.0, np.maximum(RHO_MIN, t / (cap * se)))
        residual = float(np.max(np.abs(nxt - rho))) if len(rho) else 0.0
        rho = nxt
        if residual < TOL:
            return rho, it, residual, True
    return rho, MAX_ITER, residual, False


def _sinr(k: str, rho: Mapping[str, float], signal, noise, coupling) -> float:
    interf = sum(rho[j] * v for j, v in coupling.get(k, {}).items() if j in rho)
    return signal[k] / max(noise[k] + interf, 1e-12)


class Simulator:
    """Holds the network once; simulate() runs one action on one cell."""

    def __init__(
        self, configs: Sequence[CellConfig], days: Sequence[CellDay], sites: SiteIndex | None = None
    ) -> None:
        self.configs = {c.cell_key: c for c in configs}
        self.by_site: dict[str, list[str]] = defaultdict(list)
        for c in configs:
            self.by_site[c.site_id].append(c.cell_key)
        self.days_by_cell: dict[str, dict[str, CellDay]] = defaultdict(dict)
        for d in days:
            if d.cell_key in self.configs:
                self.days_by_cell[d.cell_key][d.day] = d
        self.sites = sites or SiteIndex.build(configs)
        # Geometry does not depend on the action settings or the ensemble
        # coefficients, so pair terms are computed once per simulator.
        self._rel_cache: dict[tuple[str, str], float] = {}
        self._layout_cache: dict[tuple, dict[str, dict[str, float]]] = {}
        self._day_cache: dict[tuple, tuple] = {}
        self._cached_target: str | None = None

    def _calibrate(self, layout_key: tuple, day: str, nodes: Mapping[str, _Node], rel) -> tuple:
        """Observed loads, coupling, noise and SINR of one day, before any action.

        None of it depends on the action settings or the ensemble coefficients,
        so it is computed once per cell set and day.
        """
        key = (layout_key, day)
        hit = self._day_cache.get(key)
        if hit is not None:
            return hit
        target = layout_key[0]
        obs: dict[str, CellDay | None] = {}
        rho0: dict[str, float] = {}
        for k, n in nodes.items():
            row = None if n.virtual else self.days_by_cell.get(k, {}).get(day)
            if row is not None and row.prb is None:
                row = None
            obs[k] = row
            if row is not None and row.prb is not None:
                rho0[k] = max(RHO_MIN, min(0.995, row.prb / 100.0))
        known = [v for v in rho0.values()]
        fill = sum(known) / len(known) if known else 0.3
        for k, n in nodes.items():
            rho0.setdefault(k, 0.0 if n.virtual else fill)

        # Calibrate coupling and noise on the observed hour (unit signal).
        coupling_base: dict[str, dict[str, float]] = {}
        noise: dict[str, float] = {}
        for k in nodes:
            cqi_row = obs[k] or obs.get(target)
            sinr_obs = sinr_from_cqi(cqi_row.cqi if cqi_row else None)
            total = 1.0 / sinr_obs  # N + sum rho*I at observation
            raw = rel.get(k, {})
            interf = sum(rho0[j] * v for j, v in raw.items())
            cap = (1.0 - MIN_NOISE_SHARE) * total
            scale = cap / interf if interf > cap else 1.0
            coupling_base[k] = {j: v * scale for j, v in raw.items()}
            noise[k] = max(total - interf * scale, MIN_NOISE_SHARE * total)
        unit = {k: 1.0 for k in nodes}
        sinr0 = {k: _sinr(k, rho0, unit, noise, coupling_base) for k in nodes}
        keys = list(nodes)
        index = {k: i for i, k in enumerate(keys)}
        base = np.zeros((len(keys), len(keys)))
        for k, row in coupling_base.items():
            for j, v in row.items():
                base[index[k], index[j]] = v
        hit = self._day_cache[key] = (obs, rho0, coupling_base, noise, sinr0, base)
        return hit

    # -- cluster -----------------------------------------------------------

    def _node(self, key: str) -> _Node:
        c = self.configs[key]
        near = self.sites.nearest_m.get(c.site_id, 2_000.0)
        near = near if math.isfinite(near) else 4_000.0
        slon, slat = _offset(c.longitude, c.latitude, c.azimuth_deg, 0.5 * near)
        return _Node(
            key,
            c.band,
            c.technology,
            c.bandwidth_mhz,
            c.longitude,
            c.latitude,
            c.azimuth_deg,
            slon,
            slat,
        )

    def cluster(self, target: str, helpers: Sequence[str]) -> list[str]:
        cfg = self.configs[target]
        sites = {cfg.site_id} | {s for s, _ in self.sites.neighbours.get(cfg.site_id, ())}
        for h in helpers:
            if h in self.configs:
                sites.add(self.configs[h].site_id)
        keys = [
            k
            for s in sites
            for k in self.by_site.get(s, ())
            if self.configs[k].technology == cfg.technology
        ]
        return sorted(set(keys) | {h for h in helpers if h in self.configs})

    # -- simulation ----------------------------------------------------------

    def default_spec(self, target: str, action_id: str, helpers: Sequence[str] = ()) -> ActionSpec:
        spec = ActionSpec(action_id=action_id, helpers=tuple(helpers))
        if action_id in ("interband_balancing", "neighbour_offload"):
            spec.share = None  # resolved per run from helper headroom
        elif action_id == "uptilt_facing":
            spec.tilt_delta_deg = 2.0
        elif action_id == "downtilt":
            spec.tilt_delta_deg = 2.0
        elif action_id == "tilt_power":
            c = self.configs[target]
            spec.power_delta_db = max(0.0, min(3.0, c.max_power_dbm - c.power_dbm))
        return spec

    def simulate(
        self, target: str, spec: ActionSpec, coefficients: Mapping[str, float] | None = None
    ) -> SimulationResult:
        """Run one action. ``coefficients`` overrides the assumed sensitivities
        (used by the validation harness to play a hidden 'true' network)."""
        co = {
            "tilt_footprint": TILT_FOOTPRINT_PER_DEG,
            "uptilt_take": UPTILT_TAKE_PER_DEG,
            "tilt_interference_db": TILT_INTERFERENCE_DB_PER_DEG,
            "tilt_signal_db": TILT_SIGNAL_DB_PER_DEG,
            "se_slope": SE_SLOPE,
            "offload_efficiency": 1.0,
            "sector_split": SECTOR_SPLIT,
            "new_site_take": NEW_SITE_TAKE,
            "latent_demand": 1.0,
            **(coefficients or {}),
        }
        return self._simulate(target, spec, co)

    def _simulate(self, target: str, spec: ActionSpec, co: Mapping[str, float]) -> SimulationResult:
        slope = co["se_slope"]

        def _se(sinr: float) -> float:
            return spectral_efficiency(sinr, slope)

        cfg = self.configs[target]
        helpers = [h for h in spec.helpers if h in self.configs and h != target]
        keys = self.cluster(target, helpers)
        nodes = {k: self._node(k) for k in keys}
        notes: list[str] = []

        # Structural changes (new carrier / sector / site) add a virtual cell.
        virtual_key = None
        if spec.action_id == "add_band":
            present = {self.configs[k].band for k in self.by_site[cfg.site_id]}
            missing = [b for b in BANDS_4G if b not in present]
            band = missing[0] if missing else cfg.band
            virtual_key = f"{target}+{band}"
            v = self._node(target)
            v.key, v.band, v.bw, v.virtual = (
                virtual_key,
                band,
                NEW_BAND_BANDWIDTH.get(band, 20.0),
                True,
            )
            nodes[virtual_key] = v
            notes.append(f"nouvelle porteuse {band} ({v.bw:.0f} MHz) sur le secteur")
        elif spec.action_id in ("add_sector", "new_site"):
            virtual_key = f"{target}+{'S' if spec.action_id == 'add_sector' else 'SITE'}"
            v = self._node(target)
            v.key, v.virtual = virtual_key, True
            if spec.action_id == "add_sector":
                v.azimuth = (v.azimuth + 60.0) % 360.0
            else:
                near = self.sites.nearest_m.get(cfg.site_id, 2_000.0)
                near = near if math.isfinite(near) else 4_000.0
                v.lon, v.lat = _offset(cfg.longitude, cfg.latitude, cfg.azimuth_deg, 0.9 * near)
                v.azimuth = cfg.azimuth_deg  # infill site serving the far half
            v.serve_lon, v.serve_lat = _offset(
                v.lon,
                v.lat,
                v.azimuth,
                0.5
                * max(
                    distance_m(
                        cfg.longitude,
                        cfg.latitude,
                        nodes[target].serve_lon,
                        nodes[target].serve_lat,
                    )
                    * 2,
                    200.0,
                ),
            )
            nodes[virtual_key] = v

        # Relative geometry between co-channel cells. It depends only on the
        # cells involved, so it is kept for the next run of the same action.
        layout_key = (target, spec.action_id, tuple(helpers))
        if target != self._cached_target:
            # Both caches are only reused for the same target. Keeping every
            # target of a national run in memory takes several GB.
            self._layout_cache.clear()
            self._day_cache.clear()
            self._cached_target = target
        rel = self._layout_cache.get(layout_key)
        if rel is None:
            rel = defaultdict(dict)
            for dst in nodes.values():
                for src in nodes.values():
                    if src.key == dst.key or src.band != dst.band:
                        continue
                    if src.lon == dst.lon and src.lat == dst.lat and src.azimuth == dst.azimuth:
                        continue
                    pair = (src.key, dst.key)
                    value = self._rel_cache.get(pair)
                    if value is None:
                        value = self._rel_cache[pair] = _relative_interference(src, dst)
                    rel[dst.key][src.key] = value
            self._layout_cache[layout_key] = rel

        # Power and tilt changes.
        tilt = spec.tilt_delta_deg or 0.0
        if spec.action_id == "tilt_power":
            delta = spec.power_delta_db or 0.0
            nodes[target].power_lin = 10 ** (delta / 10.0)
        elif spec.action_id == "downtilt":
            nodes[target].interference_scale = 10 ** (-co["tilt_interference_db"] * tilt / 10.0)
            nodes[target].signal_scale = 10 ** (min(3.0, co["tilt_signal_db"] * tilt) / 10.0)
        elif spec.action_id == "uptilt_facing" and helpers:
            h = helpers[0]
            nodes[h].interference_scale = 10 ** (co["tilt_interference_db"] * tilt / 10.0)

        # Same days as the congestion rule: those with a measured load.
        series_days = sorted(
            day for day, d in self.days_by_cell.get(target, {}).items() if d.prb is not None
        )
        before: dict[str, list[float | None]] = {k: [] for k in nodes}
        after: dict[str, list[float | None]] = {k: [] for k in nodes}
        thp_b: dict[str, list[float | None]] = {k: [] for k in nodes}
        thp_a: dict[str, list[float | None]] = {k: [] for k in nodes}
        day_rows_b: dict[str, list[CellDay]] = {k: [] for k in nodes}
        day_rows_a: dict[str, list[CellDay]] = {k: [] for k in nodes}
        converged = 0
        max_it = 0
        max_res = 0.0
        share_used: list[float] = []
        moved_to: dict[str, float] = {}

        for day in series_days:
            obs, rho0, coupling_base, noise, sinr0, base = self._calibrate(
                layout_key, day, nodes, rel
            )
            signal = {k: n.power_lin * n.signal_scale for k, n in nodes.items()}
            bw = {k: n.bw for k, n in nodes.items()}
            demand0 = {k: rho0[k] * bw[k] * _se(sinr0[k]) for k in nodes}
            keys = list(nodes)
            src_scale = np.array([nodes[k].power_lin * nodes[k].interference_scale for k in keys])
            coupling = base * src_scale[None, :]

            # Move offered load according to the action.
            demand = dict(demand0)
            # A congested cell serves less than it is offered: suppressed demand
            # comes back once capacity is freed (1.0 = none, the default).
            if rho0[target] >= 0.8:
                demand[target] *= co["latent_demand"]
            t0 = demand[target]
            moved_to = {}
            if spec.action_id in ("interband_balancing", "neighbour_offload") and helpers:
                headroom = {
                    h: max(0.0, HELPER_CEILING - rho0[h]) * bw[h] * _se(sinr0[h]) for h in helpers
                }
                room = sum(headroom.values())
                if spec.share is not None:
                    share = max(0.0, min(0.9, spec.share))
                else:
                    want = max(0.0, 1.0 - CONGESTION_TARGET / max(rho0[target], 1e-6))
                    share = min(want, room / t0 if t0 > 0 else 0.0)
                share_used.append(share)
                amount = share * t0 * co["offload_efficiency"]
                demand[target] = t0 - amount
                for h, r in headroom.items():
                    w = r / room if room > 0 else 1.0 / len(headroom)
                    moved_to[h] = amount * w
            elif spec.action_id == "uptilt_facing" and helpers:
                take = min(0.4, max(0.0, co["uptilt_take"] * tilt))
                share_used.append(take)
                demand[target] = t0 * (1 - take)
                moved_to[helpers[0]] = t0 * take
            elif spec.action_id == "downtilt":
                leave = min(0.4, max(0.0, co["tilt_footprint"] * tilt))
                share_used.append(leave)
                demand[target] = t0 * (1 - leave)
                overlap = {k: v for k, v in rel.get(target, {}).items() if k in nodes}
                tot = sum(overlap.values())
                for k, v in overlap.items():
                    moved_to[k] = t0 * leave * (v / tot if tot > 0 else 0.0)
            elif virtual_key is not None:
                if spec.action_id == "add_band":
                    vb = bw[virtual_key]
                    split = vb / (vb + bw[target])
                elif spec.action_id == "add_sector":
                    split = spec.share if spec.share is not None else co["sector_split"]
                else:
                    split = spec.share if spec.share is not None else co["new_site_take"]
                share_used.append(split)
                demand[target] = t0 * (1 - split)
                moved_to[virtual_key] = t0 * split
            for k, v in moved_to.items():
                demand[k] = demand.get(k, 0.0) + v

            sig_v = np.array([signal[k] for k in keys])
            noise_v = np.array([noise[k] for k in keys])
            rho_v, it, res, ok = _fixed_point(
                np.array([demand.get(k, 0.0) for k in keys]),
                np.array([bw[k] for k in keys]),
                sig_v,
                noise_v,
                coupling,
                np.array([rho0[k] for k in keys]),
                slope,
            )
            rho1 = dict(zip(keys, rho_v.tolist(), strict=True))
            sinr1_v = sig_v / np.maximum(noise_v + coupling @ rho_v, 1e-12)
            sinr1 = dict(zip(keys, sinr1_v.tolist(), strict=True))
            converged += ok
            max_it = max(max_it, it)
            max_res = max(max_res, res)

            for k in nodes:
                row = obs[k]
                # A cell not measured that day has an assumed load: used, but not shown.
                b = rho0[k] * 100.0 if row is not None else None
                a = rho1[k] * 100.0 if row is not None or nodes[k].virtual else None
                before[k].append(b)
                after[k].append(a)
                se_b = _se(sinr0[k])
                se_a = _se(sinr1[k])
                if row is not None and row.throughput_kbps is not None and row.users:
                    users_a = row.users * (demand[k] / demand0[k] if demand0[k] > 0 else 1.0)
                    free_b = max(0.04, 1 - 0.9 * rho0[k])
                    free_a = max(0.04, 1 - 0.9 * rho1[k])
                    thp = (
                        row.throughput_kbps
                        * (se_a / max(se_b, 1e-6))
                        * (free_a / free_b)
                        * (max(row.users, 1.0) / max(users_a, 1.0))
                    )
                    traffic_a = (row.traffic_gb or 0.0) * (
                        demand[k] / demand0[k] if demand0[k] > 0 else 1.0
                    )
                    thp_b[k].append(row.throughput_kbps)
                    thp_a[k].append(thp)
                    day_rows_b[k].append(row)
                    day_rows_a[k].append(CellDay(k, day, a, thp, users_a, traffic_a))
                elif nodes[k].virtual:
                    src = obs[target]
                    if src is not None and src.users:
                        frac = demand[k] / demand0[target] if demand0[target] > 0 else 0.0
                        users_v = src.users * frac
                        cap_kbps = bw[k] * 1_000.0 * se_a
                        thp = cap_kbps * max(0.04, 1 - 0.9 * rho1[k]) / max(users_v, 1.0)
                        thp_b[k].append(None)
                        thp_a[k].append(thp)
                        day_rows_a[k].append(
                            CellDay(k, day, a, thp, users_v, (src.traffic_gb or 0.0) * frac)
                        )
                else:
                    thp_b[k].append(None)
                    thp_a[k].append(None)

        n_days = max(len(series_days), 1)
        scale = MONTH_DAYS / n_days
        outcomes: list[CellOutcome] = []
        newly: list[str] = []
        net_users = net_gb = 0.0
        target_b = target_a = 0
        for k, n in nodes.items():
            tech = n.tech
            cb = [r for r in day_rows_b[k] if is_congested(tech, r)]
            ca = [r for r in day_rows_a[k] if is_congested(tech, r)]
            lub = sum((r.users or 0) * excess_share(r.prb) for r in cb) * scale
            lua = sum((r.users or 0) * excess_share(r.prb) for r in ca) * scale
            lgb = sum((r.traffic_gb or 0) * excess_share(r.prb) for r in cb) * scale
            lga = sum((r.traffic_gb or 0) * excess_share(r.prb) for r in ca) * scale
            net_users += lub - lua
            net_gb += lgb - lga
            if k == target:
                role = "target"
            elif n.virtual:
                role = "new"
            elif k in moved_to or k in helpers:
                role = "helper"
            else:
                role = "neighbour"
            if k == target:
                target_b, target_a = len(cb), len(ca)
            elif len(ca) >= 5 and len(cb) < 5:
                newly.append(k)
            changed = any(
                b is not None and a is not None and abs(a - b) > 0.5
                for b, a in zip(before[k], after[k], strict=False)
            )
            if role == "neighbour" and not changed:
                continue
            outcomes.append(
                CellOutcome(
                    k,
                    role,
                    before[k],
                    after[k],
                    thp_b[k],
                    thp_a[k],
                    len(cb),
                    len(ca),
                    lub,
                    lua,
                    lgb,
                    lga,
                )
            )
        outcomes.sort(key=lambda o: ("target", "new", "helper", "neighbour").index(o.role))
        params: dict[str, float] = {}
        if spec.tilt_delta_deg is not None:
            params["tilt_delta_deg"] = spec.tilt_delta_deg
        if spec.power_delta_db is not None:
            params["power_delta_db"] = spec.power_delta_db
        if share_used:
            params["share"] = sum(share_used) / len(share_used)
        return SimulationResult(
            action_id=spec.action_id,
            target=target,
            params=params,
            days=series_days,
            cells=outcomes,
            converged_days=converged,
            max_iterations=max_it,
            max_residual=max_res,
            net_users_recovered_month=net_users,
            net_gb_recovered_month=net_gb,
            target_congested_before=target_b,
            target_congested_after=target_a,
            helpers_newly_congested=newly,
            notes=notes,
        )


@dataclass
class EnsembleSummary:
    runs: int
    p_solved: float
    """Share of runs where the target ends with fewer than 5 congested days."""
    net_users_p10: float
    net_users_p50: float
    net_users_p90: float
    target_days_after_p10: float
    target_days_after_p90: float
    target_prb_after_p10: float
    target_prb_after_p90: float
    all_converged: bool


def _quantile(values: Sequence[float], q: float) -> float:
    data = sorted(values)
    if not data:
        return 0.0
    pos = q * (len(data) - 1)
    lo, hi = math.floor(pos), math.ceil(pos)
    return data[lo] + (data[hi] - data[lo]) * (pos - lo)


def run_ensemble(
    sim: Simulator, target: str, spec: ActionSpec, runs: int = 16, seed: int = 1
) -> EnsembleSummary:
    """Re-run the action with coefficients drawn from COEFFICIENT_RANGES."""
    import random

    rng = random.Random(seed)
    solved = 0
    users: list[float] = []
    days_after: list[float] = []
    prb_after: list[float] = []
    ok = True
    for _ in range(runs):
        co = {k: rng.uniform(*v) for k, v in COEFFICIENT_RANGES.items()}
        res = sim.simulate(target, spec, coefficients=co)
        ok = ok and res.converged_days == len(res.days)
        solved += res.target_congested_after < 5
        users.append(res.net_users_recovered_month)
        days_after.append(res.target_congested_after)
        tgt = next((o for o in res.cells if o.role == "target"), None)
        vals = [v for v in (tgt.prb_after if tgt else []) if v is not None]
        prb_after.append(sum(vals) / len(vals) if vals else 0.0)
    return EnsembleSummary(
        runs=runs,
        p_solved=solved / runs if runs else 0.0,
        net_users_p10=_quantile(users, 0.1),
        net_users_p50=_quantile(users, 0.5),
        net_users_p90=_quantile(users, 0.9),
        target_days_after_p10=_quantile(days_after, 0.1),
        target_days_after_p90=_quantile(days_after, 0.9),
        target_prb_after_p10=_quantile(prb_after, 0.1),
        target_prb_after_p90=_quantile(prb_after, 0.9),
        all_converged=ok,
    )


# --- Comparing actions -------------------------------------------------------

HELPER_ACTIONS = ("interband_balancing", "neighbour_offload", "uptilt_facing")
SIM_ACTIONS = (
    "interband_balancing",
    "neighbour_offload",
    "uptilt_facing",
    "downtilt",
    "tilt_power",
    "add_band",
    "add_sector",
    "new_site",
)
COMPARE_RUNS = 16  # same as the detailed simulation, so both show the same chance
ADVISE_MIN_P_SOLVED = 0.5


def action_blocker(
    cell: CellConfig,
    site_cells: Sequence[CellConfig],
    action_id: str,
    helpers: Sequence[str] | None,
) -> str | None:
    """Why an action cannot be applied to this cell, or None when it can.

    ``helpers`` are the engine's helper cells for that action (None when the
    engine did not list it).
    """
    if action_id == "add_band":
        if cell.technology != "4G":
            return "Ajout de bande : 4G uniquement."
        bands = {c.band for c in site_cells if c.technology == "4G"} | {cell.band}
        if all(b in bands for b in BANDS_4G):
            return "Toutes les bandes 4G sont déjà sur le site."
    if action_id == "add_sector":
        from .v3_engine import MAX_SECTORS

        if len({c.sector for c in site_cells} | {cell.sector}) >= MAX_SECTORS:
            return "Le site a déjà le nombre maximal de secteurs."
    if action_id == "tilt_power" and cell.max_power_dbm - cell.power_dbm < 0.5:
        return "Déjà à la puissance maximale."
    if action_id in HELPER_ACTIONS and not helpers:
        return "Aucune cellule d’appui disponible."
    return None


@dataclass
class ActionOutcome:
    days_before: int
    days_after: int
    net_users_month: float
    newly_congested: list[str]
    p_solved: float
    converged: bool


def compare_action(
    sim: Simulator, target: str, action_id: str, helpers: Sequence[str], runs: int = COMPARE_RUNS
) -> ActionOutcome:
    """Short result of one action with automatic settings.

    The ensemble is skipped when the central run does not remove a single
    congested day: such an action is not worth advising (chance of solving 0).
    """
    spec = sim.default_spec(target, action_id, tuple(helpers))
    res = sim.simulate(target, spec)
    useful = res.target_congested_after < res.target_congested_before
    ens = run_ensemble(sim, target, spec, runs=runs) if useful else None
    return ActionOutcome(
        days_before=res.target_congested_before,
        days_after=res.target_congested_after,
        net_users_month=round(res.net_users_recovered_month, 2),
        newly_congested=list(res.helpers_newly_congested),
        p_solved=ens.p_solved if ens else 0.0,
        converged=res.converged_days == len(res.days),
    )


def advise_qualifies(outcome: ActionOutcome) -> bool:
    """Solves the cell in at least half the runs without saturating another cell."""
    return not outcome.newly_congested and outcome.p_solved >= ADVISE_MIN_P_SOLVED


def advised_action(outcomes: Mapping[str, ActionOutcome]) -> str | None:
    """The action to advise after simulation.

    Actions that solve the cell in at least half the runs without congesting
    another cell qualify. Among them the cahier order holds: OPEX first (best
    chance, then users), then the CAPEX ladder band, sector, new site. If none
    qualifies: no new congestion first, then chance of solving, then users.
    """
    from .v3_engine import ACTION_PRIORS, CAPEX_LADDER

    if not outcomes:
        return None
    good = [a for a, o in outcomes.items() if advise_qualifies(o)]
    opex = [a for a in good if ACTION_PRIORS[a][0] == "OPEX"]
    if opex:
        return max(opex, key=lambda a: (outcomes[a].p_solved, outcomes[a].net_users_month))
    for rung in CAPEX_LADDER:
        if rung in good:
            return rung
    return max(
        outcomes,
        key=lambda a: (
            not outcomes[a].newly_congested,
            outcomes[a].p_solved,
            outcomes[a].net_users_month,
        ),
    )
