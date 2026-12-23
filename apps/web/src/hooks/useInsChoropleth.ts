import { useEffect, useMemo } from "react";
import type { Map, MapSourceDataEvent } from "maplibre-gl";
import type { AdminLevel } from "../types/admin";
import { adminLevels } from "../types/admin";
import type { InsValuesData, LoadState, OverlayState } from "../types/overlay";
import { adminLevelFr } from "../i18n";
import { buildInsFillExpression, hasInsValue, insIndicatorZoom } from "../map/insStyle";
import { recordMapInteraction } from "../telemetry";

export interface UseInsChoroplethOptions {
  mapRef: React.RefObject<Map | null>;
  mapState: LoadState;
  maskState: LoadState;
  currentZoom: number;
  apiUrl: string;
  selectedIndicatorId: string;
  insValuesCache: Record<string, InsValuesData>;
  setInsValuesCache: React.Dispatch<React.SetStateAction<Record<string, InsValuesData>>>;
  activeInsData: InsValuesData | null;
  insOverlayVisible: boolean;
  insOverlayOpacity: number;
  insRequestGenerationRef: React.RefObject<number>;
  overlayStatesRef: React.RefObject<Record<string, OverlayState>>;
  setOverlayStates: React.Dispatch<React.SetStateAction<Record<string, OverlayState>>>;
}

/**
 * Loads the selected INS indicator values and drives the thematic admin fill
 * layers, reporting truthful loading / scale-blocked / rendered / failed states.
 */
export function useInsChoropleth({
  mapRef,
  mapState,
  maskState,
  currentZoom,
  apiUrl,
  selectedIndicatorId,
  insValuesCache,
  setInsValuesCache,
  activeInsData,
  insOverlayVisible,
  insOverlayOpacity,
  insRequestGenerationRef,
  overlayStatesRef,
  setOverlayStates,
}: UseInsChoroplethOptions): void {
  const activeIndicatorCached = Boolean(insValuesCache[selectedIndicatorId]);

  // Fetch and cache indicator values with abort and generation guards.
  useEffect(() => {
    if (!insOverlayVisible || !selectedIndicatorId) return;

    const generation = ++insRequestGenerationRef.current;
    const controller = new AbortController();
    setOverlayStates((prev) => ({
      ...prev,
      "ins-rgph2024": {
        ...(prev["ins-rgph2024"] ?? { visible: true, opacity: 0.8 }),
        loadState: "loading",
        error: undefined,
      },
    }));

    async function fetchValues() {
      try {
        if (activeIndicatorCached) return;
        const res = await fetch(`${apiUrl}/v1/evidence/ins/indicators/${selectedIndicatorId}/values`, {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Les valeurs du recensement ont retourné ${res.status}`);
        const data = (await res.json()) as InsValuesData;
        if (generation !== insRequestGenerationRef.current) return;
        setInsValuesCache((prev) => ({ ...prev, [selectedIndicatorId]: data }));
      } catch (error) {
        if (controller.signal.aborted || generation !== insRequestGenerationRef.current) return;
        setOverlayStates((prev) => ({
          ...prev,
          "ins-rgph2024": {
            ...(prev["ins-rgph2024"] ?? { visible: true, opacity: 0.8 }),
            loadState: "failed",
            error: error instanceof Error ? error.message : "Impossible de charger les données du recensement",
          },
        }));
      }
    }
    void fetchValues();
    return () => controller.abort();
  }, [activeIndicatorCached, apiUrl, insOverlayVisible, insRequestGenerationRef, selectedIndicatorId, setInsValuesCache, setOverlayStates]);

  const activeInsStyle = useMemo(() => {
    if (!activeInsData) return null;
    const fillColor = buildInsFillExpression(activeInsData);
    if (!fillColor) return null;
    return {
      level: activeInsData.source_admin_level,
      fillColor,
    };
  }, [activeInsData]);

  // Apply INS choropleth styling to dedicated thematic layers
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    const generation = insRequestGenerationRef.current;

    let activeLevel: AdminLevel | null = null;
    const zoomRange = activeInsStyle ? insIndicatorZoom(activeInsStyle.level) : null;
    for (const level of adminLevels) {
      const thematicLayerId = `ins-${level}-fill`;
      if (!map.getLayer(thematicLayerId)) continue;

      if (insOverlayVisible && activeInsStyle?.level === level) {
        activeLevel = level;
        map.setPaintProperty(thematicLayerId, "fill-color", activeInsStyle.fillColor);
        map.setPaintProperty(thematicLayerId, "fill-opacity", insOverlayOpacity);
        map.setLayoutProperty(thematicLayerId, "visibility", "visible");
      } else {
        map.setLayoutProperty(thematicLayerId, "visibility", "none");
      }
    }

    if (!insOverlayVisible || !activeInsStyle || !activeLevel || (maskState !== "ready" && maskState !== "unavailable")) return;

    if (zoomRange && (currentZoom < zoomRange.min || currentZoom >= zoomRange.max)) {
      setOverlayStates((prev) => ({
        ...prev,
        "ins-rgph2024": {
          ...(prev["ins-rgph2024"] ?? { visible: true, opacity: insOverlayOpacity }),
          loadState: "scale-blocked",
          error: `Passez à l’échelle z${zoomRange.min}–${zoomRange.max - 0.1} pour afficher les statistiques ${adminLevelFr(activeLevel)}`,
        },
      }));
      recordMapInteraction({ interaction: "indicator-change", zoomBand: `z${Math.floor(currentZoom)}`, overlayId: "ins-rgph2024", outcome: "blocked" });
      return;
    }

    const sourceId = `stage2-${activeLevel}`;
    const thematicLayerId = `ins-${activeLevel}-fill`;
    let finalized = false;
    let renderTimeout = 0;
    const detachReadinessListeners = () => {
      map.off("sourcedata", handleSourceData);
      map.off("idle", handleIdle);
      map.off("render", finalizeReady);
    };
    const finalizeReady = () => {
      const layerExists = Boolean(map.getLayer(thematicLayerId));
      const layerVisible = layerExists
        && map.getLayoutProperty(thematicLayerId, "visibility") !== "none";
      const renderedFeatures = layerVisible
        ? map.queryRenderedFeatures({ layers: [thematicLayerId] })
        : [];
      const hasJoinedFeature = renderedFeatures.some((feature) => hasInsValue(activeInsData?.values, feature.properties?.code));
      if (
        finalized
        || generation !== insRequestGenerationRef.current
        || !overlayStatesRef.current["ins-rgph2024"]?.visible
        || !map.isSourceLoaded(sourceId)
        || !layerVisible
        || !hasJoinedFeature
      ) return;
      finalized = true;
      window.clearTimeout(renderTimeout);
      detachReadinessListeners();
      setOverlayStates((prev) => ({
        ...prev,
        "ins-rgph2024": {
          ...(prev["ins-rgph2024"] ?? { visible: true, opacity: insOverlayOpacity }),
          loadState: "rendered",
          error: undefined,
        },
      }));
      recordMapInteraction({ interaction: "indicator-change", zoomBand: `z${Math.floor(map.getZoom())}`, overlayId: "ins-rgph2024", outcome: "rendered" });
    };
    const handleSourceData = (event: MapSourceDataEvent) => {
      if (event.sourceId === sourceId && event.isSourceLoaded) finalizeReady();
    };
    const handleIdle = () => finalizeReady();

    finalizeReady();
    if (!finalized) {
      map.on("sourcedata", handleSourceData);
      map.on("idle", handleIdle);
      map.once("render", finalizeReady);
      renderTimeout = window.setTimeout(() => {
        if (finalized || generation !== insRequestGenerationRef.current || !overlayStatesRef.current["ins-rgph2024"]?.visible) return;
        finalized = true;
        detachReadinessListeners();
        // A slow GPU can miss the rendered-feature check while the choropleth is
        // drawn. Fall back to the loaded tiles before reporting a failure.
        const sourceLayer = `stage2-${activeLevel === "governorate" ? "governorates" : activeLevel === "delegation" ? "delegations" : "imadas"}`;
        const values = activeInsData?.values ?? {};
        const joined = Boolean(map.getLayer(thematicLayerId))
          && map.getLayoutProperty(thematicLayerId, "visibility") !== "none"
          && map.querySourceFeatures(sourceId, { sourceLayer }).some((feature) => hasInsValue(values, feature.properties?.code));
        setOverlayStates((prev) => ({
          ...prev,
          "ins-rgph2024": {
            ...(prev["ins-rgph2024"] ?? { visible: true, opacity: insOverlayOpacity }),
            loadState: joined ? "rendered" : "failed",
            error: joined ? undefined : `Aucune zone ${adminLevelFr(activeLevel)} correspondante affichée en moins de 4 secondes`,
          },
        }));
      }, 4_000);
    }
    return () => {
      window.clearTimeout(renderTimeout);
      detachReadinessListeners();
    };
  }, [activeInsData?.values, activeInsStyle, currentZoom, insOverlayOpacity, insOverlayVisible, insRequestGenerationRef, mapRef, mapState, maskState, overlayStatesRef, setOverlayStates]);
}
