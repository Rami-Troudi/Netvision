#!/usr/bin/env python3
"""Resumable acquisition of pinned Overture road segments for Tunisia.

The national bounding box is split into deterministic cells. Each completed
cell reaches an explicit state: DATA (>= 1 road segments written to an immutable
GeoParquet part with checksum) or EMPTY (query succeeded correctly with zero
road segments, requiring no physical file). Interrupted runs resume without
re-downloading completed DATA or EMPTY cells. Publication remains blocked until
every expected cell is present and the dataset manifest is complete. Exact
Tunisia geometry filtering happens in the PostGIS publication loader.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

PINNED_RELEASE = "2026-08-19.0"
PINNED_TOOL = "overturemaps==1.0.1"
TUNISIA_BBOX = (7.4, 30.1, 11.7, 37.6)
DEFAULT_CELL_SIZE = 1.0
DEFAULT_OUTPUT = Path("external/phase3/roads-2026-08-19.0")
MAX_RETRIES = 3
DEFAULT_RETRY_DELAY = 1.0


@dataclass(frozen=True)
class AcquisitionCell:
    id: str
    bbox: tuple[float, float, float, float]


def acquisition_cells(
    bbox: tuple[float, float, float, float] = TUNISIA_BBOX,
    cell_size: float = DEFAULT_CELL_SIZE,
) -> list[AcquisitionCell]:
    """Generate the deterministic row-major acquisition grid cells for the bounding box."""
    if cell_size <= 0:
        raise ValueError("cell_size must be positive")
    west, south, east, north = bbox
    columns = math.ceil(round(east - west, 9) / cell_size)
    rows = math.ceil(round(north - south, 9) / cell_size)
    cells: list[AcquisitionCell] = []
    for row in range(rows):
        cell_south = round(south + row * cell_size, 7)
        cell_north = round(min(north, cell_south + cell_size), 7)
        for column in range(columns):
            cell_west = round(west + column * cell_size, 7)
            cell_east = round(min(east, cell_west + cell_size), 7)
            cells.append(
                AcquisitionCell(
                    id=f"r{row:02d}c{column:02d}",
                    bbox=(cell_west, cell_south, cell_east, cell_north),
                )
            )
    return cells


def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    """Compute SHA-256 hex digest of a local file."""
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def dataset_checksum(
    cells: Iterable[dict[str, Any]],
    release: str = PINNED_RELEASE,
    tool: str = PINNED_TOOL,
    bbox: tuple[float, float, float, float] = TUNISIA_BBOX,
    cell_size: float = DEFAULT_CELL_SIZE,
) -> str:
    """Compute deterministic canonical SHA-256 checksum of the acquisition dataset."""
    grid_cells = {c.id: c for c in acquisition_cells(bbox=bbox, cell_size=cell_size)}
    canonical_cells = []

    for item in sorted(cells, key=lambda x: str(x.get("cell_id") or x.get("path") or "")):
        cell_id = item.get("cell_id")
        path_str = item.get("path")
        if not cell_id and path_str:
            import re
            m = re.search(r"roads-(r\d+c\d+)", str(path_str))
            if m:
                cell_id = m.group(1)

        if not cell_id:
            raise ValueError(f"Cannot determine cell_id for item: {item}")

        status = str(item.get("status", "")).lower()
        if not status:
            if item.get("sha256") and item.get("path"):
                status = "data"
            else:
                status = "empty"

        if status not in ("data", "empty"):
            raise ValueError(f"Invalid status '{status}' for cell {cell_id}")

        cell_bbox = item.get("bbox")
        if cell_bbox is None and cell_id in grid_cells:
            cell_bbox = list(grid_cells[cell_id].bbox)
        elif cell_bbox is None:
            cell_bbox = [0.0, 0.0, 0.0, 0.0]

        rows = int(item.get("rows", 0))
        record: dict[str, Any] = {
            "bbox": [round(float(coord), 7) for coord in cell_bbox],
            "cell_id": str(cell_id),
            "rows": rows,
            "status": status,
        }

        if status == "data":
            sha = str(item.get("sha256", "")).lower()
            if len(sha) != 64 or not all(ch in "0123456789abcdef" for ch in sha):
                raise ValueError(f"Invalid SHA-256 digest '{sha}' for DATA cell {cell_id}")
            record["bytes"] = int(item.get("bytes", 0))
            record["path"] = f"roads-{cell_id}.parquet"
            record["sha256"] = sha
        else:
            record["bytes"] = 0
            record["path"] = None
            record["sha256"] = None

        canonical_cells.append(record)

    payload = {
        "bbox": [round(float(coord), 7) for coord in bbox],
        "cell_size_degrees": round(float(cell_size), 7),
        "cells": canonical_cells,
        "release": str(release),
        "tool": str(tool),
    }
    canonical_bytes = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(canonical_bytes).hexdigest()


def _write_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    temporary = path.with_suffix(f"{path.suffix}.tmp")
    temporary.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def validate_cell_record(
    record: dict[str, Any],
    expected_cells: dict[str, AcquisitionCell],
) -> dict[str, Any]:
    """Strictly validate and normalize a single cell record."""
    if not isinstance(record, dict):
        raise ValueError("Cell record must be a dictionary")

    cell_id = record.get("cell_id")
    if not isinstance(cell_id, str) or cell_id not in expected_cells:
        raise ValueError(f"Unknown or invalid cell_id: {cell_id}")

    exp_cell = expected_cells[cell_id]
    bbox = record.get("bbox")
    if bbox is not None:
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            raise ValueError(f"Invalid bbox for cell {cell_id}")
        for actual_coord, exp_coord in zip(bbox, exp_cell.bbox):
            if abs(float(actual_coord) - exp_coord) > 1e-5:
                raise ValueError(
                    f"Bbox mismatch for cell {cell_id}: got {bbox}, expected {exp_cell.bbox}"
                )

    status = record.get("status")
    if status is None:
        if (
            record.get("path")
            and record.get("sha256")
            and isinstance(record.get("rows"), int)
            and record["rows"] > 0
        ):
            status = "data"
        else:
            raise ValueError(f"Ambiguous or missing status for legacy cell record {cell_id}")

    if not isinstance(status, str):
        raise ValueError(f"Status must be string for cell {cell_id}")
    status = status.lower()

    if status not in ("data", "empty"):
        raise ValueError(f"Invalid status '{status}' for cell {cell_id}; must be 'data' or 'empty'")

    rows = record.get("rows")
    if not isinstance(rows, int) or rows < 0:
        raise ValueError(f"Invalid row count '{rows}' for cell {cell_id}; must be non-negative integer")

    if status == "data":
        if rows <= 0:
            raise ValueError(f"DATA cell {cell_id} must have rows > 0, got {rows}")
        path_str = record.get("path")
        if not isinstance(path_str, str) or not path_str:
            raise ValueError(f"DATA cell {cell_id} must have non-empty path")
        path_obj = Path(path_str)
        if path_obj.name != path_str or ".." in path_str or "/" in path_str or "\\" in path_str:
            raise ValueError(f"Unsafe path '{path_str}' in cell {cell_id}")
        expected_name = f"roads-{cell_id}.parquet"
        if path_str != expected_name:
            raise ValueError(
                f"Path '{path_str}' does not match expected naming '{expected_name}' for cell {cell_id}"
            )

        sha = record.get("sha256")
        if (
            not isinstance(sha, str)
            or len(sha) != 64
            or not all(c in "0123456789abcdef" for c in sha.lower())
        ):
            raise ValueError(f"Invalid SHA-256 for DATA cell {cell_id}: {sha}")
        sha = sha.lower()

        byte_count = record.get("bytes")
        if not isinstance(byte_count, int) or byte_count <= 0:
            raise ValueError(f"DATA cell {cell_id} must have bytes > 0, got {byte_count}")

        return {
            "cell_id": cell_id,
            "bbox": list(exp_cell.bbox),
            "status": "data",
            "rows": rows,
            "path": path_str,
            "sha256": sha,
            "bytes": byte_count,
        }
    else:
        if rows != 0:
            raise ValueError(f"EMPTY cell {cell_id} must have rows == 0, got {rows}")
        if record.get("path") is not None:
            raise ValueError(f"EMPTY cell {cell_id} must have path == null, got {record.get('path')}")
        if record.get("sha256") is not None:
            raise ValueError(f"EMPTY cell {cell_id} must have sha256 == null, got {record.get('sha256')}")
        byte_count = record.get("bytes", 0)
        if byte_count not in (0, None):
            raise ValueError(f"EMPTY cell {cell_id} must have bytes == 0 or null, got {byte_count}")

        return {
            "cell_id": cell_id,
            "bbox": list(exp_cell.bbox),
            "status": "empty",
            "rows": 0,
            "path": None,
            "sha256": None,
            "bytes": 0,
        }


def _load_checkpoint(
    path: Path,
    expected_cells: list[AcquisitionCell],
    cell_size: float = DEFAULT_CELL_SIZE,
    release: str = PINNED_RELEASE,
    tool: str = PINNED_TOOL,
    bbox: tuple[float, float, float, float] = TUNISIA_BBOX,
) -> dict[str, Any]:
    """Load and strictly validate checkpoint state, failing closed on corruption."""
    if not path.exists():
        return {
            "release": release,
            "tool": tool,
            "bbox": list(bbox),
            "cell_size_degrees": cell_size,
            "expected_cell_count": len(expected_cells),
            "cells": [],
        }

    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"Checkpoint is not valid JSON: {exc}") from exc

    if not isinstance(payload, dict):
        raise ValueError("Checkpoint must be a JSON object")

    if payload.get("release") != release:
        raise ValueError(
            f"Checkpoint release mismatch: expected '{release}', got '{payload.get('release')}'"
        )
    if "tool" in payload and payload["tool"] != tool:
        raise ValueError(
            f"Checkpoint tool mismatch: expected '{tool}', got '{payload.get('tool')}'"
        )
    if "cell_size_degrees" in payload and abs(float(payload["cell_size_degrees"]) - cell_size) > 1e-5:
        raise ValueError(
            f"Checkpoint cell_size mismatch: expected {cell_size}, got {payload.get('cell_size_degrees')}"
        )
    if "expected_cell_count" in payload and int(payload["expected_cell_count"]) != len(expected_cells):
        raise ValueError(
            f"Checkpoint expected_cell_count mismatch: expected {len(expected_cells)}, got {payload.get('expected_cell_count')}"
        )
    if "bbox" in payload:
        ckpt_bbox = payload["bbox"]
        if not isinstance(ckpt_bbox, (list, tuple)) or len(ckpt_bbox) != 4 or any(
            abs(float(a) - b) > 1e-5 for a, b in zip(ckpt_bbox, bbox)
        ):
            raise ValueError(f"Checkpoint bbox mismatch: expected {list(bbox)}, got {ckpt_bbox}")

    raw_cells = payload.get("cells")
    if raw_cells is None:
        raw_cells = payload.get("parts", [])
    if not isinstance(raw_cells, list):
        raise ValueError("Checkpoint 'cells' must be a list")

    expected_cells_map = {c.id: c for c in expected_cells}
    seen_ids: set[str] = set()
    validated_cells: list[dict[str, Any]] = []

    for raw in raw_cells:
        validated = validate_cell_record(raw, expected_cells_map)
        cid = validated["cell_id"]
        if cid in seen_ids:
            raise ValueError(f"Duplicate cell_id '{cid}' in checkpoint")
        seen_ids.add(cid)
        validated_cells.append(validated)

    return {
        "release": release,
        "tool": tool,
        "bbox": list(bbox),
        "cell_size_degrees": cell_size,
        "expected_cell_count": len(expected_cells),
        "cells": sorted(validated_cells, key=lambda c: c["cell_id"]),
    }


def acquire_cell(
    cell: AcquisitionCell,
    output_path: Path,
    release: str = PINNED_RELEASE,
    max_retries: int = MAX_RETRIES,
    retry_delay: float = DEFAULT_RETRY_DELAY,
) -> dict[str, Any]:
    """Acquire a single cell from Overture with explicit DATA vs EMPTY state handling."""
    import pyarrow.compute as pc
    import pyarrow.parquet as pq
    from overturemaps import record_batch_reader

    temporary = output_path.with_suffix(".partial.parquet")
    last_error: Exception | None = None

    for attempt in range(1, max_retries + 1):
        temporary.unlink(missing_ok=True)
        try:
            reader = record_batch_reader(
                "segment",
                bbox=cell.bbox,
                release=release,
                stac=True,
            )
            if reader is None:
                raise RuntimeError(f"Overture returned no reader for {cell.id}")

            subtype_index = reader.schema.get_field_index("subtype")
            if subtype_index < 0:
                raise RuntimeError("Overture segment schema lacks subtype")

            row_count = 0
            writer = None
            try:
                for batch in reader:
                    filtered = batch.filter(pc.equal(batch.column(subtype_index), "road"))
                    if filtered.num_rows:
                        if writer is None:
                            writer = pq.ParquetWriter(temporary, reader.schema, compression="zstd")
                        writer.write_batch(filtered)
                        row_count += filtered.num_rows
            finally:
                if writer is not None:
                    writer.close()

            if row_count == 0:
                # Query succeeded legitimately with zero road segments (EMPTY cell)
                temporary.unlink(missing_ok=True)
                output_path.unlink(missing_ok=True)
                return {
                    "cell_id": cell.id,
                    "bbox": list(cell.bbox),
                    "status": "empty",
                    "rows": 0,
                    "path": None,
                    "sha256": None,
                    "bytes": 0,
                }

            # Query succeeded with >= 1 road rows (DATA cell)
            os.replace(temporary, output_path)
            return {
                "cell_id": cell.id,
                "bbox": list(cell.bbox),
                "status": "data",
                "rows": row_count,
                "path": output_path.name,
                "sha256": sha256_file(output_path),
                "bytes": output_path.stat().st_size,
            }

        except RuntimeError as exc:
            if str(exc) == "Overture segment schema lacks subtype":
                temporary.unlink(missing_ok=True)
                raise
            last_error = exc
            temporary.unlink(missing_ok=True)
            if attempt < max_retries and retry_delay > 0:
                import time
                time.sleep(retry_delay)
        except Exception as exc:
            last_error = exc
            temporary.unlink(missing_ok=True)
            if attempt < max_retries and retry_delay > 0:
                import time
                time.sleep(retry_delay)

    if last_error is not None:
        raise last_error
    raise RuntimeError(f"Failed to acquire cell {cell.id} after {max_retries} attempts")


def acquire(
    output_dir: Path,
    max_cells: int = 1,
    cell_size: float = DEFAULT_CELL_SIZE,
    bbox: tuple[float, float, float, float] = TUNISIA_BBOX,
    release: str = PINNED_RELEASE,
    tool: str = PINNED_TOOL,
    retry_delay: float = DEFAULT_RETRY_DELAY,
    expected_checksum: str | None = None,
    expected_bytes: int | None = None,
) -> dict[str, Any]:
    """Execute resumable road acquisition across the governed bounding box grid."""
    output_dir.mkdir(parents=True, exist_ok=True)
    cells = acquisition_cells(bbox=bbox, cell_size=cell_size)
    checkpoint_path = output_dir / "checkpoint.json"
    checkpoint = _load_checkpoint(
        checkpoint_path,
        expected_cells=cells,
        cell_size=cell_size,
        release=release,
        tool=tool,
        bbox=bbox,
    )
    completed: dict[str, dict[str, Any]] = {c["cell_id"]: c for c in checkpoint.get("cells", [])}

    acquired_count = 0

    for cell in cells:
        if cell.id in completed:
            record = completed[cell.id]
            if record["status"] == "data":
                part_path = output_dir / str(record["path"])
                if part_path.is_file() and sha256_file(part_path) == record["sha256"]:
                    continue
                completed.pop(cell.id)
            elif record["status"] == "empty":
                continue

        if max_cells > 0 and acquired_count >= max_cells:
            break

        part_path = output_dir / f"roads-{cell.id}.parquet"
        cell_result = acquire_cell(
            cell,
            part_path,
            release=release,
            retry_delay=retry_delay,
        )
        completed[cell.id] = cell_result
        acquired_count += 1

        _write_json_atomic(
            checkpoint_path,
            {
                "release": release,
                "tool": tool,
                "bbox": list(bbox),
                "cell_size_degrees": cell_size,
                "expected_cell_count": len(cells),
                "cells": sorted(completed.values(), key=lambda c: c["cell_id"]),
            },
        )

    all_completed_cells = sorted(completed.values(), key=lambda c: c["cell_id"])
    data_cells = [c for c in all_completed_cells if c["status"] == "data"]
    empty_cells = [c for c in all_completed_cells if c["status"] == "empty"]

    is_complete = len(all_completed_cells) == len(cells)

    manifest: dict[str, Any] = {
        "manifest_version": "stage4-roads-acquisition-v2",
        "status": "complete" if is_complete else "incomplete",
        "release": release,
        "tool": tool,
        "source": "Overture Transportation — segment",
        "bbox": list(bbox),
        "cell_size_degrees": cell_size,
        "exact_tunisia_filter": "applied during PostGIS publication",
        "expected_cell_count": len(cells),
        "completed_cell_count": len(all_completed_cells),
        "data_cell_count": len(data_cells),
        "empty_cell_count": len(empty_cells),
        "missing_cell_count": len(cells) - len(all_completed_cells),
        "row_count_before_exact_tunisia_filter": sum(int(c["rows"]) for c in data_cells),
        "cells": all_completed_cells,
        "parts": data_cells,
        "artifact_checksum_sha256": (
            dataset_checksum(
                all_completed_cells,
                release=release,
                tool=tool,
                bbox=bbox,
                cell_size=cell_size,
            )
            if is_complete
            else None
        ),
    }
    _write_json_atomic(output_dir / "acquisition_manifest.json", manifest)
    if expected_checksum is not None:
        if not is_complete:
            raise ValueError("A checksum-pinned Overture Roads source must be fully acquired")
        if manifest["artifact_checksum_sha256"] != expected_checksum:
            raise ValueError(
                "Overture Roads dataset checksum mismatch: "
                f"expected {expected_checksum}, got {manifest['artifact_checksum_sha256']}"
            )
    if expected_bytes is not None:
        if not is_complete:
            raise ValueError("A byte-pinned Overture Roads source must be fully acquired")
        actual_bytes = sum(int(cell["bytes"]) for cell in data_cells)
        if actual_bytes != expected_bytes:
            raise ValueError(
                f"Overture Roads aggregate byte count mismatch: expected {expected_bytes}, got {actual_bytes}"
            )
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Acquire pinned Overture Tunisia road parts")
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument(
        "--max-cells",
        type=int,
        default=1,
        help="Maximum new cells for this invocation; 0 processes all remaining cells",
    )
    parser.add_argument("--cell-size", type=float, default=DEFAULT_CELL_SIZE)
    parser.add_argument("--release", default=PINNED_RELEASE)
    parser.add_argument("--expected-checksum")
    parser.add_argument("--expected-bytes", type=int)
    args = parser.parse_args()
    if args.max_cells < 0:
        raise SystemExit("--max-cells must be zero or positive")
    if args.expected_bytes is not None and args.expected_bytes <= 0:
        raise SystemExit("--expected-bytes must be positive")
    print(
        json.dumps(
            acquire(
                args.output_dir,
                args.max_cells,
                args.cell_size,
                release=args.release,
                expected_checksum=args.expected_checksum,
                expected_bytes=args.expected_bytes,
            ),
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
