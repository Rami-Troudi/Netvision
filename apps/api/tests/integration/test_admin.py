import httpx


def test_admin_search_detail_coordinate_and_representative_areas() -> None:
    with httpx.Client(base_url="http://localhost:8000", timeout=20) as client:
        representative_queries = [
            "Tunis",
            "Sfax",
            "Sousse",
            "Kasserine",
            "Gafsa",
            "Le Kef",
            "Tozeur",
            "Kebili",
            "Tataouine",
        ]
        for query in representative_queries:
            response = client.get("/api/v1/admin/search", params={"q": query})
            assert response.status_code == 200
            results = response.json()["results"]
            assert results, query
            detail = client.get(f"/api/v1/admin/{results[0]['code']}")
            assert detail.status_code == 200, query
            assert detail.json()["geometry_status"] == "provisional_derived", query
            assert detail.json()["reconciliation_status"] == "provisional_reconciled", query
            assert len(detail.json()["bbox"]) == 4, query

        search = client.get("/api/v1/admin/search", params={"q": "Sfax"}).json()
        unit = search["results"][0]
        assert unit["geometry_status"] == "provisional_derived"
        assert unit["reconciliation_status"] == "provisional_reconciled"
        assert len(unit["bbox"]) == 4
        detail = client.get(f"/api/v1/admin/{unit['code']}")
        assert detail.status_code == 200
        assert detail.json()["code"] == unit["code"]

        coordinate = client.get("/api/v1/admin/coordinate", params={"lon": 10.1815, "lat": 36.8065})
        assert coordinate.status_code == 200
        levels = {item["admin_level"] for item in coordinate.json()["results"]}
        assert "governorate" in levels
        assert "delegation" in levels
        assert "imada" in levels


def test_admin_input_validation_and_missing_unit() -> None:
    with httpx.Client(base_url="http://localhost:8000", timeout=10) as client:
        assert client.get("/api/v1/admin/search", params={"q": "x"}).status_code == 422
        coordinate = client.get("/api/v1/admin/coordinate", params={"lon": 181, "lat": 0})
        assert coordinate.status_code == 422
        assert client.get("/api/v1/admin/TN000000").status_code == 404
