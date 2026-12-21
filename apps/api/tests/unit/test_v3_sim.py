from __future__ import annotations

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
