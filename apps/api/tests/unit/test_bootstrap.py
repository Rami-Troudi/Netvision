import json
import urllib.error

import pytest

from smart_capex_api.materialize import (
    MATERIALIZER_VERSION,
    STAGES,
    VALID_EMPTY_MARKER,
    MaterializationCoordinator,
    ProductAccounting,
    canonical_raster_cache_key,
    get_tunisia_tiles,
    raster_render_plan_from_catalog,
)


def test_stages_definition():
    assert len(STAGES) == 8
    stage_names = [s["name"] for s in STAGES]
    assert "VERIFYING_ARTIFACTS" in stage_names
    assert "PREPARING_ADMIN" in stage_names
    assert "PREPARING_INS" in stage_names
    assert "PREPARING_GHS_POP" in stage_names
    assert "PREPARING_GHS_BUILT" in stage_names
    assert "PREPARING_GHS_SMOD" in stage_names
    assert "PREPARING_WORLDCOVER" in stage_names
    assert "WARMING_FIRST_VIEW" in stage_names


def test_tunisia_tiles_calculation():
    # Zoom 0 has only 1 tile (0, 0, 0)
    z0_tiles = get_tunisia_tiles(0, 0)
    assert z0_tiles == [(0, 0, 0)]

    # Zoom 6 should cover Tunisia (around x=33-34, y=24-26)
    z6_tiles = get_tunisia_tiles(6, 6)
    assert len(z6_tiles) > 0
    assert all(z == 6 for z, x, y in z6_tiles)

    # Multi-zoom range
    z0_8_tiles = get_tunisia_tiles(0, 8)
    assert len(z0_8_tiles) > 50


def test_canonical_raster_cache_key():
    # Identical keys for numerically equivalent rescale
    identity = {"source_checksum": "a" * 64, "catalog_revision": "b" * 64}
    k1 = canonical_raster_cache_key("pop-art", **identity, rescale="0,10", colormap_name="blues")
    k2 = canonical_raster_cache_key(
        "pop-art", **identity, rescale="0.0,10.0", colormap_name="blues"
    )
    assert k1 == k2

    # Different rescale -> different key
    k3 = canonical_raster_cache_key("pop-art", **identity, rescale="0,20", colormap_name="blues")
    assert k1 != k3
    assert k1.startswith("pop-art_")

    # Colormap JSON key sorting normalization
    c1 = canonical_raster_cache_key("smod-art", colormap_json='{"10": [0,0,0], "20": [1,1,1]}')
    c2 = canonical_raster_cache_key("smod-art", colormap_json='{ "20": [1,1,1], "10": [0,0,0] }')
    assert c1 == c2

    # Nodata distinction
    n1 = canonical_raster_cache_key("pop-art", **identity, rescale="0,10", nodata="0")
    n2 = canonical_raster_cache_key("pop-art", **identity, rescale="0,10", nodata="")
    assert n1 != n2
    changed_source = canonical_raster_cache_key(
        "pop-art", source_checksum="c" * 64, catalog_revision="b" * 64, rescale="0,10"
    )
    assert changed_source != n2


def test_coordinator_initial_status():
    coordinator = MaterializationCoordinator(cache_dir="/tmp/test_capex_prepared")
    status = coordinator.get_status()
    assert status["state"] == "STARTING"
    assert status["ready"] is False
    assert status["overall_progress"] == 0.0
    assert len(status["stages"]) == 8


def test_reset_progress_restores_base_total_after_dynamic_ins_accounting():
    coordinator = MaterializationCoordinator()
    base_total = coordinator.total_items
    coordinator.total_items += 42

    coordinator._reset_progress()

    assert coordinator.total_items == base_total


@pytest.mark.asyncio
async def test_materialization_revision_includes_admin_and_ins_authoritative_inputs():
    class FakeConnection:
        def __init__(self):
            self.admin_name = "Tunis"

        async def fetch(self, query):
            if "FROM catalog.artifact" in query:
                return [{"id": "artifact", "metadata": "{}"}]
            if "FROM stage2.admin_unit" in query:
                return [{"code": "TN11", "name_fr": self.admin_name}]
            if "FROM stage4.ins_indicator" in query:
                return [
                    {
                        "id": "population_total",
                        "reference_year": 2024,
                        "acquisition_status": "acquired",
                    }
                ]
            if "FROM stage4.ins_value" in query:
                return [{"indicator_id": "population_total", "admin_code": "TN11", "value": 1.0}]
            raise AssertionError(query)

    class Acquire:
        def __init__(self, connection):
            self.connection = connection

        async def __aenter__(self):
            return self.connection

        async def __aexit__(self, *_args):
            return False

    class FakePool:
        def __init__(self, connection):
            self.connection = connection

        def acquire(self):
            return Acquire(self.connection)

    connection = FakeConnection()
    coordinator = MaterializationCoordinator()
    base_total = coordinator.total_items
    first = await coordinator._catalog_revision(FakePool(connection))
    assert coordinator.total_items == base_total + 1
    connection.admin_name = "Tunis changed"
    second = await coordinator._catalog_revision(FakePool(connection))

    assert first is not None
    assert second is not None
    assert first != second
    assert coordinator.total_items == base_total + 1


def _completed_manifest(coordinator, cache_dir, catalog_revision):
    admin_specs = {
        "admin-governorates": "stage2-governorates",
        "admin-delegations": "stage2-delegations",
        "admin-imadas": "stage2-imadas",
    }
    raster_specs = {
        "ghsl-pop-2025": "stage4-ghsl-pop-2025-v1",
        "ghsl-builts-2025": "stage4-ghsl-builts-2025-v1",
        "ghsl-smod-2025": "stage4-ghsl-smod-2025-v2",
        "esa-worldcover-2021": "stage4-esa-worldcover-2021-v1",
    }
    raster_keys = {
        product_id: f"{artifact_id}_{'a' * 16}"
        for product_id, artifact_id in raster_specs.items()
    }
    products = []
    for product_id, expected in coordinator._manifest_product_expectations.items():
        if product_id in admin_specs:
            artifact_id = admin_specs[product_id]
            paths = [f"admin-mvt/{artifact_id}/0/0/0.pbf"]
            cache_key = None
        elif product_id in raster_specs:
            artifact_id = raster_specs[product_id]
            cache_key = raster_keys[product_id]
            paths = [f"rasters/{cache_key}/0/0/0.png"]
        else:
            artifact_id = "mixed-national-first-view"
            cache_key = None
            paths = [
                "admin-mvt/stage2-governorates/6/33/24.pbf",
                f"rasters/{raster_keys['ghsl-pop-2025']}/6/33/24.png",
                f"rasters/{raster_keys['ghsl-smod-2025']}/6/33/24.png",
            ]
        inventory = []
        storage_size = 0
        for relative_path in paths:
            tile = cache_dir / relative_path
            tile.parent.mkdir(parents=True, exist_ok=True)
            tile.write_bytes(b"tile-data")
            size = tile.stat().st_size
            storage_size += size
            inventory.append({"path": relative_path, "kind": "data", "size": size})
        products.append(
            {
                "product_id": product_id,
                "artifact_id": artifact_id,
                "cache_key": cache_key,
                "expected": expected,
                "reused": 0,
                "generated": expected,
                "success_data": expected,
                "valid_empty": 0,
                "failed": 0,
                "storage_size": storage_size,
                "complete": True,
                "inventory": inventory,
            }
        )
    manifest = {
        "materializer_version": MATERIALIZER_VERSION,
        "catalog_revision": catalog_revision,
        "status": "ready",
        "total_items": coordinator.total_items,
        "completed_items": coordinator.total_items,
        "failed_items": 0,
        "stages": {stage["name"]: "completed" for stage in STAGES},
        "products": products,
    }
    return manifest


def test_completed_manifest_restores_without_requeueing_materialization(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "smart_capex_api.materialize.get_tunisia_tiles", lambda _min_zoom, _max_zoom: [(0, 0, 0)]
    )
    coordinator = MaterializationCoordinator(cache_dir=str(tmp_path))
    catalog_revision = "a" * 64
    manifest = _completed_manifest(coordinator, tmp_path, catalog_revision)
    (tmp_path / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    assert coordinator._restore_completed_manifest(catalog_revision) is True
    assert coordinator.get_status()["ready"] is True
    assert coordinator.get_status()["completed"] == coordinator.total_items


def test_completed_manifest_accepts_expected_valid_empty_tile(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "smart_capex_api.materialize.get_tunisia_tiles", lambda _min_zoom, _max_zoom: [(0, 0, 0)]
    )
    coordinator = MaterializationCoordinator(cache_dir=str(tmp_path))
    manifest = _completed_manifest(coordinator, tmp_path, "a" * 64)
    product = manifest["products"][0]
    entry = product["inventory"][0]
    data_path = tmp_path / entry["path"]
    empty_path = data_path.with_suffix(f"{data_path.suffix}.empty")
    data_path.unlink()
    empty_path.write_bytes(VALID_EMPTY_MARKER)
    product["inventory"][0] = {
        "path": str(empty_path.relative_to(tmp_path)),
        "kind": "empty",
        "size": 0,
    }
    product["success_data"] = 0
    product["valid_empty"] = 1
    product["storage_size"] = 0
    (tmp_path / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    assert coordinator._restore_completed_manifest("a" * 64) is True
    assert coordinator.get_status()["ready"] is True


@pytest.mark.parametrize(
    "tamper",
    [
        "wrong_tile",
        "missing_product",
        "boolean_total",
        "boolean_product_expected",
        "boolean_inventory_size",
    ],
)
def test_completed_manifest_rejects_incomplete_or_malformed_inventory(
    tmp_path, monkeypatch, tamper
):
    monkeypatch.setattr(
        "smart_capex_api.materialize.get_tunisia_tiles", lambda _min_zoom, _max_zoom: [(0, 0, 0)]
    )
    coordinator = MaterializationCoordinator(cache_dir=str(tmp_path))
    manifest = _completed_manifest(coordinator, tmp_path, "a" * 64)
    if tamper == "wrong_tile":
        product = manifest["products"][0]
        entry = product["inventory"][0]
        original_path = entry["path"]
        alternate_path = original_path.replace("/0/0/0.", "/0/7/7.")
        (tmp_path / alternate_path).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / original_path).rename(tmp_path / alternate_path)
        entry["path"] = alternate_path
    elif tamper == "missing_product":
        manifest["products"].pop()
    elif tamper == "boolean_total":
        manifest["total_items"] = True
    elif tamper == "boolean_product_expected":
        manifest["products"][0]["expected"] = True
    else:
        manifest["products"][0]["inventory"][0]["size"] = True
    (tmp_path / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    assert coordinator._restore_completed_manifest("a" * 64) is False
    assert coordinator.get_status()["ready"] is False


def test_stale_or_corrupted_manifest_cannot_report_ready(tmp_path):
    coordinator = MaterializationCoordinator(cache_dir=str(tmp_path))
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text("not-json", encoding="utf-8")
    assert coordinator._restore_completed_manifest("b" * 64) is False
    assert coordinator.get_status()["ready"] is False

    manifest_path.write_text(
        json.dumps(
            {
                "materializer_version": MATERIALIZER_VERSION,
                "catalog_revision": "old-revision",
                "status": "ready",
                "total_items": coordinator.total_items,
                "completed_items": coordinator.total_items,
                "failed_items": 0,
                "stages": {stage["name"]: "completed" for stage in STAGES},
                "products": [],
            }
        ),
        encoding="utf-8",
    )
    assert coordinator._restore_completed_manifest("new-revision") is False
    assert coordinator.get_status()["ready"] is False


class _Response:
    def __init__(self, status, body=b""):
        self.status = status
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self):
        return self.body


@pytest.mark.asyncio
async def test_tile_outcomes_are_atomic_and_fail_closed(monkeypatch, tmp_path):
    coordinator = MaterializationCoordinator(cache_dir=str(tmp_path))
    semaphore = __import__("asyncio").Semaphore(1)
    target = tmp_path / "admin-mvt/source/0/0/0.pbf"

    monkeypatch.setattr(
        "smart_capex_api.materialize.urllib.request.urlopen",
        lambda *_args, **_kwargs: _Response(204),
    )
    empty = await coordinator._fetch_and_save_tile("http://martin/tile", target, semaphore)
    assert empty.outcome == "generated_empty"
    assert not target.exists()
    assert target.with_suffix(".pbf.empty").read_bytes() == VALID_EMPTY_MARKER

    def not_found(*_args, **_kwargs):
        raise urllib.error.HTTPError("http://martin/missing", 404, "missing", {}, None)

    missing_target = tmp_path / "admin-mvt/source/0/0/1.pbf"
    monkeypatch.setattr("smart_capex_api.materialize.urllib.request.urlopen", not_found)
    missing = await coordinator._fetch_and_save_tile(
        "http://martin/missing", missing_target, semaphore
    )
    assert missing.outcome == "failed"
    assert not missing_target.exists()
    assert not missing_target.with_suffix(".pbf.empty").exists()


def test_manifest_rejects_missing_or_truncated_inventory(tmp_path):
    coordinator = MaterializationCoordinator(cache_dir=str(tmp_path))
    product = ProductAccounting("example", 1)
    product.generated = 1
    product.success_data = 1
    product.storage_size = 5
    product.inventory = [{"path": "tile.png", "kind": "data", "size": 5}]
    assert coordinator._validate_manifest_product(product.to_manifest()) is False
    (tmp_path / "tile.png").write_bytes(b"")
    assert coordinator._validate_manifest_product(product.to_manifest()) is False


def test_semantic_identity_change_removes_only_stale_generated_namespaces(tmp_path):
    coordinator = MaterializationCoordinator(cache_dir=str(tmp_path))
    admin_tile = tmp_path / "admin-mvt/stage2-governorates/0/0/0.pbf"
    legacy_tile = tmp_path / "rasters/rasters/legacy/0/0/0.png"
    retained_tile = tmp_path / "rasters/current/0/0/0.png"
    for path in (admin_tile, legacy_tile, retained_tile):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"generated")
    (tmp_path / "manifest.json").write_text(
        json.dumps(
            {
                "materializer_version": MATERIALIZER_VERSION - 1,
                "catalog_revision": "old",
            }
        ),
        encoding="utf-8",
    )

    coordinator._remove_stale_prepared_namespaces("new")

    assert not admin_tile.exists()
    assert not legacy_tile.exists()
    assert retained_tile.exists()


def test_render_plan_comes_from_catalog_and_records_full_identity():
    row = {
        "id": "stage4-ghsl-smod-2025-v2",
        "dataset_version_id": "dataset-v1",
        "uri": "s3://approved/smod.tif",
        "checksum_sha256": "a" * 64,
        "crs": "ESRI:54009",
        "metadata": {
            "materializer_version": "3",
            "render_profile_version": "7",
            "mask_version": "tunisia-v2",
            "render_metadata": {
                "resampling": "nearest",
                "colormap": {"10": "#0077b6", "30": "#d90429"},
            },
        },
    }
    plan = raster_render_plan_from_catalog(
        row,
        overlay_id="ghsl-smod-2025",
        prepared_zoom_range=(0, 9),
        display_zoom_range=(0, 12),
    )
    assert plan.prepared_zoom_range == (0, 9)
    assert plan.display_zoom_range == (0, 12)
    assert plan.source_checksum == "a" * 64
    assert plan.render_profile_version == "7"
    assert "%230077b6" not in plan.query_string
    assert "colormap=" in plan.query_string


def test_population_interval_render_plan_preserves_zero_and_real_nodata():
    row = {
        "id": "stage4-ghsl-pop-2025-v1",
        "dataset_version_id": "dataset-v1",
        "uri": "s3://approved/pop.tif",
        "checksum_sha256": "b" * 64,
        "crs": "ESRI:54009",
        "metadata": {
            "render_profile_version": "3",
            "render_metadata": {
                "legend_range": [0, 60],
                "resampling": "bilinear",
                "nodata": -200,
                "colormap": [
                    [[0, 0.000000001], [0, 0, 0, 0]],
                    [[0.000000001, 1000], "#fde725"],
                ],
            },
        },
    }
    plan = raster_render_plan_from_catalog(
        row,
        overlay_id="ghsl-pop-2025",
        prepared_zoom_range=(0, 11),
        display_zoom_range=(0, 14),
    )
    assert "nodata=-200" in plan.query_string
    assert "rescale=" not in plan.query_string
    assert "colormap=" in plan.query_string
    assert plan.render_profile["colormap"][0][1] == [0, 0, 0, 0]


@pytest.mark.asyncio
async def test_required_upstream_failure_cannot_report_ready(monkeypatch, tmp_path):
    coordinator = MaterializationCoordinator(cache_dir=str(tmp_path))

    async def unavailable():
        return False

    monkeypatch.setattr(coordinator, "_wait_for_upstream_services", unavailable)
    await coordinator._run_materialization(None)
    assert coordinator.state == "FAILED"
    assert coordinator.stage_statuses["VERIFYING_ARTIFACTS"] == "failed"
    manifest = json.loads((tmp_path / "manifest.json").read_text())
    assert manifest["status"] == "failed"
