import { useEffect, useState } from "react";

// Reads the published V3 recommendations. When a server has none (404), callers
// fall back to the indicative client-side estimates in radioModel.

export type RadioPriority = "P0" | "P1" | "P2";

export const ACTION_LABELS: Record<string, string> = {
  downtilt: "Downtilt de la cellule",
  power_reduction: "Réduction de puissance",
  facing_uptilt: "Uptilt du site en vis-à-vis",
  inter_band_lb: "Équilibrage inter-bandes",
  neighbour_offload: "Délestage vers une voisine",
  add_band: "Ajout de bande",
  add_sector: "Ajout de secteur",
  new_site: "Nouveau site",
};

export const HORIZON_LABELS: Record<string, string> = { short: "court terme", medium: "moyen terme", long: "long terme" };

export interface RankedRecommendation {
  cell_key: string;
  cell_name: string | null;
  site_code: string | null;
  governorate: string | null;
  priority: RadioPriority;
  congested_days: number;
  days_observed: number;
  action: string;
  kind: "OPEX" | "CAPEX";
  horizon: string;
  recovery_rate: number;
  ue_recovered: number | null;
  gb_recovered_month: number | null;
  after_prb: number | null;
  clears_congestion: boolean;
  national_rank: number;
}

export interface RecommendationList {
  is_synthetic: boolean;
  assessment: {
    chronic: number;
    core_limited: number;
    coverage_limited: number;
    window_start: string | null;
    window_end: string | null;
  };
  by_action: Array<{ action: string; kind: "OPEX" | "CAPEX"; cells: number }>;
  total: number;
  items: RankedRecommendation[];
}

export interface CellRadioDetail {
  assessment: {
    chronic: boolean;
    priority: RadioPriority | null;
    congested_days: number;
    days_observed: number;
    prb_p95: number | null;
    ue_affected: number | null;
    gb_lost_month: number | null;
    overshoot: boolean;
    coverage_limited: boolean;
    core_limited: boolean;
  };
  config: {
    band: string | null;
    layer: string | null;
    sector: number | null;
    azimuth_deg: number | null;
    tilt_mech_deg: number | null;
    tilt_elec_deg: number | null;
    height_m: number | null;
    max_power_dbm: number | null;
  } | null;
  /** Band code in cell names to its frequency layer, such as j to l1800. */
  band_layers: Record<string, string>;
  recommendations: Array<
    Pick<RankedRecommendation, "action" | "kind" | "horizon" | "recovery_rate" | "ue_recovered" | "gb_recovered_month" | "after_prb" | "clears_congestion">
    & { is_primary: boolean; national_rank: number | null; rationale: { partner?: string; partner_prb_p95?: number; missing_bands?: string[] } }
  >;
  neighbours: Array<{ neighbour_cell_key: string; cell_name: string | null; site_code: string | null }>;
}

export type Loadable<T> = { state: "loading" } | { state: "absent" } | { state: "failed" } | { state: "ready"; data: T };

/** GET that keeps the last answer for its URL; 404 and 503 mean "not published here". */
function useJson<T>(url: string | null): Loadable<T> {
  const [result, setResult] = useState<{ url: string; value: Loadable<T> } | null>(null);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(async (res): Promise<Loadable<T>> => {
        if (res.status === 404 || res.status === 503) return { state: "absent" };
        if (!res.ok) return { state: "failed" };
        return { state: "ready", data: (await res.json()) as T };
      })
      .catch((): Loadable<T> => ({ state: "failed" }))
      .then((value) => { if (!controller.signal.aborted) setResult({ url, value }); });
    return () => controller.abort();
  }, [url]);
  if (!url) return { state: "absent" };
  return result?.url === url ? result.value : { state: "loading" };
}

export function recommendationsUrl(apiUrl: string, technology: string, priority: string, action: string, limit: number): string {
  const query = new URLSearchParams({ technology, limit: String(limit) });
  if (priority) query.set("priority", priority);
  if (action) query.set("action", action);
  return `${apiUrl}/v1/radio/recommendations?${query}`;
}

export const useRecommendations = (url: string) => useJson<RecommendationList>(url);

export const useCellRadioDetail = (apiUrl: string, cellKey: string) =>
  useJson<CellRadioDetail>(`${apiUrl}/v1/radio/cells/${encodeURIComponent(cellKey)}`);

/** Why a chronic cell has no recommendation, or null when it can have one. */
export function exclusionReason(a: CellRadioDetail["assessment"]): string | null {
  if (!a.chronic) return `Pas de congestion chronique : ${a.congested_days} jour(s) sur ${a.days_observed} (seuil : 5).`;
  if (a.core_limited) return "Échecs d’établissement d’appel alors que l’accès radio est bon : la cause est probablement côté cœur de réseau, pas radio.";
  if (a.coverage_limited) return "Utilisateurs éloignés et qualité radio faible : problème de couverture, une action de capacité n’aiderait pas.";
  return null;
}
