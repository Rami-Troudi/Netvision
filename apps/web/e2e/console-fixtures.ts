// A made-up network of 3 sites and 8 cells over 3 days, in the shapes of
// /api/v1/v3 (v3_routes.py), so that the console runs without API or database.
import type { Page, Route } from "@playwright/test";

export const DAYS = ["2026-01-05", "2026-01-06", "2026-01-07"];
export const BALANCED = "DEMO-A-S1-L1800";
export const NEW_BAND = "DEMO-B-S1-L1800";
export const CELL_5G = "DEMO-B-S1-N3500";

const RULES = { prb_congested: 80, users_high: 2.5, throughput_low_kbps: { "4G": 3000, "5G": 10000 } };
const SITES: Record<string, [string, string, string]> = {
  "DEMO-A": ["Médina Demo", "Demo Center", "Demo North"],
  "DEMO-B": ["Harbour Demo", "Demo Coast", "Demo East"],
  "DEMO-C": ["Oasis Demo", "Demo Sands", "Demo South"],
};

interface Kpi { prb: number; throughput_kbps: number; users: number }
const quiet: Kpi = { prb: 30, throughput_kbps: 20000, users: 1 };
const loaded: Kpi = { prb: 75, throughput_kbps: 6000, users: 2 };
const congested: Kpi = { prb: 90, throughput_kbps: 1500, users: 5 };
// Slow for 5G only: 8 Mbps would be fine on 4G.
const congested5g: Kpi = { prb: 85, throughput_kbps: 8000, users: 4 };

/** In cell_key order, as the API sends them. One KPI set per day. */
const CELLS: Array<{ key: string; lon: number; lat: number; days: [Kpi, Kpi, Kpi] }> = [
  { key: BALANCED, lon: 10.1, lat: 36.7, days: [congested, congested, congested] },
  { key: "DEMO-A-S1-L2100", lon: 10.1, lat: 36.7, days: [quiet, quiet, quiet] },
  { key: "DEMO-A-S2-L800", lon: 10.1, lat: 36.7, days: [quiet, loaded, loaded] },
  { key: NEW_BAND, lon: 10.6, lat: 35.8, days: [quiet, congested, congested] },
  { key: CELL_5G, lon: 10.6, lat: 35.8, days: [quiet, quiet, congested5g] },
  { key: "DEMO-C-S1-L1800", lon: 9.8, lat: 33.8, days: [quiet, quiet, quiet] },
  { key: "DEMO-C-S1-L800", lon: 9.8, lat: 33.8, days: [quiet, quiet, quiet] },
  { key: "DEMO-C-S2-L800", lon: 9.8, lat: 33.8, days: [quiet, quiet, quiet] },
];

const site = (key: string) => key.slice(0, 6);
const sector = (key: string) => Number(key[8]);
const band = (key: string) => key.slice(10);
const technology = (key: string) => (band(key).startsWith("N") ? "5G" : "4G");
const isCongested = (k: Kpi) => k === congested || k === congested5g;
const daysCongested = (c: (typeof CELLS)[number]) => c.days.filter(isCongested).length;
const lost = (c: (typeof CELLS)[number]) => daysCongested(c) * 10;

function recommendation(key: string, action_id: string, family: "OPEX" | "CAPEX", users: number, reason: string) {
  const c = CELLS.find((x) => x.key === key)!;
  return {
    cell_key: key, site_id: site(key), sector: sector(key), technology: technology(key), band: band(key),
    longitude: c.lon, latitude: c.lat, priority: "P1", days_congested: daysCongested(c), days_observed: 3,
    lost_users_month: lost(c), lost_gb_month: lost(c) * 4, action_id, family, label: action_id,
    recovery_rate: 0.5, recovered_users_month: users, recovered_gb_month: users * 4,
    helper_cells: [], reason, exclusion: null, alternatives: [],
    sim_target_days_before: daysCongested(c), sim_target_days_after: 0, sim_newly_congested: [] as string[], setting: {},
  };
}
// Not in order of gain: the worklist has to sort them.
const RECOMMENDATIONS = [
  { ...recommendation(CELL_5G, "tilt_power", "OPEX", 3, "TA p90 1200 m pour un site voisin à 600 m : -4 dB de puissance"), evidence: "physics", setting: { power_delta_db: -4, days_after_range: [0, 1] } },
  recommendation(BALANCED, "interband_balancing", "OPEX", 12, "32 % des utilisateurs vers 1 bande(s) du secteur"),
  recommendation(NEW_BAND, "add_band", "CAPEX", 7, "nouvelle porteuse L800 (10 MHz) sur le secteur"),
];

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const day = (at: number) => CELLS.map((c) => c.days[at]);

function dayColumns(at: number) {
  const k = day(at);
  return {
    day: DAYS[at], prb: k.map((x) => x.prb), throughput_kbps: k.map((x) => x.throughput_kbps), users: k.map((x) => x.users),
    traffic_gb: k.map(() => 10), cqi: k.map(() => 10), ta_p90_m: k.map(() => 400), congested: k.map(isCongested),
  };
}

export function cellDetail(key: string) {
  const c = CELLS.find((x) => x.key === key)!;
  return {
    is_synthetic: true,
    config: { cell_key: key, site_id: site(key), sector: sector(key), technology: technology(key), band: band(key), longitude: c.lon, latitude: c.lat },
    congestion: { cell_key: key, days_observed: 3, days_congested: daysCongested(c), lost_users_month: lost(c), lost_gb_month: lost(c) * 4 },
    recommendation: RECOMMENDATIONS.find((r) => r.cell_key === key) ?? null,
    helpers: [], site_cells: [],
    series: c.days.map((k, i) => ({ ...k, day: DAYS[i], traffic_gb: 10, cqi: 10, congested: isCongested(k) })),
  };
}

const action = (action_id: string, evidence: string | null, blocked: string | null = null) =>
  ({ action_id, family: evidence ? "OPEX" : "CAPEX", label: action_id, suggested: false, recommended: false, applicable: !blocked, reason: blocked, helpers: [], evidence });
const ACTIONS = [
  { ...action("interband_balancing", "validated"), share_needed: { needed: 0.32, safer: 0.41, most: 0.5, sector_full: false }, share_range: [0.1, 0.5] },
  action("neighbour_offload", "validated", "Aucune cellule d’appui disponible."),
  action("tilt_power", "physics"),
  { ...action("downtilt", "estimate"), share_needed: { needed: 0.32, safer: null, most: 0.7, sector_full: false }, antenna: { height_m: 30, tilt_deg: 4 } },
  action("add_band", null),
];

const LEARNED = {
  is_synthetic: true, method: "learned", action_id: "interband_balancing", target: BALANCED, error_points: 5, validated: true, busy_hour: true,
  throughput_error_percent: null, active_error_percent: null, helper_error_points: 6,
  notes: [], warnings: [], throughput_kbps: null, active_users: null,
  cells: [
    { cell_key: BALANCED, role: "target", prb_before: 90, prb_after: 70, prb_after_range: [60, 80] },
    { cell_key: "DEMO-A-S1-L2100", role: "helper", prb_before: 30, prb_after: 38, prb_after_range: null },
  ],
};

const ANSWERS: Record<string, unknown> = {
  interband_balancing: LEARNED,
  tilt_power: {
    ...LEARNED, action_id: "tilt_power", target: CELL_5G, error_points: null, validated: false, evidence: "physics", helper_error_points: null,
    notes: ["puissance -4 dB"], warnings: ["En 5G, le modèle radio suppose un faisceau fixe."],
    cells: [
      { cell_key: CELL_5G, role: "target", prb_before: 92, prb_after: null, prb_after_range: [74, 92] },
      { cell_key: "DEMO-C-S1-L800", role: "neighbour", prb_before: 30, prb_after: null, prb_after_range: [30, 34] },
    ],
  },
};

export const SYNTHETIC = { dataset_revision: "demo", is_synthetic: true, period_start: DAYS[0], period_end: DAYS[2], name: null, cells: CELLS.length, active: true };
/** The import service before any file was sent. A test replaces it with its own answers. */
const IMPORT: Record<string, unknown> = { state: { files: [], ready: false, publish: null, bands: ["L800", "L1800"] }, networks: [SYNTHETIC] };

type Reply = (route: Route) => unknown;
const V3: Record<string, Reply> = {
  "console/cells": () => ({
    is_synthetic: true,
    cells: {
      cell_key: CELLS.map((c) => c.key), site_id: CELLS.map((c) => site(c.key)), sector: CELLS.map((c) => sector(c.key)),
      technology: CELLS.map((c) => technology(c.key)), band: CELLS.map((c) => band(c.key)), azimuth_deg: CELLS.map((c) => sector(c.key) * 120 - 120),
      longitude: CELLS.map((c) => c.lon), latitude: CELLS.map((c) => c.lat),
      days_congested: CELLS.map(daysCongested), days_observed: CELLS.map(() => 3), lost_users_month: CELLS.map(lost), lost_gb_month: CELLS.map((c) => lost(c) * 4),
    },
    sites: SITES,
  }),
  "console/days": () => ({
    days: DAYS.map((name, at) => ({
      day: name, cells_observed: CELLS.length, congested: day(at).filter(isCongested).length,
      avg_load: mean(day(at).map((k) => k.prb)), avg_throughput: mean(day(at).map((k) => k.throughput_kbps)), avg_cqi: 10,
    })),
  }),
  "console/areas": () => ({ available: false, sites: {}, units: [] }),
  summary: () => ({ is_synthetic: true, cells: CELLS.length, rules: RULES }),
  recommendations: () => ({ is_synthetic: true, total: RECOMMENDATIONS.length, items: RECOMMENDATIONS }),
};
DAYS.forEach((name, at) => { V3[`console/days/${name}`] = () => dayColumns(at); });
CELLS.forEach(({ key }) => {
  V3[`cells/${key}`] = () => cellDetail(key);
  V3[`cells/${key}/actions`] = () => ({ cell_key: key, actions: ACTIONS });
  V3[`cells/${key}/simulate`] = (route) => ANSWERS[route.request().postDataJSON().action_id]
    ?? route.fulfill({ status: 422, json: { detail: "Pas de prédiction : trop peu de sites voisins sur cette bande." } });
});
const EVIDENCE: Record<string, unknown> = {
  rasters: { rasters: [] }, "ins/indicators": { indicators: [] }, roads: { status: "deferred" }, "population-dots": { status: "deferred" }, buildings: { status: "deferred" },
};

export interface MockApi {
  /** Requests that no fixture answers. */
  unexpected: string[];
  /** Console errors that the test provokes on purpose. */
  expectedErrors: RegExp[];
  /** The next request to this /api/v1/v3 path fails with a 503. */
  failNext(path: string, detail?: string): void;
}

/** Answers every request that would leave the web server. */
export async function mockApi(page: Page): Promise<MockApi> {
  const unexpected: string[] = [];
  const failures = new Map<string, string>();
  // The basemap: a plain background, and fonts without letters.
  await page.route((url) => url.hostname !== "localhost" && url.hostname !== "127.0.0.1", (route) => (route.request().url().includes("/styles/")
    ? route.fulfill({ json: { version: 8, glyphs: "https://fonts.invalid/{fontstack}/{range}.pbf", sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#EEEEEE" } }] } })
    : route.fulfill({ body: "", contentType: "application/x-protobuf" })));
  await page.route(/^https?:\/\/[^/]+\/(api|tiles)\//, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    const v3 = path.replace("/api/v1/v3/", "");
    const detail = failures.get(v3);
    if (detail) {
      failures.delete(v3);
      return route.fulfill({ status: 503, json: { detail } });
    }
    const imported = IMPORT[path.replace("/api/v1/import/", "")];
    if (imported) return route.fulfill({ json: imported });
    const evidence = EVIDENCE[path.replace("/api/v1/evidence/", "")];
    if (evidence) return route.fulfill({ json: evidence });
    if (!V3[v3]) {
      unexpected.push(path);
      return route.fulfill({ status: 404, json: { detail: "Not mocked" } });
    }
    const body = await V3[v3](route);
    if (body) await route.fulfill({ json: body });
  });
  return { unexpected, expectedErrors: [], failNext: (path, detail = "Out of service") => { failures.set(path, detail); } };
}
