import asyncio
from copy import deepcopy

from smart_capex_raster.main import (
    DEFAULT_MATERIALIZER_VERSION,
    ArtifactCatalogEntry,
    DiskCacheMiddleware,
    _populate_artifact_cache_from_catalog,
    canonical_raster_cache_key,
)

BASE_IDENTITY = {
    "artifact": "stage4-ghsl-pop-2025-v2",
    "source_checksum": "a" * 64,
    "catalog_revision": "b" * 64,
    "materializer_version": "3",
    "render_profile_version": "1",
    "rescale": "0,2500",
    "colormap_json": '{"0":[0,0,0,0],"2500":[255,80,20,255]}',
    "resampling": "bilinear",
    "nodata": "-9999",
    "mask_version": "tunisia-v1",
}


def test_runtime_contract_targets_next_materializer_revision() -> None:
    assert DEFAULT_MATERIALIZER_VERSION == "4"


def test_numeric_and_json_equivalents_share_cache_identity() -> None:
    equivalent = deepcopy(BASE_IDENTITY)
    equivalent.update(
        {
            "rescale": "0.0, 2500.0000",
            "colormap_json": ('{"2500.0":[255.0,80.00,20,255],"0.000":[0,0.0,0,0]}'),
            "resampling": " BILINEAR ",
            "nodata": "-9999.000",
        }
    )

    assert canonical_raster_cache_key(**BASE_IDENTITY) == canonical_raster_cache_key(**equivalent)


def test_every_output_affecting_semantic_change_rotates_cache_identity() -> None:
    baseline = canonical_raster_cache_key(**BASE_IDENTITY)
    changes = {
        "artifact": "stage4-ghsl-built-2025-v2",
        "source_checksum": "c" * 64,
        "catalog_revision": "d" * 64,
        "materializer_version": "4",
        "render_profile_version": "2",
        "rescale": "0,3000",
        "colormap_json": '{"0":[0,0,0,0],"2500":[20,80,255,255]}',
        "resampling": "nearest",
        "nodata": "0",
        "mask_version": "tunisia-v2",
    }

    for field, changed_value in changes.items():
        changed = deepcopy(BASE_IDENTITY)
        changed[field] = changed_value
        assert canonical_raster_cache_key(**changed) != baseline, field


def test_named_colormap_is_case_insensitive_but_semantically_distinct() -> None:
    blue = deepcopy(BASE_IDENTITY)
    blue["colormap_json"] = ""
    blue["colormap_name"] = "Blues"
    same_blue = deepcopy(blue)
    same_blue["colormap_name"] = " blues "
    red = deepcopy(blue)
    red["colormap_name"] = "reds"

    assert canonical_raster_cache_key(**blue) == canonical_raster_cache_key(**same_blue)
    assert canonical_raster_cache_key(**blue) != canonical_raster_cache_key(**red)


def test_catalog_load_retains_checksum_and_metadata_revision(monkeypatch) -> None:
    row = {
        "id": "stage4-ghsl-pop-2025-v2",
        "dataset_version_id": "stage4.ghsl-pop.2025.v2",
        "uri": "s3://smart-capex-stage1/stage4/ghsl/pop.tif",
        "checksum_sha256": "A" * 64,
        "crs": "EPSG:4326",
        "metadata": {
            "materializer_version": "7",
            "render_profile_version": "4",
            "mask_version": "tunisia-v3",
        },
    }

    class FakeConnection:
        async def fetch(self, _query):
            return [row]

        async def close(self):
            return None

    async def fake_connect(_db_url, timeout):
        assert timeout == 10
        return FakeConnection()

    monkeypatch.setattr("smart_capex_raster.main.asyncpg.connect", fake_connect)
    cache = asyncio.run(
        _populate_artifact_cache_from_catalog("postgresql://test", "smart-capex-stage1")
    )

    entry = cache[row["id"]]
    assert isinstance(entry, ArtifactCatalogEntry)
    assert entry.uri == row["uri"]
    assert entry.source_checksum == "a" * 64
    assert len(entry.catalog_revision) == 64
    assert entry.materializer_version == "7"
    assert entry.render_profile_version == "4"
    assert entry.mask_version == "tunisia-v3"


def test_catalog_metadata_change_rotates_artifact_revision(monkeypatch) -> None:
    base_row = {
        "id": "stage4-ghsl-pop-2025-v2",
        "dataset_version_id": "stage4.ghsl-pop.2025.v2",
        "uri": "s3://smart-capex-stage1/stage4/ghsl/pop.tif",
        "checksum_sha256": "a" * 64,
        "crs": "EPSG:4326",
        "metadata": {"statistics": {"recommended_rescale": [0, 2500]}},
    }
    rows = [base_row]

    class FakeConnection:
        async def fetch(self, _query):
            return rows

        async def close(self):
            return None

    async def fake_connect(_db_url, timeout):
        return FakeConnection()

    monkeypatch.setattr("smart_capex_raster.main.asyncpg.connect", fake_connect)
    first = asyncio.run(
        _populate_artifact_cache_from_catalog("postgresql://test", "smart-capex-stage1")
    )
    changed_row = deepcopy(base_row)
    changed_row["metadata"]["statistics"]["recommended_rescale"] = [0, 3000]
    rows[0] = changed_row
    second = asyncio.run(
        _populate_artifact_cache_from_catalog("postgresql://test", "smart-capex-stage1")
    )

    assert first[base_row["id"]].catalog_revision != second[base_row["id"]].catalog_revision


def test_cache_path_has_exactly_one_rasters_directory(tmp_path) -> None:
    middleware = DiskCacheMiddleware(object(), cache_dir=str(tmp_path))
    cache_key = canonical_raster_cache_key(**BASE_IDENTITY)
    output = middleware.cache_dir / cache_key / "8/135/99.png"

    assert middleware.cache_dir == tmp_path / "rasters"
    assert output == tmp_path / "rasters" / cache_key / "8/135/99.png"
    assert "rasters/rasters" not in output.as_posix()
