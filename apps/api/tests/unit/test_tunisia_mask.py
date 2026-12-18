import json
from types import SimpleNamespace

import pytest

from smart_capex_api.main import get_tunisia_boundary, get_tunisia_mask


class FakeRedis:
    def __init__(self):
        self.read_key = None
        self.write = None

    async def get(self, key):
        self.read_key = key
        return None

    async def set(self, key, value, ex):
        self.write = (key, json.loads(value), ex)


class FakeConnection:
    def __init__(self):
        self.query = None

    async def fetchval(self, query):
        self.query = query
        return json.dumps(
            {
                "type": "Polygon",
                "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
            }
        )


class FakeAcquire:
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
        return FakeAcquire(self.connection)


@pytest.mark.asyncio
async def test_tunisia_mask_uses_valid_filled_geometry_and_preserves_response_contract():
    connection = FakeConnection()
    redis = FakeRedis()
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(pool=FakePool(connection), redis=redis))
    )

    result = await get_tunisia_mask(request)

    assert result["type"] == "FeatureCollection"
    assert len(result["features"]) == 1
    assert result["features"][0]["properties"] == {
        "name": "Outside Tunisia Inverted Mask",
        "authority": "provisional_derived",
    }
    assert "ST_MakeValid(ST_Union(geom))" in connection.query
    assert "ST_MakePolygon(ST_ExteriorRing(geom))" in connection.query
    assert "ST_SimplifyPreserveTopology" in connection.query
    assert "ST_Simplify(" not in connection.query
    assert redis.read_key == "smart_capex:evidence:tunisia_mask_v3"
    assert redis.write == (redis.read_key, result, 86400)


@pytest.mark.asyncio
async def test_tunisia_processing_boundary_uses_the_same_filled_geometry():
    connection = FakeConnection()
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(pool=FakePool(connection)))
    )

    result = await get_tunisia_boundary(request)

    assert result["type"] == "FeatureCollection"
    assert result["features"][0]["properties"]["authority"] == "provisional_derived"
    assert result["features"][0]["geometry"]["type"] == "Polygon"
    assert "ST_MakePolygon(ST_ExteriorRing(geom))" in connection.query
