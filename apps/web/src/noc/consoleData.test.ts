import { describe, expect, it, vi } from "vitest";

import type { CellDetail, SimResult } from "../radio/model";
import { ACTIONS, ConsoleData, consoleSimResult as simResult, gradeCell, loadChange, recommendationCards, shareNeededText, tiltAreaText, timelineLabel, type Rules } from "./consoleData";
import { buildSiteHierarchy, dayProperties } from "./cellModel";
import { dayDate, explore } from "./explore";
import { consoleMarkup } from "./markup";

const rules: Rules = { prb_congested: 80, users_high: 2.5, throughput_low_kbps: { "4G": 3000, "5G": 10000 } };

describe("gradeCell", () => {
  const busy = { load: 90, throughput: 5000, users: 4, cqi: 9, congested: true };

  it("uses the throughput limit of the technology", () => {
    expect(gradeCell("5G", busy, rules).root_cause).toContain("throughput below 10 Mbps");
    expect(gradeCell("4G", busy, rules).root_cause).not.toContain("throughput");
  });

  it("keeps a cell that is not congested below 50", () => {
    const grade = gradeCell("4G", { load: 95, throughput: 1000, users: 9, cqi: 5, congested: false }, rules);
    expect(grade.severity).toBe(49);
    expect(grade.issue_type).toBe("Weak Radio Quality");
  });
});

describe("dayProperties", () => {
  const colors = { CONGESTED: "congested", HIGH_LOAD: "high", HEALTHY: "healthy", NO_DATA: "none", CQI_POOR: "poor" };

  it("gives each cell the state and colour of the day", () => {
    const seen = (obs: Parameters<typeof dayProperties>[0]) => {
      const { status, color } = dayProperties(obs, 7, colors);
      return [status, color];
    };
    expect(seen({ load: 90, cqi: 5, congested: true })).toEqual(["congested", "congested"]);
    expect(seen({ load: 20, cqi: 5 })).toEqual(["poor-cqi", "poor"]);
    expect(seen({ load: 75, cqi: 9 })).toEqual(["high-load", "high"]);
    expect(seen({ load: 20, cqi: 9 })).toEqual(["normal", "healthy"]);
    expect(seen(undefined)).toEqual(["no-data", "none"]);
  });

  it("clears what an earlier day left when a cell has no measure", () => {
    expect(dayProperties(undefined, 7, colors)).toMatchObject({ load: null, congested: false, severity: 0, ta: null, dynamic_radius_supported: false });
  });
});

describe("recommendationCards", () => {
  const congestion = { days_congested: 20, days_observed: 28 } as CellDetail["congestion"];
  const rec = {
    action_id: "downtilt", family: "OPEX", reason: "r", recovery_rate: 0.3, recovered_users_month: 5, recovered_gb_month: 9, exclusion: null, evidence: "physics",
    days_before: 20, days_after: 2, days_after_range: [0, 20], overloads: ["x"], setting: { tilt_delta_deg: 3 },
    alternatives: [{ action_id: "add_band", family: "CAPEX", reason: null, recovery_rate: 0.6, recovered_users_month: 8, recovered_gb_month: 12, evidence: "estimate", days_before: 20, days_after: 7, days_after_range: [3, 20], overloads: [], setting: {} }],
  } as unknown as CellDetail["recommendation"];

  it("lists the recommendation first, then the alternatives, each with its simulation", () => {
    const { cards } = recommendationCards({ congestion, recommendation: rec });
    expect(cards.map((c) => c.title)).toEqual(["Tilt Adjustment", "Carrier Extension"]);
    expect(cards[0]).toMatchObject({ gainUe: 5, gainGb: 9, daysBefore: 20, daysAfter: 2, daysRange: [0, 20], spills: 1, evidence: "physics", setting: { tilt_delta_deg: 3 } });
    expect(cards[1]).toMatchObject({ gainUe: 8, gainGb: 12, daysAfter: 7, daysRange: [3, 20], spills: 0, evidence: "estimate" });
  });

  it("names both actions when two go together", () => {
    const setting = { share: 0.3, also: { action_id: "add_sector" } };
    const pair = { ...rec, action_id: "neighbour_offload", reason: "décalage de 5 dB : environ 30 % des utilisateurs ; nouveau secteur à 171°", setting } as unknown as CellDetail["recommendation"];
    expect(recommendationCards({ congestion, recommendation: pair }).cards[0]).toMatchObject({
      title: "Neighbor Offload + Add Sector", setting,
      reason: "Offset of 5 dB to the neighbors: about 30% of the users leave; new sector at 171°",
    });
  });

  it("explains why a cell has no action", () => {
    const excluded = { ...rec, action_id: null, exclusion: "coverage_limited" } as CellDetail["recommendation"];
    expect(recommendationCards({ congestion, recommendation: excluded }).message).toContain("radio quality");
    expect(recommendationCards({ congestion, recommendation: null }).message).toContain("20 of 28 days");
  });
});

it("refuses a day of another dataset than the network shown", async () => {
  const answers: Record<string, unknown> = {
    "/network/cells": { dataset_revision: "r1", is_synthetic: true, sites: {}, cells: { cell_key: ["a"], site_id: ["A"], sector: [1], technology: ["4G"], band: ["L800"], azimuth_deg: [0], longitude: [10], latitude: [36], days_congested: [0], days_observed: [2], lost_users_month: [0], lost_gb_month: [0] } },
    "/network/days": { days: [{ day: "2026-01-01", cells_observed: 1, congested: 0 }, { day: "2026-01-02", cells_observed: 1, congested: 0 }] },
    "/summary": { rules },
    "/recommendations": { items: [] },
  };
  const day = (dataset_revision: string) => ({ dataset_revision, prb: [50], throughput_kbps: [9000], users: [1], traffic_gb: [1], cqi: [10], ta_p90_m: [null], congested: [false] });
  answers["/network/days/2026-01-02"] = day("r1");
  answers["/network/days/2026-01-01"] = day("r2");
  vi.stubGlobal("fetch", async (url: string) => ({ ok: true, json: async () => answers[url.replace("/api", "").split("?")[0]] }));
  try {
    const data = new ConsoleData();
    await data.loadNetwork();
    expect((await data.loadDay("2026-01-02")).a.load).toBe(50);
    await expect(data.loadDay("2026-01-01")).rejects.toThrow("another network was loaded");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("waits for the synthetic network of a first start", async () => {
  vi.useFakeTimers();
  const refuse = (detail: string) => ({ ok: false, status: 404, json: async () => ({ detail }) });
  const preparing = vi.fn();
  const fetched = vi.fn().mockResolvedValueOnce(refuse("preparing")).mockResolvedValueOnce(refuse("preparing")).mockResolvedValue(refuse("no_network"));
  vi.stubGlobal("fetch", fetched);
  try {
    const loading = expect(new ConsoleData().loadNetwork(preparing)).rejects.toThrow("There is no network yet. Import your data.");
    await vi.runAllTimersAsync();
    await loading;
    expect(preparing).toHaveBeenCalledOnce();
    expect(fetched).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

const KPIS = "KPI synthétiques, moyenne de 28 jours à l’heure de pointe";
const answer = (over: Partial<SimResult>): SimResult => ({
  action_id: "neighbour_offload", also: null, evidence: "estimate", notes: ["30 % des utilisateurs quittent la cellule", KPIS], warnings: [], throughput_kbps: null, active_users: null,
  cells: [{ cell_key: "A", role: "target", prb_before: 90, prb_after: 70, prb_after_range: null }], ...over,
});
const consoleSimResult = (res: SimResult) => simResult(res, 80);
const ranged = (low: number, high: number, over: Partial<SimResult> = {}) => answer({ action_id: "tilt_power", evidence: "physics", cells: [{ cell_key: "A", role: "target", prb_before: 60, prb_after: null, prb_after_range: [low, high] }], ...over });

it("shows the result of a trained model as an estimate", () => {
  const shown = consoleSimResult(answer({
    throughput_kbps: [2000, 4500], active_users: [6, 2],
    cells: [...answer({}).cells, { cell_key: "B", role: "helper", prb_before: 40, prb_after: 43, prb_after_range: null }],
    warnings: ["1 bande(s) du secteur déjà au-dessus de 80 % de PRB : peu de place pour ces utilisateurs, effet non prédit."],
  }));
  expect([shown.verdict, shown.tone]).toEqual(["Goes below the 80% limit", "good"]);
  expect([shown.before.throughput, shown.after.throughput, shown.activeUsers]).toEqual([2000, 4500, [6, 2]]);
  expect(shown.affected).toEqual([{ name: "B", delta: 3, before: 40, after: 43 }]);
  expect(shown.basis).toBe("Estimate from a trained model, not checked on this network.");
  expect(shown.note).toBe("Simulated: 30% of the users leave the cell. Synthetic KPIs, average of the busy hour over 28 days.");
  expect(shown.warnings).toEqual(["1 other band of this sector already above 80% load: little room for these users, effect not predicted."]);
  expect(consoleSimResult(answer({})).note).toContain("The throughput is not predicted.");
});

it("says on which side of the limit the load ends", () => {
  const verdict = (before: number, low: number, high: number) => {
    const shown = consoleSimResult(answer({ cells: [{ cell_key: "A", role: "target", prb_before: before, prb_after: null, prb_after_range: [low, high] }] }));
    return [shown.verdict, shown.tone];
  };
  expect(verdict(90, 70, 80)).toEqual(["Goes below the 80% limit", "good"]);
  expect(verdict(90, 70, 85)).toEqual(["May go below the 80% limit", ""]);
  expect(verdict(90, 81, 85)).toEqual(["Stays above the 80% limit", "bad"]);
  expect(verdict(60, 50, 70)).toEqual(["Stays below the 80% limit", "good"]);
  expect(verdict(60, 70, 85)).toEqual(["May go above the 80% limit", ""]);
  expect(verdict(60, 81, 85)).toEqual(["Goes above the 80% limit", "bad"]);
  expect(verdict(90, 90, 90)).toEqual(["No visible change", ""]);
});

it("writes the load before and after", () => {
  expect(loadChange({ before: 90, after: 60 })).toBe("90% → 60%");
  expect(loadChange({ before: 90, after: null, range: [60, 80] })).toBe("90% → 60–80%");
  expect(loadChange({ before: 90, after: 80, range: [80.1, 79.9] })).toBe("90% → 80%");
});

it("says what each range rests on", () => {
  const tilt = consoleSimResult(ranged(57, 60));
  expect([tilt.after.load, tilt.loadRange, tilt.basis]).toEqual([null, [57, 60], "Physical estimate, not validated."]);
  expect(tilt.note).toContain("Computed from physics");
  expect(tilt.note).toContain("Nothing proves this effect on a real antenna");
  expect(consoleSimResult(ranged(35, 45, { action_id: "interband_balancing" })).basis).toBe("Not validated: two published load formulas, the range covers both.");
  const band = consoleSimResult(ranged(35, 60, { action_id: "add_band", evidence: "estimate", notes: ["nouvelle porteuse L800 (10 MHz) sur le secteur", KPIS] }));
  expect(band.note).toContain("Simulated: new carrier L800 (10 MHz) on the sector. At best the users spread");
  const pair = consoleSimResult(ranged(35, 60, { also: "add_sector" }));
  expect([pair.action, pair.basis]).toEqual(["pair", "Physical estimate, not validated."]);
  expect(pair.note).toContain("The effects of the two actions are multiplied.");
  const site = consoleSimResult(ranged(40, 50, { cells: [...ranged(40, 50).cells, { cell_key: "B", role: "neighbour", prb_before: 40, prb_after: null, prb_after_range: [42, 50] }] }));
  expect(site.affected).toEqual([{ name: "B", delta: 6, before: 40, after: 46, range: [42, 50] }]);
});

it("says which share of users is needed to go below 80% load", () => {
  const share = { needed: 0.32, most: 0.6, sector_full: false };
  expect(shareNeededText(share)).toBe("About 32% of the users must leave to go below 80%.");
  expect(shareNeededText({ ...share, sector_full: true })).toContain("Not enough alone");
  expect(shareNeededText({ ...share, needed: null })).toContain("Even 60% of the users");
  expect(shareNeededText({ ...share, needed: null, most: null })).toBe("This action cannot bring this cell below 80%.");
});

it("shows the area a downtilt acts on, from geometry alone", () => {
  // 30 m high: 429 m at 4 degrees, 285 m at 6 degrees.
  expect(tiltAreaText({ height_m: 30, tilt_deg: 4 }, 2)).toBe("2° more: the beam reaches about 290 m instead of 430 m.");
  expect(tiltAreaText({ height_m: 30, tilt_deg: 0 }, 2)).toContain("today it points to the horizon");
  expect(tiltAreaText({ height_m: 30, tilt_deg: -3 }, 2)).toBe("");
});

it("says what backs each recommended action", () => {
  const alternative = { action_id: "tilt_power", family: "OPEX", reason: null, recovery_rate: 0.1, recovered_users_month: 1, recovered_gb_month: 1, evidence: "physics" };
  const recommendation = { ...alternative, action_id: "downtilt", evidence: "estimate", exclusion: null, alternatives: [alternative, { ...alternative, action_id: "add_band", family: "CAPEX", evidence: undefined }] } as unknown as CellDetail["recommendation"];
  expect(recommendationCards({ congestion: null, recommendation }).cards.map((c) => c.evidence)).toEqual(["estimate", "physics", null]);
});

describe("days and sites", () => {
  it("reads the timeline's day-first dates", () => {
    expect(timelineLabel("2026-12-07")).toBe("07-12-2026");
    expect(dayDate("07-12-2026").getMonth()).toBe(11);
  });

  it("groups cells by the inventory's site and sector", () => {
    const cell = { site_id: "TN-1", sector: "S1", site_label: "One", place: "Tunis", longitude: 10, latitude: 36 };
    const sites = buildSiteHierarchy({ a: { ...cell, frequency_band: "L800", cell_technology: "4G" }, b: { ...cell, frequency_band: "N3500", cell_technology: "5G" } });
    expect(Object.keys(sites)).toEqual(["TN-1"]);
    expect(sites["TN-1"].antennas.S1).toMatchObject({ band: "L800, N3500", type: "4G + 5G" });
  });

  it("groups the days in the trends", () => {
    const day = (timestamp: string, congested: number) => ({ timestamp, stats: { congested } });
    // 7 and 14 December 2026 are Mondays.
    const days = [day("07-12-2026", 10), day("08-12-2026", 4), day("14-12-2026", 20)] as unknown as Parameters<typeof explore>[0];
    const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    expect(explore(days, "day", "congested", names)).toMatchObject({ values: [10, 4, 20], total: 34, max: 20, min: 4 });
    const week = explore(days, "week", "congested", names);
    expect(week.values[week.labels.indexOf("Mon")]).toBe(15);
    expect(week.highest).toBe("Mon");
  });
});

it("offers every engine action in the simulator list", () => {
  for (const id of Object.keys(ACTIONS)) expect(consoleMarkup).toContain(`<option value="${id}">`);
});
