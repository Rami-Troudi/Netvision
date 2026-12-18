export type CoverageMode = "network" | "sites";
export const NETWORK_TECHNOLOGIES = ["2G", "3G", "4G", "4G TDD", "5G"] as const;
export const NETWORK_RADIO_BANDS = [
  "g900", "g1800", "u900", "u2100", "l800", "l1800", "l2100", "ltetdd", "nr700", "nr1800", "nr3500",
] as const;

export const NETWORK_RADIO_BAND_LABELS: Record<(typeof NETWORK_RADIO_BANDS)[number], string> = {
  g900: "G900",
  g1800: "G1800",
  u900: "U900",
  u2100: "U2100",
  l800: "L800",
  l1800: "L1800",
  l2100: "L2100",
  ltetdd: "LTE TDD",
  nr700: "NR700",
  nr1800: "NR1800",
  nr3500: "NR3500",
};

export type NetworkTheme =
  | "none"
  | "technology"
  | "status"
  | "transmission_type"
  | "transmission_capacity"
  | "vendor"
  | "completeness"
  | "band";

export type NetworkBooleanFilter = "all" | "yes" | "no";

export interface NetworkFilterState {
  technologies: string[];
  excludedTechnologies: string[];
  bandPresence: string[];
  status: string;
  transmissionType: string;
  transmissionMinMbps: string;
  transmissionMaxMbps: string;
  manufacturer: string;
  has5gRru: NetworkBooleanFilter;
  hasAau: NetworkBooleanFilter;
  siteTopology: string;
  siteTypeGc: string;
  sharing: string;
  cohabitation: string;
  completenessMin: string;
  completenessMax: string;
  theme: NetworkTheme;
  themeBand: string;
}

export interface NetworkInfrastructureAttributes {
  fabricant_ran?: string | null;
  has_5g_rru?: boolean | null;
  has_aau?: boolean | null;
  type_site_topo?: string | null;
  type_gc?: string | null;
  sharing?: string | null;
  cohabitation?: string | null;
  [key: string]: unknown;
}

export interface NetworkSiteFeatureProperties {
  site_id: string;
  site_name: string;
  coverage_range_m?: number;
  urban_class: string;
  is_mock: boolean;
  technology_profile: string;
  technology_group?: string | null;
  technology_flags?: Record<string, boolean | null>;
  band_counts?: Record<string, number | null>;
  transmission_type?: string | null;
  transmission_capacity_mbps?: number | null;
  infrastructure_attributes?: NetworkInfrastructureAttributes;
  completeness_pct?: number | null;
  source_status?: string | null;
  normalized_status?: string;
  status?: string | null;
  snapshot_month?: string | null;
  source_type?: string;
  is_synthetic?: boolean;
}

export interface NetworkSiteFeature {
  type: "Feature";
  id: string;
  geometry: {
    type: "Point";
    coordinates: [number, number];
  };
  properties: NetworkSiteFeatureProperties;
}

export interface NetworkFilterOptions {
  status_values: string[];
  transmission_types: string[];
  manufacturers: string[];
  site_topologies: string[];
  site_types_gc: string[];
  sharing_values: string[];
  cohabitation_values: string[];
}

export interface NetworkSiteCollection {
  type: "FeatureCollection";
  features: NetworkSiteFeature[];
  coverage_artifact_id?: string | null;
  dataset_revision?: string | null;
  snapshot_month?: string | null;
  available_snapshot_months?: string[];
  filter_options?: NetworkFilterOptions;
}

export interface NetworkSiteContext {
  site_id: string;
  site_name: string;
  longitude: number;
  latitude: number;
  coverage_range_m?: number;
  urban_class: string;
  is_mock: boolean;
  technology_profile: string;
  technology_flags?: Record<string, boolean | null>;
  band_counts?: Record<string, number | null>;
  transmission_type?: string | null;
  transmission_capacity_mbps?: number | null;
  infrastructure_attributes?: NetworkInfrastructureAttributes;
  completeness_pct?: number | null;
  source_status?: string | null;
  normalized_status?: string;
  population_in_mock_footprint: number | null;
  mock_footprint_area_km2: number | null;
  population_density_per_km2: number | null;
  built_up_area_km2: number | null;
  built_up_share: number | null;
  road_length_km: number | null;
  governorate_code: string | null;
  governorate_name: string | null;
  delegation_code: string | null;
  delegation_name: string | null;
  context_revision: string;
  status?: string | null;
  snapshot_month?: string | null;
  frequency_layers?: Record<string, unknown> | null;
  configuration?: Record<string, unknown> | null;
  transmission?: Record<string, unknown> | null;
  infrastructure?: Record<string, unknown> | null;
  quality?: Record<string, unknown> | null;
  provenance?: string | null;
  built_up_deferral_reason?: string | null;
}
