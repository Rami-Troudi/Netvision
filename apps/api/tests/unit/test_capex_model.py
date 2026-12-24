import csv
import json
import sys

import lightgbm as lgb
import numpy as np
import pytest
from fastapi import HTTPException
from networks import _network

from smart_capex_api.capex_model import CapexModel, PredictionUnavailable
from smart_capex_api.v3_routes import SimulationRequest, _run_simulation

TARGET = "A-S1-L1800"
FEATURES = {"add_band": ["prb0", "new_l", "new_h", "bwnew"], "new_site": ["prb0", "dist", "off"]}


@pytest.fixture(autouse=True)
def _no_fake_pyarrow(monkeypatch) -> None:
    # test_phase3_roads leaves a stub in sys.modules that LightGBM would take for the real one.
    monkeypatch.delitem(sys.modules, "pyarrow", raising=False)


def _bundle(folder, cells, skip=()):
    """A tiny model on made-up numbers: new L2100 carriers halve the load."""
    rng = np.random.default_rng(0)
    actions = {}
    for action, names in FEATURES.items():
        x = rng.uniform(0, 1, (400, len(names)))
        x[:, 0] = rng.uniform(20, 95, 400)
        if action == "add_band":
            x[:, 1] = rng.integers(0, 2, 400)
        y = -0.5 * x[:, 0] * (x[:, 1] if action == "add_band" else 1.0)
        params = {"verbose": -1, "num_threads": 1, "min_data_in_leaf": 5}
        lgb.train(params, lgb.Dataset(x, y), 60).save_model(str(folder / f"{action}.txt"))
        actions[action] = {
            "features": names, "files": [f"{action}.txt"], "test_error_points": 5.0,
        }  # fmt: skip
    (folder / "model.json").write_text(json.dumps({"period": "test", "actions": actions}))
    with (folder / "cells.csv").open("w", newline="") as fh:
        out = csv.writer(fh)
        out.writerow(["cell_key", "prb0"])
        out.writerows([c.cell_key, 90.0] for c in cells if c.cell_key not in skip)
    return str(folder)


def test_added_carrier_changes_the_sector_only(tmp_path) -> None:
    cells, days = _network()
    folder = _bundle(tmp_path, cells)
    res = _run_simulation(cells, days, TARGET, SimulationRequest(action_id="add_band"), folder)
    sector = {c.cell_key for c in cells if c.site_id == "A" and c.sector == 1}
    assert res["method"] == "learned"
    assert {c["cell_key"] for c in res["cells"]} == sector
    assert res["cells"][0]["role"] == "target"
    assert res["cells"][0]["prb_before"] == 90.0
    assert res["cells"][0]["prb_after"] == pytest.approx(45.0, abs=3.0)
    assert "ensemble" not in res and "target_congested_after" not in res


def test_formulas_answer_without_the_private_model_or_the_cell_kpis(tmp_path) -> None:
    cells, days = _network()
    for folder in ("", str(tmp_path / "missing"), _bundle(tmp_path, cells, skip=(TARGET,))):
        res = _run_simulation(cells, days, TARGET, SimulationRequest(action_id="add_band"), folder)
        low, high = res["cells"][0]["prb_after_range"]
        # 30 MHz become 45 MHz: at best a third of the users leave. At worst, none.
        assert low == pytest.approx(100 * (1 - 0.08 ** (2 / 3)), abs=0.1) and high == 92.0
        assert res["evidence"] == "estimate" and res["validated"] is False


def test_model_refuses_opex_and_untested_capex_actions(tmp_path) -> None:
    cells, _ = _network()
    model = CapexModel(tmp_path) if _bundle(tmp_path, cells) else None
    for action in ("downtilt", "tilt_power", "interband_balancing", "add_sector"):
        with pytest.raises(ValueError):
            model.predict(cells, TARGET, action)


def test_new_site_is_limited_to_the_proven_distance(tmp_path) -> None:
    from dataclasses import replace

    cells, _ = _network()
    model = CapexModel(tmp_path) if _bundle(tmp_path, cells) else None
    others = [replace(c, longitude=10.0, latitude=36.0) for c in cells if c.site_id == "A"]
    for lat, allowed in ((36.009, True), (36.03, False)):  # 1.0 km and 3.3 km apart
        near = [replace(c, cell_key=f"N{c.cell_key}", site_id="N", latitude=lat) for c in others]
        if allowed:
            res = model.predict(others + near, TARGET, "new_site")
            assert res.cells[0].cell_key == TARGET
        else:
            with pytest.raises(PredictionUnavailable):
                model.predict(others + near, TARGET, "new_site")


def _damage_meta(folder, change) -> None:
    meta = json.loads((folder / "model.json").read_text())
    change(meta)
    (folder / "model.json").write_text(json.dumps(meta))


def _no_trees(meta) -> None:
    meta["actions"]["add_band"]["files"].clear()


def _short(meta) -> None:
    meta["actions"]["add_band"]["features"].pop()


DAMAGE = {
    "empty model.json": lambda f: (f / "model.json").write_text(""),
    "model.json is a list": lambda f: (f / "model.json").write_text("[]"),
    "binary model.json": lambda f: (f / "model.json").write_bytes(b"\xff\xfe\x00"),
    "no action": lambda f: _damage_meta(f, lambda m: m["actions"].clear()),
    "no trees listed": lambda f: _damage_meta(f, _no_trees),
    "wrong features": lambda f: _damage_meta(f, _short),
    "missing trees": lambda f: (f / "add_band.txt").unlink(),
    "damaged trees": lambda f: (f / "add_band.txt").write_text("not a model"),
    "missing cells": lambda f: (f / "cells.csv").unlink(),
    "cells without keys": lambda f: (f / "cells.csv").write_text("name,prb0\nA,1\n"),
    "text in cells": lambda f: (f / "cells.csv").write_text(f"cell_key,prb0\n{TARGET},high\n"),
    "no load in cells": lambda f: (f / "cells.csv").write_text(f"cell_key,prb0,x\n{TARGET},,1\n"),
    "NaN in cells": lambda f: (f / "cells.csv").write_text(f"cell_key,prb0\n{TARGET},nan\n"),
}  # fmt: skip


@pytest.mark.parametrize("damage", DAMAGE)
def test_damaged_folder_never_crashes(tmp_path, damage) -> None:
    cells, days = _network()
    folder = _bundle(tmp_path, cells)
    DAMAGE[damage](tmp_path)
    request = SimulationRequest(action_id="add_band")
    if "model.json" in damage:  # then the folder gives no KPI either
        with pytest.raises(HTTPException) as err:
            _run_simulation(cells, days, TARGET, request, folder)
        assert err.value.status_code == 422
        assert "Pas de prédiction" in err.value.detail and folder not in err.value.detail
    else:  # the formulas answer, and say that they are not the tested model
        found = _run_simulation(cells, days, TARGET, request, folder)
        assert found["validated"] is False and found["evidence"] == "estimate"
