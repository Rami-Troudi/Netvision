import { describe, expect, it } from "vitest";
import { DEFAULT_MAP_FILTERS, activeFilterChips, clearActiveFilters, configureFilter, disableAllFilters, resetFilterConfiguration, setFilterEnabled } from "./filters";
import { MapNavigationHistory, decodeMapLink, encodeMapLink, recoverWorkspace, viewSnapshot, viewSnapshotsEqual } from "./persistence";

describe("generic map filters", () => {
  it("starts with every map filter disabled", () => {
    expect(DEFAULT_MAP_FILTERS.every((filter) => !filter.enabled)).toBe(true);
    expect(disableAllFilters(DEFAULT_MAP_FILTERS).every((filter) => !filter.enabled)).toBe(true);
  });

  it("retains configuration when disabled and restores it when enabled", () => {
    const configured = configureFilter(DEFAULT_MAP_FILTERS[0], ["primary"]);
    const disabled = setFilterEnabled(configured, false);
    expect(disabled.configuredValue).toEqual(["primary"]);
    expect(setFilterEnabled(disabled, true).configuredValue).toEqual(["primary"]);
    expect(activeFilterChips([setFilterEnabled(disabled, true)])[0].label).toContain("primary");
  });

  it("separates clearing active filters from resetting configuration", () => {
    const configured = setFilterEnabled(configureFilter(DEFAULT_MAP_FILTERS[0], ["secondary"]), true);
    expect(clearActiveFilters([configured])[0].configuredValue).toEqual(["motorway", "trunk", "primary"]);
    expect(resetFilterConfiguration([configured])[0].configuredValue).toEqual(["motorway", "trunk", "primary"]);
  });
});

describe("versioned workspace persistence", () => {
  it("recovers valid fields without allowing corrupt state to brick startup", () => {
    expect(recoverWorkspace("not-json").views).toEqual([]);
    const recovered = recoverWorkspace(JSON.stringify({ version: 1, activeViewId: "good", views: [
      { id: "good", name: " Tunis ", camera: { longitude: 10.18, latitude: 36.8, zoom: 12 }, populationDotUnit: 1000 },
      { id: 3, name: "invalid" },
    ] }));
    expect(recovered.version).toBe(9);
    expect(recovered.views).toHaveLength(1);
    expect(recovered.views[0].name).toBe("Tunis");
    expect(recovered.activeViewId).toBe("good");
    expect(recovered.views[0].networkSitesVisible).toBe(true);
    expect(recovered.views[0].coverageOpacity).toBe(0.65);
  });

  it("migrates v3 views without losing valid state and ignores stale overlays when requested", () => {
    const recovered = recoverWorkspace(JSON.stringify({
      version: 3,
      views: [{
        id: "legacy",
        name: "Legacy",
        visibleLayers: ["known", "deleted-layer"],
        opacities: { known: 0.4, "deleted-layer": 0.9 },
        networkSitesVisible: false,
      }],
    }), { overlayIds: new Set(["known"]) });
    expect(recovered.views[0].visibleLayers).toEqual(["known"]);
    expect(recovered.views[0].opacities).toEqual({ known: 0.4 });
    expect(recovered.views[0].networkSitesVisible).toBe(false);
    expect(recovered.views[0].networkClusteringEnabled).toBe(true);
  });

  it("explicitly resets incompatible Stage 6.2 legacy network queries", () => {
    const recovered = recoverWorkspace(JSON.stringify({ views: [{
      id: "legacy-network",
      name: "Legacy network",
      networkFilters: {
        technologies: ["5G"],
        bandQuery: "NR3500",
        transmissionQuery: "FO",
        infrastructureQuery: "Huawei",
        theme: "technology",
      },
    }] }));
    expect(recovered.version).toBe(9);
    expect(recovered.views[0].networkFilters).toMatchObject({ technologies: [], theme: "technology" });
    expect(recovered.views[0].networkFilters?.bandPresence).toEqual([]);
    expect(recovered.views[0].networkFilters?.transmissionType).toBe("");
    expect(recovered.views[0].networkFilters?.manufacturer).toBe("");
  });

  it("resets deprecated detailed network filters while preserving the theme", () => {
    const recovered = recoverWorkspace(JSON.stringify({ views: [{
      id: "structured-network",
      name: "Structured network",
      networkFilters: {
        technologies: ["4G"],
        bandPresence: ["nr3500"],
        has5gRru: "yes",
        theme: "vendor",
      },
    }] }));
    expect(recovered.views[0].networkFilters).toMatchObject({
      technologies: [], bandPresence: [], has5gRru: "all", theme: "vendor",
    });
  });

  it("drops deprecated Stage 6.3 radio state while preserving the saved GIS view and snapshot month", () => {
    const recovered = recoverWorkspace(JSON.stringify({ views: [{
      id: "performance-view",
      name: "Performance",
      networkAnalysisMode: "performance",
      networkResolution: "cells",
      networkPerformanceTechnology: "5G",
      networkMetricFamily: "Radio quality",
      networkMetric: "5g_reported_cqi",
      networkPerformancePeriod: "2026-01-01",
      networkSnapshotMonth: "2026-01",
      selectedCellId: "synthetic-cell",
    }, {
      id: "old-view",
      name: "Old",
    }] }));
    expect(recovered.version).toBe(9);
    expect(recovered.views[0]).not.toHaveProperty("networkAnalysisMode");
    expect(recovered.views[0]).not.toHaveProperty("networkResolution");
    expect(recovered.views[0]).not.toHaveProperty("selectedCellId");
    expect(recovered.views[0].networkSnapshotMonth).toBe("2026-01");
    expect(recovered.views[1]).not.toHaveProperty("networkAnalysisMode");
    expect(recovered.views[1].networkSnapshotMonth).toBeNull();
  });

  it("keeps valid views when one stored view is malformed", () => {
    const recovered = recoverWorkspace(JSON.stringify({ views: [
      { id: "good", name: "Good" },
      { id: "bad", name: "" },
      null,
      { id: 7, name: "bad id" },
    ] }));
    expect(recovered.views.map((view) => view.id)).toEqual(["good"]);
  });

  it("compares only stable configuration and excludes view identity", () => {
    const [first] = recoverWorkspace(JSON.stringify({ views: [{ id: "a", name: "One" }] })).views;
    const [second] = recoverWorkspace(JSON.stringify({ views: [{ id: "b", name: "Two" }] })).views;
    expect(viewSnapshot(first)).toEqual(viewSnapshot(second));
    expect(viewSnapshotsEqual(first, second)).toBe(true);
  });

  it("normalizes legacy territory basemaps to Plan", () => {
    const raw = JSON.stringify({ version: 2, views: [{ id: "legacy", name: "Legacy", basemap: "territory" }] });
    expect(recoverWorkspace(raw).views[0].basemap).toBe("plan");
    expect(decodeMapLink("?lat=34&lon=10&z=5&fond=territory")?.basemap).toBe("plan");
  });

  it("round-trips safe compact map links and rejects malformed coordinates", () => {
    const link = encodeMapLink({ longitude: 10.1815, latitude: 36.8065, zoom: 12.25, bearing: 0, pitch: 0 }, { basemap: "satellite", taskMode: "inspecter", territory: "TN11" });
    expect(decodeMapLink(link)).toMatchObject({ basemap: "satellite", taskMode: "inspecter", territory: "TN11" });
    expect(decodeMapLink("?lat=999&lon=10&z=5")).toBeNull();
  });

  it("records settled navigation without pixel-level duplicates", () => {
    const history = new MapNavigationHistory();
    const national = { longitude: 9.5, latitude: 34, zoom: 5, bearing: 0, pitch: 0 };
    const tunis = { longitude: 10.18, latitude: 36.8, zoom: 11, bearing: 0, pitch: 0 };
    history.push(national);
    history.push({ ...national, longitude: 9.5001 });
    history.push(tunis);
    expect(history.back()).toEqual(national);
    expect(history.forward()).toEqual(tunis);
  });
});
