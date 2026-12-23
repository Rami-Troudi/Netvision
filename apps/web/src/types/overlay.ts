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
