// What the API gives about the network, its recommendations and the simulator.
export type Priority = "P0" | "P1";
export type Family = "OPEX" | "CAPEX";
/** estimate: a trained model or a load formula. physics: the radio model. */
export type Evidence = "estimate" | "physics";

export interface ActionSummary {
  action_id: string;
  family: Family;
  label: string;
  cells: number;
  users: number;
  gb: number;
}

export interface Summary {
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
  actions: ActionSummary[];
  excluded: Record<string, number>;
  rules: {
    prb_congested: number;
    users_high: number;
    throughput_low_kbps: Record<string, number>;
    chronic_min_days: number;
  };
}

export interface Recommendation {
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
  priority: Priority | null;
  days_congested: number;
  days_observed: number;
  mean_prb_congested: number | null;
  lost_users_month: number;
  lost_gb_month: number;
  rank: number | null;
  action_id: string | null;
  family: Family | null;
  label: string | null;
  recovery_rate: number | null;
  recovered_users_month: number | null;
  recovered_gb_month: number | null;
  helper_cells: string[];
  reason: string | null;
  exclusion: string | null;
  days_before: number | null;
  days_after: number | null;
  /** Days left congested at the two ends of the range. */
  days_after_range: [number, number] | null;
  /** Cells that the action would overload. */
  overloads: string[];
  /** What to enter in the simulator to find the engine's result again. */
  setting?: Setting;
  evidence?: Evidence;
}

/** One action with its setting. */
export interface Step {
  action_id: string;
  share?: number;
  tilt_delta_deg?: number;
  power_delta_db?: number;
}

/** The setting that the engine kept. */
export interface Setting {
  share?: number;
  tilt_delta_deg?: number;
  power_delta_db?: number;
  distance_m?: number;
  /** A second action, when one is not enough. */
  also?: Step;
}

export interface Alternative {
  action_id: string;
  family: Family;
  label: string;
  recovery_rate: number | null;
  recovered_users_month: number | null;
  recovered_gb_month: number | null;
  helpers: string[];
  reason: string;
  setting?: Setting;
  evidence?: Evidence;
  days_before?: number | null;
  days_after?: number | null;
  days_after_range?: [number, number] | null;
  overloads?: string[];
}

export interface CellConfig {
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

export interface HelperCell {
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

export interface CellDetail {
  dataset_revision: string;
  is_synthetic: boolean;
  config: CellConfig;
  congestion: {
    days_observed: number;
    days_congested: number;
    chronic: boolean;
    priority: Priority | null;
    mean_prb_congested: number | null;
    lost_users_month: number;
    lost_gb_month: number;
    median_cqi: number | null;
    median_ta_p90_m: number | null;
    exclusion: string | null;
  } | null;
  recommendation: (Omit<Recommendation, "site_id" | "site_name" | "governorate_name" | "delegation_name" | "sector" | "technology" | "band" | "azimuth_deg" | "longitude" | "latitude" | "priority" | "days_congested" | "days_observed" | "mean_prb_congested" | "lost_users_month" | "lost_gb_month"> & {
    alternatives: Alternative[];
  }) | null;
  helpers: HelperCell[];
  site_cells: Array<{
    cell_key: string;
    sector: number;
    technology: string;
    band: string;
    azimuth_deg: number;
    tilt_deg: number;
    days_congested: number | null;
    priority: Priority | null;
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

export interface SimRequest {
  action_id: string;
  tilt_delta_deg?: number | null;
  power_delta_db?: number | null;
  share?: number | null;
  also?: Step;
}

/** The change of load that a simulated action gives to the cell and to those around it. */
export interface SimResult {
  action_id: string;
  /** The second action simulated with it. */
  also: string | null;
  cells: Array<{
    cell_key: string;
    role: "target" | "neighbour" | "helper";
    prb_before: number;
    /** Null when only a range can be given. */
    prb_after: number | null;
    prb_after_range: [number, number] | null;
  }>;
  evidence: Evidence;
  /** What was simulated, then the KPIs it started from. */
  notes: string[];
  /** Why this result deserves extra care. */
  warnings: string[];
  /** Of the target, before and after; null when not predicted. */
  throughput_kbps: [number, number] | null;
  active_users: [number, number] | null;
}

/** 4G cell above 80 % PRB: the share of its users that must leave for the PRB to go below 80 %. */
export interface ShareNeeded {
  /** Null when no share up to `most` is enough. */
  needed: number | null;
  /** Largest share that can be predicted for this cell. */
  most: number | null;
  /** Balancing: another band is above 80 % PRB, or would go above it. */
  sector_full: boolean;
}

/** One action of the simulator for one cell. */
export interface CellAction {
  action_id: string;
  family: Family;
  label: string;
  /** Simulated by the recommendation engine for this cell. */
  suggested: boolean;
  /** The engine's choice. */
  recommended: boolean;
  applicable: boolean;
  reason: string | null;
  helpers: string[];
  evidence: Evidence;
  /** Offload, balancing and downtilt only, null when the question does not apply. */
  share_needed: ShareNeeded | null;
  /** Smallest and largest share of the users that the server accepts. */
  share_range: [number, number] | null;
  /** Downtilt only: the antenna as it is now. */
  antenna: { height_m: number; tilt_deg: number } | null;
}

/** Which parameter each action exposes in the simulator, with its range and default. */
const SIM_PARAMS: Record<string, { key: "tilt_delta_deg" | "power_delta_db" | "share"; min: number; max: number; step: number; unit: string; fallback: number } | null> = {
  interband_balancing: { key: "share", min: 0.1, max: 0.7, step: 0.01, unit: "%", fallback: 0.4 },
  neighbour_offload: { key: "share", min: 0.1, max: 0.7, step: 0.01, unit: "%", fallback: 0.2 },
  uptilt_facing: { key: "tilt_delta_deg", min: 0.5, max: 6, step: 0.5, unit: "°", fallback: 2 },
  downtilt: { key: "tilt_delta_deg", min: 0.5, max: 6, step: 0.5, unit: "°", fallback: 2 },
  tilt_power: { key: "power_delta_db", min: -6, max: 6, step: 0.5, unit: "dB", fallback: -3 },
  add_band: null,
  add_sector: null,
  new_site: null,
};

/** The parameter with the limits that the server gives for this cell, when it has some. */
export function simParam(actionId: string, shareRange?: [number, number] | null) {
  const param = SIM_PARAMS[actionId] ?? null;
  if (!param || param.key !== "share" || !shareRange) return param;
  const [min, max] = shareRange;
  return { ...param, min, max, fallback: Math.min(max, Math.max(min, param.fallback)) };
}
