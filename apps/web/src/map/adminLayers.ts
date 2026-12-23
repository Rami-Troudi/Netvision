import type { ExpressionSpecification, Map } from "maplibre-gl";
import type { AdminLevel } from "../types/admin";

export function addNormalAdminLevel(
  map: Map,
  martinUrl: string,
  level: AdminLevel,
  minzoom: number,
  maxzoom: number,
  color: string,
  width: number | ExpressionSpecification,
  opacity: number,
  beforeId: string,
  visible: boolean,
  sourceMaxzoom: number = 14,
  dasharray?: number[],
) {
  const source = `stage2-${level}`;
  const sourceLayer = `stage2-${level === "governorate" ? "governorates" : level === "delegation" ? "delegations" : "imadas"}`;

  map.addSource(source, {
    type: "vector",
    tiles: [`${martinUrl}/${sourceLayer}/{z}/{x}/{y}`],
    promoteId: "code",
    minzoom: level === "imada" || level === "delegation" ? 5 : minzoom,
    maxzoom: sourceMaxzoom,
  });

  map.addLayer(
    {
      id: `${level}-fill`,
      type: "fill",
      source,
      "source-layer": sourceLayer,
      minzoom,
      maxzoom,
      layout: { visibility: visible ? "visible" : "none" },
      paint: {
        "fill-color": color,
        "fill-opacity": level === "governorate" ? 0.06 : level === "delegation" ? 0.05 : 0.04,
      },
    },
    beforeId,
  );

  map.addLayer(
    {
      id: `${level}-line`,
      type: "line",
      source,
      "source-layer": sourceLayer,
      minzoom,
      maxzoom,
      layout: { visibility: visible ? "visible" : "none" },
      paint: {
        "line-color": color,
        "line-width": width,
        "line-opacity": opacity,
        ...(dasharray ? { "line-dasharray": dasharray } : {}),
      },
    },
    beforeId,
  );

}

export function addAdminLabelLevel(map: Map, apiUrl: string, level: AdminLevel, minzoom: number, maxzoom: number, beforeId: string) {
  const source = `stage2-${level}-labels`;
  map.addSource(source, { type: "geojson", data: `${apiUrl}/v1/evidence/admin-labels?level=${level}` });
  map.addLayer({
    id: `${level}-label`,
    type: "symbol",
    source,
    minzoom,
    maxzoom,
    layout: {
      visibility: "none",
      "text-field": ["get", "name_fr"],
      "text-size": ["interpolate", ["linear"], ["zoom"], minzoom, 10, maxzoom, 13],
      "text-font": ["Noto Sans Regular"],
      "text-max-width": 9,
      "symbol-placement": "point",
    },
    paint: {
      "text-color": "#263238",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
      "text-halo-blur": 0.4,
    },
  }, beforeId);
}

export function addInsThematicAdminLevel(
  map: Map,
  level: AdminLevel,
  minzoom: number,
  maxzoom: number,
  beforeId: string,
) {
  const source = `stage2-${level}`;
  const sourceLayer = `stage2-${level === "governorate" ? "governorates" : level === "delegation" ? "delegations" : "imadas"}`;

  map.addLayer(
    {
      id: `ins-${level}-fill`,
      type: "fill",
      source,
      "source-layer": sourceLayer,
      minzoom,
      maxzoom,
      layout: { visibility: "none" },
      paint: {
        "fill-color": "transparent",
        "fill-opacity": 0.8,
        "fill-outline-color": "rgba(30, 64, 175, 0.5)",
      },
    },
    beforeId,
  );
}
