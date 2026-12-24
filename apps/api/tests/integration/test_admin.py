"""The areas of the map, on a running NetVision with the map data."""

import os

import httpx

API = os.environ.get("NETVISION_API", "http://localhost:8000")


def test_an_area_is_found_by_name_and_by_place() -> None:
    with httpx.Client(base_url=f"{API}/api/v1/admin", timeout=20) as client:
        for name in ("Tunis", "Sfax", "Sousse", "Tataouine"):
            assert client.get("/search", params={"q": name}).json()["results"], name
        found = client.get("/coordinate", params={"lon": 10.18, "lat": 36.8}).json()["results"]
        assert {"governorate", "delegation"} <= {unit["admin_level"] for unit in found}
        focus = client.get(f"/{found[0]['code']}/focus")
        assert focus.status_code == 200
