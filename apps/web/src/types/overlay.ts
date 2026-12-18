export type LoadState = "pending" | "ready" | "rendered" | "degraded" | "scale-blocked" | "failed" | "idle" | "loading" | "unavailable";
export type BasemapMode = "plan" | "satellite";
export type MapMode = BasemapMode | "territory";
export type LayerAvailability = "available" | "deferred" | "unavailable";
export type LayerVisibility = "hidden" | "requested" | "visible";
export type LayerRenderState = "idle" | "scale-blocked" | "loading" | "rendered" | "degraded" | "failed";

export const POPULATION_DOT_MIN_UNIT = 100;
export const POPULATION_DOT_MAX_UNIT = 10_000;
export const POPULATION_DOT_STEP = 100;
export type PopulationDotUnit = number;

export function normalizePopulationDotUnit(value: number): PopulationDotUnit {
  if (!Number.isFinite(value)) return 1_000;
  const stepped = Math.round(value / POPULATION_DOT_STEP) * POPULATION_DOT_STEP;
  return Math.min(POPULATION_DOT_MAX_UNIT, Math.max(POPULATION_DOT_MIN_UNIT, stepped));
}

export type RendererType = "deck-point" | "deck-mvt" | "maplibre-vector" | "maplibre-raster";
export type GeometryKind = "point" | "polygon" | "line" | "raster";

export type OverlayGroup =
  | "base"
  | "administration"
  | "demographics"
  | "settlement"
  | "environment"
  | "thematic_rasters"
  | "thematic_vectors"
  | "technical_points"
  | "infrastructure";

export interface OperationalSite {
  id: string;
  coordinates: [number, number];
  infrastructureType: string;
  technologyCode: number;
  operationalStatusCode: number;
  capacity?: number | null;
  utilizationPct?: number | null;
  investmentPriority?: number | null;
  datasetRevision: string;
}

export interface OperationalSiteDetails extends OperationalSite {
  name: string;
  projectReference?: string | null;
  elevationM?: number | null;
  updatedAt: string;
}

export interface InfrastructureTileMetadata {
  status: "available" | "deferred" | "unavailable";
  dataset_id: string;
  dataset_revision?: string | null;
  tile_schema_version: string;
  cache_identity?: string | null;
  feature_count: number;
  raw_zoom_range: [number, number];
  aggregate_zoom_range: [number, number];
  tile_url: string;
  raw_tile_url?: string | null;
  aggregate_tile_url?: string | null;
  supported_filters: string[];
  deferred_reason?: string | null;
}

export interface BuildingEvidenceMetadata {
  status: "available" | "deferred" | "unavailable";
  dataset_id: string;
  source_provider: string;
  source_dataset?: string;
  source_release: string;
  dataset_revision?: string | null;
  tile_schema_version: string;
  cache_identity?: string | null;
  artifact_checksum_sha256?: string | null;
  feature_count: number;
  min_zoom: number;
  max_zoom: number;
  tile_url: string;
  provenance: string;
  limitations: string[];
  evidence_role?: "contextual";
  deployment_eligible?: boolean;
  deferred_reason?: string | null;
}

export interface RoadEvidenceMetadata {
  status: "available" | "deferred" | "unavailable";
  dataset_id: string;
  source_provider: string;
  source_dataset?: string;
  source_release: string;
  dataset_revision?: string | null;
  tile_schema_version: string;
  cache_identity?: string | null;
  feature_count: number;
  min_zoom: number;
  max_zoom: number;
  tile_url: string;
  lods: Array<{
    id: string;
    min_zoom: number;
    max_zoom: number;
    tile_url: string;
    road_classes: string[];
    source_layer?: string;
  }>;
  provenance: string;
  limitations: string[];
  evidence_role?: "contextual";
  deployment_eligible?: boolean;
  deferred_reason?: string | null;
}

export interface PopulationDotMetadata {
  status: "available" | "deferred" | "unavailable";
  dataset_id: string;
  source_dataset: string;
  source_revision?: string | null;
  dataset_revision?: string | null;
  cache_identity?: string | null;
  tile_schema_version: string;
  tile_url: string;
  min_zoom: number;
  max_zoom: number;
  base_unit: 100;
  supported_units: number[];
  source_population?: number | null;
  base_dot_count: number;
  residual_population?: number | null;
  method_version: string;
  deferred_reason?: string | null;
}

export interface GpuFilterState {
  technologyRange: [number, number];
  statusRange: [number, number];
  utilizationRange: [number, number];
  capacityRange: [number, number];
  priorityRange: [number, number];
}

export type RenderingQualityProfile = "performance" | "balanced" | "quality";

export interface MapPerformanceSample {
  zoom: number;
  profile: RenderingQualityProfile;
  durationMs: number;
  frameTimeMs: number;
  fps: number;
  longTasks: number;
  visibleTileCount?: number;
  decodedFeatureCount?: number;
  webglContextLosses?: number;
  gpuRenderer?: string;
  activeBenchmarkFeatures?: number;
  activeBenchmarkLayer?: string;
}

export interface DeckDiagnosticsState {
  benchmarkSize: number;
  benchmarkFeatureCount: number;
  benchmarkLayerIds: string[];
  layerIds: string[];
}

/**
 * Smart CapEx Deterministic Layer Stack Ordering:
 * 1. raster-context  -> MapLibre raster (Satellite), before anchor-vectors
 * 2. raster-thematic -> MapLibre raster (COG / TiTiler), before anchor-vectors
 * 3. vector-polygon  -> MapLibre vector fill/line, before anchor-admin
 * 4. admin           -> MapLibre vector admin boundaries, before anchor-deck-points
 * 5. deck-point      -> Interleaved WebGL deck.gl ScatterplotLayer, before anchor-selection
 * 6. selection       -> MapLibre selection highlight outlines, above anchor-selection
 */
export type OrderGroup =
  | "raster-context"
  | "raster-thematic"
  | "vector-polygon"
  | "admin"
  | "deck-point"
  | "selection";

export type AuthorityCategory =
  | "official_tunisia"
  | "modelled_global"
  | "remote_sensing"
  | "ml_detected"
  | "open_aggregated"
  | "provisional_derived"
  | "synthetic";

export interface LegendItem {
  label: string;
  color: string;
  shape?: "circle" | "square" | "line" | "band";
  value?: number;
}

export interface LegendConfig {
  title: string;
  kind: "point" | "categorical" | "continuous";
  items?: LegendItem[];
  min?: number;
  max?: number;
  unit?: string;
  gradient?: string[];
}

export interface ProvenanceInfo {
  source: string;
  authority: AuthorityCategory | string;
  versionDate: string;
  status: "provisional_derived" | "synthetic" | "authoritative" | "official_tunisia" | "modelled_global" | "remote_sensing";
  notes?: string;
  acquisitionStatus?: "acquired" | "deferred_access" | "deferred_source_format" | "deferred_download" | "pending";
}

export type EvidenceMetadataState = "pending" | "ready" | "failed";

export interface RasterRenderConfig {
  rescale?: [number, number];
  legend_range?: [number, number];
  colormap_name?: string;
  colormap?:
    | Record<string, string | number[]>
    | Array<[[number, number], string | number[]]>;
  nodata?: number;
  resampling?: "nearest" | "bilinear" | "average";
}


export interface OverlayLayerBinding {
  layerId: string;
  opacityProperty?: "fill-opacity" | "line-opacity" | "raster-opacity";
  baseOpacity?: number;
}

export interface OverlayDefinition {
  id: string;
  name: string;
  group: OverlayGroup;
  renderer: RendererType;
  geometryKind: GeometryKind;
  minZoom?: number;
  maxZoom?: number;
  orderGroup: OrderGroup;
  defaultVisible: boolean;
  defaultOpacity: number;
  inspectable: boolean;
  provenance: ProvenanceInfo;
  legend?: LegendConfig;
  bindings?: OverlayLayerBinding[];
  rasterRender?: RasterRenderConfig;
  deferredReason?: string;
}

export interface OverlayState {
  visible: boolean;
  opacity: number;
  loadState: LoadState;
  error?: string;
}

export interface DatasetRevision {
  datasetId: string;
  artifactId: string;
  version: string;
  cacheIdentity?: string | null;
}

export interface LayerRuntimeState {
  availability: LayerAvailability;
  visibility: LayerVisibility;
  renderState: LayerRenderState;
  lastError?: string;
  lastSuccessfulTileAt?: string;
  nativeZoomRange?: [number, number];
  preparedZoomRange?: [number, number];
  displayZoomRange?: [number, number];
  datasetRevision?: DatasetRevision;
}

export interface TileTelemetry {
  overlayId: string;
  zoomBand: string;
  status: number;
  durationMs: number;
  cache: "hit" | "miss" | "unknown";
}

export interface MapInteractionTelemetry {
  interaction: "pan" | "zoom" | "layer-toggle" | "indicator-change" | "basemap-change";
  zoomBand: string;
  durationMs?: number;
  overlayId?: string;
  outcome: "started" | "rendered" | "blocked" | "failed";
}

export interface InspectedFeature {
  id: string;
  title: string;
  featureType: string;
  dataset: string;
  source: string;
  versionDate: string;
  authority: string;
  geometryStatus: "provisional_derived" | "synthetic" | "authoritative" | "modelled" | "indicative";
  properties: Record<string, string | number | boolean | null | undefined>;
  coordinates?: [number, number];
  parentCode?: string | null;
  children?: { code: string; name: string; level: string }[];
}

// ─── INS RGPH 2024 Frontend Types ─────────────────────────────────────────────

export interface InsLegendBreak {
  min: number;
  max: number;
  label: string;
  color: string;
}

export interface InsIndicator {
  id: string;
  label: string;
  theme: string;
  unit: string;
  source_admin_level: "governorate" | "delegation" | "imada";
  reference_year: number;
  authority_category: "official_tunisia";
  description: string;
  acquisition_status: "pending" | "acquired" | "deferred_source_format" | "deferred_access" | "deferred_download";
  legend_breaks: InsLegendBreak[];
}

export interface InsMatchStats {
  total_source_rows: number;
  matched_rows: number;
  ambiguous_rows?: number;
  unmatched_rows: number;
  match_rate_pct: number;
}

export interface InsValuesData {
  indicator: InsIndicator;
  source_admin_level: "governorate" | "delegation" | "imada";
  unit: string;
  reference_year: number;
  values: Record<string, number>;
  match_stats: InsMatchStats;
  legend_breaks: InsLegendBreak[];
}


export interface RasterEvidenceSummary {
  overlay_id: string;
  artifact_id: string;
  dataset_id: string;
  name: string;
  group: string;
  status: "available" | "deferred" | "unavailable";
  published: boolean;
  authority_category: string;
  version_epoch: string;
  resolution: string;
  crs?: string | null;
  bounds?: [number, number, number, number] | null;
  statistics?: {
    min?: number;
    max?: number;
    p95?: number;
    p99?: number;
    valid_classes?: number[];
  } | null;
  render_metadata: RasterRenderConfig;
  native_zoom_range?: [number, number] | null;
  prepared_zoom_range?: [number, number] | null;
  display_zoom_range?: [number, number] | null;
  cache_identity?: string | null;
  deferred_reason?: string | null;
}
