"""Days and values that were not measured must not count as good or bad days."""

import json
from dataclasses import replace

import pytest
from fastapi import HTTPException
from test_v3_sim import DAYS, _network

from smart_capex_api.v3_io import read_cell_days
from smart_capex_api.v3_routes import SimulationRequest, _action_list, _run_simulation
from smart_capex_api.v3_sim import Simulator

TARGET = "A-S1-L1800"
CALM = "A-S2-L1800"


def _simulate(cells, days, cell_key: str) -> dict:
    return _run_simulation(cells, days, cell_key, SimulationRequest(action_id="add_sector"))


def test_nan_and_infinity_are_read_as_missing(tmp_path) -> None:
    path = tmp_path / "cell_day.csv"
    path.write_text("cell_key,day,prb,throughput_kbps,users\nA,2026-12-01,NaN,inf,-Infinity\n")
    (day,) = read_cell_days(path)
    assert (day.prb, day.throughput_kbps, day.users) == (None, None, None)


def test_simulator_leaves_days_without_load_out() -> None:
    cells, days = _network()
    gaps = [replace(d, prb=None) if d.day == DAYS[0] else d for d in days]
    sim = Simulator(cells, gaps)
    res = sim.simulate(TARGET, sim.default_spec(TARGET, "add_sector"))
    assert res.days == DAYS[1:]
    assert res.target_congested_before == len(DAYS) - 1


def test_missing_load_of_a_neighbour_is_not_filled_in() -> None:
    cells, days = _network()
    gaps = [
        replace(d, prb=None) if (d.cell_key, d.day) == ("A-S1-L800", DAYS[0]) else d for d in days
    ]
    sim = Simulator(cells, gaps)
    res = sim.simulate(TARGET, sim.default_spec(TARGET, "interband_balancing", ["A-S1-L800"]))
    helper = next(c for c in res.cells if c.cell_key == "A-S1-L800")
    assert helper.prb_before[0] is None and helper.prb_after[0] is None
    assert helper.throughput_after[0] is None
    assert helper.prb_before[1] == pytest.approx(30.0)


def test_cell_without_measurements_cannot_be_simulated() -> None:
    cells, days = _network()
    with pytest.raises(HTTPException) as err:
        _simulate(cells, [d for d in days if d.cell_key != TARGET], TARGET)
    assert err.value.status_code == 422


def test_no_chance_of_solving_a_cell_that_is_not_congested() -> None:
    cells, days = _network()
    assert _simulate(cells, days, CALM)["ensemble"] is None
    solved = _simulate(cells, days, TARGET)
    assert 0.0 <= solved["ensemble"]["p_solved"] <= 1.0
    json.dumps(solved, allow_nan=False)


def test_action_list_recommends_only_where_the_ranking_does() -> None:
    cells, days = _network()
    assert any(a["recommended"] for a in _action_list(cells, days, TARGET))
    weak_radio = [replace(d, cqi=4.0) if d.cell_key == TARGET else d for d in days]
    for cell_key, series in ((CALM, days), (TARGET, weak_radio)):
        actions = _action_list(cells, series, cell_key, compare=True)
        assert not any(a["recommended"] or a["best_simulated"] for a in actions)
