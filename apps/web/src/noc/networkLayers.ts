// The network on the map: one dot per site and one wedge per physical sector,
// both coloured by their worst cell. Drawing all five bands of a sector on top
// of each other hid the streets and made the colours unreadable.
import type { ExpressionSpecification, Map as MapLibreMap } from "maplibre-gl";
import { groupBy, nearestSiteDistances, wedgeRadius, worstOf, type LngLat } from "./sectors";

export interface CellShape {
  center: LngLat;
  azimuth: number;
  /** Reach in metres from the band and the timing advance measured that day. */
  radius: number;
  siteName: string;
  antenna: string;
}

export interface CellFeature {
  id: number;
  properties: { cell_name: string; site_name: string; enodeb_name: string; color: string; congested: boolean; load: number | null; status: string };
  geometry: { type: "Point"; coordinates: number[] };
}

const BEAM = 60;
const STEPS = 12;
/** Below this zoom only site dots are drawn. */
export const SECTOR_MIN_ZOOM = 12;

let shapes: Record<string, CellShape> = {};
let distances = new Map<string, number>();
/** Azimuth of each sector's wedge: bands of one sector may differ by a degree. */
const sectorKey = (s: CellShape) => `${s.siteName}|${s.antenna}`;

export function setNetworkShapes(next: Record<string, CellShape>) {
  shapes = next;
  distances = nearestSiteDistances(new Map(Object.values(next).map((s) => [s.siteName, s.center])));
}

export function wedge(center: LngLat, radius: number, azimuth: number): LngLat[] {
  const lat = radius / 111_320;
  const lon = lat / Math.cos((center[1] * Math.PI) / 180);
  const ring: LngLat[] = [center];
  for (let i = 0; i <= STEPS; i++) {
    const angle = ((azimuth - BEAM / 2 + (BEAM * i) / STEPS) * Math.PI) / 180;
    ring.push([center[0] + lon * Math.sin(angle), center[1] + lat * Math.cos(angle)]);
  }
  ring.push(center);
  return ring;
}

/** The wedge drawn for a cell at this zoom, and a point in it for a label. */
export function networkWedge(key: string, zoom: number, scale = 1): { sector: string; ring: LngLat[]; middle: LngLat } | null {
  const shape = shapes[key];
  if (!shape) return null;
  const radius = wedgeRadius(distances.get(shape.siteName) ?? 1000, shape.center[1], zoom) * scale;
  const ring = wedge(shape.center, radius, shape.azimuth);
  const tip = ring[1 + STEPS / 2];
  return { sector: sectorKey(shape), ring, middle: [(shape.center[0] + 2 * tip[0]) / 3, (shape.center[1] + 2 * tip[1]) / 3] };
}

const feature = (cell: CellFeature, geometry: GeoJSON.Geometry): GeoJSON.Feature => {
  const { cell_name, enodeb_name, site_name, color, congested, load, status } = cell.properties;
  return { type: "Feature", id: cell.id, properties: { id: cell.id, cell_name, site: enodeb_name || site_name, color, congested, load: load ?? 0, status }, geometry };
};
const worst = (cells: CellFeature[]) => worstOf(cells.map((cell) => ({ cell, congested: cell.properties.congested, load: cell.properties.load }))).cell;

export const cellFeatures = (cells: CellFeature[]) => cells.map((c) => feature(c, c.geometry));

export const siteFeatures = (cells: CellFeature[]) =>
  [...groupBy(cells, (c) => c.properties.site_name).values()].map((group) => feature(worst(group), group[0].geometry));

export function sectorFeatures(cells: CellFeature[], bounds: { west: number; south: number; east: number; north: number }, zoom: number): GeoJSON.Feature[] {
  if (zoom < SECTOR_MIN_ZOOM) return [];
  const margin = 0.02;
  const visible = cells.filter(({ geometry: { coordinates: [lon, lat] } }) =>
    lon > bounds.west - margin && lon < bounds.east + margin && lat > bounds.south - margin && lat < bounds.north + margin);
  return [...groupBy(visible, (c) => sectorKey(shapes[c.properties.cell_name])).values()].flatMap((group) => {
    const cell = worst(group);
    const shape = networkWedge(cell.properties.cell_name, zoom);
    return shape ? [feature(cell, { type: "Polygon", coordinates: [shape.ring] })] : [];
  });
}

/** The selected cell: its site, and its own reach from the timing advance. */
export function selectionFeatures(key: string | null): GeoJSON.Feature[] {
  const shape = key ? shapes[key] : null;
  if (!shape) return [];
  return [
    { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [wedge(shape.center, shape.radius, shape.azimuth)] } },
    { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: shape.center } },
  ];
}

const BY_LOAD: ExpressionSpecification = ["+", ["case", ["get", "congested"], 1000, 0], ["get", "load"]];

export function addNetworkLayers(map: MapLibreMap, congestedColor: string) {
  if (map.getSource("cells")) return;
  const empty: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
  ["sectors", "cells", "sites", "selection"].forEach((id) => map.addSource(id, { type: "geojson", data: empty }));
  const polygon: ExpressionSpecification = ["==", ["geometry-type"], "Polygon"];

  map.addLayer({ id: "sectors-fill", type: "fill", source: "sectors", layout: { "fill-sort-key": BY_LOAD }, paint: { "fill-color": ["get", "color"], "fill-opacity": 0.55 } });
  map.addLayer({ id: "sectors-outline", type: "line", source: "sectors", paint: { "line-color": "#ffffff", "line-width": 1 } });
  map.addLayer({ id: "selection-reach", type: "line", source: "selection", filter: polygon, paint: { "line-color": "#000000", "line-width": 2, "line-dasharray": [3, 2] } });
  map.addLayer({
    id: "cells-heatmap", type: "heatmap", source: "cells", layout: { visibility: "none" },
    paint: {
      // Only load above half counts, otherwise every town looks saturated.
      "heatmap-weight": ["interpolate", ["linear"], ["coalesce", ["get", "load"], 0], 50, 0, 80, 0.3, 100, 1],
      "heatmap-radius": ["interpolate", ["exponential", 2], ["zoom"], 5, 8, 10, 18, 15, 100],
      "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 5, 0.12, 10, 0.5, 15, 2],
      "heatmap-opacity": 0.75,
      "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(255,204,0,0)", 0.15, "#FFE680", 0.4, "#FFCC00", 0.7, "#FF7900", 1, "#CD3C14"],
    },
  });
  map.addLayer({
    id: "sites-points", type: "circle", source: "sites", layout: { "circle-sort-key": BY_LOAD },
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 5, ["case", ["get", "congested"], 2.2, 1.6], 8, ["case", ["get", "congested"], 4, 3], 12, 6, 16, 8],
      "circle-color": ["get", "color"],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 6, 0, 9, 1, 14, 2],
    },
  });
  map.addLayer({
    id: "sites-congested-ring", type: "circle", source: "sites", minzoom: 9, filter: ["get", "congested"],
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 6, 12, 9, 16, 12],
      "circle-color": "rgba(0,0,0,0)",
      "circle-stroke-color": congestedColor,
      "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 9, 1, 12, 2],
    },
  });
  map.addLayer({
    id: "selection-site", type: "circle", source: "selection", filter: ["==", ["geometry-type"], "Point"],
    paint: { "circle-radius": 14, "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": "#000000", "circle-stroke-width": 3 },
  });
  map.addLayer({
    id: "sites-labels", type: "symbol", source: "sites", minzoom: 11,
    layout: { visibility: "none", "text-field": ["get", "site"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-variable-anchor": ["top", "bottom", "left", "right"], "text-radial-offset": 1.2 },
    paint: { "text-color": "#000000", "text-halo-color": "#ffffff", "text-halo-width": 2 },
  });
}

/** Fades the network behind a simulation. */
export function dimNetwork(map: MapLibreMap, dim: boolean) {
  if (!map.getLayer("sectors-fill")) return;
  map.setPaintProperty("sectors-fill", "fill-opacity", dim ? 0.12 : 0.55);
  map.setPaintProperty("sites-points", "circle-opacity", dim ? 0.35 : 1);
  map.setPaintProperty("sites-congested-ring", "circle-stroke-opacity", dim ? 0.2 : 1);
}
