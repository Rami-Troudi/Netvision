import asyncio
from types import SimpleNamespace

import asyncpg
from fastapi import Response

from smart_capex_api import v3_routes

SITE = {"site_id": "A", "imada": "TN111111", "delegation": "TN1111", "governorate": "TN11"}
UNIT = {"code": "TN11", "name_fr": "Alpha", "admin_level": "governorate", "parent_code": None}


class Pool:
    def __init__(self, missing: bool = False) -> None:
        self.missing = missing

    async def fetchrow(self, _sql: str, *_args: object) -> dict[str, str]:
        return {"dataset_revision": "r1"}

    async def fetch(self, sql: str, *_args: object) -> list[dict]:
        if self.missing:
            raise asyncpg.UndefinedTableError("stage2.admin_unit")
        return [SITE] if "netvision_v3.site" in sql else [UNIT]


def call(pool: Pool) -> dict:
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
    return asyncio.run(v3_routes.v3_console_areas(request, Response()))


def test_sites_carry_their_three_area_codes() -> None:
    payload = call(Pool())
    assert payload["available"] is True
    assert payload["sites"] == {"A": ["TN11", "TN1111", "TN111111"]}
    assert payload["units"] == [["TN11", "Alpha", "governorate", None]]


def test_missing_boundaries_are_reported_not_failed() -> None:
    payload = call(Pool(missing=True))
    assert payload == {"dataset_revision": "r1", "available": False, "sites": {}, "units": []}
