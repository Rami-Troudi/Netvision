import asyncio
from typing import Any

import asyncpg

from .config import Settings
from .errors import ServiceFailure


async def database_pool(settings: Settings) -> asyncpg.Pool:
    return await asyncpg.create_pool(settings.database_url, min_size=1, max_size=5, timeout=5)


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
                    state.pool = await database_pool(state.settings)
                except Exception as exc:
                    raise ServiceFailure("postgres", "database unavailable") from exc
    return state.pool
