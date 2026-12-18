"""Opt-in proof of the synthetic PostGIS -> Martin -> API operational path.

This test never runs against production data by default. When explicitly enabled,
it inserts two clearly synthetic rows, exercises the live services, and removes
them in a finally block.
"""
import os
import uuid

import asyncpg
import httpx
import pytest

pytestmark = pytest.mark.skipif(
    os.getenv("RUN_OPERATIONAL_INTEGRATION") != "1",
    reason="opt-in synthetic operational integration test",
)


@pytest.mark.asyncio
async def test_synthetic_operational_rows_reach_api_and_martin():
    database_url = os.getenv(
        "DATABASE_URL",
        "postgresql://smart_capex:stage1_local_only@localhost:5432/smart_capex",
    )
    api_url = os.getenv("API_BASE_URL", "http://localhost:8000")
    martin_url = os.getenv("MARTIN_BASE_URL", "http://localhost:3000")
    revision = f"synthetic-integration-{uuid.uuid4().hex[:12]}"
    site_ids = [uuid.uuid4(), uuid.uuid4()]
    connection = await asyncpg.connect(database_url)
    try:
        await connection.executemany(
            """
            INSERT INTO stage4.operational_site (
                id, name, infrastructure_type, technology_code,
                operational_status_code, capacity, utilization_pct,
                investment_priority, project_reference, elevation_m,
                dataset_revision, updated_at, geom
            ) VALUES (
                $1, $2, 'synthetic-test-site', $3, $4, $5, $6, $7,
                'TEST-ONLY', $8, $9, now(), ST_SetSRID(ST_Point($10, $11), 4326)
            )
            """,
            [
                (
                    site_ids[0], "Synthetic test site A", 4, 0, 100.0, 40.0, 1,
                    30.0, revision, 10.18, 36.80,
                ),
                (
                    site_ids[1], "Synthetic test site B", 5, 1, 250.0, 80.0, 3,
                    31.0, revision, 10.20, 36.81,
                ),
            ],
        )
        async with httpx.AsyncClient(timeout=20) as client:
            metadata = await client.get(f"{api_url}/api/v1/evidence/sites")
            assert metadata.status_code == 200
            payload = metadata.json()
            assert payload["status"] == "available"
            assert payload["feature_count"] >= 2
            assert "rev=" in payload["raw_tile_url"]
            assert payload["raw_tile_url"] != payload["aggregate_tile_url"]

            detail = await client.get(f"{api_url}/api/v1/sites/{site_ids[0]}")
            assert detail.status_code in (403, 503)

            # z8 aggregate and z9 raw tiles cover Tunis and exercise both views.
            raw_tile = await client.get(f"{martin_url}/operational-sites-v1/9/270/199")
            aggregate_tile = await client.get(
                f"{martin_url}/operational-site-aggregates-v1/8/135/99"
            )
            assert raw_tile.status_code == 200 and len(raw_tile.content) > 0
            assert aggregate_tile.status_code == 200 and len(aggregate_tile.content) > 0
    finally:
        await connection.execute(
            "DELETE FROM stage4.operational_site WHERE id = ANY($1::uuid[])", site_ids
        )
        await connection.close()
