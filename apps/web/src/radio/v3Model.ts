// NetVision V3 radio core: types and pure helpers for the backend engine's
// congestion and recommendation endpoints (/api/v1/v3/*). The engine runs on
// the server; the web client only lists, filters and explains its output.

export type V3Priority = "P0" | "P1";
export type V3Family = "OPEX" | "CAPEX";

export interface V3ActionSummary {
  action_id: string;
  family: V3Family;
  label: string;
  cells: number;
  users: number;
  gb: number;
}

export interface V3Summary {
  dataset_revision: string;
  is_synthetic: boolean;
  period_start: string;
  period_end: string;
  cells: number;
  chronic_cells: number;
  p0: number;
  p1: number;
  lost_users_month: number;
  lost_gb_month: number;
  by_technology: Array<{ technology: string; cells: number; chronic: number }>;
  actions: V3ActionSummary[];
  excluded: Record<string, number>;
  rules: {
    prb_congested: number;
    users_high: number;
    throughput_low_kbps: Record<string, number>;
    prb_helper_max: number;
    chronic_min_days: number;
  };
}

export interface V3Recommendation {
  cell_key: string;
  site_id: string;
  site_name: string | null;
  governorate_name: string | null;
  delegation_name: string | null;
  sector: number;
  technology: "4G" | "5G";
  band: string;
  azimuth_deg: number;
  longitude: number;
  latitude: number;
  priority: V3Priority | null;
  days_congested: number;
  days_observed: number;
  mean_prb_congested: number | null;
  lost_users_month: number;
  lost_gb_month: number;
  rank: number | null;
  action_id: string | null;
  family: V3Family | null;
  label: string | null;
  recovery_rate: number | null;
  feasibility: number | null;
  recovered_users_month: number | null;
  recovered_gb_month: number | null;
  helper_cells: string[];
  reason: string | null;
  exclusion: string | null;
}

export interface V3RecommendationPage {
  dataset_revision: string;
  is_synthetic: boolean;
  total: number;
  items: V3Recommendation[];
}

export interface V3Alternative {
  action_id: string;
  family: V3Family;
  label: string;
  recovery_rate: number | null;
  feasibility: number;
  recovered_users_month: number | null;
  recovered_gb_month: number | null;
  helpers: string[];
  reason: string;
}

export interface V3CellConfig {
  cell_key: string;
  site_id: string;
  sector: number;
  technology: string;
  band: string;
  azimuth_deg: number;
  tilt_deg: number;
  height_m: number | null;
  power_dbm: number | null;
  max_power_dbm: number | null;
  bandwidth_mhz: number;
  longitude: number;
  latitude: number;
}

export interface V3HelperCell {
  cell_key: string;
  site_id: string;
  sector: number;
  band: string;
  azimuth_deg: number;
  tilt_deg: number;
  longitude: number;
  latitude: number;
  mean_prb: number | null;
}

export interface V3CellDetail {
  dataset_revision: string;
  is_synthetic: boolean;
  config: V3CellConfig;
  congestion: {
    days_observed: number;
    days_congested: number;
    chronic: boolean;
    priority: V3Priority | null;
    mean_prb_congested: number | null;
    lost_users_month: number;
    lost_gb_month: number;
    median_cqi: number | null;
    median_ta_p90_m: number | null;
    exclusion: string | null;
  } | null;
  recommendation: (Omit<V3Recommendation, "site_id" | "site_name" | "governorate_name" | "delegation_name" | "sector" | "technology" | "band" | "azimuth_deg" | "longitude" | "latitude" | "priority" | "days_congested" | "days_observed" | "mean_prb_congested" | "lost_users_month" | "lost_gb_month"> & {
    alternatives: V3Alternative[];
  }) | null;
  helpers: V3HelperCell[];
  site_cells: Array<{
    cell_key: string;
    sector: number;
    technology: string;
    band: string;
    azimuth_deg: number;
    tilt_deg: number;
    days_congested: number | null;
    priority: V3Priority | null;
    mean_prb: number | null;
  }>;
  series: Array<{
    day: string;
    prb: number | null;
    throughput_kbps: number | null;
    users: number | null;
    traffic_gb: number | null;
    cqi: number | null;
    congested: boolean;
  }>;
}

export interface V3Filters {
  technology: "all" | "4G" | "5G";
  priority: "all" | V3Priority;
  family: "all" | V3Family;
}

export const V3_DEFAULT_FILTERS: V3Filters = { technology: "all", priority: "all", family: "all" };

export const V3_EXCLUSION_LABELS: Record<string, string> = {
  coverage_limited: "Limitée en couverture (CQI bas)",
  core_limited: "Limitée par le cœur de réseau (S1)",
};

export function recommendationsQuery(filters: V3Filters, limit = 100): string {
  const params = new URLSearchParams({ limit: String(limit) });
  if (filters.technology !== "all") params.set("technology", filters.technology);
  if (filters.priority !== "all") params.set("priority", filters.priority);
  if (filters.family !== "all") params.set("family", filters.family);
  return params.toString();
}

/** Short cell label: sector and band, e.g. "S2 · L1800". */
export function cellShortLabel(cellKey: string): string {
  const match = /-S(\d+)-([A-Z0-9]+)$/.exec(cellKey);
  return match ? `S${match[1]} · ${match[2]}` : cellKey;
}

export function siteOfCell(cellKey: string): string {
  return cellKey.replace(/-S\d+-[A-Z0-9]+$/, "");
}

export function recommendationPoints(items: V3Recommendation[]) {
  return {
    type: "FeatureCollection" as const,
    features: items.map((item) => ({
      type: "Feature" as const,
      id: item.cell_key,
      geometry: { type: "Point" as const, coordinates: [item.longitude, item.latitude] },
      properties: {
        id: item.cell_key,
        priority: item.priority ?? "P1",
        family: item.family ?? "NONE",
        users: item.recovered_users_month ?? 0,
      },
    })),
  };
}
