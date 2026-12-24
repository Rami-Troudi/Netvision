from __future__ import annotations

from dataclasses import replace

from smart_capex_api.recommender import (
    ActionCandidate,
    action_blocker,
    choose_action,
    recommend,
)
from smart_capex_api.v3_engine import (
    ACTION_PRIORS,
    CellConfig,
    CellDay,
    classify_cell,
    excess_share,
    is_congested,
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


HOT = "A-1-L1800"


def _around(bands=("L800", "L1800"), tilt: float = 6.0) -> list[CellConfig]:
    """A site with three others around it, as the radio model needs."""
    cells = _site("A", 10.0, 36.0, bands, tilt=tilt)
    cells += _site("B", 10.0, 36.01, bands, 180.0, tilt)
    cells += _site("C", 10.012, 35.994, bands, 60.0, tilt)
    return cells + _site("D", 9.988, 35.994, bands, 60.0, tilt)


def _options(cells, days) -> list[ActionCandidate]:
    _, recs = recommend(cells, days)
    rec = next(r for r in recs if r.cell_key == HOT)
    return [rec.action, *rec.alternatives]


def test_balancing_when_another_band_is_free() -> None:
    cells = _around()
    best = _options(cells, _days(cells, HOT, {"A-1-L800": 10.0}, default=79.0))[0]
    assert best.action_id == "interband_balancing" and best.helpers == ("A-1-L800",)
    assert best.days_before == 12 and best.days_after < 5 and not best.overloads
    # The smallest share that solves the cell, not the largest one.
    assert 0.1 <= best.setting["share"] < 0.7


def test_an_action_that_overloads_another_cell_comes_last_of_the_simulated_ones() -> None:
    cells = _around()
    found = _options(cells, _days(cells, HOT, {"A-1-L800": 30.0}, default=79.5))
    offload = [a for a in found if a.action_id == "neighbour_offload"]
    assert found[0].action_id == "interband_balancing"
    assert not offload or (offload[0].overloads and offload[0].tier == 4)


def test_offload_when_the_neighbours_are_free() -> None:
    cells = _around(bands=("L1800",))
    best = _options(cells, _days(cells, HOT, {}, default=20.0))[0]
    assert best.action_id == "neighbour_offload" and best.helpers
    assert best.recovered_users_month > 0 and best.recovery_rate <= 1


def test_the_order_of_the_actions() -> None:
    def option(action: str, after: int, worst: int, overloads=()) -> ActionCandidate:
        family, label = ACTION_PRIORS[action]
        found = ActionCandidate(action, family, label, overloads=overloads)
        return replace(found, days_before=12, days_after=after, days_after_range=(0, worst))

    options = [
        option("new_site", 0, 1), option("add_band", 4, 12), option("tilt_power", 4, 12),
        option("uptilt_facing", 9, 12), option("downtilt", 0, 0, ("X",)),
        option("neighbour_offload", 2, 3), option("interband_balancing", 4, 4),
    ]  # fmt: skip
    best, rest = choose_action(options, "4G")
    assert [best.action_id, *(c.action_id for c in rest)] == [
        "interband_balancing", "neighbour_offload",  # solve the cell
        "tilt_power", "add_band", "new_site",  # solve it at the middle of the range, or CAPEX
        "uptilt_facing", "downtilt",  # may solve it, overloads another cell
    ]  # fmt: skip


def test_a_full_network_gets_new_equipment() -> None:
    cells = _around()
    found = _options(cells, _days(cells, HOT, {}, default=79.9))
    assert found[0].family == "CAPEX"
    ladder = [a.action_id for a in found if a.family == "CAPEX" and a.tier == 1]
    assert ladder == [a for a in ("add_band", "add_sector", "new_site") if a in ladder]


def test_a_cell_that_no_method_can_simulate_still_gets_an_action() -> None:
    cells = [c for c in _site("A", 10.0, 36.0, ("N3500",))]
    cells = [replace(c, technology="5G") for c in cells]
    hot = cells[0].cell_key
    _, recs = recommend(cells, _days(cells, hot, {}))
    (rec,) = [r for r in recs if r.cell_key == hot]
    assert rec.action.action_id == "new_site" and rec.action.recovered_users_month is None


def test_actions_that_cannot_apply_say_why() -> None:
    every = ("L800", "L1800", "L2100", "L2600")
    site = _site("A", 10.0, 36.0, every)
    assert "Toutes les bandes" in action_blocker(site[0], site, "add_band")
    assert action_blocker(site[0], site, "interband_balancing") is None
    alone = _site("A", 10.0, 36.0, ("L800",))
    assert "appui" in action_blocker(alone[0], alone, "interband_balancing")
    assert action_blocker(alone[0], alone, "add_band") is None
    fourth = [*alone, replace(alone[0], cell_key="A-4", sector=4)]
    assert "secteurs" in action_blocker(alone[0], fourth, "add_sector")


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


def test_nearest_site_is_the_closest_other_one() -> None:
    import random

    from smart_capex_api.v3_engine import distance_m, nearest_site_m

    rng = random.Random(3)
    cells = [
        cfg(f"c{i}", f"s{i}", 1, lon=9 + rng.random(), lat=35 + rng.random()) for i in range(60)
    ]
    found = nearest_site_m(cells)
    for a in cells:
        here = (a.longitude, a.latitude)
        truth = min(distance_m(*here, b.longitude, b.latitude) for b in cells if b is not a)
        assert abs(found[a.site_id] - truth) < 0.01
    assert nearest_site_m(cells[:1]) == {"s0": float("inf")}


def test_an_overshooting_cell_is_turned_down_only_when_the_radio_model_agrees() -> None:
    def options(tilt: float, ta: float = 2_000.0) -> set[str]:
        cells = [replace(c, tilt_deg=tilt) if c.cell_key == HOT else c for c in _around()]
        days = [replace(d, ta_p90_m=ta) for d in _days(cells, HOT, {}, default=20.0)]
        return {a.action_id for a in _options(cells, days)}

    assert {"downtilt", "tilt_power"} <= options(3.0)
    # Never tilted past 10 degrees.
    assert "downtilt" not in options(10.0) and "tilt_power" in options(10.0)
    assert not options(3.0, ta=300.0) & {"downtilt", "tilt_power"}
