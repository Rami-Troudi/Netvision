from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class Artifact(BaseModel):
    id: str
    artifact_type: Literal["vector-table", "cog"]
    uri: str
    checksum_sha256: str | None
    crs: str
    metadata: dict[str, Any]
    created_at: datetime


class DatasetVersion(BaseModel):
    id: str
    version: str
    reference_date: str | None
    transformation_history: list[str | dict[str, Any]] = Field(default_factory=list)
    artifacts: list[Artifact]


class Dataset(BaseModel):
    id: str
    title: str
    source: str
    provenance: str
    license: str
    created_at: datetime
    versions: list[DatasetVersion]


class CatalogResponse(BaseModel):
    datasets: list[Dataset]
    cache: Literal["hit", "miss", "bypass"]


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded", "unhealthy"]
    services: dict[str, str]


class TelemetryEvent(BaseModel):
    name: str
    timestamp: datetime
    build: str
    attributes: dict[str, str | int | float | bool | None]


class TelemetryBatch(BaseModel):
    events: list[TelemetryEvent]


class RuntimeDiagnostics(BaseModel):
    status: Literal["ok", "degraded"]
    build: str
    services: dict[str, str]
    datasets: dict[str, str]
    prepared_cache: dict[str, int | str]
    recent_event_count: int


class InfrastructureTileMetadata(BaseModel):
    status: Literal["available", "deferred", "unavailable"]
    dataset_id: str
    dataset_revision: str | None
    tile_schema_version: str
    cache_identity: str | None
    feature_count: int
    raw_zoom_range: list[int]
    aggregate_zoom_range: list[int]
    tile_url: str
    raw_tile_url: str | None = None
    aggregate_tile_url: str | None = None
    supported_filters: list[str]
    deferred_reason: str | None = None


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


class BuildingEvidenceCollection(BaseModel):
    sources: list[BuildingEvidenceMetadata]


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
    source_dataset: str = "Overture Transportation — segments routiers"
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
    # Analytical renderings use a server-published canonical H3 table.  They
    # are optional while the governed dot publication is being rebuilt.
    h3_tile_url: str | None = None
    h3_resolution: int | None = None
    h3_cell_count: int = 0
    h3_population_mass: float | None = None
    h3_method_version: str | None = None
    deferred_reason: str | None = None


class OperationalSiteDetails(BaseModel):
    id: str
    name: str
    infrastructure_type: str
    technology_code: int
    operational_status_code: int
    capacity: float | None
    utilization_pct: float | None
    investment_priority: int | None
    project_reference: str | None
    elevation_m: float | None
    dataset_revision: str
    updated_at: datetime
    longitude: float
    latitude: float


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


class AdminUnitDetail(AdminUnitSummary):
    parent: AdminUnitSummary | None
    ancestors: list[AdminUnitSummary] = Field(default_factory=list)
    children: list[AdminUnitSummary]
    provenance: dict[str, Any]


class AdminFocusResponse(BaseModel):
    territory: AdminUnitSummary
    geometry: dict[str, Any]
    context_geometry: dict[str, Any]
    authority_category: Literal["provisional_derived"]


class TerritorialMetric(BaseModel):
    id: str
    theme: str
    label: str
    value: float | None
    unit: str | None
    value_status: Literal["available", "partial", "stale", "unavailable"]
    territorial_scope: Literal[
        "exact", "parent_context", "derived_aggregation", "derived_spatial", "unavailable"
    ]
    source_admin_level: Literal["governorate", "delegation", "imada"] | None = None
    source_admin_code: str | None = None
    source_admin_name: str | None = None
    authority_category: str
    dataset: str
    reference_date: str | None = None
    dataset_revision: str | None = None
    admin_revision: str | None = None
    limitation: str | None = None
    aggregation_method: (
        Literal["sum", "weighted_mean", "ratio_recompute", "source_only", "not_aggregatable"] | None
    ) = None
    aggregation_count: int | None = None
    expected_source_units: int | None = None
    contributing_source_units: int | None = None
    missing_source_units: int | None = None
    coverage_ratio: float | None = None
    dimensions: dict[str, float] | None = None
    derivation_version: str | None = None
    provenance_details: dict[str, Any] | None = None
    map_overlay_id: str | None = None
    map_indicator_id: str | None = None


class TerritorialTheme(BaseModel):
    id: str
    label: str
    status: Literal["available", "partial", "unavailable"]
    metrics: list[TerritorialMetric]


class TerritorialSummaryResponse(BaseModel):
    territory: AdminUnitSummary
    themes: list[TerritorialTheme]


class Stage7Metric(BaseModel):
    metric_id: str
    admin_code: str
    admin_level: Literal["governorate", "delegation", "imada"]
    label: str
    theme: str
    value: float | None
    unit: str | None
    value_status: Literal["available", "partial", "unavailable"]
    authority_category: str
    dataset: str
    reference_date: str | None = None
    dataset_revision: str | None = None
    admin_revision: str | None = None
    coverage_ratio: float | None = None
    limitation: str | None = None
    derivation_version: str | None = None
    provenance_details: dict[str, Any] | None = None


class Stage7MetricResponse(BaseModel):
    admin_code: str
    metrics: list[Stage7Metric]


class Stage7MetricCollectionResponse(BaseModel):
    metric_id: str
    label: str
    theme: str
    admin_level: str | None
    unit: str | None
    dataset: str
    derivation_version: str | None
    values: list[Stage7Metric]
    legend_breaks: list[float] = Field(default_factory=list)


class Stage7MetricLevelStats(BaseModel):
    admin_level: Literal["governorate", "delegation", "imada"]
    expected_units: int
    published_units: int
    non_null_units: int
    available_units: int
    partial_units: int
    unavailable_units: int
    status: Literal["available", "partial", "unavailable"]
    coverage_ratio_min: float | None = None
    coverage_ratio_max: float | None = None
    coverage_ratio_mean: float | None = None


class Stage7MetricCatalogEntry(BaseModel):
    metric_id: str
    label: str
    theme: str
    unit: str | None
    dataset: str
    derivation_version: str | None
    available_admin_levels: list[Literal["governorate", "delegation", "imada"]]
    admin_levels: list[Stage7MetricLevelStats]


class Stage7MetricCatalogResponse(BaseModel):
    metrics: list[Stage7MetricCatalogEntry]


class CoordinateSearchResponse(BaseModel):
    longitude: float
    latitude: float
    results: list[AdminUnitSummary]


# ─── INS RGPH 2024 Evidence Models ───────────────────────────────────────────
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
    # Values keyed by Stage 2 admin code (e.g. "TN1151").
    # Only matched units are present.
    values: dict[str, float]
    match_stats: InsMatchStats
    legend_breaks: list[InsLegendBreak]


# ─── Raster Evidence Availability Models ──────────────────────────────────────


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


class NetworkSiteFeatureProperties(BaseModel):
    model_config = ConfigDict(extra="forbid")
    site_id: str
    site_name: str
    # Coverage is synthetic-only until an authoritative RF publication exists.
    coverage_range_m: float | None = None
    urban_class: str
    is_mock: bool = True
    technology_profile: str = "2G/3G/4G"
    technology_group: str | None = None
    technology_flags: dict[str, bool | None] = Field(default_factory=dict)
    band_counts: dict[str, float | None] = Field(default_factory=dict)
    transmission_type: str | None = None
    transmission_capacity_mbps: float | None = None
    infrastructure_attributes: dict[str, Any] = Field(default_factory=dict)
    completeness_pct: float | None = None
    source_status: str | None = None
    normalized_status: str = "unknown"
    status: str | None = None
    snapshot_month: str | None = None
    source_type: str = "SYNTHETIC"
    is_synthetic: bool = True
    dataset_revision: str | None = None
    generator_revision: str | None = None
    range_model_revision: str | None = None


class NetworkSiteGeometry(BaseModel):
    type: Literal["Point"] = "Point"
    coordinates: list[float]


class NetworkSiteFeature(BaseModel):
    type: Literal["Feature"] = "Feature"
    id: str
    geometry: NetworkSiteGeometry
    properties: NetworkSiteFeatureProperties


class NetworkFilterOptions(BaseModel):
    status_values: list[str] = Field(default_factory=list)
    transmission_types: list[str] = Field(default_factory=list)
    manufacturers: list[str] = Field(default_factory=list)
    site_topologies: list[str] = Field(default_factory=list)
    site_types_gc: list[str] = Field(default_factory=list)
    sharing_values: list[str] = Field(default_factory=list)
    cohabitation_values: list[str] = Field(default_factory=list)


class NetworkSiteCollection(BaseModel):
    type: Literal["FeatureCollection"] = "FeatureCollection"
    features: list[NetworkSiteFeature]
    dataset_revision: str | None = None
    coverage_artifact_id: str | None = None
    snapshot_month: str | None = None
    available_snapshot_months: list[str] = Field(default_factory=list)
    filter_options: NetworkFilterOptions = Field(default_factory=NetworkFilterOptions)


class NetworkSiteContext(BaseModel):
    model_config = ConfigDict(extra="forbid")
    site_id: str
    site_name: str
    longitude: float
    latitude: float
    # Present only for synthetic Stage 5 fixtures with governed coverage evidence.
    coverage_range_m: float | None = None
    urban_class: str
    is_mock: bool = True
    technology_profile: str = "2G/3G/4G"
    technology_flags: dict[str, bool | None] = Field(default_factory=dict)
    band_counts: dict[str, float | None] = Field(default_factory=dict)
    transmission_type: str | None = None
    transmission_capacity_mbps: float | None = None
    infrastructure_attributes: dict[str, Any] = Field(default_factory=dict)
    completeness_pct: float | None = None
    source_status: str | None = None
    normalized_status: str = "unknown"
    population_in_mock_footprint: float | None = None
    mock_footprint_area_km2: float | None = None
    population_density_per_km2: float | None = None
    built_up_area_km2: float | None = None
    built_up_share: float | None = None
    road_length_km: float | None = None
    governorate_code: str | None = None
    governorate_name: str | None = None
    delegation_code: str | None = None
    delegation_name: str | None = None
    context_revision: str
    built_up_deferral_reason: str | None = (
        "Zonal extraction deferred: GHS-BUILT-S raster quantization requires "
        "calibrated scale factor"
    )
    status: str | None = None
    snapshot_month: str | None = None
    frequency_layers: dict[str, Any] | None = None
    configuration: dict[str, Any] | None = None
    transmission: dict[str, Any] | None = None
    infrastructure: dict[str, Any] | None = None
    quality: dict[str, Any] | None = None
    provenance: str | None = None


class NetworkMetricDefinition(BaseModel):
    metric_id: str
    technology: str
    family: str
    label: str
    unit: str
    unit_status: str
    description: str
    native_grain: str
    cell_temporal_aggregation: str
    cell_to_site_aggregation: str
    directionality: str
    source_family: str
    provisional_status: str
    map_support: bool
    trend_support: bool
    available: bool = False


class NetworkPerformanceMetadata(BaseModel):
    dataset_revision: str
    is_synthetic: bool = False
    technologies: list[str] = Field(default_factory=list)
    metrics: list[NetworkMetricDefinition] = Field(default_factory=list)
    periods: list[str] = Field(default_factory=list)
    latest_period: str | None = None
    position_note: str = "Cell positions schematic — antenna orientation unavailable"
    commercial_families: dict[str, list[str]] = Field(default_factory=dict)


class NetworkPerformanceProperties(BaseModel):
    object_id: str
    technology: str
    metric_id: str
    value: float | None = None
    unit: str
    period: str
    quality: str
    aggregation_method: str
    observation_count: int = 0
    cell_count_contributing: int = 0
    cell_key: str | None = None
    cell_id: str | None = None
    cell_name: str | None = None
    node_name: str | None = None
    parent_site_id: str | None = None
    mapping_status: str | None = None
    position_type: str = "physical_site"
    position_note: str | None = None
    p95: float | None = None
    maximum: float | None = None
    numerator: float | None = None
    denominator: float | None = None
    source_family: str | None = None
    commercial_family: str | None = None
    commercial_product: str | None = None


class NetworkPerformanceGeometry(BaseModel):
    type: Literal["Point"] = "Point"
    coordinates: list[float]


class NetworkPerformanceFeature(BaseModel):
    type: Literal["Feature"] = "Feature"
    id: str
    geometry: NetworkPerformanceGeometry
    properties: NetworkPerformanceProperties


class NetworkPerformanceCollection(BaseModel):
    type: Literal["FeatureCollection"] = "FeatureCollection"
    features: list[NetworkPerformanceFeature] = Field(default_factory=list)
    dataset_revision: str
    is_synthetic: bool = False
    technology: str
    metric_id: str
    period: str
    resolution: Literal["sites", "cells"]
    unit: str
    aggregation_method: str
    position_note: str = "Cell positions schematic — antenna orientation unavailable"
    feature_count: int = 0


class NetworkPerformanceHistoryPoint(BaseModel):
    period: str
    value: float | None = None
    quality: str
    aggregation_method: str
    cell_count_contributing: int = 0


class NetworkPerformanceDetail(BaseModel):
    object_id: str
    resolution: Literal["sites", "cells"]
    technology: str
    metric_id: str
    unit: str
    period: str
    value: float | None = None
    quality: str
    aggregation_method: str
    cell_count_contributing: int = 0
    parent_site_id: str | None = None
    cell_id: str | None = None
    cell_name: str | None = None
    node_name: str | None = None
    mapping_status: str | None = None
    position_note: str | None = None
    history: list[NetworkPerformanceHistoryPoint] = Field(default_factory=list)
    contributions: list[NetworkPerformanceProperties] = Field(default_factory=list)


class NetworkCommercialMetadata(BaseModel):
    dataset_revision: str
    is_synthetic: bool = False
    families: dict[str, list[str]] = Field(default_factory=dict)
    months: list[str] = Field(default_factory=list)
