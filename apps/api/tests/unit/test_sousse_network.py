import sys
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

REPO_ROOT = Path(__file__).resolve().parents[4]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
if str(REPO_ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "scripts"))

from ingest_sousse_mock_network import (  # noqa: E402
    calculate_population_estimate,
    get_base_population_unit,
)

from smart_capex_api.models import (  # noqa: E402
    NetworkSiteCollection,
    NetworkSiteContext,
    NetworkSiteFeature,
    NetworkSiteFeatureProperties,
    NetworkSiteGeometry,
)

CSV_PATH = REPO_ROOT / "data" / "mock" / "current_network" / "sousse_sites_v1.csv"
MANIFEST_PATH = REPO_ROOT / "analysis" / "phase5" / "sousse_current_network_manifest.json"

ALLOWED_URBAN_CLASSES = {"DENSE_URBAN", "URBAN", "PERI_URBAN", "RURAL"}
FORBIDDEN_KPI_TERMS = {
    "rsrp",
    "rsrq",
    "sinr",
    "prb",
    "throughput",
    "traffic",
    "kpi",
    "azimuth",
    "tilt",
}


def test_pydantic_network_models():
    feature = NetworkSiteFeature(
        id="TN-SOU-MOCK-0001",
        geometry=NetworkSiteGeometry(coordinates=[10.5495, 35.9022]),
        properties=NetworkSiteFeatureProperties(
            site_id="TN-SOU-MOCK-0001",
            site_name="Sousse Synthetic Site 0001",
            coverage_range_m=1800.0,
            urban_class="URBAN",
            is_mock=True,
            technology_profile="2G/3G/4G",
        ),
    )
    col = NetworkSiteCollection(features=[feature])
    assert col.features[0].properties.site_id == "TN-SOU-MOCK-0001"


def test_network_site_context_nullable_behavior():
    # Verify missing derived metrics remain None and do not fabricate 0.0 or Sousse
    ctx = NetworkSiteContext(
        site_id="TN-SOU-MOCK-0002",
        site_name="Synthetic Site 0002",
        longitude=10.5,
        latitude=35.8,
        coverage_range_m=2000.0,
        urban_class="URBAN",
        is_mock=True,
        technology_profile="2G/3G/4G",
        population_in_mock_footprint=None,
        mock_footprint_area_km2=None,
        population_density_per_km2=None,
        built_up_area_km2=None,
        built_up_share=None,
        road_length_km=None,
        governorate_code=None,
        governorate_name=None,
        delegation_code=None,
        delegation_name=None,
        context_revision="stage5-network-v1",
    )
    assert ctx.population_in_mock_footprint is None
    assert ctx.population_density_per_km2 is None
    assert ctx.road_length_km is None
    assert ctx.built_up_share is None
    assert ctx.governorate_name is None
    assert ctx.delegation_name is None


def test_population_in_footprint_semantics():
    # 3 dots with base_unit=100 -> 300 modeled inhabitants
    assert calculate_population_estimate(3, 100) == 300.0
    # 0 dots with base_unit=100 -> 0 modeled inhabitants
    assert calculate_population_estimate(0, 100) == 0.0
    # Missing dot count or base unit -> None
    assert calculate_population_estimate(None, 100) is None
    assert calculate_population_estimate(5, None) is None


@pytest.mark.asyncio
async def test_population_base_unit_fails_closed_when_missing():
    mock_conn = AsyncMock()
    mock_conn.fetchrow.return_value = None

    with pytest.raises(RuntimeError, match="Population dot publication contract missing"):
        await get_base_population_unit(mock_conn)


@pytest.mark.asyncio
async def test_network_endpoints_registration():
    from smart_capex_api.main import app

    routes = [route.path for route in app.routes]
    assert "/api/v1/network/sites" in routes
    assert "/api/v1/network/sites/{site_id}/context" in routes
