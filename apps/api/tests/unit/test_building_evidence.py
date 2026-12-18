import hashlib
from datetime import UTC, datetime

from smart_capex_api.main import _versioned_tile_template
from smart_capex_api.models import BuildingEvidenceMetadata


def test_deferred_building_metadata():
    metadata = BuildingEvidenceMetadata(
        status="deferred",
        dataset_id="stage4.buildings.overture",
        source_provider="Overture Maps Foundation",
        source_dataset="Overture Buildings",
        source_release="2026-08-19.0",
        dataset_revision=None,
        tile_schema_version="v1",
        cache_identity=None,
        artifact_checksum_sha256=None,
        feature_count=0,
        height_known_count=0,
        height_coverage_ratio=None,
        height_coverage_area_km2=None,
        min_zoom=15,
        max_zoom=22,
        tile_url="/tiles/vector/buildings-v1/{z}/{x}/{y}",
        provenance="Empreintes bâties observées, non cadastrales; Overture Maps Foundation.",
        limitations=[
            (
                "La couche n'est pas une vérité cadastrale ni une "
                "indépendance statistique des sources."
            ),
            (
                "Les empreintes individuelles sont publiées uniquement "
                "à partir du niveau de détail z15."
            ),
        ],
        deferred_reason="Le jeu Overture Buildings épinglé n'est pas encore publié dans PostGIS.",
    )
    assert metadata.status == "deferred"
    assert metadata.feature_count == 0
    assert metadata.source_provider == "Overture Maps Foundation"
    assert metadata.source_dataset == "Overture Buildings"
    assert metadata.source_release == "2026-08-19.0"
    assert metadata.min_zoom == 15
    assert metadata.max_zoom == 22
    assert metadata.deferred_reason is not None
    assert metadata.height_known_count == 0


def test_available_building_metadata():
    count = 4_803_194
    timestamp = datetime(2026, 8, 25, 12, 0, 0, tzinfo=UTC)
    revision = "overture-buildings-2026-08-19.0"
    cache_id = hashlib.sha256(f"{revision}:{timestamp.isoformat()}:{count}".encode()).hexdigest()[
        :20
    ]
    checksum = "c60b03de0d8f5d605fa1370e8786172aa5d3b8ca97621eb2b1c24f3298a57390"

    metadata = BuildingEvidenceMetadata(
        status="available",
        dataset_id="stage4.buildings.overture",
        source_provider="Overture Maps Foundation",
        source_dataset="Overture Buildings",
        source_release="2026-08-19.0",
        dataset_revision=revision,
        tile_schema_version="v1",
        cache_identity=cache_id,
        artifact_checksum_sha256=checksum,
        feature_count=count,
        height_known_count=4_803_194,
        height_coverage_ratio=1.0,
        height_coverage_area_km2=1_234.5,
        min_zoom=15,
        max_zoom=22,
        tile_url=_versioned_tile_template("/tiles/vector/buildings-v1/{z}/{x}/{y}", cache_id),
        provenance=(
            "Empreintes bâties observées, non cadastrales; "
            "Overture Maps Foundation, sources contributives documentées."
        ),
        limitations=[
            (
                "La couche n'est pas une vérité cadastrale ni une "
                "indépendance statistique des sources."
            ),
            (
                "Les empreintes individuelles sont publiées uniquement "
                "à partir du niveau de détail z15."
            ),
        ],
        deferred_reason=None,
    )
    assert metadata.status == "available"
    assert metadata.feature_count == count
    assert metadata.cache_identity == cache_id
    assert f"rev={cache_id}" in metadata.tile_url
    assert metadata.artifact_checksum_sha256 == checksum
    assert metadata.source_provider == "Overture Maps Foundation"
    assert metadata.source_dataset == "Overture Buildings"
    assert metadata.height_known_count == count
    assert metadata.height_coverage_ratio == 1.0
    assert metadata.height_coverage_area_km2 == 1_234.5


def test_building_tile_caching_is_revision_safe():
    count = 4_803_194
    timestamp = datetime(2026, 8, 25, 12, 0, 0, tzinfo=UTC)

    rev_a = "overture-buildings-2026-08-19.0"
    cache_a = hashlib.sha256(f"{rev_a}:{timestamp.isoformat()}:{count}".encode()).hexdigest()[:20]

    rev_b = "overture-buildings-2026-09-15.0"
    cache_b = hashlib.sha256(f"{rev_b}:{timestamp.isoformat()}:{count}".encode()).hexdigest()[:20]

    assert cache_a != cache_b
    template = "/tiles/vector/buildings-v1/{z}/{x}/{y}"
    url_a = _versioned_tile_template(template, cache_a)
    url_b = _versioned_tile_template(template, cache_b)
    assert url_a != url_b
    assert f"rev={cache_a}" in url_a
    assert f"rev={cache_b}" in url_b
