import pytest

from smart_capex_api.network_performance import (
    METRIC_REGISTRY,
    aggregate_observations,
    canonical_metric_values,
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


def test_header_mapping_requires_one_exact_technology_scoped_alias():
    decorated = canonical_metric_values("4G", ["DL Traffic (GB)"], {"DL Traffic (GB)": 12.5})
    assert "4g_dl_traffic" not in decorated

    ambiguous = canonical_metric_values(
        "4G",
        ["DL Traffic", "DL-Traffic"],
        {"DL Traffic": 1, "DL-Traffic": 2},
    )
    assert "4g_dl_traffic" not in ambiguous

    technology_scoped = canonical_metric_values("4G", ["SgNB Addition Success"], {})
    assert "5g_sgnb_addition_success" not in technology_scoped


def test_ratio_counters_require_two_distinct_exact_mappings():
    values = canonical_metric_values(
        "4G",
        ["Call Setup Success Rate", "Successful Call Setups Total", "Call Setup Attempts Extra"],
        {
            "Call Setup Success Rate": "80%",
            "Successful Call Setups Total": 80,
            "Call Setup Attempts Extra": 100,
        },
    )
    observation = values["4g_call_setup_success"]
    assert observation["value"] == pytest.approx(0.8)
    assert "numerator" not in observation
    assert "denominator" not in observation


def test_exact_source_aliases_map_safely_for_ft_and_og():
    # 4G FT exact headers
    headers_4g = [
        "FT_4G/LTE DL TRAFFIC VOLUME (GBYTES)",
        "FT_PHYSICAL RESOURCE BLOCKS LOAD DL(%)",
        "FT_AVE 4G/LTE DL USER THRPUT without Last TTI(ALL) (KBPS)(kbit/s)",
        "AVERAGE REPORTED CQI",
        "FT_4G/LTE CALL SETUP SUCCESS RATE",
        "FT_INTRA-RAT HO SUCCESS RATE(%)",
    ]
    values_4g = {
        "FT_4G/LTE DL TRAFFIC VOLUME (GBYTES)": 150.5,
        "FT_PHYSICAL RESOURCE BLOCKS LOAD DL(%)": "72.4%",
        "FT_AVE 4G/LTE DL USER THRPUT without Last TTI(ALL) (KBPS)(kbit/s)": 15200,
        "AVERAGE REPORTED CQI": 9.5,
        "FT_4G/LTE CALL SETUP SUCCESS RATE": "99.2%",
        "FT_INTRA-RAT HO SUCCESS RATE(%)": "98.5%",
    }
    mapped_4g = canonical_metric_values("4G", headers_4g, values_4g, source_family="FT")
    assert mapped_4g["4g_dl_traffic"]["value"] == pytest.approx(150.5)
    assert mapped_4g["4g_dl_prb"]["value"] == pytest.approx(0.724)
    assert mapped_4g["4g_dl_throughput"]["value"] == pytest.approx(15200)
    assert mapped_4g["4g_reported_cqi"]["value"] == pytest.approx(9.5)
    assert mapped_4g["4g_call_setup_success"]["value"] == pytest.approx(0.992)
    assert mapped_4g["4g_intra_rat_ho_success"]["value"] == pytest.approx(0.985)

    # 5G OG exact headers
    headers_5g_og = [
        "OG_5G/NR DL Traffic Volume",
        "OG_Physical Resource Blocks Load DL",
        "OG_Ave 5G/NR DL User Thrput (kbps)",
        "OG_5G/NR NSA Setup Success Rate",
        "OG_Inter-SgNB PSCell Change Success Rate",
    ]
    values_5g_og = {
        "OG_5G/NR DL Traffic Volume": 350.0,
        "OG_Physical Resource Blocks Load DL": 45.2,
        "OG_Ave 5G/NR DL User Thrput (kbps)": 85000,
        "OG_5G/NR NSA Setup Success Rate": "99.8%",
        "OG_Inter-SgNB PSCell Change Success Rate": "97.1%",
    }
    mapped_5g_og = canonical_metric_values("5G", headers_5g_og, values_5g_og, source_family="OG")
    assert mapped_5g_og["5g_dl_traffic"]["value"] == pytest.approx(350.0)
    assert mapped_5g_og["5g_dl_prb"]["value"] == pytest.approx(45.2)
    assert mapped_5g_og["5g_dl_throughput"]["value"] == pytest.approx(85000)
    assert mapped_5g_og["5g_call_setup_success"]["value"] == pytest.approx(0.998)
    assert mapped_5g_og["5g_inter_sgnb_pscell_change_success"]["value"] == pytest.approx(0.971)


def test_ft_and_og_source_aliases_strictly_segregated():
    og_headers = ["OG_5G/NR DL Traffic Volume", "OG_Physical Resource Blocks Load DL"]
    og_values = {"OG_5G/NR DL Traffic Volume": 100, "OG_Physical Resource Blocks Load DL": 50}

    # FT cannot resolve OG headers
    mapped_as_ft = canonical_metric_values("5G", og_headers, og_values, source_family="FT")
    assert "5g_dl_traffic" not in mapped_as_ft
    assert "5g_dl_prb" not in mapped_as_ft

    ft_headers = [
        "FT_5G/NR DL TRAFFIC VOLUME (GBYTES)(GB)",
        "FT_Total DL PRB Load(%)",
    ]
    ft_values = {
        "FT_5G/NR DL TRAFFIC VOLUME (GBYTES)(GB)": 200,
        "FT_Total DL PRB Load(%)": 60,
    }

    # OG cannot resolve FT headers
    mapped_as_og = canonical_metric_values("5G", ft_headers, ft_values, source_family="OG")
    assert "5g_dl_traffic" not in mapped_as_og
    assert "5g_dl_prb" not in mapped_as_og


