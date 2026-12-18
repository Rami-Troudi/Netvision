import { useEffect, useMemo, useRef } from "react";
import type { GeoJSONSource, Map, MapLayerMouseEvent } from "maplibre-gl";

import type { ExpressionSpecification } from "maplibre-gl";

import type { AppTheme } from "../theme";
import type { MapMode } from "../types/overlay";
import { mapSurface } from "../map/orangeMapPalette";
import { CELL_STATE_MAP_COLORS, cellPointFeatures, sectorFeatures, type RadioCell } from "./radioModel";

export type RadioMapMode = "sectors" | "heatmap";

const SOURCE_POINTS = "radio-cells";
const SOURCE_SECTORS = "radio-sectors";
export const RADIO_LAYERS = {
  heatmap: "radio-cells-heatmap",
  points: "radio-cells-points",
  sectors: "radio-sectors-fill",
  sectorOutline: "radio-sectors-outline",
  selected: "radio-sectors-selected",
} as const;
const SECTOR_MIN_ZOOM = 11.5;

/** Colour by cell state, using the Orange data-display colours for the map surface. */
export function stateColorExpression(surface: "light" | "dark"): ExpressionSpecification {
  const c = CELL_STATE_MAP_COLORS[surface];
  return ["match", ["get", "state"],
    "congested", c.congested, "high_load", c.high_load, "watch", c.watch, "healthy", c.healthy, c.no_data];
}

/** ODS sequential ramp on one hue (orange), from transparent to the accessible orange. */
const HEATMAP_RAMP: Record<"light" | "dark", ExpressionSpecification> = {
  light: ["interpolate", ["linear"], ["heatmap-density"],
    0, "rgba(255,121,0,0)", 0.25, "rgba(255,180,110,0.55)", 0.55, "rgba(255,121,0,0.8)", 0.8, "rgba(241,110,0,0.92)", 1, "rgba(153,61,0,0.95)"],
  dark: ["interpolate", ["linear"], ["heatmap-density"],
    0, "rgba(255,121,0,0)", 0.25, "rgba(153,61,0,0.6)", 0.55, "rgba(241,110,0,0.82)", 0.8, "rgba(255,121,0,0.92)", 1, "rgba(255,200,150,0.98)"],
};

/**
 * Draws the Radio workspace cells with MapLibre: state-coloured cell points at
 * low zoom, schematic sector wedges from zoom 11.5, or a PRB heatmap. Layers
 * are re-added after a basemap style swap and removed when the workspace closes.
 */
export function useRadioMapLayers(
  map: Map | null,
  active: boolean,
  cells: RadioCell[],
  mode: RadioMapMode,
  selectedCellId: string | null,
  onSelectCell: (cellId: string) => void,
  mapMode: MapMode,
  theme: AppTheme,
) {
  const surface = mapSurface(mapMode, theme);
  const points = useMemo(() => cellPointFeatures(cells), [cells]);
  const sectors = useMemo(() => sectorFeatures(cells), [cells]);
  const selectRef = useRef(onSelectCell);
  useEffect(() => {
    selectRef.current = onSelectCell;
  }, [onSelectCell]);

  useEffect(() => {
    if (!map) return;
    const remove = () => {
      for (const id of Object.values(RADIO_LAYERS)) if (map.getLayer(id)) map.removeLayer(id);
      for (const id of [SOURCE_POINTS, SOURCE_SECTORS]) if (map.getSource(id)) map.removeSource(id);
    };
    if (!active) {
      remove();
      return;
    }
    const ensure = () => {
      if (!map.isStyleLoaded()) return;
      const pointSource = map.getSource(SOURCE_POINTS) as GeoJSONSource | undefined;
      if (pointSource) pointSource.setData(points);
      else map.addSource(SOURCE_POINTS, { type: "geojson", data: points });
      const sectorSource = map.getSource(SOURCE_SECTORS) as GeoJSONSource | undefined;
      if (sectorSource) sectorSource.setData(sectors);
      else map.addSource(SOURCE_SECTORS, { type: "geojson", data: sectors });

      if (!map.getLayer(RADIO_LAYERS.heatmap)) {
        map.addLayer({
          id: RADIO_LAYERS.heatmap,
          type: "heatmap",
          source: SOURCE_POINTS,
          paint: {
            "heatmap-weight": ["interpolate", ["linear"], ["get", "prb"], 0, 0, 70, 0.3, 100, 1],
            "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 5, 0.6, 12, 2],
            "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 5, 6, 12, 26],
            "heatmap-opacity": 0.85,
            "heatmap-color": HEATMAP_RAMP[surface],
          },
        });
      }
      if (!map.getLayer(RADIO_LAYERS.points)) {
        map.addLayer({
          id: RADIO_LAYERS.points,
          type: "circle",
          source: SOURCE_POINTS,
          maxzoom: SECTOR_MIN_ZOOM,
          layout: { "circle-sort-key": ["-", 10, ["get", "rank"]] },
          paint: {
            "circle-color": stateColorExpression(surface),
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 5, 1.6, 9, 3.2, 11.5, 5],
            "circle-stroke-color": surface === "dark" ? "#000000" : "#ffffff",
            "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 5, 0, 9, 0.6],
          },
        });
      }
      if (!map.getLayer(RADIO_LAYERS.sectors)) {
        map.addLayer({
          id: RADIO_LAYERS.sectors,
          type: "fill",
          source: SOURCE_SECTORS,
          minzoom: SECTOR_MIN_ZOOM,
          paint: { "fill-color": stateColorExpression(surface), "fill-opacity": 0.8 },
        });
        map.addLayer({
          id: RADIO_LAYERS.sectorOutline,
          type: "line",
          source: SOURCE_SECTORS,
          minzoom: SECTOR_MIN_ZOOM,
          paint: { "line-color": surface === "dark" ? "#000000" : "#ffffff", "line-width": 1 },
        });
        map.addLayer({
          id: RADIO_LAYERS.selected,
          type: "line",
          source: SOURCE_SECTORS,
          minzoom: SECTOR_MIN_ZOOM,
          filter: ["==", ["get", "id"], ""],
          paint: { "line-color": surface === "dark" ? "#ffffff" : "#000000", "line-width": 3 },
        });
      }
      // Repaint for the current surface (theme or basemap changes).
      map.setPaintProperty(RADIO_LAYERS.heatmap, "heatmap-color", HEATMAP_RAMP[surface]);
      map.setPaintProperty(RADIO_LAYERS.points, "circle-color", stateColorExpression(surface));
      map.setPaintProperty(RADIO_LAYERS.points, "circle-stroke-color", surface === "dark" ? "#000000" : "#ffffff");
      map.setPaintProperty(RADIO_LAYERS.sectors, "fill-color", stateColorExpression(surface));
      map.setPaintProperty(RADIO_LAYERS.sectorOutline, "line-color", surface === "dark" ? "#000000" : "#ffffff");
      map.setPaintProperty(RADIO_LAYERS.selected, "line-color", surface === "dark" ? "#ffffff" : "#000000");
      const heat = mode === "heatmap";
      map.setLayoutProperty(RADIO_LAYERS.heatmap, "visibility", heat ? "visible" : "none");
      for (const id of [RADIO_LAYERS.points, RADIO_LAYERS.sectors, RADIO_LAYERS.sectorOutline, RADIO_LAYERS.selected]) {
        map.setLayoutProperty(id, "visibility", heat ? "none" : "visible");
      }
      map.setFilter(RADIO_LAYERS.selected, ["==", ["get", "id"], selectedCellId ?? ""]);
    };
    ensure();
    map.on("styledata", ensure);
    return () => {
      map.off("styledata", ensure);
    };
  }, [map, active, points, sectors, mode, selectedCellId, surface]);

  useEffect(() => {
    if (!map || !active) return;
    const handle = (event: MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.id;
      if (typeof id === "string") selectRef.current(id);
    };
    const enter = () => { map.getCanvas().style.cursor = "pointer"; };
    const leave = () => { map.getCanvas().style.cursor = ""; };
    const layers = [RADIO_LAYERS.points, RADIO_LAYERS.sectors];
    for (const layer of layers) {
      map.on("click", layer, handle);
      map.on("mouseenter", layer, enter);
      map.on("mouseleave", layer, leave);
    }
    return () => {
      for (const layer of layers) {
        map.off("click", layer, handle);
        map.off("mouseenter", layer, enter);
        map.off("mouseleave", layer, leave);
      }
    };
  }, [map, active]);
}
