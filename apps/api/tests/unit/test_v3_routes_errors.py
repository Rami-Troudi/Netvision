"""Bad input and database trouble must give a clear 4xx or 503, never a 500."""

import asyncio
from types import SimpleNamespace

import asyncpg
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from smart_capex_api import infrastructure
from smart_capex_api.errors import ServiceFailure
from smart_capex_api.main import service_failure_handler
from smart_capex_api.v3_routes import router


class Pool:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.calls: list[tuple[str, tuple]] = []

    async def fetchrow(self, sql: str, *args: object) -> dict | None:
        self.calls.append((sql, args))
        if self.error:
            raise self.error
        if "active_dataset" in sql:
            return {"dataset_revision": "r1", "is_synthetic": True}
        return None

    async def fetchval(self, sql: str, *args: object) -> int:
        self.calls.append((sql, args))
        return 0

    async def fetch(self, sql: str, *args: object) -> list:
        self.calls.append((sql, args))
        return []


def client(pool: object) -> TestClient:
    app = FastAPI()
    app.router.routes.extend(router.routes)
    app.add_exception_handler(ServiceFailure, service_failure_handler)
    app.state.pool = pool
    app.state.settings = SimpleNamespace(capex_model_dir="")
    return TestClient(app, raise_server_exceptions=False)


@pytest.mark.parametrize(
    "error",
    [
        ConnectionRefusedError(111, "Connect call failed ('10.0.0.1', 5432)"),
        OSError("Multiple exceptions: [Errno 111] ..."),
        TimeoutError(),
        asyncpg.ConnectionDoesNotExistError("connection was closed in the middle of operation"),
        asyncpg.AdminShutdownError("terminating connection"),
        asyncpg.CannotConnectNowError("the database system is starting up"),
        asyncpg.TooManyConnectionsError("sorry, too many clients already"),
        asyncpg.InterfaceError("connection is closed"),
    ],
)
def test_lost_database_is_a_503_without_details(error: Exception) -> None:
    response = client(Pool(error)).get("/api/v1/v3/summary")
    assert response.status_code == 503
    assert response.json()["error"]["service"] == "postgres"
    assert "10.0.0.1" not in response.text and "Error" not in response.text


def test_no_dataset_is_a_503_with_the_reason() -> None:
    response = client(Pool(asyncpg.UndefinedTableError("netvision_v3"))).get("/api/v1/v3/summary")
    assert response.status_code == 503
    assert "NetVision V3" in response.json()["detail"]


def test_programming_errors_are_not_reported_as_a_lost_database() -> None:
    for error in (FileNotFoundError(2, "no such file", "x"), asyncpg.DataError("bad argument")):
        assert client(Pool(error)).get("/api/v1/v3/summary").status_code == 500


@pytest.mark.parametrize("body", ["NaN", "Infinity", "-Infinity", "1e999", '"\\ud800"'])
def test_numbers_json_cannot_write_are_a_422(body: str) -> None:
    response = client(Pool()).post(
        "/api/v1/v3/cells/A/simulate",
        content=f'{{"action_id": "add_sector", "share": {body}}}',
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body", "share"]


def test_null_characters_are_a_422() -> None:
    error = asyncpg.CharacterNotInRepertoireError("invalid byte sequence")
    assert client(Pool(error)).get("/api/v1/v3/cells/%00").status_code == 422


def test_huge_offset_is_a_422() -> None:
    url = "/api/v1/v3/recommendations?offset=99999999999999999999"
    assert client(Pool()).get(url).status_code == 422


def test_search_takes_every_character_literally() -> None:
    pool = Pool()
    assert client(pool).get("/api/v1/v3/recommendations", params={"q": "a\\b%_"}).status_code == 200
    assert pool.calls[-1][1][-1] == r"%a\\b\%\_%"


def test_recommendation_pages_have_a_total_order() -> None:
    pool = Pool()
    client(pool).get("/api/v1/v3/recommendations")
    order = pool.calls[-1][0].split("ORDER BY")[1]
    assert "r.cell_key" in order


async def test_first_requests_together_open_one_pool(monkeypatch) -> None:
    opened = []

    async def slow_pool(_settings: object) -> object:
        await asyncio.sleep(0.01)
        opened.append(object())
        return opened[-1]

    monkeypatch.setattr(infrastructure, "database_pool", slow_pool)
    state = SimpleNamespace(pool=None, settings=None)
    pools = await asyncio.gather(*(infrastructure.shared_pool(state) for _ in range(8)))
    assert len(opened) == 1 and set(map(id, pools)) == {id(opened[0])}


async def test_pool_is_retried_after_a_failure(monkeypatch) -> None:
    results = [OSError("down"), object()]

    async def flaky_pool(_settings: object) -> object:
        result = results.pop(0)
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(infrastructure, "database_pool", flaky_pool)
    state = SimpleNamespace(pool=None, settings=None)
    with pytest.raises(ServiceFailure):
        await infrastructure.shared_pool(state)
    assert await infrastructure.shared_pool(state) is state.pool
