from dataclasses import replace

import numpy as np
import pytest
from fastapi import HTTPException
from networks import _network, _site

from netvision import simulator, trees
from netvision.engine import CellDay
from netvision.prediction import PredictionUnavailable
from netvision.routes import SimulationRequest, _action_list, _facing, _simulate, _supported
from netvision.simulator import Simulator, Step, cell_kpis

TARGET = "A-S1-L1800"
SISTER = "A-S1-L800"


@pytest.fixture
def network():
    return _network()


@pytest.fixture
def area(network):
    """The network with two more sites: the radio model needs three around the cell."""
    cells, days = network
    more = _site("C", 10.012, 35.994, 60.0) + _site("D", 9.988, 35.994, 60.0)
    return cells + more, days


def _run(network, action, synthetic=False, **setting):
    return _simulate(
        Simulator(*network, TARGET, synthetic), SimulationRequest(action_id=action, **setting)
    )


def _actions(network):
    return {a["action_id"]: a for a in _action_list(Simulator(*network, TARGET), [])}


def _as_5g(network):
    cells, days = network
    return [replace(c, technology="5G", band="N3500") for c in cells], days


def _load_of(network, cell_key, prb, users=5.0):
    """The network with other KPIs for one cell."""
    cells, days = network
    return cells, [replace(d, prb=prb, users=users) if d.cell_key == cell_key else d for d in days]


def _range(res) -> tuple[float, float, float]:
    """Load before, then the lowest and highest load after."""
    target, *others = res["cells"]
    assert target["cell_key"] == TARGET and target["prb_after"] is None
    assert all(c["role"] == "neighbour" for c in others)
    return target["prb_before"], *target["prb_after_range"]


# --- The trained models --------------------------------------------------------


def test_trees_are_walked_like_lightgbm() -> None:
    split = {
        "feature": [0, 1], "threshold": [1.0, 5.0], "left": [-1, -2], "right": [1, -3],
        "leaf": [[1.0, 0.0, 0.0], [2.0, 1.0, 0.0], [3.0, 0.0, 0.1]],
    }  # fmt: skip
    alone = {"feature": [], "threshold": [], "left": [], "right": [], "leaf": [[0.5, 0.0, 0.0]]}
    model = trees.Trees(["a", "b"], [split, alone])
    rows = np.array([[1.0, 9.0], [4.0, 5.0], [4.0, 10.0]])
    assert model.predict(rows).tolist() == [1.5, 6.5, 4.5]


@pytest.mark.parametrize("output", ["prb_4g", "prb_5g"])
def test_more_users_never_means_much_less_load(output) -> None:
    ratios = [0.3, 0.5, 0.7, 0.9, 1.2, 1.5, 2.0] if output == "prb_4g" else [0.5, 0.7, 0.9]
    for prb in range(20, 100, 10):
        after = [prb + c for c in trees.change(output, prb, ratios)]
        assert all(b > a - 3 for a, b in zip(after, after[1:], strict=False)), (prb, after)
        assert after[0] < prb and -5 < min(after) and max(after) < 110


# --- Offload and balancing -----------------------------------------------------


@pytest.mark.parametrize("nr", [False, True])
def test_offload_gives_load_throughput_and_active_users(network, nr) -> None:
    res = _run(_as_5g(network) if nr else network, "neighbour_offload", share=0.4)
    (cell,) = res["cells"]
    assert (cell["cell_key"], cell["role"], cell["prb_before"]) == (TARGET, "target", 92.0)
    assert 40 < cell["prb_after"] < 90
    assert res["throughput_kbps"][0] == 1200 < res["throughput_kbps"][1]
    assert res["active_users"][0] == 7.0 > res["active_users"][1]
    assert res["evidence"] == "estimate" and res["notes"][-1].startswith("KPI du réseau importé")
    more = _run(_as_5g(network) if nr else network, "neighbour_offload", share=0.5)
    assert more["cells"][0]["prb_after"] < cell["prb_after"]


def test_no_throughput_without_active_users(network) -> None:
    for users in (0.04, None):
        res = _run(_load_of(network, TARGET, 92.0, users), "neighbour_offload", share=0.2)
        assert res["cells"] and res["throughput_kbps"] is None and res["active_users"] is None


def test_balancing_moves_users_to_the_other_bands_of_the_sector(network) -> None:
    res = _run(network, "interband_balancing", share=0.2, synthetic=True)
    target, sister = res["cells"]
    assert (target["cell_key"], target["role"]) == (TARGET, "target")
    assert (sister["cell_key"], sister["role"]) == (SISTER, "helper")
    # 1.4 active users join the 2 of the other band: 70 % more.
    assert target["prb_after"] < 92 and 30 < sister["prb_after"] < 60
    assert res["throughput_kbps"] is None and res["evidence"] == "estimate"
    assert res["notes"][-1] == "KPI synthétiques, moyenne de 14 jours à l’heure de pointe"


def test_balancing_refuses_to_flood_the_other_bands(network) -> None:
    with pytest.raises(HTTPException, match="trop d’utilisateurs"):
        _run(network, "interband_balancing", share=0.4)  # 2.8 users join 2


def test_balancing_says_when_another_band_is_or_would_be_full(network) -> None:
    full = _run(_load_of(network, SISTER, 85.0), "interband_balancing", share=0.3)
    assert [c["cell_key"] for c in full["cells"]] == [TARGET]
    assert any("déjà au-dessus de 80 %" in w for w in full["warnings"])
    near = _run(_load_of(network, SISTER, 78.0), "interband_balancing", share=0.4)
    assert near["cells"][1]["prb_after"] > 80
    for res in (full, near):
        assert any("ne suffit pas pour ce secteur" in w for w in res["warnings"])


def test_balancing_sends_no_users_to_a_congested_band(network) -> None:
    cells, days = network
    third = [replace(c, cell_key="A-S1-L2100", band="L2100") for c in cells if c.cell_key == SISTER]
    busy = [replace(d, cell_key="A-S1-L2100", prb=95.0) for d in days if d.cell_key == SISTER]
    res = _run((cells + third, days + busy), "interband_balancing", share=0.2)
    assert [c["cell_key"] for c in res["cells"]] == [TARGET, SISTER]
    # The same band without any measure is named, not guessed.
    res = _run((cells + third, days), "interband_balancing", share=0.2)
    assert any("1 bande(s) du secteur sans KPI" in w for w in res["warnings"])


def test_an_effect_in_the_wrong_direction_gives_no_number(network, monkeypatch) -> None:
    monkeypatch.setattr(simulator, "trained_change", lambda *a: [-0.4])
    res = _run(network, "interband_balancing", share=0.2)
    assert [c["cell_key"] for c in res["cells"]] == [TARGET]  # the other band cannot lose load
    assert any("trop faible pour être prédit" in w for w in res["warnings"])
    monkeypatch.setattr(simulator, "trained_change", lambda *a: [0.4])
    for net in (network, _as_5g(network)):
        with pytest.raises(HTTPException, match="dans le sens attendu"):
            _run(net, "neighbour_offload", share=0.4)


def test_balancing_in_5g_covers_both_load_formulas(network) -> None:
    res = _run(_as_5g(network), "interband_balancing", share=0.4)
    # In proportion to users: 92 * 0.6. Loaded while one user is active: 1 - 0.08 ** 0.6.
    assert _range(res) == (92.0, 55.2, 78.0) and res["evidence"] == "physics"
    assert [c["cell_key"] for c in res["cells"]] == [TARGET, SISTER]


def test_an_offload_shows_the_neighbours_that_take_the_users(area) -> None:
    res = _run(area, "neighbour_offload", share=0.2)
    target, *others = res["cells"]
    assert others and all(c["role"] == "neighbour" for c in others)
    assert all(c["prb_after"] is None and c["prb_after_range"][1] > c["prb_before"] for c in others)
    # More users than the largest offset can move: said, and never hidden.
    much = _run(area, "neighbour_offload", share=0.7)
    assert any("6 dB de décalage" in w for w in much["warnings"])


def test_shares_outside_the_limits_are_refused(network) -> None:
    nr = _as_5g(network)
    for net, action, most in (
        (network, "neighbour_offload", 70), (network, "interband_balancing", 70),
        (nr, "neighbour_offload", 50), (nr, "interband_balancing", 70),
        (_load_of(nr, TARGET, 60.0), "neighbour_offload", 70),
    ):  # fmt: skip
        assert _actions(net)[action]["share_range"] == (0.1, most / 100)
        with pytest.raises(HTTPException, match="part des utilisateurs"):
            _run(net, action)
        for share in (0.09, most / 100 + 0.01):
            with pytest.raises(HTTPException, match=f"10 à {most} %") as err:
                _run(net, action, share=share)
            assert err.value.status_code == 422
    assert _actions(network)["downtilt"]["share_range"] is None


def test_the_share_needed_to_go_below_80(network) -> None:
    found = _actions(network)
    need = found["neighbour_offload"]["share_needed"]
    assert found["downtilt"]["share_needed"] == need and need["most"] == 0.7
    after = _run(network, "neighbour_offload", share=need["needed"])["cells"][0]["prb_after"]
    less = _run(network, "neighbour_offload", share=need["needed"] - 0.01)["cells"][0]["prb_after"]
    assert after <= 80 <= less
    # 7 users here and 2 in the other band: they cannot double with more than 28 %.
    assert found["interband_balancing"]["share_needed"]["most"] == 0.28
    for net in (_as_5g(network), _load_of(network, TARGET, 80.0)):
        assert all(a["share_needed"] is None for a in _actions(net).values())


def test_no_share_is_offered_when_none_is_enough(network, monkeypatch) -> None:
    monkeypatch.setattr(simulator, "trained_change", lambda out, prb, ratios: [-1.0] * len(ratios))
    need = _actions(network)["neighbour_offload"]["share_needed"]
    assert need == {"needed": None, "most": 0.7, "sector_full": False}


# --- The radio model -----------------------------------------------------------


def test_a_downtilt_is_a_range_from_the_radio_model(area) -> None:
    res = _run(area, "downtilt", tilt_delta_deg=2)
    before, low, high = _range(res)
    assert res["evidence"] == "physics"
    assert before == high == 92.0 and 60 < low < 92
    assert _range(_run(area, "downtilt", tilt_delta_deg=4))[1] < low
    assert _run(area, "downtilt") == res
    for degrees in (0, -1):  # an uptilt is another action
        with pytest.raises(HTTPException, match="downtilt de plus de 0°"):
            _run(area, "downtilt", tilt_delta_deg=degrees)
    nr = _run(_as_5g(area), "downtilt")
    assert _range(nr)[1] < 80 and any("faisceau fixe" in w for w in nr["warnings"])


def test_power_and_facing_uptilt_may_have_no_effect(area) -> None:
    before, low, high = _range(_run(area, "tilt_power", power_delta_db=-2))
    assert low < high == before == 92.0
    assert _range(_run(area, "tilt_power"))[1] < low  # automatic: 3 dB less
    up = _run(area, "tilt_power", power_delta_db=3)
    assert _range(up)[1] == 92.0 < _range(up)[2]
    assert any("Plus de puissance attire" in w for w in up["warnings"])
    with pytest.raises(HTTPException, match="monter de 3.0 dB au plus"):
        _run(area, "tilt_power", power_delta_db=4)
    with pytest.raises(HTTPException, match="changement de puissance"):
        _run(area, "tilt_power", power_delta_db=0)

    cells = [replace(c, tilt_deg=8.0) if c.site_id == "B" else c for c in area[0]]
    before, low, high = _range(_run((cells, area[1]), "uptilt_facing", tilt_delta_deg=4))
    assert low < high == before
    # The engine may name the other band of the sector: the cell on the same band is used.
    for facing in ("B-S1-L1800", "B-S1-L800"):
        found = Simulator(cells, area[1], TARGET).predict([Step("uptilt_facing", facing=facing)])
        assert found.notes[0] == "uptilt de 2° de B-S1-L1800"


def test_the_simulator_says_when_it_cannot_answer(network, area) -> None:
    with pytest.raises(HTTPException, match="trop peu de sites voisins"):
        _run(network, "downtilt")
    weak = [replace(c, power_dbm=5.0) if c.cell_key == TARGET else c for c in area[0]]
    with pytest.raises(HTTPException, match="presque aucune zone"):
        _run((weak, area[1]), "downtilt")
    for net in (area, _as_5g(area)):
        for action in ("neighbour_offload", "interband_balancing", "downtilt"):
            with pytest.raises(HTTPException, match="KPI nécessaires"):
                _run(_load_of(net, TARGET, None), action, share=0.2)
            with pytest.raises(HTTPException, match="trop faible"):
                _run(_load_of(net, TARGET, 9.0), action, share=0.2)
        with pytest.raises(HTTPException, match="cette cellule n’a pas les KPI"):
            _run(_load_of(net, TARGET, 92.0, users=None), "interband_balancing", share=0.2)
        with pytest.raises(HTTPException, match="aucune autre bande"):
            _run(_load_of(net, SISTER, 30.0, users=None), "interband_balancing", share=0.2)


def test_new_equipment_relieves_the_cell(area) -> None:
    before, low, high = _range(_run(area, "add_sector"))
    assert low < before == high
    site, band = _run(area, "new_site"), _run(area, "add_band")
    assert _range(site)[1] <= _range(site)[2] < 92.0 and site["evidence"] == "estimate"
    assert "L2100" in band["notes"][0] and band["evidence"] == "estimate"
    with pytest.raises(HTTPException, match="4G uniquement"):
        _run(_as_5g(area), "add_band")


def test_two_actions_together_relieve_more_than_each_one(area) -> None:
    also = {"action_id": "add_sector"}
    alone = _run(area, "add_sector")["cells"][0]["prb_after_range"]
    both = _run(area, "neighbour_offload", share=0.2, also=also)
    before, low, high = _range(both)
    assert low < min(alone) and high < before
    assert both["also"] == "add_sector" and both["evidence"] == "physics"
    assert both["notes"][0].count(" ; ") == 1 and len(both["cells"]) > 1
    # Balancing sends its users to the other band, a tilt to the other sites.
    also = {"action_id": "downtilt", "tilt_delta_deg": 2}
    cells = _run(area, "interband_balancing", share=0.2, also=also)["cells"]
    assert SISTER in [c["cell_key"] for c in cells] and len(cells) > 2
    with pytest.raises(HTTPException, match="4G uniquement"):
        _run(_as_5g(area), "neighbour_offload", share=0.2, also={"action_id": "add_band"})


# --- What the page reads -------------------------------------------------------


def test_kpis_are_means_without_the_missing_values() -> None:
    days = [
        CellDay("a", "2026-12-01", 80.0, 1000.0, 4.0, None),
        CellDay("a", "2026-12-02", 90.0, None, None, None),
        CellDay("a", "2026-12-03", None, 3000.0, 8.0, None),
        CellDay("a", "2026-12-04", float("nan"), 2000.0, 6.0, None),
        CellDay("b", "2026-12-01", None, 1000.0, 4.0, None),
        CellDay("c", "2026-12-01", 50.0, None, None, None),
    ]
    kpis = cell_kpis(days)
    assert (kpis["a"].prb, kpis["a"].users, kpis["a"].throughput) == (85.0, 6.0, 2000.0)
    assert "b" not in kpis and np.isnan(kpis["c"].users)


def test_each_action_says_what_it_rests_on(network) -> None:
    def estimates(net):
        return {k for k, a in _actions(net).items() if a["evidence"] == "estimate"}

    assert estimates(network) == {
        "neighbour_offload", "interband_balancing", "add_band", "new_site",
    }  # fmt: skip
    assert estimates(_as_5g(network)) == {"neighbour_offload"}
    assert _actions(network)["downtilt"]["antenna"] == {"height_m": 30.0, "tilt_deg": 4.0}


def test_a_stored_action_comes_with_its_setting() -> None:
    rec = {"action_id": "new_site", "setting": '{"distance_m": 900}'}
    assert _supported(dict(rec), "4G") == {
        "action_id": "new_site", "setting": {"distance_m": 900}, "evidence": "estimate",
    }  # fmt: skip
    assert _supported({**rec, "setting": {"distance_m": 1600}}, "4G")["evidence"] == "physics"
    pair = {"action_id": "neighbour_offload", "setting": {"also": {"action_id": "add_band"}}}
    assert _supported(pair, "4G")["evidence"] == "physics"
    assert "evidence" not in _supported({"action_id": None, "setting": None}, "4G")


def test_the_cell_to_uptilt_is_the_one_of_the_engine() -> None:
    def option(action, setting):
        return {"action_id": action, "setting": setting, "helpers": []}

    pair = option("neighbour_offload", {"also": {"action_id": "uptilt_facing", "facing": "P"}})
    alone = option("uptilt_facing", {"facing": "S"})
    assert _facing([pair, alone], True) == "P" and _facing([pair, alone], False) == "S"
    assert _facing([option("downtilt", {})], False) is None


def test_the_reason_is_plain_outside_the_api(network) -> None:
    with pytest.raises(PredictionUnavailable, match="part des utilisateurs"):
        Simulator(*network, TARGET).predict([Step("neighbour_offload")])
