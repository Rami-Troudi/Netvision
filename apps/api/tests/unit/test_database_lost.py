"""The routes outside /api/v1/v3 must also name the database when it is the cause."""

from types import SimpleNamespace

import asyncpg
import pytest
from fastapi.testclient import TestClient

from smart_capex_api.main import app


class Pool:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error

    async def _answer(self, *_: object) -> None:
        if self.error:
            raise self.error

    fetch = fetchrow = fetchval = _answer

    def acquire(self) -> "Pool":
        return self

    async def __aenter__(self) -> "Pool":
        return self

    async def __aexit__(self, *_: object) -> None:
        return None


@pytest.fixture
def client(monkeypatch) -> TestClient:
    # Without "with", the start-up of the app does not run.
    monkeypatch.setattr(app.state, "redis", None, raising=False)
    monkeypatch.setattr(app.state, "settings", SimpleNamespace(), raising=False)
    monkeypatch.setattr(app.state, "pool", None, raising=False)
    return TestClient(app, raise_server_exceptions=False)


ROUTES = ("evidence/tunisia-boundary", "evidence/tunisia-mask", "network/sites")


@pytest.mark.parametrize("route", ROUTES)
@pytest.mark.parametrize(
    "error",
    [ConnectionRefusedError(111, "10.0.0.1"), asyncpg.AdminShutdownError("stop"), TimeoutError()],
)
def test_lost_database_is_a_503(client: TestClient, route: str, error: Exception) -> None:
    app.state.pool = Pool(error)
    response = client.get(f"/api/v1/{route}")
    assert response.status_code == 503
    assert response.json()["error"]["service"] == "postgres"
    assert "10.0.0.1" not in response.text


def test_other_errors_stay_a_500(client: TestClient) -> None:
    app.state.pool = Pool(FileNotFoundError(2, "no such file", "x"))
    assert client.get("/api/v1/network/sites").status_code == 500


@pytest.mark.parametrize("route", ROUTES[:2])
def test_no_boundaries_is_a_503_with_the_reason(client: TestClient, route: str) -> None:
    app.state.pool = Pool()
    response = client.get(f"/api/v1/{route}")
    assert response.status_code == 503
    assert "boundaries" in response.json()["detail"]
