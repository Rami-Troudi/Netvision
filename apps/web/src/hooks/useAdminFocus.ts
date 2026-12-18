import { useCallback, useRef, useState } from "react";
import type * as maplibregl from "maplibre-gl";
import type { Map } from "maplibre-gl";
import type { AdminDetail, AdminUnit } from "../types/admin";
import { levelLabel } from "../types/admin";
import type { AdminFocusData, TerritorialSummary } from "../types/territory";

export interface UseAdminFocusOptions {
  apiUrl: string;
  mapRef: React.RefObject<Map | null>;
  setMessage: (message: string) => void;
  /** Called when a territory becomes focused (the feature inspector yields to the sheet). */
  onFocused: () => void;
}

/**
 * Territorial focus: loads the unit detail/geometry/summary, drives the
 * focus/context layers and camera, and guards against stale responses.
 */
export function useAdminFocus({ apiUrl, mapRef, setMessage, onFocused }: UseAdminFocusOptions) {
  const adminSelectionGenerationRef = useRef(0);
  const adminRequestControllerRef = useRef<AbortController | null>(null);
  const [selectedAdminUnit, setSelectedAdminUnit] = useState<AdminDetail | null>(null);
  const [territorialSummary, setTerritorialSummary] = useState<TerritorialSummary | null>(null);
  const [territoryPanelOpen, setTerritoryPanelOpen] = useState(false);
  const [territorySummaryLoading, setTerritorySummaryLoading] = useState(false);

  const focusAdminUnit = useCallback(
    async (unit: AdminUnit | { code: string }, options: { camera?: "fit" | "preserve"; generation?: number; signal?: AbortSignal } = {}) => {
      if (options.generation === undefined) adminRequestControllerRef.current?.abort();
      const controller = options.signal ? null : new AbortController();
      if (controller) adminRequestControllerRef.current = controller;
      const signal = options.signal ?? controller?.signal;
      const generation = options.generation ?? ++adminSelectionGenerationRef.current;
      setTerritorySummaryLoading(true);
      try {
        const code = encodeURIComponent(unit.code);
        const [detailResponse, focusResponse] = await Promise.all([
          fetch(`${apiUrl}/v1/admin/${code}`, { signal }),
          fetch(`${apiUrl}/v1/admin/${code}/focus`, { signal }),
        ]);
        if (!detailResponse.ok || !focusResponse.ok) throw new Error("Le territoire ou sa géométrie est indisponible");
        const detail = (await detailResponse.json()) as AdminDetail;
        const focus = (await focusResponse.json()) as AdminFocusData;
        if (generation !== adminSelectionGenerationRef.current) return;
        setSelectedAdminUnit(detail);
        setTerritorialSummary(null);
        setTerritoryPanelOpen(true);
        onFocused();
        setMessage(`${levelLabel(detail.admin_level)} sélectionné : ${detail.name_fr}`);

        const map = mapRef.current;
        if (map) {
          const source = map.getSource("territory-focus") as maplibregl.GeoJSONSource | undefined;
          source?.setData({ type: "FeatureCollection", features: [
            { type: "Feature", properties: { role: "context" }, geometry: focus.context_geometry },
            { type: "Feature", properties: { role: "focus" }, geometry: focus.geometry },
          ] });
          if (options.camera !== "preserve") {
            // Opening the territory sheet changes MapLibre padding. Fit only
            // after React has committed that layout so setPadding cannot cancel
            // the camera transition that frames the selected geometry.
            window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
              if (generation !== adminSelectionGenerationRef.current || mapRef.current !== map) return;
              map.fitBounds(detail.bbox, {
                // Map-level padding already reserves the explorer and territory
                // sheet. This is only the inner breathing room around geometry.
                padding: 24,
                maxZoom: detail.admin_level === "imada" ? 14 : detail.admin_level === "delegation" ? 9.5 : 7,
              });
            }));
          }
        }
        // Summary is optional and must not block focus presentation.
        void fetch(`${apiUrl}/v1/admin/${code}/summary`, { signal })
          .then((response) => response.ok ? response.json() as Promise<TerritorialSummary> : null)
          .then((summary) => {
            if (generation === adminSelectionGenerationRef.current && summary) setTerritorialSummary(summary);
          })
          .catch((error: unknown) => {
            if (!(error instanceof DOMException && error.name === "AbortError") && generation === adminSelectionGenerationRef.current) {
              setMessage("Territoire sélectionné · résumé statistique indisponible");
            }
          })
          .finally(() => {
            if (generation === adminSelectionGenerationRef.current) setTerritorySummaryLoading(false);
          });
      } catch (error) {
        if (generation !== adminSelectionGenerationRef.current) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        setMessage(error instanceof Error ? error.message : "Recherche administrative impossible");
        setTerritorySummaryLoading(false);
      }
    },
    [apiUrl, mapRef, onFocused, setMessage],
  );

  const selectAdminUnit = useCallback((unit: AdminUnit | { code: string }) => {
    void focusAdminUnit(unit, { camera: "fit" });
  }, [focusAdminUnit]);

  const clearTerritorialFocus = useCallback(() => {
    adminRequestControllerRef.current?.abort();
    adminSelectionGenerationRef.current += 1;
    setSelectedAdminUnit(null);
    setTerritorialSummary(null);
    setTerritoryPanelOpen(false);
    const map = mapRef.current;
    const source = map?.getSource("territory-focus") as maplibregl.GeoJSONSource | undefined;
    source?.setData({ type: "FeatureCollection", features: [] });
  }, [mapRef]);

  return {
    selectedAdminUnit,
    territorialSummary,
    territoryPanelOpen,
    setTerritoryPanelOpen,
    territorySummaryLoading,
    focusAdminUnit,
    selectAdminUnit,
    clearTerritorialFocus,
    adminSelectionGenerationRef,
    adminRequestControllerRef,
  };
}
