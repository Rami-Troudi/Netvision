import hashlib
import importlib.util
import io
from pathlib import Path

SCRIPT = Path(__file__).parents[4] / "data/stage4/phase2/scripts/download_copdem.py"
SPEC = importlib.util.spec_from_file_location("download_copdem", SCRIPT)
assert SPEC and SPEC.loader
download_copdem = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(download_copdem)


class FakeBody:
    def __init__(self, payload: bytes):
        self.stream = io.BytesIO(payload)

    def read(self, size: int) -> bytes:
        return self.stream.read(size)


class FakeS3:
    def __init__(self, payload: bytes):
        self.payload = payload
        self.ranges: list[str] = []

    def head_object(self, **_kwargs):
        return {"ContentLength": len(self.payload), "ETag": '"source-etag"'}

    def get_object(self, *, Range: str, **_kwargs):
        self.ranges.append(Range)
        start, end = (int(value) for value in Range.removeprefix("bytes=").split("-"))
        return {"Body": FakeBody(self.payload[start : end + 1])}


def test_resumes_partial_s3_object_and_records_checksum(tmp_path):
    payload = b"official-copdem-tile" * 1024
    destination = tmp_path / "tile.tif"
    partial = tmp_path / "tile.tif.part"
    partial.write_bytes(payload[:137])

    size, checksum, etag = download_copdem.download_resumable(
        FakeS3(payload),
        "s3://eodata/auxdata/CopDEM/tile.tif",
        destination,
    )

    assert size == len(payload)
    assert checksum == hashlib.sha256(payload).hexdigest()
    assert etag == "source-etag"
    assert destination.read_bytes() == payload
    assert not partial.exists()


def test_decodes_stac_sha256_multihash():
    digest = "a" * 64
    assert download_copdem.expected_sha256(f"1220{digest}") == digest
    assert download_copdem.expected_sha256(f"sha256:{digest}") == digest
    assert download_copdem.expected_sha256("md5:unsupported") is None
