from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
MIGRATION = REPO_ROOT / "infra/db/migrations/040z_stage7_special_imada_geometry.sql"
SPECIAL_CODES = {"TN175163", "TN535756", "TN625553"}


def test_census_exempt_special_polygons_are_map_only_and_provenance_scoped() -> None:
    sql = MIGRATION.read_text(encoding="utf-8")

    assert "CREATE OR REPLACE VIEW stage2.imadas AS" in sql
    assert "FROM stage2.admin_unit_history AS h" in sql
    assert "h.revision = 'stage2-admin-2022-provisional-v1'" in sql
    assert "UNION ALL" in sql
    assert "AND h.geom IS NOT NULL" in sql
    assert "AND ST_IsValid(h.geom)" in sql
    assert "AND NOT EXISTS" in sql
    assert "stage4.ins_value" not in sql
    assert "stage4.stage7_metric_public" not in sql

    codes = set(re.findall(r"'(?P<code>TN\d{6})'", sql))
    assert codes == SPECIAL_CODES
