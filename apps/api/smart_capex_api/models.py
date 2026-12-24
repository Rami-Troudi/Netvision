from typing import Any, Literal

from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded", "unhealthy"]
    services: dict[str, str]


class BuildingEvidenceMetadata(BaseModel):
    status: Literal["available", "deferred", "unavailable"]
    dataset_id: str
    source_provider: str
    source_dataset: str = "Overture Buildings"
    source_release: str
    dataset_revision: str | None
    tile_schema_version: str
    cache_identity: str | None
    artifact_checksum_sha256: str | None = None
    feature_count: int
    # Height evidence is deliberately separate from footprint count.  A
    # footprint with no observed height must never advertise height/3D support.
    height_known_count: int = 0
    height_coverage_ratio: float | None = None
    height_coverage_area_km2: float | None = None
    min_zoom: int
    max_zoom: int
    tile_url: str
    provenance: str
    limitations: list[str]
    evidence_role: Literal["contextual"] = "contextual"
    deployment_eligible: bool = False
    deferred_reason: str | None = None


class RoadTileLod(BaseModel):
    id: str
    min_zoom: int
    max_zoom: int
    tile_url: str
    road_classes: list[str]
    source_layer: str


class RoadEvidenceMetadata(BaseModel):
    status: Literal["available", "deferred", "unavailable"]
    dataset_id: str
    source_provider: str
    source_dataset: str = "Overture Transportation, segments routiers"
    source_release: str
    dataset_revision: str | None
    tile_schema_version: str
    cache_identity: str | None
    feature_count: int
    min_zoom: int
    max_zoom: int
    tile_url: str
    lods: list[RoadTileLod] = Field(default_factory=list)
    provenance: str
    limitations: list[str]
    evidence_role: Literal["contextual"] = "contextual"
    deployment_eligible: bool = False
    deferred_reason: str | None = None


class PopulationDotMetadata(BaseModel):
    status: Literal["available", "deferred", "unavailable"]
    dataset_id: str = "stage4.ghsl.population-dots"
    source_dataset: str = "JRC GHS-POP R2023A epoch 2025"
    source_revision: str | None = None
    dataset_revision: str | None = None
    cache_identity: str | None = None
    tile_schema_version: str = "v1"
    tile_url: str
    min_zoom: int = 6
    max_zoom: int = 22
    base_unit: Literal[100] = 100
    supported_units: list[int] = Field(default_factory=lambda: list(range(100, 10_001, 100)))
    source_population: float | None = None
    base_dot_count: int = 0
    residual_population: float | None = None
    method_version: str = "ghs-pop-systematic-v1"
    # The hexagons are missing while the dots are being loaded.
    h3_tile_url: str | None = None
    h3_resolution: int | None = None
    h3_cell_count: int = 0
    h3_population_mass: float | None = None
    h3_method_version: str | None = None
    deferred_reason: str | None = None


class AdminUnitSummary(BaseModel):
    code: str
    name_fr: str
    name_ar: str | None
    admin_level: Literal["governorate", "delegation", "imada"]
    parent_code: str | None
    geometry_status: Literal["provisional_derived"]
    bbox: list[float]
    reconciliation_status: Literal["provisional_derived", "provisional_reconciled"] = (
        "provisional_derived"
    )
    admin_revision: str
    geometry_provider: str | None = None
    geometry_authority: str


class AdminSearchResponse(BaseModel):
    query: str
    results: list[AdminUnitSummary]


class AdminFocusResponse(BaseModel):
    territory: AdminUnitSummary
    geometry: dict[str, Any]
    context_geometry: dict[str, Any]
    authority_category: Literal["provisional_derived"]


class CoordinateSearchResponse(BaseModel):
    longitude: float
    latitude: float
    results: list[AdminUnitSummary]


# Census (INS, RGPH 2024)
# These models represent official INS census evidence served by the API.
# Legend breaks are computed from actual imported values at ingestion time.
# The acquisition_status field truthfully reflects whether source data
# has been acquired and ingested; it is never set to 'acquired' until
# real source files have been parsed and loaded.


class InsLegendBreak(BaseModel):
    min: float
    max: float
    label: str
    color: str


class InsIndicatorSummary(BaseModel):
    id: str
    label: str
    theme: str
    unit: str
    source_admin_level: Literal["governorate", "delegation", "imada"]
    reference_year: int
    authority_category: Literal["official_tunisia"]
    description: str
    acquisition_status: Literal[
        "pending", "acquired", "deferred_source_format", "deferred_access", "deferred_download"
    ]
    # Legend breaks are computed from actual values at import time.
    # Empty list when data has not yet been acquired.
    legend_breaks: list[InsLegendBreak]


class InsIndicatorListResponse(BaseModel):
    indicators: list[InsIndicatorSummary]


class InsMatchStats(BaseModel):
    total_source_rows: int
    matched_rows: int
    ambiguous_rows: int = 0
    unmatched_rows: int
    match_rate_pct: float


class InsValuesResponse(BaseModel):
    indicator: InsIndicatorSummary
    source_admin_level: Literal["governorate", "delegation", "imada"]
    unit: str
    reference_year: int
    # Values by area code (e.g. "TN1151").
    # Only matched units are present.
    values: dict[str, float]
    match_stats: InsMatchStats
    legend_breaks: list[InsLegendBreak]


# Image layers


class RasterRenderMetadata(BaseModel):
    rescale: list[float] | None = None
    legend_range: list[float] | None = None
    colormap_name: str | None = None
    colormap: dict[str, Any] | list[Any] | None = None
    nodata: float | None = None
    resampling: Literal["nearest", "bilinear", "average"] = "bilinear"


class RasterPhysicalStats(BaseModel):
    min: float | None = None
    max: float | None = None
    p95: float | None = None
    p99: float | None = None
    sampled_p95: float | None = None
    sampled_p99: float | None = None
    valid_classes: list[int] | None = None


class RasterEvidenceSummary(BaseModel):
    overlay_id: str
    representation_id: str | None = None
    artifact_id: str
    dataset_id: str
    name: str
    group: str
    status: Literal["available", "deferred", "unavailable"]
    published: bool
    authority_category: str
    version_epoch: str
    resolution: str
    crs: str | None = None
    bounds: list[float] | None = None
    statistics: RasterPhysicalStats | None = None
    render_metadata: RasterRenderMetadata
    native_zoom_range: list[int] | None = None
    prepared_zoom_range: list[int] | None = None
    display_zoom_range: list[int] | None = None
    cache_identity: str | None = None
    deferred_reason: str | None = None


class RasterEvidenceListResponse(BaseModel):
    rasters: list[RasterEvidenceSummary]
