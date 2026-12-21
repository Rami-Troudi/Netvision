import { useEffect, useMemo, useState } from "react";

import {
  RADIO_METRICS,
  buildCells,
  summarize,
  type PerformanceCollection,
  type RadioCell,
  type RadioMetricKey,
  type RadioTechnology,
} from "./radioModel";

export type RadioLoadState = "idle" | "loading" | "ready" | "unavailable" | "failed";

interface PerformanceMetadata {
  is_synthetic?: boolean;
  technologies?: string[];
  periods?: string[];
  latest_period?: string | null;
  dataset_revision?: string;
}

interface MetadataResult {
  state: Exclude<RadioLoadState, "idle" | "loading">;
  metadata: PerformanceMetadata | null;
  error: string | null;
}

interface CellsResult {
  key: string;
  state: Exclude<RadioLoadState, "idle" | "loading">;
  cells: RadioCell[];
  error: string | null;
}

/**
 * Loads the retained cell-grain performance API for the Radio workspace:
 * metadata once, then PRB, throughput, users, CQI and traffic for the chosen
 * technology and period. Loading states are derived, never set in effects.
 */
export function useRadioWorkspace(apiUrl: string, active: boolean) {
  const [metadataResult, setMetadataResult] = useState<MetadataResult | null>(null);
  const [technology, setTechnology] = useState<RadioTechnology>("4G");
  const [chosenPeriod, setPeriod] = useState<string | null>(null);
  const [cellsResult, setCellsResult] = useState<CellsResult | null>(null);

  useEffect(() => {
    // Metadata is fetched up front (one small call) so the Radio tab can be
    // hidden when no radio publication exists on this server.
    if (metadataResult) return;
    const controller = new AbortController();
    fetch(`${apiUrl}/v1/network/performance/metadata`, { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        if (res.status === 404 || res.status === 503) {
          const detail = (await res.json().catch(() => null))?.detail;
          setMetadataResult({ state: "unavailable", metadata: null, error: detail ?? "Aucune publication radio disponible." });
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setMetadataResult({ state: "ready", metadata: (await res.json()) as PerformanceMetadata, error: null });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setMetadataResult({ state: "failed", metadata: null, error: err instanceof Error ? err.message : String(err) });
      });
    return () => controller.abort();
  }, [apiUrl, metadataResult]);

  const metadata = metadataResult?.metadata ?? null;
  const periods = useMemo(() => metadata?.periods ?? [], [metadata]);
  const period = chosenPeriod ?? metadata?.latest_period ?? periods.at(-1) ?? null;
  const requestKey = metadata && period ? `${technology}|${period}` : null;

  useEffect(() => {
    if (!active || !requestKey || cellsResult?.key === requestKey) return;
    const controller = new AbortController();
    const [tech, selectedPeriod] = requestKey.split("|");
    const prefix = tech.toLowerCase();
    Promise.all(
      RADIO_METRICS.map(async (key) => {
        const url = `${apiUrl}/v1/network/performance/cells?technology=${tech}&metric=${prefix}_${key}&period=${encodeURIComponent(selectedPeriod)}`;
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return [key, undefined] as const;
        return [key, (await res.json()) as PerformanceCollection] as const;
      }),
    )
      .then((entries) => {
        const collections = Object.fromEntries(entries.filter(([, v]) => v)) as Partial<Record<RadioMetricKey, PerformanceCollection>>;
        if (!collections.dl_prb) {
          setCellsResult({ key: requestKey, state: "unavailable", cells: [], error: "La charge PRB n’est pas publiée pour cette technologie." });
          return;
        }
        setCellsResult({ key: requestKey, state: "ready", cells: buildCells(collections, tech as RadioTechnology), error: null });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setCellsResult({ key: requestKey, state: "failed", cells: [], error: err instanceof Error ? err.message : String(err) });
      });
    return () => controller.abort();
  }, [active, apiUrl, requestKey, cellsResult?.key]);

  const metadataState: RadioLoadState = metadataResult?.state ?? (active ? "loading" : "idle");
  const cellsState: RadioLoadState = !requestKey ? "idle" : cellsResult?.key === requestKey ? cellsResult.state : "loading";
  // Keep showing the previous period's cells while the next one loads.
  const cells = useMemo(() => cellsResult?.cells ?? [], [cellsResult]);
  const summary = useMemo(() => summarize(cells), [cells]);
  const technologies = (metadata?.technologies ?? ["4G", "5G"]).filter((t): t is RadioTechnology => t === "4G" || t === "5G");

  return {
    metadataState,
    cellsState,
    error: cellsResult?.error ?? metadataResult?.error ?? null,
    isSynthetic: Boolean(metadata?.is_synthetic),
    technologies,
    technology,
    setTechnology,
    periods,
    period,
    setPeriod,
    cells,
    summary,
  };
}

export type RadioWorkspace = ReturnType<typeof useRadioWorkspace>;
