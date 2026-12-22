// Geometry of the map tools: what is inside a drawn shape, the nearest sites,
// and coordinates typed in the search box.
import { circlePolygon, distanceMeters, type LngLat } from "../map/spatialMath";
import { pointInRing } from "../map/tunisiaGeometry";

export type { LngLat };
export type SelectShape = "rectangle" | "polygon" | "radius";

/** Closed ring of a drawn shape, or null while it has too few points. */
export function shapeRing(shape: SelectShape, points: LngLat[]): LngLat[] | null {
  if (shape === "polygon") return points.length >= 3 ? [...points, points[0]] : null;
  if (points.length < 2) return null;
  const [a, b] = points;
  if (shape === "radius") {
    const radius = distanceMeters(a, b);
    return radius > 0 ? circlePolygon(a, radius) : null;
  }
  if (a[0] === b[0] || a[1] === b[1]) return null;
  return [a, [b[0], a[1]], b, [a[0], b[1]], a];
}

export function insideRing<T extends { lon: number; lat: number }>(items: T[], ring: LngLat[]): T[] {
  const lons = ring.map((p) => p[0]);
  const lats = ring.map((p) => p[1]);
  const [west, east] = [Math.min(...lons), Math.max(...lons)];
  const [south, north] = [Math.min(...lats), Math.max(...lats)];
  return items.filter((p) => p.lon >= west && p.lon <= east && p.lat >= south && p.lat <= north && pointInRing([p.lon, p.lat], ring));
}

export function nearest<T extends { lon: number; lat: number }>(items: T[], from: LngLat, count: number): Array<T & { distance: number }> {
  return items
    .map((item) => ({ ...item, distance: distanceMeters(from, [item.lon, item.lat]) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, count);
}

/** Tunisia with a margin: enough to tell a latitude from a longitude. */
const inTunisia = (lat: number, lon: number) => lat >= 29 && lat <= 39 && lon >= 6 && lon <= 13;

/** "36.8, 10.18" or "10.18 36.8" (either order), as [lon, lat]. */
export function parseCoordinates(text: string): LngLat | null {
  const match = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*[,; ]\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*$/.exec(text);
  if (!match) return null;
  const [first, second] = [Number(match[1]), Number(match[2])];
  if (inTunisia(first, second)) return [second, first];
  if (inTunisia(second, first)) return [first, second];
  return null;
}
