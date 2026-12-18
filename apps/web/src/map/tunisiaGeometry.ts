import type { MapGeoJSONFeature } from "maplibre-gl";

// National mask geometry helpers (point-in-Tunisia tests and bounds).

export type Position = [number, number];
export type MaskGeometry = { type: "Polygon"; coordinates: Position[][] } | { type: "MultiPolygon"; coordinates: Position[][][] };
export type MaskFeatureCollection = { features?: Array<{ geometry?: MaskGeometry }> };
export function geometryBounds(geometry: MapGeoJSONFeature["geometry"]): [number, number, number, number] | undefined {
  const points: Array<[number, number]> = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number") { points.push([value[0], value[1]]); return; }
    if (Array.isArray(value)) value.forEach(visit);
  };
  visit("coordinates" in geometry ? geometry.coordinates : undefined);
  if (!points.length) return undefined;
  return [Math.min(...points.map(([longitude]) => longitude)), Math.min(...points.map(([, latitude]) => latitude)), Math.max(...points.map(([longitude]) => longitude)), Math.max(...points.map(([, latitude]) => latitude))];
}

export function pointInRing(point: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const crosses = yi > point[1] !== yj > point[1]
      && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

export function extractTunisiaRings(mask: MaskFeatureCollection): Position[][] {
  const geometry = mask.features?.[0]?.geometry;
  if (!geometry) return [];
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polygons.flatMap((polygon) => polygon.slice(1));
}

export function isInsideTunisia(point: Position, rings: Position[][]): boolean {
  return rings.some((ring) => pointInRing(point, ring));
}
