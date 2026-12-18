from __future__ import annotations

import asyncio
import hashlib
import json
import sys
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPTS = REPO_ROOT / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import acquire_stage7_gba as gba_acquisition  # noqa: E402
import ingest_gba_buildings as gba_ingestion  # noqa: E402
from stage7_gba_contract import (  # noqa: E402
    load_gba_acquisition_manifest,
    validate_gba_source_manifest,
)


def source_manifest() -> dict[str, object]:
    body = b"geojson"
    return {
        "schema_version": 1,
        "source_provider": "TUM",
        "source_dataset": "Global Building Atlas",
        "source_release": "2024",
        "dataset_revision": "stage7-gba-v1",
        "source_index": "https://github.com/zhu-xlab/GlobalBuildingAtlas",
        "license": "ODbL",
        "crs": "EPSG:3857",
        "tiles": [
            {
                "name": "e000_n05_e005_n00",
                "bbox_wgs84": [0, 0, 5, 5],
                "url": (
                    "https://huggingface.co/datasets/zhu-xlab/GBA.ODbLPolygon/"
                    "resolve/main/africa/e000_n05_e005_n00.geojson"
                ),
                "sha256": hashlib.sha256(body).hexdigest(),
                "bytes": len(body),
                "feature_count": 1,
            }
        ],
    }


def write_manifest(path: Path, payload: dict[str, object]) -> Path:
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def test_gba_bundle_manifest_accepts_a_different_tile_set(tmp_path: Path) -> None:
    path = write_manifest(tmp_path / "gba.json", source_manifest())

    selected = validate_gba_source_manifest(path)

    assert [tile["name"] for tile in selected["tiles"]] == ["e000_n05_e005_n00"]
    assert gba_ingestion.tile_bounds_from_manifest(selected) == {
        "e000_n05_e005_n00": (0.0, 0.0, 5.0, 5.0)
    }


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("name", "../unsafe", "unsafe name"),
        ("url", "https://example.invalid/tile.geojson", "approved dataset"),
        ("sha256", "not-a-checksum", "lowercase SHA-256"),
        ("bbox_wgs84", [5, 5, 0, 0], "valid geographic bounds"),
    ],
)
def test_gba_bundle_manifest_rejects_unsafe_tile_inputs(
    tmp_path: Path, field: str, value: object, message: str
) -> None:
    payload = source_manifest()
    payload["tiles"][0][field] = value
    path = write_manifest(tmp_path / "gba.json", payload)

    with pytest.raises(ValueError, match=message):
        validate_gba_source_manifest(path)


def test_gba_bundle_contract_does_not_silently_switch_product_revision(
    tmp_path: Path,
) -> None:
    payload = source_manifest()
    payload["dataset_revision"] = "another-product"
    path = write_manifest(tmp_path / "gba.json", payload)

    with pytest.raises(ValueError, match="stage7-gba-v1"):
        validate_gba_source_manifest(path)


def test_gba_acquisition_uses_manifest_checksum_without_network(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = source_manifest()
    tile = payload["tiles"][0]
    body = b"geojson"

    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def getcode(self):
            return 200

        def read(self, _size: int):
            if hasattr(self, "read_once"):
                return b""
            self.read_once = True
            return body

    monkeypatch.setattr(
        gba_acquisition.urllib.request,
        "urlopen",
        lambda *_args, **_kwargs: Response(),
    )
    target = tmp_path / f"{tile['name']}.geojson"

    result = gba_acquisition.acquire(tile, target)

    assert target.read_bytes() == body
    assert result["status"] == "acquired_and_verified"


def test_gba_verify_only_reuses_a_verified_tile_without_network(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tile = source_manifest()["tiles"][0]
    target = tmp_path / f"{tile['name']}.geojson"
    target.write_bytes(b"geojson")
    monkeypatch.setattr(
        gba_acquisition.urllib.request,
        "urlopen",
        lambda *_args, **_kwargs: pytest.fail("verify-only must not access the network"),
    )

    result = gba_acquisition.acquire(tile, target, verify_only=True)

    assert result["status"] == "present_verified"


def test_gba_verify_only_fails_closed_for_a_missing_tile(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tile = source_manifest()["tiles"][0]
    monkeypatch.setattr(
        gba_acquisition.urllib.request,
        "urlopen",
        lambda *_args, **_kwargs: pytest.fail("verify-only must not access the network"),
    )

    with pytest.raises(RuntimeError, match="missing in verify-only mode"):
        gba_acquisition.acquire(tile, tmp_path / f"{tile['name']}.geojson", verify_only=True)


def test_gba_import_refuses_checksum_mismatch_before_database_connection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    payload = source_manifest()
    payload["acquisition_status"] = "ACQUIRED"
    payload["tiles"][0]["status"] = "acquired_and_verified"
    acquisition = write_manifest(tmp_path / "acquisition.json", payload)
    source = tmp_path / "e000_n05_e005_n00.geojson"
    source.write_bytes(b"notjson")
    connect = AsyncMock()
    monkeypatch.setattr(gba_ingestion.asyncpg, "connect", connect)

    with pytest.raises(ValueError, match="checksum mismatch.*publication refused"):
        asyncio.run(
            gba_ingestion.ingest_gba(
                "postgresql://unused",
                [source],
                acquisition_manifest_path=acquisition,
            )
        )

    connect.assert_not_awaited()


def test_gba_acquisition_manifest_rejects_unverified_tiles(tmp_path: Path) -> None:
    payload = source_manifest()
    payload["acquisition_status"] = "ACQUIRED"
    path = write_manifest(tmp_path / "acquisition.json", payload)

    with pytest.raises(ValueError, match="verified acquisition status"):
        load_gba_acquisition_manifest(path)
