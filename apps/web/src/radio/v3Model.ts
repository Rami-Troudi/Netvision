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
  /** What to enter in the simulator to find the engine's result again. */
  setting?: V3Setting;
  evidence?: "validated" | "estimate" | "physics";
}

/** One action with its setting. */
export interface V3Step {
  action_id: string;
  share?: number;
  tilt_delta_deg?: number;
  power_delta_db?: number;
}

/** The setting that the engine kept, with the days left congested at the two ends of the range. */
export interface V3Setting {
  share?: number;
  tilt_delta_deg?: number;
  power_delta_db?: number;
  distance_m?: number;
  /** A second action, when one is not enough. */
  also?: V3Step;
  days_after_range?: [number, number] | null;
}

export interface V3Alternative {
  action_id: string;
  family: V3Family;
  label: string;
  recovery_rate: number | null;
  recovered_users_month: number | null;
  recovered_gb_month: number | null;
  helpers: string[];
  reason: string;
  setting?: Omit<V3Setting, "days_after_range">;
  evidence?: "validated" | "estimate" | "physics";
  days_before?: number | null;
  days_after?: number | null;
  days_after_range?: [number, number] | null;
  overloads?: string[];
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

export function siteOfCell(cellKey: string): string {
  return cellKey.replace(/-S\d+-[A-Z0-9]+$/, "");
}

export interface V3SimRequest {
  action_id: string;
  tilt_delta_deg?: number | null;
  power_delta_db?: number | null;
  share?: number | null;
  also?: V3Step;
}

/** The change of load that a simulated action gives to the cell and to those around it. */
export interface V3LearnedResult {
  method: "learned";
  action_id: string;
  /** The second action simulated with it. */
  also?: string | null;
  target: string;
  cells: Array<{
    cell_key: string;
    role: "target" | "neighbour" | "helper";
    prb_before: number;
    /** Null when only a range can be given. */
    prb_after: number | null;
    /** The whole result when prb_after is null; else where 9 test cases in 10 fall. */
    prb_after_range?: [number, number] | null;
  }>;
  /** Average PRB error of the model in its test on unseen areas, in points; null when there is none to show. */
  error_points: number | null;
  /** Same test: average errors in % for throughput and active users, in points for the bands that receive the users. */
  throughput_error_percent?: number | null;
  active_error_percent?: number | null;
  helper_error_points?: number | null;
  /** False without a measured error: a radio model, or a formula when the model is not on the server. */
  validated?: boolean;
  /** What backs the result, see NvAction. */
  evidence?: "validated" | "estimate" | "physics";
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

/** Which parameter each action exposes in the simulator, with its range and default. */
export const V3_SIM_PARAMS: Record<string, { key: "tilt_delta_deg" | "power_delta_db" | "share"; label: string; min: number; max: number; step: number; unit: string; fallback: number } | null> = {
  interband_balancing: { key: "share", label: "Utilisateurs déplacés", min: 0.1, max: 0.7, step: 0.01, unit: "%", fallback: 0.4 },
  neighbour_offload: { key: "share", label: "Utilisateurs qui partent", min: 0.1, max: 0.7, step: 0.01, unit: "%", fallback: 0.2 },
  uptilt_facing: { key: "tilt_delta_deg", label: "Uptilt de la cellule en face", min: 0.5, max: 6, step: 0.5, unit: "°", fallback: 2 },
  downtilt: { key: "tilt_delta_deg", label: "Downtilt", min: 0.5, max: 6, step: 0.5, unit: "°", fallback: 2 },
  tilt_power: { key: "power_delta_db", label: "Puissance", min: -6, max: 6, step: 0.5, unit: "dB", fallback: -3 },
  add_band: null,
  add_sector: null,
  new_site: null,
};

/** The parameter with the limits that the server gives for this cell, when it has some. */
export function simParam(actionId: string, shareRange?: [number, number] | null) {
  const param = V3_SIM_PARAMS[actionId] ?? null;
  if (!param || param.key !== "share" || !shareRange) return param;
  const [min, max] = shareRange;
  return { ...param, min, max, fallback: Math.min(max, Math.max(min, param.fallback)) };
}

export async function runV3Simulation(apiUrl: string, cellKey: string, body: V3SimRequest, signal?: AbortSignal): Promise<V3LearnedResult> {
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
  return (await res.json()) as V3LearnedResult;
}
