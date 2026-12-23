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
  engine?: {
    simulation?: {
      runs: number;
      days_solved: number;
      days_converged: number;
      max_iterations: number;
      max_residual: number;
      solved: number;
      creates_new_congestion: number;
    };
    validation?: V3Validation;
  };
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
  sim_target_days_before?: number | null;
  sim_target_days_after?: number | null;
  sim_net_users_month?: number | null;
  sim_net_gb_month?: number | null;
  sim_newly_congested?: string[];
  /** Best action once every applicable one is simulated (may differ from the rules). */
  advised_action_id?: string | null;
  advised_label?: string | null;
  advised_family?: V3Family | null;
  advised_days_after?: number | null;
  advised_net_users_month?: number | null;
  advised_p_solved?: number | null;
  advised_newly_congested?: string[];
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
  site_name?: string | null;
  delegation_name?: string | null;
  governorate_name?: string | null;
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
    sim_params?: Record<string, number> | null;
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
  /** Free text: site, delegation or governorate. */
  q?: string;
  /** Only the chronic cells where capacity would not help (coverage or core). */
  excludedOnly?: boolean;
}

export const V3_DEFAULT_FILTERS: V3Filters = { technology: "all", priority: "all", family: "all", q: "" };

export const V3_EXCLUSION_LABELS: Record<string, string> = {
  coverage_limited: "Limitée en couverture (CQI bas)",
  core_limited: "Limitée par le cœur de réseau (S1)",
};

export function recommendationsQuery(filters: V3Filters, limit = 100): string {
  const params = new URLSearchParams({ limit: String(limit) });
  if (filters.technology !== "all") params.set("technology", filters.technology);
  if (filters.priority !== "all") params.set("priority", filters.priority);
  if (filters.family !== "all") params.set("family", filters.family);
  if (filters.q?.trim()) params.set("q", filters.q.trim());
  if (filters.excludedOnly) params.set("excluded_only", "true");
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

export interface V3ValidationAction {
  cases: number;
  converged_share: number;
  max_iterations: number;
  prb_mae_target: number;
  prb_mae_helpers: number | null;
  congested_days_mae: number;
  solved_predicted_share: number;
  solved_agreement: number;
  net_users_mae: number;
  net_users_mean_true: number;
  net_users_mean_predicted: number;
}

export interface V3Validation {
  method: string;
  cases: number;
  converged_share: number | null;
  solved_agreement: number | null;
  prb_mae_target: number;
  actions: Record<string, V3ValidationAction>;
}

export interface V3SimRequest {
  action_id: string;
  tilt_delta_deg?: number | null;
  power_delta_db?: number | null;
  share?: number | null;
  ensemble?: number;
}

export interface V3SimCell {
  cell_key: string;
  role: "target" | "helper" | "new" | "neighbour";
  prb_before: Array<number | null>;
  prb_after: Array<number | null>;
  throughput_before: Array<number | null>;
  throughput_after: Array<number | null>;
  congested_before: number;
  congested_after: number;
  lost_users_before: number;
  lost_users_after: number;
  lost_gb_before: number;
  lost_gb_after: number;
}

export interface V3SimResult {
  action_id: string;
  target: string;
  params: Record<string, number>;
  days: string[];
  cells: V3SimCell[];
  converged_days: number;
  max_iterations: number;
  max_residual: number;
  net_users_recovered_month: number;
  net_gb_recovered_month: number;
  target_congested_before: number;
  target_congested_after: number;
  helpers_newly_congested: string[];
  notes: string[];
  cluster_cells: number;
  is_synthetic: boolean;
  ensemble: {
    runs: number;
    p_solved: number;
    net_users_p10: number;
    net_users_p50: number;
    net_users_p90: number;
    target_days_after_p10: number;
    target_days_after_p90: number;
    target_prb_after_p10: number;
    target_prb_after_p90: number;
    all_converged: boolean;
  } | null;
}

/**
 * Added 4G carrier, new site, balancing between bands and downtilt: the change of
 * the monthly average PRB. It gives no congested days, throughput or chance of solving.
 */
export interface V3LearnedResult {
  method: "learned";
  action_id: string;
  target: string;
  cells: Array<{
    cell_key: string;
    role: "target" | "neighbour" | "helper";
    prb_before: number;
    /** Null when only a range can be given (downtilt). */
    prb_after: number | null;
    /** The whole result for downtilt; else where 9 test cases in 10 fall. */
    prb_after_range?: [number, number] | null;
  }>;
  /** Average PRB error of the model in its test on unseen areas, in points; null when there is none to show. */
  error_points: number | null;
  /** Same test: average errors in % for throughput and active users, in points for the bands that receive the users. */
  throughput_error_percent?: number | null;
  active_error_percent?: number | null;
  helper_error_points?: number | null;
  /** False without a measured error: downtilt, or 5G offload when the model is not on the server. */
  validated?: boolean;
  notes: string[];
  /** Why this result deserves extra care. */
  warnings?: string[];
  /** The load is a mean of busy hours (of each day for synthetic KPIs), not of all hours. */
  busy_hour?: boolean;
  /** Of the target, before and after; null when not predicted. */
  throughput_kbps?: [number, number] | null;
  active_users?: [number, number] | null;
  is_synthetic: boolean;
}

export function isLearned(res: V3SimResult | V3LearnedResult): res is V3LearnedResult {
  return "method" in res && res.method === "learned";
}

/** Which parameter each action exposes in the simulator, with its range and default. */
export const V3_SIM_PARAMS: Record<string, { key: "tilt_delta_deg" | "power_delta_db" | "share"; label: string; min: number; max: number; step: number; unit: string; auto?: boolean; fallback: number } | null> = {
  interband_balancing: { key: "share", label: "Utilisateurs déplacés", min: 0.1, max: 0.7, step: 0.01, unit: "%", fallback: 0.4 },
  neighbour_offload: { key: "share", label: "Utilisateurs qui partent", min: 0.1, max: 0.7, step: 0.01, unit: "%", fallback: 0.2 },
  uptilt_facing: { key: "tilt_delta_deg", label: "Uptilt de la cellule en face", min: 0.5, max: 6, step: 0.5, unit: "°", fallback: 2 },
  downtilt: { key: "tilt_delta_deg", label: "Downtilt", min: 0.5, max: 6, step: 0.5, unit: "°", fallback: 2 },
  tilt_power: { key: "power_delta_db", label: "Puissance", min: -3, max: 6, step: 0.5, unit: "dB", fallback: 3 },
  add_band: null,
  add_sector: { key: "share", label: "Charge reprise par le secteur", min: 0.2, max: 0.6, step: 0.05, unit: "%", auto: true, fallback: 0.4 },
  new_site: null,
};

/** The parameter with the limits that the server gives for this cell, when it has some. */
export function simParam(actionId: string, shareRange?: [number, number] | null) {
  const param = V3_SIM_PARAMS[actionId] ?? null;
  if (!param || param.key !== "share" || !shareRange) return param;
  const [min, max] = shareRange;
  return { ...param, min, max, fallback: Math.min(max, Math.max(min, param.fallback)) };
}

export const V3_ACTION_LABELS: Record<string, string> = {
  interband_balancing: "Équilibrage de charge inter-bandes",
  neighbour_offload: "Délestage vers les voisines",
  uptilt_facing: "Uptilt du site en vis-à-vis",
  downtilt: "Downtilt de la cellule",
  tilt_power: "Ajustement tilt / puissance",
  add_band: "Ajout de bande / porteuse",
  add_sector: "Ajout de secteur",
  new_site: "Nouveau site",
};

export function meanOf(values: Array<number | null>): number | null {
  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v));
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
}

export async function runV3Simulation(apiUrl: string, cellKey: string, body: V3SimRequest, signal?: AbortSignal): Promise<V3SimResult | V3LearnedResult> {
  const res = await fetch(`${apiUrl}/v1/v3/cells/${encodeURIComponent(cellKey)}/simulate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.detail;
    throw new Error(typeof detail === "string" ? detail : `HTTP ${res.status}`);
  }
  return (await res.json()) as V3SimResult | V3LearnedResult;
}

/** "001914 · S1 · L2100", or the added carrier / sector / site for a virtual cell. */
export function simCellLabel(key: string): string {
  const [base, extra] = key.split("+");
  const site = siteOfCell(base).replace(/^TN-MOCK-/, "");
  if (extra) return `${site} · ${extra === "S" ? "nouveau secteur" : extra === "SITE" ? "nouveau site" : `nouvelle ${extra}`}`;
  return `${site} · ${cellShortLabel(base)}`;
}
