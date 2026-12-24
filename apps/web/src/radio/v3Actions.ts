// The simulator actions that apply to one cell (/api/v1/v3/cells/{key}/actions).

export interface NvOutcome {
  days_before: number;
  days_after: number;
  net_users_month: number;
  newly_congested: string[];
  p_solved: number;
  converged: boolean;
}

/** 4G cell above 80 % PRB: the share of its users that must leave for the PRB to go below 80 %. */
export interface NvShareNeeded {
  /** Null when no share up to `most` is enough. */
  needed: number | null;
  /** Null when it is above `most`. */
  safer: number | null;
  /** Largest share that can be predicted for this cell. */
  most: number | null;
  /** Balancing: another band is above 80 % PRB, or would go above it. */
  sector_full: boolean;
}

export interface NvAction {
  action_id: string;
  family: "OPEX" | "CAPEX";
  label: string;
  suggested: boolean;
  /** The engine's rule-based choice. */
  recommended: boolean;
  /** The best result once every applicable action is simulated. */
  best_simulated: boolean;
  outcome: NvOutcome | null;
  applicable: boolean;
  reason: string | null;
  helpers: string[];
  /** How far real data backs an OPEX action; null for CAPEX. */
  evidence?: "validated" | "estimate" | "physics" | null;
  /** Offload, balancing and downtilt only, null when the question does not apply. */
  share_needed?: NvShareNeeded | null;
  /** Smallest and largest share of the users that the server accepts. */
  share_range?: [number, number] | null;
  /** Downtilt only: the antenna as it is now. */
  antenna?: { height_m: number; tilt_deg: number } | null;
}

export async function fetchCellActions(apiUrl: string, cellKey: string, signal?: AbortSignal, compare = true): Promise<NvAction[]> {
  const res = await fetch(`${apiUrl}/v1/v3/cells/${encodeURIComponent(cellKey)}/actions?compare=${compare}`, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { actions: NvAction[] }).actions;
}
