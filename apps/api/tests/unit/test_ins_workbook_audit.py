from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from audit_ins_workbooks import audit_rows  # noqa: E402


def test_ins_audit_detects_header_duplicates_and_missingness_without_zero_fill() -> None:
    result = audit_rows(
        [
            ["Titre", "", ""],
            ["Code", "Valeur", "Unité"],
            ["TN11", 10, "habitants"],
            ["TN11", None, "habitants"],
        ]
    )
    assert result["header_row"] == 2
    assert result["total_rows"] == 2
    assert result["duplicate_row_count"] == 0
    assert result["missing_by_column"]["Valeur"] == 1


def test_ins_audit_returns_empty_contract_for_empty_sheet() -> None:
    assert audit_rows([]) == {
        "header_row": None,
        "total_rows": 0,
        "columns": [],
        "warnings": ["empty_sheet"],
    }
