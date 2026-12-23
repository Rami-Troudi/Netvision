import type { Map } from "maplibre-gl";
import type { OverlayState } from "../types/overlay";
import { TECHNICAL_VECTOR_FIXTURE } from "../overlay/fixtures";
import { ADMIN_SELECTION_OVERLAYS } from "../territorialSelection";
import { PLAN_GROUND } from "./orangeMapPalette";
import { installBuildingLayers, installTerrainSource } from "./threeD";
import { addAdminLabelLevel, addInsThematicAdminLevel, addNormalAdminLevel, addSelectionAdminLevel } from "./adminLayers";

export interface BaseLayerOptions {
  apiUrl: string;
  martinUrl: string;
  rasterUrl: string;
  diagnosticsEnabled: boolean;
  /** Territory (atlas) presentation is active at install time. */
  territoryMode: boolean;
  buildingsAvailable: boolean;
  overlayStates: Record<string, OverlayState>;
}

/**
 * Install the Smart CapEx anchor stack and the base national layers on top of
 * the loaded basemap style. Pure MapLibre wiring: readiness, probes and the
 * national mask ring cache stay with the caller.
 */
export function installBaseLayers(map: Map, options: BaseLayerOptions): void {
  // Deterministic Z-Ordering: Smart-CapEx Anchor System
  // 1. Basemap -> 2. Satellite -> 3. Rasters -> 4. Mask -> 5. INS Thematic -> 6. Admin -> 7. Points -> 8. Selection
  // Neutral geographic context keeps Tunisia legible without erasing its neighbours.
  for (const layer of map.getStyle().layers ?? []) {
    if (layer.type === "background") {
      map.setPaintProperty(layer.id, "background-color", PLAN_GROUND);
      map.setPaintProperty(layer.id, "background-opacity", 1);
    }
  }

  map.addSource("smart-capex-anchors", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer({ id: "anchor-satellite", type: "line", source: "smart-capex-anchors" });
  map.addLayer({ id: "anchor-rasters", type: "line", source: "smart-capex-anchors" });
  map.addLayer({ id: "anchor-mask", type: "line", source: "smart-capex-anchors" });
  map.addLayer({ id: "anchor-ins-thematic", type: "line", source: "smart-capex-anchors" });
  map.addLayer({ id: "anchor-admin", type: "line", source: "smart-capex-anchors" });
  map.addLayer({ id: "anchor-deck-points", type: "line", source: "smart-capex-anchors" });
  map.addLayer({ id: "anchor-selection", type: "line", source: "smart-capex-anchors" });

  if (options.buildingsAvailable) {
    installBuildingLayers(map, options.martinUrl);
  }

  map.addSource("territory-canvas", {
    type: "geojson",
    data: { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]]] } },
  });
  map.addLayer({
    id: "territory-canvas-fill", type: "fill", source: "territory-canvas",
    layout: { visibility: options.territoryMode ? "visible" : "none" },
    paint: { "fill-color": "#ffffff", "fill-opacity": 1 },
  }, "anchor-satellite");

  installTerrainSource(map, options.rasterUrl);
  // Outside-Tunisia Inverted Mask (above rasters/satellite, below admin/INS).
  map.addSource("tunisia-mask", {
    type: "geojson",
    data: `${options.apiUrl}/v1/evidence/tunisia-mask`,
  });
  map.addLayer(
    {
      id: "tunisia-mask-fill",
      type: "fill",
      source: "tunisia-mask",
      paint: {
        "fill-color": "#f8fafc",
        "fill-opacity": 0.58,
      },
    },
    "anchor-ins-thematic",
  );
  map.addSource("tunisia-boundary", {
    type: "geojson",
    data: `${options.apiUrl}/v1/evidence/tunisia-boundary`,
  });
  map.addLayer(
    {
      id: "tunisia-national-outline",
      type: "line",
      source: "tunisia-boundary",
      paint: {
        "line-color": "#7c2d12",
        "line-width": ["interpolate", ["linear"], ["zoom"], 4, 1.8, 9, 3],
        "line-opacity": 0.9,
      },
    },
    "anchor-deck-points",
  );

  // 3. Technical Vector Area Fixture Layers
  if (options.diagnosticsEnabled) {
    map.addSource("technical-vector-fixture", {
    type: "geojson",
    data: TECHNICAL_VECTOR_FIXTURE,
    });
    map.addLayer(
    {
      id: "technical-vector-fill",
      type: "fill",
      source: "technical-vector-fixture",
      minzoom: 5,
      maxzoom: 16,
      layout: { visibility: "none" },
      paint: {
        "fill-color": [
          "match",
          ["get", "category"],
          "Category A", "#c2410c",
          "#fb923c",
        ],
        "fill-opacity": 0.15,
      },
    },
    "anchor-admin",
  );
    map.addLayer(
    {
      id: "technical-vector-line",
      type: "line",
      source: "technical-vector-fixture",
      minzoom: 5,
      maxzoom: 16,
      layout: { visibility: "none" },
      paint: {
        "line-color": [
          "match",
          ["get", "category"],
          "Category A", "#c2410c",
          "#fb923c",
        ],
        "line-width": 2,
        "line-dasharray": [3, 2],
        "line-opacity": 0.85,
      },
    },
    "anchor-admin",
    );
  }

  // 4. Dedicated INS Thematic Fill Layers (independent from base admin lines)
  addNormalAdminLevel(map, options.martinUrl, "governorate", 0, 24, "#8f3b1f", ["interpolate", ["linear"], ["zoom"], 3, 1.8, 7, 2.2, 12, 2.6, 24, 3.2], 0.95, "anchor-deck-points", options.overlayStates["admin-governorates"]?.visible ?? true, 8);
  addNormalAdminLevel(map, options.martinUrl, "delegation", 5, 24, "#a44a4a", ["interpolate", ["linear"], ["zoom"], 5, 0.8, 9, 1.0, 14, 1.3, 24, 1.6], 0.92, "anchor-deck-points", options.overlayStates["admin-delegations"]?.visible ?? true, 11);
  addNormalAdminLevel(map, options.martinUrl, "imada", 8, 24, "#b27a1a", ["interpolate", ["linear"], ["zoom"], 8, 0.6, 12, 0.7, 16, 0.85, 24, 1.0], 0.88, "anchor-deck-points", options.overlayStates["admin-imadas"]?.visible ?? true, 14, [1, 1.5]);
  addAdminLabelLevel(map, options.apiUrl, "governorate", 0, 6, "anchor-deck-points");
  addAdminLabelLevel(map, options.apiUrl, "delegation", 6, 9, "anchor-deck-points");
  addAdminLabelLevel(map, options.apiUrl, "imada", 9, 24, "anchor-deck-points");
  if (options.territoryMode) {
    for (const { id, level } of ADMIN_SELECTION_OVERLAYS) {
      map.setLayoutProperty(`${level}-label`, "visibility", options.overlayStates[id]?.visible ? "visible" : "none");
    }
    map.doubleClickZoom.disable();
  }

  addInsThematicAdminLevel(map, "governorate", 0, 8, "anchor-admin");
  addInsThematicAdminLevel(map, "delegation", 5, 12, "anchor-admin");
  addInsThematicAdminLevel(map, "imada", 5, 24, "anchor-admin");



  // 5. Selection / Highlight Layers
  addSelectionAdminLevel(map, "governorate");
  addSelectionAdminLevel(map, "delegation");
  addSelectionAdminLevel(map, "imada");
  map.addSource("territory-focus", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: "territory-focus-scrim", type: "fill", source: "territory-focus",
    filter: ["==", ["get", "role"], "context"],
    paint: { "fill-color": options.territoryMode ? "#eef0f2" : "#ffffff", "fill-opacity": options.territoryMode ? 0.86 : 0.42 },
  }, "anchor-selection");
  map.addLayer({
    id: "territory-focus-halo", type: "line", source: "territory-focus",
    filter: ["==", ["get", "role"], "focus"],
    paint: { "line-color": "#ffffff", "line-width": 7, "line-opacity": 0.95 },
  });
  map.addLayer({
    id: "territory-focus-outline", type: "line", source: "territory-focus",
    filter: ["==", ["get", "role"], "focus"],
    paint: { "line-color": "#f16e00", "line-width": 3, "line-opacity": 1 },
  });
}
