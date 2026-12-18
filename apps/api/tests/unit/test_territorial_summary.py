from smart_capex_api.main import (
    _admin_code_aliases,
    _aggregate_ins_values,
    _ins_aggregation_method,
    _json_object,
)
from smart_capex_api.models import TerritorialMetric, TerritorialSummaryResponse, TerritorialTheme


def test_geojson_object_accepts_asyncpg_json_string_or_mapping():
    assert _json_object('{"type":"Point","coordinates":[10,36]}')["type"] == "Point"
    assert _json_object({"type": "Polygon", "coordinates": []})["type"] == "Polygon"


def test_admin_code_aliases_bridge_ins_and_geometry_codes():
    assert _admin_code_aliases("TN11") == ("TN11", "11")
    assert _admin_code_aliases("11") == ("11", "TN11")


def test_ins_aggregation_uses_explicit_conservative_contracts():
    assert _ins_aggregation_method("population_total") == "sum"
    assert _aggregate_ins_values([10, 20, 30], "sum") == 60
    assert _ins_aggregation_method("unemployment_rate") == "source_only"
    assert _aggregate_ins_values([0.1, 0.2, 0.3], "source_only") is None
    assert _ins_aggregation_method("unknown_indicator") == "not_aggregatable"
    assert _aggregate_ins_values([10, 20], "not_aggregatable") is None
    assert _aggregate_ins_values([], "sum") is None


def test_zero_is_available_and_distinct_from_missing():
    zero = TerritorialMetric(
        id="activity_rate",
        theme="employment",
        label="Taux d'activité",
        value=0,
        unit="%",
        value_status="available",
        territorial_scope="exact",
        source_admin_level="delegation",
        source_admin_code="TN1111",
        source_admin_name="Bab Bhar",
        authority_category="official_tunisia",
        dataset="INS RGPH 2024",
    )
    missing = TerritorialMetric(
        id="elevation",
        theme="territory",
        label="Altitude",
        value=None,
        unit="m",
        value_status="unavailable",
        territorial_scope="unavailable",
        authority_category="remote_sensing",
        dataset="Copernicus DEM",
    )
    assert zero.value == 0
    assert zero.value_status == "available"
    assert missing.value is None
    assert missing.value_status == "unavailable"


def test_parent_context_is_explicit():
    metric = TerritorialMetric(
        id="unemployment_rate",
        theme="employment",
        label="Taux de chômage",
        value=17.2,
        unit="%",
        value_status="available",
        territorial_scope="parent_context",
        source_admin_level="delegation",
        source_admin_code="TN1111",
        source_admin_name="Bab Bhar",
        authority_category="official_tunisia",
        dataset="INS RGPH 2024",
    )
    assert metric.territorial_scope == "parent_context"
    assert metric.source_admin_name == "Bab Bhar"


def test_summary_is_structured_by_theme():
    territory = {
        "code": "TN11",
        "name_fr": "Tunis",
        "name_ar": "تونس",
        "admin_level": "governorate",
            "parent_code": None,
            "geometry_status": "provisional_derived",
            "admin_revision": "stage2-admin-2022-provisional-v1",
            "geometry_authority": "provisional_derived",
            "bbox": [10.0, 36.7, 10.4, 37.0],
    }
    response = TerritorialSummaryResponse(
        territory=territory,
        themes=[
            TerritorialTheme(id="territory", label="Territoire", status="unavailable", metrics=[])
        ],
    )
    assert response.themes[0].id == "territory"
