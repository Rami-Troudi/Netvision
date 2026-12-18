import { useEffect, useRef, useState } from "react";
import type { EvidenceMetadataState, InsIndicator, InsValuesData } from "../types/overlay";

export interface InsEvidence {
  insMetadataState: EvidenceMetadataState;
  insIndicators: InsIndicator[];
  selectedIndicatorId: string;
  setSelectedIndicatorId: React.Dispatch<React.SetStateAction<string>>;
  insValuesCache: Record<string, InsValuesData>;
  setInsValuesCache: React.Dispatch<React.SetStateAction<Record<string, InsValuesData>>>;
  activeInsData: InsValuesData | null;
  /** Bumped by every INS activation/request so stale async completions are ignored. */
  insRequestGenerationRef: React.RefObject<number>;
}

/** INS RGPH 2024 indicator catalogue, selection and immutable values cache. */
export function useInsEvidence(apiUrl: string, preferredIndicatorId: string | undefined): InsEvidence {
  const [insMetadataState, setInsMetadataState] = useState<EvidenceMetadataState>("pending");
  const [insIndicators, setInsIndicators] = useState<InsIndicator[]>([]);
  const [selectedIndicatorId, setSelectedIndicatorId] = useState<string>(preferredIndicatorId ?? "population_total");
  const [insValuesCache, setInsValuesCache] = useState<Record<string, InsValuesData>>({});
  const activeInsData = insValuesCache[selectedIndicatorId] ?? null;
  const insRequestGenerationRef = useRef(0);

  // Fetch available INS indicators on startup
  useEffect(() => {
    async function fetchIndicators() {
      setInsMetadataState("pending");
      try {
        const res = await fetch(`${apiUrl}/v1/evidence/ins/indicators`);
        if (!res.ok) {
          setInsMetadataState("failed");
          return;
        }
        const data = await res.json();
        if (data.indicators && Array.isArray(data.indicators) && data.indicators.length > 0) {
          setInsIndicators(data.indicators);
          const acquired = data.indicators.filter((i: InsIndicator) => i.acquisition_status === "acquired");
          const preferred =
            acquired.find((i: InsIndicator) => i.id === preferredIndicatorId)
            ?? acquired.find((i: InsIndicator) => i.id === "population_total")
            ?? acquired[0]
            ?? data.indicators[0];
          setSelectedIndicatorId(preferred.id);
          setInsMetadataState("ready");
        } else {
          setInsMetadataState("failed");
        }
      } catch {
        setInsMetadataState("failed");
      }
    }
    void fetchIndicators();
  }, [apiUrl, preferredIndicatorId]);

  // INS payloads are compact and immutable for one dataset revision. Warming
  // them removes a network round-trip from every subsequent indicator change.
  useEffect(() => {
    if (insMetadataState !== "ready") return;
    const controller = new AbortController();
    const acquired = insIndicators.filter((indicator) => indicator.acquisition_status === "acquired");
    void Promise.allSettled(acquired.map(async (indicator) => {
      const response = await fetch(`${apiUrl}/v1/evidence/ins/indicators/${indicator.id}/values`, {
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Les valeurs INS ont retourné ${response.status}`);
      return [indicator.id, await response.json() as InsValuesData] as const;
    })).then((results) => {
      if (controller.signal.aborted) return;
      setInsValuesCache((previous) => {
        const next = { ...previous };
        for (const result of results) {
          if (result.status === "fulfilled") next[result.value[0]] = result.value[1];
        }
        return next;
      });
    });
    return () => controller.abort();
  }, [apiUrl, insIndicators, insMetadataState]);

  return {
    insMetadataState,
    insIndicators,
    selectedIndicatorId,
    setSelectedIndicatorId,
    insValuesCache,
    setInsValuesCache,
    activeInsData,
    insRequestGenerationRef,
  };
}
