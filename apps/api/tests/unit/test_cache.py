from smart_capex_api.infrastructure import cache_aside_json


class UnavailableRedis:
    async def get(self, _: str):
        raise ConnectionError("redis unavailable")


async def test_cache_outage_uses_primary_loader() -> None:
    async def loader():
        return [{"id": "authoritative-primary"}]

    result, state = await cache_aside_json(UnavailableRedis(), "key", 60, loader)
    assert result == [{"id": "authoritative-primary"}]
    assert state == "bypass"
