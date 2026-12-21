import { useEffect, useMemo, useRef } from "react";
import type { GeoJSONSource, Map, MapLayerMouseEvent } from "maplibre-gl";

import type { AppTheme } from "../theme";
import type { MapMode } from "../types/overlay";
import { mapSurface } from "../map/orangeMapPalette";
import { CELL_STATE_MAP_COLORS, sectorPolygon } from "./radioModel";
import { recommendationPoints, type V3CellDetail, type V3Recommendation } from "./v3Model";

const SOURCE_POINTS = "v3-recos";
const SOURCE_FOCUS = "v3-focus";
export const V3_LAYERS = {
  points: "v3-recos-points",
  focusFill: "v3-focus-fill",
  focusLine: "v3-focus-line",
  links: "v3-focus-links",
} as const;

/** Wedges for the selected cell and its helper cells, using the recorded azimuth. */
export function focusFeatures(detail: V3CellDetail | null) {
  if (!detail) return { type: "FeatureCollection" as const, features: [] };
  const { config } = detail;
  const center: [number, number] = [config.longitude, config.latitude];
  const features: Array<Record<string, unknown>> = [
    {
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [sectorPolygon(center, config.azimuth_deg, 420, 65)] },
      properties: { role: "cell" },
    },
  ];
  for (const helper of detail.helpers) {
    const hc: [number, number] = [helper.longitude, helper.latitude];
    features.push({
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [sectorPolygon(hc, helper.azimuth_deg, 360, 65)] },
      properties: { role: "helper" },
    });
    if (helper.site_id !== config.site_id) {
      features.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: [center, hc] },
        properties: { role: "link" },
      });
    }
  }
  return { type: "FeatureCollection" as const, features };
}

/**
 * Draws V3 recommendations (P0 red, P1 orange) and, for the selected cell, its
 * real-azimuth wedge plus the helper cells the recommended action relies on.
 */
export function useV3MapLayers(
  map: Map | null,
  active: boolean,
  items: V3Recommendation[],
  detail: V3CellDetail | null,
  onSelect: (cellKey: string) => void,
  mapMode: MapMode,
  theme: AppTheme,
) {
  const surface = mapSurface(mapMode, theme);
  const points = useMemo(() => recommendationPoints(items), [items]);
  const focus = useMemo(() => focusFeatures(detail), [detail]);
  const selectRef = useRef(onSelect);
  useEffect(() => {
    selectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    if (!map) return;
    const remove = () => {
      for (const id of Object.values(V3_LAYERS)) if (map.getLayer(id)) map.removeLayer(id);
      for (const id of [SOURCE_POINTS, SOURCE_FOCUS]) if (map.getSource(id)) map.removeSource(id);
    };
    if (!active) {
      remove();
      return;
    }
    const colors = CELL_STATE_MAP_COLORS[surface];
    const outline = surface === "dark" ? "#000000" : "#ffffff";
    const ink = surface === "dark" ? "#ffffff" : "#000000";
    const ensure = () => {
      if (!map.isStyleLoaded()) {
        // Sources still loading (for example during a flyTo): retry once idle.
        map.once("idle", ensure);
        return;
      }
      const ps = map.getSource(SOURCE_POINTS) as GeoJSONSource | undefined;
      if (ps) ps.setData(points);
      else map.addSource(SOURCE_POINTS, { type: "geojson", data: points });
      const fs = map.getSource(SOURCE_FOCUS) as GeoJSONSource | undefined;
      if (fs) fs.setData(focus as never);
      else map.addSource(SOURCE_FOCUS, { type: "geojson", data: focus as never });
      if (!map.getLayer(V3_LAYERS.focusFill)) {
        map.addLayer({
          id: V3_LAYERS.focusFill,
          type: "fill",
          source: SOURCE_FOCUS,
          filter: ["==", ["geometry-type"], "Polygon"],
          paint: {
            "fill-color": ["match", ["get", "role"], "cell", colors.congested, colors.healthy],
            "fill-opacity": 0.55,
          },
        });
        map.addLayer({
          id: V3_LAYERS.focusLine,
          type: "line",
          source: SOURCE_FOCUS,
          filter: ["==", ["geometry-type"], "Polygon"],
          paint: { "line-color": ink, "line-width": 2 },
        });
        map.addLayer({
          id: V3_LAYERS.links,
          type: "line",
          source: SOURCE_FOCUS,
          filter: ["==", ["geometry-type"], "LineString"],
          paint: { "line-color": ink, "line-width": 2, "line-dasharray": [2, 2] },
        });
      }
      if (!map.getLayer(V3_LAYERS.points)) {
        map.addLayer({
          id: V3_LAYERS.points,
          type: "circle",
          source: SOURCE_POINTS,
          // Urgent cells are drawn larger and on top, so they stand out from normal ones.
          layout: { "circle-sort-key": ["+", ["get", "users"], ["match", ["get", "priority"], "P0", 1e6, 0]] },
          paint: {
            "circle-color": ["match", ["get", "priority"], "P0", colors.congested, colors.high_load],
            "circle-radius": [
              "interpolate", ["linear"], ["zoom"],
              5, ["match", ["get", "priority"], "P0", 4.5, 3],
              10, ["match", ["get", "priority"], "P0", 7, 5],
              14, ["match", ["get", "priority"], "P0", 9, 7],
            ],
            "circle-stroke-color": outline,
            "circle-stroke-width": 1,
          },
        });
      }
      map.setPaintProperty(V3_LAYERS.points, "circle-color", ["match", ["get", "priority"], "P0", colors.congested, colors.high_load]);
      map.setPaintProperty(V3_LAYERS.points, "circle-stroke-color", outline);
      map.setPaintProperty(V3_LAYERS.focusLine, "line-color", ink);
      map.setPaintProperty(V3_LAYERS.links, "line-color", ink);
    };
    ensure();
    map.on("styledata", ensure);
    return () => {
      map.off("styledata", ensure);
      map.off("idle", ensure);
    };
  }, [map, active, points, focus, surface]);

  useEffect(() => {
    if (!map || !active) return;
    const handle = (event: MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.id;
      if (typeof id === "string") selectRef.current(id);
    };
    const enter = () => { map.getCanvas().style.cursor = "pointer"; };
    const leave = () => { map.getCanvas().style.cursor = ""; };
    map.on("click", V3_LAYERS.points, handle);
    map.on("mouseenter", V3_LAYERS.points, enter);
    map.on("mouseleave", V3_LAYERS.points, leave);
    return () => {
      map.off("click", V3_LAYERS.points, handle);
      map.off("mouseenter", V3_LAYERS.points, enter);
      map.off("mouseleave", V3_LAYERS.points, leave);
    };
  }, [map, active]);
}
