from datetime import UTC, datetime

import pytest

from smart_capex_api.main import _RECENT_TELEMETRY, ingest_telemetry
from smart_capex_api.models import TelemetryBatch, TelemetryEvent


@pytest.mark.asyncio
async def test_browser_telemetry_drops_sensitive_and_high_cardinality_attributes():
    _RECENT_TELEMETRY.clear()
    batch = TelemetryBatch(
        events=[
            TelemetryEvent(
                name="privacy.probe",
                timestamp=datetime.now(UTC),
                build="test",
                attributes={
                    "zoom_band": "z7",
                    "overlay_id": "ghsl-pop-2025",
                    "latitude": 36.8,
                    "search_text": "private query",
                    "credentials": "must never be logged",
                },
            )
        ]
    )

    assert await ingest_telemetry(batch) == {"accepted": 1}
    assert _RECENT_TELEMETRY[-1]["attributes"] == {
        "zoom_band": "z7",
        "overlay_id": "ghsl-pop-2025",
    }
