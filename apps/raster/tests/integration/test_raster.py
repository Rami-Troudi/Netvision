import os

import httpx


def test_controlled_cog_info_statistics_and_tile() -> None:
    params = {"artifact": "stage1-quadrants-cog-v1"}
    base_url = os.getenv("RASTER_BASE_URL", "http://localhost:8001")
    with httpx.Client(base_url=base_url, timeout=20) as client:
        assert client.get("/health/ready").status_code == 200

        info = client.get("/cog/info", params=params)
        assert info.status_code == 200
        assert info.json()["dtype"] == "uint8"

        statistics = client.get("/cog/statistics", params=params)
        assert statistics.status_code == 200
        values = statistics.json()["b1"]
        assert values["min"] == 10
        assert values["max"] == 40

        tile = client.get(
            "/cog/tiles/WebMercatorQuad/10/540/399.png",
            params=params,
        )
        assert tile.status_code in (200, 204)
        if tile.status_code == 200:
            assert tile.headers["content-type"] == "image/png"
