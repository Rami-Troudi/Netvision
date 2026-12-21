import { useEffect, useState } from "react";

import {
  recommendationsQuery,
  V3_DEFAULT_FILTERS,
  type V3CellDetail,
  type V3Filters,
  type V3RecommendationPage,
  type V3Summary,
} from "./v3Model";

const NO_ITEMS: V3RecommendationPage["items"] = [];

type LoadState = "idle" | "loading" | "ready" | "unavailable" | "failed";

interface Loaded<T> {
  key: string;
  state: Exclude<LoadState, "idle" | "loading">;
  data: T | null;
  error: string | null;
}

async function getJson<T>(url: string, signal: AbortSignal): Promise<{ state: Loaded<T>["state"]; data: T | null; error: string | null }> {
  const res = await fetch(url, { signal, cache: "no-store" });
  if (res.status === 503 || res.status === 404) {
    const detail = (await res.json().catch(() => null))?.detail;
    return { state: "unavailable", data: null, error: typeof detail === "string" ? detail : "Moteur V3 indisponible." };
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { state: "ready", data: (await res.json()) as T, error: null };
}

function useLoad<T>(url: string | null): { state: LoadState; data: T | null; error: string | null } {
  const [result, setResult] = useState<Loaded<T> | null>(null);
  useEffect(() => {
    if (!url || result?.key === url) return;
    const controller = new AbortController();
    getJson<T>(url, controller.signal)
      .then((r) => setResult({ key: url, ...r }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setResult({ key: url, state: "failed", data: null, error: err instanceof Error ? err.message : String(err) });
      });
    return () => controller.abort();
  }, [url, result?.key]);
  if (!url) return { state: "idle", data: null, error: null };
  if (result?.key !== url) return { state: "loading", data: result?.data ?? null, error: null };
  return { state: result.state, data: result.data, error: result.error };
}

/**
 * Loads the V3 engine output while the Radio tab is open: the network summary,
 * the ranked recommendation list for the current filters and, when a cell is
 * selected, its detail (configuration, 28-day series, helpers, alternatives).
 */
export function useV3Recommendations(apiUrl: string, active: boolean, selectedKey: string | null, limit = 300) {
  const [filters, setFilters] = useState<V3Filters>(V3_DEFAULT_FILTERS);
  const summary = useLoad<V3Summary>(active ? `${apiUrl}/v1/v3/summary` : null);
  const ready = summary.state === "ready";
  const list = useLoad<V3RecommendationPage>(
    active && ready ? `${apiUrl}/v1/v3/recommendations?${recommendationsQuery(filters, limit)}` : null,
  );
  const detail = useLoad<V3CellDetail>(
    active && ready && selectedKey ? `${apiUrl}/v1/v3/cells/${encodeURIComponent(selectedKey)}` : null,
  );
  return {
    state: summary.state,
    error: summary.error ?? list.error,
    summary: summary.data,
    filters,
    setFilters,
    listState: list.state,
    items: list.data?.items ?? NO_ITEMS,
    total: list.data?.total ?? 0,
    detailState: detail.state,
    detail: detail.data && detail.data.config.cell_key === selectedKey ? detail.data : null,
  };
}

export type V3Workspace = ReturnType<typeof useV3Recommendations>;
