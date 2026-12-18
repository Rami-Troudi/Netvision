from smart_capex_api.main import network_inventory_fields, normalize_network_status


def test_network_status_is_conservative_and_normalized():
    assert normalize_network_status("Active") == "operational"
    assert normalize_network_status("en construction") == "under_construction"
    assert normalize_network_status("planifié") == "planned"
    assert normalize_network_status("maintenance") == "unknown"
    assert normalize_network_status("unverified source label") == "unknown"


def test_network_inventory_fields_exposes_structured_filter_contract():
    fields = network_inventory_fields(
        {"has_4g": True, "has_4g_tdd": True, "has_5g": False},
        {"nb_l800": 2, "nb_nr3500": 0},
        {"type": "Fibre", "capacity_mbps": "500"},
        {
            "fabricant_ran": "Nokia",
            "has_5g_rru": True,
            "has_aau": False,
            "type_site_topo": "Rooftop",
            "type_gc": "Tower",
            "sharing": "No",
            "cohabitation": "Yes",
        },
        {"inventory_completeness_pct": 92},
        "Active",
    )
    assert fields["technology_flags"] == {
        "has_2g": None,
        "has_3g": None,
        "has_4g": True,
        "has_4g_tdd": True,
        "has_5g": False,
    }
    assert fields["band_counts"]["l800"] == 2
    assert fields["band_counts"]["nr3500"] == 0
    assert fields["transmission_type"] == "Fibre"
    assert fields["transmission_capacity_mbps"] == 500
    assert fields["infrastructure_attributes"]["has_aau"] is False
    assert fields["completeness_pct"] == 92
    assert fields["normalized_status"] == "operational"


def test_network_inventory_fields_keeps_unknown_distinct_from_false():
    fields = network_inventory_fields(
        {"has_4g_tdd": "unknown"},
        {},
        {},
        {"has_5g_rru": "unknown", "has_aau": "F"},
        {},
        None,
    )
    assert fields["technology_flags"]["has_4g_tdd"] is None
    assert fields["infrastructure_attributes"]["has_5g_rru"] is None
    assert fields["infrastructure_attributes"]["has_aau"] is False
