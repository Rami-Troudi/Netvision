import pytest
from fastapi import HTTPException

from smart_capex_api.main import validate_aoi_geometry


def test_aoi_accepts_polygon_feature_without_inventing_properties():
    geometry = {
        "type": "Polygon",
        "coordinates": [[[10, 36], [10.1, 36], [10.1, 36.1], [10, 36]]],
    }
    payload = {"type": "Feature", "properties": {"fake_ins_total": 1}, "geometry": geometry}
    assert validate_aoi_geometry(payload) == geometry


def test_aoi_rejects_non_polygon_and_unbounded_payload():
    with pytest.raises(HTTPException) as invalid:
        validate_aoi_geometry({"type": "Point", "coordinates": [10, 36]})
    assert invalid.value.status_code == 422
    with pytest.raises(HTTPException) as oversized:
        validate_aoi_geometry(
            {
                "type": "Polygon",
                "coordinates": [[[[10, 36], [10, 36]]]],
                "padding": "x" * 1_000_001,
            }
        )
    assert oversized.value.status_code == 413
