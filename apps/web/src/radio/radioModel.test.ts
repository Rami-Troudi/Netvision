import { exclusionReason, recommendationsUrl } from "./recommendationsApi";
import { describe, expect, it } from "vitest";

import {
  RADIO_ACTIONS,
  alertCells,
  buildCells,
  classifyCell,
  estimateAction,
  histogram,
  recommendActions,
  sectorFeatures,
  summarize,
  type PerformanceCollection,
  type RadioCell,
} from "./radioModel";

const collection = (values: Record<string, number | null>, site = "S1"): PerformanceCollection => ({
  is_synthetic: true,
  features: Object.entries(values).map(([id, value], index) => ({
    id,
    geometry: { type: "Point", coordinates: [10 + index * 0.001, 36] },
    properties: { object_id: id, value, cell_name: `Cell ${id}`, parent_site_id: site },
  })),
});

const cell = (overrides: Partial<RadioCell>): RadioCell => ({
  id: "c", cellName: "c", cellId: null, siteId: "S", nodeName: null, coordinates: [10, 36],
  prb: 90, throughput: 2, users: 5, cqi: 9, traffic: 100, state: "congested", isSynthetic: false, ...overrides,
});

describe("radio congestion rule", () => {
  it("needs high PRB, low throughput and many users together", () => {
    expect(classifyCell(85, 2, 3)).toBe("congested");
    expect(classifyCell(85, 5, 3)).toBe("high_load");
    expect(classifyCell(85, 2, 2)).toBe("high_load");
    expect(classifyCell(75, 1, 10)).toBe("watch");
    expect(classifyCell(40, 1, 10)).toBe("healthy");
    expect(classifyCell(null, 1, 10)).toBe("no_data");
  });
});

describe("buildCells and summarize", () => {
  it("joins metrics per cell and counts states", () => {
    const cells = buildCells({
      dl_prb: collection({ a: 95, b: 50, c: null }),
      dl_throughput: collection({ a: 1, b: 20, c: 5 }),
      active_dl_users: collection({ a: 10, b: 2, c: 1 }),
      dl_traffic: collection({ a: 200, b: 10, c: 0 }),
    });
    expect(cells.map((c) => c.state)).toEqual(["congested", "healthy", "no_data"]);
    expect(cells[0].isSynthetic).toBe(true);
    const summary = summarize(cells);
    expect(summary.counts.congested).toBe(1);
    expect(summary.congestionRate).toBe(50);
    expect(summary.trafficAtRisk).toBeCloseTo(200 * (15 / 95));
    expect(alertCells(cells).map((c) => c.id)).toEqual(["a"]);
  });
});

describe("action estimates", () => {
  it("removes the recovery share of the load above the threshold", () => {
    const tilt = RADIO_ACTIONS.find((a) => a.id === "tilt_power")!;
    const estimate = estimateAction(cell({ prb: 100, throughput: 2 }), tilt);
    expect(estimate.prbAfter).toBeCloseTo(97);
    expect(estimate.throughputAfter).toBeCloseTo(2 * (100 / 97));
  });

  it("keeps the new site advisory without inventing a recovery rate", () => {
    const site = RADIO_ACTIONS.find((a) => a.id === "new_site")!;
    expect(estimateAction(cell({}), site).prbAfter).toBeNull();
    const ranked = recommendActions(cell({}));
    expect(ranked.at(-1)?.action.id).toBe("new_site");
    expect(ranked[0].action.id).toBe("add_sector");
  });

  it("recommends nothing for a healthy cell", () => {
    expect(recommendActions(cell({ prb: 40, state: "healthy" }))).toEqual([]);
  });
});

describe("helpers", () => {
  it("bins values including the upper edge", () => {
    expect(histogram([0, 50, 100, null], [0, 50, 100])).toEqual([1, 2]);
  });

  it("spreads one wedge per cell around the site", () => {
    const cells = [cell({ id: "x", cellName: "x" }), cell({ id: "y", cellName: "y" }), cell({ id: "z", cellName: "z" })];
    const fc = sectorFeatures(cells);
    expect(fc.features).toHaveLength(3);
    expect(fc.features[0].geometry.coordinates[0][0]).toEqual([10, 36]);
  });
});

describe("published recommendations", () => {
  it("uses the 5G throughput limit for 5G cells", () => {
    expect(classifyCell(85, 8, 3, "5G")).toBe("congested");
    expect(classifyCell(85, 8, 3, "4G")).toBe("high_load");
  });

  it("builds the filter query and explains exclusions", () => {
    expect(recommendationsUrl("/api", "4G", "P0", "", 25)).toBe("/api/v1/radio/recommendations?technology=4G&limit=25&priority=P0");
    const base = { chronic: true, priority: "P1" as const, congested_days: 9, days_observed: 28, prb_p95: 95, ue_affected: 5, gb_lost_month: 50, overshoot: false, coverage_limited: false, core_limited: false };
    expect(exclusionReason(base)).toBeNull();
    expect(exclusionReason({ ...base, core_limited: true })).toContain("cœur de réseau");
    expect(exclusionReason({ ...base, chronic: false, congested_days: 2 })).toContain("2 jour(s) sur 28");
  });
});
