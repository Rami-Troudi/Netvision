import httpx


def test_live_ready_catalog_and_spatial_paths() -> None:
    with httpx.Client(base_url="http://localhost:8000", timeout=10) as client:
        assert client.get("/health/live").json()["status"] == "ok"
        ready = client.get("/health/ready")
        assert ready.status_code == 200
        assert ready.json()["services"]["postgres"] == "ok"

        catalog = client.get("/api/v1/catalog")
        assert catalog.status_code == 200
        payload = catalog.json()
        stage1 = next(
            dataset
            for dataset in payload["datasets"]
            if dataset["id"] == "stage1.synthetic.diagnostic"
        )
        artifacts = stage1["versions"][0]["artifacts"]
        raster = next(item for item in artifacts if item["artifact_type"] == "cog")
        assert len(raster["checksum_sha256"]) == 64

        spatial = client.get("/api/v1/spatial-smoke")
        assert spatial.status_code == 200
        assert spatial.json()["feature_count"] == 3


def test_network_inventory_uses_revision_aware_http_caching() -> None:
    with httpx.Client(
        base_url="http://localhost:8000",
        timeout=20,
        headers={"Accept-Encoding": "gzip"},
    ) as client:
        first = client.get("/api/v1/network/sites")
        assert first.status_code == 200
        assert first.headers["etag"].startswith('"network-sites-')
        assert first.headers["cache-control"] == "private, no-store"
        assert first.headers.get("content-encoding") == "gzip"
        assert len(first.json()["features"]) > 0

        second = client.get(
            "/api/v1/network/sites",
            headers={"If-None-Match": first.headers["etag"]},
        )
        assert second.status_code == 304
        assert second.content == b""
        assert second.headers["etag"] == first.headers["etag"]


def test_network_inventory_uses_one_global_snapshot_month_and_structured_fields() -> None:
    with httpx.Client(base_url="http://localhost:8000", timeout=20) as client:
        latest = client.get("/api/v1/network/sites")
        assert latest.status_code == 200
        payload = latest.json()
        assert payload["snapshot_month"]
        assert payload["available_snapshot_months"]
        assert all(
            feature["properties"]["snapshot_month"] == payload["snapshot_month"]
            for feature in payload["features"]
        )
        assert "filter_options" in payload
        if payload["features"]:
            properties = payload["features"][0]["properties"]
            assert "technology_flags" in properties
            assert "band_counts" in properties
            assert "infrastructure_attributes" in properties
            assert "frequency_layers" not in properties
            assert "transmission" not in properties
            if "coverage_artifact_id" not in payload:
                assert "coverage_range_m" not in properties

        explicit_month = payload["available_snapshot_months"][0]
        selected = client.get(f"/api/v1/network/sites?month={explicit_month}")
        assert selected.status_code == 200
        selected_payload = selected.json()
        assert selected_payload["snapshot_month"].startswith(explicit_month)
        assert all(
            feature["properties"]["snapshot_month"].startswith(explicit_month)
            for feature in selected_payload["features"]
        )
