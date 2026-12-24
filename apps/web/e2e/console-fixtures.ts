// A made-up network of 3 sites and 8 cells over 3 days, in the shapes of
// /api (routes.py), so that the page runs without API, database or map files.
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
    days_before: daysCongested(c), days_after: 0, days_after_range: null as [number, number] | null, overloads: [] as string[], evidence: "estimate", setting: {},
  };
}
// Not in order of gain: the worklist has to sort them.
const RECOMMENDATIONS = [
  { ...recommendation(CELL_5G, "tilt_power", "OPEX", 3, "TA p90 1200 m pour un site voisin à 600 m : -4 dB de puissance"), evidence: "physics", days_after_range: [0, 1], setting: { power_delta_db: -4 } },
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

const action = (action_id: string, family: "OPEX" | "CAPEX", evidence: string, blocked: string | null = null) =>
  ({ action_id, family, label: action_id, suggested: false, recommended: false, applicable: !blocked, reason: blocked, helpers: [], evidence, share_needed: null, share_range: null, antenna: null });
const ACTIONS = [
  { ...action("interband_balancing", "OPEX", "estimate"), share_needed: { needed: 0.32, most: 0.5, sector_full: false }, share_range: [0.1, 0.5] },
  action("neighbour_offload", "OPEX", "estimate", "Aucune cellule d’appui disponible."),
  action("tilt_power", "OPEX", "physics"),
  { ...action("downtilt", "OPEX", "physics"), share_needed: { needed: 0.32, most: 0.7, sector_full: false }, antenna: { height_m: 30, tilt_deg: 4 } },
  action("add_band", "CAPEX", "estimate"),
];

const KPIS = "KPI synthétiques, moyenne de 3 jours à l’heure de pointe";
const BALANCING = {
  is_synthetic: true, action_id: "interband_balancing", also: null, evidence: "estimate",
  notes: ["32 % des utilisateurs quittent la cellule", KPIS], warnings: [], throughput_kbps: null, active_users: null,
  cells: [
    { cell_key: BALANCED, role: "target", prb_before: 90, prb_after: 70, prb_after_range: null },
    { cell_key: "DEMO-A-S1-L2100", role: "helper", prb_before: 30, prb_after: 38, prb_after_range: null },
  ],
};

const ANSWERS: Record<string, unknown> = {
  interband_balancing: BALANCING,
  tilt_power: {
    ...BALANCING, action_id: "tilt_power", evidence: "physics",
    notes: ["puissance -4 dB", KPIS], warnings: ["En 5G, le modèle radio suppose un faisceau fixe."],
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
const DATA: Record<string, Reply> = {
  "network/cells": () => ({
    is_synthetic: true,
    cells: {
      cell_key: CELLS.map((c) => c.key), site_id: CELLS.map((c) => site(c.key)), sector: CELLS.map((c) => sector(c.key)),
      technology: CELLS.map((c) => technology(c.key)), band: CELLS.map((c) => band(c.key)), azimuth_deg: CELLS.map((c) => sector(c.key) * 120 - 120),
      longitude: CELLS.map((c) => c.lon), latitude: CELLS.map((c) => c.lat),
      days_congested: CELLS.map(daysCongested), days_observed: CELLS.map(() => 3), lost_users_month: CELLS.map(lost), lost_gb_month: CELLS.map((c) => lost(c) * 4),
    },
    sites: SITES,
  }),
  "network/days": () => ({
    days: DAYS.map((name, at) => ({
      day: name, cells_observed: CELLS.length, congested: day(at).filter(isCongested).length,
      avg_load: mean(day(at).map((k) => k.prb)), avg_throughput: mean(day(at).map((k) => k.throughput_kbps)), avg_cqi: 10,
    })),
  }),
  summary: () => ({ is_synthetic: true, cells: CELLS.length, rules: RULES }),
  recommendations: () => ({ is_synthetic: true, total: RECOMMENDATIONS.length, items: RECOMMENDATIONS }),
};
DAYS.forEach((name, at) => { DATA[`network/days/${name}`] = () => dayColumns(at); });
CELLS.forEach(({ key }) => {
  DATA[`cells/${key}`] = () => cellDetail(key);
  DATA[`cells/${key}/actions`] = () => ({ cell_key: key, actions: ACTIONS });
  DATA[`cells/${key}/simulate`] = (route) => ANSWERS[route.request().postDataJSON().action_id]
    ?? route.fulfill({ status: 422, json: { detail: "Pas de prédiction : trop peu de sites voisins sur cette bande." } });
});

/** One governorate with one delegation and one imada around DEMO-A; the other sites are in none. */
const AREAS = ["governorate", "delegation", "imada"].map((level, i, all) => ({
  type: "Feature",
  properties: { code: level, name: `Test ${level}`, level, parent: all[i - 1] ?? null, label: [10.1, 36.7] },
  geometry: { type: "MultiPolygon", coordinates: [[[[9.5, 36.4], [10.4, 36.4], [10.4, 37], [9.5, 37], [9.5, 36.4]]]] },
}));
const collection = (features: unknown[]) => ({ type: "FeatureCollection", features });
const MAP_FILES: Record<string, unknown> = {
  "areas.geojson": collection(AREAS), "tunisia.geojson": collection([]), "population-dots.geojson": collection([]),
  "census.json": [{ id: "population_total", label: "Total population", unit: "people", level: "governorate", steps: [[0, 10, "#fee5d9"], [10, null, "#a50f15"]], values: { governorate: 12 } }],
  "sprites/light.json": {}, "sprites/light@2x.json": {},
};
/** A tile file of version 3 without any tile: its header, then an empty directory and empty metadata. */
function emptyTiles(vector: boolean): Buffer {
  const file = Buffer.alloc(130);
  file.write("PMTiles");
  file.writeUInt8(3, 7);
  // Root directory, metadata, leaf directories, tiles: where each starts and its length.
  [127, 1, 128, 2, 130, 0, 130, 0].forEach((n, i) => file.writeBigUInt64LE(BigInt(n), 8 + 8 * i));
  file.writeUInt8(1, 97); // Nothing is compressed.
  file.writeUInt8(1, 98);
  file.writeUInt8(vector ? 1 : 4, 99);
  file.writeUInt8(11, 101); // Deepest zoom.
  [-1800000000, -850000000, 1800000000, 850000000].forEach((n, i) => file.writeInt32LE(n, 102 + 4 * i));
  file.write("{}", 128);
  return file;
}
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

export interface MockApi {
  /** Requests that no fixture answers. */
  unexpected: string[];
  /** Console errors that the test provokes on purpose. */
  expectedErrors: RegExp[];
  /** The next request to this /api path fails with a 503. */
  failNext(path: string, detail?: string, status?: number): void;
}

/** Answers every request that would leave the web server. */
export async function mockApi(page: Page): Promise<MockApi> {
  const unexpected: string[] = [];
  const failures = new Map<string, { status: number; detail: string }>();
  await page.route((url) => url.hostname !== "localhost" && url.hostname !== "127.0.0.1", (route) => {
    unexpected.push(route.request().url());
    return route.abort();
  });
  await page.route(/^https?:\/\/[^/]+\/(map|satellite)\//, (route) => {
    const file = decodeURIComponent(new URL(route.request().url()).pathname).replace("/map/", "");
    if (file in MAP_FILES) return route.fulfill({ json: MAP_FILES[file] });
    if (file.endsWith(".pmtiles")) return route.fulfill({ body: emptyTiles(file.startsWith("streets")), contentType: "application/octet-stream" });
    if (/^fonts\/Noto Sans (Regular|Medium|Italic)\/\d+-\d+\.pbf$/.test(file)) return route.fulfill({ body: "", contentType: "application/x-protobuf" });
    if (/\.(png|jpg)$/.test(file)) return route.fulfill({ body: PIXEL, contentType: "image/png" });
    unexpected.push(file);
    return route.fulfill({ status: 404, body: "" });
  });
  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    const name = path.replace("/api/", "");
    const failure = failures.get(name);
    if (failure) {
      failures.delete(name);
      return route.fulfill({ status: failure.status, json: { detail: failure.detail } });
    }
    const imported = IMPORT[path.replace("/api/import/", "")];
    if (imported) return route.fulfill({ json: imported });
    if (!DATA[name]) {
      unexpected.push(path);
      return route.fulfill({ status: 404, json: { detail: "Not mocked" } });
    }
    const body = await DATA[name](route);
    if (body) await route.fulfill({ json: body });
  });
  return { unexpected, expectedErrors: [], failNext: (path, detail = "Out of service", status = 503) => { failures.set(path, { status, detail }); } };
}
