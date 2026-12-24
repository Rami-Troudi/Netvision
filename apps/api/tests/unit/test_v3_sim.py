from __future__ import annotations

from dataclasses import replace

from smart_capex_api.v3_engine import CellConfig, CellDay
from smart_capex_api.v3_sim import ActionSpec, Simulator, run_ensemble, solve_loads

DAYS = [f"2026-12-{d:02d}" for d in range(1, 15)]


def _site(site: str, lon: float, lat: float, az0: float, bands=("L800", "L1800")):
    cells = []
    for s in range(3):
        for b in bands:
            cells.append(
                CellConfig(
                    f"{site}-S{s + 1}-{b}",
                    site,
                    s + 1,
                    "4G",
                    b,
                    (az0 + 120 * s) % 360,
                    4.0,
                    30.0,
                    43.0,
                    46.0,
                    10.0 if b == "L800" else 20.0,
                    lon,
                    lat,
                )
            )
    return cells


def _network():
    cells = _site("A", 10.0, 36.0, 0.0) + _site("B", 10.0, 36.012, 180.0)
    days = []
    for c in cells:
        for d in DAYS:
            if c.cell_key == "A-S1-L1800":
                days.append(CellDay(c.cell_key, d, 92.0, 1_200.0, 7.0, 30.0, 10.0, 300.0))
            elif c.cell_key in ("A-S1-L800", "B-S1-L1800"):
                days.append(CellDay(c.cell_key, d, 30.0, 9_000.0, 2.0, 8.0, 10.0, 300.0))
            else:
                days.append(CellDay(c.cell_key, d, 55.0, 5_000.0, 3.0, 15.0, 10.0, 300.0))
    return cells, days


def test_fixed_point_converges_and_respects_capacity() -> None:
    rho, it, res, ok = solve_loads(
        {"a": 30.0, "b": 10.0},
        {"a": 20.0, "b": 20.0},
        {"a": 1.0, "b": 1.0},
        {"a": 0.05, "b": 0.05},
        {"a": {"b": 0.1}, "b": {"a": 0.1}},
    )
    assert ok and res < 1e-4 and it < 100
    assert 0 < rho["b"] < rho["a"] <= 1.0


def test_calibration_reproduces_observed_load_without_action() -> None:
    cells, days = _network()
    sim = Simulator(cells, days)
    res = sim.simulate("A-S1-L1800", ActionSpec("tilt_power", power_delta_db=0.0))
    target = res.cells[0]
    assert res.converged_days == len(DAYS)
    for b, a in zip(target.prb_before, target.prb_after, strict=True):
        assert abs(a - b) < 0.5


def test_interband_offload_relieves_target_and_loads_sister() -> None:
    cells, days = _network()
    sim = Simulator(cells, days)
    spec = sim.default_spec("A-S1-L1800", "interband_balancing", ["A-S1-L800"])
    res = sim.simulate("A-S1-L1800", spec)
    by = {c.cell_key: c for c in res.cells}
    assert res.target_congested_before == len(DAYS)
    assert res.target_congested_after == 0
    assert by["A-S1-L800"].prb_after[0] > by["A-S1-L800"].prb_before[0]
    assert by["A-S1-L800"].prb_after[0] <= 75.0
    assert res.net_users_recovered_month > 0


def test_simulator_only_keeps_the_last_target_in_memory() -> None:
    cells, days = _network()
    sim = Simulator(cells, days)
    first = sim.default_spec("A-S1-L1800", "interband_balancing", ["A-S1-L800"])
    other = sim.default_spec("B-S1-L1800", "interband_balancing", ["B-S1-L800"])
    before = sim.simulate("A-S1-L1800", first)
    sim.simulate("B-S1-L1800", other)
    assert {key[0] for key in sim._layout_cache} == {"B-S1-L1800"}
    assert {key[0][0] for key in sim._day_cache} == {"B-S1-L1800"}
    assert sim.simulate("A-S1-L1800", first) == before


def test_users_that_do_not_move_reduce_the_gain() -> None:
    cells, days = _network()
    sim = Simulator(cells, days)
    spec = sim.default_spec("A-S1-L1800", "interband_balancing", ["A-S1-L800"])
    full = sim.simulate("A-S1-L1800", spec)
    half = sim.simulate("A-S1-L1800", spec, coefficients={"offload_efficiency": 0.5})
    assert half.cells[0].prb_after[0] > full.cells[0].prb_after[0]


def test_add_band_creates_a_new_carrier() -> None:
    cells, days = _network()
    sim = Simulator(cells, days)
    res = sim.simulate("A-S1-L1800", sim.default_spec("A-S1-L1800", "add_band"))
    roles = {c.role for c in res.cells}
    assert "new" in roles
    assert res.target_congested_after < res.target_congested_before


def test_ensemble_reports_probability() -> None:
    cells, days = _network()
    sim = Simulator(cells, days)
    spec = sim.default_spec("A-S1-L1800", "interband_balancing", ["A-S1-L800"])
    ens = run_ensemble(sim, "A-S1-L1800", spec, runs=6)
    assert ens.all_converged and 0.0 <= ens.p_solved <= 1.0
    assert ens.net_users_p10 <= ens.net_users_p50 <= ens.net_users_p90


def test_action_list_orders_suggested_first_and_blocks_missing_helpers() -> None:
    import pytest
    from fastapi import HTTPException

    from smart_capex_api.v3_routes import SimulationRequest, _action_list, _run_simulation

    cells, days = _network()
    actions = _action_list(cells, days, "A-S1-L1800")
    ids = [a["action_id"] for a in actions]
    assert ids[0] == "interband_balancing" and actions[0]["suggested"]
    assert sorted(ids) == sorted(set(ids)) and len(ids) == 8
    by_id = {a["action_id"]: a for a in actions}
    assert by_id["interband_balancing"]["helpers"] == ["A-S1-L800"]
    assert by_id["add_sector"]["applicable"]

    lone = _site("C", 11.0, 35.0, 0.0, bands=("L1800",))
    lone_days = [
        CellDay(c.cell_key, d, 92.0, 1_200.0, 7.0, 30.0, 10.0, 300.0) for c in lone for d in DAYS
    ]
    blocked = {a["action_id"]: a for a in _action_list(lone, lone_days, "C-S1-L1800")}
    assert not blocked["interband_balancing"]["applicable"]
    with pytest.raises(HTTPException) as err:
        _run_simulation(
            lone,
            lone_days,
            "C-S1-L1800",
            SimulationRequest(action_id="interband_balancing", ensemble=0),
        )
    assert err.value.status_code == 422


def test_compare_simulates_applicable_actions_and_flags_one_best() -> None:
    from smart_capex_api.capex_model import LEARNED_ACTIONS
    from smart_capex_api.opex_model import OPEX_ACTIONS
    from smart_capex_api.v3_routes import _action_list
    from smart_capex_api.v3_sim import advised_action as _best

    cells, days = _network()
    actions = _action_list(cells, days, "A-S1-L1800", compare=True)
    simulated = [a for a in actions if a["action_id"] not in (*LEARNED_ACTIONS, *OPEX_ACTIONS)]
    assert all(a["outcome"] is not None for a in simulated if a["applicable"])
    assert all(a["outcome"] is None for a in actions if a not in simulated)
    assert all(a["outcome"] is None for a in actions if not a["applicable"])
    # OPEX actions apply here but are not compared, so no CAPEX action is put forward.
    assert not any(a["best_simulated"] for a in actions)
    assert sum(a["recommended"] for a in actions) == 1

    from smart_capex_api.v3_sim import ActionOutcome

    def o(p: float = 1.0, spill: bool = False, users: float = 9.0) -> ActionOutcome:
        return ActionOutcome(10, 0, users, ["x"] if spill else [], p, True)

    assert (
        _best({"add_sector": o(spill=True), "downtilt": o(0.6, users=4.0), "new_site": o()})
        == "downtilt"
    )
    assert _best({"downtilt": o(0.2), "new_site": o(), "add_sector": o(0.6)}) == "add_sector"
    assert _best({"new_site": o(spill=True)}) == "new_site"


def test_action_blocker_checks_bands_sectors_power_and_helpers() -> None:
    from smart_capex_api.v3_sim import action_blocker

    full = _site("F", 10.0, 36.0, 0.0, bands=("L800", "L1800", "L2100", "L2600"))
    cell, others = full[1], [c for c in full if c is not full[1]]
    assert action_blocker(cell, others, "add_band", None) is not None
    assert action_blocker(cell, others[:1], "add_band", None) is None
    assert action_blocker(cell, others, "add_sector", None) is None
    four = others + [replace(others[0], cell_key="F-S4-L800", sector=4)]
    assert action_blocker(cell, four, "add_sector", None) is not None
    assert action_blocker(cell, others, "tilt_power", None) is None
    # At full power the cell can still be turned down.
    assert action_blocker(replace(cell, power_dbm=46.0), others, "tilt_power", None) is None
    assert action_blocker(cell, others, "neighbour_offload", None) is not None
    assert action_blocker(cell, others, "neighbour_offload", ["x"]) is None


def test_search_folding_matches_sql_translation() -> None:
    from smart_capex_api.v3_routes import _ACCENTED, _PLAIN, _fold, _fold_sql

    assert len(_ACCENTED) == len(_PLAIN)
    assert _fold("Ariana Médina") == "ariana medina"
    assert _fold("BÉJA Nord") == "beja nord"
    assert "translate(lower(coalesce(s.site_name, ''))" in _fold_sql("s.site_name")


def test_local_network_reads_the_days_of_the_neighbour_sites_only() -> None:
    import asyncio
    from datetime import date

    from smart_capex_api.v3_routes import SimulationRequest, _local_network, _run_simulation

    cells, days = _network()
    far = _site("Z", 10.0, 36.07, 0.0)
    cells += far
    days += [
        CellDay(c.cell_key, d, 50.0, 5_000.0, 3.0, 15.0, 10.0, 300.0) for c in far for d in DAYS
    ]

    class Pool:
        async def fetch(self, sql: str, _rev: str, wanted, *_args):
            if "cell_config" in sql:
                return [{**vars(c), "lon": c.longitude, "lat": c.latitude} for c in cells]
            return [
                {**vars(d), "day": date.fromisoformat(d.day)} for d in days if d.cell_key in wanted
            ]

    configs, read, sites = asyncio.run(_local_network(Pool(), "rev", "A-S1-L1800"))  # type: ignore[arg-type]
    assert configs == cells
    assert {d.cell_key[0] for d in read} == {"A", "B"}
    body = SimulationRequest(action_id="add_sector", ensemble=2)
    assert _run_simulation(configs, read, "A-S1-L1800", body, sites=sites) == _run_simulation(
        cells, days, "A-S1-L1800", body
    )
