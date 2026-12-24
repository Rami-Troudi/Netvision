from __future__ import annotations

from dataclasses import replace

from smart_capex_api.v3_engine import (
    ACTION_PRIORS,
    ActionCandidate,
    CellConfig,
    CellDay,
    choose_action,
    classify_cell,
    excess_share,
    is_congested,
    recommend,
)

DAYS = [f"2026-12-{d:02d}" for d in range(1, 29)]


def cfg(
    key: str,
    site: str,
    sector: int,
    band: str = "L1800",
    *,
    az: float = 0.0,
    tilt: float = 4.0,
    power: float = 46.0,
    lon: float = 10.6,
    lat: float = 35.8,
    tech: str = "4G",
    bw: float = 20.0,
) -> CellConfig:
    return CellConfig(key, site, sector, tech, band, az, tilt, 30.0, power, 46.0, bw, lon, lat)


def series(
    key: str,
    prb: float,
    *,
    congested_days: int = 0,
    cqi: float = 10.0,
    ta: float = 300.0,
    s1: float = 99.5,
) -> list[CellDay]:
    out = []
    for i, day in enumerate(DAYS):
        hot = i < congested_days
        out.append(
            CellDay(
                key,
                day,
                92.0 if hot else prb,
                1_500.0 if hot else 8_000.0,
                6.0 if hot else 2.0,
                30.0,
                cqi,
                ta,
                s1,
                99.5,
            )
        )
    return out


def test_congestion_rule_uses_all_three_thresholds() -> None:
    day = CellDay("c", DAYS[0], 85.0, 2_000.0, 3.0, 10.0)
    assert is_congested("4G", day)
    assert not is_congested("4G", CellDay("c", DAYS[0], 85.0, 3_500.0, 3.0, 10.0))
    assert not is_congested("4G", CellDay("c", DAYS[0], 85.0, 2_000.0, 2.0, 10.0))
    assert not is_congested("4G", CellDay("c", DAYS[0], 80.0, 2_000.0, 3.0, 10.0))
    # 5G throughput threshold is 10 Mbps.
    assert is_congested("5G", CellDay("c", DAYS[0], 85.0, 8_000.0, 3.0, 10.0))
    assert not is_congested("4G", CellDay("c", DAYS[0], 85.0, 8_000.0, 3.0, 10.0))


def test_chronic_and_priority() -> None:
    four = classify_cell("4G", series("a", 40.0, congested_days=4))
    assert not four.chronic and four.priority is None
    five = classify_cell("4G", series("a", 40.0, congested_days=5))
    assert five.chronic and five.priority == "P1"
    p0 = classify_cell("4G", series("a", 40.0, congested_days=25))
    assert p0.priority == "P0"
    expected_users = 25 * 6.0 * excess_share(92.0) * 30 / 28
    assert abs(p0.lost_users_month - expected_users) < 1e-6


def test_exclusions() -> None:
    assert (
        classify_cell("4G", series("a", 40, congested_days=10, cqi=5.5)).exclusion
        == "coverage_limited"
    )
    assert (
        classify_cell("4G", series("a", 40, congested_days=10, s1=90.0)).exclusion == "core_limited"
    )


def _site(
    site: str, lon: float, lat: float, bands=("L800", "L1800"), az0: float = 0.0, tilt: float = 4.0
) -> list[CellConfig]:
    cells = []
    for s in range(3):
        for b in bands:
            cells.append(
                cfg(
                    f"{site}-{s + 1}-{b}",
                    site,
                    s + 1,
                    b,
                    az=(az0 + 120 * s) % 360,
                    tilt=tilt,
                    lon=lon,
                    lat=lat,
                    bw=10.0 if b == "L800" else 20.0,
                )
            )
    return cells


def _days(cells, hot: str, loads: dict[str, float], default: float = 74.0) -> list[CellDay]:
    out = []
    for c in cells:
        if c.cell_key == hot:
            out += series(c.cell_key, 70.0, congested_days=12)
        else:
            out += series(c.cell_key, loads.get(c.cell_key, default))
    return out


def test_interband_balancing_when_sister_band_is_free() -> None:
    cells = _site("A", 10.0, 36.0) + _site("B", 10.0, 36.02, az0=180.0)
    days = _days(cells, "A-1-L1800", {"A-1-L800": 30.0})
    _, recs = recommend(cells, days)
    rec = next(r for r in recs if r.cell_key == "A-1-L1800")
    assert rec.action.action_id == "interband_balancing"
    assert rec.action.helpers == ("A-1-L800",)


def test_neighbour_offload_and_facing_uptilt() -> None:
    # A sector 1 points north (0 deg) at site B, whose sector 1 points south (180 deg).
    cells = _site("A", 10.0, 36.0) + _site("B", 10.0, 36.01, az0=180.0)
    days = _days(cells, "A-1-L1800", {"B-1-L1800": 30.0})
    _, recs = recommend(cells, days)
    rec = next(r for r in recs if r.cell_key == "A-1-L1800")
    assert rec.action.action_id == "neighbour_offload"

    tilted = [
        c
        if c.site_id != "B"
        else cfg(
            c.cell_key,
            c.site_id,
            c.sector,
            c.band,
            az=c.azimuth_deg,
            tilt=8.0,
            lon=c.longitude,
            lat=c.latitude,
            bw=c.bandwidth_mhz,
        )
        for c in cells
    ]
    _, recs = recommend(tilted, days)
    rec = next(r for r in recs if r.cell_key == "A-1-L1800")
    assert rec.action.action_id == "uptilt_facing"
    assert rec.action.helpers == ("B-1-L1800",)


def test_an_action_backed_by_real_data_comes_before_the_others() -> None:
    def option(action: str, users: float) -> ActionCandidate:
        family, rate, label = ACTION_PRIORS[action]
        return ActionCandidate(action, family, label, rate, 1.0, users, 0.0, (), "")

    options = [
        option("add_band", 9), option("tilt_power", 8), option("uptilt_facing", 7),
        option("downtilt", 6), option("neighbour_offload", 1), option("interband_balancing", 2),
    ]  # fmt: skip
    best, rest = choose_action(options, "4G")
    assert [best.action_id, *(c.action_id for c in rest)] == [
        "interband_balancing", "neighbour_offload", "tilt_power",
        "uptilt_facing", "downtilt", "add_band",
    ]  # fmt: skip
    # In 5G only the offload was tested.
    assert choose_action(options, "5G")[0].action_id == "neighbour_offload"


def test_capex_ladder_band_then_sector_then_new_site() -> None:
    cells = _site("A", 10.0, 36.0) + _site("B", 10.0, 36.03, az0=60.0)
    _, recs = recommend(cells, _days(cells, "A-1-L1800", {}))
    assert next(r for r in recs if r.cell_key == "A-1-L1800").action.action_id == "add_band"

    full = ("L800", "L1800", "L2100", "L2600")
    cells = _site("A", 10.0, 36.0, full) + _site("B", 10.0, 36.03, full, az0=60.0)
    _, recs = recommend(cells, _days(cells, "A-1-L1800", {}))
    rec = next(r for r in recs if r.cell_key == "A-1-L1800")
    assert rec.action.action_id == "add_sector"
    assert rec.action.recovered_users_month and rec.action.recovered_users_month > 0


def test_ranking_is_by_users_recovered() -> None:
    cells = _site("A", 10.0, 36.0) + _site("B", 11.0, 36.0)
    days = []
    for c in cells:
        if c.cell_key in ("A-1-L1800", "B-1-L1800"):
            n = 20 if c.site_id == "A" else 6
            days += series(c.cell_key, 74.0, congested_days=n)
        else:
            days += series(c.cell_key, 74.0)
    _, recs = recommend(cells, days)
    ranked = [r.cell_key for r in recs if r.rank]
    assert ranked.index("A-1-L1800") < ranked.index("B-1-L1800")


def test_nearest_sites_are_found_beyond_the_first_grid_cells() -> None:
    import random

    from smart_capex_api.v3_engine import NEIGHBOUR_MAX_SITES, SiteIndex, distance_m

    # Clusters of sites a few kilometers apart: six sites fill the first grid cells
    # while a closer one sits just outside them.
    rng = random.Random(3)
    cells = []
    for i in range(120):
        lon, lat = 9.0 + rng.random() * 0.6, 35.0 + rng.random() * 0.6
        cells.append(cfg(f"c{i}", f"s{i}", 1, lon=lon, lat=lat))
    index = SiteIndex.build(cells)
    for site, (lon, lat) in index.positions.items():
        truth = sorted(
            (distance_m(lon, lat, *p), other)
            for other, p in index.positions.items()
            if other != site
        )[:NEIGHBOUR_MAX_SITES]
        radius = max(1_500.0, 2.5 * truth[0][0])
        assert index.nearest_m[site] == truth[0][0]
        assert [s for s, _ in index.neighbours[site]] == [s for d, s in truth if d <= radius]


def test_an_overshooting_cell_is_turned_down_only_when_the_radio_model_agrees() -> None:
    def options(tilt: float, ta: float = 2_000.0) -> set[str]:
        cells = _site("A", 10.0, 36.0) + _site("B", 10.0, 36.01, az0=180.0)
        cells += _site("C", 10.012, 35.994, az0=60.0) + _site("D", 9.988, 35.994, az0=60.0)
        hot = "A-1-L1800"
        cells = [replace(c, tilt_deg=tilt if c.cell_key == hot else 6.0) for c in cells]
        days = [replace(d, ta_p90_m=ta) for d in _days(cells, hot, {})]
        _, recs = recommend(cells, days)
        rec = next(r for r in recs if r.cell_key == hot)
        return {a.action_id for a in (rec.action, *rec.alternatives) if a.family == "OPEX"}

    assert {"downtilt", "tilt_power"} <= options(3.0)
    # At the horizon, 2 degrees more bring users to the cell: only less power helps.
    assert "tilt_power" in options(0.0) and "downtilt" not in options(0.0)
    assert "tilt_power" in options(5.0) and "downtilt" not in options(5.0)
    assert not options(3.0, ta=300.0) & {"downtilt", "tilt_power"}
