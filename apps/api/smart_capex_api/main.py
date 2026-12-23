import asyncio
import hashlib
import json
import logging
import math
from collections import deque
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from typing import Any

import asyncpg
from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, Response
from redis.asyncio import Redis

from .admin_search import rank_admin_rows
from .aggregation import aggregate_values, aggregation_contract, recompute_ratio
from .booleans import parse_boolean
from .config import get_settings
from .errors import ServiceFailure
from .forecast_proxy import (
    FORECAST_COMPUTE_TIMEOUT_SECONDS,
    ForecastUnavailable,
    fetch_json,
    validate_forecast_params,
    validate_hours,
    validate_kpi,
)
from .import_routes import router as import_router
from .infrastructure import cache_aside_json, database_pool, shared_pool
from .materialize import MaterializationCoordinator
from .models import (
    AdminFocusResponse,
    AdminSearchResponse,
    AdminUnitDetail,
    AdminUnitSummary,
    BuildingEvidenceCollection,
    BuildingEvidenceMetadata,
    CatalogResponse,
    CoordinateSearchResponse,
    HealthResponse,
    InfrastructureTileMetadata,
    InsIndicatorListResponse,
    InsIndicatorSummary,
    InsLegendBreak,
    InsMatchStats,
    InsValuesResponse,
    NetworkCommercialMetadata,
    NetworkFilterOptions,
    NetworkMetricDefinition,
    NetworkPerformanceCollection,
    NetworkPerformanceDetail,
    NetworkPerformanceFeature,
    NetworkPerformanceGeometry,
    NetworkPerformanceHistoryPoint,
    NetworkPerformanceMetadata,
    NetworkPerformanceProperties,
    NetworkSiteCollection,
    NetworkSiteContext,
    NetworkSiteFeature,
    NetworkSiteFeatureProperties,
    NetworkSiteGeometry,
    OperationalSiteDetails,
    PopulationDotMetadata,
    RasterEvidenceListResponse,
    RasterEvidenceSummary,
    RasterPhysicalStats,
    RasterRenderMetadata,
    RoadEvidenceMetadata,
    RoadTileLod,
    RuntimeDiagnostics,
    Stage7Metric,
    Stage7MetricCatalogEntry,
    Stage7MetricCatalogResponse,
    Stage7MetricCollectionResponse,
    Stage7MetricLevelStats,
    Stage7MetricResponse,
    TelemetryBatch,
    TerritorialMetric,
    TerritorialSummaryResponse,
    TerritorialTheme,
)
from .network_performance import (
    METRIC_REGISTRY,
    aggregate_observations,
    cell_key_for,
    metric_definition,
    metric_registry_payload,
    parse_metric_number,
)
from .observability import configure_observability
from .v3_routes import DATABASE_LOST, is_database_lost
from .v3_routes import router as v3_router

logger = logging.getLogger(__name__)
_RECENT_TELEMETRY: deque[dict[str, Any]] = deque(maxlen=2000)
_TELEMETRY_ATTRIBUTE_ALLOWLIST = {
    "cache_result",
    "cacheResult",
    "duration_ms",
    "durationMs",
    "entry_type",
    "error",
    "indicator_id",
    "interaction",
    "outcome",
    "overlay_id",
    "render_state",
    "session_id",
    "status",
    "tile_count",
    "tileCount",
    "zoom_band",
    "zoomBand",
    "profile",
    "frame_time_ms",
    "fps",
    "target_fps",
    "gpu_renderer",
    "feature_count",
    "webgl_context_losses",
}


def validate_aoi_geometry(payload: dict[str, Any]) -> dict[str, Any]:
    geometry = payload.get("geometry") if payload.get("type") == "Feature" else payload
    if not isinstance(geometry, dict) or geometry.get("type") not in {"Polygon", "MultiPolygon"}:
        raise HTTPException(
            status_code=422,
            detail="Une géométrie Polygon ou MultiPolygon est requise",
        )
    encoded = json.dumps(geometry, separators=(",", ":"))
    if len(encoded) > 1_000_000:
        raise HTTPException(status_code=413, detail="La zone d’analyse est trop complexe")
    return geometry


def _prepared_cache_stats(cache_root: Path) -> tuple[int, int]:
    cache_files = 0
    cache_bytes = 0
    if cache_root.exists():
        for path in cache_root.rglob("*"):
            if path.is_file():
                cache_files += 1
                try:
                    cache_bytes += path.stat().st_size
                except OSError:
                    pass
    return cache_files, cache_bytes


def _versioned_tile_template(path: str, revision_token: str | None) -> str:
    """Return a revision-addressed tile template suitable for immutable HTTP caching."""
    return f"{path}?rev={revision_token}" if revision_token else path


def network_sites_etag(
    dataset_revision: str | None, coverage_artifact_id: str | None = None
) -> str:
    """Return a stable validator for the selected network publication."""
    revision = dataset_revision or "unknown"
    cov = coverage_artifact_id or "default"
    digest = hashlib.sha256(f"orange-network-sites:{revision}:{cov}".encode()).hexdigest()[:24]
    return f'"network-sites-{digest}"'


def etag_matches(if_none_match: str | None, etag: str) -> bool:
    """Weak comparison per RFC 9110 §13.1.2 for If-None-Match.

    Proxies that recompress responses may weaken validators (``W/"…"``), and a
    client may send several validators separated by commas.
    """
    if not if_none_match:
        return False
    if if_none_match.strip() == "*":
        return True
    target = etag.removeprefix("W/")
    candidates = (candidate.strip().removeprefix("W/") for candidate in if_none_match.split(","))
    return target in candidates


NETWORK_TECHNOLOGY_FIELDS = (
    ("has_2g", "2G"),
    ("has_3g", "3G"),
    ("has_4g", "4G"),
    ("has_4g_tdd", "4G TDD"),
    ("has_5g", "5G"),
)
NETWORK_BAND_FIELDS = (
    "g900",
    "g1800",
    "u900",
    "u2100",
    "l800",
    "l1800",
    "l2100",
    "ltetdd",
    "nr700",
    "nr1800",
    "nr3500",
)
NETWORK_INFRASTRUCTURE_FIELDS = (
    "fabricant_ran",
    "has_5g_rru",
    "has_aau",
    "type_site_topo",
    "type_gc",
    "sharing",
    "cohabitation",
)


def _json_mapping(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    if not value:
        return {}
    try:
        decoded = json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return {}
    return decoded if isinstance(decoded, dict) else {}


def _as_bool(value: Any) -> bool | None:
    """Reuse the governed Orange parser and preserve unknown separately."""
    return parse_boolean(value)


def _as_number(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number else None


def _as_text(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def normalize_network_status(value: Any) -> str:
    """Map known source labels to a conservative display category."""
    raw = (_as_text(value) or "").casefold().replace("_", " ").replace("-", " ")
    compact = " ".join(raw.split())
    if compact in {
        "active",
        "actif",
        "activee",
        "en service",
        "operational",
        "opérationnel",
        "operationnel",
    }:
        return "operational"
    if "construction" in compact or "travaux" in compact:
        return "under_construction"
    if compact in {"planned", "planifie", "planifié", "planification", "projeté", "projete"}:
        return "planned"
    return "unknown"


def network_inventory_fields(
    technology: Any,
    frequency_layers: Any,
    transmission: Any,
    infrastructure: Any,
    quality: Any,
    status: Any,
) -> dict[str, Any]:
    tech = _json_mapping(technology)
    bands = _json_mapping(frequency_layers)
    tx = _json_mapping(transmission)
    infra = _json_mapping(infrastructure)
    quality_values = _json_mapping(quality)
    technology_flags = {key: _as_bool(tech.get(key)) for key, _ in NETWORK_TECHNOLOGY_FIELDS}
    band_counts = {key: _as_number(bands.get(f"nb_{key}")) for key in NETWORK_BAND_FIELDS}
    infrastructure_boolean_fields = {"has_5g_rru", "has_aau"}
    infrastructure_attributes = {
        key: (_as_bool(infra.get(key)) if key in infrastructure_boolean_fields else infra.get(key))
        for key in NETWORK_INFRASTRUCTURE_FIELDS
    }
    source_status = _as_text(status)
    return {
        "technology_flags": technology_flags,
        "band_counts": band_counts,
        "transmission_type": _as_text(tx.get("type")),
        "transmission_capacity_mbps": _as_number(tx.get("capacity_mbps")),
        "infrastructure_attributes": infrastructure_attributes,
        "completeness_pct": _as_number(quality_values.get("inventory_completeness_pct")),
        "source_status": source_status,
        "normalized_status": normalize_network_status(status),
    }


def _resolved_month(requested_month: str | None, latest_month: date | None) -> date | None:
    if requested_month:
        return date.fromisoformat(f"{requested_month}-01")
    return latest_month


CATALOG_SQL = """
SELECT jsonb_build_object(
  'id', d.id,
  'title', d.title,
  'source', d.source,
  'provenance', d.provenance,
  'license', d.license,
  'created_at', d.created_at,
  'versions', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', v.id,
      'version', v.version,
      'reference_date', v.reference_date,
      'transformation_history', v.transformation_history,
      'artifacts', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', a.id,
          'artifact_type', a.artifact_type,
          'uri', a.uri,
          'checksum_sha256', a.checksum_sha256,
          'crs', a.crs,
          'metadata', a.metadata,
          'created_at', a.created_at
        ) ORDER BY a.id)
        FROM catalog.artifact a WHERE a.dataset_version_id = v.id
      ), '[]'::jsonb)
    ) ORDER BY v.version)
    FROM catalog.dataset_version v WHERE v.dataset_id = d.id
  ), '[]'::jsonb)
) AS dataset
FROM catalog.dataset d
ORDER BY d.id
"""

CATALOG_REVISION_SQL = """
SELECT jsonb_build_object(
  'datasets', COALESCE((
    SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM catalog.dataset d
  ), '[]'::jsonb),
  'versions', COALESCE((
    SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM catalog.dataset_version v
  ), '[]'::jsonb),
  'artifacts', COALESCE((
    SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM catalog.artifact a
  ), '[]'::jsonb)
)
"""


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    app.state.settings = settings
    app.state.pool = None
    try:
        app.state.pool = await database_pool(settings)
    except Exception:
        pass
    app.state.redis = Redis.from_url(settings.redis_url, decode_responses=True)
    app.state.materializer = MaterializationCoordinator(
        cache_dir=settings.prepared_cache_dir,
        raster_url=settings.raster_service_url,
        martin_url=settings.martin_service_url,
    )
    # Automatically start materialization on startup
    await app.state.materializer.start(app.state.pool)
    yield
    if app.state.pool is not None:
        await app.state.pool.close()
    await app.state.redis.aclose()


app = FastAPI(title="Smart CapEx geospatial API", version="0.2.0", lifespan=lifespan)
# Registered route by route so app.routes keeps plain APIRoute entries.
app.router.routes.extend(v3_router.routes)
app.router.routes.extend(import_router.routes)
configure_observability(app, "smart-capex-api")
settings = get_settings()
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.api_cors_origins),
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["Accept", "Content-Type", "X-Smart-CapEx-Site-Key"],
)


@app.exception_handler(ServiceFailure)
async def service_failure_handler(_: Request, exc: ServiceFailure) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "error": {
                "code": "service_unavailable",
                "service": exc.service,
                "detail": exc.detail,
            }
        },
    )


async def lost_database_handler(request: Request, exc: Exception) -> JSONResponse:
    if not is_database_lost(exc):
        raise exc
    logger.warning("database lost during %s: %r", request.url.path, exc)
    failure = ServiceFailure("postgres", "database connection lost")
    return await service_failure_handler(request, failure)


for _error in DATABASE_LOST:
    app.add_exception_handler(_error, lost_database_handler)


@app.get("/health/live", response_model=HealthResponse)
async def live() -> HealthResponse:
    return HealthResponse(status="ok", services={"api": "ok"})


async def ensure_pool(request: Request) -> asyncpg.Pool:
    return await shared_pool(request.app.state)


@app.get("/health/ready", response_model=HealthResponse, status_code=200)
async def ready(request: Request) -> HealthResponse | JSONResponse:
    services: dict[str, str] = {"api": "ok"}
    try:
        pool = await ensure_pool(request)
        await pool.fetchval("SELECT PostGIS_Version()")
        services["postgres"] = "ok"
    except Exception:
        services["postgres"] = "unavailable"
        response = HealthResponse(status="unhealthy", services=services)
        return JSONResponse(status_code=503, content=response.model_dump())
    try:
        await request.app.state.redis.ping()
        services["redis"] = "ok"
        status = "ok"
    except Exception:
        services["redis"] = "degraded-optional"
        status = "degraded"
    return HealthResponse(status=status, services=services)


@app.post("/api/v1/telemetry/events", status_code=202)
async def ingest_telemetry(batch: TelemetryBatch) -> dict[str, int]:
    """Accept a small, flat, privacy-bounded browser telemetry batch."""
    accepted = 0
    for event in batch.events[:50]:
        safe_attributes = {
            key: value
            for key, value in event.attributes.items()
            if key in _TELEMETRY_ATTRIBUTE_ALLOWLIST
        }
        record = {
            "event": event.name[:96],
            "timestamp": event.timestamp.isoformat(),
            "build": event.build[:64],
            "attributes": safe_attributes,
        }
        _RECENT_TELEMETRY.append(record)
        logger.info("browser_telemetry %s", json.dumps(record, sort_keys=True))
        accepted += 1
    return {"accepted": accepted}


@app.get("/api/v1/diagnostics/runtime", response_model=RuntimeDiagnostics)
async def runtime_diagnostics(request: Request) -> RuntimeDiagnostics:
    settings = request.app.state.settings
    cache_root = Path(settings.prepared_cache_dir)
    cache_files, cache_bytes = await asyncio.to_thread(_prepared_cache_stats, cache_root)

    raster_rows = await list_evidence_rasters(request)
    datasets = {item.overlay_id: item.status for item in raster_rows.rasters}
    degraded = any(
        state == "unavailable" and overlay_id != "technical-raster-fixture"
        for overlay_id, state in datasets.items()
    )
    return RuntimeDiagnostics(
        status="degraded" if degraded else "ok",
        build=settings.build_sha,
        services={"api": "ready", "prepared_cache": "ready" if cache_files else "empty"},
        datasets=datasets,
        prepared_cache={"files": cache_files, "bytes": cache_bytes, "path": str(cache_root)},
        recent_event_count=len(_RECENT_TELEMETRY),
    )


@app.get("/api/v1/evidence/sites", response_model=InfrastructureTileMetadata)
async def operational_site_metadata(request: Request) -> InfrastructureTileMetadata:
    pool = await ensure_pool(request)
    row = await pool.fetchrow(
        """
        SELECT count(*)::int AS feature_count,
               max(dataset_revision) AS dataset_revision,
               max(updated_at) AS newest
        FROM stage4.operational_site
        """
    )
    count = int(row["feature_count"] or 0)
    revision = row["dataset_revision"]
    cache_identity = None
    if revision and row["newest"]:
        cache_identity = hashlib.sha256(
            f"{revision}:{row['newest'].isoformat()}:{count}".encode()
        ).hexdigest()[:20]
    raw_tile_url = _versioned_tile_template(
        "/tiles/vector/operational-sites-v1/{z}/{x}/{y}", cache_identity
    )
    aggregate_tile_url = _versioned_tile_template(
        "/tiles/vector/operational-site-aggregates-v1/{z}/{x}/{y}", cache_identity
    )
    return InfrastructureTileMetadata(
        status="available" if count else "deferred",
        dataset_id="stage4.operational.infrastructure",
        dataset_revision=revision,
        tile_schema_version="v1",
        cache_identity=cache_identity,
        feature_count=count,
        raw_zoom_range=[9, 22],
        aggregate_zoom_range=[4, 13],
        tile_url=raw_tile_url,
        raw_tile_url=raw_tile_url,
        aggregate_tile_url=aggregate_tile_url,
        supported_filters=[
            "technology_code",
            "operational_status_code",
            "capacity",
            "utilization_pct",
            "investment_priority",
        ],
        deferred_reason=(
            None if count else "Aucune source opérationnelle autorisée n’a été importée"
        ),
    )


@app.get("/api/v1/evidence/population-dots", response_model=PopulationDotMetadata)
async def population_dot_metadata(request: Request) -> PopulationDotMetadata:
    pool = await ensure_pool(request)
    try:
        row = await pool.fetchrow("""
            SELECT source_revision, dataset_revision, output_checksum_sha256,
                   method_version, base_unit, source_population,
                   base_dot_count, residual_population
            FROM stage4.population_dot_publication
            WHERE dataset_id = 'stage4.ghsl.population-dots'
        """)
    except asyncpg.UndefinedTableError:
        row = None
    if not row or int(row["base_dot_count"] or 0) == 0:
        return PopulationDotMetadata(
            status="deferred",
            tile_url=_versioned_tile_template("/tiles/vector/population-dots-v1/{z}/{x}/{y}", None),
            deferred_reason=(
                "La représentation statistique GHS-POP n’a pas encore été générée et publiée"
            ),
        )
    cache_identity = hashlib.sha256(
        f"{row['dataset_revision']}:{row['output_checksum_sha256']}:{row['base_dot_count']}".encode()
    ).hexdigest()[:20]
    try:
        h3_row = await pool.fetchrow(
            """
            SELECT h3_resolution, h3_cell_count, input_dot_count,
                   population_mass, output_checksum_sha256, method_version,
                   dataset_revision
            FROM stage4.population_h3_publication
            WHERE dataset_id = 'stage4.ghsl.population-dots'
              AND dataset_revision = $1
        """,
            row["dataset_revision"],
        )
    except asyncpg.UndefinedTableError:
        h3_row = None
    h3_cache_identity = None
    if h3_row and int(h3_row["input_dot_count"] or 0) == int(row["base_dot_count"] or 0):
        h3_cache_identity = hashlib.sha256(
            f"{h3_row['dataset_revision']}:{h3_row['output_checksum_sha256']}:{h3_row['h3_resolution']}".encode()
        ).hexdigest()[:20]
    return PopulationDotMetadata(
        status="available",
        source_revision=row["source_revision"],
        dataset_revision=row["dataset_revision"],
        cache_identity=cache_identity,
        tile_url=_versioned_tile_template(
            "/tiles/vector/population-dots-v1/{z}/{x}/{y}", cache_identity
        ),
        base_unit=int(row["base_unit"]),
        supported_units=list(range(100, 10_001, 100)),
        source_population=float(row["source_population"]),
        base_dot_count=int(row["base_dot_count"]),
        residual_population=float(row["residual_population"]),
        method_version=row["method_version"],
        h3_tile_url=(
            _versioned_tile_template(
                "/tiles/vector/population-h3-v1/{z}/{x}/{y}", h3_cache_identity
            )
            if h3_cache_identity
            else None
        ),
        h3_resolution=int(h3_row["h3_resolution"]) if h3_row else None,
        h3_cell_count=int(h3_row["h3_cell_count"]) if h3_row else 0,
        h3_population_mass=float(h3_row["population_mass"]) if h3_row else None,
        h3_method_version=h3_row["method_version"] if h3_row else None,
    )


@app.get("/api/v1/evidence/buildings", response_model=BuildingEvidenceMetadata)
async def building_evidence_metadata(request: Request) -> BuildingEvidenceMetadata:
    pool = await ensure_pool(request)
    row = await pool.fetchrow(
        """
        SELECT dataset_id,
               source_provider,
               source_dataset,
               source_release,
               dataset_revision,
               artifact_checksum_sha256,
               feature_count,
               height_known_count,
               height_coverage_ratio,
               height_coverage_area_km2,
               min_zoom,
               max_zoom,
               tile_schema_version,
               published_at,
               provenance,
               limitations
        FROM stage4.building_publication
        WHERE dataset_id = 'stage4.buildings.overture'
        """
    )
    if not row or int(row["feature_count"] or 0) == 0:
        return BuildingEvidenceMetadata(
            status="deferred",
            dataset_id="stage4.buildings.overture",
            source_provider="Overture Maps Foundation",
            source_dataset="Overture Buildings",
            source_release="2026-08-19.0",
            dataset_revision=None,
            tile_schema_version="v1",
            cache_identity=None,
            artifact_checksum_sha256=None,
            feature_count=0,
            height_known_count=0,
            height_coverage_ratio=None,
            height_coverage_area_km2=None,
            min_zoom=15,
            max_zoom=22,
            tile_url=_versioned_tile_template("/tiles/vector/buildings-v1/{z}/{x}/{y}", None),
            provenance=(
                "Contexte bâti modélisé à partir d’une source globale; "
                "Overture Buildings n’est pas une preuve cadastrale "
                "ni une preuve de faisabilité rooftop."
            ),
            limitations=[
                (
                    "Couverture et précision variables selon les sources "
                    "contributives et les régions."
                ),
                (
                    "Les empreintes individuelles sont indicatives à partir de z15 "
                    "et ne remplacent pas une source locale vérifiée."
                ),
                "Non utilisable comme preuve cadastrale ou de faisabilité rooftop.",
            ],
            evidence_role="contextual",
            deployment_eligible=False,
            deferred_reason=(
                "Le jeu Overture Buildings épinglé n'est pas encore publié dans PostGIS."
            ),
        )

    count = int(row["feature_count"])
    revision = row["dataset_revision"]
    published_at = row["published_at"]
    cache_identity = hashlib.sha256(
        f"{revision}:{published_at.isoformat()}:{count}".encode()
    ).hexdigest()[:20]

    limitations = row["limitations"]
    if isinstance(limitations, str):
        try:
            limitations = json.loads(limitations)
        except Exception:
            limitations = [limitations]
    elif not isinstance(limitations, list):
        limitations = list(limitations)

    return BuildingEvidenceMetadata(
        status="available",
        dataset_id=row["dataset_id"],
        source_provider=row["source_provider"],
        source_dataset=row["source_dataset"],
        source_release=row["source_release"],
        dataset_revision=revision,
        tile_schema_version=row["tile_schema_version"],
        cache_identity=cache_identity,
        artifact_checksum_sha256=row["artifact_checksum_sha256"],
        feature_count=count,
        height_known_count=int(row["height_known_count"] or 0),
        height_coverage_ratio=(
            float(row["height_coverage_ratio"])
            if row["height_coverage_ratio"] is not None
            else None
        ),
        height_coverage_area_km2=(
            float(row["height_coverage_area_km2"])
            if row["height_coverage_area_km2"] is not None
            else None
        ),
        min_zoom=int(row["min_zoom"]),
        max_zoom=int(row["max_zoom"]),
        tile_url=_versioned_tile_template("/tiles/vector/buildings-v1/{z}/{x}/{y}", cache_identity),
        provenance=row["provenance"],
        limitations=limitations,
        evidence_role="contextual",
        deployment_eligible=False,
        deferred_reason=None,
    )


@app.get("/api/v1/evidence/buildings/sources", response_model=BuildingEvidenceCollection)
async def building_source_metadata(request: Request) -> BuildingEvidenceCollection:
    """Return every published building source separately; never merge provenance."""
    pool = await ensure_pool(request)
    rows = await pool.fetch(
        """SELECT dataset_id, source_provider, source_dataset, source_release,
                  dataset_revision, artifact_checksum_sha256, feature_count,
                  height_known_count, height_coverage_ratio, height_coverage_area_km2,
                  min_zoom, max_zoom, tile_schema_version, published_at,
                  provenance, limitations
           FROM stage4.building_publication
           ORDER BY source_provider, dataset_id"""
    )
    sources: list[BuildingEvidenceMetadata] = []
    for row in rows:
        limitations = row["limitations"]
        if isinstance(limitations, str):
            try:
                limitations = json.loads(limitations)
            except json.JSONDecodeError:
                limitations = [limitations]
        if not isinstance(limitations, list):
            limitations = list(limitations or [])
        limitations = [
            item
            if isinstance(item, str)
            else str(item.get("description") or item.get("code") or "Limitation non spécifiée")
            for item in limitations
        ]
        count = int(row["feature_count"] or 0)
        revision = row["dataset_revision"]
        cache_identity = hashlib.sha256(
            f"{revision}:{row['published_at'].isoformat()}:{count}".encode()
        ).hexdigest()[:20]
        tile_family = (
            "gba-buildings-v1"
            if row["source_provider"] == "TUM / Global Building Atlas"
            else "buildings-v1"
        )
        sources.append(
            BuildingEvidenceMetadata(
                status="available" if count > 0 else "deferred",
                dataset_id=row["dataset_id"],
                source_provider=row["source_provider"],
                source_dataset=row["source_dataset"],
                source_release=row["source_release"],
                dataset_revision=revision,
                tile_schema_version=row["tile_schema_version"],
                cache_identity=cache_identity,
                artifact_checksum_sha256=row["artifact_checksum_sha256"],
                feature_count=count,
                min_zoom=int(row["min_zoom"]),
                max_zoom=int(row["max_zoom"]),
                height_known_count=int(row["height_known_count"] or 0),
                height_coverage_ratio=(
                    float(row["height_coverage_ratio"])
                    if row["height_coverage_ratio"] is not None
                    else None
                ),
                height_coverage_area_km2=(
                    float(row["height_coverage_area_km2"])
                    if row["height_coverage_area_km2"] is not None
                    else None
                ),
                tile_url=_versioned_tile_template(
                    f"/tiles/vector/{tile_family}/{{z}}/{{x}}/{{y}}", cache_identity
                ),
                provenance=row["provenance"],
                limitations=limitations,
                deferred_reason="Publication sans entité" if count == 0 else None,
            )
        )
    return BuildingEvidenceCollection(sources=sources)


@app.get("/api/v1/evidence/roads", response_model=RoadEvidenceMetadata)
async def road_evidence_metadata(request: Request) -> RoadEvidenceMetadata:
    """Return governed road-context availability without blocking core startup."""
    pool = await ensure_pool(request)
    row = None
    prov_text = (
        "Réseau routier national complet extrait directement d’OpenStreetMap "
        "(Geofabrik), structuré et généralisé avec LOD multi-échelles (z4-22)."
    )
    limitations_list = [
        (
            "Réseau routier sous licence Open Database License (ODbL) 1.0 "
            "— © OpenStreetMap contributors."
        ),
        (
            "Ne constitue pas une preuve d’accès légal, de servitudes, de portance, "
            "ni de faisabilité de déploiement télécom."
        ),
        (
            "La sélection suit l’axe complet uniquement lorsque la référence OSM "
            "correspond exactement au registre canonique gouverné; les autres voies "
            "restent sélectionnées par segment."
        ),
    ]
    try:
        row = await pool.fetchrow(
            """
            SELECT dataset_id,
                   source_provider,
                   source_dataset,
                   source_release,
                   dataset_revision,
                   artifact_checksum_sha256,
                   feature_count,
                   min_zoom,
                   max_zoom,
                   'v1' AS tile_schema_version,
                   published_at,
                   $1::text AS provenance,
                   $2::text[] AS limitations
            FROM stage4.osm_road_publication
            ORDER BY published_at DESC
            LIMIT 1
            """,
            prov_text,
            limitations_list,
        )
    except asyncpg.UndefinedTableError:
        row = None

    if not row:
        try:
            row = await pool.fetchrow(
                """
                SELECT dataset_id,
                       source_provider,
                       source_dataset,
                       source_release,
                       dataset_revision,
                       artifact_checksum_sha256,
                       feature_count,
                       min_zoom,
                       max_zoom,
                       tile_schema_version,
                       published_at,
                       provenance,
                       limitations
                FROM stage4.road_publication
                WHERE dataset_id = 'stage4.roads.overture'
                """
            )
        except asyncpg.UndefinedTableError:
            row = None

    def road_lods(revision_token: str | None) -> list[RoadTileLod]:
        return [
            RoadTileLod(
                id="major",
                min_zoom=4,
                max_zoom=7,
                tile_url=_versioned_tile_template(
                    "/tiles/vector/roads-major-v1/{z}/{x}/{y}", revision_token
                ),
                road_classes=["motorway", "trunk", "primary"],
                source_layer="roads-major-v1",
            ),
            RoadTileLod(
                id="regional",
                min_zoom=8,
                max_zoom=12,
                tile_url=_versioned_tile_template(
                    "/tiles/vector/roads-regional-v1/{z}/{x}/{y}", revision_token
                ),
                road_classes=[
                    "motorway",
                    "trunk",
                    "primary",
                    "secondary",
                    "tertiary",
                ],
                source_layer="roads-regional-v1",
            ),
            RoadTileLod(
                id="detail",
                min_zoom=13,
                max_zoom=22,
                tile_url=_versioned_tile_template(
                    "/tiles/vector/roads-detail-v1/{z}/{x}/{y}", revision_token
                ),
                road_classes=[
                    "motorway",
                    "trunk",
                    "primary",
                    "secondary",
                    "tertiary",
                    "local",
                    "SERVICE_TRACK",
                    "NON_MOTOR",
                    "unknown",
                ],
                source_layer="roads-detail-v1",
            ),
        ]

    if not row or int(row["feature_count"] or 0) == 0:
        return RoadEvidenceMetadata(
            status="deferred",
            dataset_id="stage4.roads.overture",
            source_provider="Overture Maps Foundation",
            source_dataset="Overture Transportation — segments routiers",
            source_release="2026-08-19.0",
            dataset_revision=None,
            tile_schema_version="v1",
            cache_identity=None,
            feature_count=0,
            min_zoom=4,
            max_zoom=22,
            tile_url=_versioned_tile_template("/tiles/vector/roads-detail-v1/{z}/{x}/{y}", None),
            lods=road_lods(None),
            provenance=(
                "Réseau routier contextuel issu d’Overture Transportation; "
                "aucune donnée routière nationale n’est actuellement publiée dans PostGIS."
            ),
            limitations=[
                (
                    "Le réseau ne constitue pas une preuve d’accès légal, de coût, "
                    "de capacité ou de viabilité d’un site."
                ),
                (
                    "La publication reste différée jusqu’à validation de l’extrait "
                    "national épinglé et de son manifeste."
                ),
            ],
            evidence_role="contextual",
            deployment_eligible=False,
            deferred_reason=(
                "L’extrait routier national épinglé n’est pas encore publié dans PostGIS."
            ),
        )

    count = int(row["feature_count"])
    revision = row["dataset_revision"]
    published_at = row["published_at"]
    cache_identity = hashlib.sha256(
        f"{revision}:{published_at.isoformat()}:{count}".encode()
    ).hexdigest()[:20]
    limitations = row["limitations"]
    if isinstance(limitations, str):
        try:
            limitations = json.loads(limitations)
        except Exception:
            limitations = [limitations]
    elif not isinstance(limitations, list):
        limitations = list(limitations)

    return RoadEvidenceMetadata(
        status="available",
        dataset_id=row["dataset_id"],
        source_provider=row["source_provider"],
        source_dataset=row["source_dataset"],
        source_release=row["source_release"],
        dataset_revision=revision,
        tile_schema_version=row["tile_schema_version"],
        cache_identity=cache_identity,
        feature_count=count,
        min_zoom=int(row["min_zoom"]),
        max_zoom=int(row["max_zoom"]),
        tile_url=_versioned_tile_template(
            "/tiles/vector/roads-detail-v1/{z}/{x}/{y}", cache_identity
        ),
        lods=road_lods(cache_identity),
        provenance=row["provenance"],
        limitations=limitations,
        evidence_role="contextual",
        deployment_eligible=False,
        deferred_reason=None,
    )


@app.post("/api/v1/map/aoi/vector-summary")
async def aoi_vector_summary(request: Request, payload: dict[str, Any]) -> dict[str, Any]:
    """Bounded indexed vector summary; INS totals are never sliced into arbitrary AOIs."""
    geometry = validate_aoi_geometry(payload)
    geometry_json = json.dumps(geometry, separators=(",", ":"))
    pool = await ensure_pool(request)
    area = float(
        await pool.fetchval(
            """
        WITH aoi AS (SELECT ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)) geom)
        SELECT ST_Area(geom::geography) FROM aoi
    """,
            geometry_json,
        )
    )
    if area <= 0 or area > 200_000_000_000:
        raise HTTPException(status_code=422, detail="La zone d’analyse est vide ou trop étendue")
    try:
        road_rows = await pool.fetch(
            """
            WITH aoi AS (SELECT ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)) geom)
            SELECT road_class,
                   sum(ST_Length(ST_Intersection(r.geom, a.geom)::geography))::float8 length_m
            FROM stage4.road r CROSS JOIN aoi a
            WHERE r.geom && a.geom AND ST_Intersects(r.geom, a.geom)
            GROUP BY road_class ORDER BY road_class
        """,
            geometry_json,
        )
        building_count = int(
            await pool.fetchval(
                """
            WITH aoi AS (SELECT ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)) geom)
            SELECT count(*) FROM stage4.building b CROSS JOIN aoi a
            WHERE b.geom && a.geom AND ST_Intersects(b.geom, a.geom)
        """,
                geometry_json,
            )
            or 0
        )
    except asyncpg.UndefinedTableError:
        road_rows, building_count = [], 0
    intersecting_units: dict[str, list[dict[str, str]]] = {}
    for level, table in (
        ("governorate", "governorates"),
        ("delegation", "delegations"),
        ("imada", "imadas"),
    ):
        rows = await pool.fetch(
            f"""
            WITH aoi AS (SELECT ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)) geom)
            SELECT code, name_fr FROM stage2.{table} u CROSS JOIN aoi a
            WHERE u.geom && a.geom AND ST_Intersects(u.geom, a.geom)
            ORDER BY name_fr LIMIT 500
        """,
            geometry_json,
        )
        intersecting_units[level] = [
            {"code": row["code"], "name_fr": row["name_fr"]} for row in rows
        ]
    return {
        "area_m2": area,
        "roads": {row["road_class"]: row["length_m"] for row in road_rows},
        "road_length_m": sum(float(row["length_m"] or 0) for row in road_rows),
        "approximate_building_count": building_count,
        "intersecting_ins_units": intersecting_units,
        "ins_arbitrary_polygon_statistics": None,
        "limitations": [
            "Les bâtiments Overture sont un contexte approximatif, non cadastral.",
            (
                "Les statistiques INS officielles sont présentées par unités intersectées; "
                "aucun total administratif n’est découpé proportionnellement."
            ),
        ],
    }


@app.get("/api/v1/sites/{site_id}", response_model=OperationalSiteDetails)
async def operational_site_details(
    site_id: str,
    request: Request,
    access_key: str | None = Header(default=None, alias="X-Smart-CapEx-Site-Key"),
) -> OperationalSiteDetails:
    expected = request.app.state.settings.operational_site_details_key
    if not expected:
        raise HTTPException(status_code=503, detail="Accès détaillé aux sites non configuré")
    if not access_key or access_key != expected:
        raise HTTPException(status_code=403, detail="Accès détaillé aux sites refusé")
    pool = await ensure_pool(request)
    row = await pool.fetchrow(
        """
        SELECT id::text, name, infrastructure_type, technology_code,
               operational_status_code, capacity::float8, utilization_pct::float8,
               investment_priority, project_reference, elevation_m::float8,
               dataset_revision, updated_at, ST_X(geom) longitude, ST_Y(geom) latitude
        FROM stage4.operational_site WHERE id::text = $1
        """,
        site_id,
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Site opérationnel introuvable")
    return OperationalSiteDetails(**dict(row))


async def load_catalog(pool: asyncpg.Pool) -> list[dict[str, Any]]:
    try:
        rows = await pool.fetch(CATALOG_SQL)
    except (asyncpg.PostgresError, OSError) as exc:
        raise ServiceFailure("postgres", "catalog source unavailable") from exc
    return [
        json.loads(row["dataset"]) if isinstance(row["dataset"], str) else dict(row["dataset"])
        for row in rows
    ]


def catalog_revision_fingerprint(catalog_metadata: Any) -> str:
    value = json.loads(catalog_metadata) if isinstance(catalog_metadata, str) else catalog_metadata
    canonical = json.dumps(value, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def load_catalog_revision(pool: asyncpg.Pool) -> str:
    try:
        metadata = await pool.fetchval(CATALOG_REVISION_SQL)
    except (asyncpg.PostgresError, OSError) as exc:
        raise ServiceFailure("postgres", "catalog revision source unavailable") from exc
    return catalog_revision_fingerprint(metadata)


@app.get("/api/v1/catalog", response_model=CatalogResponse)
async def catalog(request: Request) -> CatalogResponse:
    pool = await ensure_pool(request)
    revision = await load_catalog_revision(pool)
    key = f"catalog:all:{revision}"
    datasets, cache_state = await cache_aside_json(
        request.app.state.redis,
        key,
        request.app.state.settings.cache_ttl_seconds,
        lambda: load_catalog(pool),
    )
    return CatalogResponse(datasets=datasets, cache=cache_state)


@app.get("/api/v1/spatial-smoke")
async def spatial_smoke(request: Request) -> dict[str, Any]:
    pool = await ensure_pool(request)
    try:
        row = await pool.fetchrow(
            """
            SELECT count(*) AS feature_count,
                   round(ST_Area(ST_Envelope(ST_Collect(geom)))::numeric, 6) AS envelope_area
            FROM stage1.synthetic_feature
            """
        )
    except asyncpg.PostgresError as exc:
        raise ServiceFailure("postgres", "spatial smoke query failed") from exc
    return {"feature_count": row["feature_count"], "envelope_area": str(row["envelope_area"])}


ADMIN_SUMMARY_SQL = """
SELECT code, name_fr, name_ar, admin_level, parent_code, geometry_status,
       admin_revision, geometry_provider, geometry_authority,
       ARRAY[ST_XMin(ST_Envelope(geom)), ST_YMin(ST_Envelope(geom)),
             ST_XMax(ST_Envelope(geom)), ST_YMax(ST_Envelope(geom))]::float8[] AS bbox
FROM (SELECT * FROM stage2.admin_unit WHERE geom IS NOT NULL) unit
"""

# These polygons are administrative coverage, not RGPH 2024 statistical rows.
SPECIAL_ADMIN_SUMMARY_SQL = """
SELECT code, name_fr, name_ar, 'imada'::text AS admin_level, parent_code,
       'provisional_reconciled'::text AS geometry_status,
       'stage2-admin-2022-provisional-v1'::text AS admin_revision,
       'legacy_boundary_census_exempt'::text AS geometry_provider,
       'provisional_derived'::text AS geometry_authority,
       ARRAY[ST_XMin(ST_Envelope(geom)), ST_YMin(ST_Envelope(geom)),
             ST_XMax(ST_Envelope(geom)), ST_YMax(ST_Envelope(geom))]::float8[] AS bbox
FROM stage2.imadas
WHERE code IN ('TN175163', 'TN535756', 'TN625553')
"""
SPECIAL_ADMIN_CODES = {"TN175163", "TN535756", "TN625553"}


def admin_summary(row: asyncpg.Record) -> AdminUnitSummary:
    return AdminUnitSummary(
        code=row["code"],
        name_fr=row["name_fr"],
        name_ar=row["name_ar"],
        admin_level=row["admin_level"],
        parent_code=row["parent_code"],
        geometry_status="provisional_derived",
        reconciliation_status=row["geometry_status"],
        bbox=list(row["bbox"]),
        admin_revision=row["admin_revision"],
        geometry_provider=row["geometry_provider"],
        geometry_authority=row["geometry_authority"],
    )


def _json_object(value: Any) -> dict[str, Any]:
    if isinstance(value, str):
        return json.loads(value)
    return dict(value)


def _admin_code_aliases(code: str) -> tuple[str, ...]:
    return (code, code[2:]) if code.startswith("TN") else (code, f"TN{code}")


def _ins_aggregation_method(indicator_id: str) -> str:
    return aggregation_contract(indicator_id).strategy


def _aggregate_ins_values(values: list[float], method: str) -> float | None:
    return aggregate_values(values, method)  # type: ignore[arg-type]


def _canonical_theme_id(raw_theme: str | None) -> str:
    """Collapse source labels into one stable French UI category."""
    raw = (raw_theme or "territory").strip().lower().replace(" ", "_")
    return {
        "demographics": "demography",
        "population": "demography",
        "households": "demography",
        "housing": "habitat_connectivite",
        "connectivity": "habitat_connectivite",
        "ict": "habitat_connectivite",
        "employment": "employment",
        "activity": "employment",
    }.get(raw, raw)


def _source_row_matches(
    value: asyncpg.Record,
    descendant_aliases: set[str],
    selected_aliases: set[str],
) -> bool:
    """Match source rows without remapping INS hierarchy into display codes."""
    if (
        value["admin_code"] in descendant_aliases
        or value["source_admin_code"] in descendant_aliases
    ):
        return True
    return any(
        value[field] in selected_aliases
        for field in ("source_parent_code", "source_delegation_code", "source_governorate_code")
        if value[field]
    )


@app.get("/api/v1/admin/search", response_model=AdminSearchResponse)
async def admin_search(
    request: Request,
    q: str = Query(min_length=2, max_length=100),
    level: str | None = Query(default=None, pattern="^(governorate|delegation|imada)$"),
) -> AdminSearchResponse:
    pool = await ensure_pool(request)
    rows = await pool.fetch(
        ADMIN_SUMMARY_SQL
        + """
        WHERE ($1::text IS NULL OR admin_level = $1)
        ORDER BY CASE admin_level WHEN 'governorate' THEN 1 WHEN 'delegation' THEN 2 ELSE 3 END,
                 name_fr, code
        LIMIT 10000
        """,
        level,
    )
    special_rows = []
    if level in (None, "imada"):
        special_rows = await pool.fetch(
            SPECIAL_ADMIN_SUMMARY_SQL
            + " AND (code ILIKE '%' || $1 || '%' OR name_fr ILIKE '%' || $1 || '%' "
            "OR COALESCE(name_ar, '') ILIKE '%' || $1 || '%')",
            q.strip(),
        )
    current_codes = {unit["code"] for unit in rows}
    combined_rows = rows + [row for row in special_rows if row["code"] not in current_codes]
    ranked_rows = rank_admin_rows(combined_rows, q)
    return AdminSearchResponse(
        query=q,
        results=[admin_summary(row) for row in ranked_rows],
    )


@app.get("/api/v1/admin/coordinate", response_model=CoordinateSearchResponse)
async def coordinate_search(
    request: Request,
    lon: float = Query(ge=-180, le=180),
    lat: float = Query(ge=-90, le=90),
) -> CoordinateSearchResponse:
    pool = await ensure_pool(request)
    rows = await pool.fetch(
        ADMIN_SUMMARY_SQL
        + """
        WHERE ST_Covers(geom, ST_SetSRID(ST_Point($1, $2), 4326))
        ORDER BY CASE admin_level WHEN 'governorate' THEN 1 WHEN 'delegation' THEN 2 ELSE 3 END
        """,
        lon,
        lat,
    )
    special_rows = await pool.fetch(
        SPECIAL_ADMIN_SUMMARY_SQL + " AND ST_Covers(geom, ST_SetSRID(ST_Point($1, $2), 4326))",
        lon,
        lat,
    )
    current_codes = {unit["code"] for unit in rows}
    return CoordinateSearchResponse(
        longitude=lon,
        latitude=lat,
        results=[admin_summary(row) for row in rows]
        + [admin_summary(row) for row in special_rows if row["code"] not in current_codes],
    )


@app.get("/api/v1/evidence/admin-labels")
async def admin_labels(
    request: Request,
    level: str = Query(pattern="^(governorate|delegation|imada)$"),
) -> dict[str, Any]:
    """Return one stable label anchor per provisional administrative unit."""
    pool = await ensure_pool(request)
    rows = await pool.fetch(
        """
        SELECT code, name_fr, name_ar,
               ST_AsGeoJSON(ST_PointOnSurface(geom), 7)::jsonb AS geometry
        FROM (
            SELECT code, name_fr, name_ar, admin_level, geom FROM stage2.admin_unit
            UNION ALL
            SELECT code, name_fr, name_ar, 'imada', geom FROM stage2.imadas
            WHERE code IN ('TN175163', 'TN535756', 'TN625553')
        ) AS units
        WHERE admin_level = $1 AND geom IS NOT NULL
        ORDER BY code
        """,
        level,
    )
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {
                    "code": row["code"],
                    "name_fr": row["name_fr"],
                    "name_ar": row["name_ar"],
                },
                "geometry": _json_object(row["geometry"]),
            }
            for row in rows
        ],
    }


@app.get("/api/v1/admin/{code}", response_model=AdminUnitDetail)
async def admin_detail(request: Request, code: str) -> AdminUnitDetail:
    pool = await ensure_pool(request)
    row = await pool.fetchrow(
        ADMIN_SUMMARY_SQL + " WHERE code = $1",
        code,
    )
    special = False
    if row is None:
        row = await pool.fetchrow(SPECIAL_ADMIN_SUMMARY_SQL + " AND code = $1", code)
        special = row is not None
    if row is None:
        raise HTTPException(status_code=404, detail="administrative unit not found")
    parent = None
    if row["parent_code"]:
        parent_row = await pool.fetchrow(
            ADMIN_SUMMARY_SQL + " WHERE code = $1",
            row["parent_code"],
        )
        if parent_row is not None:
            parent = admin_summary(parent_row)
    children_rows = await pool.fetch(
        ADMIN_SUMMARY_SQL + " WHERE parent_code = $1 ORDER BY name_fr, code",
        code,
    )
    ancestor_rows = await pool.fetch(
        """
        WITH RECURSIVE ancestors AS (
          SELECT parent.code, parent.name_fr, parent.name_ar, parent.admin_level,
                 parent.parent_code, parent.geometry_status, parent.admin_revision,
                 parent.geometry_provider, parent.geometry_authority,
                 ST_Envelope(parent.geom) AS extent
          FROM stage2.admin_unit child
          JOIN stage2.admin_unit parent
            ON parent.code = child.parent_code AND parent.geom IS NOT NULL
          WHERE child.code = $1
          UNION ALL
          SELECT parent.code, parent.name_fr, parent.name_ar, parent.admin_level,
                 parent.parent_code, parent.geometry_status, parent.admin_revision,
                 parent.geometry_provider, parent.geometry_authority,
                 ST_Envelope(parent.geom)
          FROM ancestors child
          JOIN stage2.admin_unit parent
            ON parent.code = child.parent_code AND parent.geom IS NOT NULL
        )
        SELECT code, name_fr, name_ar, admin_level, parent_code, geometry_status,
               admin_revision, geometry_provider, geometry_authority,
               ARRAY[
                 ST_XMin(extent), ST_YMin(extent), ST_XMax(extent), ST_YMax(extent)
               ]::float8[] AS bbox
        FROM ancestors
        """,
        code,
    )
    if special:
        provenance = {
            "geometry_authority": "provisional_derived",
            "geometry_source_revision": "stage2-admin-2022-provisional-v1",
            "census_2024_value_status": "unavailable",
            "note": (
                "Administrative territory is not a populated-sector row in the RGPH 2024 workbook."
            ),
        }
    else:
        provenance_value = await pool.fetchval(
            "SELECT provenance FROM stage2.admin_unit WHERE code = $1",
            code,
        )
        provenance = (
            json.loads(provenance_value)
            if isinstance(provenance_value, str)
            else dict(provenance_value)
        )
    return AdminUnitDetail(
        **admin_summary(row).model_dump(),
        parent=parent,
        ancestors=[admin_summary(ancestor) for ancestor in reversed(ancestor_rows)],
        children=[admin_summary(child) for child in children_rows],
        provenance=provenance,
    )


@app.get("/api/v1/admin/{code}/focus", response_model=AdminFocusResponse)
async def admin_focus(request: Request, code: str) -> AdminFocusResponse:
    """Return complete, unclipped administrative geometry and its Tunisia context."""
    pool = await ensure_pool(request)
    row = await pool.fetchrow(
        ADMIN_SUMMARY_SQL + " WHERE code = $1",
        code,
    )
    if row is None:
        row = await pool.fetchrow(SPECIAL_ADMIN_SUMMARY_SQL + " AND code = $1", code)
    if row is None:
        raise HTTPException(status_code=404, detail="administrative unit not found")
    geometry_row = await pool.fetchrow(
        """
        WITH national AS (
          SELECT ST_UnaryUnion(ST_Collect(geom)) AS geom
          FROM stage2.admin_unit
          WHERE admin_level = 'governorate'
        )
        SELECT ST_AsGeoJSON(unit.geom, 7)::jsonb AS geometry,
               ST_AsGeoJSON(ST_Difference(national.geom, unit.geom), 7)::jsonb AS context_geometry
        FROM (
          SELECT code, geom FROM stage2.admin_unit
          UNION ALL
          SELECT code, geom FROM stage2.imadas
          WHERE code IN ('TN175163', 'TN535756', 'TN625553')
        ) unit CROSS JOIN national
        WHERE unit.code = $1
        """,
        code,
    )
    if geometry_row is None or geometry_row["geometry"] is None:
        raise HTTPException(status_code=404, detail="administrative geometry not found")
    return AdminFocusResponse(
        territory=admin_summary(row),
        geometry=_json_object(geometry_row["geometry"]),
        context_geometry=_json_object(geometry_row["context_geometry"]),
        authority_category="provisional_derived",
    )


_THEME_LABELS = {
    "demography": "Démographie",
    "demographics": "Démographie",
    "population": "Démographie",
    "households": "Démographie & ménages",
    "housing": "Habitat & connectivité",
    "connectivity": "Habitat & connectivité",
    "ict": "Habitat & connectivité",
    "habitat_connectivite": "Habitat & connectivité",
    "employment": "Emploi & activité",
    "activity": "Emploi & activité",
}


@app.get("/api/v1/admin/{code}/summary", response_model=TerritorialSummaryResponse)
async def admin_territorial_summary(request: Request, code: str) -> TerritorialSummaryResponse:
    """Serve governed, already-materialized territorial evidence without click-time raster scans."""
    pool = await ensure_pool(request)
    row = await pool.fetchrow(ADMIN_SUMMARY_SQL + " WHERE code = $1", code)
    if row is None:
        row = await pool.fetchrow(SPECIAL_ADMIN_SUMMARY_SQL + " AND code = $1", code)
    if row is None:
        raise HTTPException(status_code=404, detail="administrative unit not found")

    lineage_rows = await pool.fetch(
        """
        WITH RECURSIVE lineage AS (
          SELECT code, name_fr, admin_level, parent_code FROM stage2.admin_unit WHERE code = $1
          UNION ALL
          SELECT code, name_fr, 'imada', parent_code FROM stage2.imadas
          WHERE code = $1 AND code IN ('TN175163', 'TN535756', 'TN625553')
          UNION ALL
          SELECT parent.code, parent.name_fr, parent.admin_level, parent.parent_code
          FROM stage2.admin_unit parent JOIN lineage child ON child.parent_code = parent.code
        ) SELECT * FROM lineage
        """,
        code,
    )
    lineage = {item["admin_level"]: item for item in lineage_rows}
    descendant_rows = await pool.fetch(
        """
        WITH RECURSIVE descendants AS (
          SELECT code, name_fr, admin_level, parent_code FROM stage2.admin_unit WHERE code = $1
          UNION ALL
          SELECT code, name_fr, 'imada', parent_code FROM stage2.imadas
          WHERE code = $1 AND code IN ('TN175163', 'TN535756', 'TN625553')
          UNION ALL
          SELECT child.code, child.name_fr, child.admin_level, child.parent_code
          FROM stage2.admin_unit child JOIN descendants parent ON child.parent_code = parent.code
        ) SELECT * FROM descendants
        """,
        code,
    )
    indicators = await pool.fetch(
        """
        SELECT i.id, i.label, i.theme, i.unit, i.source_admin_level, i.reference_year,
               i.authority_category, i.description, i.source_file_sha256,
               v.admin_code, v.value, v.source_admin_code,
               v.source_admin_level AS value_source_level,
               v.source_parent_code, v.source_delegation_code, v.source_governorate_code,
               v.mapped_stage2_code, v.match_status
        FROM stage4.ins_indicator i
        LEFT JOIN stage4.ins_value v ON v.indicator_id = i.id
        WHERE i.acquisition_status = 'acquired'
        ORDER BY i.theme, i.label, v.admin_code
        """
    )
    values_by_indicator: dict[str, list[asyncpg.Record]] = {}
    for item in indicators:
        if item["admin_code"]:
            values_by_indicator.setdefault(item["id"], []).append(item)
    unique_indicators = {item["id"]: item for item in indicators}
    grouped: dict[str, list[TerritorialMetric]] = {}
    selected_level = row["admin_level"]
    census_exempt = row["code"] in SPECIAL_ADMIN_CODES
    level_rank = {"governorate": 0, "delegation": 1, "imada": 2}
    for indicator in unique_indicators.values():
        source_level = indicator["source_admin_level"]
        source_unit = lineage.get(source_level)
        indicator_values = values_by_indicator.get(indicator["id"], [])
        source_aliases = _admin_code_aliases(source_unit["code"]) if source_unit else ()
        value_row = next(
            (
                value
                for value in indicator_values
                if (
                    value["admin_code"] in source_aliases
                    or value["source_admin_code"] in source_aliases
                )
                and value["match_status"]
                in {
                    "exact_code",
                    "exact_normalized_name",
                    "exact_normalized_name_with_parent",
                    "manual_verified_crosswalk",
                }
            ),
            None,
        )
        available = value_row is not None and value_row["value"] is not None
        if census_exempt:
            # These polygons are administrative map coverage only. Do not
            # display their parent delegation/governorate INS values as if
            # they were observed for the census-exempt sector.
            value_row = None
            available = False
            source_unit = None
        scope = (
            "exact"
            if available and source_level == selected_level
            else "parent_context"
            if available
            else "unavailable"
        )
        aggregation_method = None
        aggregation_count = None
        if level_rank[source_level] > level_rank[selected_level]:
            source_descendants = [
                unit for unit in descendant_rows if unit["admin_level"] == source_level
            ]
            descendant_aliases = {
                alias
                for descendant in source_descendants
                for alias in _admin_code_aliases(descendant["code"])
            }
            selected_aliases = set(_admin_code_aliases(row["code"]))
            candidate_rows = [
                value
                for value in indicator_values
                if _source_row_matches(value, descendant_aliases, selected_aliases)
            ]
            # Keep source records distinct even when two rows share a
            # provisional display code after crosswalk reconciliation.
            candidate_rows = list(
                {
                    (value["source_admin_code"] or value["admin_code"]): value
                    for value in candidate_rows
                }.values()
            )
            aggregation = aggregation_contract(indicator["id"])
            aggregation_method = aggregation.strategy
            accepted_statuses = {
                "exact_code",
                "exact_normalized_name",
                "exact_normalized_name_with_parent",
                "manual_verified_crosswalk",
            }
            aggregation_count = len(
                [
                    value
                    for value in candidate_rows
                    if value["value"] is not None and value["match_status"] in accepted_statuses
                ]
            )
            expected_count = len(candidate_rows) or len(source_descendants)
            missing_count = max(0, expected_count - aggregation_count)
            descendant_values = [
                float(value["value"])
                for value in candidate_rows
                if value["value"] is not None and value["match_status"] in accepted_statuses
            ]
            aggregated_value = _aggregate_ins_values(descendant_values, aggregation_method)
            if aggregation_method == "ratio_recompute":
                contract = aggregation_contract(indicator["id"])
                numerator_rows = values_by_indicator.get(contract.numerator_indicator or "", [])
                denominator_rows = values_by_indicator.get(contract.denominator_indicator or "", [])
                numerator = sum(
                    float(value["value"])
                    for value in numerator_rows
                    if value["value"] is not None
                    and value["match_status"] in accepted_statuses
                    and _source_row_matches(value, descendant_aliases, selected_aliases)
                )
                denominator = sum(
                    float(value["value"])
                    for value in denominator_rows
                    if value["value"] is not None
                    and value["match_status"] in accepted_statuses
                    and _source_row_matches(value, descendant_aliases, selected_aliases)
                )
                aggregated_value = recompute_ratio(numerator, denominator)
            complete = expected_count > 0 and aggregation_count == expected_count
            if aggregated_value is not None and complete:
                value_row = {"value": aggregated_value}
                available = True
                scope = "derived_aggregation"
                source_unit = None
            else:
                available = False
                scope = "unavailable"
        theme_id = _canonical_theme_id(indicator["theme"])
        grouped.setdefault(theme_id, []).append(
            TerritorialMetric(
                id=indicator["id"],
                theme=theme_id,
                label=indicator["label"],
                value=float(value_row["value"]) if available else None,
                unit=indicator["unit"],
                value_status="available" if available else "unavailable",
                territorial_scope=scope,
                source_admin_level=source_level
                if source_unit or scope == "derived_aggregation"
                else None,
                source_admin_code=source_unit["code"] if source_unit else None,
                source_admin_name=source_unit["name_fr"] if source_unit else None,
                authority_category=indicator["authority_category"],
                dataset="INS RGPH 2024",
                reference_date=str(indicator["reference_year"]),
                dataset_revision=indicator["source_file_sha256"],
                limitation=(
                    f"Agrégation {aggregation_method} de {aggregation_count}/"
                    f"{expected_count} unités au niveau {source_level}."
                    if scope == "derived_aggregation"
                    else None
                    if available
                    else "Valeur non publiée pour ce contexte administratif."
                ),
                aggregation_method=aggregation_method if scope == "derived_aggregation" else None,
                aggregation_count=aggregation_count if scope == "derived_aggregation" else None,
                expected_source_units=expected_count if scope == "derived_aggregation" else None,
                contributing_source_units=aggregation_count
                if scope == "derived_aggregation"
                else None,
                missing_source_units=missing_count if scope == "derived_aggregation" else None,
                coverage_ratio=(aggregation_count / expected_count)
                if scope == "derived_aggregation" and expected_count
                else None,
                map_overlay_id="ins-rgph2024",
                map_indicator_id=indicator["id"],
            )
        )

    materialized_rows = await pool.fetch(
        """
        SELECT DISTINCT ON (s.metric_id)
               s.metric_id, s.theme, s.label, s.value, s.unit, s.authority_category,
               s.dataset, s.reference_date, s.dataset_revision, s.limitation,
               s.map_overlay_id, s.value_status, s.expected_source_units,
               s.contributing_source_units, s.missing_source_units, s.coverage_ratio,
               s.derivation_version, s.source_artifact_checksum, s.artifact_id, s.dimensions,
               s.admin_revision
        FROM stage4.territorial_summary_metric s
        JOIN catalog.artifact a ON a.id = s.artifact_id
          AND a.checksum_sha256 = s.source_artifact_checksum
        WHERE s.admin_code = $1
          AND s.value_status IN ('available', 'partial')
        ORDER BY s.metric_id, s.generated_at DESC
        """,
        code,
    )
    materialized = {item["metric_id"]: item for item in materialized_rows}
    for metric_id, item in materialized.items():
        theme_id = _canonical_theme_id(item["theme"])
        grouped.setdefault(theme_id, [])
        grouped[theme_id].append(
            TerritorialMetric(
                id=metric_id,
                theme=theme_id,
                label=item["label"],
                value=float(item["value"]) if item["value"] is not None else None,
                unit=item["unit"],
                value_status=item["value_status"],
                territorial_scope="derived_spatial",
                authority_category=item["authority_category"],
                dataset=item["dataset"],
                reference_date=item["reference_date"],
                dataset_revision=item["dataset_revision"],
                admin_revision=item["admin_revision"],
                limitation=item["limitation"],
                map_overlay_id=item["map_overlay_id"],
                expected_source_units=item["expected_source_units"],
                contributing_source_units=item["contributing_source_units"],
                missing_source_units=item["missing_source_units"],
                coverage_ratio=item["coverage_ratio"],
                dimensions=dict(item["dimensions"]) if item["dimensions"] is not None else None,
                derivation_version=item["derivation_version"],
                provenance_details={
                    "artifact_id": item["artifact_id"],
                    "source_artifact_checksum": item["source_artifact_checksum"],
                },
            )
        )

    themes = []
    for theme_id, metrics in grouped.items():
        available_count = sum(metric.value_status == "available" for metric in metrics)
        status = (
            "available"
            if available_count == len(metrics)
            else "partial"
            if available_count
            else "unavailable"
        )
        themes.append(
            TerritorialTheme(
                id=theme_id,
                label="Territoire"
                if theme_id == "territory"
                else _THEME_LABELS.get(theme_id, theme_id.replace("_", " ").title()),
                status=status,
                metrics=metrics,
            )
        )
    return TerritorialSummaryResponse(territory=admin_summary(row), themes=themes)


def _metric_legend_breaks(values: list[float | None]) -> list[float]:
    """Build deterministic quantile breaks without NULL or duplicate classes."""
    ordered = sorted(
        {float(value) for value in values if value is not None and math.isfinite(float(value))}
    )
    if not ordered:
        return []
    if len(ordered) <= 5:
        return ordered
    breaks: list[float] = []
    for fraction in (0.0, 0.25, 0.5, 0.75, 1.0):
        candidate = ordered[round((len(ordered) - 1) * fraction)]
        if not breaks or candidate != breaks[-1]:
            breaks.append(candidate)
    return breaks


def _metric_level_status(expected_units: int, non_null_units: int, available_units: int) -> str:
    """Classify a metric grain from observed values and their coverage status."""
    if expected_units > 0 and available_units == expected_units:
        return "available"
    if non_null_units > 0:
        return "partial"
    return "unavailable"


@app.get(
    "/api/v1/evidence/territorial/metrics/catalog",
    response_model=Stage7MetricCatalogResponse,
)
async def stage7_metric_catalog(request: Request) -> Stage7MetricCatalogResponse:
    """Return the live metric catalog, including every published grain."""
    pool = await ensure_pool(request)
    rows = await pool.fetch(
        """
        WITH expected AS (
            SELECT admin_level, COUNT(*)::int AS expected_units
            FROM stage2.admin_unit
            GROUP BY admin_level
        )
        SELECT m.metric_id, m.label, m.theme, m.unit, m.dataset,
               m.derivation_version, m.admin_level,
               e.expected_units,
               COUNT(*)::int AS published_units,
               COUNT(m.value)::int AS non_null_units,
               COUNT(*) FILTER (WHERE m.value_status = 'available')::int AS available_units,
               COUNT(*) FILTER (WHERE m.value_status = 'partial')::int AS partial_units,
               COUNT(*) FILTER (WHERE m.value_status = 'unavailable')::int AS unavailable_units,
               MIN(m.coverage_ratio) AS coverage_ratio_min,
               MAX(m.coverage_ratio) AS coverage_ratio_max,
               AVG(m.coverage_ratio) AS coverage_ratio_mean
        FROM stage4.stage7_metric_public m
        JOIN expected e ON e.admin_level = m.admin_level
        GROUP BY m.metric_id, m.label, m.theme, m.unit, m.dataset,
                 m.derivation_version, m.admin_level, e.expected_units
        ORDER BY m.metric_id, m.admin_level
        """
    )
    grouped: dict[str, dict[str, Any]] = {}
    for row in rows:
        metric = grouped.setdefault(
            row["metric_id"],
            {
                "metric_id": row["metric_id"],
                "label": row["label"],
                "theme": row["theme"],
                "unit": row["unit"],
                "dataset": row["dataset"],
                "derivation_version": row["derivation_version"],
                "available_admin_levels": [],
                "admin_levels": [],
            },
        )
        expected_units = int(row["expected_units"])
        available_units = int(row["available_units"])
        non_null_units = int(row["non_null_units"])
        status = _metric_level_status(expected_units, non_null_units, available_units)
        stats = Stage7MetricLevelStats(
            admin_level=row["admin_level"],
            expected_units=expected_units,
            published_units=int(row["published_units"]),
            non_null_units=int(row["non_null_units"]),
            available_units=available_units,
            partial_units=int(row["partial_units"]),
            unavailable_units=int(row["unavailable_units"]),
            status=status,
            coverage_ratio_min=(
                float(row["coverage_ratio_min"]) if row["coverage_ratio_min"] is not None else None
            ),
            coverage_ratio_max=(
                float(row["coverage_ratio_max"]) if row["coverage_ratio_max"] is not None else None
            ),
            coverage_ratio_mean=(
                float(row["coverage_ratio_mean"])
                if row["coverage_ratio_mean"] is not None
                else None
            ),
        )
        metric["admin_levels"].append(stats)
        if status != "unavailable":
            metric["available_admin_levels"].append(row["admin_level"])
    return Stage7MetricCatalogResponse(
        metrics=[Stage7MetricCatalogEntry(**metric) for metric in grouped.values()]
    )


@app.get(
    "/api/v1/evidence/territorial/metrics/{metric_id}",
    response_model=Stage7MetricCollectionResponse,
)
async def stage7_metric_collection(
    request: Request,
    metric_id: str,
    admin_level: str | None = Query(default=None),
) -> Stage7MetricCollectionResponse:
    """Return a metric-wide collection for one choropleth request."""
    pool = await ensure_pool(request)
    rows = await pool.fetch(
        """SELECT metric_id, admin_code, admin_level, label, theme, value, unit,
                  value_status, authority_category, dataset, reference_date,
                  dataset_revision, admin_revision, coverage_ratio, limitation, derivation_version,
                  provenance_details
           FROM stage4.stage7_metric_public
           WHERE metric_id = $1 AND ($2::text IS NULL OR admin_level = $2)
           ORDER BY admin_level, admin_code""",
        metric_id,
        admin_level,
    )
    values: list[Stage7Metric] = []
    for row in rows:
        item = dict(row)
        if isinstance(item.get("provenance_details"), str):
            try:
                item["provenance_details"] = json.loads(item["provenance_details"])
            except json.JSONDecodeError:
                item["provenance_details"] = None
        values.append(Stage7Metric(**item))
    first = values[0] if values else None
    if first is None:
        raise HTTPException(status_code=404, detail=f"Metric not published: {metric_id}")
    breaks = _metric_legend_breaks([item.value for item in values])
    return Stage7MetricCollectionResponse(
        metric_id=metric_id,
        label=first.label,
        theme=first.theme,
        admin_level=admin_level,
        unit=first.unit,
        dataset=first.dataset,
        derivation_version=first.derivation_version,
        values=values,
        legend_breaks=breaks,
    )


@app.get("/api/v1/evidence/territorial/{code}/metrics", response_model=Stage7MetricResponse)
async def stage7_territorial_metrics(request: Request, code: str) -> Stage7MetricResponse:
    """Return published Stage 7 metrics with their explicit evidence status."""
    pool = await ensure_pool(request)
    rows = await pool.fetch(
        """
        SELECT metric_id, admin_code, admin_level, label, theme, value,
               unit, value_status, authority_category, dataset, reference_date,
               dataset_revision, admin_revision, coverage_ratio, limitation, derivation_version,
               provenance_details
        FROM stage4.stage7_metric_public
        WHERE admin_code = $1
        ORDER BY theme, label, metric_id
        """,
        code,
    )
    metrics = []
    for row in rows:
        item = dict(row)
        if isinstance(item.get("provenance_details"), str):
            try:
                item["provenance_details"] = json.loads(item["provenance_details"])
            except json.JSONDecodeError:
                item["provenance_details"] = None
        metrics.append(Stage7Metric(**item))
    return Stage7MetricResponse(admin_code=code, metrics=metrics)


# ─── INS RGPH 2024 Evidence Endpoints ────────────────────────────────────────
# These endpoints serve REAL imported INS census data only.
# When data has not been ingested (acquisition_status != 'acquired'),
# indicators are returned with empty legend breaks and values.
# The frontend displays these layers as unavailable/deferred.


def _parse_legend_breaks(raw: Any) -> list[InsLegendBreak]:

    if not raw:
        return []
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            return []
    if not isinstance(raw, list):
        return []
    breaks: list[InsLegendBreak] = []
    for b in raw:
        if isinstance(b, str):
            try:
                b = json.loads(b)
            except Exception:
                continue
        if isinstance(b, dict):
            breaks.append(InsLegendBreak(**b))
    return breaks


@app.get("/api/v1/evidence/ins/indicators", response_model=InsIndicatorListResponse)
async def ins_indicators(request: Request) -> InsIndicatorListResponse:
    """
    Return all INS RGPH 2024 indicators with acquisition status and legend breaks.
    Only indicators with real acquired and imported data will have breaks.
    """
    pool = await ensure_pool(request)
    rows = await pool.fetch("""
        SELECT
            id, label, theme, unit, source_admin_level, reference_year,
            authority_category, description, acquisition_status,
            COALESCE((
                SELECT metadata->'legend_breaks'
                FROM catalog.artifact
                WHERE id = 'ins-rgph2024-' || stage4.ins_indicator.id || '-v1'
            ), '[]'::jsonb) AS legend_breaks
        FROM stage4.ins_indicator
        ORDER BY theme, id
    """)

    indicators = []
    for r in rows:
        breaks = _parse_legend_breaks(r["legend_breaks"])
        indicators.append(
            InsIndicatorSummary(
                id=r["id"],
                label=r["label"],
                theme=r["theme"],
                unit=r["unit"],
                source_admin_level=r["source_admin_level"],
                reference_year=r["reference_year"],
                authority_category=r["authority_category"],
                description=r["description"],
                acquisition_status=r["acquisition_status"],
                legend_breaks=breaks,
            )
        )

    return InsIndicatorListResponse(indicators=indicators)


@app.get("/api/v1/evidence/ins/indicators/{indicator_id}/values", response_model=InsValuesResponse)
async def ins_indicator_values(request: Request, indicator_id: str) -> InsValuesResponse:
    """
    Return matched INS values for a single indicator, keyed by Stage 2 admin code.
    Returns 404 if indicator is not registered.
    Returns empty values dict if indicator is not yet acquired (acquisition_status != 'acquired').

    Values are returned as a dict for efficient MapLibre feature-state population:
        { "TN1151": 3450.0, "TN1152": 2100.0, ... }

    Only matched units (match_status in exact_code, exact_normalized_name,
    manual_verified_crosswalk) are included. Unmatched units are excluded.
    """
    from .models import InsIndicatorSummary

    pool = await ensure_pool(request)

    indicator_row = await pool.fetchrow(
        "SELECT * FROM stage4.ins_indicator WHERE id = $1",
        indicator_id,
    )
    if not indicator_row:
        raise HTTPException(status_code=404, detail="indicator not found")

    # If not yet acquired, return honest empty response
    if indicator_row["acquisition_status"] != "acquired":
        indicator_summary = InsIndicatorSummary(
            id=indicator_row["id"],
            label=indicator_row["label"],
            theme=indicator_row["theme"],
            unit=indicator_row["unit"],
            source_admin_level=indicator_row["source_admin_level"],
            reference_year=indicator_row["reference_year"],
            authority_category=indicator_row["authority_category"],
            description=indicator_row["description"],
            acquisition_status=indicator_row["acquisition_status"],
            legend_breaks=[],
        )
        return InsValuesResponse(
            indicator=indicator_summary,
            source_admin_level=indicator_row["source_admin_level"],
            unit=indicator_row["unit"],
            reference_year=indicator_row["reference_year"],
            values={},
            match_stats=InsMatchStats(
                total_source_rows=0,
                matched_rows=0,
                unmatched_rows=0,
                match_rate_pct=0.0,
            ),
            legend_breaks=[],
        )

    # Fetch imported values for every accepted exact, normalized, parent-resolved,
    # or verified-crosswalk match.
    value_rows = await pool.fetch(
        """
        SELECT admin_code, value
        FROM stage4.ins_value
        WHERE indicator_id = $1
          AND match_status IN (
              'exact_code', 'exact_normalized_name',
              'exact_normalized_name_with_parent', 'manual_verified_crosswalk'
          )
          AND value IS NOT NULL
        ORDER BY admin_code
        LIMIT 10000
        """,
        indicator_id,
    )

    # Count stats explicitly across all match statuses
    stats_rows = await pool.fetch(
        """
        SELECT match_status, count(*) as cnt
        FROM stage4.ins_value
        WHERE indicator_id = $1
        GROUP BY match_status
        """,
        indicator_id,
    )
    status_counts = {r["match_status"]: int(r["cnt"]) for r in stats_rows}
    matched_statuses = (
        "exact_code",
        "exact_normalized_name",
        "exact_normalized_name_with_parent",
        "manual_verified_crosswalk",
    )
    total_rows = sum(status_counts.values())
    matched_rows = sum(status_counts.get(s, 0) for s in matched_statuses)
    unmatched_rows = status_counts.get("unmatched", 0)
    ambiguous_rows = status_counts.get("ambiguous", 0)
    match_rate_pct = round(100.0 * matched_rows / max(total_rows, 1), 2)

    values_dict = {r["admin_code"]: float(r["value"]) for r in value_rows}

    # Fetch stored legend breaks (computed at import time from actual values)
    legend_row = await pool.fetchrow(
        "SELECT metadata->'legend_breaks' AS breaks FROM catalog.artifact WHERE id = $1",
        f"ins-rgph2024-{indicator_id}-v1",
    )
    breaks = _parse_legend_breaks(legend_row["breaks"] if legend_row else None)

    indicator_summary = InsIndicatorSummary(
        id=indicator_row["id"],
        label=indicator_row["label"],
        theme=indicator_row["theme"],
        unit=indicator_row["unit"],
        source_admin_level=indicator_row["source_admin_level"],
        reference_year=indicator_row["reference_year"],
        authority_category=indicator_row["authority_category"],
        description=indicator_row["description"],
        acquisition_status=indicator_row["acquisition_status"],
        legend_breaks=breaks,
    )

    return InsValuesResponse(
        indicator=indicator_summary,
        source_admin_level=indicator_row["source_admin_level"],
        unit=indicator_row["unit"],
        reference_year=indicator_row["reference_year"],
        values=values_dict,
        match_stats=InsMatchStats(
            total_source_rows=total_rows,
            matched_rows=matched_rows,
            ambiguous_rows=ambiguous_rows,
            unmatched_rows=unmatched_rows,
            match_rate_pct=match_rate_pct,
        ),
        legend_breaks=breaks,
    )


# ─── Raster Evidence Availability Endpoint ───────────────────────────────────

PHASE2_RASTER_DEFINITIONS = [
    {
        "overlay_id": "ins-constrained-pop-2024",
        "artifact_id": "stage7-ins-population-constrained-2024-v1",
        "dataset_id": "stage7.ins.population.constrained",
        "name": "Population 2024 contrainte INS ~100m",
        "group": "demographics",
        "authority_category": "derived_official_tunisia",
        "version_epoch": "INS RGPH 2024 / GHS-POP R2023A epoch 2025",
        "resolution": "100 m",
        "native_zoom_range": [0, 11],
        "prepared_zoom_range": [0, 11],
        "display_zoom_range": [0, 14],
        "default_render": {
            "legend_range": [0, 60],
            "colormap_name": "viridis",
            "resampling": "bilinear",
            "nodata": -200,
        },
    },
    {
        "overlay_id": "ghsl-pop-2025",
        "artifact_id": "stage4-ghsl-pop-2025-v1",
        "dataset_id": "stage4.ghsl.pop.r2023a",
        "name": "Population Grid ~100m (GHS-POP 2025)",
        "group": "demographics",
        "authority_category": "modelled_global",
        "version_epoch": "2023 / Epoch 2025",
        "resolution": "100 m",
        "native_zoom_range": [0, 11],
        "prepared_zoom_range": [0, 11],
        "display_zoom_range": [0, 14],
        "default_render": {
            "legend_range": [0, 60],
            "colormap": [
                [[0, 0.000000001], [0, 0, 0, 0]],
                [[0.000000001, 0.1], "#440154"],
                [[0.1, 0.5], "#482878"],
                [[0.5, 1], "#3e4989"],
                [[1, 2], "#31688e"],
                [[2, 5], "#26828e"],
                [[5, 10], "#1f9e89"],
                [[10, 20], "#35b779"],
                [[20, 40], "#6ece58"],
                [[40, 60], "#b5de2b"],
                [[60, 1000], "#fde725"],
            ],
            "resampling": "bilinear",
            "nodata": -200,
        },
    },
    {
        "overlay_id": "ghsl-builts-2025",
        "artifact_id": "stage4-ghsl-builts-2025-v1",
        "dataset_id": "stage4.ghsl.builts.r2023a",
        "name": "Built-up Surface ~100m (GHS-BUILT-S)",
        "group": "settlement",
        "authority_category": "modelled_global",
        "version_epoch": "2023 / Epoch 2025",
        "resolution": "100 m",
        "native_zoom_range": [4, 11],
        "prepared_zoom_range": [4, 11],
        "display_zoom_range": [4, 16],
        "default_render": {
            "rescale": [0, 1100],
            "colormap_name": "oranges",
            "resampling": "bilinear",
            "nodata": 0,
        },
    },
    {
        "overlay_id": "ghsl-smod-2025",
        "artifact_id": "stage4-ghsl-smod-2025-v2",
        "dataset_id": "stage4.ghsl.smod.r2023a",
        "name": "Degree of Urbanisation 1km (GHS-SMOD)",
        "group": "settlement",
        "authority_category": "modelled_global",
        "version_epoch": "2023 / Epoch 2025 (V2-0)",
        "resolution": "1000 m",
        "native_zoom_range": [0, 9],
        "prepared_zoom_range": [0, 9],
        "display_zoom_range": [0, 12],
        "default_render": {
            "resampling": "nearest",
            "colormap": {
                "30": "#d90429",
                "23": "#f77f00",
                "22": "#fcbf49",
                "21": "#eae2b7",
                "13": "#588157",
                "12": "#3a5a40",
                "11": "#344e41",
                "10": "#0077b6",
            },
        },
    },
    {
        "overlay_id": "esa-worldcover-2021",
        "artifact_id": "stage4-esa-worldcover-2021-v1",
        "dataset_id": "stage4.esa.worldcover.2021",
        "name": "Land Cover 10m (ESA WorldCover)",
        "group": "environment",
        "authority_category": "remote_sensing",
        "version_epoch": "2021 (v200)",
        "resolution": "10 m",
        "native_zoom_range": [6, 12],
        "prepared_zoom_range": [6, 12],
        "display_zoom_range": [6, 18],
        "default_render": {
            "resampling": "nearest",
            "colormap": {
                "10": "#006400",
                "20": "#ffbb22",
                "30": "#ffff4c",
                "40": "#f096ff",
                "50": "#fa0000",
                "60": "#b4b4b4",
                "70": "#f0f0f0",
                "80": "#0064c8",
                "90": "#0096a0",
                "95": "#00cf75",
                "100": "#fae6a0",
            },
        },
    },
    {
        "overlay_id": "copernicus-elevation",
        "representation_id": "elevation_m",
        "artifact_id": "stage4-copdem-glo30-v1",
        "dataset_id": "stage4.copernicus.dem.glo30",
        "name": "Elevation ~30m (Copernicus DEM)",
        "group": "environment",
        "authority_category": "remote_sensing",
        "version_epoch": "2022",
        "resolution": "30 m",
        "native_zoom_range": [5, 14],
        "prepared_zoom_range": [5, 12],
        "display_zoom_range": [5, 16],
        "deferred_reason": "Copernicus elevation not loaded yet",
        "default_render": {
            "rescale": [0, 1544],
            "colormap_name": "terrain",
            "resampling": "bilinear",
        },
    },
    {
        "overlay_id": "copernicus-elevation",
        "representation_id": "slope_degrees",
        "artifact_id": "stage4-copdem-slope-v1",
        "dataset_id": "stage4.copernicus.dem.glo30",
        "name": "Slope (Horn, Copernicus DEM)",
        "group": "environment",
        "authority_category": "provisional_derived",
        "version_epoch": "GLO-30 / derived v1",
        "resolution": "30 m",
        "native_zoom_range": [5, 14],
        "prepared_zoom_range": [5, 12],
        "display_zoom_range": [5, 16],
        "default_render": {
            "rescale": [0, 90],
            "colormap_name": "ylorrd",
            "resampling": "bilinear",
            "nodata": -9999,
        },
    },
    {
        "overlay_id": "copernicus-elevation",
        "representation_id": "local_relief_m",
        "artifact_id": "stage4-copdem-local-relief-v1",
        "dataset_id": "stage4.copernicus.dem.glo30",
        "name": "Local relief (Copernicus DEM)",
        "group": "environment",
        "authority_category": "provisional_derived",
        "version_epoch": "GLO-30 / derived v1",
        "resolution": "30 m",
        "native_zoom_range": [5, 14],
        "prepared_zoom_range": [5, 12],
        "display_zoom_range": [5, 16],
        "default_render": {
            "rescale": [0, 500],
            "colormap_name": "oranges",
            "resampling": "bilinear",
            "nodata": -9999,
        },
    },
    {
        "overlay_id": "copernicus-elevation",
        "representation_id": "riley_tri_m",
        "artifact_id": "stage4-copdem-riley-tri-v1",
        "dataset_id": "stage4.copernicus.dem.glo30",
        "name": "Terrain ruggedness (Riley TRI)",
        "group": "environment",
        "authority_category": "provisional_derived",
        "version_epoch": "GLO-30 / derived v1",
        "resolution": "30 m",
        "native_zoom_range": [5, 14],
        "prepared_zoom_range": [5, 12],
        "display_zoom_range": [5, 16],
        "default_render": {
            "rescale": [0, 100],
            "colormap_name": "magma",
            "resampling": "bilinear",
            "nodata": -9999,
        },
    },
    {
        "overlay_id": "copernicus-elevation",
        "representation_id": "ruggedness_stddev_m_compatibility",
        "artifact_id": "stage4-copdem-ruggedness-stddev-v1",
        "dataset_id": "stage4.copernicus.dem.glo30",
        "name": "Terrain variability (compatibility)",
        "group": "environment",
        "authority_category": "provisional_derived",
        "version_epoch": "GLO-30 / derived v1",
        "resolution": "30 m",
        "native_zoom_range": [5, 14],
        "prepared_zoom_range": [5, 12],
        "display_zoom_range": [5, 16],
        "default_render": {
            "rescale": [0, 100],
            "colormap_name": "purples",
            "resampling": "bilinear",
            "nodata": -9999,
        },
    },
    {
        "overlay_id": "copernicus-hillshade",
        "artifact_id": "stage4-copdem-hillshade-v1",
        "dataset_id": "stage4.copernicus.dem.glo30",
        "name": "Topographic Hillshade (Copernicus)",
        "group": "environment",
        "authority_category": "remote_sensing",
        "version_epoch": "2022",
        "resolution": "30 m",
        "native_zoom_range": [5, 14],
        "prepared_zoom_range": [5, 12],
        "display_zoom_range": [5, 16],
        "deferred_reason": "Depends on Copernicus DEM GLO-30 acquisition",
        "default_render": {
            "rescale": [0, 255],
            "colormap_name": "gray",
            "resampling": "bilinear",
        },
    },
    {
        "overlay_id": "technical-raster-fixture",
        "artifact_id": "stage1-quadrants-cog-v1",
        "dataset_id": "stage1.quadrants",
        "name": "Technical Quadrant COG (TiTiler)",
        "group": "thematic_rasters",
        "authority_category": "synthetic",
        "version_epoch": "2026-08",
        "resolution": "synthetic",
        "default_render": {
            "rescale": [1, 4],
            "colormap_name": "blues",
            "resampling": "nearest",
        },
    },
    {
        "overlay_id": "copernicus-terrain-rgb",
        "artifact_id": "stage4-copdem-terrain-rgb-v1",
        "dataset_id": "stage4.copernicus.dem.glo30",
        "name": "Copernicus DEM Terrain RGB",
        "group": "environment",
        "authority_category": "remote_sensing",
        "version_epoch": "GLO-30 / derived v1",
        "resolution": "30 m",
        "native_zoom_range": [6, 14],
        "prepared_zoom_range": [6, 14],
        "display_zoom_range": [6, 18],
        "default_render": {"resampling": "nearest"},
    },
]


@app.get("/api/v1/evidence/rasters", response_model=RasterEvidenceListResponse)
async def list_evidence_rasters(request: Request) -> RasterEvidenceListResponse:
    """
    Return availability status and render metadata for all Stage 4 raster layers.
    Determines runtime availability from catalog.artifact records.
    """
    pool = await ensure_pool(request)
    rows = await pool.fetch("""
        SELECT a.id, a.uri, a.crs, a.checksum_sha256, a.metadata
        FROM catalog.artifact a
        WHERE a.artifact_type = 'cog'
    """)

    catalog_artifacts = {r["id"]: r for r in rows}
    results: list[RasterEvidenceSummary] = []

    for r_def in PHASE2_RASTER_DEFINITIONS:
        art_id = r_def["artifact_id"]
        cat_entry = catalog_artifacts.get(art_id)
        is_published = bool(cat_entry and cat_entry["uri"])

        status = (
            "available"
            if is_published
            else ("deferred" if r_def.get("deferred_reason") else "unavailable")
        )
        deferred_reason = r_def.get("deferred_reason") if not is_published else None

        crs = cat_entry["crs"] if cat_entry else None
        raw_meta = cat_entry["metadata"] if cat_entry and cat_entry["metadata"] else {}
        if isinstance(raw_meta, str):
            try:
                meta = json.loads(raw_meta)
            except Exception:
                meta = {}
        else:
            meta = raw_meta if isinstance(raw_meta, dict) else {}
        bounds = (
            meta.get("bounds")
            or meta.get("coverage_bbox_wgs84")
            or meta.get("statistics", {}).get("bounds")
        )

        stats_meta = meta.get("statistics", {})
        stats = None
        if stats_meta:
            stats = RasterPhysicalStats(
                min=stats_meta.get("physical_min"),
                max=stats_meta.get("physical_max"),
                p95=stats_meta.get("p95") or stats_meta.get("sampled_p95"),
                p99=stats_meta.get("p99") or stats_meta.get("sampled_p99"),
                sampled_p95=stats_meta.get("sampled_p95") or stats_meta.get("p95"),
                sampled_p99=stats_meta.get("sampled_p99") or stats_meta.get("p99"),
                valid_classes=stats_meta.get("unique_classes"),
            )

        catalog_render = meta.get("render_metadata")
        if is_published and not isinstance(catalog_render, dict):
            status = "unavailable"
            deferred_reason = "Catalog render profile unavailable"
        render_conf = (
            dict(catalog_render)
            if isinstance(catalog_render, dict)
            else dict(r_def["default_render"])
        )

        render_metadata = RasterRenderMetadata(**render_conf)

        results.append(
            RasterEvidenceSummary(
                overlay_id=r_def["overlay_id"],
                representation_id=r_def.get("representation_id"),
                artifact_id=art_id,
                dataset_id=r_def["dataset_id"],
                name=r_def["name"],
                group=r_def["group"],
                status=status,
                published=is_published,
                authority_category=r_def["authority_category"],
                version_epoch=r_def["version_epoch"],
                resolution=r_def["resolution"],
                crs=crs,
                bounds=bounds,
                statistics=stats,
                render_metadata=render_metadata,
                native_zoom_range=r_def.get("native_zoom_range"),
                prepared_zoom_range=r_def.get("prepared_zoom_range"),
                display_zoom_range=r_def.get("display_zoom_range"),
                cache_identity=meta.get("cache_key") or meta.get("catalog_revision"),
                deferred_reason=deferred_reason,
            )
        )

    return RasterEvidenceListResponse(rasters=results)


# ─── Materialization / Bootstrap & National Mask Endpoints ────────────────────


# The dissolved governorate boundary contains interior rings. Keep them inside
# the national processing cutline and inverse mask rather than masking them out.
_TUNISIA_FILLED_GEOMETRY_SQL = """
    WITH national AS (
        SELECT ST_CollectionExtract(ST_MakeValid(ST_Union(geom)), 3) AS geom
        FROM stage2.admin_unit
        WHERE admin_level = 'governorate'
          AND geom IS NOT NULL
    ), parts AS (
        SELECT (dumped).geom AS geom
        FROM national
        CROSS JOIN LATERAL ST_Dump(national.geom) AS dumped
    )
    SELECT ST_Multi(
        ST_CollectionExtract(
            ST_MakeValid(ST_Collect(ST_MakePolygon(ST_ExteriorRing(geom)))), 3
        )
    )
    FROM parts
"""


@app.get("/api/v1/bootstrap/status")
async def get_bootstrap_status(request: Request) -> dict[str, Any]:
    """Get current materialization and startup preparation status."""
    return request.app.state.materializer.get_status()


@app.post("/api/v1/bootstrap/start")
async def start_bootstrap(request: Request) -> dict[str, Any]:
    """Trigger background materialization / cache warming."""
    pool = await ensure_pool(request)
    await request.app.state.materializer.start(pool)
    return request.app.state.materializer.get_status()


@app.get("/api/v1/evidence/tunisia-boundary")
async def get_tunisia_boundary(request: Request) -> dict[str, Any]:
    """Return the provisional national union used as the processing cutline."""
    pool = await ensure_pool(request)
    async with pool.acquire() as conn:
        geojson_str = await conn.fetchval(f"SELECT ST_AsGeoJSON(({_TUNISIA_FILLED_GEOMETRY_SQL}))")
    if not geojson_str:
        raise HTTPException(status_code=503, detail="No administrative boundaries are loaded")
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {
                    "name": "Tunisia national processing boundary",
                    "authority": "provisional_derived",
                },
                "geometry": json.loads(geojson_str),
            }
        ],
    }


@app.get("/api/v1/evidence/tunisia-display-boundary")
async def get_tunisia_display_boundary(request: Request) -> dict[str, Any]:
    """Return the provenance-bearing OSM national boundary for map display."""
    pool = await ensure_pool(request)
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT ST_AsGeoJSON(geom) AS geometry,
                   source_relation_id, source_snapshot_date, source_provider
            FROM stage2.admin_national_boundary
            WHERE country_code = 'TN'
            """
        )
    if not row or not row["geometry"]:
        raise HTTPException(status_code=503, detail="National display boundary unavailable")
    snapshot_date = row["source_snapshot_date"]
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {
                    "name": "Tunisia national boundary",
                    "authority": "community_mapped_osm",
                    "source_relation_id": row["source_relation_id"],
                    "source_snapshot_date": snapshot_date.isoformat() if snapshot_date else None,
                    "source_provider": row["source_provider"],
                },
                "geometry": json.loads(row["geometry"]),
            }
        ],
    }


@app.get("/api/v1/evidence/tunisia-mask")
async def get_tunisia_mask(request: Request) -> dict[str, Any]:
    """Return an inverted World polygon with a Tunisia national cutout for the national mask."""
    pool = await ensure_pool(request)

    cache_key = "smart_capex:evidence:tunisia_mask_v3"
    redis_client: Redis = request.app.state.redis
    try:
        cached = await redis_client.get(cache_key)
        if cached:
            return json.loads(cached)
    except Exception:
        pass

    async with pool.acquire() as conn:
        geojson_str = await conn.fetchval(
            f"""
            SELECT ST_AsGeoJSON(
                ST_SimplifyPreserveTopology(
                    ST_Difference(
                        ST_SetSRID(ST_MakeEnvelope(-180, -85, 180, 85), 4326),
                        ({_TUNISIA_FILLED_GEOMETRY_SQL})
                    ),
                    0.002
                )
            )
            """
        )
        if not geojson_str:
            raise HTTPException(status_code=503, detail="No administrative boundaries are loaded")

        geom = json.loads(geojson_str)
        result = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "properties": {
                        "name": "Outside Tunisia Inverted Mask",
                        "authority": "provisional_derived",
                    },
                    "geometry": geom,
                }
            ],
        }
        try:
            await redis_client.set(cache_key, json.dumps(result), ex=86400)
        except Exception:
            pass
        return result


@app.get("/api/v1/network/sites", response_model=NetworkSiteCollection)
async def list_network_sites(
    request: Request,
    month: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}$"),
) -> NetworkSiteCollection:
    pool = await ensure_pool(request)
    active_orange = await pool.fetchrow("SELECT revision FROM orange_meta.active_publication")
    if active_orange:
        dataset_revision = active_orange["revision"]
        latest_month = await pool.fetchval(
            "SELECT MAX(snapshot_month) FROM orange.site_snapshot WHERE revision=$1",
            dataset_revision,
        )
        try:
            resolved_month = _resolved_month(month, latest_month)
        except ValueError as error:
            raise HTTPException(status_code=422, detail="Le mois demandé est invalide.") from error
        resolved_month_key = resolved_month.isoformat() if resolved_month else "none"
        etag = network_sites_etag(dataset_revision, resolved_month_key)
        headers = {"ETag": etag, "Cache-Control": "private, no-store"}
        if etag_matches(request.headers.get("if-none-match"), etag):
            return Response(status_code=304, headers=headers)  # type: ignore[return-value]
        generated = await _generated_revision(pool, dataset_revision)
        rows = await pool.fetch(
            """
            SELECT s.site_code, s.snapshot_month, s.status, s.governorate,
                   s.delegation, s.sector, s.latitude, s.longitude,
                   s.technology, s.frequency_layers, s.configuration,
                   s.transmission, s.infrastructure, s.quality,
                   s.revision AS dataset_revision
            FROM orange.site_snapshot s
            JOIN orange_meta.active_publication a ON a.revision = s.revision
            WHERE s.revision = $1
              AND s.snapshot_month = $2::date
              AND s.latitude BETWEEN 30.0 AND 38.0
              AND s.longitude BETWEEN 7.0 AND 12.0
            ORDER BY s.site_code
            """,
            dataset_revision,
            resolved_month,
        )
        features = []
        option_sets = {
            "status_values": set(),
            "transmission_types": set(),
            "manufacturers": set(),
            "site_topologies": set(),
            "site_types_gc": set(),
            "sharing_values": set(),
            "cohabitation_values": set(),
        }
        for row in rows:
            fields = network_inventory_fields(
                row["technology"],
                row["frequency_layers"],
                row["transmission"],
                row["infrastructure"],
                row["quality"],
                row["status"],
            )
            option_sets["transmission_types"].update(filter(None, [fields["transmission_type"]]))
            option_sets["status_values"].add(fields["normalized_status"])
            infra = fields["infrastructure_attributes"]
            option_sets["manufacturers"].update(
                filter(None, [_as_text(infra.get("fabricant_ran"))])
            )
            option_sets["site_topologies"].update(
                filter(None, [_as_text(infra.get("type_site_topo"))])
            )
            option_sets["site_types_gc"].update(filter(None, [_as_text(infra.get("type_gc"))]))
            option_sets["sharing_values"].update(filter(None, [_as_text(infra.get("sharing"))]))
            option_sets["cohabitation_values"].update(
                filter(None, [_as_text(infra.get("cohabitation"))])
            )
            labels = [
                label
                for key, label in NETWORK_TECHNOLOGY_FIELDS
                if fields["technology_flags"].get(key)
            ]
            technology_group = next(
                (label for label in ("5G", "4G", "3G", "2G") if label in labels),
                None,
            )
            features.append(
                NetworkSiteFeature(
                    type="Feature",
                    id=row["site_code"],
                    geometry=NetworkSiteGeometry(
                        type="Point", coordinates=[float(row["longitude"]), float(row["latitude"])]
                    ),
                    properties=NetworkSiteFeatureProperties(
                        site_id=row["site_code"],
                        site_name=f"Site synthétique {row['site_code']}"
                        if generated
                        else f"Site Orange {row['site_code']}",
                        urban_class=row["governorate"] or "Inconnu",
                        is_mock=generated,
                        technology_profile="/".join(labels) if labels else "Inconnu",
                        technology_group=technology_group,
                        technology_flags=fields["technology_flags"],
                        band_counts=fields["band_counts"],
                        transmission_type=fields["transmission_type"],
                        transmission_capacity_mbps=fields["transmission_capacity_mbps"],
                        infrastructure_attributes=fields["infrastructure_attributes"],
                        completeness_pct=fields["completeness_pct"],
                        source_status=fields["source_status"],
                        normalized_status=fields["normalized_status"],
                        status=row["status"],
                        snapshot_month=row["snapshot_month"].isoformat(),
                        source_type="SYNTHETIC_ORANGE_LIKE" if generated else "ORANGE_INVENTORY",
                        is_synthetic=generated,
                        dataset_revision=row["dataset_revision"] or dataset_revision,
                    ),
                )
            )
        available_months = await pool.fetch(
            """SELECT DISTINCT to_char(snapshot_month, 'YYYY-MM') AS month
               FROM orange.site_snapshot WHERE revision=$1 ORDER BY month""",
            dataset_revision,
        )
        payload = NetworkSiteCollection(
            type="FeatureCollection",
            features=features,
            dataset_revision=dataset_revision,
            snapshot_month=resolved_month.isoformat() if resolved_month else None,
            available_snapshot_months=[row["month"] for row in available_months],
            filter_options=NetworkFilterOptions(
                **{key: sorted(values) for key, values in option_sets.items()}
            ),
        )
        return JSONResponse(
            content=payload.model_dump(mode="json", exclude_none=True), headers=headers
        )  # type: ignore[return-value]

    # Preserve the frozen Stage 5 development fallback when no local Orange
    # publication is active. Its governed synthetic coverage remains valid.
    publication = await pool.fetchrow(
        "SELECT dataset_revision, coverage_artifact_id FROM stage5.network_publication "
        "WHERE dataset_id = 'tunisia-synthetic-current-network'"
    )
    if not publication:
        raise HTTPException(status_code=503, detail="Aucun réseau publié localement.")
    dataset_revision = publication["dataset_revision"]
    etag = network_sites_etag(dataset_revision, publication["coverage_artifact_id"])
    headers = {"ETag": etag, "Cache-Control": "private, no-store"}
    if etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=headers)  # type: ignore[return-value]
    rows = await pool.fetch(
        """SELECT site_id, site_name, ST_X(geom) AS lon, ST_Y(geom) AS lat,
                  coverage_range_m, urban_class, source_type, generator_revision,
                  range_model_revision, is_mock, dataset_revision
           FROM stage5.network_site WHERE dataset_revision = $1 ORDER BY site_id""",
        dataset_revision,
    )
    features = [
        NetworkSiteFeature(
            type="Feature",
            id=row["site_id"],
            geometry=NetworkSiteGeometry(
                type="Point", coordinates=[float(row["lon"]), float(row["lat"])]
            ),
            properties=NetworkSiteFeatureProperties(
                site_id=row["site_id"],
                site_name=row["site_name"],
                coverage_range_m=float(row["coverage_range_m"]),
                urban_class=row["urban_class"],
                is_mock=True,
                source_type=row["source_type"],
                is_synthetic=True,
                dataset_revision=row["dataset_revision"] or dataset_revision,
                generator_revision=row["generator_revision"],
                range_model_revision=row["range_model_revision"],
            ),
        )
        for row in rows
    ]
    payload = NetworkSiteCollection(
        type="FeatureCollection",
        features=features,
        dataset_revision=dataset_revision,
        coverage_artifact_id=publication["coverage_artifact_id"],
    )
    return JSONResponse(content=payload.model_dump(mode="json", exclude_none=True), headers=headers)  # type: ignore[return-value]


@app.get(
    "/api/v1/network/sites/{site_id}/context",
    response_model=NetworkSiteContext,
    response_model_exclude_none=True,
)
async def get_network_site_context(
    site_id: str,
    request: Request,
    response: Response,
    month: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}$"),
) -> NetworkSiteContext:
    pool = await ensure_pool(request)
    response.headers["Cache-Control"] = "private, no-store"
    active_orange = await pool.fetchrow("SELECT revision FROM orange_meta.active_publication")
    if active_orange:
        latest_month = await pool.fetchval(
            "SELECT MAX(snapshot_month) FROM orange.site_snapshot WHERE revision=$1",
            active_orange["revision"],
        )
        try:
            resolved_month = _resolved_month(month, latest_month)
        except ValueError as error:
            raise HTTPException(status_code=422, detail="Le mois demandé est invalide.") from error
        orange_site = await pool.fetchrow(
            """
            SELECT site_code, snapshot_month, longitude, latitude,
                   governorate, delegation, sector, status,
                   technology, frequency_layers, configuration,
                   transmission, infrastructure, quality, revision
            FROM orange.site_snapshot
            WHERE revision = $1 AND site_code = $2
              AND latitude BETWEEN 30.0 AND 38.0
              AND longitude BETWEEN 7.0 AND 12.0
              AND snapshot_month = $3::date
            LIMIT 1
            """,
            active_orange["revision"],
            site_id,
            resolved_month,
        )
        if not orange_site:
            raise HTTPException(status_code=404, detail="Site introuvable dans l'inventaire local.")
        fields = network_inventory_fields(
            orange_site["technology"],
            orange_site["frequency_layers"],
            orange_site["transmission"],
            orange_site["infrastructure"],
            orange_site["quality"],
            orange_site["status"],
        )
        labels = [
            label for key, label in NETWORK_TECHNOLOGY_FIELDS if fields["technology_flags"].get(key)
        ]
        return NetworkSiteContext(
            site_id=orange_site["site_code"],
            site_name=f"Site Orange {orange_site['site_code']}",
            longitude=float(orange_site["longitude"]),
            latitude=float(orange_site["latitude"]),
            urban_class=orange_site["governorate"] or "Inconnu",
            is_mock=False,
            technology_profile="/".join(labels) if labels else "Inconnu",
            technology_flags=fields["technology_flags"],
            band_counts=fields["band_counts"],
            transmission_type=fields["transmission_type"],
            transmission_capacity_mbps=fields["transmission_capacity_mbps"],
            infrastructure_attributes=fields["infrastructure_attributes"],
            completeness_pct=fields["completeness_pct"],
            source_status=fields["source_status"],
            normalized_status=fields["normalized_status"],
            governorate_name=orange_site["governorate"],
            delegation_name=orange_site["delegation"],
            context_revision=orange_site["revision"],
            status=orange_site["status"],
            snapshot_month=orange_site["snapshot_month"].isoformat(),
            frequency_layers=_json_object(orange_site["frequency_layers"]),
            configuration=_json_object(orange_site["configuration"]),
            transmission=_json_object(orange_site["transmission"]),
            infrastructure=_json_object(orange_site["infrastructure"]),
            quality=_json_object(orange_site["quality"]),
            provenance="orange_operational_inventory_confidential",
        )

    synthetic = await pool.fetchrow(
        """SELECT n.site_id, n.site_name, ST_X(n.geom) AS lon, ST_Y(n.geom) AS lat,
                  n.coverage_range_m, n.urban_class, n.is_mock, n.source_type,
                  n.dataset_revision, c.population_in_mock_footprint,
                  c.mock_footprint_area_km2, c.population_density_per_km2,
                  c.built_up_area_km2, c.built_up_share, c.road_length_km,
                  c.governorate_code, c.governorate_name, c.delegation_code,
                  c.delegation_name, c.context_revision
           FROM stage5.network_site n
           LEFT JOIN stage5.network_site_context c ON c.site_id = n.site_id
           WHERE n.site_id = $1""",
        site_id,
    )
    if not synthetic:
        raise HTTPException(status_code=404, detail="Site introuvable dans le réseau local.")
    return NetworkSiteContext(
        site_id=synthetic["site_id"],
        site_name=synthetic["site_name"],
        longitude=float(synthetic["lon"]),
        latitude=float(synthetic["lat"]),
        coverage_range_m=float(synthetic["coverage_range_m"]),
        urban_class=synthetic["urban_class"],
        is_mock=True,
        technology_profile="2G/3G/4G",
        population_in_mock_footprint=synthetic["population_in_mock_footprint"],
        mock_footprint_area_km2=synthetic["mock_footprint_area_km2"],
        population_density_per_km2=synthetic["population_density_per_km2"],
        built_up_area_km2=synthetic["built_up_area_km2"],
        built_up_share=synthetic["built_up_share"],
        road_length_km=synthetic["road_length_km"],
        governorate_code=synthetic["governorate_code"],
        governorate_name=synthetic["governorate_name"],
        delegation_code=synthetic["delegation_code"],
        delegation_name=synthetic["delegation_name"],
        context_revision=synthetic["context_revision"]
        or synthetic["dataset_revision"]
        or "synthetic-stage5",
        provenance="smart_capex_synthetic_fixture",
    )


PERFORMANCE_POSITION_NOTE = "Cell positions schematic — antenna orientation unavailable"
SYNTHETIC_PERFORMANCE_PERIOD = "2026-01-01"


def _performance_etag(
    revision: str,
    technology: str,
    metric_id: str,
    period: str,
    resolution: str,
) -> str:
    material = f"network-performance:{revision}:{technology}:{metric_id}:{period}:{resolution}"
    return f'"network-performance-{hashlib.sha256(material.encode()).hexdigest()[:24]}"'


def _metric_payload(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError:
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return {}


def _period_date(value: str | None, latest: date | None) -> date | None:
    if value in (None, "", "latest"):
        return latest
    try:
        return date.fromisoformat(value)
    except ValueError as error:
        raise HTTPException(status_code=422, detail="La période réseau est invalide.") from error


def _parse_network_bbox(value: str | None) -> tuple[float, float, float, float] | None:
    if value in (None, ""):
        return None
    try:
        west, south, east, north = (float(part) for part in value.split(","))
    except (TypeError, ValueError) as error:
        raise HTTPException(status_code=422, detail="L’emprise réseau est invalide.") from error
    if not (
        -180 <= west <= 180 and -180 <= east <= 180 and -90 <= south <= 90 and -90 <= north <= 90
    ):
        raise HTTPException(status_code=422, detail="L’emprise réseau est invalide.")
    if west >= east or south >= north:
        raise HTTPException(status_code=422, detail="L’emprise réseau est invalide.")
    return west, south, east, north


def _schematic_cell_coordinate(lon: float, lat: float, cell_key: str, index: int) -> list[float]:
    digest = hashlib.sha256(cell_key.encode()).digest()
    angle = ((int.from_bytes(digest[:2], "big") / 65535) * 2 * math.pi) + index * 0.35
    radius = 0.008 + (digest[2] / 255) * 0.004
    return [lon + math.cos(angle) * radius, lat + math.sin(angle) * radius]


def _synthetic_metric_value(metric_id: str, site_id: str, cell_index: int) -> float:
    digest = hashlib.sha256(f"{metric_id}:{site_id}:{cell_index}".encode()).digest()
    fraction = int.from_bytes(digest[:4], "big") / 2**32
    definition = metric_definition(metric_id)
    if definition is None:
        return fraction
    if definition.unit == "%":
        return 0.1 + fraction * 0.8
    if definition.unit == "GB":
        return 5 + fraction * 250
    if definition.unit == "Mbps":
        return 2 + fraction * 180
    if definition.unit == "users":
        return 1 + fraction * 500
    if definition.unit == "ms":
        return 2 + fraction * 80
    if definition.unit == "dB":
        return -20 + fraction * 20
    return fraction * 100


async def _active_performance_publication(pool: asyncpg.Pool) -> tuple[str, bool]:
    active = await pool.fetchrow("SELECT revision FROM orange_meta.active_publication")
    if active:
        return active["revision"], False
    synthetic = await pool.fetchrow(
        "SELECT dataset_revision FROM stage5.network_publication "
        "WHERE dataset_id = 'tunisia-synthetic-current-network'"
    )
    if not synthetic:
        raise HTTPException(status_code=503, detail="Aucune publication réseau locale disponible.")
    return synthetic["dataset_revision"], True


async def _generated_revision(pool: asyncpg.Pool, revision: str) -> bool:
    """True when the active Orange-schema revision was produced by the synthetic generator."""
    flag = await pool.fetchval(
        "SELECT validation_summary->>'synthetic' "
        "FROM orange_meta.import_revision WHERE revision=$1",
        revision,
    )
    return flag == "true"


async def _real_performance_periods(pool: asyncpg.Pool, revision: str) -> list[str]:
    rows = await pool.fetch(
        """SELECT DISTINCT to_char(observed_at::date, 'YYYY-MM-DD') AS period
           FROM orange.cell_performance
           WHERE revision=$1 ORDER BY period""",
        revision,
    )
    return [row["period"] for row in rows]


async def _real_available_metrics(pool: asyncpg.Pool, revision: str) -> set[str]:
    rows = await pool.fetch(
        """SELECT DISTINCT jsonb_object_keys(metrics) AS metric_id
           FROM orange.cell_performance WHERE revision=$1""",
        revision,
    )
    return {str(row["metric_id"]) for row in rows}


async def _real_commercial_families(pool: asyncpg.Pool, revision: str) -> dict[str, list[str]]:
    family_columns = {
        "customer_base": "customer_base",
        "churn": "churn",
        "gross_additions": "gross_additions",
        "usage": "usage",
        "privacy_transformed_proxies": "privacy_transformed_proxies",
    }
    result: dict[str, list[str]] = {}
    for family, column in family_columns.items():
        rows = await pool.fetch(
            f"""SELECT DISTINCT jsonb_object_keys({column}) AS product
                FROM orange.site_commercial WHERE revision=$1 ORDER BY product""",
            revision,
        )
        result[family] = [str(row["product"]) for row in rows]
    return result


async def _fetch_real_metric_rows(
    pool: asyncpg.Pool,
    revision: str,
    technology: str,
    metric_id: str,
    period: date | None,
    *,
    site_id: str | None = None,
    cell_key: str | None = None,
    bbox: tuple[float, float, float, float] | None = None,
) -> list[asyncpg.Record]:
    return await pool.fetch(
        """SELECT c.cell_key, c.cell_id, c.cell_name, c.node_name, c.site_code,
                  c.mapping_status, c.source_family,
                  s.longitude, s.latitude,
                  p.observed_at::date AS observed_period,
                  p.metrics -> $3::text AS metric_payload,
                  p.quality
           FROM orange.cell_performance p
           JOIN orange.cell c ON c.revision=p.revision AND c.cell_key=p.cell_key
           LEFT JOIN orange.site_snapshot s
             ON s.revision=c.revision AND s.site_code=c.site_code
            AND s.snapshot_month=(
                SELECT MAX(snapshot_month)
                FROM orange.site_snapshot
                WHERE revision=c.revision
            )
           WHERE p.revision=$1 AND c.technology=$2
             AND ($4::date IS NULL OR p.observed_at::date=$4::date)
             AND ($5::text IS NULL OR c.site_code=$5)
             AND ($6::text IS NULL OR c.cell_key=$6 OR c.cell_id=$6)
             AND ($7::double precision IS NULL OR s.longitude >= $7)
             AND ($8::double precision IS NULL OR s.latitude >= $8)
             AND ($9::double precision IS NULL OR s.longitude <= $9)
             AND ($10::double precision IS NULL OR s.latitude <= $10)
           ORDER BY c.cell_key,p.observed_at,p.source_id,p.source_row_number""",
        revision,
        technology,
        metric_id,
        period,
        site_id,
        cell_key,
        bbox[0] if bbox else None,
        bbox[1] if bbox else None,
        bbox[2] if bbox else None,
        bbox[3] if bbox else None,
    )


def _cell_aggregates(
    rows: list[Any],
    definition: Any,
    period: str,
) -> list[dict[str, Any]]:
    grouped: dict[str, dict[str, Any]] = {}
    for row in rows:
        item = grouped.setdefault(
            str(row["cell_key"]),
            {
                "row": row,
                "observations": [],
            },
        )
        payload = _metric_payload(row["metric_payload"])
        if payload:
            item["observations"].append(payload)
    output: list[dict[str, Any]] = []
    for cell_key, item in grouped.items():
        aggregate = aggregate_observations(item["observations"], definition, grain="cell")
        row = item["row"]
        output.append(
            {
                "cell_key": cell_key,
                "row": row,
                "period": period,
                "aggregate": aggregate,
            }
        )
    return output


def _performance_properties(
    *,
    object_id: str,
    technology: str,
    metric_id: str,
    definition: Any,
    period: str,
    aggregate: dict[str, Any],
    row: Any,
    resolution: str,
    position_type: str,
    position_note: str | None = None,
    cell_count: int | None = None,
    commercial_family: str | None = None,
    commercial_product: str | None = None,
) -> NetworkPerformanceProperties:
    return NetworkPerformanceProperties(
        object_id=object_id,
        technology=technology,
        metric_id=metric_id,
        value=aggregate.get("value"),
        unit=definition.unit,
        period=period,
        quality=aggregate.get("quality", "no_data"),
        aggregation_method=aggregate.get("method", "missing"),
        observation_count=int(aggregate.get("observation_count", 0)),
        cell_count_contributing=int(cell_count if cell_count is not None else 1),
        cell_key=str(row["cell_key"]) if resolution == "cells" else None,
        cell_id=row["cell_id"] if resolution == "cells" else None,
        cell_name=row["cell_name"] if resolution == "cells" else None,
        node_name=row["node_name"] if resolution == "cells" else None,
        parent_site_id=row["site_code"],
        mapping_status=row["mapping_status"],
        position_type=position_type,
        position_note=position_note,
        p95=aggregate.get("p95"),
        maximum=aggregate.get("maximum"),
        numerator=aggregate.get("numerator"),
        denominator=aggregate.get("denominator"),
        source_family=row["source_family"],
        commercial_family=commercial_family,
        commercial_product=commercial_product,
    )


async def _synthetic_site_rows(
    pool: asyncpg.Pool,
    bbox: tuple[float, float, float, float] | None = None,
) -> list[asyncpg.Record]:
    return await pool.fetch(
        """SELECT site_id, ST_X(geom) AS longitude, ST_Y(geom) AS latitude
           FROM stage5.network_site
           WHERE ($1::double precision IS NULL OR ST_X(geom) >= $1)
             AND ($2::double precision IS NULL OR ST_Y(geom) >= $2)
             AND ($3::double precision IS NULL OR ST_X(geom) <= $3)
             AND ($4::double precision IS NULL OR ST_Y(geom) <= $4)
           ORDER BY site_id""",
        bbox[0] if bbox else None,
        bbox[1] if bbox else None,
        bbox[2] if bbox else None,
        bbox[3] if bbox else None,
    )


def _synthetic_cell_aggregates(
    sites: list[Any],
    revision: str,
    technology: str,
    metric_id: str,
    period: str,
    definition: Any,
) -> list[dict[str, Any]]:
    output: list[dict[str, Any]] = []
    for site in sites:
        for cell_index in range(1, 4):
            cell_id = f"SYN-CELL-{site['site_id']}-{technology}-{cell_index}"
            key = cell_key_for(revision, technology, str(site["site_id"]), cell_id)
            row = {
                "cell_key": key,
                "cell_id": cell_id,
                "cell_name": f"Synthetic {technology} cell {cell_index}",
                "node_name": f"SYN-NODE-{site['site_id']}-{technology}",
                "site_code": site["site_id"],
                "mapping_status": "VALIDATED",
                "source_family": "stage5_synthetic_fixture",
                "longitude": float(site["longitude"]),
                "latitude": float(site["latitude"]),
            }
            observation = {
                "value": _synthetic_metric_value(metric_id, str(site["site_id"]), cell_index)
            }
            output.append(
                {
                    "cell_key": key,
                    "row": row,
                    "period": period,
                    "cell_index": cell_index,
                    "aggregate": aggregate_observations([observation], definition, grain="cell"),
                }
            )
    return output


def _site_aggregate_rows(cell_rows: list[dict[str, Any]], definition: Any) -> list[dict[str, Any]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for item in cell_rows:
        grouped.setdefault(str(item["row"]["site_code"]), []).append(item)
    output: list[dict[str, Any]] = []
    for site_id, items in grouped.items():
        values = [item["aggregate"] for item in items if item["aggregate"].get("value") is not None]
        if not values:
            continue
        aggregate = aggregate_observations(values, definition, grain="site")
        output.append(
            {
                "site_id": site_id,
                "row": items[0]["row"],
                "period": items[0]["period"],
                "aggregate": aggregate,
                "cell_count": len(values),
                "cells": items,
            }
        )
    return output


def _history_points(
    rows: list[Any],
    definition: Any,
    grain: str,
) -> list[NetworkPerformanceHistoryPoint]:
    periods = sorted({str(row["observed_period"]) for row in rows if row["observed_period"]})
    points: list[NetworkPerformanceHistoryPoint] = []
    for period in periods:
        period_rows = [row for row in rows if str(row["observed_period"]) == period]
        cells = _cell_aggregates(period_rows, definition, period)
        if grain == "site":
            site_items = _site_aggregate_rows(cells, definition)
            if not site_items:
                continue
            aggregate = site_items[0]["aggregate"]
            count = site_items[0]["cell_count"]
        else:
            values = [item["aggregate"] for item in cells]
            aggregate = aggregate_observations(values, definition, grain="cell")
            count = len(cells)
        points.append(
            NetworkPerformanceHistoryPoint(
                period=period,
                value=aggregate.get("value"),
                quality=aggregate.get("quality", "complete"),
                aggregation_method=aggregate.get("method", "missing"),
                cell_count_contributing=count,
            )
        )
    return points


@app.get("/api/v1/network/performance/metadata", response_model=NetworkPerformanceMetadata)
async def network_performance_metadata(
    request: Request, response: Response
) -> NetworkPerformanceMetadata:
    pool = await ensure_pool(request)
    response.headers["Cache-Control"] = "private, no-store"
    revision, is_synthetic = await _active_performance_publication(pool)
    if is_synthetic:
        metrics = metric_registry_payload(
            available_metric_ids={metric.metric_id for metric in METRIC_REGISTRY}
        )
        return NetworkPerformanceMetadata(
            dataset_revision=revision,
            is_synthetic=True,
            technologies=["4G", "5G"],
            metrics=[NetworkMetricDefinition(**metric) for metric in metrics],
            periods=[SYNTHETIC_PERFORMANCE_PERIOD],
            latest_period=SYNTHETIC_PERFORMANCE_PERIOD,
            commercial_families={
                "customer_base": [
                    "base_total_airbox",
                    "base_total_mobile",
                    "base_total_fly",
                    "base_total_fix",
                    "base_total_max",
                ],
                "churn": ["churn_total_mobile", "churn_total_fix"],
                "gross_additions": ["ga_total_mobile", "ga_total_fix"],
                "usage": ["usage_data_mobile_KO", "usage_data_bbd_KO"],
                "privacy_transformed_proxies": [
                    "dpctgan_Recharge_total_mobile",
                    "dpctgan_facture_total_mobile",
                ],
            },
        )
    available = await _real_available_metrics(pool, revision)
    periods = await _real_performance_periods(pool, revision)
    commercial = await _real_commercial_families(pool, revision)
    return NetworkPerformanceMetadata(
        dataset_revision=revision,
        is_synthetic=await _generated_revision(pool, revision),
        technologies=["4G", "5G"],
        metrics=[
            NetworkMetricDefinition(**metric)
            for metric in metric_registry_payload(available_metric_ids=available)
        ],
        periods=periods,
        latest_period=periods[-1] if periods else None,
        commercial_families=commercial,
    )


async def _performance_collection(
    request: Request,
    response: Response,
    technology: str,
    metric: str,
    period: str | None,
    resolution: str,
    bbox_value: str | None,
) -> NetworkPerformanceCollection:
    pool = await ensure_pool(request)
    technology = technology.upper()
    definition = metric_definition(metric)
    if definition is None or definition.technology != technology:
        raise HTTPException(
            status_code=422, detail="Métrique réseau indisponible pour cette technologie."
        )
    bbox = _parse_network_bbox(bbox_value)
    revision, is_synthetic = await _active_performance_publication(pool)
    if is_synthetic:
        selected_period = period if period and period != "latest" else SYNTHETIC_PERFORMANCE_PERIOD
        sites = await _synthetic_site_rows(pool, bbox if resolution == "cells" else None)
        cells = _synthetic_cell_aggregates(
            sites, revision, technology, metric, selected_period, definition
        )
    else:
        latest = await pool.fetchval(
            "SELECT MAX(observed_at::date) FROM orange.cell_performance "
            "WHERE revision=$1 AND technology=$2",
            revision,
            technology,
        )
        selected_date = _period_date(period, latest)
        selected_period = selected_date.isoformat() if selected_date else "no-data"
        rows = await _fetch_real_metric_rows(
            pool,
            revision,
            technology,
            metric,
            selected_date,
            bbox=bbox if resolution == "cells" else None,
        )
        cells = _cell_aggregates(rows, definition, selected_period)
    if resolution == "cells":
        features: list[NetworkPerformanceFeature] = []
        for index, item in enumerate(cells):
            row = item["row"]
            if row["longitude"] is None or row["latitude"] is None:
                continue
            props = _performance_properties(
                object_id=item["cell_key"],
                technology=technology,
                metric_id=metric,
                definition=definition,
                period=selected_period,
                aggregate=item["aggregate"],
                row=row,
                resolution="cells",
                position_type="schematic",
                position_note=PERFORMANCE_POSITION_NOTE,
            )
            features.append(
                NetworkPerformanceFeature(
                    id=item["cell_key"],
                    geometry=NetworkPerformanceGeometry(
                        coordinates=_schematic_cell_coordinate(
                            float(row["longitude"]), float(row["latitude"]), item["cell_key"], index
                        )
                    ),
                    properties=props,
                )
            )
        aggregation_method = definition.cell_temporal_aggregation
    else:
        sites = _site_aggregate_rows(cells, definition)
        features = []
        for item in sites:
            row = item["row"]
            if row["longitude"] is None or row["latitude"] is None:
                continue
            props = _performance_properties(
                object_id=item["site_id"],
                technology=technology,
                metric_id=metric,
                definition=definition,
                period=selected_period,
                aggregate=item["aggregate"],
                row=row,
                resolution="sites",
                position_type="physical_site",
                cell_count=item["cell_count"],
            )
            features.append(
                NetworkPerformanceFeature(
                    id=item["site_id"],
                    geometry=NetworkPerformanceGeometry(
                        coordinates=[float(row["longitude"]), float(row["latitude"])]
                    ),
                    properties=props,
                )
            )
        aggregation_method = definition.cell_to_site_aggregation
    payload = NetworkPerformanceCollection(
        features=features,
        dataset_revision=revision,
        is_synthetic=is_synthetic or await _generated_revision(pool, revision),
        technology=technology,
        metric_id=metric,
        period=selected_period,
        resolution="cells" if resolution == "cells" else "sites",
        unit=definition.unit,
        aggregation_method=aggregation_method,
        feature_count=len(features),
    )
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["ETag"] = _performance_etag(
        revision, technology, metric, selected_period, resolution
    )
    return payload


@app.get("/api/v1/network/performance/cells", response_model=NetworkPerformanceCollection)
async def list_network_performance_cells(
    request: Request,
    response: Response,
    technology: str = Query(default="4G"),
    metric: str = Query(default="4g_dl_prb"),
    period: str | None = Query(default="latest"),
    bbox: str | None = Query(default=None),
) -> NetworkPerformanceCollection:
    return await _performance_collection(
        request, response, technology, metric, period, "cells", bbox
    )


@app.get("/api/v1/network/performance/sites", response_model=NetworkPerformanceCollection)
async def list_network_performance_sites(
    request: Request,
    response: Response,
    technology: str = Query(default="4G"),
    metric: str = Query(default="4g_dl_prb"),
    period: str | None = Query(default="latest"),
) -> NetworkPerformanceCollection:
    return await _performance_collection(
        request, response, technology, metric, period, "sites", None
    )


async def _performance_detail(
    request: Request,
    response: Response,
    identifier: str,
    technology: str,
    metric: str,
    period: str | None,
    resolution: str,
) -> NetworkPerformanceDetail:
    pool = await ensure_pool(request)
    definition = metric_definition(metric)
    if definition is None or definition.technology != technology.upper():
        raise HTTPException(
            status_code=422, detail="Métrique réseau indisponible pour cette technologie."
        )
    revision, is_synthetic = await _active_performance_publication(pool)
    if is_synthetic:
        sites = await _synthetic_site_rows(pool)
        if resolution == "cells":
            cells = _synthetic_cell_aggregates(
                sites,
                revision,
                technology.upper(),
                metric,
                SYNTHETIC_PERFORMANCE_PERIOD,
                definition,
            )
            selected = [
                item
                for item in cells
                if item["cell_key"] == identifier or item["row"]["cell_id"] == identifier
            ]
            if not selected:
                raise HTTPException(status_code=404, detail="Cellule synthétique introuvable.")
            item = selected[0]
            history = [
                NetworkPerformanceHistoryPoint(
                    period=item["period"],
                    value=item["aggregate"].get("value"),
                    quality="synthetic_fixture",
                    aggregation_method=item["aggregate"].get("method", "synthetic"),
                )
            ]
            row = item["row"]
            return NetworkPerformanceDetail(
                object_id=item["cell_key"],
                resolution="cells",
                technology=technology.upper(),
                metric_id=metric,
                unit=definition.unit,
                period=item["period"],
                value=item["aggregate"].get("value"),
                quality="synthetic_fixture",
                aggregation_method=item["aggregate"].get("method", "synthetic"),
                cell_count_contributing=1,
                parent_site_id=row["site_code"],
                cell_id=row["cell_id"],
                cell_name=row["cell_name"],
                node_name=row["node_name"],
                mapping_status="VALIDATED",
                position_note=PERFORMANCE_POSITION_NOTE,
                history=history,
            )
        cells = _synthetic_cell_aggregates(
            sites, revision, technology.upper(), metric, SYNTHETIC_PERFORMANCE_PERIOD, definition
        )
        selected_sites = [
            item
            for item in _site_aggregate_rows(cells, definition)
            if item["site_id"] == identifier
        ]
        if not selected_sites:
            raise HTTPException(status_code=404, detail="Site synthétique introuvable.")
        item = selected_sites[0]
        history = [
            NetworkPerformanceHistoryPoint(
                period=item["period"],
                value=item["aggregate"].get("value"),
                quality="synthetic_fixture",
                aggregation_method=item["aggregate"].get("method", "synthetic"),
                cell_count_contributing=item["cell_count"],
            )
        ]
        contributions = [
            _performance_properties(
                object_id=cell["cell_key"],
                technology=technology.upper(),
                metric_id=metric,
                definition=definition,
                period=item["period"],
                aggregate=cell["aggregate"],
                row=cell["row"],
                resolution="cells",
                position_type="schematic",
                position_note=PERFORMANCE_POSITION_NOTE,
            )
            for cell in item["cells"]
        ]
        return NetworkPerformanceDetail(
            object_id=identifier,
            resolution="sites",
            technology=technology.upper(),
            metric_id=metric,
            unit=definition.unit,
            period=item["period"],
            value=item["aggregate"].get("value"),
            quality="synthetic_fixture",
            aggregation_method=item["aggregate"].get("method", "synthetic"),
            cell_count_contributing=item["cell_count"],
            parent_site_id=identifier,
            history=history,
            contributions=contributions,
        )
    latest = await pool.fetchval(
        "SELECT MAX(observed_at::date) FROM orange.cell_performance "
        "WHERE revision=$1 AND technology=$2",
        revision,
        technology.upper(),
    )
    selected_date = _period_date(period, latest)
    cell_key = identifier if resolution == "cells" else None
    site_id = identifier if resolution == "sites" else None
    rows = await _fetch_real_metric_rows(
        pool,
        revision,
        technology.upper(),
        metric,
        selected_date,
        site_id=site_id,
        cell_key=cell_key,
    )
    if not rows:
        raise HTTPException(status_code=404, detail="Objet réseau introuvable pour cette période.")
    selected_period = selected_date.isoformat() if selected_date else "no-data"
    cells = _cell_aggregates(rows, definition, selected_period)
    if resolution == "cells":
        item = cells[0]
        row = item["row"]
        aggregate = item["aggregate"]
        history_rows = await _fetch_real_metric_rows(
            pool, revision, technology.upper(), metric, None, cell_key=item["cell_key"]
        )
        history = _history_points(history_rows, definition, "cell")
        return NetworkPerformanceDetail(
            object_id=item["cell_key"],
            resolution="cells",
            technology=technology.upper(),
            metric_id=metric,
            unit=definition.unit,
            period=selected_period,
            value=aggregate.get("value"),
            quality=aggregate.get("quality", "no_data"),
            aggregation_method=aggregate.get("method", "missing"),
            cell_count_contributing=1,
            parent_site_id=row["site_code"],
            cell_id=row["cell_id"],
            cell_name=row["cell_name"],
            node_name=row["node_name"],
            mapping_status=row["mapping_status"],
            position_note=PERFORMANCE_POSITION_NOTE,
            is_synthetic=await _generated_revision(pool, revision),
            history=history,
        )
    site_items = _site_aggregate_rows(cells, definition)
    item = site_items[0]
    history_rows = await _fetch_real_metric_rows(
        pool, revision, technology.upper(), metric, None, site_id=site_id
    )
    history = _history_points(history_rows, definition, "site")
    contributions = [
        _performance_properties(
            object_id=cell["cell_key"],
            technology=technology.upper(),
            metric_id=metric,
            definition=definition,
            period=selected_period,
            aggregate=cell["aggregate"],
            row=cell["row"],
            resolution="cells",
            position_type="schematic",
            position_note=PERFORMANCE_POSITION_NOTE,
        )
        for cell in item["cells"]
    ]
    return NetworkPerformanceDetail(
        object_id=identifier,
        resolution="sites",
        technology=technology.upper(),
        metric_id=metric,
        unit=definition.unit,
        period=selected_period,
        value=item["aggregate"].get("value"),
        quality=item["aggregate"].get("quality", "complete"),
        aggregation_method=item["aggregate"].get("method", "missing"),
        cell_count_contributing=item["cell_count"],
        parent_site_id=identifier,
        history=history,
        contributions=contributions,
        is_synthetic=await _generated_revision(pool, revision),
    )


@app.get("/api/v1/network/cells/{cell_id}/performance", response_model=NetworkPerformanceDetail)
async def get_network_cell_performance(
    cell_id: str,
    request: Request,
    response: Response,
    technology: str = Query(default="4G"),
    metric: str = Query(default="4g_dl_prb"),
    period: str | None = Query(default="latest"),
) -> NetworkPerformanceDetail:
    response.headers["Cache-Control"] = "private, no-store"
    return await _performance_detail(
        request, response, cell_id, technology, metric, period, "cells"
    )


@app.get("/api/v1/network/sites/{site_id}/performance", response_model=NetworkPerformanceDetail)
async def get_network_site_performance(
    site_id: str,
    request: Request,
    response: Response,
    technology: str = Query(default="4G"),
    metric: str = Query(default="4g_dl_prb"),
    period: str | None = Query(default="latest"),
) -> NetworkPerformanceDetail:
    response.headers["Cache-Control"] = "private, no-store"
    return await _performance_detail(
        request, response, site_id, technology, metric, period, "sites"
    )


COMMERCIAL_FAMILY_COLUMNS = {
    "customer_base": "customer_base",
    "churn": "churn",
    "gross_additions": "gross_additions",
    "usage": "usage",
    "privacy_transformed_proxies": "privacy_transformed_proxies",
}


@app.get("/api/v1/network/commercial/metadata", response_model=NetworkCommercialMetadata)
async def network_commercial_metadata(
    request: Request, response: Response
) -> NetworkCommercialMetadata:
    pool = await ensure_pool(request)
    response.headers["Cache-Control"] = "private, no-store"
    revision, is_synthetic = await _active_performance_publication(pool)
    if is_synthetic:
        families = {
            "customer_base": [
                "base_total_airbox",
                "base_total_mobile",
                "base_total_fly",
                "base_total_fix",
                "base_total_max",
            ],
            "churn": ["churn_total_mobile", "churn_total_fix"],
            "gross_additions": ["ga_total_mobile", "ga_total_fix"],
            "usage": ["usage_data_mobile_KO", "usage_data_bbd_KO"],
            "privacy_transformed_proxies": [
                "dpctgan_Recharge_total_mobile",
                "dpctgan_facture_total_mobile",
            ],
        }
        return NetworkCommercialMetadata(
            dataset_revision=revision,
            is_synthetic=True,
            families=families,
            months=[SYNTHETIC_PERFORMANCE_PERIOD],
        )
    families = await _real_commercial_families(pool, revision)
    rows = await pool.fetch(
        "SELECT DISTINCT to_char(snapshot_month, 'YYYY-MM') AS month "
        "FROM orange.site_commercial WHERE revision=$1 ORDER BY month",
        revision,
    )
    return NetworkCommercialMetadata(
        dataset_revision=revision, families=families, months=[row["month"] for row in rows]
    )


@app.get("/api/v1/network/commercial/sites", response_model=NetworkPerformanceCollection)
async def list_network_commercial_sites(
    request: Request,
    response: Response,
    family: str = Query(default="customer_base"),
    product: str = Query(default="base_total_mobile"),
    month: str | None = Query(default="latest"),
) -> NetworkPerformanceCollection:
    pool = await ensure_pool(request)
    if family not in COMMERCIAL_FAMILY_COLUMNS:
        raise HTTPException(status_code=422, detail="Famille commerciale indisponible.")
    revision, is_synthetic = await _active_performance_publication(pool)
    product_metric = f"commercial:{family}:{product}"
    features: list[NetworkPerformanceFeature] = []
    if is_synthetic:
        selected_period = month if month and month != "latest" else SYNTHETIC_PERFORMANCE_PERIOD
        rows = await _synthetic_site_rows(pool)
        for row in rows:
            value = _synthetic_metric_value(product_metric, str(row["site_id"]), 1)
            props = NetworkPerformanceProperties(
                object_id=row["site_id"],
                technology="SITE",
                metric_id=product_metric,
                value=value,
                unit="valeur",
                period=selected_period,
                quality="synthetic_fixture",
                aggregation_method="source_site_value",
                cell_count_contributing=0,
                parent_site_id=row["site_id"],
                position_type="physical_site",
                commercial_family=family,
                commercial_product=product,
            )
            features.append(
                NetworkPerformanceFeature(
                    id=row["site_id"],
                    geometry=NetworkPerformanceGeometry(
                        coordinates=[float(row["longitude"]), float(row["latitude"])]
                    ),
                    properties=props,
                )
            )
    else:
        latest = await pool.fetchval(
            "SELECT MAX(snapshot_month) FROM orange.site_commercial WHERE revision=$1", revision
        )
        selected_month = (
            latest if month in (None, "", "latest") else date.fromisoformat(month + "-01")
        )
        column = COMMERCIAL_FAMILY_COLUMNS[family]
        rows = await pool.fetch(
            f"""SELECT c.site_code, c.snapshot_month, s.longitude, s.latitude,
                       c.{column} ->> $3::text AS value
                FROM orange.site_commercial c
                JOIN orange.site_snapshot s
                  ON s.revision=c.revision
                 AND s.site_code=c.site_code
                 AND s.snapshot_month=c.snapshot_month
                WHERE c.revision=$1 AND c.snapshot_month=$2::date
                  AND s.latitude BETWEEN 30 AND 38 AND s.longitude BETWEEN 7 AND 12
                ORDER BY c.site_code""",
            revision,
            selected_month,
            product,
        )
        selected_period = selected_month.isoformat() if selected_month else "no-data"
        for row in rows:
            value = parse_metric_number(row["value"])
            props = NetworkPerformanceProperties(
                object_id=row["site_code"],
                technology="SITE",
                metric_id=product_metric,
                value=value,
                unit="valeur",
                period=selected_period,
                quality="source_site_value" if value is not None else "no_data",
                aggregation_method="source_site_value",
                parent_site_id=row["site_code"],
                position_type="physical_site",
                commercial_family=family,
                commercial_product=product,
            )
            features.append(
                NetworkPerformanceFeature(
                    id=row["site_code"],
                    geometry=NetworkPerformanceGeometry(
                        coordinates=[float(row["longitude"]), float(row["latitude"])]
                    ),
                    properties=props,
                )
            )
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["ETag"] = _performance_etag(
        revision, "SITE", product_metric, selected_period, "sites"
    )
    return NetworkPerformanceCollection(
        features=features,
        dataset_revision=revision,
        is_synthetic=is_synthetic,
        technology="SITE",
        metric_id=product_metric,
        period=selected_period,
        resolution="sites",
        unit="valeur",
        aggregation_method="source_site_value",
        feature_count=len(features),
    )


# ─── Forecast lab proxy (5G RAN, served by forecast-api) ─────────────────────
# Thin server-side pass-through: the browser never talks to forecast-api
# directly. A backend without built artifacts surfaces as 503 with the reason;
# numbers are never fabricated here.


async def _forecast_fetch(
    request: Request, path: str, params: dict[str, object], timeout_seconds: int = 10
) -> dict[str, Any]:
    base_url = request.app.state.settings.forecast_service_url
    try:
        payload = await asyncio.to_thread(fetch_json, base_url, path, params, timeout_seconds)
    except ForecastUnavailable as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    if not isinstance(payload, dict):
        raise HTTPException(status_code=502, detail="forecast service returned invalid JSON")
    return payload


@app.get("/api/v1/forecast/sites")
async def forecast_sites(request: Request) -> dict[str, Any]:
    """Proxy forecast lab site inventory (positions, regimes, placeholders)."""
    return await _forecast_fetch(request, "/api/sites", {})


@app.get("/api/v1/forecast/history")
async def forecast_history(
    request: Request,
    site: str = Query(default=""),
    hours: int = Query(default=168),
    kpi: str = Query(default="traffic"),
    cell: str | None = Query(default=None),
) -> dict[str, Any]:
    """Proxy per-cell KPI history (hours 1..1488, kpi id, cell grain).

    site = all cells of a parent site; cell = one cell id (either required).
    """
    try:
        hours = validate_hours(hours)
        kpi = validate_kpi(kpi)
    except ForecastUnavailable as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    params: dict[str, object] = {"hours": hours, "kpi": kpi}
    if site:
        params["site"] = site
    if cell:
        params["cell"] = cell
    if not site and not cell:
        raise HTTPException(status_code=400, detail="query parameter 'site' or 'cell' is required")
    return await _forecast_fetch(request, "/api/history", params, FORECAST_COMPUTE_TIMEOUT_SECONDS)


@app.get("/api/v1/forecast/forecast")
async def forecast_forecast(
    request: Request,
    site: str | None = Query(default=None),
    steps: int = Query(default=5),
    cap: str = Query(default="max"),
    kpi: str = Query(default="traffic"),
    cell: str | None = Query(default=None),
) -> dict[str, Any]:
    """Proxy rollout forecast (steps 1..5, cap max|p99|p95|p90, kpi id).

    Cell grain: site = all cells of a parent site, cell = one cell id.
    kpi=traffic keeps the LSTM + capacity proxy; other KPIs use their
    BEH-LSTM heads with seasonal-naive fallback on old builds.
    """
    try:
        steps, cap = validate_forecast_params(steps, cap)
        kpi = validate_kpi(kpi)
    except ForecastUnavailable as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    params: dict[str, object] = {"steps": steps, "cap": cap, "kpi": kpi}
    if site:
        params["site"] = site
    if cell:
        params["cell"] = cell
    return await _forecast_fetch(request, "/api/forecast", params, FORECAST_COMPUTE_TIMEOUT_SECONDS)


@app.get("/api/v1/forecast/severity")
async def forecast_severity(
    request: Request,
    site: str | None = Query(default=None),
    cell: str | None = Query(default=None),
) -> dict[str, Any]:
    """Proxy deterministic severity: per-cell tiers + site rollup.

    No scope = full fleet (slow first call, cached). site = one parent
    site's cells; cell = one cell.
    """
    params: dict[str, object] = {}
    if site:
        params["site"] = site
    if cell:
        params["cell"] = cell
    return await _forecast_fetch(request, "/api/severity", params, FORECAST_COMPUTE_TIMEOUT_SECONDS)


@app.get("/api/v1/forecast/kpis")
async def forecast_kpis(request: Request) -> dict[str, Any]:
    """Proxy KPI registry + per-KPI stats + active severity tiers."""
    return await _forecast_fetch(request, "/api/kpis", {})


@app.get("/api/v1/forecast/metrics")
async def forecast_metrics(request: Request) -> dict[str, Any]:
    """Proxy model health (MAE/WAPE/R² per horizon)."""
    return await _forecast_fetch(request, "/api/metrics", {})
