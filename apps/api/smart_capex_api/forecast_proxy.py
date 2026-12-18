"""Thin server-side proxy to the forecast lab API.

The map never talks to forecast-api from the browser: all calls go through
these helpers so internal DNS, timeouts, and no-data honesty stay server-side.
A forecast backend without built artifacts (STATUS != ok) surfaces as 503,
never as fabricated numbers.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass

FORECAST_TIMEOUT_SECONDS = 10
# Compute endpoints spawn a Python worker per request upstream (pandas import +
# full panel scan), so their latency swings widely; give them headroom.
FORECAST_COMPUTE_TIMEOUT_SECONDS = 45
FORECAST_VALID_CAPS = ("max", "p99", "p95", "p90")
FORECAST_VALID_KPIS = ("traffic", "prb_dl", "thrput_dl", "nsa_users", "per_user_debit")


@dataclass
class ForecastUnavailable(Exception):
    """Raised when the forecast backend cannot serve a request."""

    status_code: int = 503
    detail: str = "forecast service unavailable"


def build_url(base_url: str, path: str, params: dict[str, object]) -> str:
    query = urllib.parse.urlencode(
        {key: value for key, value in params.items() if value is not None}
    )
    url = f"{base_url.rstrip('/')}{path}"
    return f"{url}?{query}" if query else url


def _read_json(response: object) -> object:
    raw = response.read()  # type: ignore[union-attr]
    if not raw:
        raise ForecastUnavailable(detail="forecast service returned an empty response")
    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ForecastUnavailable(detail="forecast service returned invalid JSON") from exc


def fetch_json(
    base_url: str,
    path: str,
    params: dict[str, object] | None = None,
    timeout: int = FORECAST_TIMEOUT_SECONDS,
) -> object:
    """GET path on the forecast backend and return the decoded JSON payload."""
    url = build_url(base_url, path, params or {})
    request = urllib.request.Request(
        url, headers={"User-Agent": "SmartCapEx-Map-Forecast-Proxy/1.0"}
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status = getattr(response, "status", 200)
            if status == 503:
                raise ForecastUnavailable(detail="forecast data unavailable (no built artifacts)")
            if status != 200:
                raise ForecastUnavailable(
                    status_code=502, detail=f"forecast service error (HTTP {status})"
                )
            return _read_json(response)
    except urllib.error.HTTPError as http_err:
        if http_err.code == 503:
            raise ForecastUnavailable(
                detail="forecast data unavailable (no built artifacts)"
            ) from http_err
        raise ForecastUnavailable(
            status_code=502, detail=f"forecast service error (HTTP {http_err.code})"
        ) from http_err
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise ForecastUnavailable(detail="forecast service unreachable") from exc


def validate_history_params(site: str, hours: int) -> tuple[str, int]:
    site = (site or "").strip()
    if not site:
        raise ForecastUnavailable(status_code=400, detail="query parameter 'site' is required")
    return site, validate_hours(hours)


def validate_hours(hours: int) -> int:
    if not 1 <= hours <= 1488:
        raise ForecastUnavailable(
            status_code=400, detail="query parameter 'hours' must be between 1 and 1488"
        )
    return hours


def validate_forecast_params(steps: int, cap: str) -> tuple[int, str]:
    if not 1 <= steps <= 5:
        raise ForecastUnavailable(
            status_code=400, detail="query parameter 'steps' must be between 1 and 5"
        )
    if cap not in FORECAST_VALID_CAPS:
        raise ForecastUnavailable(
            status_code=400,
            detail=f"query parameter 'cap' must be one of {', '.join(FORECAST_VALID_CAPS)}",
        )
    return steps, cap


def validate_kpi(kpi: str) -> str:
    kpi = (kpi or "traffic").strip()
    if kpi not in FORECAST_VALID_KPIS:
        raise ForecastUnavailable(
            status_code=400,
            detail=f"query parameter 'kpi' must be one of {', '.join(FORECAST_VALID_KPIS)}",
        )
    return kpi
