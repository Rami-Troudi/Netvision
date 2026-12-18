import io
import json
import urllib.error

import pytest

from smart_capex_api.forecast_proxy import (
    FORECAST_VALID_CAPS,
    ForecastUnavailable,
    build_url,
    fetch_json,
    validate_forecast_params,
    validate_history_params,
)


class _FakeResponse:
    def __init__(self, payload: bytes, status: int = 200):
        self._payload = payload
        self.status = status

    def read(self) -> bytes:
        return self._payload

    def __enter__(self) -> "_FakeResponse":
        return self

    def __exit__(self, *args: object) -> None:
        return None


def test_build_url_skips_none_params():
    assert build_url("http://x:4001/", "/api/sites", {}) == "http://x:4001/api/sites"
    url = build_url("http://x:4001", "/api/history", {"site": "DEMO_0000", "hours": 168, "x": None})
    assert url == "http://x:4001/api/history?site=DEMO_0000&hours=168"


def test_validate_history_params():
    assert validate_history_params(" DEMO_0000 ", 168) == ("DEMO_0000", 168)
    with pytest.raises(ForecastUnavailable) as exc:
        validate_history_params("", 168)
    assert exc.value.status_code == 400
    with pytest.raises(ForecastUnavailable) as exc:
        validate_history_params("DEMO_0000", 2000)
    assert exc.value.status_code == 400


def test_validate_forecast_params():
    assert validate_forecast_params(5, "p99") == (5, "p99")
    with pytest.raises(ForecastUnavailable):
        validate_forecast_params(0, "max")
    with pytest.raises(ForecastUnavailable):
        validate_forecast_params(3, "median")
    assert set(FORECAST_VALID_CAPS) == {"max", "p99", "p95", "p90"}


def test_fetch_json_success(monkeypatch: pytest.MonkeyPatch):
    payload = {"sites": []}
    monkeypatch.setattr(
        "urllib.request.urlopen",
        lambda *a, **k: _FakeResponse(json.dumps(payload).encode()),
    )
    assert fetch_json("http://x:4001", "/api/sites", {}) == payload


def test_fetch_json_propagates_no_data_as_503(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(
        "urllib.request.urlopen",
        lambda *a, **k: _FakeResponse(b"{}", status=503),
    )
    with pytest.raises(ForecastUnavailable) as exc:
        fetch_json("http://x:4001", "/api/sites", {})
    assert exc.value.status_code == 503


def test_fetch_json_unreachable(monkeypatch: pytest.MonkeyPatch):
    def _raise(*args: object, **kwargs: object) -> object:
        raise urllib.error.URLError("refused")

    monkeypatch.setattr("urllib.request.urlopen", _raise)
    with pytest.raises(ForecastUnavailable) as exc:
        fetch_json("http://x:4001", "/api/sites", {})
    assert exc.value.status_code == 503


def test_fetch_json_invalid_json(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(
        "urllib.request.urlopen", lambda *a, **k: _FakeResponse(b"not-json")
    )
    with pytest.raises(ForecastUnavailable):
        fetch_json("http://x:4001", "/api/sites", {})


def test_fetch_json_empty_body(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(
        "urllib.request.urlopen", lambda *a, **k: _FakeResponse(b"")
    )
    with pytest.raises(ForecastUnavailable):
        fetch_json("http://x:4001", "/api/sites", {})


def test_fetch_json_http_error_mapping(monkeypatch: pytest.MonkeyPatch):
    def _raise(*args: object, **kwargs: object) -> object:
        raise urllib.error.HTTPError(
            "http://x:4001/api/sites", 500, "boom", {}, io.BytesIO(b"")
        )

    monkeypatch.setattr("urllib.request.urlopen", _raise)
    with pytest.raises(ForecastUnavailable) as exc:
        fetch_json("http://x:4001", "/api/sites", {})
    assert exc.value.status_code == 502
