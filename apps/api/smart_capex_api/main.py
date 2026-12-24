import hashlib
import json
import logging
from contextlib import asynccontextmanager
from typing import Any

import asyncpg
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from redis.asyncio import Redis

from .admin_search import rank_admin_rows
from .config import get_settings
from .errors import ServiceFailure
from .import_routes import router as import_router
from .infrastructure import database_pool, shared_pool
from .materialize import MaterializationCoordinator
from .models import (
    AdminFocusResponse,
    AdminSearchResponse,
    AdminUnitSummary,
    BuildingEvidenceMetadata,
    CoordinateSearchResponse,
    HealthResponse,
    InsIndicatorListResponse,
    InsIndicatorSummary,
    InsLegendBreak,
    InsMatchStats,
    InsValuesResponse,
    PopulationDotMetadata,
    RasterEvidenceListResponse,
    RasterEvidenceSummary,
    RasterPhysicalStats,
    RasterRenderMetadata,
    RoadEvidenceMetadata,
    RoadTileLod,
)
from .observability import configure_observability
from .v3_routes import DATABASE_LOST, is_database_lost
from .v3_routes import router as v3_router

logger = logging.getLogger(__name__)


def _versioned_tile_template(path: str, revision_token: str | None) -> str:
    """Return a revision-addressed tile template suitable for immutable HTTP caching."""
    return f"{path}?rev={revision_token}" if revision_token else path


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


app = FastAPI(title="NetVision API", version="0.2.0", lifespan=lifespan)
# Registered route by route so app.routes keeps plain APIRoute entries.
app.router.routes.extend(v3_router.routes)
app.router.routes.extend(import_router.routes)
configure_observability(app, "netvision-api")
settings = get_settings()
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.api_cors_origins),
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["Accept", "Content-Type"],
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


@app.get("/api/v1/evidence/roads", response_model=RoadEvidenceMetadata)
async def road_evidence_metadata(request: Request) -> RoadEvidenceMetadata:
    """Say whether the roads are loaded."""
    pool = await ensure_pool(request)
    row = None
    prov_text = (
        "Réseau routier national complet extrait directement d’OpenStreetMap "
        "(Geofabrik), structuré et généralisé avec LOD multi-échelles (z4-22)."
    )
    limitations_list = [
        (
            "Réseau routier sous licence Open Database License (ODbL) 1.0 "
            "© OpenStreetMap contributors."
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
            source_dataset="Overture Transportation, segments routiers",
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
    """One label per area."""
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


# Census figures (INS, RGPH 2024). An indicator that was not loaded has no values.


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

    # Not loaded: no values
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


# Image layers

RASTER_DEFINITIONS = [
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

    for r_def in RASTER_DEFINITIONS:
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


# Outline and mask of Tunisia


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


@app.get("/api/v1/evidence/tunisia-boundary")
async def get_tunisia_boundary(request: Request) -> dict[str, Any]:
    """The outline of Tunisia."""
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
