"""Tests for topology validation checks C1-C12."""

import pytest

from smart_capex_api.topology_validation import (
    check_c3_cell_count_mismatch,
    check_c4_technology_contradiction,
    check_c7_missing_month_fallback,
    check_c8_duplicate_rows,
    run_all_checks,
)


class TestTopologyValidation:
    """Test suite for topology validation checks."""

    def test_c3_cell_count_mismatch(self):
        """C3: Report sites with inventory vs KPI cell count mismatches."""
        inventory = [
            {
                "site_code": "TN-MOCK-001",
                "month": "2026-01",
                "has_4g": True,
                "nb_cells_4g": 6,
                "has_5g": True,
                "nb_cells_5g": 2,
            }
        ]

        kpi_cells = [
            {"site_code": "TN-MOCK-001", "technology": "4G", "cell_id": "101"},
            {"site_code": "TN-MOCK-001", "technology": "4G", "cell_id": "102"},
            {"site_code": "TN-MOCK-001", "technology": "4G", "cell_id": "103"},
            {"site_code": "TN-MOCK-001", "technology": "5G", "cell_id": "201"},
        ]

        result = check_c3_cell_count_mismatch(inventory, kpi_cells)

        # Inventory claims 6 4G cells but only 3 observed, claims 2 5G but only 1 observed
        assert result["status"] == "REPORT"
        assert result["count"] == 2  # Two site-tech mismatches
        assert len(result.get("top_mismatches", [])) > 0
        assert result["top_mismatches"][0]["observed"] == 3
        assert result["top_mismatches"][0]["expected"] == 6
        assert result["top_mismatches"][0]["delta"] == -3

    def test_c4_technology_contradiction_missing_flag(self):
        """C4: Report contradiction where has_5g=false but 5G node mapped."""
        inventory = [
            {
                "site_code": "TN-MOCK-001",
                "has_4g": True,
                "has_5g": False,  # Claims NO 5G
            }
        ]

        mappings = [
            {
                "site_code": "TN-MOCK-001",
                "technology": "4G",
                "node_name": "NODE-4G",
                "status": "PROPOSED",
            },
            {
                "site_code": "TN-MOCK-001",
                "technology": "5G",  # But 5G node is mapped
                "node_name": "NODE-5G",
                "status": "PROPOSED",
            },
        ]

        result = check_c4_technology_contradiction(inventory, mappings)
        assert result["status"] == "REPORT"
        assert result["count"] > 0  # Should report contradiction

    def test_c7_missing_month_fallback(self):
        """C7: Reject rows with missing month (T9 fix)."""
        inventory = [
            {"site_code": "TN-001", "month": "2026-01"},
            {"site_code": "TN-002", "month": None},  # Missing month
            {"site_code": "TN-003"},  # No month field
        ]

        result = check_c7_missing_month_fallback(inventory)
        assert result["status"] == "FAILED"
        assert result["count"] == 2  # Two records with missing month

    def test_c8_duplicate_rows_conflicting(self):
        """C8: Detect conflicting duplicate site-month rows."""
        inventory = [
            {
                "site_code": "TN-MOCK-001",
                "month": "2026-01",
                "nb_cells_4g": 6,
            },
            {
                "site_code": "TN-MOCK-001",
                "month": "2026-01",
                "nb_cells_4g": 5,  # Conflict: different cell count
            },
        ]

        result = check_c8_duplicate_rows(inventory)
        assert result["status"] == "FAILED"  # Conflicting duplicates should fail
        assert result["count"] > 0

    def test_c8_duplicate_rows_identical(self):
        """C8: Identical duplicate rows should report but not fail."""
        inventory = [
            {
                "site_code": "TN-MOCK-001",
                "month": "2026-01",
                "nb_cells_4g": 6,
            },
            {
                "site_code": "TN-MOCK-001",
                "month": "2026-01",
                "nb_cells_4g": 6,  # Same value
            },
        ]

        result = check_c8_duplicate_rows(inventory)
        # Should report duplicates but not conflict
        assert result["count"] == 0 or result["status"] == "REPORT"

    def test_run_all_checks(self):
        """Integration: run_all_checks on synthetic data."""
        kpi_records = [
            {"node_name": "NODE-1", "month": "2026-01"},
            {"node_name": "NODE-1", "month": "2026-02"},
        ]

        inventory = [
            {"site_code": "TN-001", "month": "2026-01", "has_4g": True, "nb_cells_4g": 2},
        ]

        mappings = [
            {
                "site_code": "TN-001",
                "technology": "4G",
                "node_name": "NODE-1",
                "status": "PROPOSED",
            },
        ]

        kpi_cells = [
            {"site_code": "TN-001", "technology": "4G", "cell_id": "101"},
            {"site_code": "TN-001", "technology": "4G", "cell_id": "102"},
        ]

        report = run_all_checks(kpi_records, inventory, mappings, kpi_cells)

        # Should have run checks without errors
        assert "C1" in report.checks
        assert "C3" in report.checks
        assert "C4" in report.checks
        assert "C7" in report.checks
        assert "C8" in report.checks
        assert "C12" in report.checks

        # C7 should pass (all have month)
        assert report.checks["C7"]["status"] == "OK"

        # C8 should pass (no duplicates)
        assert report.checks["C8"]["status"] == "OK"

    def test_is_blocking_check(self):
        """Check that blocking checks are identified correctly."""
        kpi_records = [{"node_name": "N", "month": "2026-01"}]
        inventory = [
            {"site_code": "TN-001", "month": None},  # Missing month - should trigger C7
        ]
        mappings = []
        kpi_cells = []

        report = run_all_checks(kpi_records, inventory, mappings, kpi_cells)

        # C7 should be blocking
        assert report.is_blocking(), "C7 (missing month) should be blocking"


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
