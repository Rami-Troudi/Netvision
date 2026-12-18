import hashlib
from datetime import UTC, datetime

from smart_capex_api.main import _versioned_tile_template
from smart_capex_api.models import RoadEvidenceMetadata, RoadTileLod


def test_deferred_road_metadata():
    metadata = RoadEvidenceMetadata(
        status="deferred",
        dataset_id="stage4.roads.overture",
        source_provider="Overture Maps Foundation",
        source_dataset="Overture Transportation — segments routiers",
        source_release="2026-08-19.0",
        dataset_revision=None,
        tile_schema_version="v1",
        cache_identity=None,
        feature_count=0,
        min_zoom=4,
        max_zoom=22,
        tile_url="/tiles/vector/roads-detail-v1/{z}/{x}/{y}",
        lods=[
            RoadTileLod(
                id="major",
                min_zoom=4,
                max_zoom=7,
                tile_url="/tiles/vector/roads-major-v1/{z}/{x}/{y}",
                road_classes=["motorway", "trunk", "primary"],
                source_layer="roads-major-v1",
            ),
            RoadTileLod(
                id="regional",
                min_zoom=8,
                max_zoom=12,
                tile_url="/tiles/vector/roads-regional-v1/{z}/{x}/{y}",
                road_classes=["motorway", "trunk", "primary", "secondary", "tertiary"],
                source_layer="roads-regional-v1",
            ),
            RoadTileLod(
                id="detail",
                min_zoom=13,
                max_zoom=22,
                tile_url="/tiles/vector/roads-detail-v1/{z}/{x}/{y}",
                road_classes=[
                    "motorway",
                    "trunk",
                    "primary",
                    "secondary",
                    "tertiary",
                    "local",
                    "path",
                    "unknown",
                ],
                source_layer="roads-detail-v1",
            ),
        ],
        provenance="Réseau routier contextuel issu d’Overture Transportation.",
        limitations=[
            "Source globale modélisée; couverture et précision variables.",
            (
                "Ne constitue pas une preuve d’accès légal, "
                "de coût, de capacité ou de viabilité d’un site."
            ),
        ],
        deferred_reason="Le jeu Overture Transportation n'est pas encore publié dans PostGIS.",
    )
    assert metadata.status == "deferred"
    assert metadata.feature_count == 0
    assert len(metadata.lods) == 3
    assert metadata.lods[0].source_layer == "roads-major-v1"
    assert metadata.lods[1].source_layer == "roads-regional-v1"
    assert metadata.lods[2].source_layer == "roads-detail-v1"


def test_available_road_metadata():
    count = 791_620
    timestamp = datetime(2026, 8, 29, 13, 51, 8, tzinfo=UTC)
    revision = "overture-roads-2026-08-19.0-568c309cb4b6"
    cache_id = hashlib.sha256(f"{revision}:{timestamp.isoformat()}:{count}".encode()).hexdigest()[
        :20
    ]

    metadata = RoadEvidenceMetadata(
        status="available",
        dataset_id="stage4.roads.overture",
        source_provider="Overture Maps Foundation",
        source_dataset="Overture Transportation — segments routiers",
        source_release="2026-08-19.0",
        dataset_revision=revision,
        tile_schema_version="v1",
        cache_identity=cache_id,
        feature_count=count,
        min_zoom=4,
        max_zoom=22,
        tile_url=_versioned_tile_template("/tiles/vector/roads-detail-v1/{z}/{x}/{y}", cache_id),
        lods=[
            RoadTileLod(
                id="major",
                min_zoom=4,
                max_zoom=7,
                tile_url=_versioned_tile_template(
                    "/tiles/vector/roads-major-v1/{z}/{x}/{y}", cache_id
                ),
                road_classes=["motorway", "trunk", "primary"],
                source_layer="roads-major-v1",
            ),
            RoadTileLod(
                id="regional",
                min_zoom=8,
                max_zoom=12,
                tile_url=_versioned_tile_template(
                    "/tiles/vector/roads-regional-v1/{z}/{x}/{y}", cache_id
                ),
                road_classes=["motorway", "trunk", "primary", "secondary", "tertiary"],
                source_layer="roads-regional-v1",
            ),
            RoadTileLod(
                id="detail",
                min_zoom=13,
                max_zoom=22,
                tile_url=_versioned_tile_template(
                    "/tiles/vector/roads-detail-v1/{z}/{x}/{y}", cache_id
                ),
                road_classes=[
                    "motorway",
                    "trunk",
                    "primary",
                    "secondary",
                    "tertiary",
                    "local",
                    "path",
                    "unknown",
                ],
                source_layer="roads-detail-v1",
            ),
        ],
        provenance="Réseau routier contextuel issu d’Overture Transportation.",
        limitations=[
            "Source globale modélisée; couverture et précision variables.",
            (
                "Ne constitue pas une preuve d’accès légal, "
                "de coût, de capacité ou de viabilité d’un site."
            ),
        ],
        deferred_reason=None,
    )
    assert metadata.status == "available"
    assert metadata.feature_count == count
    assert metadata.cache_identity == cache_id
    assert f"rev={cache_id}" in metadata.tile_url
    assert metadata.lods[0].source_layer == "roads-major-v1"
    assert metadata.lods[1].source_layer == "roads-regional-v1"
    assert metadata.lods[2].source_layer == "roads-detail-v1"
