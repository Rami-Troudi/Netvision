"""Which cell serves which users, before and after an action, from radio physics alone.

Every point around the site is served by the strongest cell of the band. The signal of
a cell is its power, minus the path loss of 3GPP TR 36.942 (37.6 dB per decade of
distance), minus the losses of the antenna pattern: 65 degrees wide (TR 36.942) and
10 degrees high (TR 36.814). Tilt, power, a new cell or an offset in favour of the
neighbours (cell individual offset, 3GPP TS 36.331) move the border between cells, and
with it the users. Flat ground, no buildings, and no value fitted on measurements.

Where the users stand is not known, so two cases are computed: spread evenly over the
ground, and spread evenly over the distance to the site, which puts more of them close
to it. The two results are the ends of the range.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace

import numpy as np

from .engine import CellConfig, distance_m
from .prediction import PredictionUnavailable

SLOPE_DB = 37.6
WIDTH_DEG = 65.0
HEIGHT_DEG = 10.0
SIDE_LOSS_DB = 20.0
MOST_LOSS_DB = 25.0
MIN_DISTANCE_M = 35.0
USER_HEIGHT_M = 1.5
POINTS = 1200
MIN_POINTS = 25
"""A cell that serves fewer points has no area to speak of in this model."""
MIN_SITES = 3
MAX_SITES = 10
MOST_OFFSET_DB = 6.0
"""Largest offset in favour of the neighbours. A choice: past it, the users that move would
get a signal more than four times weaker than the one they leave."""
SITE_SPACING_M = 350.0
"""A new site is never proposed closer than this to an existing one."""
SAME_PLACE_M = 100.0
"""Sites closer than this share one place: they do not say how large an area is."""
NEW_KEY = "+"
"""Starts the key of a cell that does not exist yet."""

_N = np.arange(POINTS)
_UNIT, _ANGLE = np.sqrt((_N + 0.5) / POINTS), np.radians(_N * 137.508 % 360)


@dataclass(frozen=True)
class Moves:
    """What an action does to the users of one cell."""

    kept: tuple[float, float]
    """Users of the cell after / before, lowest and highest of the two cases."""
    to: dict[str, tuple[float, float]]
    """Share of its users that each other cell receives, in the same two cases."""

    def then(self, other: Moves) -> Moves:
        """Both actions: the second one moves its share of the users that the first one leaves."""
        kept = (self.kept[0] * other.kept[0], self.kept[1] * other.kept[1])
        to = dict(self.to)
        for key, (low, high) in other.to.items():
            before = to.get(key, (0.0, 0.0))
            to[key] = (before[0] + self.kept[0] * low, before[1] + self.kept[1] * high)
        return Moves(kept, to)


class Bands:
    """The cells of a network by technology and band, to find the closest sites quickly."""

    def __init__(self, configs: Iterable[CellConfig]) -> None:
        configs = list(configs)
        self.places = {(c.longitude, c.latitude) for c in configs}
        """Where the sites are, on every band."""
        self.sites: dict[tuple[str, str], dict[str, list[CellConfig]]] = defaultdict(dict)
        for c in configs:
            self.sites[c.technology, c.band].setdefault(c.site_id, []).append(c)
        self._where = {
            band: (list(sites), np.array([(v[0].longitude, v[0].latitude) for v in sites.values()]))
            for band, sites in self.sites.items()
        }

    def near(self, cell: CellConfig) -> list[tuple[float, str]]:
        """The closest sites with the band of the cell, its own left out."""
        names, where = self._where[cell.technology, cell.band]
        distance = np.hypot(*_metres(cell, where[:, 0], where[:, 1]))
        order = np.argsort(distance)[: MAX_SITES + 1 + int((distance == 0).sum())]
        found = sorted((float(distance[i]), names[i]) for i in order if names[i] != cell.site_id)
        return found[:MAX_SITES]


def _metres(origin: CellConfig, lon, lat):
    east = np.radians(lon - origin.longitude) * math.cos(math.radians(origin.latitude))
    return 6_371_000 * east, 6_371_000 * np.radians(lat - origin.latitude)


class ServiceArea:
    """The ground around one cell, and the cell that serves each point of it."""

    def __init__(self, bands: Bands, target: CellConfig) -> None:
        self.target = target
        sites = bands.sites[target.technology, target.band]
        near = bands.near(target)
        apart = [distance for distance, _ in near if distance >= SAME_PLACE_M]
        if len(apart) < MIN_SITES:
            raise PredictionUnavailable("trop peu de sites voisins sur cette bande.")
        # Two carriers of one sector cover the same ground: one stands for both.
        sectors: dict[tuple[str, int], CellConfig] = {}
        for site in (target.site_id, *(name for _, name in near)):
            for c in sites[site]:
                sectors[c.site_id, c.sector] = c
        sectors[target.site_id, target.sector] = target
        self.cells = list(sectors.values())
        # Points spread evenly over a disc (golden angle), wide enough to reach the neighbours.
        radius = min(max(1.6 * apart[0], 600.0), 15_000.0)
        r = radius * _UNIT
        self._x, self._y = r * np.sin(_ANGLE), r * np.cos(_ANGLE)
        self._weights = (np.ones(POINTS), 1 / np.maximum(r, 50.0))
        self._signals = np.stack([self._signal(c) for c in self.cells])
        self._me = self.cells.index(target)
        self._mine = self._signals.argmax(0) == self._me
        if self._mine.sum() < MIN_POINTS:
            raise PredictionUnavailable(
                "le modèle radio ne donne presque aucune zone à cette cellule."
            )

    def _signal(self, cell: CellConfig) -> np.ndarray:
        at = _metres(self.target, cell.longitude, cell.latitude)
        dx, dy = self._x - at[0], self._y - at[1]
        distance = np.maximum(np.hypot(dx, dy), MIN_DISTANCE_M)
        aside = (np.degrees(np.arctan2(dx, dy)) - cell.azimuth_deg + 180) % 360 - 180
        below = np.degrees(np.arctan((cell.height_m - USER_HEIGHT_M) / distance))
        loss = np.minimum(12 * (aside / WIDTH_DEG) ** 2, SIDE_LOSS_DB)
        loss = loss + np.minimum(12 * ((below - cell.tilt_deg) / HEIGHT_DEG) ** 2, SIDE_LOSS_DB)
        return cell.power_dbm - SLOPE_DB * np.log10(distance) - np.minimum(loss, MOST_LOSS_DB)

    def _moves(self, signals: np.ndarray, cells: Sequence[CellConfig]) -> Moves:
        after = signals.argmax(0)
        kept, received = [], []
        for weight in self._weights:
            before = weight[self._mine].sum()
            kept.append(float(weight[after == self._me].sum() / before))
            share = np.bincount(after[self._mine], weight[self._mine], len(cells)) / before
            received.append(share)
        to = {
            c.cell_key: (float(min(a, b)), float(max(a, b)))
            for i, (c, a, b) in enumerate(zip(cells, *received, strict=True))
            if i != self._me and max(a, b) > 0
        }
        return Moves((min(kept), max(kept)), to)

    def changed(self, cell: CellConfig) -> Moves:
        """One cell with its new tilt or power: the target itself or a neighbour."""
        sector = (cell.site_id, cell.sector)
        at = next((i for i, c in enumerate(self.cells) if (c.site_id, c.sector) == sector), None)
        if at is None or (cell.technology, cell.band) != (self.target.technology, self.target.band):
            raise PredictionUnavailable("la cellule en face n’utilise pas la même bande.")
        signals = self._signals.copy()
        signals[at] = self._signal(cell)
        return self._moves(signals, self.cells)

    def offset(self, decibels: float) -> Moves:
        """The neighbours are preferred by this much: users at the border of the cell leave it."""
        signals = self._signals.copy()
        signals[self._me] -= decibels
        return self._moves(signals, self.cells)

    def offset_for(self, share: float) -> tuple[float, Moves]:
        """The offset that moves this share of the users, up to the largest one accepted."""
        low, high = 0.0, MOST_OFFSET_DB
        for _ in range(8):
            middle = (low + high) / 2
            if 1 - sum(self.offset(middle).kept) / 2 < share:
                low = middle
            else:
                high = middle
        return high, self.offset(high)

    def added(self, cells: Sequence[CellConfig]) -> Moves:
        """New cells on the band of the target."""
        signals = np.vstack([self._signals, *(self._signal(c) for c in cells)])
        return self._moves(signals, [*self.cells, *cells])

    def facing(self) -> list[CellConfig]:
        """The cells of other sites that would take most users of the target, best first."""
        share = self.offset(MOST_OFFSET_DB).to
        others = [c for c in self.cells if c.site_id != self.target.site_id]
        found = [c for c in others if c.cell_key in share]
        return sorted(found, key=lambda c: (-sum(share[c.cell_key]), c.cell_key))


def best_new_sector(area: ServiceArea, site_azimuths: Iterable[float]) -> tuple[CellConfig, Moves]:
    """The cell of a new sector, halfway to the next sector on the side that helps most."""
    cell = area.target
    turns = {(a - cell.azimuth_deg) % 360 for a in site_azimuths}
    turns = {a for a in turns if 1 < a < 359} or {180.0}
    sides = {min(min(turns) / 2, 60.0), -min((360 - max(turns)) / 2, 60.0)}
    tried = []
    for side in sorted(sides):
        azimuth = (cell.azimuth_deg + side) % 360
        new = replace(cell, cell_key=f"{NEW_KEY}S", sector=-1, azimuth_deg=azimuth)
        tried.append((new, area.added([new])))
    return min(tried, key=lambda t: sum(t[1].kept))


def new_site_places(
    cell: CellConfig, sites: Iterable[tuple[float, float]]
) -> list[tuple[float, float, float]]:
    """Distance, longitude and latitude of the places in front of a cell for a new site.

    The farthest comes first. All keep SITE_SPACING_M from every one of the ``sites``.
    """
    sites = list(sites)
    away = [distance_m(cell.longitude, cell.latitude, *site) for site in sites]
    nearest = min((d for d in away if d >= SAME_PLACE_M), default=0.0)
    ahead = math.radians(cell.azimuth_deg)
    east = 111_320.0 * math.cos(math.radians(cell.latitude))
    found = []
    for distance in sorted({SITE_SPACING_M, *(part * nearest for part in (0.5, 0.7, 0.9))})[::-1]:
        lon = cell.longitude + distance * math.sin(ahead) / east
        lat = cell.latitude + distance * math.cos(ahead) / 111_320.0
        # One metre less: the two distances round the earth differently.
        if min(distance_m(lon, lat, *site) for site in sites) >= SITE_SPACING_M - 1:
            found.append((distance, lon, lat))
    if not found:
        raise PredictionUnavailable(
            f"aucun emplacement à {SITE_SPACING_M:.0f} m ou plus des sites existants."
        )
    return found


def best_new_site(area: ServiceArea, bands: Bands) -> tuple[float, Moves]:
    """A new site in front of the cell, built like its own, at the distance that helps most.

    It keeps its distance from every site of the network, see ``new_site_places``.
    """
    cell = area.target
    tried = []
    for distance, lon, lat in new_site_places(cell, bands.places):
        cells = [
            replace(
                cell,
                cell_key=f"{NEW_KEY}{n}",
                site_id=NEW_KEY,
                sector=n,
                azimuth_deg=(cell.azimuth_deg + 120 * n) % 360,
                longitude=lon,
                latitude=lat,
            )
            for n in range(3)
        ]
        tried.append((distance, area.added(cells)))
    return min(tried, key=lambda t: sum(t[1].kept))
