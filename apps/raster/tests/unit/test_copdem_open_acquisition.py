import importlib.util
from pathlib import Path

SCRIPT = Path(__file__).parents[4] / "data/stage4/phase2/scripts/download_copdem_open.py"
SPEC = importlib.util.spec_from_file_location("download_copdem_open", SCRIPT)
assert SPEC and SPEC.loader
download_copdem_open = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(download_copdem_open)


def test_tiles_cover_tunisia() -> None:
    tiles = download_copdem_open.tile_ids()
    assert len(tiles) == 40
    assert tiles[0] == "Copernicus_DSM_COG_10_N30_00_E007_00_DEM"
    assert tiles[-1] == "Copernicus_DSM_COG_10_N37_00_E011_00_DEM"


def test_partial_download_is_not_kept(tmp_path, monkeypatch) -> None:
    class Response:
        headers = {"Content-Length": "10"}
        chunks = [b"short", b""]

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def read(self, _size):
            return self.chunks.pop(0)

    monkeypatch.setattr(download_copdem_open, "urlopen", lambda *_a, **_k: Response())
    target = tmp_path / "tile.tif"
    try:
        download_copdem_open.download("https://example.test/tile.tif", target)
    except RuntimeError:
        pass
    else:
        raise AssertionError("an incomplete file must be refused")
    assert not target.exists()
