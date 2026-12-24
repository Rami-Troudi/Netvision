// Data for the page: turns the answers of the API into the structures it shows (cells,
// daily observations, recommendation cards, before and after of a simulation).
import type { Alternative, CellAction, CellDetail, Evidence, Recommendation, Setting, ShareNeeded, SimRequest, SimResult, Summary } from "../radio/model";
import { csvText } from "./csv";
import { decimal, percent, serverText, siteText, t } from "./text";

export interface BaselineCell {
  longitude: number;
  latitude: number;
  azimuth: number;
  frequency_band: string;
  site_label: string;
  site_id: string;
  sector: string;
  place: string;
  localcell_id: string;
  cell_technology: string;
  technology: string;
  days_congested: number | null;
  days_observed: number | null;
  lost_users_month: number;
  lost_gb_month: number;
}

export interface Observation {
  load: number | null;
  throughput: number | null;
  traffic: number | null;
  active_users: number | null;
  cqi: number | null;
  ta: number | null;
  congested: boolean;
  severity: number;
  issue_type: string;
  root_cause: string;
  health_score: number;
  traffic_loss_ue: number;
  traffic_loss_gb: number;
}

export interface DayStats {
  cells_observed: number;
  congested: number;
  congestion_rate: number;
  avg_load: number;
  avg_throughput: number;
  avg_cqi: number;
}

export interface TimelineEntry {
  timestamp: string;
  filename: string;
  stats: DayStats;
}

export type Rules = Pick<Summary["rules"], "prb_congested" | "users_high" | "throughput_low_kbps">;

interface CellColumns {
  cell_key: string[];
  site_id: string[];
  sector: number[];
  technology: string[];
  band: string[];
  azimuth_deg: number[];
  longitude: number[];
  latitude: number[];
  days_congested: Array<number | null>;
  days_observed: Array<number | null>;
  lost_users_month: Array<number | null>;
  lost_gb_month: Array<number | null>;
}

interface DayColumns {
  dataset_revision: string;
  prb: Array<number | null>;
  throughput_kbps: Array<number | null>;
  users: Array<number | null>;
  traffic_gb: Array<number | null>;
  cqi: Array<number | null>;
  ta_p90_m: Array<number | null>;
  congested: Array<boolean | null>;
}

/** Below this CQI the engine calls a cell coverage limited. */
export const CQI_WEAK = 7;
/** One LTE timing-advance step, in metres. */
export const TA_STEP_M = 78;

/** "07-12-2026" from "2026-12-07": the console's timeline format. */
export function timelineLabel(day: string): string {
  return day.split("-").reverse().join("-");
}

const ISSUES: Record<string, string> = {
  "Congestion Confirmed": t("Congestion confirmed"),
  "Load Warning": t("Load warning"),
  "Weak Radio Quality": t("Weak radio quality"),
  Normal: t("Normal"),
};
export const issueText = (type: string): string => ISSUES[type] ?? type;

/**
 * Severity on 100: load above the threshold weighs most, then low throughput,
 * many users and weak radio. A cell that is not congested stays below 50.
 */
export function gradeCell(
  technology: string,
  kpi: { load: number | null; throughput: number | null; users: number | null; cqi: number | null; congested: boolean },
  rules: Rules,
): Pick<Observation, "severity" | "issue_type" | "root_cause" | "health_score"> {
  const low = rules.throughput_low_kbps[technology] ?? rules.throughput_low_kbps["4G"];
  const saturated = kpi.load !== null && kpi.load > rules.prb_congested;
  const slow = kpi.throughput !== null && kpi.throughput < low;
  const crowded = kpi.users !== null && kpi.users > rules.users_high;
  const weak = kpi.cqi !== null && kpi.cqi < CQI_WEAK;
  const causes: string[] = [];
  if (saturated) causes.push(`PRB load above ${rules.prb_congested}%`);
  if (slow) causes.push(`throughput below ${low / 1000} Mbps`);
  if (crowded) causes.push(`more than ${rules.users_high} active users`);
  if (weak) causes.push(`CQI below ${CQI_WEAK}`);
  let severity = (saturated ? 45 : 0) + (slow ? 20 : 0) + (crowded ? 20 : 0) + (weak ? 15 : 0);
  if (!kpi.congested) severity = Math.min(severity, 49);
  const issue = kpi.congested ? "Congestion Confirmed" : weak ? "Weak Radio Quality" : saturated ? "Load Warning" : "Normal";
  return { severity, issue_type: issue, root_cause: causes.join("; ") || "Normal", health_score: 100 - severity };
}

const API = "/api";

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API + path, init);
  if (!res.ok) {
    const detail = ((await res.json().catch(() => null)) as { detail?: unknown } | null)?.detail;
    throw new Error(typeof detail === "string" ? serverText(detail) : `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export interface ActionInfo {
  name: string;
  timeline: "court_terme" | "moyen_terme" | "long_terme";
  effect: string;
}

/** The console's action names for the engine's actions. */
export const ACTIONS: Record<string, ActionInfo> = {
  downtilt: { name: t("Tilt Adjustment"), timeline: "court_terme", effect: t("Tilt the antenna down to shrink its footprint and reduce interference") },
  tilt_power: { name: t("Power Adjustment"), timeline: "court_terme", effect: t("Change the transmit power within the cell's configured maximum") },
  uptilt_facing: { name: t("Uptilt Facing Site"), timeline: "court_terme", effect: t("Raise the facing cell so it takes over edge users") },
  interband_balancing: { name: t("Load Rebalancing"), timeline: "court_terme", effect: t("Move load to the other bands of the same sector") },
  neighbour_offload: { name: t("Neighbor Offload"), timeline: "court_terme", effect: t("Move load to less loaded neighbor cells") },
  add_band: { name: t("Carrier Extension"), timeline: "moyen_terme", effect: t("Add a band that the sector does not have yet") },
  add_sector: { name: t("Add Sector"), timeline: "long_terme", effect: t("Split the traffic with an extra sector on the site") },
  new_site: { name: t("Add Capacity Site"), timeline: "long_terme", effect: t("Build a new site to take part of the traffic") },
};

/** "Neighbor Offload + Add Sector" when two actions go together. */
export const actionName = (id: string, also?: string | null): string =>
  [id, also].flatMap((a) => (a ? [ACTIONS[a]?.name ?? a] : [])).join(" + ");

export interface RecommendationCard {
  actionId: string;
  title: string;
  timeline: ActionInfo["timeline"];
  family: string;
  reason: string;
  recoveryPct: number | null;
  gainUe: number | null;
  gainGb: number | null;
  daysBefore: number | null;
  daysAfter: number | null;
  /** Days left congested at the two ends of the range. */
  daysRange: [number, number] | null;
  /** Cells that the action would overload. */
  spills: number;
  /** The setting that the engine kept, for the simulator. */
  setting: Setting;
  evidence: Evidence | null;
}

const EXCLUSIONS: Record<string, string> = {
  coverage_limited: t("Adding capacity would not help: radio quality is weak. Check coverage, obstacles and interference first."),
  no_simulation: t("No action can be simulated for this cell: it has no other band and no neighbor close enough."),
  core_limited: t("Adding capacity would not help: connections to the core network fail (S1). Check the transmission link first."),
};

const TIMELINES: Array<ActionInfo["timeline"]> = ["court_terme", "moyen_terme", "long_terme"];
const slowest = (...ids: Array<string | undefined>) =>
  TIMELINES[Math.max(0, ...ids.map((id) => TIMELINES.indexOf(ACTIONS[id ?? ""]?.timeline)))];

const pct = (v: number | null | undefined) => (v == null ? null : Math.round(v * 100));

/** Recommendation first, then the engine's alternatives. */
export function recommendationCards(detail: Pick<CellDetail, "congestion" | "recommendation">): { cards: RecommendationCard[]; message: string } {
  const { congestion, recommendation: rec } = detail;
  if (rec?.exclusion) return { cards: [], message: EXCLUSIONS[rec.exclusion] ?? t("No capacity action applies to this cell.") };
  if (!rec?.action_id) {
    const days = congestion?.days_congested ?? 0;
    return { cards: [], message: days > 0 ? t("No action needed: congested on only {0} of {1} days.", days, congestion?.days_observed) : t("No action needed: this cell is not congested.") };
  }
  const card = (a: Omit<Alternative, "family" | "label" | "helpers" | "reason"> & { family: string | null; reason: string | null }): RecommendationCard => ({
    actionId: a.action_id,
    title: actionName(a.action_id, a.setting?.also?.action_id),
    timeline: slowest(a.action_id, a.setting?.also?.action_id),
    family: a.family ?? "",
    reason: serverText(a.reason).replace(/^\p{Ll}/u, (first) => first.toUpperCase()),
    recoveryPct: pct(a.recovery_rate),
    gainUe: a.recovered_users_month,
    gainGb: a.recovered_gb_month,
    daysBefore: a.days_before ?? null,
    daysAfter: a.days_after ?? null,
    daysRange: a.days_after_range ?? null,
    spills: a.overloads?.length ?? 0,
    setting: a.setting ?? {},
    evidence: a.evidence ?? null,
  });
  const first = card({ ...rec, action_id: rec.action_id });
  return { cards: [first, ...(rec.alternatives ?? []).map(card)], message: "" };
}

export interface ConsoleSimResult {
  action: string;
  before: { load: number | null; throughput: number | null };
  after: { load: number | null; throughput: number | null };
  /** The other cells; `after` is the middle of `range` when only a range is known. */
  affected: Array<{ name: string; delta: number; before: number; after: number; range?: [number, number] }>;
  verdict: string;
  /** Load after the action when only a range is known; `after.load` is then null. */
  loadRange?: [number, number];
  /** Why this result deserves extra care. */
  warnings: string[];
  /** What the result rests on. */
  basis: string;
  /** What the result is based on and what it does not say. */
  note: string;
  /** Active users before and after, when the result gives them. */
  activeUsers?: [number, number];
}

/** Actions whose users are placed by the radio model. */
const RADIO_ACTIONS = new Set(["downtilt", "tilt_power", "uptilt_facing", "add_sector", "new_site"]);

/** The change of load, in words; a range when only its two ends are known. */
function changeText(name: string, low: number, high: number): string {
  const points = (value: number) => decimal(Math.abs(value));
  if (Math.max(Math.abs(low), Math.abs(high)) < 0.05) return t("{0}: no visible change.", name);
  if (low === high) return low < 0 ? t("{0} falls by {1} points.", name, points(low)) : t("{0} rises by {1} points.", name, points(low));
  if (Math.abs(high) < 0.05) return t("{0} may fall by up to {1} points.", name, points(low));
  if (Math.abs(low) < 0.05) return t("{0} may rise by up to {1} points.", name, points(high));
  if (high < 0) return t("{0} may fall by {1} to {2} points.", name, points(high), points(low));
  if (low > 0) return t("{0} may rise by {1} to {2} points.", name, points(low), points(high));
  return t("{0} may fall by up to {1} points or rise by up to {2}.", name, points(low), points(high));
}

/** What was simulated, how, and what is not predicted. */
function simulationNote(res: SimResult): string {
  const done = res.notes.slice(0, -1).map(serverText);
  const parts = [t("Simulated: {0}.", done.join("; "))];
  if (res.also) parts.push(t("The effects of the two actions are multiplied."));
  else if (RADIO_ACTIONS.has(res.action_id)) {
    parts.push(t("Computed from physics: 3GPP path loss and antenna pattern, flat ground, no buildings. The range covers two ways of spreading the users."));
    if (res.evidence === "physics") parts.push(t("Nothing proves this effect on a real antenna, so the range includes no change."));
  } else if (res.action_id === "add_band") parts.push(t("At best the users spread over the bands of the sector in proportion to their bandwidth; at worst nothing changes."));
  if (!res.throughput_kbps) parts.push(t("The throughput is not predicted."));
  parts.push(`${serverText(res.notes.at(-1))}.`);
  return parts.join(" ");
}

function basisText(res: SimResult, isRange: boolean): string {
  if (!isRange) return t("Estimate from a trained model, not checked on this network.");
  if (!res.also && res.action_id === "interband_balancing") return t("Not validated: two published load formulas, the range covers both.");
  return t("Physical estimate, not validated.");
}

/** What a 4G cell above 80% load needs, shown next to the share of users to enter. */
export function shareNeededText(share: ShareNeeded): string {
  const pct = (value: number) => percent(Math.round(value * 100));
  if (share.needed === null) {
    return share.most === null
      ? t("This action cannot bring this cell below 80% PRB.")
      : t("No share up to {0}, the most that can be predicted here, brings this cell below 80% PRB.", pct(share.most));
  }
  const full = share.sector_full ? ` ${t("Another band of this sector is above 80% PRB, or would go above it: balancing alone is not enough for this sector.")}` : "";
  return `${t("To go below 80% PRB, about {0} of the users must leave.", pct(share.needed))} ${t("This is the share needed, not what a setting will do.")}${full}`;
}

/** Where the center of the beam meets flat ground, in metres; null at the horizon or above. */
function beamReach(heightM: number, tiltDeg: number): number | null {
  return tiltDeg > 0 ? heightM / Math.tan((tiltDeg * Math.PI) / 180) : null;
}

/** The area that a downtilt acts on, from geometry alone. */
export function tiltAreaText(antenna: NonNullable<CellAction["antenna"]>, degrees: number): string {
  const short = (value: number) => (Number.isInteger(value) ? String(value) : decimal(value));
  const metres = (value: number | null) => (value === null || value > 10_000 ? null : String(Math.round(value / 10) * 10));
  const now = metres(beamReach(antenna.height_m, antenna.tilt_deg));
  const after = metres(beamReach(antenna.height_m, antenna.tilt_deg + degrees));
  if (after === null) return "";
  const move = now === null
    ? t("With {0}° more tilt, the center of the beam would reach the ground about {1} m from the antenna; today it points to the horizon.", short(degrees), after)
    : t("With {0}° more tilt, the center of the beam would reach the ground about {1} m from the antenna, instead of {2} m: users beyond are the most affected.", short(degrees), after, now);
  return `${move} ${t("Geometry only: flat ground, antenna at {0} m.", short(antenna.height_m))}`;
}

/** Busy-hour load of the target and of the cells around it. */
export function consoleSimResult(res: SimResult): ConsoleSimResult {
  const target = res.cells.find((c) => c.role === "target");
  if (!target) throw new Error(t("The prediction returned no result for this cell"));
  const range = target.prb_after === null ? target.prb_after_range : null;
  const [low, high] = range ?? [target.prb_after ?? target.prb_before, target.prb_after ?? target.prb_before];
  return {
    action: res.also ? "pair" : res.action_id,
    before: { load: target.prb_before, throughput: res.throughput_kbps?.[0] ?? null },
    after: { load: target.prb_after, throughput: res.throughput_kbps?.[1] ?? null },
    affected: res.cells.flatMap((c) => {
      const ends = c.prb_after === null ? c.prb_after_range : null;
      const after = ends ? (ends[0] + ends[1]) / 2 : c.prb_after;
      if (c.role === "target" || after === null) return [];
      return [{ name: c.cell_key, delta: after - c.prb_before, before: c.prb_before, after, ...(ends ? { range: ends } : {}) }];
    }),
    verdict: changeText(t("Busy-hour load"), low - target.prb_before, high - target.prb_before),
    ...(range ? { loadRange: range } : {}),
    basis: basisText(res, Boolean(range)),
    note: simulationNote(res),
    warnings: res.warnings.map(serverText),
    ...(res.active_users ? { activeUsers: res.active_users } : {}),
  };
}

/** Said by the API while the synthetic network of a first start is being made. */
const PREPARING = "preparing";
const NO_NETWORK = "no_network";
const PREPARING_WAIT_MS = 2000;

export class ConsoleData {
  private keys: string[] = [];
  private revision = "";
  private baseline: Record<string, BaselineCell> = {};
  private rules: Rules | null = null;
  private readonly days = new Map<string, Record<string, Observation>>();
  /** The latest day, asked with the network because the console opens on it. */
  private latest: { day: string; data: Promise<DayColumns> } | null = null;
  private readonly details = new Map<string, Promise<CellDetail>>();
  synthetic = false;
  recommendations = new Map<string, Recommendation>();

  /** The engine's congestion thresholds, once the network is loaded. */
  get thresholds(): Rules | null {
    return this.rules;
  }

  private fetchDay(day: string, signal?: AbortSignal) {
    return getJson<DayColumns>(`/network/days/${day}`, { signal });
  }

  /** On a first start, waits for the synthetic network and says so once. */
  private async summary(onPreparing: () => void): Promise<Summary> {
    for (let first = true; ; first = false) {
      try {
        return await getJson<Summary>("/summary");
      } catch (err) {
        const { message } = err as Error;
        if (message === NO_NETWORK) throw new Error(t("There is no network yet. Import your data."), { cause: err });
        if (message !== PREPARING) throw err;
        if (first) onPreparing();
        await new Promise((resolve) => setTimeout(resolve, PREPARING_WAIT_MS));
      }
    }
  }

  async loadNetwork(onPreparing: () => void = () => {}) {
    const summary = await this.summary(onPreparing);
    const [net, timeline, recs] = await Promise.all([
      getJson<{ dataset_revision: string; is_synthetic: boolean; cells: CellColumns; sites: Record<string, Array<string | null>> }>("/network/cells"),
      getJson<{ days: Array<Omit<DayStats, "congestion_rate"> & { day: string }> }>("/network/days").then((res) => {
        const day = res.days.at(-1)?.day;
        if (day) {
          this.latest = { day, data: this.fetchDay(day) };
          this.latest.data.catch(() => undefined); // reported by loadDay
        }
        return res;
      }),
      getJson<{ items: Recommendation[] }>("/recommendations?include_excluded=true&limit=5000"),
    ]);
    const c = net.cells;
    this.keys = c.cell_key ?? [];
    this.revision = net.dataset_revision;
    this.synthetic = net.is_synthetic;
    this.rules = summary.rules;
    this.recommendations = new Map(recs.items.map((r) => [r.cell_key, r]));
    this.baseline = {};
    this.keys.forEach((key, i) => {
      const [name, delegation, governorate] = net.sites[c.site_id[i]] ?? [];
      this.baseline[key] = {
        longitude: c.longitude[i],
        latitude: c.latitude[i],
        azimuth: c.azimuth_deg[i],
        frequency_band: c.band[i],
        site_label: name ? siteText(name) : c.site_id[i] ?? key,
        site_id: c.site_id[i],
        sector: `S${c.sector[i]}`,
        place: [delegation, governorate].filter(Boolean).join(", "),
        localcell_id: key,
        cell_technology: c.technology[i],
        technology: c.technology[i],
        days_congested: c.days_congested[i],
        days_observed: c.days_observed[i],
        lost_users_month: c.lost_users_month[i] ?? 0,
        lost_gb_month: c.lost_gb_month[i] ?? 0,
      };
    });
    const timeIndex: TimelineEntry[] = timeline.days.map(({ day, ...stats }) => ({
      timestamp: timelineLabel(day),
      filename: day,
      stats: { ...stats, congestion_rate: stats.cells_observed ? (100 * stats.congested) / stats.cells_observed : 0 },
    }));
    return { baseline: this.baseline, timeIndex, bands: [...new Set(c.band)].sort() };
  }

  async loadDay(day: string, signal?: AbortSignal): Promise<Record<string, Observation>> {
    const known = this.days.get(day);
    if (known) return known;
    const rules = this.rules;
    if (!rules) throw new Error(t("The network is not loaded yet."));
    const early = this.latest?.day === day ? this.latest.data : null;
    this.latest = null;
    const d = await (early ?? this.fetchDay(day, signal));
    // The columns have no cell names: those of another dataset would go to the wrong cells.
    if (d.dataset_revision !== this.revision) throw new Error(t("another network was loaded on the server. Reload the page."));
    const out: Record<string, Observation> = {};
    this.keys.forEach((key, i) => {
      if (d.prb[i] == null) return;
      const cell = this.baseline[key];
      const kpi = { load: d.prb[i], throughput: d.throughput_kbps[i], users: d.users[i], cqi: d.cqi[i], congested: Boolean(d.congested[i]) };
      const ta = d.ta_p90_m[i];
      out[key] = {
        load: kpi.load,
        throughput: kpi.throughput,
        traffic: d.traffic_gb[i],
        active_users: kpi.users,
        cqi: kpi.cqi,
        ta: ta == null ? null : ta / TA_STEP_M,
        congested: kpi.congested,
        ...gradeCell(cell.technology, kpi, rules),
        traffic_loss_ue: cell.lost_users_month,
        traffic_loss_gb: cell.lost_gb_month,
      };
    });
    // A month of days fits in memory; replays then need no request.
    if (this.days.size >= 31) this.days.delete(this.days.keys().next().value as string);
    this.days.set(day, out);
    return out;
  }

  /** One cell with its recommendation and daily history; asked once per cell. */
  detail(cellKey: string): Promise<CellDetail> {
    const known = this.details.get(cellKey);
    if (known) return known;
    const request = getJson<CellDetail>(`/cells/${encodeURIComponent(cellKey)}`);
    this.details.set(cellKey, request);
    // A failed request must not be remembered.
    request.catch(() => this.details.delete(cellKey));
    return request;
  }

  async recommend(cellKey: string) {
    const detail = await this.detail(cellKey);
    return { ...recommendationCards(detail), lossUe: detail.congestion?.lost_users_month ?? 0, lossGb: detail.congestion?.lost_gb_month ?? 0 };
  }

  async actions(cellKey: string): Promise<CellAction[]> {
    const { actions } = await getJson<{ actions: CellAction[] }>(`/cells/${encodeURIComponent(cellKey)}/actions`);
    return actions.map((a) => ({ ...a, reason: a.reason && serverText(a.reason) }));
  }

  async simulate(cellKey: string, actionId: string, params: Omit<SimRequest, "action_id">): Promise<ConsoleSimResult> {
    return consoleSimResult(await getJson<SimResult>(`/cells/${encodeURIComponent(cellKey)}/simulate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action_id: actionId, ...params }),
    }));
  }

  /** One row per cell: its KPIs on the day shown and the engine's recommendation. */
  exportCsv(cellKeys: string[], day: string): string {
    const obs = this.days.get(day) ?? {};
    const header = ["day", "cell_name", "site", "place", "technology", "band", "prb_load_pct", "throughput_kbps", "active_users", "cqi", "congested", "days_congested", "days_observed", "lost_users_month", "lost_gb_month", "recommended_action", "family", "recovered_users_month", "recovered_gb_month", "simulated_days_after", "reason"];
    const rows = cellKeys.map((key) => {
      const b = this.baseline[key];
      const o = obs[key];
      const r = this.recommendations.get(key);
      const action = r?.action_id ? actionName(r.action_id, r.setting?.also?.action_id) : r?.exclusion;
      return [day, key, b?.site_label, b?.place, b?.technology, b?.frequency_band, o?.load, o?.throughput, o?.active_users, o?.cqi, o ? (o.congested ? 1 : 0) : null, b?.days_congested, b?.days_observed, b?.lost_users_month, b?.lost_gb_month, action, r?.family, r?.recovered_users_month, r?.recovered_gb_month, r?.days_after, serverText(r?.reason)].map(csvText).join(",");
    });
    return [header.join(","), ...rows].join("\n");
  }
}
