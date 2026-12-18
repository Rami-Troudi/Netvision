#!/usr/bin/env python3
"""Publish derived territorial density metrics from existing INS RGPH 2024 data.

Derives six metrics computable from the 13 existing acquired INS indicators:
  population_density_per_km2   - population_total / area_km2  (imada grain)
  household_density_per_km2    - households_total / area_km2  (imada grain)
  dwelling_density_per_km2     - dwellings_total / area_km2   (imada grain)
  persons_per_household        - population_total / households_total (imada grain)
  households_per_dwelling      - households_total / dwellings_total  (imada grain)
  dwelling_occupancy_rate      - dwellings_occupied / dwellings_total * 100 (imada grain)

All values are NULL-safe: division returns NULL when denominator is 0 or NULL.
Derivation version: stage7-derived-v1
"""

from __future__ import annotations

import argparse
import asyncio
import os
from datetime import datetime, timezone

import asyncpg

DERIVATION_VERSION = "stage7-derived-v1"
DATASET = "INS RGPH 2024 + current reconciled administrative geometry"
DATASET_REVISION = "ins-rgph2024-acquired-v1"
ADMIN_REVISION = "stage7-admin-rgph2024-reconciled-v1"
REFERENCE_DATE = "2024"


async def publish(db_url: str) -> int:
    conn = await asyncpg.connect(db_url)
    try:
        async with conn.transaction():
            # Pull the four imada-grain INS values and admin area together
            rows = await conn.fetch(
                """
                SELECT
                    a.code,
                    a.admin_level,
                    ST_Area(ST_Transform(a.geom, 32632)) / 1000000.0 AS area_km2,
                    MAX(v.value) FILTER (WHERE i.id = 'population_total')
                        AS population_total,
                    MAX(v.value) FILTER (WHERE i.id = 'households_total')
                        AS households_total,
                    MAX(v.value) FILTER (WHERE i.id = 'dwellings_total')
                        AS dwellings_total,
                    MAX(v.value) FILTER (WHERE i.id = 'dwellings_occupied')
                        AS dwellings_occupied
                FROM stage2.admin_unit a
                LEFT JOIN stage4.ins_value v
                  ON (v.admin_code = a.code OR 'TN' || v.admin_code = a.code)
                 AND v.admin_revision = $1
                LEFT JOIN stage4.ins_indicator i ON i.id = v.indicator_id
                    AND i.id IN (
                        'population_total', 'households_total',
                        'dwellings_total', 'dwellings_occupied'
                    )
                    AND i.acquisition_status = 'acquired'
                WHERE a.admin_level = 'imada'
                GROUP BY a.code, a.admin_level, a.geom
                ORDER BY a.code
                """,
                ADMIN_REVISION,
            )

            await conn.execute(
                "DELETE FROM stage4.stage7_metric_public "
                "WHERE derivation_version = $1",
                DERIVATION_VERSION,
            )

            generated_at = datetime.now(timezone.utc)
            inserted = 0

            for row in rows:
                code = row["code"]
                admin_level = row["admin_level"]
                area_km2 = float(row["area_km2"]) if row["area_km2"] else None
                pop = float(row["population_total"]) if row["population_total"] is not None else None
                hh = float(row["households_total"]) if row["households_total"] is not None else None
                dw = float(row["dwellings_total"]) if row["dwellings_total"] is not None else None
                dw_occ = float(row["dwellings_occupied"]) if row["dwellings_occupied"] is not None else None

                def safe_div(num: float | None, den: float | None) -> float | None:
                    if num is None or den is None or den <= 0:
                        return None
                    return num / den

                metrics: list[tuple[str, str, float | None, str]] = [
                    (
                        "population_density_per_km2",
                        "Densité de population",
                        safe_div(pop, area_km2),
                        "people/km²",
                    ),
                    (
                        "household_density_per_km2",
                        "Densité de ménages",
                        safe_div(hh, area_km2),
                        "households/km²",
                    ),
                    (
                        "dwelling_density_per_km2",
                        "Densité de logements",
                        safe_div(dw, area_km2),
                        "dwellings/km²",
                    ),
                    (
                        "persons_per_household",
                        "Personnes par ménage",
                        safe_div(pop, hh),
                        "persons/household",
                    ),
                    (
                        "households_per_dwelling",
                        "Ménages par logement",
                        safe_div(hh, dw),
                        "ratio",
                    ),
                    (
                        "dwelling_occupancy_rate",
                        "Taux d'occupation des logements",
                        safe_div(dw_occ, dw) * 100
                        if safe_div(dw_occ, dw) is not None
                        else None,
                        "%",
                    ),
                ]

                for metric_id, label, value, unit in metrics:
                    status = "available" if value is not None else "unavailable"
                    await conn.execute(
                        """
                        INSERT INTO stage4.stage7_metric_public (
                            metric_id, admin_code, admin_level, label, theme,
                            value, unit, value_status, authority_category,
                            dataset, reference_date, dataset_revision,
                            coverage_ratio, limitation, derivation_version,
                            provenance_details, generated_at, admin_revision
                        ) VALUES (
                            $1, $2, $3, $4, 'demographics',
                            $5, $6, $7, 'provisional_derived',
                            $8, $9, $10,
                            $11, $12, $13,
                            NULL, $14, $15
                        )
                        """,
                        metric_id,
                        code,
                        admin_level,
                        label,
                        value,
                        unit,
                        status,
                        DATASET,
                        REFERENCE_DATE,
                        DATASET_REVISION,
                        1.0 if value is not None else None,
                        (
                            "Derived from INS RGPH 2024 acquired indicators and "
                            "Current reconciled administrative geometry (" + ADMIN_REVISION + "). "
                            "NULL where source values are absent."
                        ),
                        DERIVATION_VERSION,
                        generated_at,
                        ADMIN_REVISION,
                    )
                    inserted += 1

        return inserted
    finally:
        await conn.close()


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--db-url",
        default=os.environ.get(
            "DATABASE_URL",
            "postgresql://smart_capex:smart_capex@localhost:5432/smart_capex",
        ),
    )
    args = parser.parse_args()
    inserted = await publish(args.db_url)
    print(f"Inserted {inserted} derived metric rows (derivation: {DERIVATION_VERSION})")


if __name__ == "__main__":
    asyncio.run(main())
