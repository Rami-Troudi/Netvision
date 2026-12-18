from __future__ import annotations

import asyncio
import json
from datetime import date
from types import SimpleNamespace

from smart_capex_api.main import get_tunisia_display_boundary


class _Connection:
    async def fetchrow(self, query: str) -> dict[str, object]:
        assert "FROM stage2.admin_national_boundary" in query
        assert "WHERE country_code = 'TN'" in query
        return {
            "geometry": json.dumps(
                {
                    "type": "MultiPolygon",
                    "coordinates": [[[[7.0, 33.0], [8.0, 33.0], [8.0, 34.0], [7.0, 33.0]]]],
                }
            ),
            "source_relation_id": 192757,
            "source_snapshot_date": date(2026, 8, 31),
            "source_provider": "Geofabrik OSM relation audit",
        }


class _Acquire:
    def __init__(self, connection: _Connection) -> None:
        self.connection = connection

    async def __aenter__(self) -> _Connection:
        return self.connection

    async def __aexit__(self, *_: object) -> None:
        return None


class _Pool:
    def __init__(self) -> None:
        self.connection = _Connection()

    def acquire(self) -> _Acquire:
        return _Acquire(self.connection)


def test_tunisia_display_boundary_uses_provenance_bearing_national_geometry() -> None:
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=_Pool())))

    result = asyncio.run(get_tunisia_display_boundary(request))

    feature = result["features"][0]
    assert feature["geometry"]["type"] == "MultiPolygon"
    assert feature["properties"] == {
        "name": "Tunisia national boundary",
        "authority": "community_mapped_osm",
        "source_relation_id": 192757,
        "source_snapshot_date": "2026-08-31",
        "source_provider": "Geofabrik OSM relation audit",
    }
