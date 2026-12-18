import asyncio
import json
import os
from datetime import date
from pathlib import Path
from typing import Any

import asyncpg

SOURCE_NAME = "supplied tun_admin_boundaries.geojson.zip"
SOURCE_DATE = date(2022, 11, 15)
SOURCE_SHA256 = "0716809d4b18161c226978b53c39445ae506448e26073b2dcd67d4ba10cdf83e"
LEGACY_ADMIN_REVISION = "stage2-admin-2022-provisional-v1"
CURRENT_ADMIN_REVISION = "stage7-admin-rgph2024-reconciled-v1"

LEVELS = (
    ("governorate", "governorates.geojson", "adm2_pcode", "adm2_name", "adm2_name1", None),
    ("delegation", "delegations.geojson", "adm3_pcode", "adm3_name", "adm3_name1", "adm2_pcode"),
    ("imada", "imadas.geojson", "adm4_pcode", "adm4_name", "adm4_name1", "adm3_pcode"),
)

UPSERT_SQL = """
INSERT INTO stage2.admin_unit (
  code, name_fr, name_ar, admin_level, parent_code, geometry_status,
  source_name, source_date, provenance, geom, admin_revision, is_current,
  valid_from, geometry_provider, geometry_authority
)
VALUES (
  $1, $2, $3, $4, $5, 'provisional_derived', $6, $7::date, $8::jsonb,
  ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($9), 4326)), 3)),
  'stage2-admin-2022-provisional-v1', true, '2022-11-15',
  'supplied_2022_boundary_baseline', 'provisional_derived'
)
ON CONFLICT (code) DO UPDATE SET
  name_fr = EXCLUDED.name_fr,
  name_ar = EXCLUDED.name_ar,
  admin_level = EXCLUDED.admin_level,
  parent_code = EXCLUDED.parent_code,
  geometry_status = EXCLUDED.geometry_status,
  source_name = EXCLUDED.source_name,
  source_date = EXCLUDED.source_date,
  provenance = EXCLUDED.provenance,
  geom = EXCLUDED.geom,
  admin_revision = EXCLUDED.admin_revision,
  is_current = EXCLUDED.is_current,
  valid_from = EXCLUDED.valid_from,
  valid_to = NULL,
  geometry_provider = EXCLUDED.geometry_provider,
  geometry_authority = EXCLUDED.geometry_authority
"""


def records(path: Path, level: tuple[str, str, str, str, str, str | None]) -> list[tuple[Any, ...]]:
    admin_level, _, code_key, name_key, arabic_key, parent_key = level
    payload = json.loads(path.read_text())
    output: list[tuple[Any, ...]] = []
    for feature in payload["features"]:
        properties = feature["properties"]
        code = properties[code_key]
        provenance = {
            "source_archive_sha256": SOURCE_SHA256,
            "source_feature_code": code,
            "source_crs": "OGC:CRS84",
            "transformation": (
                "mapshaper 0.6.113 clean plus level-specific topology-preserving simplification"
            ),
            "authority_status": "provisional_derived",
        }
        output.append(
            (
                code,
                properties[name_key],
                properties.get(arabic_key),
                admin_level,
                properties.get(parent_key) if parent_key else None,
                SOURCE_NAME,
                SOURCE_DATE,
                json.dumps(provenance),
                json.dumps(feature["geometry"], separators=(",", ":")),
            )
        )
    return output


async def run() -> None:
    database_url = os.environ["DATABASE_URL"]
    data_dir = Path(os.environ.get("STAGE2_DATA_DIR", "/stage2-data"))
    connection = await asyncpg.connect(database_url)
    try:
        current_count = await connection.fetchval(
            """
            SELECT count(*) FROM stage2.admin_unit
            WHERE admin_revision = $1 AND is_current
            """,
            CURRENT_ADMIN_REVISION,
        )
        if current_count == 2385:
            print(
                "admin import: current Stage 7 revision already published; "
                "preserving it instead of restoring the legacy baseline"
            )
            return
        async with connection.transaction():
            for level in LEVELS:
                rows = records(data_dir / level[1], level)
                await connection.executemany(UPSERT_SQL, rows)
                codes = [row[0] for row in rows]
                await connection.execute(
                    """
                    DELETE FROM stage2.admin_unit
                    WHERE admin_level = $1 AND NOT (code = ANY($2::text[]))
                    """,
                    level[0],
                    codes,
                )
            invalid = await connection.fetchval(
                """
                SELECT count(*) FROM stage2.admin_unit
                WHERE NOT ST_IsValid(geom) OR ST_IsEmpty(geom)
                """
            )
            orphans = await connection.fetchval(
                """
                SELECT count(*) FROM stage2.admin_unit child
                LEFT JOIN stage2.admin_unit parent ON parent.code = child.parent_code
                WHERE child.parent_code IS NOT NULL AND parent.code IS NULL
                """
            )
            if invalid or orphans:
                raise RuntimeError(f"admin validation failed: invalid={invalid}, orphans={orphans}")
        counts = await connection.fetch(
            """
            SELECT admin_level, count(*) AS count
            FROM stage2.admin_unit GROUP BY admin_level ORDER BY admin_level
            """
        )
        print("admin import:", {row["admin_level"]: row["count"] for row in counts})
    finally:
        await connection.close()


if __name__ == "__main__":
    asyncio.run(run())
