"""Publish precomputed Phase-2 zonal summaries; never computes rasters on API clicks."""

import argparse
import asyncio
import json
from pathlib import Path

import asyncpg


async def publish(database_url: str, manifest_path: Path) -> int:
    manifest_text = await asyncio.to_thread(manifest_path.read_text, encoding="utf-8")
    payload = json.loads(manifest_text)
    revision = str(payload["dataset_revision"])
    source = payload.get("source", {})
    if (
        not source.get("dataset_id")
        or not source.get("artifact_id")
        or not source.get("checksum_sha256")
    ):
        raise ValueError(
            "summary manifest must identify the governed source dataset, artifact and checksum"
        )
    rows = payload.get("metrics", [])
    connection = await asyncpg.connect(database_url)
    try:
        async with connection.transaction():
            for row in rows:
                await connection.execute(
                    """
                    INSERT INTO stage4.territorial_summary_metric (
                      admin_code, metric_id, label, value, unit, authority_category,
                      dataset, theme, reference_date, dataset_revision, limitation, map_overlay_id,
                      dataset_id, artifact_id, source_artifact_checksum, summary_schema_version,
                      derivation_version, value_status, expected_source_units,
                      contributing_source_units, missing_source_units,
                      coverage_ratio, dimensions, generated_at
                    ) VALUES (
                      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
                      $17,$18,$19,$20,$21,$22,$23,
                      COALESCE($24::timestamptz, now())
                    )
                    ON CONFLICT (admin_code, metric_id, dataset_revision) DO UPDATE SET
                      label=EXCLUDED.label, value=EXCLUDED.value, unit=EXCLUDED.unit,
                      theme=EXCLUDED.theme, limitation=EXCLUDED.limitation,
                      map_overlay_id=EXCLUDED.map_overlay_id,
                      dataset_id=EXCLUDED.dataset_id, artifact_id=EXCLUDED.artifact_id,
                      source_artifact_checksum=EXCLUDED.source_artifact_checksum,
                      summary_schema_version=EXCLUDED.summary_schema_version,
                      derivation_version=EXCLUDED.derivation_version,
                      value_status=EXCLUDED.value_status,
                      expected_source_units=EXCLUDED.expected_source_units,
                      contributing_source_units=EXCLUDED.contributing_source_units,
                      missing_source_units=EXCLUDED.missing_source_units,
                      dimensions=EXCLUDED.dimensions,
                      coverage_ratio=EXCLUDED.coverage_ratio, generated_at=EXCLUDED.generated_at
                    """,
                    row["admin_code"],
                    row["metric_id"],
                    row["label"],
                    row.get("value"),
                    row.get("unit"),
                    row["authority_category"],
                    row["dataset"],
                    row.get("theme", "territory"),
                    row.get("reference_date"),
                    revision,
                    row.get("limitation"),
                    row.get("map_overlay_id"),
                    source["dataset_id"],
                    source["artifact_id"],
                    source["checksum_sha256"],
                    payload.get("summary_schema_version", "v2"),
                    payload.get("derivation_version", "territorial-summary-v2"),
                    row.get("value_status", "available"),
                    row.get("expected_source_units"),
                    row.get("contributing_source_units"),
                    row.get("missing_source_units"),
                    row.get("coverage_ratio"),
                    json.dumps(row.get("dimensions"))
                    if row.get("dimensions") is not None
                    else None,
                    row.get("generated_at") or payload.get("generated_at"),
                )
    finally:
        await connection.close()
    return len(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="Publish precomputed territorial summary metrics")
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--database-url", required=True)
    args = parser.parse_args()
    count = asyncio.run(publish(args.database_url, args.manifest))
    print(f"Published {count} territorial summary metrics")


if __name__ == "__main__":
    main()
