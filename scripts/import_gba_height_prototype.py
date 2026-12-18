#!/usr/bin/env python3
"""Backward-compatible entry point for the governed GBA height pipeline.

The former one-off prototype importer is intentionally reduced to a wrapper so
there is one implementation of raster validation, coverage union, and
resumable source semantics.
"""

from __future__ import annotations

import argparse
import asyncio
import os
from pathlib import Path

import asyncpg
from import_gba_height_pipeline import HEIGHT_SOURCE_ROOT, import_raster


async def import_height(db_url: str, raster_path: Path, source_url: str) -> dict[str, int | str]:
    conn = await asyncpg.connect(db_url)
    try:
        return await import_raster(conn, raster_path, source_url, overwrite_existing=True)
    finally:
        await conn.close()


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-url", default=os.environ.get("DATABASE_URL"))
    parser.add_argument("--raster", type=Path, required=True)
    parser.add_argument("--source-url", default=HEIGHT_SOURCE_ROOT)
    args = parser.parse_args()
    if not args.db_url:
        raise ValueError("DATABASE_URL must be specified or set in environment")
    result = await import_height(args.db_url, args.raster, args.source_url)
    print(result)


if __name__ == "__main__":
    asyncio.run(main())
