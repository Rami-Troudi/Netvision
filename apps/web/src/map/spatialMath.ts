export type LngLat = [number, number];
const EARTH_RADIUS_M = 6_371_008.8;

function radians(value: number): number { return value * Math.PI / 180; }

export function distanceMeters(from: LngLat, to: LngLat): number {
  const lat1 = radians(from[1]);
  const lat2 = radians(to[1]);
  const deltaLat = lat2 - lat1;
  const deltaLon = radians(to[0] - from[0]);
  const a = Math.sin(deltaLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function pathDistanceMeters(points: LngLat[]): number {
  return points.slice(1).reduce((total, point, index) => total + distanceMeters(points[index], point), 0);
}

export function bearingDegrees(from: LngLat, to: LngLat): number {
  const lat1 = radians(from[1]);
  const lat2 = radians(to[1]);
  const deltaLon = radians(to[0] - from[0]);
  const y = Math.sin(deltaLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(deltaLon);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

export function polygonAreaSquareMeters(points: LngLat[]): number {
  if (points.length < 3) return 0;
  const originLat = radians(points.reduce((sum, point) => sum + point[1], 0) / points.length);
  const projected = points.map(([lon, lat]) => [EARTH_RADIUS_M * radians(lon) * Math.cos(originLat), EARTH_RADIUS_M * radians(lat)] as const);
  return Math.abs(projected.reduce((sum, point, index) => {
    const next = projected[(index + 1) % projected.length];
    return sum + point[0] * next[1] - next[0] * point[1];
  }, 0) / 2);
}

export function circlePolygon(center: LngLat, radiusMeters: number, steps = 64): LngLat[] {
  if (radiusMeters <= 0) throw new Error("radiusMeters must be positive");
  const angularDistance = radiusMeters / EARTH_RADIUS_M;
  const latitude = radians(center[1]);
  const longitude = radians(center[0]);
  const points: LngLat[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const bearing = 2 * Math.PI * index / steps;
    const targetLatitude = Math.asin(Math.sin(latitude) * Math.cos(angularDistance)
      + Math.cos(latitude) * Math.sin(angularDistance) * Math.cos(bearing));
    const targetLongitude = longitude + Math.atan2(
      Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitude),
      Math.cos(angularDistance) - Math.sin(latitude) * Math.sin(targetLatitude),
    );
    points.push([targetLongitude * 180 / Math.PI, targetLatitude * 180 / Math.PI]);
  }
  return points;
}

export function formatDistance(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(meters >= 10_000 ? 1 : 2)} km` : `${Math.round(meters)} m`;
}

export function formatArea(squareMeters: number): string {
  if (squareMeters >= 1_000_000) return `${(squareMeters / 1_000_000).toFixed(2)} km²`;
  if (squareMeters >= 10_000) return `${(squareMeters / 10_000).toFixed(2)} ha`;
  return `${Math.round(squareMeters)} m²`;
}
