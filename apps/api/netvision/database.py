"""The connection to PostgreSQL, its tables, and the network of a first start."""

from __future__ import annotations

import asyncio
import logging
import os
import sys
from pathlib import Path
from typing import Any

import asyncpg

from .config import Settings

logger = logging.getLogger(__name__)
SCHEMA = Path(__file__).with_name("schema.sql")
LOCK = 7_301_944
"""Two APIs that start together must not both create the tables."""

DATABASE_LOST = (
    asyncpg.PostgresConnectionError,
    asyncpg.OperatorInterventionError,  # shutting down, starting up
    asyncpg.TooManyConnectionsError,
    asyncpg.InterfaceError,
    OSError,  # includes refused connections and timeouts
)


class DatabaseUnavailable(Exception):
    """Answered as a 503, without the details of the connection."""


def is_database_lost(exc: Exception) -> bool:
    """Tell a lost database from a wrong query argument or a missing file."""
    if isinstance(exc, asyncpg.DataError) or getattr(exc, "filename", None) is not None:
        return False
    return isinstance(exc, DATABASE_LOST)


async def open_pool(settings: Settings) -> asyncpg.Pool:
    """Connect, and create the tables that are missing."""
    pool = await asyncpg.create_pool(settings.database_url, min_size=1, max_size=5, timeout=5)
    try:
        async with pool.acquire() as conn, conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock($1)", LOCK)
            await conn.execute(SCHEMA.read_text(encoding="utf-8"))
    except BaseException:
        await pool.close()
        raise
    return pool


async def shared_pool(state: Any) -> asyncpg.Pool:
    """The pool of the application, opened by the first request if startup could not.

    One request opens it while the others wait: without the lock each of them would
    open its own pool, and all but the last would keep their connections for nothing.
    """
    if state.pool is None:
        if getattr(state, "pool_lock", None) is None:
            state.pool_lock = asyncio.Lock()
        async with state.pool_lock:
            if state.pool is None:
                try:
                    state.pool = await open_pool(state.settings)
                except Exception as exc:
                    logger.warning("the database does not answer: %r", exc)
                    raise DatabaseUnavailable from exc
    return state.pool


async def load_first_network(state: Any) -> None:
    """Make the synthetic network when there is none, in a process of its own."""
    for _ in range(60):
        try:
            pool = await shared_pool(state)
            break
        except DatabaseUnavailable:
            await asyncio.sleep(2)
    else:
        return
    if await pool.fetchval("SELECT count(*) FROM netvision.dataset"):
        return
    state.preparing = True
    try:
        process = await asyncio.create_subprocess_exec(
            sys.executable,
            "-m",
            "netvision.synthetic",
            env={**os.environ, "DATABASE_URL": state.settings.database_url},
        )
        try:
            if await process.wait():
                logger.error("the synthetic network could not be loaded")
        except asyncio.CancelledError:
            process.kill()
            raise
    finally:
        state.preparing = False
