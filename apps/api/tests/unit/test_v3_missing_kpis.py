"""Days and values that were not measured must not count as good or bad days."""

from dataclasses import replace

import pytest
from fastapi import HTTPException
from networks import DAYS, _network

from smart_capex_api.recommender import recommend
from smart_capex_api.v3_io import read_cell_days
from smart_capex_api.v3_routes import SimulationRequest, _run_simulation

TARGET = "A-S1-L1800"
SISTER = "A-S1-L800"


def test_nan_and_infinity_are_read_as_missing(tmp_path) -> None:
    path = tmp_path / "cell_day.csv"
    path.write_text("cell_key,day,prb,throughput_kbps,users\nA,2026-12-01,NaN,inf,-Infinity\n")
    (day,) = read_cell_days(path)
    assert (day.prb, day.throughput_kbps, day.users) == (None, None, None)


def _balancing(days):
    _, recs = recommend(_network()[0], days)
    rec = next(r for r in recs if r.cell_key == TARGET)
    return next(a for a in (rec.action, *rec.alternatives) if a.action_id == "interband_balancing")


def test_days_without_load_are_left_out() -> None:
    days = _network()[1]
    gaps = [replace(d, prb=None) if d.day == DAYS[0] else d for d in days]
    assert _balancing(days).days_before == len(DAYS)
    assert _balancing(gaps).days_before == len(DAYS) - 1


def test_a_missing_load_of_another_band_is_not_filled_in() -> None:
    days = _network()[1]
    gaps = [replace(d, prb=None) if (d.cell_key, d.day) == (SISTER, DAYS[0]) else d for d in days]
    full, holed = _balancing(days), _balancing(gaps)
    assert holed.days_after == full.days_after and not holed.overloads


def test_cell_without_measurements_cannot_be_simulated() -> None:
    cells, days = _network()
    rest = [d for d in days if d.cell_key != TARGET]
    with pytest.raises(HTTPException) as err:
        _run_simulation(cells, rest, TARGET, SimulationRequest(action_id="add_band"))
    assert err.value.status_code == 422
