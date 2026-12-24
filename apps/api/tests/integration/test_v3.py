import os
from math import dist

import httpx
import pytest

BASE = os.environ.get("NETVISION_API", "http://localhost:8000") + "/api/v1/v3"
SETTINGS = ("share", "tilt_delta_deg", "power_delta_db")


def test_action_list_recommends_what_the_ranking_recommends() -> None:
    with httpx.Client(base_url=BASE, timeout=30) as client:
        ranked = client.get("/recommendations", params={"limit": 5000})
        if ranked.status_code == 503:
            pytest.skip("no NetVision V3 dataset is loaded")
        network = client.get("/console/cells").json()["cells"]
        columns = (network[k] for k in ("cell_key", "longitude", "latitude"))
        place = {k: (x, y) for k, x, y in zip(*columns, strict=True)}

        def reach(item: dict) -> float:
            here = place[item["cell_key"]]
            return max((dist(here, place[h]) for h in item["helper_cells"]), default=0.0)

        # The furthest helpers are the ones a calculation around one cell can miss.
        for item in sorted(ranked.json()["items"], key=reach, reverse=True)[:15]:
            actions = client.get(f"/cells/{item['cell_key']}/actions").json()["actions"]
            (best,) = [a for a in actions if a["recommended"]]
            assert best["action_id"] == item["action_id"], item["cell_key"]
            assert sorted(best["helpers"]) == sorted(item["helper_cells"]), item["cell_key"]
            # Its setting, entered in the simulator, relieves the cell again.
            setting = {k: v for k, v in best["setting"].items() if k in (*SETTINGS, "also")}
            body = {"action_id": best["action_id"], **setting}
            found = client.post(f"/cells/{item['cell_key']}/simulate", json=body)
            assert found.status_code == 200, (item["cell_key"], found.text)
            target = found.json()["cells"][0]
            after = target["prb_after_range"] or [target["prb_after"]]
            assert min(after) < target["prb_before"], item["cell_key"]
