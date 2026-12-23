import type { ErrorEvent, Map, MapSourceDataEvent } from "maplibre-gl";
import type { AdminLevel } from "../types/admin";
import { adminLevels } from "../types/admin";
import type { LoadState, OverlayState } from "../types/overlay";
import { clearSatellitePreflight } from "../satellitePreflight";
import { recordTelemetry } from "../telemetry";
import { isBasemapSource } from "./basemap";
import { rasterOverlayId } from "./rasterLayers";
import { ROAD_SOURCE_IDS } from "./roads";

export const MASK_UNAVAILABLE_MESSAGE = "Contour national non disponible sur ce serveur ; la carte reste utilisable";

type SetState<T> = React.Dispatch<React.SetStateAction<T>>;

export interface SourceLifecycleContext {
  rasterSourceIds: React.RefObject<Record<string, string>>;
  satelliteSourceId: React.RefObject<string | null>;
  satellitePreflightOk: React.RefObject<boolean>;
  setContextState: SetState<LoadState>;
  setOverlayStates: SetState<Record<string, OverlayState>>;
  setMessage: (message: string) => void;
  setSatelliteState: SetState<LoadState>;
  setMaskState: SetState<LoadState>;
  setMapState: SetState<LoadState>;
  setAdminStates: SetState<Record<AdminLevel, LoadState>>;
}

/**
 * Per-source MapLibre error and data events: each governed source reports its
 * own truthful state, cancelled requests are ignored, and one failing source
 * never masks healthy ones.
 */
export function registerSourceLifecycle(map: Map, ctx: SourceLifecycleContext): void {
  map.on("error", (event: ErrorEvent) => {
    // Panning, zooming and switching layers cancel obsolete requests. They
    // must not invalidate healthy basemaps, roads or administrative layers.
    if ((event.error as { name?: string } | undefined)?.name === "AbortError" || /\b(?:aborterror|aborted)\b/i.test(event.error?.message ?? "")) return;
    const sourceId = (event as ErrorEvent & { sourceId?: string }).sourceId ?? "";
    // MapLibre draws no frame after a failed tile. When that was the last
    // outstanding request, `idle` would never fire and the healthy layers
    // waiting for it would stay "loading".
    if (sourceId) map.triggerRepaint();
    if (isBasemapSource(sourceId)) {
      ctx.setContextState("failed");
    }
    const rasterId = rasterOverlayId(sourceId);
    if (rasterId && ctx.rasterSourceIds.current[rasterId] === sourceId) {
      const rasterError = event.error?.message ?? "Échec du chargement d’une tuile raster";
      const requestWasCancelled = (event.error as { name?: string } | undefined)?.name === "AbortError" || /\b(?:aborterror|aborted)\b/i.test(rasterError);
      if (!requestWasCancelled) {
        ctx.setOverlayStates((prev) => ({
          ...prev,
          [rasterId]: {
            ...(prev[rasterId] ?? { visible: true, opacity: 0.7 }),
            loadState: "failed",
            error: rasterError,
          },
        }));
        ctx.setMessage(`Couche raster indisponible : ${rasterError}`);
        recordTelemetry("layer.error", { overlay_id: rasterId, error: rasterError });
      }
    }
    if (sourceId === ctx.satelliteSourceId.current) {
      ctx.setSatelliteState("failed");
      ctx.satellitePreflightOk.current = false;
      clearSatellitePreflight();
      recordTelemetry("satellite.error", { error: event.error?.message ?? "tile failure" });
      ctx.setMessage("L’imagerie satellite n’a pas pu être chargée ; la carte reste disponible");
    }
    if (ROAD_SOURCE_IDS.includes(sourceId as (typeof ROAD_SOURCE_IDS)[number])) {
      ctx.setOverlayStates((prev) => ({
        ...prev,
        roads: {
          ...(prev.roads ?? { visible: true, opacity: 0.86 }),
          loadState: "failed",
          error: event.error?.message ?? "Échec du chargement du réseau routier",
        },
      }));
      recordTelemetry("roads.error", { error: event.error?.message ?? "tile failure" });
    }
    if (sourceId === "tunisia-mask") {
      ctx.setMaskState("unavailable");
      ctx.setMessage(MASK_UNAVAILABLE_MESSAGE);
    }
    const level = sourceId.replace("stage2-", "") as AdminLevel;
    if (adminLevels.includes(level)) {
      ctx.setAdminStates((curr) => ({ ...curr, [level]: "failed" }));
    }
  });

  map.on("sourcedata", (event: MapSourceDataEvent) => {
    if (isBasemapSource(event.sourceId) && event.isSourceLoaded) {
      ctx.setContextState("ready");
    }
    const rasterId = rasterOverlayId(event.sourceId);
    if (rasterId && ctx.rasterSourceIds.current[rasterId] === event.sourceId && event.isSourceLoaded) {
      ctx.setOverlayStates((prev) => {
        if (
          !prev[rasterId]?.visible
          || prev[rasterId]?.loadState === "ready"
          || prev[rasterId]?.loadState === "rendered"
          || prev[rasterId]?.loadState === "failed"
        ) return prev;
        return {
          ...prev,
          [rasterId]: {
            ...(prev[rasterId] ?? { visible: true, opacity: 0.7 }),
            loadState: "rendered",
            error: undefined,
          },
        };
      });
    }
    if (event.sourceId === "overture-buildings" && event.isSourceLoaded) {
      ctx.setOverlayStates((prev) => {
        if (!prev["overture-buildings"]?.visible || prev["overture-buildings"]?.loadState === "failed") return prev;
        return { ...prev, "overture-buildings": { ...prev["overture-buildings"], loadState: "rendered", error: undefined } };
      });
    }
    if (ROAD_SOURCE_IDS.includes(event.sourceId as (typeof ROAD_SOURCE_IDS)[number]) && event.isSourceLoaded) {
      ctx.setOverlayStates((prev) => {
        if (!prev.roads?.visible || prev.roads.loadState === "failed") return prev;
        return { ...prev, roads: { ...prev.roads, loadState: "rendered", error: undefined } };
      });
    }
    // Satellite readiness is finalized on MapLibre `idle`, after all tiles
    // required by the current viewport have settled. A transient sourcedata
    // event alone is not sufficient visible-evidence proof.
    if (event.sourceId === "tunisia-mask" && event.isSourceLoaded) {
      const order = map.getStyle().layers?.map((layer) => layer.id) ?? [];
      const maskIndex = order.indexOf("tunisia-mask-fill");
      const satelliteIndex = order.indexOf("satellite-context");
      const insIndex = order.indexOf("anchor-ins-thematic");
      const correctlyOrdered = maskIndex >= 0 && insIndex > maskIndex && (satelliteIndex < 0 || satelliteIndex < maskIndex);
      if (correctlyOrdered) {
        // MapLibre also calls a source that failed to load "loaded".
        ctx.setMaskState((current) => current === "unavailable" ? current : "ready");
      } else {
        ctx.setMaskState("failed");
        ctx.setMapState("failed");
        ctx.setMessage("L’ordre des couches du masque tunisien est invalide");
      }
    }

    if (event.sourceId?.startsWith("stage2-") && event.isSourceLoaded) {
      const level = event.sourceId.replace("stage2-", "") as AdminLevel;
      if (adminLevels.includes(level)) {
        ctx.setAdminStates((curr) => {
          // A source of empty tiles is "loaded" too: keep what the probe found.
          if (curr[level] === "failed" || curr[level] === "unavailable") return curr;
          return { ...curr, [level]: "ready" };
        });
      }
    }

  });
}
