import pytest

from smart_capex_api.network_performance import (
    METRIC_REGISTRY,
    aggregate_observations,
    cell_key_for,
    metric_definition,
    metric_registry_payload,
)


def test_metric_aggregation_is_metric_specific_and_conservative():
    pressure = metric_definition("4g_dl_prb")
    ratio = metric_definition("4g_call_setup_success")
    traffic = metric_definition("4g_dl_traffic")
    assert pressure and ratio and traffic

    pressure_result = aggregate_observations(
        [{"value": 0.1}, {"value": 0.9}, {"value": 0.2}], pressure, grain="site"
    )
    assert pressure_result["value"] == pytest.approx(0.9)
    assert pressure_result["p95"] == pytest.approx(0.83)

    ratio_result = aggregate_observations(
        [
            {"value": 0.8, "numerator": 80, "denominator": 100},
            {"value": 0.5, "numerator": 10, "denominator": 20},
        ],
        ratio,
        grain="site",
    )
    assert ratio_result["method"] == "ratio_recompute"
    assert ratio_result["value"] == pytest.approx(0.75)

    traffic_result = aggregate_observations([{"value": 2}, {"value": 3}], traffic, grain="site")
    assert traffic_result == {
        "quality": "complete",
        "observation_count": 2,
        "value": 5,
        "method": "sum",
    }


def test_cell_identity_and_registry_are_stable_and_technology_scoped():
    assert cell_key_for("revision-a", "4g", "node", "cell") == cell_key_for(
        "revision-a", "4G", "node", "cell"
    )
    assert cell_key_for("revision-a", "4G", "node", "cell") != cell_key_for(
        "revision-b", "4G", "node", "cell"
    )
    assert len(METRIC_REGISTRY) > 20
    payload = metric_registry_payload("5G")
    assert payload
    assert all(item["technology"] == "5G" for item in payload)
    assert any(item["metric_id"] == "5g_dl_prb" for item in payload)
    assert any(item["metric_id"] == "5g_sgnb_addition_success" for item in payload)
    assert any(item["metric_id"] == "5g_inter_sgnb_pscell_change_success" for item in payload)
    assert all(item["unit"] == "source unit" for item in payload)
    assert all(item["unit_status"] == "source_defined_unknown" for item in payload)
