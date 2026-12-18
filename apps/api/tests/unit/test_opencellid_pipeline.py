import io
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / "scripts"))

from opencellid_pipeline import (  # noqa: E402
    cluster_operator_sites,
    parse_and_filter_records,
    run_opencellid_pipeline,
)

FIXTURE_CSV = (  # noqa: E501
    "radio,mcc,net,area,cell,unit,lon,lat,range,samples,changeable,created,updated,averageSignal\n"
    "GSM,208,1,100,1001,0,2.3522,48.8566,1000,10,1,1600000000,1600000000,0\n"
    "GSM,BAD_MCC,1,100,1002,0,10.1800,36.8100,1000,10,1,1600000000,1600000000,0\n"
    "GSM,605,1,200,2001,0,10.1800,36.8100,1200,15,1,1600000000,1600000000,0\n"
    "LTE,605,1,200,2002,0,10.1801,36.8101,1500,20,1,1600000000,1600000000,0\n"
    "LTE,605,3,200,2003,0,10.1802,36.8101,1400,18,1,1600000000,1600000000,0\n"
    "UMTS,605,2,300,3001,0,10.6300,35.8300,1800,12,1,1600000000,1600000000,0\n"
    "LTE,605,2,300,3002,0,10.6301,35.8301,2000,25,1,1600000000,1600000000,0\n"
    "LTE,605,3,400,4001,0,999.0,999.0,1000,5,1,1600000000,1600000000,0\n"
    "GSM,605,1,500,5001,0,10.5,BAD_LAT,1000,5,1,1600000000,1600000000,0\n"
)


def test_opencellid_parsing_and_filtering():
    stream = io.StringIO(FIXTURE_CSV.strip())
    records, stats = parse_and_filter_records(stream, target_mcc=605)

    # Canonical row counters (Part B1 & B3)
    assert stats["rows_total"] == 9
    assert stats["rows_target_mcc"] == 7
    assert stats["rows_filtered_other_mcc"] == 1  # MCC 208 (France)
    assert stats["rows_malformed"] == 2           # BAD_MCC and BAD_LAT
    assert stats["rows_invalid_coordinates"] == 1 # 999.0, 999.0 out of bounds
    assert stats["rows_valid_target"] == 5        # 5 valid Tunisia records
    assert stats["rows_invalid_target"] == 2      # BAD_LAT + out of bounds
    assert len(records) == 5

    # Backward compatibility aliases (Part B2)
    assert stats["rows_mcc605"] == 7
    assert stats["valid_rows"] == 5
    assert stats["invalid_rows"] == 4

    assert stats["rows_by_mnc"]["1"] == 3
    assert stats["rows_by_mnc"]["2"] == 2
    assert stats["rows_by_mnc"]["3"] == 2

    assert stats["rows_by_rat"]["GSM"] == 2
    assert stats["rows_by_rat"]["LTE"] == 4
    assert stats["rows_by_rat"]["UMTS"] == 1


def test_opencellid_same_mnc_vs_different_mnc_clustering():
    stream = io.StringIO(FIXTURE_CSV.strip())
    records, _ = parse_and_filter_records(stream, target_mcc=605)

    clusters, count = cluster_operator_sites(records, distance_threshold_m=50.0)

    # In fixture:
    # Tunis: 2 cells from MNC 1, 1 cell from MNC 3 (close to each other)
    # Sousse: 2 cells from MNC 2
    # Total clusters should be 3 (MNC 1 in Tunis, MNC 3 in Tunis, MNC 2 in Sousse)
    assert count == 3
    assert len(clusters) == 3

    # Check that each cluster has exactly one MNC (no multi-MNC merging)
    for c in clusters:
        assert c["nature"] == "PROBABLE_OPERATOR_SITE_CLUSTER"
        assert len(c["mncs"]) == 1
        assert c["mnc"] in {"1", "2", "3"}
        assert c["cluster_diameter_m"] <= 50.0

    tunis_mnc1 = next(c for c in clusters if c["mnc"] == "1" and c["latitude"] > 36.0)
    tunis_mnc3 = next(c for c in clusters if c["mnc"] == "3" and c["latitude"] > 36.0)
    sousse_mnc2 = next(c for c in clusters if c["mnc"] == "2" and c["latitude"] < 36.0)

    # Same MNC close cells -> same cluster
    assert tunis_mnc1["cell_count"] == 2
    assert set(tunis_mnc1["rats"]) == {"GSM", "LTE"}

    # Different MNC close cells -> different operator clusters
    assert tunis_mnc3["cell_count"] == 1
    assert tunis_mnc3["cluster_id"] != tunis_mnc1["cluster_id"]

    # Cross-operator proximity flagged separately as possible co-location
    assert tunis_mnc1["possible_co_location"] is True
    assert any(
        coloc["cluster_id"] == tunis_mnc3["cluster_id"]
        for coloc in tunis_mnc1["possible_colocation_with"]
    )
    assert any(coloc["mnc"] == "3" for coloc in tunis_mnc1["possible_colocation_with"])

    assert tunis_mnc3["possible_co_location"] is True
    assert any(
        coloc["cluster_id"] == tunis_mnc1["cluster_id"]
        for coloc in tunis_mnc3["possible_colocation_with"]
    )

    # Sousse MNC 2 has no other operator nearby
    assert sousse_mnc2["cell_count"] == 2
    assert sousse_mnc2["possible_co_location"] is False
    assert len(sousse_mnc2["possible_colocation_with"]) == 0


def test_opencellid_chaining_diameter_enforcement():
    # Construct 3 points in a line for the same MNC where A-B < 35m, B-C < 35m, but A-C > 65m
    # 0.0001 deg lon at lat 36 is ~8.99 meters. 0.0004 deg is ~36m, 0.0008 deg is ~72m.
    chaining_csv = (
        "radio,mcc,net,area,cell,unit,lon,lat,range,samples,changeable,created,updated,averageSignal\n"
        "LTE,605,1,100,101,0,10.0000,36.0000,1000,10,1,1600000000,1600000000,0\n"
        "LTE,605,1,100,102,0,10.0004,36.0000,1000,10,1,1600000000,1600000000,0\n"
        "LTE,605,1,100,103,0,10.0008,36.0000,1000,10,1,1600000000,1600000000,0\n"
    )
    stream = io.StringIO(chaining_csv.strip())
    records, _ = parse_and_filter_records(stream, target_mcc=605)

    clusters, count = cluster_operator_sites(
        records, distance_threshold_m=50.0, max_cluster_diameter_m=50.0
    )

    # If chaining occurred, all 3 would be 1 cluster with diameter > 70m.
    # With diameter enforcement <= 50m, it must form 2 clusters.
    assert count == 2
    for c in clusters:
        assert c["cluster_diameter_m"] <= 50.0


def test_opencellid_deterministic_output():
    stream = io.StringIO(FIXTURE_CSV.strip())
    records, _ = parse_and_filter_records(stream, target_mcc=605)

    c1, count1 = cluster_operator_sites(records, distance_threshold_m=50.0)
    c2, count2 = cluster_operator_sites(records, distance_threshold_m=50.0)

    assert count1 == count2
    assert c1 == c2


def test_opencellid_pipeline_fails_gracefully_without_token(tmp_path, monkeypatch):
    monkeypatch.delenv("OPENCELLID_TOKEN", raising=False)
    monkeypatch.delenv("OPENCELLID_API_KEY", raising=False)

    summary_file = tmp_path / "opencellid_summary.json"
    result = run_opencellid_pipeline(
        raw_path=tmp_path / "nonexistent.csv.gz",
        output_summary_path=summary_file,
    )

    assert result["status"] == "BLOCKED_NO_TOKEN"
    for counter in (
        "rows_total",
        "rows_target_mcc",
        "rows_filtered_other_mcc",
        "rows_malformed",
        "rows_invalid_coordinates",
        "rows_valid_target",
    ):
        assert result[counter] is None
    assert result["cluster_count"] is None
    assert summary_file.exists()


def test_opencellid_pipeline_processes_fixture_file(tmp_path):
    fixture_path = tmp_path / "opencellid_605.csv"
    fixture_path.write_text(FIXTURE_CSV.strip())

    summary_file = tmp_path / "opencellid_summary.json"
    result = run_opencellid_pipeline(raw_path=fixture_path, output_summary_path=summary_file)

    assert result["status"] == "ACQUIRED_AND_CLUSTERED"
    assert result["cluster_count"] == 3
    assert result["valid_rows"] == 5
    assert result["source_checksum"] is not None
    assert summary_file.exists()
