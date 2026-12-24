import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse

from .config import get_settings
from .database import DatabaseUnavailable, load_first_network, shared_pool
from .import_routes import router as import_router
from .routes import router

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.settings = get_settings()
    app.state.pool = None
    app.state.preparing = False
    first = None
    if app.state.settings.first_network:
        first = asyncio.create_task(load_first_network(app.state))
    yield
    if first is not None:
        first.cancel()
    if app.state.pool is not None:
        await app.state.pool.close()


app = FastAPI(
    title="NetVision API",
    version="1.0.0",
    lifespan=lifespan,
    docs_url=None,  # its page would need the internet
    openapi_url="/api/openapi.json",
    redoc_url=None,
)
app.include_router(router)
app.include_router(import_router)
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)


@app.exception_handler(DatabaseUnavailable)
async def database_unavailable(_: Request, __: DatabaseUnavailable) -> JSONResponse:
    return JSONResponse(status_code=503, content={"detail": "The database does not answer."})


@app.get("/api/health")
async def health(request: Request) -> dict[str, str]:
    pool = await shared_pool(request.app.state)
    try:
        await pool.fetchval("SELECT 1")
    except Exception as exc:
        raise DatabaseUnavailable from exc
    return {"status": "ok"}
