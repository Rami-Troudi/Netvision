// Figures for a group of cells (the country, an area, a selection) and the
// worklist: which cells to treat first. No money, only users (UE) and GB.
import type { V3Recommendation } from "../radio/v3Model";
import { ACTIONS } from "./consoleData";
import { toEnglish } from "./translate";

export interface CellFacts {
  key: string;
  site: string;
  siteName: string;
  place: string;
  band: string;
  technology: string;
  lon: number;
  lat: number;
  load: number | null;
  throughput: number | null;
  users: number | null;
  cqi: number | null;
  /** Congested on the day shown. */
  congested: boolean;
  status: string;
  health: number;
  daysCongested: number | null;
  daysObserved: number | null;
  lostUe: number;
  lostGb: number;
  rec: V3Recommendation | null;
}

export interface NetworkSummary {
  cells: number;
  sites: number;
  observed: number;
  congested: number;
  highLoad: number;
  avgLoad: number;
  avgThroughput: number;
  avgCqi: number;
  health: number;
  lostUe: number;
  lostGb: number;
  gainUe: number;
  gainGb: number;
  toTreat: number;
}

export function summarize(cells: CellFacts[]): NetworkSummary {
  const total = { load: 0, throughput: 0, cqi: 0, health: 0, lostUe: 0, lostGb: 0, gainUe: 0, gainGb: 0 };
  const seen = { load: 0, throughput: 0, cqi: 0 };
  let congested = 0;
  let highLoad = 0;
  let toTreat = 0;
  const add = (key: keyof typeof seen, value: number | null) => {
    if (value === null || value === undefined) return;
    total[key] += value;
    seen[key]++;
  };
  for (const cell of cells) {
    add("load", cell.load);
    add("throughput", cell.throughput);
    add("cqi", cell.cqi);
    if (cell.load !== null) total.health += cell.health;
    if (cell.congested) congested++;
    if (cell.status === "high-load") highLoad++;
    total.lostUe += cell.lostUe;
    total.lostGb += cell.lostGb;
    if (cell.rec?.action_id) {
      toTreat++;
      total.gainUe += cell.rec.recovered_users_month ?? 0;
      total.gainGb += cell.rec.recovered_gb_month ?? 0;
    }
  }
  const mean = (key: keyof typeof seen) => (seen[key] ? total[key] / seen[key] : 0);
  return {
    cells: cells.length,
    sites: new Set(cells.map((c) => c.site)).size,
    observed: seen.load,
    congested,
    highLoad,
    avgLoad: mean("load"),
    avgThroughput: mean("throughput"),
    avgCqi: mean("cqi"),
    health: seen.load ? total.health / seen.load : 0,
    lostUe: total.lostUe,
    lostGb: total.lostGb,
    gainUe: total.gainUe,
    gainGb: total.gainGb,
    toTreat,
  };
}

/** Most users recovered first, then GB, then users lost: the engine's own order. */
export function byGain(a: CellFacts, b: CellFacts): number {
  const gain = (c: CellFacts, key: "recovered_users_month" | "recovered_gb_month") => (c.rec?.action_id ? c.rec[key] ?? 0 : -1);
  return gain(b, "recovered_users_month") - gain(a, "recovered_users_month")
    || gain(b, "recovered_gb_month") - gain(a, "recovered_gb_month")
    || b.lostUe - a.lostUe
    || a.key.localeCompare(b.key);
}

export interface WorklistFilter {
  /** Only the cells with a recommended action, or every cell. */
  show: "treat" | "all";
  action: string;
  family: string;
}

export const WORKLIST_DEFAULT: WorklistFilter = { show: "treat", action: "", family: "" };

export function worklist(cells: CellFacts[], filter: WorklistFilter): CellFacts[] {
  return cells
    .filter((c) => (filter.show === "all" || Boolean(c.rec?.action_id))
      && (!filter.action || c.rec?.action_id === filter.action)
      && (!filter.family || (c.rec?.action_id && c.rec.family === filter.family)))
    .sort(byGain);
}

export const actionName = (rec: V3Recommendation | null): string =>
  rec?.action_id ? ACTIONS[rec.action_id]?.name ?? rec.action_id : "";

const cellText = (value: unknown) => {
  const text = value === null || value === undefined ? "" : String(value);
  // A leading = + - @ in a name would run as a formula in a spreadsheet.
  const safe = typeof value === "string" && /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const round = (value: number | null | undefined, digits = 2) => (value === null || value === undefined ? null : Number(value.toFixed(digits)));

export function cellsCsv(cells: CellFacts[], day: string, scope: string): string {
  const header = ["rank", "scope", "day", "cell_name", "site", "place", "technology", "band", "latitude", "longitude", "prb_load_pct", "throughput_kbps", "active_users", "cqi", "congested", "days_congested", "days_observed", "lost_users_month", "lost_gb_month", "recommended_action", "family", "recovered_users_month", "recovered_gb_month", "reason"];
  const rows = cells.map((c, i) => [
    i + 1, scope, day, c.key, c.siteName, c.place, c.technology, c.band, round(c.lat, 5), round(c.lon, 5),
    round(c.load), round(c.throughput), round(c.users), round(c.cqi), c.load === null ? null : Number(c.congested),
    c.daysCongested, c.daysObserved, round(c.lostUe), round(c.lostGb),
    actionName(c.rec), c.rec?.action_id ? c.rec.family : null, round(c.rec?.recovered_users_month), round(c.rec?.recovered_gb_month), toEnglish(c.rec?.reason),
  ].map(cellText).join(","));
  return [header.join(","), ...rows].join("\r\n");
}

/** 1234567 -> "1.2M", 13600 -> "13.6K", 2.34 -> "2.3". */
export function compact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "--";
  const size = Math.abs(value);
  if (size >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (size >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}
