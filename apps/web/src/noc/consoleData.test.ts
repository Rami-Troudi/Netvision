import { describe, expect, it, vi } from "vitest";

import type { V3CellDetail } from "../radio/v3Model";
import { ACTIONS, ConsoleData, consoleLearnedResult, gradeCell, recommendationCards, shareNeededText, tiltAreaText, timelineLabel, type Rules } from "./consoleData";
import { buildSiteHierarchy, dayProperties } from "./cellModel";
import { dayDate, explore } from "./explore";
import { consoleMarkup } from "./markup";
import { toEnglish } from "./translate";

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
  const congestion = { days_congested: 20, days_observed: 28 } as V3CellDetail["congestion"];
  const rec = {
    action_id: "downtilt", family: "OPEX", reason: "r", recovery_rate: 0.3, recovered_users_month: 5, recovered_gb_month: 9, exclusion: null, evidence: "physics",
    sim_target_days_before: 20, sim_target_days_after: 2, sim_newly_congested: ["x"], setting: { tilt_delta_deg: 3, days_after_range: [0, 20] },
    alternatives: [{ action_id: "add_band", family: "CAPEX", reason: null, recovery_rate: 0.6, recovered_users_month: 8, recovered_gb_month: 12, evidence: "estimate", days_before: 20, days_after: 7, days_after_range: [3, 20], overloads: [], setting: {} }],
  } as unknown as V3CellDetail["recommendation"];

  it("lists the recommendation first, then the alternatives, each with its simulation", () => {
    const { cards } = recommendationCards({ congestion, recommendation: rec });
    expect(cards.map((c) => c.title)).toEqual(["Tilt Adjustment", "Carrier Extension"]);
    expect(cards[0]).toMatchObject({ recoveryPct: 30, gainUe: 5, gainGb: 9, daysBefore: 20, daysAfter: 2, daysRange: [0, 20], spills: 1, evidence: "physics", setting: { tilt_delta_deg: 3 } });
    expect(cards[1]).toMatchObject({ recoveryPct: 60, gainUe: 8, gainGb: 12, daysAfter: 7, daysRange: [3, 20], spills: 0, evidence: "estimate" });
  });

  it("names both actions when two go together, with the longest delay", () => {
    const setting = { share: 0.3, also: { action_id: "add_sector" }, days_after_range: [0, 20] };
    const pair = { ...rec, action_id: "neighbour_offload", reason: "décalage de 5 dB : environ 30 % des utilisateurs ; nouveau secteur à 171°", setting } as unknown as V3CellDetail["recommendation"];
    expect(recommendationCards({ congestion, recommendation: pair }).cards[0]).toMatchObject({
      title: "Neighbor Offload + Add Sector", timeline: "long_terme", setting,
      reason: "Offset of 5 dB to the neighbors: about 30% of the users leave; new sector at 171°",
    });
  });

  it("shows no simulated days for a network loaded by an older version", () => {
    const old = { ...rec, setting: {}, sim_target_days_after: null, sim_newly_congested: null } as unknown as V3CellDetail["recommendation"];
    expect(recommendationCards({ congestion, recommendation: old }).cards[0]).toMatchObject({ daysAfter: null, daysRange: null, spills: 0 });
  });

  it("explains why a cell has no action", () => {
    const excluded = { ...rec, action_id: null, exclusion: "coverage_limited" } as V3CellDetail["recommendation"];
    expect(recommendationCards({ congestion, recommendation: excluded }).message).toContain("radio quality");
    expect(recommendationCards({ congestion, recommendation: null }).message).toContain("20 of 28 days");
  });
});

it("refuses a day of another dataset than the network shown", async () => {
  const answers: Record<string, unknown> = {
    "/console/cells": { dataset_revision: "r1", is_synthetic: true, sites: {}, cells: { cell_key: ["a"], site_id: ["A"], sector: [1], technology: ["4G"], band: ["L800"], azimuth_deg: [0], longitude: [10], latitude: [36], days_congested: [0], days_observed: [2], lost_users_month: [0], lost_gb_month: [0] } },
    "/console/days": { days: [{ day: "2026-01-01", cells_observed: 1, congested: 0 }, { day: "2026-01-02", cells_observed: 1, congested: 0 }] },
    "/summary": { rules },
    "/recommendations": { items: [] },
  };
  const day = (dataset_revision: string) => ({ dataset_revision, prb: [50], throughput_kbps: [9000], users: [1], traffic_gb: [1], cqi: [10], ta_p90_m: [null], congested: [false] });
  answers["/console/days/2026-01-02"] = day("r1");
  answers["/console/days/2026-01-01"] = day("r2");
  vi.stubGlobal("fetch", async (url: string) => ({ ok: true, json: async () => answers[url.replace("/api/v1/v3", "").split("?")[0]] }));
  try {
    const data = new ConsoleData("/api");
    await data.loadNetwork();
    expect((await data.loadDay("2026-01-02")).a.load).toBe(50);
    await expect(data.loadDay("2026-01-01")).rejects.toThrow("another network was loaded");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shows a learned CAPEX result as monthly load only", () => {
  const shown = consoleLearnedResult({ method: "learned", action_id: "add_band", target: "A", cells: [{ cell_key: "A", role: "target", prb_before: 60, prb_after: 48.5 }, { cell_key: "B", role: "neighbour", prb_before: 40, prb_after: 37 }], error_points: 5.6, notes: [], is_synthetic: false });
  expect(shown.after.load).toBe(48.5);
  expect(shown.after.throughput).toBeNull();
  expect(shown.affected).toEqual([{ name: "B", delta: -3, before: 40, after: 37 }]);
  expect(shown.verdict).toBe("Monthly average load falls by 11.5 points.");
});

it("words a range of load by its two ends", () => {
  const verdict = (low: number, high: number, action_id = "tilt_power") => consoleLearnedResult({ method: "learned", action_id, target: "A", cells: [{ cell_key: "A", role: "target", prb_before: 60, prb_after: null, prb_after_range: [low, high] }], error_points: null, validated: false, busy_hour: true, notes: [], is_synthetic: false });
  expect(verdict(55, 60).verdict).toBe("Busy-hour load may fall by up to 5.0 points.");
  expect(verdict(60, 66).verdict).toBe("Busy-hour load may rise by up to 6.0 points.");
  expect(verdict(62, 66).verdict).toBe("Busy-hour load may rise by 2.0 to 6.0 points.");
  expect(verdict(58, 61).verdict).toBe("Busy-hour load may fall by up to 2.0 points or rise by up to 1.0.");
  expect(verdict(60, 60).verdict).toBe("Busy-hour load: no visible change.");
  expect(verdict(55, 60).note).toContain("Real sectors did not confirm this effect");
  expect(verdict(35, 45, "interband_balancing").unproven).toBe("Not validated: two published load formulas, the range covers both.");
});

it("shows a tilt estimate as a range, never tested", () => {
  const shown = consoleLearnedResult({ method: "learned", action_id: "downtilt", target: "A", cells: [{ cell_key: "A", role: "target", prb_before: 60, prb_after: null, prb_after_range: [57, 59] }], error_points: null, validated: false, notes: [], is_synthetic: false });
  expect(shown.learnedError).toBeNull();
  expect(shown.verdict).toBe("Monthly average load may fall by 1.0 to 3.0 points.");
  expect([shown.after.load, shown.loadRange, shown.unproven]).toEqual([null, [57, 59], "Physical estimate, not validated."]);
});

it("shows where the users go as ranges, and what each new equipment rests on", () => {
  const cells = [
    { cell_key: "A", role: "target" as const, prb_before: 90, prb_after: null, prb_after_range: [60, 90] as [number, number] },
    { cell_key: "B", role: "neighbour" as const, prb_before: 40, prb_after: null, prb_after_range: [42, 50] as [number, number] },
  ];
  const result = (action_id: string, evidence: "estimate" | "physics", notes: string[]) => consoleLearnedResult({ method: "learned", action_id, target: "A", cells, error_points: null, validated: false, evidence, busy_hour: true, notes, is_synthetic: false });
  const site = result("new_site", "estimate", ["nouveau site à 480 m devant la cellule", "KPI du réseau importé, moyenne de 28 jours à l’heure de pointe"]);
  expect(site.affected).toEqual([{ name: "B", delta: 6, before: 40, after: 46, range: [42, 50] }]);
  expect(site.unproven).toBe("Estimate: better than no change on real cases, but not precise for one cell.");
  expect(site.note).toMatch(/^Simulated: new site 480 m in front of the cell\. Computed from physics.*The loads of the neighbors are physical estimates, never checked on real cases\. Not predicted: throughput\.$/);
  const sector = result("add_sector", "physics", ["nouveau secteur à 60°"]);
  expect(sector.unproven).toBe("Physical estimate, not validated.");
  expect(sector.note).toContain("No real case confirms this effect here");
  expect(result("add_band", "estimate", ["nouvelle porteuse L800 (10 MHz) sur le secteur"]).note).toContain("Simulated: new carrier L800 (10 MHz) on the sector. At best the users spread");
});

it("says which load a result is about, and passes on its warnings in English", () => {
  const res = { method: "learned" as const, action_id: "interband_balancing", target: "A", cells: [{ cell_key: "A", role: "target" as const, prb_before: 90, prb_after: 70 }], error_points: 2, notes: [], is_synthetic: false };
  const busy = consoleLearnedResult({ ...res, busy_hour: true, warnings: ["Au-dessus de 80 % de PRB, l’erreur est plus grande.", "1 bande(s) du secteur déjà au-dessus de 80 % de PRB : peu de place pour ces utilisateurs, effet non prédit."] });
  expect(busy.verdict).toBe("Busy-hour load falls by 20.0 points.");
  expect(busy.after.throughput).toBeNull();
  const offload = consoleLearnedResult({ ...res, action_id: "neighbour_offload", busy_hour: true, throughput_kbps: [2000, 4500], active_users: [6, 2] });
  expect([offload.before.throughput, offload.after.throughput, offload.activeUsers]).toEqual([2000, 4500, [6, 2]]);
  expect(busy.warnings).toEqual(["Above 80% load, the error is larger.", "1 other band of this sector already above 80% load: little room for these users, effect not predicted."]);
  expect(toEnglish("2 bande(s) du secteur avec trop peu d’utilisateurs en plus : effet trop faible pour être prédit.")).toBe("2 other bands of this sector with too few extra users: effect too small to predict.");
  expect(toEnglish("1 bande(s) du secteur : effet trop faible pour être prédit.")).toBe("1 other band of this sector: effect too small to predict.");
  const nr = consoleLearnedResult({ ...res, action_id: "neighbour_offload", warnings: ["Au-dessus de 80 % de PRB, le test n’a porté que sur 7 cellules 5G."] });
  expect(nr.verdict).toBe("Average load falls by 20.0 points.");
  expect(nr.warnings).toEqual(["Above 80% load, the test had only 7 5G cells."]);
  expect(toEnglish("Pas de prédiction : cette action n’a été testée que pour 10 à 60 % des utilisateurs.")).toBe("No prediction: this action was only tested with 10% to 60% of the users leaving.");
});

it("claims a measured error only when the server has one, and names synthetic KPIs", () => {
  const res = { method: "learned" as const, action_id: "neighbour_offload", target: "A", cells: [{ cell_key: "A", role: "target" as const, prb_before: 90, prb_after: 70 }], error_points: null, validated: false, busy_hour: true, notes: [], is_synthetic: true };
  const bare = consoleLearnedResult(res);
  expect(bare.unproven).toBe("Not validated: published load formula, not checked on this network. The tested model is not installed on this server.");
  expect(bare.note).toBe("Not predicted: load added to other sites, throughput.");
  expect([bare.learnedError, bare.synthetic]).toEqual([null, true]);
  const tested = consoleLearnedResult({ ...res, action_id: "interband_balancing", error_points: 2, validated: true });
  expect(tested.unproven).toBeUndefined();
  expect(tested.note).toBe("Tested on real before/after cases. Average error: 2.0 load points. The users go to the other bands in proportion to their active users. Not predicted: throughput.");
  const real = consoleLearnedResult({ ...res, error_points: 2, validated: true, is_synthetic: false, throughput_kbps: [2000, 3000], throughput_error_percent: 21, active_error_percent: 13, cells: [{ ...res.cells[0], prb_after_range: [61, 79] }] });
  expect(real.note).toBe("Tested on real before/after cases. Average error: 2.0 load points, 21% for the throughput, 13% for the active users. 9 test cases in 10 would end between 61% and 79% load. These are averages over the 4 busiest hours. Not predicted: load added to other sites.");
  expect(consoleLearnedResult({ ...res, action_id: "downtilt" }).note).toContain("Computed from physics");
  expect(consoleLearnedResult({ ...res, action_id: "interband_balancing", error_points: 2, validated: true, helper_error_points: 3 }).note).toContain("3.0 for the bands that receive the users");
});

it("says which share of users is needed to go below 80% load", () => {
  const share = { needed: 0.32, safer: 0.41, most: 0.6, sector_full: false };
  expect(shareNeededText(share)).toBe("To go below 80% PRB, about 32% of the users must leave. Safer: 41%. This is the share needed, not what a setting will do.");
  expect(shareNeededText({ ...share, safer: null })).not.toContain("Safer");
  expect(shareNeededText({ ...share, sector_full: true })).toContain("balancing alone is not enough");
  expect(shareNeededText({ ...share, needed: null })).toContain("No share up to 60%");
  expect(shareNeededText({ ...share, needed: null, most: null })).toBe("This action cannot bring this cell below 80% PRB.");
});

it("shows the area a downtilt acts on, from geometry alone", () => {
  // 30 m high: 429 m at 4 degrees, 285 m at 6 degrees.
  expect(tiltAreaText({ height_m: 30, tilt_deg: 4 }, 2)).toBe("With 2° more tilt, the center of the beam would reach the ground about 290 m from the antenna, instead of 430 m: users beyond are the most affected. Geometry only: flat ground, antenna at 30 m.");
  expect(tiltAreaText({ height_m: 30, tilt_deg: 0 }, 2)).toContain("today it points to the horizon");
  expect(tiltAreaText({ height_m: 30, tilt_deg: -3 }, 2)).toBe("");
});

it("says what backs each recommended action", () => {
  const alternative = { action_id: "tilt_power", family: "OPEX", reason: null, recovery_rate: 0.1, recovered_users_month: 1, recovered_gb_month: 1, evidence: "physics" };
  const recommendation = { ...alternative, action_id: "downtilt", evidence: "estimate", exclusion: null, alternatives: [alternative, { ...alternative, action_id: "add_band", family: "CAPEX", evidence: undefined }] } as unknown as V3CellDetail["recommendation"];
  expect(recommendationCards({ congestion: null, recommendation }).cards.map((c) => c.evidence)).toEqual(["estimate", "physics", null]);
});

it("translates the reasons for giving no OPEX prediction", () => {
  expect(toEnglish("Pas de prédiction : le modèle OPEX entraîné n’est pas installé sur ce serveur.")).toBe("No prediction: the trained OPEX model is not installed on this server.");
  expect(toEnglish("Pas de prédiction : le modèle CAPEX de ce serveur est incomplet ou endommagé.")).toBe("No prediction: the CAPEX model on this server is incomplete or damaged.");
  expect(toEnglish("Pas de prédiction : la part acceptée ici va de 10 à 70 % des utilisateurs.")).toBe("No prediction: the share accepted here is 10% to 70% of the users.");
  expect(toEnglish("L’erreur a été mesurée sur les 4 heures les plus chargées, pas sur une heure de pointe par jour comme ici.")).toBe("The error was measured on the 4 busiest hours, not on one busy hour a day as here.");
  expect(toEnglish("1 bande(s) du secteur sans KPI : aucun utilisateur ne leur est attribué.")).toBe("1 other band of this sector without KPIs: no users are given to them.");
  expect(toEnglish("Pas de prédiction : trop peu de sites voisins sur cette bande.")).toBe("No prediction: too few neighbor sites on this band.");
  expect(toEnglish("Pas de prédiction : la puissance peut monter de 3.0 dB au plus.")).toBe("No prediction: the power can rise by 3.0 dB at most.");
  expect(toEnglish("Pas de prédiction : le modèle radio ne donne presque aucune zone à cette cellule.")).toBe("No prediction: the radio model gives this cell almost no area.");
  expect(toEnglish("Plus de puissance attire des utilisateurs : la charge de cette cellule monte. Pour la soulager, baissez la puissance.")).toBe("More power attracts users, so the load of this cell rises. To relieve it, lower the power.");
  expect(toEnglish("En 5G, le modèle radio suppose un faisceau fixe.")).toBe("In 5G, the radio model assumes one fixed beam.");
  expect(toEnglish("Pas de prédiction : le modèle ne trouve pas d’effet net dans le sens attendu pour cette cellule.")).toBe("No prediction: the model finds no clear effect in the expected direction for this cell.");
  expect(toEnglish("Pas de prédiction : aucun cas réel comparable à cette cellule 5G.")).toBe("No prediction: no real case comparable to this 5G cell.");
  expect(toEnglish("Une autre bande du secteur est, ou passerait, au-dessus de 80 % de PRB : l’équilibrage seul ne suffit pas pour ce secteur.")).toBe("Another band of this sector is above 80% load, or would go above it: balancing alone is not enough for this sector.");
  expect(toEnglish("Pas de prédiction : cette cellule n’a pas les KPI nécessaires.")).toBe("No prediction: this cell lacks the KPIs needed.");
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
