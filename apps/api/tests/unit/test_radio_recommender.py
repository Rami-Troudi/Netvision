from smart_capex_api.radio_recommender import (
    CellInput,
    DayRow,
    angle_diff,
    assess,
    bearing_deg,
    run,
)

HOT = {
    "prb": 92.0,
    "thr_mbps": 1.5,
    "users": 9.0,
    "bh_traffic_gb": 4.0,
    "cqi": 9.0,
    "ul_interference_dbm": -110.0,
    "ta_m": 900.0,
    "setup_success": 99.5,
    "rrc_success": 99.5,
}


def days(hot: int, **calm):
    base = {**HOT, "prb": 40.0, "thr_mbps": 20.0, "users": 1.0, "bh_traffic_gb": 1.0, **calm}
    shared = {
        k: v for k, v in calm.items() if k not in ("prb", "thr_mbps", "users", "bh_traffic_gb")
    }
    return [DayRow(**base) for _ in range(28 - hot)] + [
        DayRow(**{**HOT, **shared}) for _ in range(hot)
    ]


def cell(key, hot=0, site="A", band="l", sector=1, az=0.0, lat=36.0, lon=10.0, tech="4G", **calm):
    return CellInput(key, tech, site, band, sector, az, 4.0, 46.0, lat, lon, days(hot, **calm))


def primary(cells, key="x"):
    _, _, recs = run(cells)
    found = [r for r in recs if r.cell_key == key and r.is_primary]
    assert len(found) <= 1
    return found[0] if found else None


def test_chronic_needs_five_days_and_priority_uses_congested_medians():
    assert not assess(cell("x", hot=4)).chronic
    a = assess(cell("x", hot=5))
    assert a.chronic and a.priority == "P0"
    assert a.ue_affected == 9.0
    assert round(a.gb_lost_month, 3) == round(5 * 4.0 * 30 / 28, 3)


def test_missing_kpi_is_not_congestion():
    c = cell("x", hot=10)
    for row in c.days:
        row.thr_mbps = None
    assert assess(c).congested_days == 0


def test_5g_uses_its_own_throughput_limit():
    c = cell("x", hot=10)
    for row in c.days[-10:]:
        row.thr_mbps = 8.0
    assert not assess(c).chronic
    c.technology = "5G"
    assert assess(c).chronic


def test_calm_sister_band_gives_inter_band_balancing():
    rec = primary([cell("x", hot=10), cell("sister", band="h", prb=30.0)])
    assert rec.action == "inter_band_lb" and rec.national_rank == 1
    assert rec.rationale["partner"] == "sister"


def test_calm_adjacent_sector_gives_neighbour_offload():
    rec = primary([cell("x", hot=10), cell("adjacent", sector=2, az=120.0, prb=55.0)])
    assert rec.action == "neighbour_offload"


def test_missing_band_then_capacity_ladder():
    busy = {"prb": 95.0, "thr_mbps": 9.0}
    cells = [cell("x", hot=10), cell("a", sector=2, **busy), cell("b", sector=2, band="h", **busy)]
    assert primary(cells).action == "add_band"
    assert primary([cell("x", hot=10), cell("a", sector=2, **busy)]).action == "add_sector"
    four = [cell("x", hot=10)] + [cell(f"s{i}", sector=i, **busy) for i in (2, 3, 4)]
    assert primary(four).action == "new_site"


def test_overshoot_needs_cqi_and_interference_to_agree():
    peer = cell("peer", sector=2, prb=90.0, thr_mbps=9.0)
    far = cell("x", hot=10, ta_m=4000.0, cqi=6.0, ul_interference_dbm=-100.0)
    assert primary([far, peer]).action == "downtilt"
    only_ta = cell("x", hot=10, ta_m=4000.0)
    assert primary([only_ta, peer]).action != "downtilt"


def test_core_limited_cell_gets_no_recommendation():
    assert (
        primary([cell("x", hot=10, setup_success=85.0), cell("sister", band="h", prb=30.0)]) is None
    )


def test_facing_site_must_lie_in_beam_and_point_back():
    north = {"site": "B", "lat": 36.02}
    _, neighbours, _ = run([cell("x", hot=10), cell("back", az=180.0, **north)])
    assert "facing" in {n.relation for n in neighbours if n.cell_key == "x"}
    _, neighbours, _ = run([cell("x", hot=10, az=180.0), cell("back", az=180.0, **north)])
    assert "facing" not in {n.relation for n in neighbours if n.cell_key == "x"}


def test_geometry_helpers():
    assert round(bearing_deg(36.0, 10.0, 37.0, 10.0)) == 0
    assert angle_diff(350.0, 10.0) == 20.0
