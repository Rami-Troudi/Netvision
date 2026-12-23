import { describe, expect, it } from "vitest";

import { buildInsFillExpression, hasInsValue } from "./insStyle";

import { toTitilerColormapJson } from "./rasterLayers";

import type { InsValuesData } from "../types/overlay";

function insData(id: string, value: number, level: "governorate" | "delegation" | "imada" = "governorate"): InsValuesData {
  return {
    indicator: {
      id,
      label: id === "population_total" ? "Total Population" : "Average Household Size",
      theme: "population",
      unit: id === "population_total" ? "people" : "people/household",
      source_admin_level: level,
      reference_year: 2024,
      authority_category: "official_tunisia",
      description: "fixture",
      acquisition_status: "acquired",
      legend_breaks: [{ min: 0, max: 1_000_000, label: "range", color: "#2563eb" }],
    },
    source_admin_level: level,
    unit: id === "population_total" ? "people" : "people/household",
    reference_year: 2024,
    values: { "11": value },
    match_stats: { total_source_rows: 1, matched_rows: 1, unmatched_rows: 0, match_rate_pct: 100 },
    legend_breaks: [{ min: 0, max: 1_000_000, label: "range", color: "#2563eb" }],
  };
}

describe("map helpers", () => {

  it("serializes interval raster palettes without conflating zero and nodata", () => {
    const serialized = toTitilerColormapJson([
      [[0, 0.000000001], [0, 0, 0, 0]],
      [[0.000000001, 60], "#fde725"],
    ]);
    expect(JSON.parse(serialized)).toEqual([
      [[0, 0.000000001], [0, 0, 0, 0]],
      [[0.000000001, 60], [253, 231, 37, 255]],
    ]);
  });

  it("joins INS values to Tunisia-prefixed Martin feature codes", () => {
    const expression = buildInsFillExpression(insData("population_total", 1_056_247));
    expect(expression).toEqual([
      "match", ["get", "code"],
      "11", "#2563eb",
      "TN11", "#2563eb",
      "transparent",
    ]);
  });
});

describe("hasInsValue", () => {
  it("joins map codes to INS values keyed with or without the TN prefix", () => {
    expect(hasInsValue({ TN1151: 22203 }, "TN1151")).toBe(true);
    expect(hasInsValue({ TN1151: 22203 }, "1151")).toBe(true);
    expect(hasInsValue({ "1151": 22203 }, "TN1151")).toBe(true);
    expect(hasInsValue({ TN1151: 22203 }, "TN1152")).toBe(false);
    expect(hasInsValue(undefined, "TN1151")).toBe(false);
  });
});
