from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from import_gba_height_pipeline import acquire_tile, load_index  # noqa: E402


def _feature(geometry: dict[str, object]) -> dict[str, object]:
    return {"type": "Feature", "properties": {}, "geometry": geometry}


def _box(left: float, bottom: float, right: float, top: float) -> dict[str, object]:
    return {
        "type": "Polygon",
        "coordinates": [[
            [left, bottom], [right, bottom], [right, top], [left, top], [left, bottom]
        ]],
    }


def test_height_index_requires_positive_area_intersection(tmp_path: Path) -> None:
    boundary_path = tmp_path / "boundary.geojson"
    index_path = tmp_path / "height_tif.geojson"
    boundary_path.write_text(json.dumps(_feature(_box(0, 0, 1, 1))), encoding="utf-8")
    index_path.write_text(json.dumps({
        "type": "FeatureCollection",
        "features": [
            _feature({
                "type": "Polygon",
                "coordinates": [[[1, 0], [2, 0], [2, 1], [1, 1], [1, 0]]],
            }),
            {
                "type": "Feature",
                "properties": {"path": "./tile.tif"},
                "geometry": _box(0.5, 0.5, 1.5, 1.5),
            },
        ],
    }), encoding="utf-8")

    tiles = load_index(index_path, boundary_path)

    assert [tile["path"] for tile in tiles] == ["./tile.tif"]
    assert tiles[0]["bbox_wgs84"] == [0.5, 0.5, 1.5, 1.5]


def test_height_acquisition_never_prompts_for_credentials(tmp_path: Path, monkeypatch) -> None:
    captured: dict[str, object] = {}

    def fake_run(command, **kwargs):
        captured.update(kwargs)
        return subprocess.CompletedProcess(command, 1, stdout="", stderr="access denied")

    monkeypatch.setattr(subprocess, "run", fake_run)
    status, checksum, size, error = acquire_tile(
        {"path": "./tile.tif"}, tmp_path, 1024, 1
    )

    assert status == "failed"
    assert checksum is None
    assert size == 0
    assert error == "access denied"
    assert captured["stdin"] is subprocess.DEVNULL
