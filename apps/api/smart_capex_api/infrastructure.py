import asyncio
import json
from collections.abc import Awaitable, Callable
from typing import Any

import asyncpg
from redis.asyncio import Redis

from .config import Settings
from .errors import ServiceFailure


async def cache_aside_json(
    redis: Redis,
    key: str,
    ttl: int,
    loader: Callable[[], Awaitable[list[dict[str, Any]]]],
) -> tuple[list[dict[str, Any]], str]:
    try:
        cached = await redis.get(key)
        if cached is not None:
            return json.loads(cached), "hit"
    except Exception:
        data = await loader()
        return data, "bypass"

    data = await loader()
    try:
        await redis.set(key, json.dumps(data, default=str), ex=ttl)
    except Exception:
        return data, "bypass"
    return data, "miss"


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
                    raise ServiceFailure("postgres", "authoritative database unavailable") from exc
    return state.pool
