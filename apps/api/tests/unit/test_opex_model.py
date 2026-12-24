import csv
import json
import sys
from dataclasses import replace

import lightgbm as lgb
import numpy as np
import pytest
from fastapi import HTTPException
from networks import _network, _site

from smart_capex_api.opex_model import (
    OPEX_ACTIONS,
    OpexModel,
    dataset_inputs,
    dataset_kpis,
    opex_model,
)
from smart_capex_api.v3_engine import CellDay
from smart_capex_api.v3_routes import (
    SimulationRequest,
    _action_list,
    _facing,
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


@pytest.fixture
def area(network):
    """The network with two more sites: the radio model needs three around the cell."""
    cells, days = network
    more = _site("C", 10.012, 35.994, 60.0) + _site("D", 9.988, 35.994, 60.0)
    return cells + more, days


def _bundle(
    folder,
    cells,
    target_prb=90.0,
    sister_prb=40.0,
    nr_prb=60.0,
    active_users=4.0,
    nr_band="n78",
):
    """A tiny model on made-up numbers: PRB changes by half of what users alone would give."""
    rng = np.random.default_rng(0)
    ratio, prb0 = rng.uniform(0.3, 2.5, 3000), rng.uniform(10, 99, 3000)
    p = np.clip(prb0 / 100, 0.001, 0.995)
    active = p / (1 - p) * ratio
    one = np.minimum(prb0 * ratio, 100) - prb0
    x = np.c_[one, np.log(ratio), prb0, 100 * active / (1 + active) - prb0]
    more = np.c_[x, rng.uniform(5, 10, 3000), rng.uniform(-2, 3, 3000)]
    params = {"verbose": -1, "num_threads": 1, "min_data_in_leaf": 20, "linear_tree": True}

    def save(name, inputs, y):
        lgb.train(params, lgb.Dataset(inputs, y), 100).save_model(str(folder / f"{name}.txt"))

    save("prb", x, 0.5 * one - x[:, 3])  # on top of the queue ("ps")
    save("throughput", more, -np.log(ratio))
    save("active", more, np.log(ratio))
    save("prb_5g", x, 0.8 * one)
    save("throughput_5g", more, -np.log(ratio))
    four = ["one", "rrc_d", "prb0", "ps"]
    six = [*four, "lt0", "la0"]
    opex = {
        "busy_hour_4g": {
            "prb_v2": {"features": four, "files": ["prb.txt"], "start": "ps"},
            "ln_throughput": {"features": six, "files": ["throughput.txt"]},
            "ln_active": {"features": six, "files": ["active.txt"]},
            "neighbour_offload": {"min_prb0": 20, "min_share": 0.1, "max_share": 0.7},
            "interband_balancing": {"min_prb0": 20, "max_loss": 0.7, "max_gain_factor": 2.0},
            "min_gain_factor_v2": 1.1,
            "errors_v2": {
                "offload": 1.0, "offload_over_80": 2.0, "giving": 3.0, "giving_over_80": 4.0,
                "receiving": 5.0, "throughput_percent": 11, "throughput_percent_over_80": 12,
                "active_percent": 13,
            },
            "range_9_in_10": {
                "prb_edges": [50, 80], "losing": [7, 8, 9], "gaining": [10, 11, None],
            },
            "below_80": {
                "target_prb": 80, "safer_kept_factor": 0.5, "min_prb0": 80,
                "min_share": 0.1, "max_share": 0.7, "share_step": 0.01,
            },
        },
        "busy_hour_5g": {
            "prb": {"features": four, "files": ["prb_5g.txt"]},
            "ln_throughput": {"features": six, "files": ["throughput_5g.txt"]},
            "neighbour_offload": {
                "bands": ["n78", "n1"], "bands_over_80": ["n78"], "min_prb0": 20, "max_prb0": 95,
                "min_users": 1, "min_share": 0.1, "max_share": 0.6, "max_share_over_80": 0.5,
                "test_error_points": 5.0, "test_error_points_over_80": 6.0,
                "test_cells_over_80": 77, "throughput_percent": 14,
                "throughput_percent_over_80": 15, "active_percent": 16,
                "range_9_in_10": {"prb_edges": [50], "losing": [5, 6]},
            },
        },
    }  # fmt: skip
    (folder / "model.json").write_text(json.dumps({"period": "test", "actions": {}, "opex": opex}))
    head = ["prb0", "usr0", "act0", "thr0"]
    own, bands = [["cell_key", *head]], [["cell_key", "sector_key", *head]]
    nr = [["cell_key", "band", *head]]
    for c in cells:
        wide = c.band == "L1800"
        kpi = [target_prb if wide else sister_prb, 60.0 if wide else 40.0, active_users, 1000.0]
        own.append([c.cell_key, *kpi])
        bands.append([c.cell_key, f"{c.site_id}-{c.sector}", *kpi])
        nr.append([c.cell_key, nr_band, nr_prb, *kpi[1:]])
    files = {
        "busy_cells_4g": own, "busy_bands_4g": bands, "busy_cells_5g": nr,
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
    return [replace(c, technology="5G", band="N3500") for c in cells], days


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
        meta["opex"]["busy_hour_4g"]["min_gain_factor_v2"] = least
        (tmp_path / "model.json").write_text(json.dumps(meta))
    model = OpexModel(tmp_path)
    model.inputs.bands_4g[TARGET]["usr0"] = (
        20.0  # the other band has 40: it grows by half of the share
    )
    few = model.predict(network[0], TARGET, "interband_balancing", 0.15)
    assert [c.cell_key for c in few.cells] == [TARGET]
    assert any("trop peu d’utilisateurs" in w for w in few.warnings)
    some = model.predict(network[0], TARGET, "interband_balancing", 0.3)
    assert len(some.cells) == (1 if in_folder else 2)
    assert _run(network, folder, "interband_balancing", share=0.4)["cells"][1:]


def test_an_effect_in_the_wrong_direction_gives_no_number(network, tmp_path, monkeypatch) -> None:
    folder = _bundle(tmp_path, network[0])
    monkeypatch.setattr(OpexModel, "_changes", lambda self, output, kpi, ratios: [-0.4])
    res = _run(network, folder, "interband_balancing", share=0.4)
    assert [c["cell_key"] for c in res["cells"]] == [TARGET]  # the other band cannot lose load
    assert any("trop faible pour être prédit" in w for w in res["warnings"])
    assert res["helper_error_points"] is None
    for change in (0.0, 0.4):
        monkeypatch.setattr(OpexModel, "_changes", lambda *_, change=change: [change])
        for net in (network, _as_5g(network)):
            with pytest.raises(HTTPException, match="dans le sens attendu"):
                _run(net, folder, "neighbour_offload", share=0.4)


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
            assert res["helper_error_points"] == (5.0 if action == "interband_balancing" else None)
            after, around = (res["cells"][0][k] for k in ("prb_after", "prb_after_range"))
            width = 9 if prb > 80 else 8
            assert around == pytest.approx((after - width, after + width))
        assert _run(network, str(folder), "neighbour_offload", share=0.3)[
            "throughput_error_percent"
        ] == (12 if prb > 80 else 11)


def test_the_range_stays_between_0_and_100(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0], target_prb=99.5)
    cell = _run(network, folder, "neighbour_offload", share=0.1)["cells"][0]
    assert cell["prb_after"] < 99.5 and cell["prb_after_range"][1] == 100.0


@pytest.mark.parametrize(
    ("prb", "needed", "safer"),
    [(90.0, 0.23, 0.61), (99.0, 0.39, 0.69), (80.0, None, None), (60.0, None, None)],
)
def test_the_share_needed_to_go_below_80(network, tmp_path, prb, needed, safer) -> None:
    folder = _bundle(tmp_path, network[0], target_prb=prb)
    actions = _action_list(*network, TARGET, [], model_dir=folder)
    found = {a["action_id"]: a["share_needed"] for a in actions}
    assert found["downtilt"] == found["neighbour_offload"]
    if needed is None:
        assert found["neighbour_offload"] is None
        return
    share = found["neighbour_offload"]
    assert share["needed"] == pytest.approx(needed, abs=0.04)
    assert share["safer"] == pytest.approx(1 - 0.5 * (1 - share["needed"]), abs=0.006)
    after = _run(network, folder, "neighbour_offload", share=share["needed"])["cells"][0]
    before = _run(network, folder, "neighbour_offload", share=share["needed"] - 0.01)["cells"][0]
    assert after["prb_after"] <= 80 <= before["prb_after"]


def test_no_share_is_offered_when_none_is_enough(network, tmp_path, monkeypatch) -> None:
    folder = _bundle(tmp_path, network[0])
    monkeypatch.setattr(OpexModel, "_changes", lambda *a: [-1.0] * len(a[-1]))
    found = {a["action_id"]: a for a in _action_list(*network, TARGET, [], model_dir=folder)}
    assert found["neighbour_offload"]["share_needed"] == {
        "needed": None, "safer": None, "most": 0.7, "sector_full": False,
    }  # fmt: skip
    # Only 40 users in the other band: they cannot double with more than 66 %.
    assert found["interband_balancing"]["share_needed"]["most"] == 0.66
    nr = _action_list(*_as_5g(network), TARGET, [], model_dir=folder)
    assert all(a["share_needed"] is None for a in nr)


def test_balancing_says_when_another_band_would_be_too_loaded(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0], sister_prb=75.0)
    res = _run(network, folder, "interband_balancing", share=0.3)
    assert res["cells"][1]["prb_after"] > 80
    assert any("ne suffit pas pour ce secteur" in w for w in res["warnings"])
    found = {a["action_id"]: a for a in _action_list(*network, TARGET, [], model_dir=folder)}
    assert found["interband_balancing"]["share_needed"]["sector_full"]


def test_a_band_without_users_in_the_folder_gets_no_number(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    path = tmp_path / "busy_bands_4g.csv"
    rows = list(csv.reader(path.open(newline="")))
    sister = _run(network, folder, "interband_balancing", share=0.3)["cells"][1]["cell_key"]

    def without_users(key):
        with path.open("w", newline="") as fh:
            csv.writer(fh).writerows([*r[:3], "", *r[4:]] if r[0] == key else r for r in rows)

    without_users(sister)
    with pytest.raises(HTTPException, match="aucune autre bande du secteur"):
        _run(network, folder, "interband_balancing", share=0.3)
    without_users(TARGET)
    with pytest.raises(HTTPException, match="n’a pas les KPI nécessaires"):
        _run(network, folder, "interband_balancing", share=0.3)


def test_offload_predicts_the_giving_cell_only(network, tmp_path) -> None:
    res = _run(network, _bundle(tmp_path, network[0]), "neighbour_offload", share=0.4)
    assert [(c["cell_key"], c["role"]) for c in res["cells"]] == [(TARGET, "target")]
    assert res["busy_hour"] and res["cells"][0]["prb_after"] == pytest.approx(72.0, abs=1.5)


def test_offload_in_5g_gives_load_throughput_and_active_users(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    res = _run(_as_5g(network), folder, "neighbour_offload", share=0.25)
    cell = res["cells"][0]
    assert cell["prb_after"] == pytest.approx(60 - 0.8 * 0.25 * 60, abs=1)
    assert cell["prb_after_range"] == pytest.approx((cell["prb_after"] - 6, cell["prb_after"] + 6))
    assert res["throughput_kbps"] == pytest.approx((1000, 1333), rel=0.05)
    assert res["active_users"] == (4.0, 3.0)
    assert (res["throughput_error_percent"], res["active_error_percent"]) == (14, 16)
    assert res["error_points"] == 5.0 and not res["warnings"] and res["busy_hour"]


def test_5g_limits_depend_on_band_and_load(network, tmp_path) -> None:
    nr = _as_5g(network)
    for name, kw, share, refused in (
        ("high", {"nr_prb": 90.0}, 0.5, None),
        ("high share", {"nr_prb": 90.0}, 0.55, "10 à 50 %"),
        ("high band", {"nr_prb": 90.0, "nr_band": "n1"}, 0.3, "comparable"),
        ("band", {"nr_band": "n1"}, 0.55, None),
        ("other band", {"nr_band": "n5"}, 0.3, "comparable"),
        ("too high", {"nr_prb": 96.0}, 0.3, "comparable"),
        ("light", {"nr_prb": 19.0}, 0.3, "trop faible"),
    ):
        folder = tmp_path / name
        folder.mkdir()
        _bundle(folder, network[0], **kw)
        if refused:
            with pytest.raises(HTTPException, match=refused):
                _run(nr, str(folder), "neighbour_offload", share=share)
            continue
        res = _run(nr, str(folder), "neighbour_offload", share=share)
        assert any("77 cellules" in w for w in res["warnings"]) == (name == "high")


def test_moves_that_the_real_cases_do_not_cover_are_refused(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0], target_prb=30.0)
    nr = _as_5g(network)
    for net, action, most in (
        (network, "neighbour_offload", 70), (network, "interband_balancing", 70),
        (nr, "neighbour_offload", 60),
    ):  # fmt: skip
        with pytest.raises(HTTPException, match="part des utilisateurs"):
            _run(net, folder, action)
        for share in (0.09, most / 100 + 0.01):
            with pytest.raises(HTTPException, match=f"10 à {most} %"):
                _run(net, folder, action, share=share)
    light = tmp_path / "light"
    light.mkdir()
    _bundle(light, network[0], target_prb=19.0)
    for action in ("neighbour_offload", "interband_balancing"):
        with pytest.raises(HTTPException, match="trop faible"):
            _run(network, str(light), action, share=0.3)


def test_a_folder_without_these_methods_leaves_the_formulas(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    meta = json.loads((tmp_path / "model.json").read_text())
    del meta["opex"]["busy_hour_5g"], meta["opex"]["busy_hour_4g"]["prb_v2"]
    (tmp_path / "model.json").write_text(json.dumps(meta))
    (tmp_path / "busy_cells_5g.csv").unlink()
    for net in (network, _as_5g(network)):
        for where in (folder, ""):
            found = _run(_load_of(net, TARGET, 60.0), where, "neighbour_offload", share=0.3)
            assert found["cells"][0]["prb_before"] == 60.0 and found["validated"] is False


def _range(res) -> tuple[float, float, float]:
    """Load before, then the lowest and highest load after."""
    assert res["validated"] is False and res["error_points"] is None and res["busy_hour"]
    assert res["cells"][0]["cell_key"] == TARGET
    assert all(c["role"] == "neighbour" for c in res["cells"][1:])
    assert res["cells"][0]["prb_after"] is None
    return res["cells"][0]["prb_before"], *res["cells"][0]["prb_after_range"]


def test_a_downtilt_is_a_range_from_the_radio_model(area, tmp_path) -> None:
    res = _run(area, "", "downtilt", tilt_delta_deg=2)
    before, low, high = _range(res)
    assert res["evidence"] == "physics"
    assert before == high == 92.0 and 60 < low < 92
    # More tilt, more relief. With the private folder only the KPIs change.
    assert _range(_run(area, "", "downtilt", tilt_delta_deg=4))[1] < low
    folder = _bundle(tmp_path, area[0])
    assert _range(_run(area, folder, "downtilt"))[0] == 90.0
    assert _run(area, "", "downtilt") == _run(area, "", "downtilt", tilt_delta_deg=2)
    for degrees in (0, -1):  # an uptilt is another action
        with pytest.raises(HTTPException, match="downtilt de plus de 0°"):
            _run(area, "", "downtilt", tilt_delta_deg=degrees)


def test_power_and_facing_uptilt_may_have_no_effect(area) -> None:
    before, low, high = _range(_run(area, "", "tilt_power", power_delta_db=-2))
    assert low < high == before == 92.0
    assert _range(_run(area, "", "tilt_power"))[1] < low  # automatic: 3 dB less
    up = _run(area, "", "tilt_power", power_delta_db=3)
    assert up["evidence"] == "physics" and _range(up)[1] == 92.0 < _range(up)[2]
    assert any("Plus de puissance attire" in w for w in up["warnings"])
    with pytest.raises(HTTPException, match="monter de 3.0 dB au plus"):
        _run(area, "", "tilt_power", power_delta_db=4)
    with pytest.raises(HTTPException, match="changement de puissance"):
        _run(area, "", "tilt_power", power_delta_db=0)

    cells = [replace(c, tilt_deg=8.0) if c.site_id == "B" else c for c in area[0]]
    before, low, high = _range(_run((cells, area[1]), "", "uptilt_facing", tilt_delta_deg=4))
    assert low < high == before
    # The engine may name the other band of the sector: the cell on the same band is used.
    model, kpis = OpexModel(None), dataset_inputs(cells, area[1], TARGET, False)
    for facing in ("B-S1-L1800", "B-S1-L800"):
        found = model.predict(cells, TARGET, "uptilt_facing", dataset=kpis, facing=facing)
        assert found.notes[0] == "uptilt de 2° de B-S1-L1800"


def test_5g_estimates_cover_both_load_formulas(area) -> None:
    nr = _as_5g(area)
    # The two carriers of a sector are on the same band here: they do not compete.
    tilt = _run(nr, "", "downtilt")
    assert (
        _range(tilt)[1] < 80
        and _range(tilt)[2] == 92.0
        and any("faisceau fixe" in w for w in tilt["warnings"])
    )
    with pytest.raises(HTTPException, match="aucune autre bande"):
        _run(_load_of(nr, SISTER, 30.0, users=None), "", "interband_balancing", share=0.4)
    res = _run(nr, "", "interband_balancing", share=0.4)
    # In proportion to users: 92 * 0.6. Loaded while one user is active: 1 - 0.08 ** 0.6.
    assert _range(res) == (92.0, 55.2, 78.0) and res["warnings"] == []


def test_the_radio_model_says_when_it_cannot_answer(network, area) -> None:
    with pytest.raises(HTTPException, match="trop peu de sites voisins"):
        _run(network, "", "downtilt")
    with pytest.raises(HTTPException, match="KPI nécessaires"):
        _run(_load_of(area, TARGET, None), "", "downtilt")
    with pytest.raises(HTTPException, match="trop faible"):
        _run(_load_of(area, TARGET, 9.0), "", "downtilt")
    weak = [replace(c, power_dbm=5.0) if c.cell_key == TARGET else c for c in area[0]]
    with pytest.raises(HTTPException, match="presque aucune zone"):
        _run((weak, area[1]), "", "downtilt")


def test_the_page_learns_the_shares_accepted(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])

    def ranges(net, where, **kw):
        found = _action_list(*net, TARGET, [], model_dir=where, **kw)
        return {a["action_id"]: a["share_range"] for a in found if a["share_range"]}

    assert ranges(network, folder) == {
        "neighbour_offload": (0.1, 0.7), "interband_balancing": (0.1, 0.7),
    }  # fmt: skip
    nr = _as_5g(network)
    assert ranges(nr, folder)["neighbour_offload"] == (0.1, 0.6)
    assert ranges(nr, folder, is_synthetic=True)["neighbour_offload"] == (0.1, 0.5)  # above 80 %
    formulas = {"neighbour_offload": (0.1, 0.7), "interband_balancing": (0.1, 0.7)}
    assert ranges(network, "") == formulas
    assert ranges(nr, "", is_synthetic=True) == formulas


def test_each_action_says_what_backs_it(network, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])

    def shown(net):
        actions = _action_list(*net, TARGET, [], model_dir=folder)
        return {a["action_id"]: a["evidence"] for a in actions if a["family"] == "OPEX"}

    physics = dict.fromkeys(OPEX_ACTIONS, "physics")
    assert shown(_as_5g(network)) == {**physics, "neighbour_offload": "validated"}
    assert shown(network) == {
        **physics, "neighbour_offload": "validated", "interband_balancing": "validated",
    }  # fmt: skip


def test_a_stored_action_comes_with_what_backs_it_and_its_setting() -> None:
    rec = {"action_id": "new_site", "sim_params": '{"distance_m": 900}'}
    assert _supported(dict(rec), "4G") == {
        "action_id": "new_site", "setting": {"distance_m": 900}, "evidence": "estimate",
    }  # fmt: skip
    # Real new sites were only a success for the radio model closer than 1.5 km.
    far = _supported({**rec, "sim_params": {"distance_m": 1600}}, "4G")
    assert far["evidence"] == "physics"
    # The engine's numbers come from the formulas, even for the actions tested with the trees.
    assert _supported({"action_id": "interband_balancing"}, "4G")["evidence"] == "estimate"
    assert "evidence" not in _supported({"action_id": None, "sim_params": None}, "4G")


def test_an_offload_shows_the_neighbours_that_take_the_users(area) -> None:
    res = _run(area, "", "neighbour_offload", share=0.2)
    target, *others = res["cells"]
    assert others and all(c["role"] == "neighbour" for c in others)
    assert all(c["prb_after"] is None and c["prb_after_range"][1] > c["prb_before"] for c in others)
    assert target["prb_after"] < target["prb_before"]
    # More users than the largest offset can move: said, and never hidden.
    much = _run(area, "", "neighbour_offload", share=0.7)
    assert any("6 dB de décalage" in w for w in much["warnings"])


def test_a_new_sector_or_site_relieves_the_cell(area) -> None:
    before, low, high = _range(_run(area, "", "add_sector"))
    assert low < before == high
    site = _run(area, "", "new_site")
    assert _range(site)[1] <= _range(site)[2] < 92.0 and site["evidence"] == "estimate"
    assert _run(area, "", "add_sector")["evidence"] == "physics"
    with pytest.raises(HTTPException, match="4G uniquement"):
        _run(_as_5g(area), "", "add_band")


def test_two_actions_together_relieve_more_than_each_one(area) -> None:
    also = {"action_id": "add_sector"}
    alone = _run(area, "", "add_sector")["cells"][0]["prb_after_range"]
    both = _synthetic(area, "", "neighbour_offload", share=0.2, also=also)
    before, low, high = _range(both)
    assert low < min(alone) and high < before
    assert both["also"] == "add_sector" and both["evidence"] == "physics"
    assert both["notes"][0].count(" ; ") == 1 and len(both["cells"]) > 1
    # Rebalancing sends its users to the other band, a tilt to the other sites.
    also = {"action_id": "downtilt", "tilt_delta_deg": 2}
    cells = _synthetic(area, "", "interband_balancing", share=0.2, also=also)["cells"]
    assert SISTER in [c["cell_key"] for c in cells] and len(cells) > 2
    with pytest.raises(HTTPException, match="4G uniquement"):
        _synthetic(_as_5g(area), "", "neighbour_offload", share=0.2, also={"action_id": "add_band"})


def test_the_cell_to_uptilt_is_the_one_of_the_engine() -> None:
    def option(action, setting, helpers=()):
        return {"action_id": action, "setting": setting, "helpers": list(helpers)}

    pair = option("neighbour_offload", {"also": {"action_id": "uptilt_facing", "facing": "P"}})
    alone = option("uptilt_facing", {"facing": "S"}, ["S"])
    assert _facing([pair, alone], True) == "P" and _facing([pair, alone], False) == "S"
    assert _facing([option("uptilt_facing", {}, ["OLD"])], False) == "OLD"
    assert _facing([option("downtilt", {})], False) is None


def test_the_formulas_send_no_users_to_a_congested_band(network) -> None:
    cells, days = network
    third = [replace(c, cell_key="A-S1-L2100", band="L2100") for c in cells if c.cell_key == SISTER]
    days = days + [
        replace(d, cell_key="A-S1-L2100", prb=95.0) for d in days if d.cell_key == SISTER
    ]
    res = _synthetic((cells + third, days), "", "interband_balancing", share=0.2)
    assert [c["cell_key"] for c in res["cells"]] == [TARGET, SISTER]
    assert not any("déjà au-dessus" in w for w in res["warnings"])


@pytest.fixture
def trees_only(network, tmp_path) -> str:
    """What a server with synthetic data holds: model.json and the trees, no KPI file."""
    folder = _bundle(tmp_path, network[0])
    for kpis in tmp_path.glob("*.csv"):
        kpis.unlink()
    return folder


def _synthetic(network, folder, action, **kw):
    cells, days = network
    body = SimulationRequest(action_id=action, **kw)
    return _run_simulation(cells, days, TARGET, body, folder, is_synthetic=True)


def _load_of(network, cell_key, prb, users=5.0):
    """The network with other KPIs for one cell."""
    cells, days = network
    return cells, [replace(d, prb=prb, users=users) if d.cell_key == cell_key else d for d in days]


def test_dataset_kpis_are_means_without_the_missing_values() -> None:
    days = [
        CellDay("a", "2026-12-01", 80.0, 1000.0, 4.0, None),
        CellDay("a", "2026-12-02", 90.0, None, None, None),
        CellDay("a", "2026-12-03", None, 3000.0, 8.0, None),
        CellDay("a", "2026-12-04", float("nan"), 2000.0, 6.0, None),
        CellDay("b", "2026-12-01", None, 1000.0, 4.0, None),
        CellDay("c", "2026-12-01", 50.0, None, None, None),
    ]
    kpis = dataset_kpis(days)
    assert kpis["a"] == {"prb0": 85.0, "act0": 6.0, "thr0": 2000.0, "usr0": 6.0}
    assert "b" not in kpis
    assert kpis["c"]["prb0"] == 50.0 and np.isnan(kpis["c"]["usr0"])


def test_a_synthetic_dataset_needs_no_kpi_file(network, trees_only) -> None:
    res = _synthetic(network, trees_only, "neighbour_offload", share=0.4)
    assert res["cells"][0]["prb_before"] == 92.0  # the dataset, not the 90 of the private files
    assert res["cells"][0]["prb_after"] == pytest.approx(92 - 0.5 * 0.4 * 92, abs=1.5)
    assert res["throughput_kbps"][0] == 1200 and res["active_users"][0] == 7.0
    assert res["busy_hour"] and res["validated"] and res["error_points"] == 2.0
    assert any("4 heures les plus chargées" in w for w in res["warnings"])
    res = _synthetic(network, trees_only, "interband_balancing", share=0.2)
    assert [(c["cell_key"], c["prb_before"]) for c in res["cells"]] == [
        (TARGET, 92.0), (SISTER, 30.0),
    ]  # fmt: skip
    # 1.4 active users join the 2 of the other band: 70 % more.
    assert res["cells"][1]["prb_after"] == pytest.approx(30 + 0.5 * 0.7 * 30, abs=1.5)
    assert "utilisateurs actifs" in res["notes"][1]


def test_every_result_on_a_synthetic_dataset_says_so(network, area, trees_only) -> None:
    results = [
        _synthetic(network, trees_only, "interband_balancing", share=0.2),
        _synthetic(network, trees_only, "neighbour_offload", share=0.2),
        _synthetic(area, trees_only, "downtilt"),
        _synthetic(_load_of(_as_5g(network), TARGET, 60.0), "", "neighbour_offload", share=0.2),
    ]
    for res in results:
        assert res["notes"][-1] == "KPI synthétiques, moyenne de 14 jours à l’heure de pointe"
        assert not any("KPI de départ" in n for n in res["notes"])


def test_the_kpis_of_a_real_dataset_only_come_from_the_folder(network, area, tmp_path) -> None:
    folder = _bundle(tmp_path, network[0])
    assert _run(network, folder, "neighbour_offload", share=0.4)["cells"][0]["prb_before"] == 90.0
    for kpis in tmp_path.glob("*.csv"):
        kpis.unlink()
    nr = _as_5g(network)
    for net, action in (
        (network, "neighbour_offload"), (network, "interband_balancing"),
        (area, "downtilt"), (nr, "neighbour_offload"),
    ):  # fmt: skip
        with pytest.raises(HTTPException, match="incomplet") as err:
            _run(net, folder, action, share=0.3)
        assert err.value.status_code == 422
        # A synthetic run before or after does not open the door.
        assert _synthetic(net, folder, action, share=0.2)["cells"]


def test_5g_offload_needs_no_folder_on_a_synthetic_dataset(network) -> None:
    nr = _load_of(_as_5g(network), TARGET, 60.0)
    res = _synthetic(nr, "", "neighbour_offload", share=0.25)
    assert [(c["prb_before"], c["prb_after"]) for c in res["cells"]] == [(60.0, 45.0)]
    # On a full cell the proportion promises too much: both formulas, as a range.
    full = _synthetic(_load_of(nr, TARGET, 90.0), "", "neighbour_offload", share=0.25)
    assert _range(full) == (90.0, 67.5, 82.2)
    assert res["error_points"] is None and res["validated"] is False and res["busy_hour"]
    assert res["throughput_kbps"] is None and res["active_users"] is None
    for share in (0.09, 0.71):
        with pytest.raises(HTTPException, match="acceptée ici va de 10 à 70 %"):
            _synthetic(nr, "", "neighbour_offload", share=share)
    with pytest.raises(HTTPException, match="trop faible"):
        _synthetic(_load_of(nr, TARGET, 9.0), "", "neighbour_offload", share=0.2)
    real = _run(nr, "", "neighbour_offload", share=0.25)
    assert real["cells"] == res["cells"] and real["validated"] is False


def test_4g_without_the_trees_uses_the_published_formulas(network) -> None:
    for run, source in ((_synthetic, "synthétiques"), (_run, "du réseau importé")):
        res = run(network, "", "neighbour_offload", share=0.4)
        # Loaded while one user is active: 1 - 0.08 ** 0.6.
        assert [(c["prb_before"], c["prb_after"]) for c in res["cells"]] == [(92.0, 78.0)]
        assert res["validated"] is False and res["error_points"] is None
        assert res["cells"][0]["prb_after_range"] is None
        assert res["throughput_kbps"] is None and res["active_users"] is None
        assert res["warnings"] == [] and res["busy_hour"]
        assert res["notes"][-1] == f"KPI {source}, moyenne de 14 jours à l’heure de pointe"
        res = run(network, "", "interband_balancing", share=0.2)
        # The other band has 1.7 times its users: 0.3 / 0.7 * 1.7 active users in the queue.
        assert [(c["prb_before"], c["prb_after"]) for c in res["cells"]] == [
            (92.0, 86.7), (30.0, 42.1),
        ]  # fmt: skip
        assert res["validated"] is False and res["helper_error_points"] is None
    for share in (0.09, 0.71):
        with pytest.raises(HTTPException, match="acceptée ici va de 10 à 70 %"):
            _run(network, "", "neighbour_offload", share=share)


def test_the_formulas_are_never_shown_as_validated(network, tmp_path) -> None:
    def shown(net, folder, synthetic=False):
        found = _action_list(*net, TARGET, [], model_dir=folder, is_synthetic=synthetic)
        return {a["action_id"]: a for a in found}

    nr = _load_of(_as_5g(network), TARGET, 60.0)
    for synthetic in (True, False):
        actions = shown(network, "", synthetic)
        assert actions["neighbour_offload"]["evidence"] == "estimate"
        assert actions["interband_balancing"]["evidence"] == "estimate"
        assert shown(nr, "", synthetic)["neighbour_offload"]["evidence"] == "estimate"
        # 1 - 0.08 ** kept is under 0.8 from 37 % of the users; no margin was measured.
        need = actions["neighbour_offload"]["share_needed"]
        assert (need["needed"], need["safer"], need["most"]) == (0.37, None, 0.7)
    folder = _bundle(tmp_path, network[0])
    assert shown(network, folder)["neighbour_offload"]["evidence"] == "validated"


def test_a_downtilt_shows_its_target_and_the_antenna(network, tmp_path) -> None:
    for folder in ("", _bundle(tmp_path, network[0])):
        actions = {a["action_id"]: a for a in _action_list(*network, TARGET, [], model_dir=folder)}
        tilt = actions["downtilt"]
        assert tilt["share_needed"] == actions["neighbour_offload"]["share_needed"]
        assert tilt["share_needed"]["needed"]
        cell = next(c for c in network[0] if c.cell_key == TARGET)
        assert tilt["antenna"] == {"height_m": cell.height_m, "tilt_deg": cell.tilt_deg}
        assert actions["tilt_power"]["antenna"] is None
        assert actions["tilt_power"]["share_needed"] is None


def test_the_5g_test_error_is_shown_with_the_load_it_was_measured_on(network, trees_only) -> None:
    res = _synthetic(_as_5g(network), trees_only, "neighbour_offload", share=0.25)
    assert res["error_points"] == 6.0 and res["validated"]
    assert any("4 heures les plus chargées" in w for w in res["warnings"])
    with pytest.raises(HTTPException, match="testée que pour 10 à 50 %"):
        _synthetic(_as_5g(network), trees_only, "neighbour_offload", share=0.6)


def test_synthetic_cells_and_bands_without_kpis(network, trees_only) -> None:
    for net, folder in ((network, trees_only), (_as_5g(network), "")):
        with pytest.raises(HTTPException, match="KPI nécessaires"):
            _synthetic(_load_of(net, TARGET, None), folder, "neighbour_offload", share=0.2)
    with pytest.raises(HTTPException, match="KPI nécessaires"):
        _synthetic(_load_of(network, TARGET, None), trees_only, "downtilt")
    # Without users a cell can still lose a share of them, but has no weight in its sector.
    no_users = _load_of(network, TARGET, 92.0, users=None)
    res = _synthetic(no_users, trees_only, "neighbour_offload", share=0.2)
    assert res["cells"] and res["throughput_kbps"] is None
    with pytest.raises(HTTPException, match="cette cellule n’a pas les KPI"):
        _synthetic(no_users, trees_only, "interband_balancing", share=0.2)
    with pytest.raises(HTTPException, match="aucune autre bande"):
        _synthetic(
            _load_of(network, SISTER, 30.0, users=None),
            trees_only,
            "interband_balancing",
            share=0.2,
        )
    third = next(c for c in network[0] if c.cell_key == SISTER)
    more = [*network[0], replace(third, cell_key="A-S1-L2100", band="L2100")]
    res = _synthetic((more, network[1]), trees_only, "interband_balancing", share=0.2)
    assert len(res["cells"]) == 2
    assert (
        "1 bande(s) du secteur sans KPI : aucun utilisateur ne leur est attribué."
        in (res["warnings"])
    )


@pytest.mark.parametrize("damage", ["", "not a model", "half", "missing", "other features"])
def test_damaged_trees_stop_the_4g_methods_only(
    network, area, trees_only, tmp_path, damage
) -> None:
    trees = tmp_path / "prb.txt"
    whole = trees.read_text()
    if damage == "missing":
        trees.unlink()
    elif damage == "other features":
        trees.write_text((tmp_path / "active.txt").read_text())
    else:
        trees.write_text(whole[: len(whole) // 2] if damage == "half" else damage)
    for action in ("neighbour_offload", "interband_balancing"):
        with pytest.raises(HTTPException, match="Pas de prédiction : .* endommagé"):
            _synthetic(network, trees_only, action, share=0.2)
    assert _synthetic(area, trees_only, "downtilt")["cells"]
    assert _synthetic(_as_5g(network), trees_only, "neighbour_offload", share=0.2)["validated"]
    trees.write_text(whole)  # repaired: read again without a restart
    assert _synthetic(network, trees_only, "neighbour_offload", share=0.2)["cells"]


@pytest.mark.parametrize(
    "text", ["", "{", "[]", "null", '{"opex": 3}', '{"opex": {"downtilt": 1, "busy_hour_4g": 1}}']
)
def test_a_damaged_model_file_is_no_prediction(network, area, tmp_path, text) -> None:
    (tmp_path / "model.json").write_text(text)
    # The last text has a damaged 4G entry and none for 5G, where the formulas take over.
    for net in (area,) if "downtilt" in text else (area, _as_5g(area)):
        for action in ("neighbour_offload", "downtilt"):
            with pytest.raises(HTTPException, match="endommagé") as err:
                _run(net, str(tmp_path), action, share=0.2)
            assert err.value.status_code == 422
    # On its own KPIs a downtilt needs no file at all.
    assert _synthetic(area, str(tmp_path), "downtilt")["cells"]
    nr = _load_of(_as_5g(network), TARGET, 60.0)
    nr = _synthetic(nr, str(tmp_path), "neighbour_offload", share=0.2)
    assert nr["error_points"] is None


def test_the_trees_are_loaded_once(trees_only) -> None:
    assert opex_model(trees_only, synthetic=True) is opex_model(trees_only, synthetic=True)


def test_capex_actions_use_the_formulas_without_their_own_cells_file(
    area, trees_only, tmp_path
) -> None:
    res = _synthetic(area, trees_only, "new_site")
    assert res["evidence"] == "estimate" and res["validated"] is False
    (tmp_path / "cells.csv").write_text("cell_key,prb0\n")
    (tmp_path / "model.json").write_text("{")
    assert _synthetic(area, trees_only, "new_site")["cells"] == res["cells"]
