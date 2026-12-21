import { describe, expect, it } from "vitest";
import { formatDerivedMetric, groupDerivedMetrics } from "./territoryDerivedMetrics.shared";

const metric = (over: object) => ({
  metric_id: "building_count", label: "Nombre de bâtiments", theme: "settlement", value: 1,
  unit: "buildings", value_status: "available" as const, dataset: "Overture Buildings", ...over,
});

describe("territory derived metrics", () => {
  it("shows ground coverage as a percentage, keeps other ratios, and translates units", () => {
    expect(formatDerivedMetric({ metric_id: "ground_space_index", value: 0.254, unit: "ratio" })).toBe("25,4 %");
    expect(formatDerivedMetric({ metric_id: "building_count", value: 431, unit: "buildings" })).toBe("431 bâtiments");
    expect(formatDerivedMetric({ metric_id: "households_per_dwelling", value: 0.85, unit: "ratio" })).toBe("0,85");
  });

  it("drops empty values and unknown themes", () => {
    const groups = groupDerivedMetrics([
      metric({}), metric({ theme: "roads" }), metric({ theme: "other" }),
      metric({ value: null, value_status: "unavailable" }),
    ]);
    expect(groups.map((g) => [g.theme, g.metrics.length])).toEqual([["settlement", 1], ["roads", 1]]);
  });
});
