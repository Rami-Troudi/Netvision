// One wedge per physical sector instead of one per band: a site has up to five
// bands on the same azimuth, and drawing them all hid the map at mid zoom.
import { distanceMeters, type LngLat } from "../map/spatialMath";

export type { LngLat };

/** Congested first, then the highest load: the cell that decides the colour. */
export function worstOf<T extends { congested: boolean; load: number | null }>(cells: T[]): T {
  const rank = (c: T) => (c.congested ? 1000 : 0) + (c.load ?? -1);
  return cells.reduce((worst, cell) => (rank(cell) > rank(worst) ? cell : worst));
}

export function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/** Distance in metres from each site to the closest other one, at most `limit`. */
export function nearestSiteDistances(sites: Map<string, LngLat>, limit = 3000): Map<string, number> {
  const step = limit / 111_320;
  const bin = ([lon, lat]: LngLat) => [Math.floor(lon / (step * 1.4)), Math.floor(lat / step)] as const;
  const grid = new Map<string, Array<[string, LngLat]>>();
  for (const entry of sites) {
    const [x, y] = bin(entry[1]);
    const key = `${x},${y}`;
    grid.set(key, [...(grid.get(key) ?? []), entry]);
  }
  const out = new Map<string, number>();
  for (const [name, at] of sites) {
    const [x, y] = bin(at);
    let best = limit;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const [other, there] of grid.get(`${x + dx},${y + dy}`) ?? []) {
          const distance = other === name ? Infinity : distanceMeters(at, there);
          // Two sites on the same roof must not shrink each other to nothing.
          if (distance > 30 && distance < best) best = distance;
        }
      }
    }
    out.set(name, best);
  }
  return out;
}

export const metersPerPixel = (lat: number, zoom: number) => (78_271.517 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;

/** Wedges reach half way to the next site, and stay between 14 and 70 pixels. */
export function wedgeRadius(nearest: number, lat: number, zoom: number): number {
  const pixel = metersPerPixel(lat, zoom);
  return Math.min(70 * pixel, Math.max(14 * pixel, nearest * 0.48));
}
