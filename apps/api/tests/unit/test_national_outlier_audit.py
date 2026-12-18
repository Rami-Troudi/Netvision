import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / "scripts"))

import audit_national_outliers as audit  # noqa: E402


def test_generator_inputs_cannot_promote_independent_validation():
    classification, generator, external, reasons = audit.classify_outlier(
        governorate="Tataouine",
        delegation="Remada",
        generation_reason="RURAL_SERVICE",
        nearest_pop_dot_m=85.5,
        dots_in_footprint=20,
        nearest_settlement_dist_m=1000.0,
        nearest_settlement_name="Fixture",
        nearest_telecom_dist_m=500.0,
        coverage_range_m=8000.0,
    )
    assert generator["status"] == "GENERATOR_CONSISTENT"
    assert external == {
        "status": "NOT_AVAILABLE",
        "support_level": "NONE",
        "sources": [],
        "interpretation": "No evidence independent of site generation was supplied to this audit",
    }
    assert classification == "UNRESOLVED"
    assert "generator_consistent_without_independent_external_validation" in reasons


def test_missing_input_fails_before_canonical_artifact_write(tmp_path, monkeypatch):
    canonical = tmp_path / "national_network_outliers.json"
    canonical.write_text('{"sentinel": true}\n')
    monkeypatch.setattr(audit, "ANALYSIS", tmp_path)
    monkeypatch.setattr(audit, "INPUTS_NPZ", tmp_path / "missing-generator-inputs.npz")

    try:
        audit.main()
    except RuntimeError as exc:
        assert "requires original inputs" in str(exc)
    else:
        raise AssertionError("outlier audit accepted missing governed input")

    assert canonical.read_text() == '{"sentinel": true}\n'


def test_no_historical_fallback_machinery_remains():
    source = Path(audit.__file__).read_text()
    assert "cached_evidence_map" not in source
    assert "prev_record" not in source
    assert "85.5" not in source
