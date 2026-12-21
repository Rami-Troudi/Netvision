import { describe, expect, it } from "vitest";

import { activeAdminLevelAtZoom, activeAdminLevelFromVisibility, buildAdminInspection } from "./map/adminLayers";
import { buildInsFillExpression, hasInsValue, insIndicatorZoom } from "./map/insStyle";
import { canonicalRoadName, roadRouteKey } from "./map/roads";
import { extractTunisiaRings, isInsideTunisia } from "./map/tunisiaGeometry";
import { filteredCategoricalColormapJson, rasterSourceId, toTitilerColormapJson } from "./map/rasterLayers";
import type { AdminDetail } from "./types/admin";
import type { InsValuesData } from "./types/overlay";
import { ADMIN_SELECTION_OVERLAYS, TERRITORIAL_CAMERA_POLICY, resolveActiveAdminSelectionLevel } from "./territorialSelection";

const detail: AdminDetail = {
  code: "11",
  name_fr: "Tunis",
  name_ar: "تونس",
  admin_level: "governorate",
  parent_code: null,
  parent: null,
  children: [],
  geometry_status: "provisional_derived",
  bbox: [10.1, 36.7, 10.3, 36.9],
  provenance: {},
};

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

describe("PlanMap lifecycle helpers", () => {
  it("uses a stable source identity across overlay activations", () => {
    expect(rasterSourceId("ghsl-pop-2025")).toBe("ghsl-pop-2025--source");
    expect(rasterSourceId("ghsl-pop-2025")).toBe(rasterSourceId("ghsl-pop-2025"));
  });
  it("normalizes Tunisian road references for map labels", () => {
    expect(canonicalRoadName({ road_name: "Autoroute Tunis-Sfax", ref: "A1" })).toBe("A1");
    expect(canonicalRoadName({ road_name: "Route régionale RR 22" })).toBe("RR22");
    expect(canonicalRoadName({ road_name: "Route de Tunis" })).toBe("Route de Tunis");
  });
  it("uses only an explicit canonical route key for route-wide selection", () => {
    expect(roadRouteKey({ route_key: "A2", road_name: "Rue locale" })).toBe("A2");
    expect(roadRouteKey({ route_ref: "A2" })).toBeNull();
    expect(roadRouteKey({ road_name: "Autoroute A2" })).toBeNull();
    expect(roadRouteKey({ road_name: "A1/R34" })).toBeNull();
  });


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

  it("makes unselected categorical raster classes transparent", () => {
    const serialized = filteredCategoricalColormapJson(
      { "10": "#006400", "20": [255, 187, 34, 255], "30": "#ffff4c" },
      ["10", "30"],
      true,
    );
    expect(JSON.parse(serialized)).toEqual({
      "10": [0, 100, 0, 255],
      "20": [255, 187, 34, 0],
      "30": [255, 255, 76, 255],
    });
  });

  it("extracts the Tunisia cutout and applies polygon containment", () => {
    const rings = extractTunisiaRings({
      features: [{
        geometry: {
          type: "Polygon",
          coordinates: [
            [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]],
            [[7, 30], [12, 30], [12, 38], [7, 38], [7, 30]],
          ],
        },
      }],
    });
    expect(rings).toHaveLength(1);
    expect(isInsideTunisia([9.5, 34], rings)).toBe(true);
    expect(isInsideTunisia([6.5, 34], rings)).toBe(false);
  });

  it("derives Inspector evidence from the current compatible indicator", () => {
    const population = buildAdminInspection(detail, insData("population_total", 1_056_247));
    const household = buildAdminInspection(detail, insData("household_size_avg", 3.2));

    expect(population.dataset).toContain("Population totale");
    expect(population.properties["Population totale"]).toContain("1 056 247");
    expect(household.dataset).toContain("Taille moyenne des ménages");
    expect(household.properties["Taille moyenne des ménages"]).toContain("3,2");
    expect(household.properties["Population totale"]).toBeUndefined();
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

  it("defines bounded compatible zooms for every INS administrative level", () => {
    expect(insIndicatorZoom("governorate")).toEqual({ min: 0, max: 8, target: 5.5 });
    expect(insIndicatorZoom("delegation")).toEqual({ min: 5, max: 12, target: 5.5 });
    expect(insIndicatorZoom("imada")).toEqual({ min: 5, max: 24, target: 5.5 });
  });

  it("selects exactly one administrative LOD in Territory mode", () => {
    expect(activeAdminLevelAtZoom(0)).toBe("governorate");
    expect(activeAdminLevelAtZoom(5.99)).toBe("governorate");
    expect(activeAdminLevelAtZoom(6)).toBe("delegation");
    expect(activeAdminLevelAtZoom(8.99)).toBe("delegation");
    expect(activeAdminLevelAtZoom(9)).toBe("imada");
  });

  it("selects the finest administrative overlay actually visible at the current zoom", () => {
    const states = {
      "admin-governorates": { visible: true, opacity: 1, loadState: "ready" as const },
      "admin-delegations": { visible: true, opacity: 1, loadState: "ready" as const },
      "admin-imadas": { visible: true, opacity: 1, loadState: "ready" as const },
    };
    expect(activeAdminLevelFromVisibility(states, 4.5)).toBe("governorate");
    expect(activeAdminLevelFromVisibility(states, 5.5)).toBe("delegation");
    expect(activeAdminLevelFromVisibility(states, 6.5)).toBe("delegation");
    expect(activeAdminLevelFromVisibility(states, 10)).toBe("imada");
    expect(activeAdminLevelFromVisibility({ ...states, "admin-imadas": { ...states["admin-imadas"], visible: false } }, 10)).toBe("delegation");
  });

  it("does not claim official evidence at an incompatible administrative level", () => {
    const inspection = buildAdminInspection(detail, insData("population_total", 10, "imada"));
    expect(inspection.authority).toBe("provisional_derived");
    expect(inspection.dataset).toBe("Limites administratives provisoires");
    expect(inspection.properties["Donnée active"]).toContain("Non disponible");
  });

  it("requires visible, ready administrative evidence before resolving a click level", () => {
    const states = Object.fromEntries(ADMIN_SELECTION_OVERLAYS.map((candidate) => [candidate.id, {
      overlay: { visible: true, opacity: 1, loadState: "ready" as const },
      adminLoadState: "ready" as const,
      layerVisible: true,
    }]));
    expect(resolveActiveAdminSelectionLevel(states, 6.5)).toBe("delegation");
    expect(resolveActiveAdminSelectionLevel(states, 8)).toBe("imada");
    const onlyGovernorates = Object.fromEntries(Object.entries(states).map(([id, state]) => [id, {
      ...state, layerVisible: id === "admin-governorates",
    }]));
    expect(resolveActiveAdminSelectionLevel(onlyGovernorates, 14)).toBe("governorate");
    const failedStates = {
      ...states,
      "admin-delegations": { ...states["admin-delegations"], adminLoadState: "failed" as const },
    };
    expect(resolveActiveAdminSelectionLevel(failedStates, 6.5)).toBe("governorate");
    const noReadyState = {
      ...states,
      "admin-delegations": failedStates["admin-delegations"],
      "admin-governorates": { ...states["admin-governorates"], overlay: { ...states["admin-governorates"].overlay, visible: false } },
    };
    expect(resolveActiveAdminSelectionLevel(noReadyState, 6.5)).toBeNull();
  });

  it("keeps camera policy separate for search and map selection", () => {
    expect(TERRITORIAL_CAMERA_POLICY.search).toBe("fit");
    expect(TERRITORIAL_CAMERA_POLICY.mapClick).toBe("preserve");
    expect(TERRITORIAL_CAMERA_POLICY.territoryDoubleClick).toBe("preserve");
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
