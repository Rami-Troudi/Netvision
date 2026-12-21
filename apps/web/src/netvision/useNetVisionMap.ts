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
      window.__NETVISION_MAP__ = instance;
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

/** Small label next to the pointer over a cell dot: name and recommended action. */
export function useHoverLabel(map: Map | null, layerId: string, describe: (id: string) => string | null) {
  const describeRef = useRef(describe);
  useEffect(() => {
    describeRef.current = describe;
  }, [describe]);
  useEffect(() => {
    if (!map) return;
    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10, className: "nv-popup" });
    const move = (e: maplibregl.MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.id;
      const text = typeof id === "string" ? describeRef.current(id) : null;
      if (!text) return;
      popup.setLngLat(e.lngLat).setText(text).addTo(map);
    };
    const leave = () => popup.remove();
    map.on("mousemove", layerId, move);
    map.on("mouseleave", layerId, leave);
    map.on("click", layerId, leave);
    return () => {
      map.off("click", layerId, leave);
      map.off("mousemove", layerId, move);
      map.off("mouseleave", layerId, leave);
      popup.remove();
    };
  }, [map, layerId]);
}
