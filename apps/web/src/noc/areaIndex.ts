// Which site belongs to which governorate, delegation and imada, and the
// share of congested cells per area.
import { t } from "./text";
import type { AdminLevel } from "../types/admin";
import type { CellFacts } from "./network";

export interface AreaUnit {
  code: string;
  name: string;
  level: AdminLevel;
  parent: string | null;
}

export interface AreaPayload {
  available: boolean;
  /** site -> [governorate, delegation, imada] */
  sites: Record<string, [string | null, string | null, string | null]>;
  units: Array<[string, string, AdminLevel, string | null]>;
}

const LEVELS: AdminLevel[] = ["governorate", "delegation", "imada"];
export const LEVEL_NAMES: Record<AdminLevel, string> = { governorate: t("Governorate"), delegation: t("Delegation"), imada: t("Imada") };

export class AreaIndex {
  readonly units = new Map<string, AreaUnit>();
  private readonly byParent = new Map<string | null, AreaUnit[]>();
  private readonly sites: AreaPayload["sites"];
  readonly available: boolean;

  constructor(payload: AreaPayload) {
    this.available = payload.available;
    this.sites = payload.sites;
    for (const [code, name, level, parent] of payload.units) {
      const unit = { code, name, level, parent };
      this.units.set(code, unit);
      const key = level === "governorate" ? null : parent;
      this.byParent.set(key, [...(this.byParent.get(key) ?? []), unit]);
    }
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
    return cells.filter((c) => this.sites[c.site]?.[at] === code);
  }

  /** Percentage of the observed cells that are congested, per area of a level. */
  congestionRates(level: AdminLevel, cells: CellFacts[]): Map<string, number> {
    const at = LEVELS.indexOf(level);
    const counts = new Map<string, [number, number]>();
    for (const cell of cells) {
      const code = this.sites[cell.site]?.[at];
      if (!code || cell.load === null) continue;
      const count = counts.get(code) ?? [0, 0];
      count[0]++;
      if (cell.congested) count[1]++;
      counts.set(code, count);
    }
    return new Map([...counts].map(([code, [seen, congested]]) => [code, (100 * congested) / seen]));
  }
}

/**
 * A click on the map goes one level deeper inside the current area, and stays
 * on the same level outside it. `at` lists the units under the click.
 */
export function areaForClick(at: Array<{ code: string; level: AdminLevel }>, current: AreaUnit | null): string | null {
  const code = (level: AdminLevel) => at.find((u) => u.level === level)?.code ?? null;
  if (!current) return code("governorate");
  const inside = code(current.level) === current.code;
  const level = inside ? LEVELS[Math.min(LEVELS.indexOf(current.level) + 1, 2)] : current.level;
  return code(level) ?? code("governorate");
}
