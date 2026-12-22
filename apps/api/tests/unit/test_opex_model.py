import csv
import json
import sys
from dataclasses import replace

import lightgbm as lgb
import numpy as np
import pytest
from fastapi import HTTPException
from test_v3_sim import _network

from smart_capex_api.opex_model import OPEX_ACTIONS
from smart_capex_api.v3_routes import (
    SimulationRequest,
    _action_list,
    _run_simulation,
    _supported,
)

TARGET = "A-S1-L1800"
SISTER = "A-S1-L800"


@pytest.fixture(autouse=True)
def _no_fake_pyarrow(monkeypatch) -> None:
    # test_phase3_roads leaves a stub in sys.modules that LightGBM would take for the real one.
    monkeypatch.delitem(sys.modules, "pyarrow", raising=False)


@pytest.fixture
def network():
    return _network()


def _bundle(folder, cells, sister_prb=40.0, nr_prb=60.0):
    """A tiny model on made-up numbers: PRB changes by 50 points per sector share moved."""
    rng = np.random.default_rng(0)
    x = np.c_[rng.uniform(-0.6, 0.6, 2000), rng.uniform(20, 95, 2000)]
    params = {"verbose": -1, "num_threads": 1, "min_data_in_leaf": 5}
    booster = lgb.train(params, lgb.Dataset(x, 50 * x[:, 0]), 100)
    booster.save_model(str(folder / "shift.txt"))
    s, prb0 = rng.uniform(0.1, 0.6, 2000), rng.uniform(20, 95, 2000)
    y = np.c_[-s * prb0, np.log(1 - s), prb0]
    leave = lgb.train({**params, "linear_tree": True}, lgb.Dataset(y, 0.5 * y[:, 0]), 100)
    leave.save_model(str(folder / "leave.txt"))
    opex = {
        "interband_balancing": {
            "features": ["ds", "prb0"], "files": ["shift.txt"], "test_error_points": 3.0,
        },
        "downtilt": {"points_per_degree": 1.5},
        "neighbour_offload": {
            "4G": {"features": ["one", "m", "prb0"], "files": ["leave.txt"],
                   "test_error_points": 2.0, "max_share": 0.6},
            "5G": {"test_error_points": 1.0, "max_share": 0.5},
        },
    }  # fmt: skip
    (folder / "model.json").write_text(json.dumps({"period": "test", "actions": {}, "opex": opex}))
    with (folder / "sectors.csv").open("w", newline="") as fh:
        out = csv.writer(fh)
        out.writerow(["cell_key", "prb0", "usr0", "cqi0", "bw", "li"])
        for c in cells:
            wide = c.band == "L1800"
            prb, users = (90.0, 60.0) if wide else (sister_prb, 40.0)
            out.writerow([c.cell_key, prb, users, "", c.bandwidth_mhz, int(not wide)])
    with (folder / "sectors_5g.csv").open("w", newline="") as fh:
        csv.writer(fh).writerows([["cell_key", "prb0"], *([c.cell_key, nr_prb] for c in cells)])
    return str(folder)


def _run(network, folder, action, **kw):
    cells, days = network
    return _run_simulation(cells, days, TARGET, SimulationRequest(action_id=action, **kw), folder)


def test_balancing_moves_users_to_the_other_bands_of_the_sector(network, tmp_path) -> None:
    res = _run(network, _bundle(tmp_path, network[0]), "interband_balancing", share=0.5)
    assert res["validated"] and res["error_points"] == 3.0
    assert [(c["cell_key"], c["role"]) for c in res["cells"]] == [
        (TARGET, "target"), (SISTER, "helper"),
    ]  # fmt: skip
    # Half of 60 % of the sector's users moves: 0.3 of the sector, or 15 points here.
    assert res["cells"][0]["prb_after"] == pytest.approx(75.0, abs=1.5)
    assert res["cells"][1]["prb_after"] == pytest.approx(55.0, abs=1.5)
    assert "ensemble" not in res and "target_congested_after" not in res


def test_balancing_refuses_what_the_real_cases_do_not_cover(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    with pytest.raises(HTTPException, match="part des utilisateurs"):
        _run(network, folder, "interband_balancing")
    with pytest.raises(HTTPException, match="au moins 20 %"):
        _run(network, folder, "interband_balancing", share=0.19)
    assert _run(network, folder, "interband_balancing", share=0.20)["cells"]


def test_balancing_gives_no_number_for_a_nearly_empty_band(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0], sister_prb=10.0)
    res = _run(network, folder, "interband_balancing", share=0.5)
    assert [c["cell_key"] for c in res["cells"]] == [TARGET]
    assert any("sans prédiction" in n for n in res["notes"])


def _as_5g(network):
    cells, days = network
    return [replace(c, technology="5G") for c in cells], days


def test_offload_predicts_the_giving_cell_only(network, tmp_path) -> None:
    res = _run(network, _bundle(tmp_path, network[0]), "neighbour_offload", share=0.3)
    assert res["validated"] and res["error_points"] == 2.0
    assert [(c["cell_key"], c["role"]) for c in res["cells"]] == [(TARGET, "target")]
    assert res["cells"][0]["prb_after"] == pytest.approx(76.5, abs=1.0)
    assert "80 %" in res["warning"]  # this cell starts at 90 %


def test_offload_in_5g_moves_load_in_proportion_to_users(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    res = _run(_as_5g(network), folder, "neighbour_offload", share=0.25)
    assert res["cells"] == [
        {"cell_key": TARGET, "role": "target", "prb_before": 60.0, "prb_after": 45.0}
    ]
    assert res["error_points"] == 1.0 and res["warning"] is None


def test_offload_refuses_what_the_real_cases_do_not_cover(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0], nr_prb=9.0)
    with pytest.raises(HTTPException, match="part des utilisateurs"):
        _run(network, folder, "neighbour_offload")
    for share in (0.09, 0.61):
        with pytest.raises(HTTPException, match="10 à 60 %"):
            _run(network, folder, "neighbour_offload", share=share)
    with pytest.raises(HTTPException, match="trop faible"):
        _run(_as_5g(network), folder, "neighbour_offload", share=0.3)


def test_offload_needs_a_model_folder_that_holds_it(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    meta = json.loads((tmp_path / "model.json").read_text())
    del meta["opex"]["neighbour_offload"]
    (tmp_path / "model.json").write_text(json.dumps(meta))
    (tmp_path / "sectors_5g.csv").unlink()
    for net in (network, _as_5g(network)):
        for where in (folder, ""):
            with pytest.raises(HTTPException, match="pas installé"):
                _run(net, where, "neighbour_offload", share=0.3)


def test_downtilt_is_an_estimate_never_presented_as_validated(network, tmp_path) -> None:
    res = _run(network, _bundle(tmp_path, network[0]), "downtilt", tilt_delta_deg=4)
    assert res["validated"] is False and res["error_points"] is None
    assert [c["cell_key"] for c in res["cells"]] == [TARGET]
    assert (res["cells"][0]["prb_before"], res["cells"][0]["prb_after"]) == (90.0, 84.0)


def test_other_opex_actions_give_no_number(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    evidence = {a["action_id"]: a["evidence"] for a in _action_list(*network, TARGET)}
    for action in set(OPEX_ACTIONS) - {"interband_balancing", "neighbour_offload", "downtilt"}:
        assert evidence[action] == "none"
        with pytest.raises(HTTPException) as err:
            _run(network, folder, action)
        assert err.value.status_code == 422
    assert evidence["interband_balancing"] == "validated"
    assert evidence["neighbour_offload"] == "validated"
    assert evidence["downtilt"] == "estimate"
    assert evidence["add_band"] is None


def test_5g_and_a_missing_private_model_give_no_number(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    old = tmp_path / "old"
    old.mkdir()
    (old / "model.json").write_text(json.dumps({"period": "test", "actions": {}}))
    (old / "sectors.csv").write_text("cell_key,prb0\n")
    for action in ("interband_balancing", "downtilt"):
        for net, where in ((_as_5g(network), folder), (network, ""), (network, str(old))):
            with pytest.raises(HTTPException, match="Pas de prédiction"):
                _run(net, where, action, share=0.5)


def test_stored_simulations_of_opex_actions_are_not_returned() -> None:
    rec = {
        "family": "OPEX", "sim_target_days_after": 0, "advised_family": "CAPEX",
        "advised_days_after": 3, "rank": 1,
    }  # fmt: skip
    out = _supported(dict(rec))
    assert out["sim_target_days_after"] is None and out["advised_days_after"] == 3
    assert out["rank"] == 1
    out = _supported({**rec, "family": "CAPEX", "advised_family": "OPEX"})
    assert out["sim_target_days_after"] == 0 and out["advised_days_after"] is None


def test_an_unvalidated_action_says_so_even_without_a_model(network) -> None:
    with pytest.raises(HTTPException, match="pas validé"):
        _run(network, "", "tilt_power")
