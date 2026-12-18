import hashlib
import json
import sys
import types
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

# Ensure scripts directory is available on sys.path
repo_root = Path(__file__).resolve().parents[4]
scripts_dir = str(repo_root / "scripts")
if scripts_dir not in sys.path:
    sys.path.insert(0, scripts_dir)


# Setup pure-Python mocks for pyarrow and overturemaps to keep unit tests fast and hermetic
class MockSchema:
    def __init__(self, field_names: list[str]) -> None:
        self.field_names = field_names

    def get_field_index(self, name: str) -> int:
        try:
            return self.field_names.index(name)
        except ValueError:
            return -1


class MockColumn:
    def __init__(self, data: list[Any]) -> None:
        self.data = data


class MockBatch:
    def __init__(self, rows: list[list[Any]]) -> None:
        self.rows = rows
        self.num_rows = len(rows)

    def column(self, idx: int) -> MockColumn:
        return MockColumn([r[idx] for r in self.rows])

    def filter(self, mask: list[bool]) -> "MockBatch":
        return MockBatch([r for r, m in zip(self.rows, mask, strict=True) if m])


class MockWriter:
    def __init__(self, path: Path, schema: Any, compression: str = "zstd") -> None:
        self.path = path
        with open(path, "wb") as f:
            f.write(b"PARQUET_HEADER")

    def write_batch(self, batch: MockBatch) -> None:
        with open(self.path, "ab") as f:
            f.write(b"MOCK_BATCH_DATA_" * batch.num_rows)

    def close(self) -> None:
        pass

    def __enter__(self) -> "MockWriter":
        return self

    def __exit__(self, *args: Any) -> None:
        self.close()


if "pyarrow" not in sys.modules:
    pa = types.ModuleType("pyarrow")
    pc = types.ModuleType("pyarrow.compute")
    pq = types.ModuleType("pyarrow.parquet")
    pc.equal = lambda col, val: [x == val for x in col.data]  # type: ignore[attr-defined]
    pq.ParquetWriter = MockWriter  # type: ignore[attr-defined]
    sys.modules["pyarrow"] = pa
    sys.modules["pyarrow.compute"] = pc
    sys.modules["pyarrow.parquet"] = pq

if "overturemaps" not in sys.modules:
    om = types.ModuleType("overturemaps")
    om.record_batch_reader = lambda *a, **kw: None  # type: ignore[attr-defined]
    sys.modules["overturemaps"] = om


from acquire_phase3_roads import (  # noqa: E402
    DEFAULT_CELL_SIZE,
    PINNED_RELEASE,
    PINNED_TOOL,
    TUNISIA_BBOX,
    AcquisitionCell,
    _load_checkpoint,
    acquire,
    acquire_cell,
    acquisition_cells,
    dataset_checksum,
    sha256_file,
    validate_cell_record,
)
from ingest_phase3_roads import (  # noqa: E402
    normalize_bool,
    normalize_name,
    normalize_properties,
    verify_acquisition_directory,
    verify_source_artifact,
)


class MockReader:
    """In-memory mock for overturemaps.record_batch_reader."""

    def __init__(self, batches: list[MockBatch], schema: MockSchema | None = None) -> None:
        self.batches = batches
        self.schema = schema or MockSchema(["id", "subtype", "class", "geometry"])
        self._iter = iter(batches)

    def __iter__(self) -> "MockReader":
        return self

    def __next__(self) -> MockBatch:
        return next(self._iter)


def _make_mock_batch(subtypes: list[str]) -> MockBatch:
    """Create a MockBatch where index 1 is subtype."""
    rows = [[f"id_{i}", sub, "primary", b"dummy_geom"] for i, sub in enumerate(subtypes)]
    return MockBatch(rows)


# --- Existing Normalization & Artifact Tests ---


def test_road_properties_are_provider_neutral_and_do_not_invent_scores() -> None:
    normalized = normalize_properties(
        {
            "subtype": "primary_link",
            "names": {"primary": "Route de Tunis"},
            "surface": "asphalt",
            "access_restrictions": "private",
            "bridge": True,
        }
    )
    assert normalized["road_class"] == "primary"
    assert normalized["road_name"] == "Route de Tunis"
    assert normalized["surface"] == "asphalt"
    assert normalized["access"] == "private"
    assert normalized["is_bridge"] is True
    assert normalized["is_tunnel"] is None
    assert normalized["display_name"] == "Route de Tunis"
    assert "score" not in normalized
    assert "capacity" not in normalized


def test_road_normalizers_handle_missing_values() -> None:
    assert normalize_name({"primary": ""}) is None
    assert normalize_bool(None) is None
    assert normalize_bool("false") is False
    assert normalize_bool("yes") is True


def test_road_source_manifest_requires_exact_release_and_checksum(tmp_path: Path) -> None:
    source = tmp_path / "roads.parquet"
    source.write_bytes(b"road fixture")
    checksum = hashlib.sha256(source.read_bytes()).hexdigest()
    manifest = tmp_path / "manifest.json"
    manifest.write_text(
        json.dumps(
            {
                "sources": [
                    {
                        "role": "candidate",
                        "release": "2026-08-19.0",
                        "artifact": {"sha256": checksum},
                    }
                ]
            }
        )
    )
    verified = verify_source_artifact(source, manifest, checksum, "2026-08-19.0")
    assert verified["checksum_sha256"] == checksum

    with pytest.raises(ValueError, match="does not match"):
        verify_source_artifact(source, manifest, checksum, "2026-06-17.0")


# --- Task 4 Required Focused Test Scenarios (A through V) ---


def test_scenario_a_governed_grid_dimensions_and_order() -> None:
    """A: Default governed grid has exactly 40 deterministic cells in row-major order."""
    cells = acquisition_cells()
    assert len(cells) == 40
    # First cell
    assert cells[0].id == "r00c00"
    assert cells[0].bbox == (7.4, 30.1, 8.4, 31.1)
    # Second cell in row 0
    assert cells[1].id == "r00c01"
    assert cells[1].bbox == (8.4, 30.1, 9.4, 31.1)
    # Final cell
    assert cells[-1].id == "r07c04"
    assert cells[-1].bbox == (11.4, 37.1, 11.7, 37.6)


def test_scenario_b_successful_data_cell(tmp_path: Path) -> None:
    """B: Query returns road segments; writes Parquet, computes checksum, returns status=data."""
    cell = AcquisitionCell("r00c00", (7.4, 30.1, 8.4, 31.1))
    out_file = tmp_path / "roads-r00c00.parquet"
    mock_batch = _make_mock_batch(["road", "road", "road"])

    with patch("overturemaps.record_batch_reader", return_value=MockReader([mock_batch])):
        result = acquire_cell(cell, out_file, retry_delay=0)

    assert result["status"] == "data"
    assert result["rows"] == 3
    assert result["cell_id"] == "r00c00"
    assert out_file.is_file()
    assert result["sha256"] == sha256_file(out_file)
    assert result["bytes"] == out_file.stat().st_size
    assert not tmp_path.joinpath("roads-r00c00.partial.parquet").exists()


def test_scenario_c_truly_empty_reader_result(tmp_path: Path) -> None:
    """C: Reader returns valid schema with 0 rows; returns status=empty, no Parquet created."""
    cell = AcquisitionCell("r00c01", (8.4, 30.1, 9.4, 31.1))
    out_file = tmp_path / "roads-r00c01.parquet"
    empty_batch = _make_mock_batch([])

    with patch("overturemaps.record_batch_reader", return_value=MockReader([empty_batch])):
        result = acquire_cell(cell, out_file, retry_delay=0)

    assert result["status"] == "empty"
    assert result["rows"] == 0
    assert result["path"] is None
    assert result["sha256"] is None
    assert result["bytes"] == 0
    assert not out_file.exists()
    assert not tmp_path.joinpath("roads-r00c01.partial.parquet").exists()


def test_scenario_d_non_road_only_cell(tmp_path: Path) -> None:
    """D: Reader returns non-road segments; road filter yields 0 rows, returns status=empty."""
    cell = AcquisitionCell("r00c02", (9.4, 30.1, 10.4, 31.1))
    out_file = tmp_path / "roads-r00c02.parquet"
    mock_batch = _make_mock_batch(["rail", "waterway", "cycleway"])

    with patch("overturemaps.record_batch_reader", return_value=MockReader([mock_batch])):
        result = acquire_cell(cell, out_file, retry_delay=0)

    assert result["status"] == "empty"
    assert result["rows"] == 0
    assert result["path"] is None
    assert not out_file.exists()


def test_scenario_e_reader_none_fails(tmp_path: Path) -> None:
    """E: record_batch_reader returns None; raises RuntimeError, not marked empty."""
    cell = AcquisitionCell("r00c00", (7.4, 30.1, 8.4, 31.1))
    out_file = tmp_path / "roads-r00c00.parquet"

    with patch("overturemaps.record_batch_reader", return_value=None):
        with pytest.raises(RuntimeError, match="no reader"):
            acquire_cell(cell, out_file, retry_delay=0)
    assert not out_file.exists()


def test_scenario_f_missing_subtype_fails(tmp_path: Path) -> None:
    """F: Schema lacks subtype column; raises RuntimeError fatal error."""
    cell = AcquisitionCell("r00c00", (7.4, 30.1, 8.4, 31.1))
    out_file = tmp_path / "roads-r00c00.parquet"
    bad_schema = MockSchema(["id", "geometry"])
    bad_batch = MockBatch([["1", b""]])

    with patch(
        "overturemaps.record_batch_reader",
        return_value=MockReader([bad_batch], schema=bad_schema),
    ):
        with pytest.raises(RuntimeError, match="lacks subtype"):
            acquire_cell(cell, out_file, retry_delay=0)
    assert not out_file.exists()


def test_scenario_g_iteration_network_failure_retries_and_raises(tmp_path: Path) -> None:
    """G: Network/iteration failure retries bounded attempts, raises, and does not record empty."""
    cell = AcquisitionCell("r00c00", (7.4, 30.1, 8.4, 31.1))
    out_file = tmp_path / "roads-r00c00.parquet"

    class FailingReader:
        schema = MockSchema(["subtype"])

        def __iter__(self) -> "FailingReader":
            return self

        def __next__(self) -> MockBatch:
            raise ConnectionResetError("Connection dropped by peer")

    with patch("overturemaps.record_batch_reader", side_effect=lambda *a, **kw: FailingReader()):
        with pytest.raises(ConnectionResetError, match="Connection dropped"):
            acquire_cell(cell, out_file, max_retries=3, retry_delay=0)

    assert not out_file.exists()


def test_scenario_h_resume_valid_data_skips_acquisition(tmp_path: Path) -> None:
    """H: Checkpoint with valid DATA and existing file on disk skips acquire_cell."""
    out_file = tmp_path / "roads-r00c00.parquet"
    out_file.write_bytes(b"existing valid parquet data")
    sha = sha256_file(out_file)

    checkpoint = {
        "release": PINNED_RELEASE,
        "tool": PINNED_TOOL,
        "bbox": list(TUNISIA_BBOX),
        "cell_size_degrees": DEFAULT_CELL_SIZE,
        "expected_cell_count": 40,
        "cells": [
            {
                "cell_id": "r00c00",
                "bbox": [7.4, 30.1, 8.4, 31.1],
                "status": "data",
                "rows": 50,
                "path": "roads-r00c00.parquet",
                "sha256": sha,
                "bytes": out_file.stat().st_size,
            }
        ],
    }
    (tmp_path / "checkpoint.json").write_text(json.dumps(checkpoint))

    with patch("acquire_phase3_roads.acquire_cell") as mock_acquire_cell:
        mock_acquire_cell.return_value = {
            "cell_id": "r00c01",
            "bbox": [8.4, 30.1, 9.4, 31.1],
            "status": "empty",
            "rows": 0,
            "path": None,
            "sha256": None,
            "bytes": 0,
        }
        manifest = acquire(tmp_path, max_cells=1, retry_delay=0)
        assert mock_acquire_cell.call_count == 1
        assert mock_acquire_cell.call_args[0][0].id == "r00c01"
        assert manifest["completed_cell_count"] == 2


def test_scenario_i_resume_valid_empty_skips_acquisition(tmp_path: Path) -> None:
    """I: Checkpoint with valid EMPTY skips acquire_cell without checking physical file."""
    checkpoint = {
        "release": PINNED_RELEASE,
        "tool": PINNED_TOOL,
        "bbox": list(TUNISIA_BBOX),
        "cell_size_degrees": DEFAULT_CELL_SIZE,
        "expected_cell_count": 40,
        "cells": [
            {
                "cell_id": "r00c00",
                "bbox": [7.4, 30.1, 8.4, 31.1],
                "status": "empty",
                "rows": 0,
                "path": None,
                "sha256": None,
                "bytes": 0,
            }
        ],
    }
    (tmp_path / "checkpoint.json").write_text(json.dumps(checkpoint))

    with patch("acquire_phase3_roads.acquire_cell") as mock_acquire_cell:
        mock_acquire_cell.return_value = {
            "cell_id": "r00c01",
            "bbox": [8.4, 30.1, 9.4, 31.1],
            "status": "empty",
            "rows": 0,
            "path": None,
            "sha256": None,
            "bytes": 0,
        }
        acquire(tmp_path, max_cells=1, retry_delay=0)
        assert mock_acquire_cell.call_count == 1
        assert mock_acquire_cell.call_args[0][0].id == "r00c01"


def test_scenario_j_missing_data_file_reacquires_only_that_cell(tmp_path: Path) -> None:
    """J: Checkpoint has DATA but physical file is missing; reacquires that cell."""
    checkpoint = {
        "release": PINNED_RELEASE,
        "tool": PINNED_TOOL,
        "bbox": list(TUNISIA_BBOX),
        "cell_size_degrees": DEFAULT_CELL_SIZE,
        "expected_cell_count": 40,
        "cells": [
            {
                "cell_id": "r00c00",
                "bbox": [7.4, 30.1, 8.4, 31.1],
                "status": "data",
                "rows": 50,
                "path": "roads-r00c00.parquet",
                "sha256": "0" * 64,
                "bytes": 100,
            }
        ],
    }
    (tmp_path / "checkpoint.json").write_text(json.dumps(checkpoint))

    mock_batch = _make_mock_batch(["road"])
    with patch("overturemaps.record_batch_reader", return_value=MockReader([mock_batch])):
        acquire(tmp_path, max_cells=1, retry_delay=0)

    assert (tmp_path / "roads-r00c00.parquet").is_file()


def test_scenario_k_corrupt_data_checksum_reacquires_only_that_cell(tmp_path: Path) -> None:
    """K: Physical file content modified (SHA mismatch); reacquires that cell."""
    out_file = tmp_path / "roads-r00c00.parquet"
    out_file.write_bytes(b"corrupted content")

    checkpoint = {
        "release": PINNED_RELEASE,
        "tool": PINNED_TOOL,
        "bbox": list(TUNISIA_BBOX),
        "cell_size_degrees": DEFAULT_CELL_SIZE,
        "expected_cell_count": 40,
        "cells": [
            {
                "cell_id": "r00c00",
                "bbox": [7.4, 30.1, 8.4, 31.1],
                "status": "data",
                "rows": 50,
                "path": "roads-r00c00.parquet",
                "sha256": "a" * 64,
                "bytes": 17,
            }
        ],
    }
    (tmp_path / "checkpoint.json").write_text(json.dumps(checkpoint))

    mock_batch = _make_mock_batch(["road", "road"])
    with patch("overturemaps.record_batch_reader", return_value=MockReader([mock_batch])):
        acquire(tmp_path, max_cells=1, retry_delay=0)

    new_sha = sha256_file(out_file)
    ckpt_data = json.loads((tmp_path / "checkpoint.json").read_text())
    assert ckpt_data["cells"][0]["sha256"] == new_sha


def test_scenario_l_duplicate_checkpoint_cell_rejected(tmp_path: Path) -> None:
    """L: Duplicate cell IDs in checkpoint fail closed."""
    cells = acquisition_cells()
    ckpt_path = tmp_path / "checkpoint.json"
    ckpt_data = {
        "release": PINNED_RELEASE,
        "expected_cell_count": 40,
        "cells": [
            {
                "cell_id": "r00c00",
                "bbox": [7.4, 30.1, 8.4, 31.1],
                "status": "empty",
                "rows": 0,
                "path": None,
                "sha256": None,
                "bytes": 0,
            },
            {
                "cell_id": "r00c00",
                "bbox": [7.4, 30.1, 8.4, 31.1],
                "status": "empty",
                "rows": 0,
                "path": None,
                "sha256": None,
                "bytes": 0,
            },
        ],
    }
    ckpt_path.write_text(json.dumps(ckpt_data))
    with pytest.raises(ValueError, match="Duplicate cell_id"):
        _load_checkpoint(ckpt_path, cells)


def test_scenario_m_unknown_cell_rejected(tmp_path: Path) -> None:
    """M: Unknown cell ID not in the grid fails closed."""
    cells = acquisition_cells()
    ckpt_path = tmp_path / "checkpoint.json"
    ckpt_data = {
        "release": PINNED_RELEASE,
        "expected_cell_count": 40,
        "cells": [
            {
                "cell_id": "r99c99",
                "bbox": [0.0, 0.0, 1.0, 1.0],
                "status": "empty",
                "rows": 0,
                "path": None,
                "sha256": None,
                "bytes": 0,
            }
        ],
    }
    ckpt_path.write_text(json.dumps(ckpt_data))
    with pytest.raises(ValueError, match="Unknown or invalid cell_id"):
        _load_checkpoint(ckpt_path, cells)


def test_scenario_n_malformed_data_records_rejected() -> None:
    """N: Malformed DATA records (zero rows, bad path, invalid sha, non-positive bytes) rejected."""
    grid_map = {c.id: c for c in acquisition_cells()}

    with pytest.raises(ValueError, match="DATA cell .* must have rows > 0"):
        validate_cell_record(
            {
                "cell_id": "r00c00",
                "status": "data",
                "rows": 0,
                "path": "roads-r00c00.parquet",
                "sha256": "a" * 64,
                "bytes": 100,
            },
            grid_map,
        )

    with pytest.raises(ValueError, match="non-empty path"):
        validate_cell_record(
            {
                "cell_id": "r00c00",
                "status": "data",
                "rows": 10,
                "path": None,
                "sha256": "a" * 64,
                "bytes": 100,
            },
            grid_map,
        )

    with pytest.raises(ValueError, match="Unsafe path"):
        validate_cell_record(
            {
                "cell_id": "r00c00",
                "status": "data",
                "rows": 10,
                "path": "../roads.parquet",
                "sha256": "a" * 64,
                "bytes": 100,
            },
            grid_map,
        )

    with pytest.raises(ValueError, match="Invalid SHA-256"):
        validate_cell_record(
            {
                "cell_id": "r00c00",
                "status": "data",
                "rows": 10,
                "path": "roads-r00c00.parquet",
                "sha256": "not-a-sha",
                "bytes": 100,
            },
            grid_map,
        )

    with pytest.raises(ValueError, match="bytes > 0"):
        validate_cell_record(
            {
                "cell_id": "r00c00",
                "status": "data",
                "rows": 10,
                "path": "roads-r00c00.parquet",
                "sha256": "a" * 64,
                "bytes": 0,
            },
            grid_map,
        )


def test_scenario_o_malformed_empty_records_rejected() -> None:
    """O: Malformed EMPTY records (rows != 0, path != null, sha != null, bytes != 0) rejected."""
    grid_map = {c.id: c for c in acquisition_cells()}

    with pytest.raises(ValueError, match="EMPTY cell .* rows == 0"):
        validate_cell_record(
            {
                "cell_id": "r00c00",
                "status": "empty",
                "rows": 5,
                "path": None,
                "sha256": None,
                "bytes": 0,
            },
            grid_map,
        )

    with pytest.raises(ValueError, match="EMPTY cell .* path == null"):
        validate_cell_record(
            {
                "cell_id": "r00c00",
                "status": "empty",
                "rows": 0,
                "path": "roads-r00c00.parquet",
                "sha256": None,
                "bytes": 0,
            },
            grid_map,
        )

    with pytest.raises(ValueError, match="EMPTY cell .* sha256 == null"):
        validate_cell_record(
            {
                "cell_id": "r00c00",
                "status": "empty",
                "rows": 0,
                "path": None,
                "sha256": "a" * 64,
                "bytes": 0,
            },
            grid_map,
        )


def test_scenario_p_release_tool_grid_mismatch_rejected(tmp_path: Path) -> None:
    """P: Mismatch in release, tool, cell size, or cell count fails closed."""
    cells = acquisition_cells()
    ckpt_path = tmp_path / "checkpoint.json"

    # Release mismatch
    ckpt_path.write_text(
        json.dumps({"release": "2025-01-01.0", "expected_cell_count": 40, "cells": []})
    )
    with pytest.raises(ValueError, match="release mismatch"):
        _load_checkpoint(ckpt_path, cells)

    # Tool mismatch
    ckpt_path.write_text(
        json.dumps(
            {
                "release": PINNED_RELEASE,
                "tool": "other==0.1",
                "expected_cell_count": 40,
                "cells": [],
            }
        )
    )
    with pytest.raises(ValueError, match="tool mismatch"):
        _load_checkpoint(ckpt_path, cells)

    # Expected count mismatch
    ckpt_path.write_text(
        json.dumps(
            {
                "release": PINNED_RELEASE,
                "tool": PINNED_TOOL,
                "expected_cell_count": 10,
                "cells": [],
            }
        )
    )
    with pytest.raises(ValueError, match="expected_cell_count mismatch"):
        _load_checkpoint(ckpt_path, cells)


def test_scenario_q_mixed_complete_acquisition(tmp_path: Path) -> None:
    """Q: Complete acquisition with mixed DATA and EMPTY cells sets complete status and checksum."""
    cells = acquisition_cells()
    ckpt_cells = []
    for i, cell in enumerate(cells):
        if i % 2 == 0:
            part_file = tmp_path / f"roads-{cell.id}.parquet"
            part_file.write_bytes(f"content-{cell.id}".encode())
            ckpt_cells.append(
                {
                    "cell_id": cell.id,
                    "bbox": list(cell.bbox),
                    "status": "data",
                    "rows": 10 + i,
                    "path": part_file.name,
                    "sha256": sha256_file(part_file),
                    "bytes": part_file.stat().st_size,
                }
            )
        else:
            ckpt_cells.append(
                {
                    "cell_id": cell.id,
                    "bbox": list(cell.bbox),
                    "status": "empty",
                    "rows": 0,
                    "path": None,
                    "sha256": None,
                    "bytes": 0,
                }
            )

    ckpt_path = tmp_path / "checkpoint.json"
    ckpt_path.write_text(
        json.dumps(
            {
                "release": PINNED_RELEASE,
                "tool": PINNED_TOOL,
                "bbox": list(TUNISIA_BBOX),
                "cell_size_degrees": DEFAULT_CELL_SIZE,
                "expected_cell_count": 40,
                "cells": ckpt_cells,
            }
        )
    )

    manifest = acquire(tmp_path, max_cells=0, retry_delay=0)
    assert manifest["status"] == "complete"
    assert manifest["completed_cell_count"] == 40
    assert manifest["data_cell_count"] == 20
    assert manifest["empty_cell_count"] == 20
    assert manifest["missing_cell_count"] == 0
    assert manifest["artifact_checksum_sha256"] is not None
    assert len(manifest["artifact_checksum_sha256"]) == 64


def test_scenario_r_incomplete_acquisition_manifest(tmp_path: Path) -> None:
    """R: Incomplete acquisition produces status=incomplete and artifact_checksum_sha256=null."""
    mock_batch = _make_mock_batch(["road"])
    with patch("overturemaps.record_batch_reader", return_value=MockReader([mock_batch])):
        manifest = acquire(tmp_path, max_cells=2, retry_delay=0)

    assert manifest["status"] == "incomplete"
    assert manifest["completed_cell_count"] == 2
    assert manifest["missing_cell_count"] == 38
    assert manifest["artifact_checksum_sha256"] is None


def test_scenario_s_deterministic_logical_checksum() -> None:
    """S: Checksum is independent of cell input ordering and dictionary key ordering."""
    cell_a = {
        "cell_id": "r00c00",
        "bbox": [7.4, 30.1, 8.4, 31.1],
        "status": "data",
        "rows": 100,
        "path": "roads-r00c00.parquet",
        "sha256": "a" * 64,
        "bytes": 1024,
    }
    cell_b = {
        "cell_id": "r00c01",
        "bbox": [8.4, 30.1, 9.4, 31.1],
        "status": "empty",
        "rows": 0,
        "path": None,
        "sha256": None,
        "bytes": 0,
    }

    sha1 = dataset_checksum([cell_a, cell_b])
    sha2 = dataset_checksum([cell_b, cell_a])
    assert sha1 == sha2


def test_scenario_t_semantic_checksum_changes() -> None:
    """T: Checksum changes when status, SHA, row count, or grid configuration changes."""
    base_data = {
        "cell_id": "r00c00",
        "bbox": [7.4, 30.1, 8.4, 31.1],
        "status": "data",
        "rows": 100,
        "path": "roads-r00c00.parquet",
        "sha256": "a" * 64,
        "bytes": 1024,
    }
    base_sha = dataset_checksum([base_data])

    # Status change DATA -> EMPTY
    empty_variant = dict(base_data, status="empty", rows=0, path=None, sha256=None, bytes=0)
    assert dataset_checksum([empty_variant]) != base_sha

    # SHA change
    sha_variant = dict(base_data, sha256="b" * 64)
    assert dataset_checksum([sha_variant]) != base_sha

    # Rows change
    rows_variant = dict(base_data, rows=200)
    assert dataset_checksum([rows_variant]) != base_sha

    # Release change
    assert dataset_checksum([base_data], release="2026-09-01.0") != base_sha


def test_scenario_u_legacy_valid_data_checkpoint_normalizes() -> None:
    """U: Legacy checkpoint with valid parts and no status normalizes safely to status=data."""
    grid_map = {c.id: c for c in acquisition_cells()}
    legacy_record = {
        "cell_id": "r00c00",
        "bbox": [7.4, 30.1, 8.4, 31.1],
        "rows": 50,
        "path": "roads-r00c00.parquet",
        "sha256": "c" * 64,
        "bytes": 2048,
    }
    normalized = validate_cell_record(legacy_record, grid_map)
    assert normalized["status"] == "data"
    assert normalized["cell_id"] == "r00c00"
    assert normalized["rows"] == 50


def test_scenario_v_ambiguous_legacy_checkpoint_fails_closed() -> None:
    """V: Legacy entry with rows=0 or missing fields fails closed."""
    grid_map = {c.id: c for c in acquisition_cells()}
    ambiguous_record = {
        "cell_id": "r00c00",
        "bbox": [7.4, 30.1, 8.4, 31.1],
        "rows": 0,
        "path": None,
        "sha256": None,
    }
    with pytest.raises(ValueError, match="Ambiguous or missing status"):
        validate_cell_record(ambiguous_record, grid_map)


# --- Task 5 Ingestion Verifier Tests (A through J) ---


def _build_mock_acquisition_directory(
    tmp_path: Path,
    data_indices: list[int] | None = None,
) -> tuple[dict[str, Any], list[Path]]:
    """Helper to construct a valid 40-cell acquisition directory with mixed DATA/EMPTY cells."""
    cells = acquisition_cells()
    if data_indices is None:
        data_indices = [0, 1, 5, 10, 20, 39]  # Default 6 DATA cells, 34 EMPTY cells

    manifest_cells: list[dict[str, Any]] = []
    data_parts: list[dict[str, Any]] = []
    part_paths: list[Path] = []
    total_rows = 0

    for idx, cell in enumerate(cells):
        if idx in data_indices:
            file_path = tmp_path / f"roads-{cell.id}.parquet"
            file_path.write_bytes(f"mock-parquet-data-for-{cell.id}".encode())
            sha = sha256_file(file_path)
            rows = (idx + 1) * 10
            total_rows += rows
            cell_data = {
                "cell_id": cell.id,
                "bbox": list(cell.bbox),
                "status": "data",
                "rows": rows,
                "path": file_path.name,
                "sha256": sha,
                "bytes": file_path.stat().st_size,
            }
            manifest_cells.append(cell_data)
            data_parts.append(cell_data)
            part_paths.append(file_path)
        else:
            manifest_cells.append(
                {
                    "cell_id": cell.id,
                    "bbox": list(cell.bbox),
                    "status": "empty",
                    "rows": 0,
                    "path": None,
                    "sha256": None,
                    "bytes": 0,
                }
            )

    logical_sha = dataset_checksum(manifest_cells)
    manifest = {
        "manifest_version": "stage4-roads-acquisition-v2",
        "status": "complete",
        "release": PINNED_RELEASE,
        "tool": PINNED_TOOL,
        "source": "Overture Transportation — segment",
        "bbox": list(TUNISIA_BBOX),
        "cell_size_degrees": DEFAULT_CELL_SIZE,
        "exact_tunisia_filter": "applied during PostGIS publication",
        "expected_cell_count": 40,
        "completed_cell_count": 40,
        "data_cell_count": len(data_parts),
        "empty_cell_count": 40 - len(data_parts),
        "missing_cell_count": 0,
        "row_count_before_exact_tunisia_filter": total_rows,
        "cells": manifest_cells,
        "parts": data_parts,
        "artifact_checksum_sha256": logical_sha,
    }
    (tmp_path / "acquisition_manifest.json").write_text(json.dumps(manifest, indent=2))
    return manifest, part_paths


def test_task5_a_h_i_complete_mixed_manifest_accepted(tmp_path: Path) -> None:
    """Task 5 A, H, I: Complete mixed DATA+EMPTY accepted, parts < 40, only DATA returned."""
    manifest, expected_paths = _build_mock_acquisition_directory(tmp_path)
    expected_bytes = sum(part.stat().st_size for part in expected_paths)
    verified = verify_acquisition_directory(
        tmp_path,
        expected_checksum=manifest["artifact_checksum_sha256"],
        expected_bytes=expected_bytes,
    )

    assert verified["release"] == PINNED_RELEASE
    assert verified["checksum_sha256"] == manifest["artifact_checksum_sha256"]
    assert verified["bytes"] == expected_bytes
    # Only DATA parts returned
    assert verified["parts"] == expected_paths
    assert len(verified["parts"]) == manifest["data_cell_count"]
    assert len(verified["parts"]) < 40


@pytest.mark.parametrize(
    ("expected_checksum", "expected_bytes", "message"),
    [
        ("f" * 64, None, "source checksum mismatch"),
        (None, 1, "aggregate byte count mismatch"),
    ],
)
def test_task5_pinned_aggregate_provenance_mismatch_rejected(
    tmp_path: Path,
    expected_checksum: str | None,
    expected_bytes: int | None,
    message: str,
) -> None:
    manifest, parts = _build_mock_acquisition_directory(tmp_path, data_indices=[0])
    if expected_checksum is None:
        expected_checksum = manifest["artifact_checksum_sha256"]
    with pytest.raises(ValueError, match=message):
        verify_acquisition_directory(
            tmp_path,
            expected_checksum=expected_checksum,
            expected_bytes=expected_bytes,
        )


def test_task5_pinned_aggregate_provenance_requires_acquisition_manifest(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="require an acquisition manifest"):
        verify_acquisition_directory(tmp_path, expected_checksum="a" * 64)


def test_task5_b_empty_cell_no_file_and_unexpected_file_rejected(tmp_path: Path) -> None:
    """Task 5 B: EMPTY cell requires no file; unexpected file for EMPTY cell rejected."""
    _build_mock_acquisition_directory(tmp_path, data_indices=[0])
    # r00c01 is EMPTY; create an unexpected file for it
    unexpected = tmp_path / "roads-r00c01.parquet"
    unexpected.write_bytes(b"unexpected file")

    with pytest.raises(ValueError, match="Unexpected physical file exists for EMPTY cell r00c01"):
        verify_acquisition_directory(tmp_path)


def test_task5_c_missing_data_part_rejected(tmp_path: Path) -> None:
    """Task 5 C: Missing physical DATA part file rejected."""
    _build_mock_acquisition_directory(tmp_path, data_indices=[0, 1])
    # Delete physical file for r00c00
    (tmp_path / "roads-r00c00.parquet").unlink()

    with pytest.raises(ValueError, match="part file missing"):
        verify_acquisition_directory(tmp_path)


def test_task5_d_corrupt_data_sha_rejected(tmp_path: Path) -> None:
    """Task 5 D: Corrupt DATA SHA-256 (file modified) rejected."""
    _build_mock_acquisition_directory(tmp_path, data_indices=[0])
    # Modify physical file content without changing size (or modify size)
    (tmp_path / "roads-r00c00.parquet").write_bytes(b"altered-content-same-length!")

    with pytest.raises(ValueError, match="size mismatch|checksum mismatch"):
        verify_acquisition_directory(tmp_path)


def test_task5_e_malformed_empty_rejected(tmp_path: Path) -> None:
    """Task 5 E: Malformed EMPTY record in manifest rejected."""
    manifest, _ = _build_mock_acquisition_directory(tmp_path, data_indices=[0])
    # Corrupt an EMPTY cell in manifest (e.g. set rows = 5)
    for c in manifest["cells"]:
        if c["status"] == "empty":
            c["rows"] = 5
            break
    (tmp_path / "acquisition_manifest.json").write_text(json.dumps(manifest))

    with pytest.raises(ValueError, match="EMPTY cell .* rows == 0"):
        verify_acquisition_directory(tmp_path)


def test_task5_f_completed_count_mismatch_rejected(tmp_path: Path) -> None:
    """Task 5 F: Completed count != expected (e.g. 39 instead of 40) rejected."""
    manifest, _ = _build_mock_acquisition_directory(tmp_path, data_indices=[0])
    manifest["cells"].pop()  # Remove 1 cell
    manifest["completed_cell_count"] = 39
    (tmp_path / "acquisition_manifest.json").write_text(json.dumps(manifest))

    with pytest.raises(ValueError, match="completed_cell_count mismatch|cell list count mismatch"):
        verify_acquisition_directory(tmp_path)


def test_task5_g_logical_artifact_checksum_mismatch_rejected(tmp_path: Path) -> None:
    """Task 5 G: Logical artifact checksum mismatch in manifest rejected."""
    manifest, _ = _build_mock_acquisition_directory(tmp_path, data_indices=[0])
    manifest["artifact_checksum_sha256"] = "f" * 64
    (tmp_path / "acquisition_manifest.json").write_text(json.dumps(manifest))

    with pytest.raises(ValueError, match="dataset checksum mismatch"):
        verify_acquisition_directory(tmp_path)


def test_task5_j_duplicate_or_unknown_cells_rejected(tmp_path: Path) -> None:
    """Task 5 J: Duplicate or unknown cell in manifest rejected."""
    manifest, _ = _build_mock_acquisition_directory(tmp_path, data_indices=[0])
    # Replace last cell with unknown cell
    manifest["cells"][-1]["cell_id"] = "r99c99"
    (tmp_path / "acquisition_manifest.json").write_text(json.dumps(manifest))

    with pytest.raises(ValueError, match="Unknown or invalid cell_id"):
        verify_acquisition_directory(tmp_path)


# --- Semantic Route Normalization & Multilingual Name Tests ---


