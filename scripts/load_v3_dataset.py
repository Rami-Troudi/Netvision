#!/usr/bin/env python3
"""Load a V3 dataset (cells.csv + cell_day.csv.gz) into netvision_v3 and run the engine.

Reads the generator's manifest.json for the dataset revision and the synthetic
flag. labels.csv is never read. The loaded dataset becomes the active one.

  DATABASE_URL=postgresql://... uv run --project apps/api python scripts/load_v3_dataset.py \
      --data data/local/v3_synthetic
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "api"))

from smart_capex_api.v3_load import EmptyNetwork, load  # noqa: E402


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--data", default=str(ROOT / "data" / "local" / "v3_synthetic"))
    p.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    p.add_argument(
        "--advise",
        action="store_true",
        help="also simulate every applicable action per cell and store the best (slow: minutes)",
    )
    args = p.parse_args()
    if not args.database_url:
        p.error("--database-url or DATABASE_URL is required")
    try:
        summary = asyncio.run(load(Path(args.data), args.database_url, args.advise))
    except EmptyNetwork as exc:
        sys.exit(str(exc))
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
