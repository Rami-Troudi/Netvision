// NetVision: a lean capacity console on top of the V3 engine (/api/v1/v3/*).
// Pure helpers shared by the NetVision views; no React here.

import type { StyleSpecification } from "maplibre-gl";

import type { AppTheme } from "../theme";
import type { V3Recommendation, V3SimResult } from "../radio/v3Model";

export type NvBasemap = "plan" | "satellite" | "neutral";

export interface NvOutcome {
  days_before: number;
  days_after: number;
  net_users_month: number;
  newly_congested: string[];
  p_solved: number;
  converged: boolean;
}

export interface NvAction {
  action_id: string;
  family: "OPEX" | "CAPEX";
  label: string;
  suggested: boolean;
  /** The engine's rule-based choice. */
  recommended: boolean;
  /** The best result once every applicable action is simulated. */
  best_simulated: boolean;
  outcome: NvOutcome | null;
  applicable: boolean;
  reason: string | null;
  helpers: string[];
}

export async function fetchCellActions(apiUrl: string, cellKey: string, signal?: AbortSignal, compare = true): Promise<NvAction[]> {
  const res = await fetch(`${apiUrl}/v1/v3/cells/${encodeURIComponent(cellKey)}/actions?compare=${compare}`, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { actions: NvAction[] }).actions;
}

/**
 * The plain view uses OpenFreeMap's grey styles (positron in light, dark in
 * dark) when Plan comes from OpenFreeMap; a self-hosted Plan style is reused.
 */
export function neutralStyleUrl(planStyleUrl: string, theme: AppTheme): string {
  const match = /^(https:\/\/tiles\.openfreemap\.org\/styles\/)[a-z]+$/.exec(planStyleUrl);
  if (!match) return planStyleUrl;
  return `${match[1]}${theme === "dark" ? "dark" : "positron"}`;
}

export function satelliteStyle(satelliteUrl: string): StyleSpecification {
  return {
    version: 8,
    sources: {
      imagery: {
        type: "raster",
        tiles: [`${satelliteUrl}/{z}/{y}/{x}`],
        tileSize: 256,
        maxzoom: 19,
        attribution: "Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community",
      },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#000000" } },
      { id: "imagery", type: "raster", source: "imagery" },
    ],
  };
}

export function basemapStyle(mode: NvBasemap, theme: AppTheme, planStyleUrl: string, satelliteUrl: string): string | StyleSpecification {
  if (mode === "satellite") return satelliteStyle(satelliteUrl);
  if (mode === "neutral") return neutralStyleUrl(planStyleUrl, theme);
  return planStyleUrl;
}

/** Map surface for colouring overlays: Plan is light, Satellite dark, plain follows the theme. */
export function basemapSurface(mode: NvBasemap, theme: AppTheme): "light" | "dark" {
  if (mode === "satellite") return "dark";
  if (mode === "plan") return "light";
  return theme;
}

const NUMBER = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const INTEGER = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });

export function fmt(value: number | null | undefined, digits: 0 | 1 = 1): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return (digits === 0 ? INTEGER : NUMBER).format(value);
}

export function signed(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${fmt(value)}`;
}

/** "Site 000139" for synthetic ids, the real name otherwise. */
export function siteTitle(item: Pick<V3Recommendation, "site_id" | "site_name">): string {
  if (item.site_name) return item.site_name;
  return `Site ${item.site_id.replace(/^TN-MOCK-/, "")}`;
}

export function placeLine(item: Pick<V3Recommendation, "delegation_name" | "governorate_name">): string {
  return [item.delegation_name, item.governorate_name].filter(Boolean).join(", ");
}

export type Verdict = "solved" | "improved" | "shifted" | "unchanged" | "worse";

/** One word for what the simulated action does to the target cell. */
export function simVerdict(result: Pick<V3SimResult, "target_congested_before" | "target_congested_after" | "helpers_newly_congested">): Verdict {
  const { target_congested_before: before, target_congested_after: after } = result;
  const spills = result.helpers_newly_congested.length > 0;
  if (after > before || (spills && after >= before)) return "worse";
  if (spills) return "shifted";
  if (after === 0 && before > 0) return "solved";
  if (after < before) return "improved";
  return "unchanged";
}

export const VERDICT_TEXT: Record<Verdict, string> = {
  solved: "Congestion résolue",
  improved: "Congestion réduite",
  shifted: "Soulage la cellule mais en sature une autre",
  unchanged: "Pas d’effet notable",
  worse: "Dégrade le réseau",
};

/** Chance of success in words, from the ensemble share of runs that solve the cell. */
export function confidenceText(pSolved: number | null | undefined): string {
  if (pSolved == null) return "—";
  if (pSolved >= 0.8) return "élevée";
  if (pSolved >= 0.5) return "moyenne";
  if (pSolved >= 0.2) return "faible";
  return "très faible";
}

const DAY = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });

/** "23 nov." from an ISO day. */
export function shortDay(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? iso : DAY.format(date);
}
