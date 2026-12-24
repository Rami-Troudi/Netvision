// Governorates, delegations and imadas: which one holds a point, a site or a
// cell, and the share of congested cells in each.
import { pointInRing, type LngLat } from "../map/spatialMath";
import type { CellFacts } from "./network";
import { t } from "./text";

export type AdminLevel = "governorate" | "delegation" | "imada";

export interface AreaUnit {
  code: string;
  name: string;
  level: AdminLevel;
  parent: string | null;
  /** Where its name is written. */
  label: LngLat;
}

export type AreaFeature = GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon, AreaUnit>;
type Box = [west: number, south: number, east: number, north: number];

export const LEVELS: AdminLevel[] = ["governorate", "delegation", "imada"];
export const LEVEL_NAMES: Record<AdminLevel, string> = { governorate: t("Governorate"), delegation: t("Delegation"), imada: t("Imada") };

/** A site on the coast can fall just outside every imada: it then takes the closest one. */
const SNAP_DEG = 0.02;

const polygons = ({ geometry }: AreaFeature) => (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) as LngLat[][][];

function boxOf(feature: AreaFeature): Box {
  const box: Box = [180, 90, -180, -90];
  for (const [ring] of polygons(feature)) {
    for (const [x, y] of ring) {
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    }
  }
  return box;
}

export class AreaIndex {
  readonly units = new Map<string, AreaUnit>();
  private readonly byParent = new Map<string | null, AreaUnit[]>();
  private readonly shapes = new Map<string, { feature: AreaFeature; box: Box }>();
  /** site -> its governorate, delegation and imada */
  private readonly sites = new Map<string, Array<string | undefined>>();

  constructor(features: AreaFeature[], sites: Array<{ id: string; lon: number; lat: number }>) {
    for (const feature of features) {
      const unit = feature.properties;
      this.units.set(unit.code, unit);
      this.shapes.set(unit.code, { feature, box: boxOf(feature) });
      const key = unit.level === "governorate" ? null : unit.parent;
      this.byParent.set(key, [...(this.byParent.get(key) ?? []), unit]);
    }
    for (const { id, lon, lat } of sites) {
      const codes = this.at([lon, lat], SNAP_DEG);
      if (codes.length) this.sites.set(id, codes);
    }
  }

  /** The governorate, delegation and imada at a point; nothing outside Tunisia. */
  at(point: LngLat, snap = 0): string[] {
    const [x, y] = point;
    let closest: string | null = null;
    let best = snap;
    for (const [code, { feature, box }] of this.shapes) {
      if (feature.properties.level !== "imada" || x < box[0] - snap || x > box[2] + snap || y < box[1] - snap || y > box[3] + snap) continue;
      for (const [outer, ...holes] of polygons(feature)) {
        if (pointInRing(point, outer) && !holes.some((hole) => pointInRing(point, hole))) return this.path(code).map((u) => u.code);
        for (const [px, py] of snap ? outer : []) {
          const distance = Math.hypot(px - x, py - y);
          if (distance < best) [best, closest] = [distance, code];
        }
      }
    }
    return closest ? this.path(closest).map((u) => u.code) : [];
  }

  box = (code: string) => this.shapes.get(code)?.box;

  /** The area, and everything around it. */
  focus(code: string): GeoJSON.Feature[] {
    const shape = this.shapes.get(code);
    if (!shape) return [];
    const world: LngLat[] = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];
    return [
      { type: "Feature", properties: { role: "outside" }, geometry: { type: "Polygon", coordinates: [world, ...polygons(shape.feature).map(([outer]) => outer)] } },
      { type: "Feature", properties: { role: "area" }, geometry: shape.feature.geometry },
    ];
  }

  /** Governorates for null, else the units directly inside the given one. */
  children(code: string | null): AreaUnit[] {
    return this.byParent.get(code) ?? [];
  }

  /** From the governorate down to the unit itself. */
  path(code: string): AreaUnit[] {
    const out: AreaUnit[] = [];
    for (let unit = this.units.get(code); unit; unit = unit.parent ? this.units.get(unit.parent) : undefined) out.unshift(unit);
    return out;
  }

  cellsIn(code: string, cells: CellFacts[]): CellFacts[] {
    const unit = this.units.get(code);
    if (!unit) return [];
    const at = LEVELS.indexOf(unit.level);
    return cells.filter((c) => this.sites.get(c.site)?.[at] === code);
  }

  /** Percentage of the observed cells that are congested, per area of a level. */
  congestionRates(level: AdminLevel, cells: CellFacts[]): Map<string, number> {
    const at = LEVELS.indexOf(level);
    const counts = new Map<string, [number, number]>();
    for (const cell of cells) {
      const code = this.sites.get(cell.site)?.[at];
      if (!code || cell.load === null) continue;
      const count = counts.get(code) ?? [0, 0];
      count[0]++;
      if (cell.congested) count[1]++;
      counts.set(code, count);
    }
    return new Map([...counts].map(([code, [seen, congested]]) => [code, (100 * congested) / seen]));
  }

  /**
   * A click goes one level deeper inside the current area. It leaves the area (null) when it
   * is outside it, or when there is no deeper level.
   */
  opened(point: LngLat, current: AreaUnit | null): string | null {
    const codes = this.at(point);
    if (!current) return codes[0] ?? null;
    const at = LEVELS.indexOf(current.level);
    return codes[at] === current.code ? codes[at + 1] ?? null : null;
  }
}
