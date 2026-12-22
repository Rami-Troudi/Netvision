import asyncio
import gzip
import importlib.util
import json
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[4] / "scripts" / "load_v3_dataset.py"
CELLS = (
    "cell_key,site_id,sector,technology,band,azimuth_deg,tilt_deg,height_m,power_dbm,"
    "max_power_dbm,bandwidth_mhz,longitude,latitude\n"
)
CELL = "A-1,A,1,4G,L800,0,4,30,43,46,10,10.0,36.0\n"
DAYS = "cell_key,day,prb,throughput_kbps,users,traffic_gb\n"


@pytest.mark.parametrize(
    ("cells", "days"),
    [
        (CELLS, DAYS + "A-1,2026-12-01,50,5000,2,10\n"),
        (CELLS + CELL, DAYS),
        (CELLS + CELL, DAYS + "other,2026-12-01,50,5000,2,10\n"),
    ],
)
def test_files_without_measured_cells_never_reach_the_database(tmp_path, cells, days) -> None:
    spec = importlib.util.spec_from_file_location("load_v3_dataset", SCRIPT)
    loader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loader)
    (tmp_path / "manifest.json").write_text(json.dumps({"dataset_revision": "r"}))
    (tmp_path / "cells.csv").write_text(cells)
    (tmp_path / "cell_day.csv.gz").write_bytes(gzip.compress(days.encode()))
    with pytest.raises(SystemExit, match="no measured cell"):
        asyncio.run(loader.load(tmp_path, "postgresql://unused.invalid/none"))
