import json
from collections.abc import Awaitable, Callable
from typing import Any

import asyncpg
from redis.asyncio import Redis

from .config import Settings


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
