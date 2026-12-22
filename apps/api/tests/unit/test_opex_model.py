import csv
import json
import sys
from dataclasses import replace

import lightgbm as lgb
import numpy as np
import pytest
from fastapi import HTTPException
from test_v3_sim import _network

from smart_capex_api.opex_model import OPEX_ACTIONS, OpexModel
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


def _bundle(folder, cells, target_prb=90.0, sister_prb=40.0, nr_prb=60.0, active_users=4.0):
    """A tiny model on made-up numbers: PRB changes by half of what users alone would give."""
    rng = np.random.default_rng(0)
    ratio, prb0 = rng.uniform(0.3, 2.5, 3000), rng.uniform(10, 99, 3000)
    p = np.clip(prb0 / 100, 0.001, 0.995)
    active = p / (1 - p) * ratio
    one = np.minimum(prb0 * ratio, 100) - prb0
    x = np.c_[one, np.log(ratio), prb0, 100 * active / (1 + active) - prb0]
    more = np.c_[x, rng.uniform(5, 10, 3000), rng.uniform(-2, 3, 3000)]
    params = {"verbose": -1, "num_threads": 1, "min_data_in_leaf": 20, "linear_tree": True}
    lgb.train(params, lgb.Dataset(x, 0.5 * one), 100).save_model(str(folder / "prb.txt"))
    for name, slope in (("throughput", -1.0), ("active", 1.0)):
        y = slope * np.log(ratio)
        lgb.train(params, lgb.Dataset(more, y), 100).save_model(str(folder / f"{name}.txt"))
    four = ["one", "rrc_d", "prb0", "ps"]
    six = [*four, "lt0", "la0"]
    opex = {
        "busy_hour_4g": {
            "prb": {"features": four, "files": ["prb.txt"]},
            "ln_throughput": {"features": six, "files": ["throughput.txt"]},
            "ln_active": {"features": six, "files": ["active.txt"]},
            "neighbour_offload": {
                "min_prb0": 20, "min_share": 0.1, "max_share": 0.7,
                "test_error_points": 1.0, "test_error_points_over_80": 2.0,
            },
            "interband_balancing": {
                "min_prb0": 20, "max_loss": 0.7, "max_gain_factor": 2.0,
                "test_error_points_giving": 3.0, "test_error_points_giving_over_80": 4.0,
            },
        },
        "downtilt": {"points_per_degree": 1.5},
        "neighbour_offload": {"5G": {"test_error_points": 5.0, "max_share": 0.5}},
    }  # fmt: skip
    (folder / "model.json").write_text(json.dumps({"period": "test", "actions": {}, "opex": opex}))
    head = ["prb0", "usr0", "act0", "thr0"]
    own, bands = [["cell_key", *head]], [["cell_key", "sector_key", *head]]
    month, nr = [["cell_key", "prb0"]], [["cell_key", "prb0"]]
    for c in cells:
        wide = c.band == "L1800"
        kpi = [target_prb if wide else sister_prb, 60.0 if wide else 40.0, active_users, 1000.0]
        own.append([c.cell_key, *kpi])
        bands.append([c.cell_key, f"{c.site_id}-{c.sector}", *kpi])
        month.append([c.cell_key, 70.0])
        nr.append([c.cell_key, nr_prb])
    files = {
        "busy_cells_4g": own, "busy_bands_4g": bands, "sectors": month, "sectors_5g": nr,
    }  # fmt: skip
    for name, rows in files.items():
        with (folder / f"{name}.csv").open("w", newline="") as fh:
            csv.writer(fh).writerows(rows)
    return str(folder)


def _run(network, folder, action, **kw):
    cells, days = network
    return _run_simulation(cells, days, TARGET, SimulationRequest(action_id=action, **kw), folder)


def _as_5g(network):
    cells, days = network
    return [replace(c, technology="5G") for c in cells], days


def test_balancing_moves_users_to_the_other_bands_of_the_sector(network, tmp_path) -> None:
    res = _run(network, _bundle(tmp_path, network[0]), "interband_balancing", share=0.4)
    assert res["validated"] and res["busy_hour"]
    assert [(c["cell_key"], c["role"]) for c in res["cells"]] == [
        (TARGET, "target"), (SISTER, "helper"),
    ]  # fmt: skip
    assert res["cells"][0]["prb_after"] == pytest.approx(72.0, abs=1.5)  # 90 - 0.5 * 36
    # 24 users join the 40 of the other band: 60 % more users, 12 points here.
    assert res["cells"][1]["prb_after"] == pytest.approx(52.0, abs=1.5)
    assert "ensemble" not in res and "target_congested_after" not in res


@pytest.mark.parametrize(
    ("sister_prb", "share", "reason"),
    [(85.0, 0.4, "déjà au-dessus de 80 %"), (10.0, 0.4, "comparable")],
)
def test_balancing_gives_no_number_for_a_full_or_untested_band(
    network, tmp_path, sister_prb, share, reason
) -> None:
    folder = _bundle(tmp_path, network[0], sister_prb=sister_prb)
    res = _run(network, folder, "interband_balancing", share=share)
    assert [c["cell_key"] for c in res["cells"]] == [TARGET]
    assert any(reason in w for w in res["warnings"])


@pytest.mark.parametrize("in_folder", [True, False])
def test_a_band_that_gains_too_few_users_gets_no_number(network, tmp_path, in_folder) -> None:
    folder = _bundle(tmp_path, network[0])
    least = 1.3 if in_folder else 1.1
    if in_folder:
        meta = json.loads((tmp_path / "model.json").read_text())
        meta["opex"]["busy_hour_4g"]["interband_balancing"]["min_gain_factor"] = least
        (tmp_path / "model.json").write_text(json.dumps(meta))
    model = OpexModel(tmp_path)
    model._busy_bands[TARGET]["usr0"] = 20.0  # the other band has 40: it grows by half of the share
    few = model.predict(network[0], TARGET, "interband_balancing", 0.15)
    assert [c.cell_key for c in few.cells] == [TARGET]
    assert any("trop peu d’utilisateurs" in w for w in few.warnings)
    some = model.predict(network[0], TARGET, "interband_balancing", 0.3)
    assert len(some.cells) == (1 if in_folder else 2)
    assert _run(network, folder, "interband_balancing", share=0.4)["cells"][1:]


def test_a_receiving_band_never_shows_less_load(network, tmp_path, monkeypatch) -> None:
    folder = _bundle(tmp_path, network[0])
    monkeypatch.setattr(OpexModel, "_busy_change", lambda self, output, kpi, ratio: -0.4)
    res = _run(network, folder, "interband_balancing", share=0.4)
    assert [c["cell_key"] for c in res["cells"]] == [TARGET]
    assert any("trop faible pour être prédit" in w for w in res["warnings"])


def test_balancing_refuses_to_flood_the_other_bands(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    with pytest.raises(HTTPException, match="trop d’utilisateurs"):
        _run(network, folder, "interband_balancing", share=0.7)  # 42 users join 40


def test_throughput_and_active_users_are_given_for_offload_only(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    res = _run(network, folder, "neighbour_offload", share=0.5)
    assert res["throughput_kbps"] == pytest.approx((1000, 2000), rel=0.05)
    assert res["active_users"] == pytest.approx((4.0, 2.0), rel=0.05)
    res = _run(network, folder, "interband_balancing", share=0.5)
    assert res["throughput_kbps"] is None and res["active_users"] is None
    idle = tmp_path / "idle"
    idle.mkdir()
    folder = _bundle(idle, network[0], active_users=0.05)
    res = _run(network, folder, "neighbour_offload", share=0.5)
    assert res["cells"] and res["throughput_kbps"] is None


def test_the_error_shown_is_the_one_measured_for_that_action_and_load(network, tmp_path) -> None:
    for prb, errors in ((90.0, (2.0, 4.0)), (60.0, (1.0, 3.0))):
        folder = tmp_path / str(prb)
        folder.mkdir()
        _bundle(folder, network[0], target_prb=prb)
        for action, error in zip(("neighbour_offload", "interband_balancing"), errors, strict=True):
            res = _run(network, str(folder), action, share=0.3)
            assert res["error_points"] == error
            assert bool(res["warnings"]) == (prb > 80)


def test_offload_predicts_the_giving_cell_only(network, tmp_path) -> None:
    res = _run(network, _bundle(tmp_path, network[0]), "neighbour_offload", share=0.4)
    assert [(c["cell_key"], c["role"]) for c in res["cells"]] == [(TARGET, "target")]
    assert res["busy_hour"] and res["cells"][0]["prb_after"] == pytest.approx(72.0, abs=1.5)


def test_offload_in_5g_moves_average_load_in_proportion_to_users(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    res = _run(_as_5g(network), folder, "neighbour_offload", share=0.25)
    assert res["cells"] == [
        {"cell_key": TARGET, "role": "target", "prb_before": 60.0, "prb_after": 45.0}
    ]
    assert res["error_points"] == 5.0 and not res["warnings"] and not res["busy_hour"]


def test_moves_that_the_real_cases_do_not_cover_are_refused(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0], target_prb=19.0, nr_prb=9.0)
    nr = _as_5g(network)
    for net, action, most in (
        (network, "neighbour_offload", 70), (network, "interband_balancing", 70),
        (nr, "neighbour_offload", 50),
    ):  # fmt: skip
        with pytest.raises(HTTPException, match="part des utilisateurs"):
            _run(net, folder, action)
        for share in (0.09, most / 100 + 0.01):
            with pytest.raises(HTTPException, match=f"10 à {most} %"):
                _run(net, folder, action, share=share)
        with pytest.raises(HTTPException, match="trop faible"):
            _run(net, folder, action, share=0.3)


def test_a_folder_without_these_methods_gives_no_number(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    meta = json.loads((tmp_path / "model.json").read_text())
    del meta["opex"]["neighbour_offload"], meta["opex"]["busy_hour_4g"]
    (tmp_path / "model.json").write_text(json.dumps(meta))
    (tmp_path / "sectors_5g.csv").unlink()
    (tmp_path / "busy_cells_4g.csv").unlink()
    for net in (network, _as_5g(network)):
        for where in (folder, ""):
            with pytest.raises(HTTPException, match="pas installé"):
                _run(net, where, "neighbour_offload", share=0.3)
    assert _run(network, folder, "downtilt", tilt_delta_deg=2)["cells"]


def test_downtilt_is_an_estimate_never_presented_as_validated(network, tmp_path) -> None:
    res = _run(network, _bundle(tmp_path, network[0]), "downtilt", tilt_delta_deg=4)
    assert res["validated"] is False and res["error_points"] is None
    assert [c["cell_key"] for c in res["cells"]] == [TARGET]
    assert (res["cells"][0]["prb_before"], res["cells"][0]["prb_after"]) == (70.0, 64.0)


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
