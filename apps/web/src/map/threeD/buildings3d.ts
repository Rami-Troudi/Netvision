import type maplibregl from "maplibre-gl";

export const BUILDING_SOURCE_ID = "overture-buildings";
export const BUILDING_SOURCE_LAYER = "buildings-v1";
export const BUILDING_EXTRUSION_LAYER_ID = "overture-buildings-extrusion";
export const BUILDING_FILL_LAYER_ID = "overture-buildings-fill";
export const BUILDING_LINE_LAYER_ID = "overture-buildings-line";

export function installBuildingLayers(map: maplibregl.Map, martinBaseUrl?: string): void {
  const baseUrl = martinBaseUrl && martinBaseUrl.trim().length > 0 ? martinBaseUrl : "/tiles/vector";
  if (!map.getSource(BUILDING_SOURCE_ID)) {
    map.addSource(BUILDING_SOURCE_ID, {
      type: "vector",
      tiles: [baseUrl + "/buildings-v1/{z}/{x}/{y}?rev=overture-buildings-2026-08-19.0"],
      minzoom: 15,
      maxzoom: 22,
    });
  }
  if (!map.getLayer(BUILDING_FILL_LAYER_ID)) {
    map.addLayer({
      id: BUILDING_FILL_LAYER_ID, type: "fill", source: BUILDING_SOURCE_ID, "source-layer": BUILDING_SOURCE_LAYER,
      minzoom: 15, maxzoom: 22, layout: { visibility: "none" },
      paint: { "fill-color": "#f97316", "fill-opacity": 0.22 },
    });
  }
  if (!map.getLayer(BUILDING_LINE_LAYER_ID)) {
    map.addLayer({
      id: BUILDING_LINE_LAYER_ID, type: "line", source: BUILDING_SOURCE_ID, "source-layer": BUILDING_SOURCE_LAYER,
      minzoom: 15, maxzoom: 22, layout: { visibility: "none" },
      paint: { "line-color": "#c2410c", "line-width": 0.7, "line-opacity": 0.85 },
    });
  }
  installBuildingExtrusionLayer(map, martinBaseUrl);
}

export function installBuildingExtrusionLayer(map: maplibregl.Map, martinBaseUrl?: string): void {
  const baseUrl = martinBaseUrl && martinBaseUrl.trim().length > 0 ? martinBaseUrl : "/tiles/vector";
  if (!map.getSource(BUILDING_SOURCE_ID)) {
    map.addSource(BUILDING_SOURCE_ID, {
      type: "vector",
      tiles: [`${baseUrl}/buildings-v1/{z}/{x}/{y}?rev=overture-buildings-2026-08-19.0`],
      minzoom: 15,
      maxzoom: 22,
    });
  }

  if (!map.getLayer(BUILDING_EXTRUSION_LAYER_ID)) {
    // Insert before label layers if possible, otherwise at top
    const beforeId = map.getLayer("roads-major-label")
      ? "roads-major-label"
      : map.getLayer("sector-context-boundaries")
        ? "sector-context-boundaries"
        : undefined;

    map.addLayer(
      {
        id: BUILDING_EXTRUSION_LAYER_ID,
        type: "fill-extrusion",
        source: BUILDING_SOURCE_ID,
        "source-layer": BUILDING_SOURCE_LAYER,
        minzoom: 15,
        maxzoom: 24,
        layout: {
          visibility: "none",
        },
        paint: {
          "fill-extrusion-color": [
            "case",
            ["boolean", ["feature-state", "hover"], false],
            "#f97316",
            "#cbd5e1",
          ],
          "fill-extrusion-height": 7.0,
          "fill-extrusion-base": [
            "coalesce",
            ["get", "min_height"],
            0,
          ],
          "fill-extrusion-opacity": 0.72,
        },
      },
      beforeId
    );
  }
}

export function syncBuildingLayersForMode(
  map: maplibregl.Map,
  is3D: boolean,
  buildingsOverlayEnabled: boolean,
  opacity = 0.72
): void {
  if (!map.getLayer(BUILDING_EXTRUSION_LAYER_ID)) return;

  if (!buildingsOverlayEnabled) {
    if (map.getLayer(BUILDING_FILL_LAYER_ID)) map.setLayoutProperty(BUILDING_FILL_LAYER_ID, "visibility", "none");
    if (map.getLayer(BUILDING_LINE_LAYER_ID)) map.setLayoutProperty(BUILDING_LINE_LAYER_ID, "visibility", "none");
    map.setLayoutProperty(BUILDING_EXTRUSION_LAYER_ID, "visibility", "none");
    return;
  }

  if (is3D) {
    // In 3D: show extrusion, hide 2D fill/line to avoid z-fighting
    if (map.getLayer(BUILDING_FILL_LAYER_ID)) map.setLayoutProperty(BUILDING_FILL_LAYER_ID, "visibility", "none");
    if (map.getLayer(BUILDING_LINE_LAYER_ID)) map.setLayoutProperty(BUILDING_LINE_LAYER_ID, "visibility", "none");
    map.setLayoutProperty(BUILDING_EXTRUSION_LAYER_ID, "visibility", "visible");
    map.setPaintProperty(BUILDING_EXTRUSION_LAYER_ID, "fill-extrusion-opacity", Math.max(0.1, Math.min(1.0, opacity)));
  } else {
    // In 2D: show 2D fill/line, hide extrusion
    if (map.getLayer(BUILDING_FILL_LAYER_ID)) map.setLayoutProperty(BUILDING_FILL_LAYER_ID, "visibility", "visible");
    if (map.getLayer(BUILDING_LINE_LAYER_ID)) map.setLayoutProperty(BUILDING_LINE_LAYER_ID, "visibility", "visible");
    map.setLayoutProperty(BUILDING_EXTRUSION_LAYER_ID, "visibility", "none");
  }
}
