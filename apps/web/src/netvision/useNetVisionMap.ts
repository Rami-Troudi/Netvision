import { useEffect, useRef, useState, type RefObject } from "react";
import * as maplibregl from "maplibre-gl";
import type { Map } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-csp-worker.js?url";
import "maplibre-gl/dist/maplibre-gl.css";

import type { AppTheme } from "../theme";
import { TUNISIA_BOUNDS } from "../types/admin";
import { basemapStyle, type NvBasemap } from "./netvisionModel";

/** Only the plain view changes with the theme. */
function styleIdentity(mode: NvBasemap, theme: AppTheme): string {
  return mode === "neutral" ? `neutral:${theme}` : mode;
}

/**
 * One MapLibre map with only a basemap: Plan, Satellite or a plain grey view.
 * Overlays re-add themselves on `styledata`, so switching the basemap keeps them.
 */
export function useNetVisionMap(
  container: RefObject<HTMLDivElement | null>,
  mode: NvBasemap,
  theme: AppTheme,
  planStyleUrl: string,
  satelliteUrl: string,
): Map | null {
  const [map, setMap] = useState<Map | null>(null);
  const styleKey = useRef<string | null>(null);

  useEffect(() => {
    if (!container.current) return;
    maplibregl.setWorkerUrl(workerUrl);
    const instance = new maplibregl.Map({
      container: container.current,
      style: basemapStyle(mode, theme, planStyleUrl, satelliteUrl),
      bounds: TUNISIA_BOUNDS,
      fitBoundsOptions: { padding: 24 },
      renderWorldCopies: false,
      attributionControl: false,
      locale: {
        "NavigationControl.ZoomIn": "Zoom avant",
        "NavigationControl.ZoomOut": "Zoom arrière",
        "NavigationControl.ResetBearing": "Remettre le nord en haut",
        "AttributionControl.ToggleAttribution": "Afficher ou masquer les sources",
        "Map.Title": "Carte NetVision",
      },
    });
    styleKey.current = styleIdentity(mode, theme);
    instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    instance.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(container.current);
    instance.once("load", () => {
      // Keep the sources behind the (i) button so they never cover the controls.
      container.current?.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
      setMap(instance);
    });
    return () => {
      observer.disconnect();
      instance.remove();
      setMap(null);
    };
    // The map is created once; basemap changes go through setStyle below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [container]);

  useEffect(() => {
    if (!map) return;
    const key = styleIdentity(mode, theme);
    if (styleKey.current === key) return;
    styleKey.current = key;
    map.setStyle(basemapStyle(mode, theme, planStyleUrl, satelliteUrl));
  }, [map, mode, theme, planStyleUrl, satelliteUrl]);

  return map;
}
