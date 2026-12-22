// The simulator actions that apply to one cell (/api/v1/v3/cells/{key}/actions).

export interface NvOutcome {
  days_before: number;
  days_after: number;
  net_users_month: number;
  newly_congested: string[];
  p_solved: number;
  converged: boolean;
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
  evidence?: "validated" | "estimate" | "none" | null;
}

export async function fetchCellActions(apiUrl: string, cellKey: string, signal?: AbortSignal, compare = true): Promise<NvAction[]> {
  const res = await fetch(`${apiUrl}/v1/v3/cells/${encodeURIComponent(cellKey)}/actions?compare=${compare}`, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { actions: NvAction[] }).actions;
}
