import hashlib
import sys
from pathlib import Path

repo_root = Path(__file__).resolve().parents[4]
if str(repo_root / "scripts") not in sys.path:
    sys.path.insert(0, str(repo_root / "scripts"))

from acquire_phase3_roads import acquisition_cells, dataset_checksum  # noqa: E402


def test_acquisition_grid_is_complete_stable_and_non_overlapping():
    cells = acquisition_cells()
    assert len(cells) == 40
    assert cells[0].id == "r00c00"
    assert cells[-1].id == "r07c04"
    assert len({cell.id for cell in cells}) == len(cells)
    assert min(cell.bbox[0] for cell in cells) == 7.4
    assert max(cell.bbox[2] for cell in cells) == 11.7
    assert min(cell.bbox[1] for cell in cells) == 30.1
    assert max(cell.bbox[3] for cell in cells) == 37.6


def test_dataset_checksum_depends_on_paths_and_part_checksums():
    first = hashlib.sha256(b"first").hexdigest()
    second = hashlib.sha256(b"second").hexdigest()
    parts = [
        {"path": "roads-r00c01.parquet", "sha256": second},
        {"path": "roads-r00c00.parquet", "sha256": first},
    ]
    assert dataset_checksum(parts) == dataset_checksum(list(reversed(parts)))
    changed = [*parts[:-1], {"path": parts[-1]["path"], "sha256": second}]
    assert dataset_checksum(parts) != dataset_checksum(changed)
