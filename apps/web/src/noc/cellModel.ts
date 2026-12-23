// The site tree and the state of each cell on the day shown. These run on the
// page: for the whole network, copying the data to the worker and back took
// several times longer than the work itself.
import type { BaselineCell, Observation } from "./consoleData";

export function parseCellName(cellName: string) {
  const parts = String(cellName || "").split("_");
  if (parts.length < 3) return { siteName: String(cellName || "").trim(), antenna: "", cellNum: 0 };
  const siteName = `${parts[0]}_${parts[1]}`;
  const suffix = parts.slice(2).join("_");
  const match = suffix.match(/^([a-zA-Z]+)(\d+)$/);
  if (!match) return { siteName, antenna: suffix.toLowerCase(), cellNum: 0 };
  return { siteName, antenna: match[1].toLowerCase(), cellNum: Number.parseInt(match[2], 10) || 0 };
}

export interface SiteCell {
  cellName: string;
  cellNum: number;
  frequency_band: string;
  type: string;
  localcell_id: string;
  azimuth: number;
}

export interface SiteTree {
  name: string;
  enodeb_name: string;
  place: string;
  longitude: number;
  latitude: number;
  antennas: Record<string, { id: string; azimuth: number; band: string; type: string; cells: SiteCell[] }>;
}

export function buildSiteHierarchy(baseline: Record<string, Partial<BaselineCell>>): Record<string, SiteTree> {
  const hierarchy: Record<string, SiteTree> = {};
  for (const [cellName, cell] of Object.entries(baseline || {})) {
    const info = cell as BaselineCell;
    const parsed = parseCellName(cellName);
    const siteName = info.site_id || parsed.siteName;
    const antenna = info.sector || parsed.antenna;
    const type = info.cell_fdd_tdd_indication || "FDD";
    const site = (hierarchy[siteName] ??= {
      name: siteName,
      enodeb_name: info.enodeb_name,
      place: info.place || "",
      longitude: info.longitude,
      latitude: info.latitude,
      antennas: {},
    });
    const sector = (site.antennas[antenna] ??= { id: antenna, azimuth: info.azimuth, band: info.frequency_band, type, cells: [] });
    sector.cells.push({ cellName, cellNum: parsed.cellNum, frequency_band: info.frequency_band, type, localcell_id: info.localcell_id, azimuth: info.azimuth });
  }
  for (const site of Object.values(hierarchy)) {
    for (const antenna of Object.values(site.antennas)) {
      antenna.cells.sort((left, right) => left.cellNum - right.cellNum || left.cellName.localeCompare(right.cellName));
      antenna.type = [...new Set(antenna.cells.map((cell) => cell.type))].join(" + ");
      antenna.band = [...new Set(antenna.cells.map((cell) => cell.frequency_band))].join(", ");
    }
  }
  return hierarchy;
}

/** An observation from the API, or from an imported file with its own KPI names. */
type DayObservation = Partial<Observation> & Record<string, unknown>;

function cellStatus(obs: DayObservation | null | undefined, cqiThreshold: number): string {
  if (!obs) return "no-data";
  if (obs.congested) return "congested";
  if (obs.cqi != null && Number(obs.cqi) < cqiThreshold) return "poor-cqi";
  if (obs.load == null) return "no-data";
  if (Number(obs.load) === 0) return "idle";
  return Number(obs.load) >= 70 ? "high-load" : "normal";
}

function cellColor(obs: DayObservation | null | undefined, cqiThreshold: number, colors: Record<string, string>): string {
  if (obs?.congested) return colors.CONGESTED;
  if (obs?.cqi != null && Number(obs.cqi) < cqiThreshold) return colors.CQI_POOR;
  const load = obs?.load == null ? NaN : Number(obs.load);
  if (!Number.isFinite(load)) return colors.NO_DATA;
  if (load === 0) return colors.IDLE;
  if (load < 30) return colors.HEALTHY;
  if (load < 50) return colors.LOW_LOAD;
  if (load < 70) return colors.MEDIUM_LOAD;
  return load < 85 ? colors.HIGH_LOAD : colors.CONGESTED;
}

/** What the map and the panels show of a cell on one day; no observation is "no data". */
export function dayProperties(obs: DayObservation | null | undefined, cqiThreshold: number, colors: Record<string, string>) {
  const cqi = obs?.cqi ?? null;
  const ta = obs?.ta ?? obs?.timing_advance ?? obs?.avg_ta ?? obs?.ta_avg ?? null;
  return {
    status: cellStatus(obs, cqiThreshold),
    color: cellColor(obs, cqiThreshold, colors),
    opacity: obs ? 0.75 : 0.35,
    load: obs?.load ?? null,
    congested: Boolean(obs?.congested),
    issue_type: obs?.issue_type || "Normal",
    root_cause: obs?.root_cause || "-",
    severity: obs?.severity ?? 0,
    health_score: obs?.health_score ?? 100,
    throughput: obs?.throughput ?? null,
    cqi,
    has_low_cqi: cqi !== null && Number(cqi) < cqiThreshold,
    active_users: obs?.active_users ?? obs?.kpi_column ?? null,
    rrc_users: obs?.rrc_users ?? obs?.kpi_column ?? null,
    traffic: obs?.traffic ?? null,
    traffic_loss_ue: obs?.traffic_loss_ue ?? 0,
    traffic_loss_gb: obs?.traffic_loss_gb ?? 0,
    ta,
    signal_power: obs?.signal_power ?? null,
    dynamic_radius_supported: obs?.dynamic_radius_supported == null ? ta !== null : Boolean(obs.dynamic_radius_supported),
  };
}
