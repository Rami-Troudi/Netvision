// Radio workspace model: pure functions shared by the panel, the map layers
// and the tests. It reads the retained cell-grain performance API and never
// invents antenna facts: sector orientation is schematic (evenly spread per
// site) because the Orange inventory carries no azimuth.

export type RadioTechnology = "4G" | "5G";

export const RADIO_METRICS = ["dl_prb", "dl_throughput", "active_dl_users", "reported_cqi", "dl_traffic"] as const;
export type RadioMetricKey = (typeof RADIO_METRICS)[number];

export const RADIO_METRIC_LABELS: Record<RadioMetricKey, string> = {
  dl_prb: "Charge PRB DL",
  dl_throughput: "Débit DL",
  active_dl_users: "Utilisateurs actifs DL",
  reported_cqi: "CQI",
  dl_traffic: "Trafic DL",
};

/**
 * Congestion rule agreed for NetVision V3 (Orange PRB thresholds as used in
 * Smart Capex): a cell is congested when all three hold. Units follow the
 * source KPI contract (PRB in %, throughput in Mbps, users as a count); the
 * registry still marks them "source unit" until Orange confirms them.
 */
export const RADIO_THRESHOLDS = {
  prbCongested: 80,
  throughputLow: { "4G": 3, "5G": 10 },
  usersHigh: 2.5,
  prbWatch: 70,
} as const;

export type CellState = "congested" | "high_load" | "watch" | "healthy" | "no_data";

export const CELL_STATE_LABELS: Record<CellState, string> = {
  congested: "Congestionnée",
  high_load: "Charge élevée",
  watch: "Sous surveillance",
  healthy: "Normale",
  no_data: "Sans KPI",
};

/**
 * Orange Design System data-display colours. Only problem states are
 * coloured; healthy cells use the neutral grey so the highlight stands out
 * (ODS: "pair the highlight with the neutral colour"). Values are the ODS
 * functional dataviz tokens, with the Boosted dark-mode variants.
 */
export const CELL_STATE_MAP_COLORS: Record<"light" | "dark", Record<CellState, string>> = {
  light: { congested: "#cd3c14", high_load: "#f16e00", watch: "#ffcc00", healthy: "#666666", no_data: "#cccccc" },
  dark: { congested: "#ff4d4d", high_load: "#ff7900", watch: "#ffcc00", healthy: "#999999", no_data: "#595959" },
};

/** CSS custom properties defined per theme in styles.css, for swatches in panels. */
export const CELL_STATE_CSS: Record<CellState, string> = {
  congested: "var(--state-congested)",
  high_load: "var(--state-high-load)",
  watch: "var(--state-watch)",
  healthy: "var(--state-healthy)",
  no_data: "var(--state-no-data)",
};

export interface RadioCell {
  id: string;
  cellName: string;
  cellId: string | null;
  siteId: string | null;
  nodeName: string | null;
  coordinates: [number, number];
  prb: number | null;
  throughput: number | null;
  users: number | null;
  cqi: number | null;
  traffic: number | null;
  state: CellState;
  isSynthetic: boolean;
}

export interface PerformanceFeature {
  id: string;
  geometry: { type: "Point"; coordinates: number[] };
  properties: {
    object_id: string;
    value: number | null;
    cell_name?: string | null;
    cell_id?: string | null;
    parent_site_id?: string | null;
    node_name?: string | null;
  };
}

export interface PerformanceCollection {
  features: PerformanceFeature[];
  is_synthetic?: boolean;
  period?: string;
}

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function classifyCell(prb: number | null, throughput: number | null, users: number | null, technology: RadioTechnology = "4G"): CellState {
  if (prb === null) return "no_data";
  const t = RADIO_THRESHOLDS;
  if (prb > t.prbCongested) {
    const lowThroughput = throughput !== null && throughput < t.throughputLow[technology];
    const manyUsers = users !== null && users > t.usersHigh;
    return lowThroughput && manyUsers ? "congested" : "high_load";
  }
  return prb > t.prbWatch ? "watch" : "healthy";
}

/** Join the per-metric collections on the cell key into one record per cell. */
export function buildCells(collections: Partial<Record<RadioMetricKey, PerformanceCollection>>, technology: RadioTechnology = "4G"): RadioCell[] {
  const base = collections.dl_prb ?? Object.values(collections).find(Boolean);
  if (!base) return [];
  const lookup = (key: RadioMetricKey) => {
    const map = new Map<string, number | null>();
    for (const feature of collections[key]?.features ?? []) map.set(feature.id, finite(feature.properties.value));
    return map;
  };
  const values = Object.fromEntries(RADIO_METRICS.map((key) => [key, lookup(key)])) as Record<RadioMetricKey, Map<string, number | null>>;
  const isSynthetic = Boolean(base.is_synthetic);
  return base.features
    .filter((feature) => feature.geometry?.coordinates?.length >= 2)
    .map((feature) => {
      const p = feature.properties;
      const prb = values.dl_prb.get(feature.id) ?? null;
      const throughput = values.dl_throughput.get(feature.id) ?? null;
      const users = values.active_dl_users.get(feature.id) ?? null;
      return {
        id: feature.id,
        cellName: p.cell_name || p.cell_id || feature.id,
        cellId: p.cell_id ?? null,
        siteId: p.parent_site_id ?? null,
        nodeName: p.node_name ?? null,
        coordinates: [feature.geometry.coordinates[0], feature.geometry.coordinates[1]] as [number, number],
        prb,
        throughput,
        users,
        cqi: values.reported_cqi.get(feature.id) ?? null,
        traffic: values.dl_traffic.get(feature.id) ?? null,
        state: classifyCell(prb, throughput, users, technology),
        isSynthetic,
      };
    });
}

const mean = (items: Array<number | null>): number | null => {
  const valid = items.filter((v): v is number => v !== null);
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
};

export interface NetworkSummary {
  total: number;
  counts: Record<CellState, number>;
  avgPrb: number | null;
  avgThroughput: number | null;
  avgUsers: number | null;
  avgCqi: number | null;
  /** Share of cells with KPIs that are not congested and not at high load, 0–100. */
  healthScore: number | null;
  congestionRate: number | null;
  /** Sum of the excess-load share of DL traffic on congested cells (source traffic unit). */
  trafficAtRisk: number;
  /** Active users above the congestion threshold share on congested cells. */
  usersAtRisk: number;
}

/** Share of a cell's load above the congestion threshold (0 when below). */
export function excessShare(prb: number | null): number {
  if (prb === null || prb <= RADIO_THRESHOLDS.prbCongested) return 0;
  return (prb - RADIO_THRESHOLDS.prbCongested) / prb;
}

export function summarize(cells: RadioCell[]): NetworkSummary {
  const counts: Record<CellState, number> = { congested: 0, high_load: 0, watch: 0, healthy: 0, no_data: 0 };
  let trafficAtRisk = 0;
  let usersAtRisk = 0;
  for (const cell of cells) {
    counts[cell.state] += 1;
    if (cell.state === "congested") {
      const share = excessShare(cell.prb);
      trafficAtRisk += (cell.traffic ?? 0) * share;
      usersAtRisk += (cell.users ?? 0) * share;
    }
  }
  const withData = cells.length - counts.no_data;
  return {
    total: cells.length,
    counts,
    avgPrb: mean(cells.map((c) => c.prb)),
    avgThroughput: mean(cells.map((c) => c.throughput)),
    avgUsers: mean(cells.map((c) => c.users)),
    avgCqi: mean(cells.map((c) => c.cqi)),
    healthScore: withData ? ((counts.healthy + counts.watch) / withData) * 100 : null,
    congestionRate: withData ? (counts.congested / withData) * 100 : null,
    trafficAtRisk,
    usersAtRisk,
  };
}

const STATE_RANK: Record<CellState, number> = { congested: 0, high_load: 1, watch: 2, healthy: 3, no_data: 4 };

/** Alerts: congested first, then high load, worst PRB first. */
export function alertCells(cells: RadioCell[], limit = 50): RadioCell[] {
  return cells
    .filter((c) => c.state === "congested" || c.state === "high_load")
    .sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || (b.prb ?? 0) - (a.prb ?? 0))
    .slice(0, limit);
}

export type ActionFamily = "OPEX" | "CAPEX";

export interface RadioAction {
  id: string;
  label: string;
  family: ActionFamily;
  /** Recovery prior from the project's source of truth (cahier / project brief). */
  recoveryRate: number | null;
  description: string;
}

/**
 * Actions referenced by the cahier. OPEX applies to 4G and 5G; CAPEX follows
 * the simple ladder band → sector → new site. New-site recovery is not given
 * by the source, so it stays advisory with no estimate.
 */
export const RADIO_ACTIONS: RadioAction[] = [
  { id: "downtilt", label: "Downtilt de la cellule", family: "OPEX", recoveryRate: 0.15, description: "Réduire l’empreinte de la cellule pour soulager la charge en bordure." },
  { id: "uptilt_facing", label: "Uptilt du site en vis-à-vis", family: "OPEX", recoveryRate: 0.15, description: "Élargir la cellule voisine en face pour reprendre une partie du trafic." },
  { id: "tilt_power", label: "Ajustement tilt / puissance", family: "OPEX", recoveryRate: 0.15, description: "Ajuster conjointement tilt et puissance de la cellule." },
  { id: "interband_balancing", label: "Équilibrage de charge inter-bandes", family: "OPEX", recoveryRate: 0.4, description: "Déplacer des utilisateurs vers une autre bande du même site." },
  { id: "neighbour_offload", label: "Délestage vers les voisines", family: "OPEX", recoveryRate: 0.35, description: "Optimiser les relations de voisinage pour délester vers les cellules proches." },
  { id: "add_band", label: "Ajout de bande / porteuse", family: "CAPEX", recoveryRate: 0.5, description: "Ajouter une porteuse ou une bande sur le site." },
  { id: "add_sector", label: "Ajout de secteur", family: "CAPEX", recoveryRate: 0.85, description: "Ajouter un secteur pour découper la charge géographique." },
  { id: "new_site", label: "Nouveau site", family: "CAPEX", recoveryRate: null, description: "Planification d’un nouveau site : estimation non disponible (taux non défini par le cahier)." },
];

export interface ActionEstimate {
  action: RadioAction;
  /** Recovered DL traffic, in the source traffic unit. */
  recoveredTraffic: number | null;
  recoveredUsers: number | null;
  prbBefore: number | null;
  prbAfter: number | null;
  throughputBefore: number | null;
  throughputAfter: number | null;
}

/**
 * Indicative estimate only: the recovery prior removes that share of the load
 * above the congestion threshold. Throughput scales with the freed PRB share.
 * This is not a radio simulation.
 */
export function estimateAction(cell: RadioCell, action: RadioAction): ActionEstimate {
  const rate = action.recoveryRate;
  const share = excessShare(cell.prb);
  if (rate === null || cell.prb === null) {
    return { action, recoveredTraffic: null, recoveredUsers: null, prbBefore: cell.prb, prbAfter: null, throughputBefore: cell.throughput, throughputAfter: null };
  }
  const prbAfter = cell.prb - rate * Math.max(0, cell.prb - RADIO_THRESHOLDS.prbCongested);
  const throughputAfter = cell.throughput !== null && prbAfter > 0 ? cell.throughput * (cell.prb / prbAfter) : null;
  return {
    action,
    recoveredTraffic: cell.traffic !== null ? cell.traffic * share * rate : null,
    recoveredUsers: cell.users !== null ? cell.users * share * rate : null,
    prbBefore: cell.prb,
    prbAfter,
    throughputBefore: cell.throughput,
    throughputAfter,
  };
}

/** Recommendations for a cell, ranked by recovered users then traffic (no monetisation). */
export function recommendActions(cell: RadioCell): ActionEstimate[] {
  if (cell.state !== "congested" && cell.state !== "high_load") return [];
  const estimates = RADIO_ACTIONS.map((action) => estimateAction(cell, action));
  const advisoryLast = (e: ActionEstimate) => (e.action.recoveryRate === null ? 1 : 0);
  const opexFirst = (e: ActionEstimate) => (e.action.family === "OPEX" ? 0 : 1);
  return estimates.sort((a, b) =>
    advisoryLast(a) - advisoryLast(b)
    || (b.recoveredUsers ?? 0) - (a.recoveredUsers ?? 0)
    || (b.recoveredTraffic ?? 0) - (a.recoveredTraffic ?? 0)
    || (b.action.recoveryRate ?? 0) - (a.action.recoveryRate ?? 0)
    || opexFirst(a) - opexFirst(b));
}

export function histogram(values: Array<number | null>, edges: number[]): number[] {
  const bins = new Array(edges.length - 1).fill(0);
  for (const value of values) {
    if (value === null) continue;
    for (let i = 0; i < edges.length - 1; i += 1) {
      const last = i === edges.length - 2;
      if (value >= edges[i] && (value < edges[i + 1] || (last && value <= edges[i + 1]))) {
        bins[i] += 1;
        break;
      }
    }
  }
  return bins;
}

/**
 * Schematic sector wedges. Cells of one site are spread evenly around the
 * physical site because antenna azimuth is not part of the Orange inventory.
 */
export function sectorPolygon(center: [number, number], azimuthDeg: number, radiusM: number, beamDeg = 60, steps = 8): number[][] {
  const [lon, lat] = center;
  const metersPerDegLat = 111_320;
  const metersPerDegLon = 111_320 * Math.cos((lat * Math.PI) / 180);
  const ring: number[][] = [[lon, lat]];
  for (let i = 0; i <= steps; i += 1) {
    const bearing = ((azimuthDeg - beamDeg / 2 + (beamDeg * i) / steps) * Math.PI) / 180;
    ring.push([lon + (Math.sin(bearing) * radiusM) / metersPerDegLon, lat + (Math.cos(bearing) * radiusM) / metersPerDegLat]);
  }
  ring.push([lon, lat]);
  return ring;
}

export interface SectorFeatureProps {
  id: string;
  state: CellState;
  prb: number | null;
  name: string;
}

export function cellSiteCenter(cells: RadioCell[]): Map<string, [number, number]> {
  const sums = new Map<string, { x: number; y: number; n: number }>();
  for (const cell of cells) {
    const key = cell.siteId ?? cell.id;
    const entry = sums.get(key) ?? { x: 0, y: 0, n: 0 };
    entry.x += cell.coordinates[0];
    entry.y += cell.coordinates[1];
    entry.n += 1;
    sums.set(key, entry);
  }
  return new Map([...sums].map(([key, v]) => [key, [v.x / v.n, v.y / v.n] as [number, number]]));
}

export function sectorFeatures(cells: RadioCell[], radiusM = 260) {
  const centers = cellSiteCenter(cells);
  const bySite = new Map<string, RadioCell[]>();
  for (const cell of cells) {
    const key = cell.siteId ?? cell.id;
    bySite.set(key, [...(bySite.get(key) ?? []), cell]);
  }
  const features: Array<{ type: "Feature"; id: string; geometry: { type: "Polygon"; coordinates: number[][][] }; properties: SectorFeatureProps }> = [];
  for (const [site, siteCells] of bySite) {
    const center = centers.get(site)!;
    const ordered = [...siteCells].sort((a, b) => a.cellName.localeCompare(b.cellName));
    const beam = Math.min(100, 330 / Math.max(1, ordered.length));
    ordered.forEach((cell, index) => {
      const azimuth = (360 / ordered.length) * index;
      features.push({
        type: "Feature",
        id: cell.id,
        geometry: { type: "Polygon", coordinates: [sectorPolygon(center, azimuth, radiusM, beam)] },
        properties: { id: cell.id, state: cell.state, prb: cell.prb, name: cell.cellName },
      });
    });
  }
  return { type: "FeatureCollection" as const, features };
}

export function cellPointFeatures(cells: RadioCell[]) {
  return {
    type: "FeatureCollection" as const,
    features: cells.map((cell) => ({
      type: "Feature" as const,
      id: cell.id,
      geometry: { type: "Point" as const, coordinates: cell.coordinates },
      properties: {
        id: cell.id,
        state: cell.state,
        prb: cell.prb ?? 0,
        name: cell.cellName,
        rank: STATE_RANK[cell.state],
      },
    })),
  };
}

export function formatNumber(value: number | null, digits = 1, unit = ""): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const text = value.toLocaleString("fr-FR", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  return unit ? `${text} ${unit}` : text;
}

export function compactNumber(value: number): string {
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} k`;
  return value.toLocaleString("fr-FR", { maximumFractionDigits: 0 });
}
