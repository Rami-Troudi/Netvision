from smart_capex_api.admin_search import normalize_admin_search, rank_admin_rows
from smart_capex_api.main import ADMIN_SUMMARY_SQL, admin_summary


def test_admin_search_normalizes_accents_and_ranks_exact_matches_first() -> None:
    rows = [
        {"code": "TN11", "name_fr": "Tunis", "name_ar": None},
        {"code": "TN12", "name_fr": "Ariana", "name_ar": None},
        {"code": "TN31", "name_fr": "Bizerte", "name_ar": None},
    ]

    assert normalize_admin_search("Délégation") == "delegation"
    assert rank_admin_rows(rows, "tunis")[0]["code"] == "TN11"
    assert rank_admin_rows(rows, "Bizerteh")[0]["code"] == "TN31"


def test_admin_summary_preserves_the_existing_map_contract() -> None:
    row = {
        "code": "TN11",
        "name_fr": "Tunis",
        "name_ar": None,
        "admin_level": "governorate",
        "parent_code": None,
        "geometry_status": "provisional_reconciled",
        "bbox": [10.0, 36.7, 10.4, 37.0],
        "admin_revision": "stage7-admin-rgph2024-reconciled-v1",
        "geometry_provider": "legacy_boundary_reconciled_by_ins_code_or_name",
        "geometry_authority": "provisional_derived",
    }

    summary = admin_summary(row)
    assert summary.geometry_status == "provisional_derived"
    assert summary.reconciliation_status == "provisional_reconciled"
    assert summary.bbox == row["bbox"]
    assert "WHERE geom IS NOT NULL" in ADMIN_SUMMARY_SQL
