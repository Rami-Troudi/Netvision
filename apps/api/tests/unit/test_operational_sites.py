import hashlib
from datetime import UTC, datetime

from smart_capex_api.main import _versioned_tile_template
from smart_capex_api.models import InfrastructureTileMetadata, OperationalSiteDetails


def test_deferred_operational_metadata_is_truthful():
    metadata = InfrastructureTileMetadata(
        status="deferred",
        dataset_id="stage4.operational.infrastructure",
        dataset_revision=None,
        tile_schema_version="v1",
        cache_identity=None,
        feature_count=0,
        raw_zoom_range=[9, 22],
        aggregate_zoom_range=[4, 13],
        tile_url="/tiles/vector/operational-sites-v1/{z}/{x}/{y}",
        supported_filters=["technology_code"],
        deferred_reason="Aucune source autorisée",
    )
    assert metadata.status == "deferred"
    assert metadata.feature_count == 0
    assert metadata.deferred_reason is not None


def test_operational_mvt_caching_is_revision_safe():
    count = 42
    timestamp = datetime(2026, 8, 23, 12, 0, 0, tzinfo=UTC)

    # Revision A
    rev_a = "dataset-rev-A"
    cache_id_a = hashlib.sha256(f"{rev_a}:{timestamp.isoformat()}:{count}".encode()).hexdigest()[
        :20
    ]
    meta_a = InfrastructureTileMetadata(
        status="available",
        dataset_id="stage4.operational.infrastructure",
        dataset_revision=rev_a,
        tile_schema_version="v1",
        cache_identity=cache_id_a,
        feature_count=count,
        raw_zoom_range=[9, 22],
        aggregate_zoom_range=[4, 13],
        tile_url=f"/tiles/vector/operational-sites-v1/{{z}}/{{x}}/{{y}}?rev={rev_a}",
        supported_filters=["technology_code"],
    )

    # Revision B
    rev_b = "dataset-rev-B"
    cache_id_b = hashlib.sha256(f"{rev_b}:{timestamp.isoformat()}:{count}".encode()).hexdigest()[
        :20
    ]
    meta_b = InfrastructureTileMetadata(
        status="available",
        dataset_id="stage4.operational.infrastructure",
        dataset_revision=rev_b,
        tile_schema_version="v1",
        cache_identity=cache_id_b,
        feature_count=count,
        raw_zoom_range=[9, 22],
        aggregate_zoom_range=[4, 13],
        tile_url=f"/tiles/vector/operational-sites-v1/{{z}}/{{x}}/{{y}}?rev={rev_b}",
        supported_filters=["technology_code"],
    )

    # Invariants:
    assert meta_a.cache_identity != meta_b.cache_identity
    assert meta_a.tile_url != meta_b.tile_url
    assert "rev=dataset-rev-A" in meta_a.tile_url
    assert "rev=dataset-rev-B" in meta_b.tile_url
    template = "/tiles/vector/sites/{z}/{x}/{y}"
    assert _versioned_tile_template(template, meta_a.cache_identity) != _versioned_tile_template(
        template, meta_b.cache_identity
    )
    assert _versioned_tile_template(template, None) == template


def test_operational_details_contract():
    details = OperationalSiteDetails(
        id="00000000-0000-0000-0000-000000000001",
        name="Site autorisé",
        infrastructure_type="site",
        technology_code=4,
        operational_status_code=0,
        capacity=100.0,
        utilization_pct=65.0,
        investment_priority=2,
        project_reference=None,
        elevation_m=12.0,
        dataset_revision="rev-1",
        updated_at=datetime.now(UTC),
        longitude=10.18,
        latitude=36.8,
    )
    assert details.utilization_pct == 65.0
    assert details.technology_code == 4
