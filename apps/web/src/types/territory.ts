import type { AdminLevel, AdminUnit } from "./admin";

export type TerritorialScope = "exact" | "parent_context" | "derived_aggregation" | "derived_spatial" | "unavailable";

export interface AdminFocusData {
  territory: AdminUnit;
  geometry: GeoJSON.Geometry;
  context_geometry: GeoJSON.Geometry;
  authority_category: "provisional_derived";
}

export interface TerritorialMetric {
  id: string;
  theme: string;
  label: string;
  value: number | null;
  unit: string | null;
  value_status: "available" | "partial" | "stale" | "unavailable";
  territorial_scope: TerritorialScope;
  source_admin_level: AdminLevel | null;
  source_admin_code: string | null;
  source_admin_name: string | null;
  authority_category: string;
  dataset: string;
  reference_date: string | null;
  dataset_revision: string | null;
  limitation: string | null;
  aggregation_method: "sum" | "weighted_mean" | "ratio_recompute" | "source_only" | "not_aggregatable" | null;
  aggregation_count: number | null;
  expected_source_units?: number | null;
  contributing_source_units?: number | null;
  missing_source_units?: number | null;
  coverage_ratio?: number | null;
  dimensions?: Record<string, number> | null;
  derivation_version?: string | null;
  provenance_details?: Record<string, unknown> | null;
  map_overlay_id: string | null;
  map_indicator_id: string | null;
}

export interface TerritorialTheme {
  id: string;
  label: string;
  status: "available" | "partial" | "unavailable";
  metrics: TerritorialMetric[];
}

export interface TerritorialSummary {
  territory: AdminUnit;
  themes: TerritorialTheme[];
}
