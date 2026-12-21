"""Smart CapEx secured TiTiler raster service — Phase 2 catalog-backed resolver.

Architecture:
    1. On application startup, query catalog.artifact WHERE artifact_type = 'cog'.
    2. Validate each URI: must be s3://<approved-bucket>/<approved-prefix>.
    3. Build an immutable in-process dict: artifact_id → s3_uri.
    4. Tile requests use O(1) dict lookup — zero database queries per tile.
    5. The Stage 1 bootstrap fixture is always available as a fallback, even
       when the catalog is unreachable (for diagnostics).

Rules:
    - No per-tile database queries.
    - No run_until_complete() inside synchronous dependency functions.
    - Hardcoded Phase 2 artifact IDs are NOT present here; they come from catalog.
    - Arbitrary remote URLs, file:// paths, path traversal, unapproved buckets: all rejected.
    - Phase 2 catalog artifacts are ONLY available after publish_phase2_artifact.py
      has inserted them with confirmed upload checksums.
"""

import asyncio
import hashlib
import json
import logging
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Annotated, Any

import asyncpg
import boto3
from botocore.config import Config
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response
from titiler.core.errors import DEFAULT_STATUS_CODES, add_exception_handlers
from titiler.core.factory import TilerFactory

from .config import get_settings
from .observability import configure_observability

logger = logging.getLogger(__name__)
settings = get_settings()


# ─── Artifact resolution cache ────────────────────────────────────────────────
# Populated at startup from catalog.artifact. Immutable after startup.
# {artifact_id: immutable catalog metadata used for resolution and cache identity}
@dataclass(frozen=True)
class ArtifactCatalogEntry:
    uri: str
    source_checksum: str
    catalog_revision: str
    materializer_version: str
    render_profile_version: str
    mask_version: str


_ARTIFACT_CACHE: dict[str, ArtifactCatalogEntry] = {}
_CACHE_INITIALIZED = False

RASTER_CACHE_IDENTITY_VERSION = "2"
DEFAULT_MATERIALIZER_VERSION = "4"
DEFAULT_RENDER_PROFILE_VERSION = "1"
DEFAULT_MASK_VERSION = "none"

# Approved S3 bucket prefix pattern (must match configured bucket)
_APPROVED_S3_PATTERN = re.compile(
    r"^s3://[a-z0-9][a-z0-9.\-]{1,61}[a-z0-9]/[a-zA-Z0-9_\-][a-zA-Z0-9._/\-]*\.tif$"
)
_PATH_TRAVERSAL_PATTERN = re.compile(r"/\.\.?(/|$)")


def _is_approved_s3_uri(uri: str, approved_bucket: str) -> bool:
    """Validate that a URI is an approved S3 path in the configured bucket."""
    if not _APPROVED_S3_PATTERN.match(uri):
        return False
    if _PATH_TRAVERSAL_PATTERN.search(uri):
        return False
    # Must be in the configured bucket
    if not uri.startswith(f"s3://{approved_bucket}/"):
        return False
    return True


def _dataset_location(uri: str) -> str:
    """Map an approved S3 URI to the local store when one is configured."""
    if not settings.raster_local_store:
        return uri
    root = Path(settings.raster_local_store).resolve()
    target = (root / uri.removeprefix("s3://")).resolve()
    if not target.is_relative_to(root):
        raise HTTPException(status_code=404, detail="artifact not found in approved catalog")
    return str(target)


async def _populate_artifact_cache_from_catalog(
    db_url: str, approved_bucket: str
) -> dict[str, ArtifactCatalogEntry]:
    """
    Query catalog.artifact for all COG artifacts, validate URIs, return mapping.
    Called once at startup. Never called per tile request.
    """
    cache: dict[str, ArtifactCatalogEntry] = {}
    try:
        conn = await asyncpg.connect(db_url, timeout=10)
        try:
            rows = await conn.fetch(
                """
                SELECT id, dataset_version_id, uri, checksum_sha256, crs, metadata
                FROM catalog.artifact
                WHERE artifact_type = 'cog'
                """
            )
            for row in rows:
                artifact_id: str = row["id"]
                uri: str = row["uri"]
                if _is_approved_s3_uri(uri, approved_bucket):
                    metadata = row["metadata"] or {}
                    if isinstance(metadata, str):
                        try:
                            metadata = json.loads(metadata)
                        except json.JSONDecodeError:
                            metadata = {"unparsed_metadata": metadata}
                    if not isinstance(metadata, dict):
                        metadata = {"metadata": metadata}

                    checksum = (row["checksum_sha256"] or "").strip().lower()
                    revision_payload = {
                        "artifact_id": artifact_id,
                        "dataset_version_id": row["dataset_version_id"],
                        "uri": uri,
                        "source_checksum": checksum,
                        "crs": row["crs"],
                        "metadata": metadata,
                    }
                    catalog_revision = hashlib.sha256(
                        _canonical_json(revision_payload).encode("utf-8")
                    ).hexdigest()
                    cache[artifact_id] = ArtifactCatalogEntry(
                        uri=uri,
                        source_checksum=checksum,
                        catalog_revision=catalog_revision,
                        materializer_version=str(
                            metadata.get("materializer_version", DEFAULT_MATERIALIZER_VERSION)
                        ),
                        render_profile_version=str(
                            metadata.get("render_profile_version", DEFAULT_RENDER_PROFILE_VERSION)
                        ),
                        mask_version=str(metadata.get("mask_version", DEFAULT_MASK_VERSION)),
                    )
                else:
                    logger.warning(
                        "Skipping artifact %s: URI failed approval check: %s",
                        artifact_id,
                        uri,
                    )
        finally:
            await conn.close()
    except Exception as exc:
        logger.warning("Could not load catalog artifacts at startup: %s", exc)
    return cache


def _bootstrap_stage1_artifact(
    cache: dict[str, ArtifactCatalogEntry],
) -> dict[str, ArtifactCatalogEntry]:
    """
    Ensure the Stage 1 bootstrap fixture is always resolvable for diagnostics,

    even if the catalog is unreachable. Uses configured settings directly.
    """
    stage1_id = settings.raster_artifact_id
    stage1_uri = settings.controlled_uri
    if stage1_id not in cache and _is_approved_s3_uri(stage1_uri, settings.s3_bucket):
        revision = hashlib.sha256(f"{stage1_id}:{stage1_uri}".encode()).hexdigest()
        cache[stage1_id] = ArtifactCatalogEntry(
            uri=stage1_uri,
            source_checksum="",
            catalog_revision=revision,
            materializer_version=DEFAULT_MATERIALIZER_VERSION,
            render_profile_version=DEFAULT_RENDER_PROFILE_VERSION,
            mask_version=DEFAULT_MASK_VERSION,
        )
        logger.info("Stage 1 bootstrap artifact added from settings: %s", stage1_id)
    return cache


# ─── TiTiler path dependency ───────────────────────────────────────────────────
def controlled_dataset(
    artifact: Annotated[
        str,
        Query(
            description="Approved catalog artifact identifier. Arbitrary URLs are rejected.",
            pattern=r"^[a-z0-9][a-z0-9\-]{2,63}$",
        ),
    ],
) -> str:
    """
    Resolve an artifact ID to its approved S3 URI.
    Uses the in-process cache built at startup — zero database queries per tile.
    Raises 404 for unknown artifacts. Raises 422 for invalid artifact ID patterns
    (handled by FastAPI query parameter validation).
    """
    entry = _ARTIFACT_CACHE.get(artifact)
    if entry is None:
        raise HTTPException(status_code=404, detail="artifact not found in approved catalog")
    return _dataset_location(entry.uri)


def _canonical_number(value: str) -> str:
    """Return one stable decimal spelling for numerically equivalent values."""
    try:
        number = Decimal(value.strip())
    except (InvalidOperation, ValueError):
        return value.strip()
    if not number.is_finite():
        return value.strip().lower()
    if number == 0:
        return "0"
    normalized = format(number.normalize(), "f")
    return normalized.rstrip("0").rstrip(".") if "." in normalized else normalized


def _canonical_value(value: Any) -> Any:
    if isinstance(value, dict):
        normalized_items = []
        for key, item in value.items():
            normalized_key = _canonical_number(str(key))
            normalized_items.append((normalized_key, _canonical_value(item)))
        return {key: item for key, item in sorted(normalized_items)}
    if isinstance(value, list):
        return [_canonical_value(item) for item in value]
    if isinstance(value, (int, float, Decimal)) and not isinstance(value, bool):
        return {"__canonical_decimal__": _canonical_number(str(value))}
    return value


def _canonical_json(value: Any) -> str:
    return json.dumps(
        _canonical_value(value), sort_keys=True, separators=(",", ":"), ensure_ascii=True
    )


def _canonical_pair(value: str) -> str:
    if not value:
        return ""
    parts = [part.strip() for part in value.split(",")]
    if len(parts) != 2 or not all(parts):
        return value.strip()
    return ",".join(_canonical_number(part) for part in parts)


def canonical_raster_cache_key(
    artifact: str,
    source_checksum: str = "",
    catalog_revision: str = "",
    materializer_version: str = DEFAULT_MATERIALIZER_VERSION,
    render_profile_version: str = DEFAULT_RENDER_PROFILE_VERSION,
    rescale: str = "",
    colormap_name: str = "",
    colormap_json: str = "",
    resampling: str = "bilinear",
    nodata: str = "",
    mask_version: str = DEFAULT_MASK_VERSION,
) -> str:
    artifact_id = (artifact or "").strip()
    norm_rescale = _canonical_pair(rescale)

    norm_cmap = ""
    if colormap_json:
        try:
            parsed = json.loads(colormap_json)
            norm_cmap = _canonical_json(parsed)
        except Exception:
            norm_cmap = colormap_json.strip()

    norm_cm_name = (colormap_name or "").strip().lower()
    norm_resampling = (resampling or "bilinear").strip().lower()
    norm_nodata = _canonical_number(nodata) if nodata else ""

    identity = {
        "identity_version": RASTER_CACHE_IDENTITY_VERSION,
        "artifact_id": artifact_id,
        "source_checksum": (source_checksum or "").strip().lower(),
        "catalog_revision": (catalog_revision or "").strip().lower(),
        "materializer_version": str(materializer_version).strip(),
        "render_profile_version": str(render_profile_version).strip(),
        "render": {
            "rescale": norm_rescale,
            "colormap_name": norm_cm_name,
            "colormap": norm_cmap,
            "resampling": norm_resampling,
            "nodata": norm_nodata,
        },
        "mask_version": str(mask_version or DEFAULT_MASK_VERSION).strip().lower(),
    }
    h = hashlib.sha256(_canonical_json(identity).encode("utf-8")).hexdigest()[:16]
    return f"{artifact_id}_{h}"


class DiskCacheMiddleware(BaseHTTPMiddleware):
    def __init__(self, app, cache_dir: str = "/var/cache/smart-capex-prepared"):
        super().__init__(app)
        self.cache_dir = Path(cache_dir) / "rasters"
        self._locks: dict[str, asyncio.Lock] = {}
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
        except Exception:
            pass

    async def dispatch(self, request, call_next):
        path = request.url.path
        if "/cog/tiles/" in path and path.endswith(".png"):
            params = request.query_params
            artifact = params.get("artifact", "")
            rescale = params.get("rescale", "")
            colormap_name = params.get("colormap_name", "")
            colormap_json = params.get("colormap", "")
            resampling = params.get("resampling", "bilinear")
            nodata = params.get("nodata", "")

            entry = _ARTIFACT_CACHE.get(artifact)
            if entry is None:
                return await call_next(request)

            cache_key = canonical_raster_cache_key(
                artifact=artifact,
                source_checksum=entry.source_checksum,
                catalog_revision=entry.catalog_revision,
                materializer_version=entry.materializer_version,
                render_profile_version=entry.render_profile_version,
                rescale=rescale,
                colormap_name=colormap_name,
                colormap_json=colormap_json,
                resampling=resampling,
                nodata=nodata,
                mask_version=entry.mask_version,
            )

            subpath = path.split("/cog/tiles/")[-1]
            if "WebMercatorQuad/" in subpath:
                subpath = subpath.replace("WebMercatorQuad/", "")

            cache_file = self.cache_dir / cache_key / subpath
            cached = self._read_cached_tile(cache_file)
            if cached is not None:
                return cached

            lock_key = str(cache_file)
            lock = self._locks.setdefault(lock_key, asyncio.Lock())
            try:
                async with lock:
                    cached = self._read_cached_tile(cache_file)
                    if cached is not None:
                        cached.headers["X-Cache"] = "HIT-COALESCED"
                        return cached
                    response = await call_next(request)
                    return await self._cache_response(request, response, cache_file)
            finally:
                if not lock.locked():
                    self._locks.pop(lock_key, None)
        return await call_next(request)

    @staticmethod
    def _read_cached_tile(cache_file: Path) -> Response | None:
        if not cache_file.exists() or cache_file.stat().st_size <= 0:
            return None
        try:
            content = cache_file.read_bytes()
            if not content.startswith(b"\x89PNG\r\n\x1a\n"):
                return None
            return Response(
                content=content,
                media_type="image/png",
                headers={"X-Cache": "HIT", "Cache-Control": "public, max-age=31536000, immutable"},
            )
        except OSError:
            return None

    @staticmethod
    async def _cache_response(request, response, cache_file: Path) -> Response:
        if response.status_code != 200:
            return response
        body_bytes = b""
        async for chunk in response.body_iterator:
            body_bytes += chunk
        if not body_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
            return JSONResponse(
                status_code=502,
                content={"detail": "upstream raster tile was empty or invalid"},
            )
        try:
            cache_file.parent.mkdir(parents=True, exist_ok=True)
            temporary = cache_file.with_name(f".{cache_file.name}.{id(request)}.tmp")
            temporary.write_bytes(body_bytes)
            temporary.replace(cache_file)
        except OSError:
            pass
        headers = dict(response.headers)
        headers["X-Cache"] = "MISS"
        headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return Response(
            content=body_bytes,
            status_code=response.status_code,
            headers=headers,
            media_type=response.media_type or "image/png",
        )


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """
    Populate the artifact resolution cache from catalog at startup.
    This is the ONLY time the catalog is queried. After startup, all
    tile requests use the in-process cache for O(1) lookup.
    """
    global _ARTIFACT_CACHE, _CACHE_INITIALIZED
    db_url = getattr(settings, "database_url", None)
    if db_url:
        logger.info("Loading COG artifact catalog at startup...")
        try:
            catalog_cache = await _populate_artifact_cache_from_catalog(db_url, settings.s3_bucket)
            _ARTIFACT_CACHE.update(catalog_cache)
            logger.info("Loaded %d catalog COG artifacts.", len(catalog_cache))
        except Exception as exc:
            logger.warning("Catalog artifact load failed at startup: %s", exc)
    else:
        logger.info("DATABASE_URL not configured — catalog-backed Phase 2 artifacts unavailable.")

    # Always ensure Stage 1 bootstrap artifact is available
    _bootstrap_stage1_artifact(_ARTIFACT_CACHE)
    _CACHE_INITIALIZED = True
    logger.info("Artifact cache initialized with %d artifacts.", len(_ARTIFACT_CACHE))
    yield


# ─── FastAPI application ───────────────────────────────────────────────────────
app = FastAPI(title="Smart CapEx secured TiTiler", version="0.2.0", lifespan=lifespan)
configure_observability(app, "smart-capex-raster")
app.add_middleware(DiskCacheMiddleware, cache_dir=settings.prepared_cache_dir)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.api_cors_origins),
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["Accept", "Content-Type"],
)


tiler = TilerFactory(
    path_dependency=controlled_dataset,
    router_prefix="/cog",
    add_viewer=False,
)
app.include_router(tiler.router, prefix="/cog", tags=["controlled-cog"])
add_exception_handlers(app, DEFAULT_STATUS_CODES)


def _s3_client():
    return boto3.client(
        "s3",
        endpoint_url=settings.s3_endpoint_url,
        aws_access_key_id=settings.s3_access_key,
        aws_secret_access_key=settings.s3_secret_key,
        region_name=settings.s3_region,
        config=Config(signature_version="s3v4", retries={"max_attempts": 2}),
    )


@app.get("/health/live")
async def live() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/ready", response_model=None)
async def ready() -> dict[str, str] | JSONResponse:
    """Check that object storage, or the configured local store, is reachable."""
    if settings.raster_local_store:
        if (Path(settings.raster_local_store) / settings.s3_bucket).is_dir():
            return {"status": "ok", "object_storage": "local"}
        return JSONResponse(
            status_code=503,
            content={"status": "unhealthy", "object_storage": "unavailable"},
        )
    try:
        await asyncio.to_thread(
            _s3_client().head_object,
            Bucket=settings.s3_bucket,
            Key=settings.raster_object_key,
        )
    except Exception:
        return JSONResponse(
            status_code=503,
            content={"status": "unhealthy", "object_storage": "unavailable"},
        )
    return {"status": "ok", "object_storage": "ok"}


@app.get("/approved-artifacts")
async def approved_artifacts() -> dict[str, list[dict[str, str]]]:
    """
    List all artifacts currently in the resolution cache.
    This reflects what is actually in the catalog — not hardcoded IDs.
    Returns empty for Phase 2 artifacts until publish_phase2_artifact.py has run.
    """
    return {
        "artifacts": [
            {"id": artifact_id, "type": "cog", "source": "catalog-object-storage"}
            for artifact_id in sorted(_ARTIFACT_CACHE.keys())
        ]
    }
