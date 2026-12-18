import { useEffect, useRef } from "react";
import type { Map, MapMouseEvent } from "maplibre-gl";
import type { InteractionMode } from "../components/SpatialToolRail";
import type { InspectedFeature, LoadState, OverlayState, RasterEvidenceSummary } from "../types/overlay";
import { inspectableRaster, interpretRasterPoint, type RasterPointResponse } from "../map/rasterInspection";
import { rasterPointInspection } from "../map/featureInspection";

export interface UseRasterPointInspectionOptions {
  mapRef: React.RefObject<Map | null>;
  mapState: LoadState;
  rasterUrl: string;
  rasterEvidenceList: RasterEvidenceSummary[];
  interactionModeRef: React.RefObject<InteractionMode>;
  overlayStatesRef: React.RefObject<Record<string, OverlayState>>;
  onInspect: (feature: InspectedFeature) => void;
  setMessage: (message: string) => void;
}

/** In "inspect" mode, sample every visible governed raster at the clicked point. */
export function useRasterPointInspection({
  mapRef,
  mapState,
  rasterUrl,
  rasterEvidenceList,
  interactionModeRef,
  overlayStatesRef,
  onInspect,
  setMessage,
}: UseRasterPointInspectionOptions): void {
  const rasterInspectionController = useRef<AbortController | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    const inspect = (event: MapMouseEvent) => {
      if (interactionModeRef.current !== "inspect") return;
      const active = rasterEvidenceList.filter((metadata) => inspectableRaster(metadata) && overlayStatesRef.current[metadata.overlay_id]?.visible);
      if (active.length === 0) return;
      rasterInspectionController.current?.abort();
      const controller = new AbortController();
      rasterInspectionController.current = controller;
      const longitude = event.lngLat.lng;
      const latitude = event.lngLat.lat;
      void Promise.all(active.map(async (metadata) => {
        const response = await fetch(`${rasterUrl}/cog/point/${longitude},${latitude}?artifact=${encodeURIComponent(metadata.artifact_id)}`, { signal: controller.signal });
        if (!response.ok) throw new Error(`${metadata.name}: HTTP ${response.status}`);
        return interpretRasterPoint(metadata, await response.json() as RasterPointResponse);
      })).then((values) => {
        if (controller.signal.aborted) return;
        onInspect(rasterPointInspection(longitude, latitude, values));
      }).catch((error) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) setMessage("Échantillonnage raster temporairement indisponible");
      });
    };
    map.on("click", inspect);
    return () => { map.off("click", inspect); rasterInspectionController.current?.abort(); };
  }, [interactionModeRef, mapRef, mapState, onInspect, overlayStatesRef, rasterEvidenceList, rasterUrl, setMessage]);
}
