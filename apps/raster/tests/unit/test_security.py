from pathlib import Path

from fastapi.testclient import TestClient

from smart_capex_raster.config import Settings
from smart_capex_raster.main import (
    ArtifactCatalogEntry,
    DiskCacheMiddleware,
    _bootstrap_stage1_artifact,
    _is_approved_s3_uri,
    app,
)

client = TestClient(app)


def test_external_http_source_is_rejected_by_schema() -> None:
    response = client.get("/cog/info", params={"artifact": "https://example.com/private.tif"})
    assert response.status_code == 422


def test_file_source_is_rejected_by_schema() -> None:
    response = client.get("/cog/info", params={"artifact": "file:///etc/passwd"})
    assert response.status_code == 422


def test_path_traversal_is_rejected_by_schema() -> None:
    response = client.get("/cog/info", params={"artifact": "../../etc/passwd"})
    assert response.status_code == 422


def test_unapproved_identifier_is_rejected_with_404() -> None:
    response = client.get("/cog/info", params={"artifact": "nonexistent-artifact-123"})
    assert response.status_code == 404


def test_s3_uri_validation_rules() -> None:
    bucket = "smart-capex-stage1"
    # Valid S3 URIs
    assert _is_approved_s3_uri(f"s3://{bucket}/fixtures/stage1-quadrants-v1.tif", bucket)
    assert _is_approved_s3_uri(f"s3://{bucket}/stage4/ghsl/ghs_pop_2025_tunisia.tif", bucket)
    assert _is_approved_s3_uri(
        f"s3://{bucket}/stage4/worldcover/worldcover_2021_tunisia.tif", bucket
    )

    # Invalid S3 URIs
    assert not _is_approved_s3_uri("s3://wrong-bucket/fixtures/stage1.tif", bucket)
    assert not _is_approved_s3_uri(f"s3://{bucket}/../etc/passwd.tif", bucket)
    assert not _is_approved_s3_uri(f"s3://{bucket}/fixtures/./data.tif", bucket)
    assert not _is_approved_s3_uri(f"s3://{bucket}/fixtures/data.png", bucket)  # Not .tif
    assert not _is_approved_s3_uri("http://example.com/raster.tif", bucket)
    assert not _is_approved_s3_uri("file:///data/raster.tif", bucket)


def test_stage1_bootstrap_artifact_is_available() -> None:
    cache: dict[str, ArtifactCatalogEntry] = {}
    _bootstrap_stage1_artifact(cache)
    assert "stage1-quadrants-cog-v1" in cache
    assert cache["stage1-quadrants-cog-v1"].uri.startswith("s3://smart-capex-stage1/")


def test_approved_artifacts_endpoint_reflects_cache() -> None:
    with TestClient(app) as test_client:
        response = test_client.get("/approved-artifacts")
        assert response.status_code == 200
        artifacts = response.json().get("artifacts", [])
        artifact_ids = [a["id"] for a in artifacts]
        # Stage 1 bootstrap must be present
        assert "stage1-quadrants-cog-v1" in artifact_ids


def test_prepared_cache_uses_one_rasters_directory(tmp_path: Path) -> None:
    settings = Settings(_env_file=None)
    assert settings.prepared_cache_dir == "/var/cache/smart-capex-prepared"

    middleware = DiskCacheMiddleware(app, cache_dir=str(tmp_path))
    assert middleware.cache_dir == tmp_path / "rasters"


def test_local_store_maps_approved_uri_and_blocks_escape(tmp_path, monkeypatch):
    import pytest
    from fastapi import HTTPException

    from smart_capex_raster import main

    monkeypatch.setattr(main.settings, "raster_local_store", str(tmp_path))
    expected = str(tmp_path.resolve() / "bucket/stage4/a.tif")
    assert main._dataset_location("s3://bucket/stage4/a.tif") == expected
    with pytest.raises(HTTPException):
        main._dataset_location("s3://../../etc/passwd.tif")
