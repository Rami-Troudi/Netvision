import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ConsoleSimResult } from "./consoleData";
import type { SavedView } from "./savedViews";

vi.mock("maplibre-gl", () => ({ LngLatBounds: class {} }));

const rules = { prb_congested: 80, users_high: 2.5, throughput_low_kbps: { "4G": 3000, "5G": 10000 } };

describe("map tools", () => {
  it("reads a distance, an area and a radius only once there are enough points", async () => {
    const { reading } = await import("./tools");
    expect(reading("distance", [[10, 36]])).toBe("");
    expect(reading("distance", [[10, 36], [10, 36.01]])).toMatch(/km|m$/);
    expect(reading("area", [[10, 36], [10, 36.01]])).toBe("");
    expect(reading("area", [[10, 36], [10, 36.01], [10.01, 36]])).toContain("perimeter");
    expect(reading("radius", [[10, 36], [10, 36.01]])).toMatch(/^Radius /);
  });
});

describe("search", () => {
  it("ignores accents and puts names that start with the text first", async () => {
    const { matchNames } = await import("./search");
    const found = matchNames(["Ain Medina", "Médina", "Other"], "medi", (n) => [n], 1);
    expect(found).toEqual({ hits: ["Médina"], total: 2 });
  });
});

describe("saved views", () => {
  const view = (name: string) => ({ name, camera: { center: [10, 36], zoom: 8, bearing: 0, pitch: 0 }, console: {}, context: {}, boundaries: "auto", area: null }) as unknown as SavedView;

  it("replaces a view of the same name and drops damaged ones", async () => {
    const { parseViews, withView } = await import("./savedViews");
    expect(withView([view("a"), view("b")], view("b")).map((v) => v.name)).toEqual(["b", "a"]);
    expect(parseViews("not json")).toEqual([]);
    expect(parseViews('{"name":"x"}')).toEqual([]);
    expect(parseViews(JSON.stringify([view("ok"), { name: "no camera" }, null])).map((v) => v.name)).toEqual(["ok"]);
  });
});

describe("cell history", () => {
  it("uses the engine's thresholds, with the technology's own throughput limit", async () => {
    const { historyView } = await import("./history");
    const series = [{ day: "2026-01-01", prb: 85, throughput_kbps: 4000, users: 3, traffic_gb: 1, cqi: 9, congested: true }];
    expect(historyView(series, "load", "4G", rules)).toMatchObject({ values: [85], threshold: 80, bad: "above" });
    expect(historyView(series, "throughput", "5G", rules)).toMatchObject({ values: [4], threshold: 10, bad: "below" });
    expect(historyView(series, "users", "4G", rules).threshold).toBe(2.5);
  });
});

describe("simulation on the map", () => {
  it("shows the target first and then the neighbours by size of change", async () => {
    const { affectedText, loadChange, simCells } = await import("./simOverlay");
    const result = { before: { load: 90 }, after: { load: 60 }, affected: Array.from({ length: 20 }, (_, i) => ({ name: `N${i}`, delta: 1, before: 40, after: 41 })) } as unknown as ConsoleSimResult;
    expect(affectedText("add_sector", 2)).toContain("2 neighbors affected");
    expect(affectedText("neighbour_offload", 0)).toBe("No neighbor affected.");
    expect(affectedText("interband_balancing", 3)).not.toContain("affected");
    const cells = simCells("T", result);
    expect(cells).toHaveLength(21);
    expect(cells[0]).toEqual({ key: "T", target: true, before: 90, after: 60 });
    expect(loadChange(cells[0])).toBe("90% to 60%");
    const ranged = { before: { load: 90 }, after: { load: null }, loadRange: [60, 80], affected: [] } as unknown as ConsoleSimResult;
    expect(simCells("T", ranged)[0]).toMatchObject({ before: 90, after: 70 });
    expect(loadChange(simCells("T", ranged)[0])).toBe("90% to 60–80%");
    expect(loadChange({ before: 90, after: 80, range: [80.1, 79.9] })).toBe("90% to 80%");
  });
});

describe("context layers", () => {
  it("steps the congestion colours and the area level", async () => {
    const { indicatorFill, insValue, rateColor, rateLevel, RATE_STEPS } = await import("./contextLayers");
    expect(rateColor(0)).toBe(RATE_STEPS[0].color);
    expect(rateColor(5)).toBe(RATE_STEPS[3].color);
    expect(rateColor(40)).toBe(RATE_STEPS[4].color);
    const { censusName } = await import("./censusNames");
    expect(censusName({ id: "unemployment_rate", label: "Unemployment Rate (Taux de chômage)" })).toBe("Unemployment rate");
    expect(censusName({ id: "new", label: "New figure" })).toBe("New figure");
    expect([6, 9, 12].map(rateLevel)).toEqual(["governorate", "delegation", "imada"]);
    expect(insValue(0.125, "ratio")).toBe("12.5%");
    const indicator = { id: "x", label: "X", unit: "people", level: "imada" as const, steps: [[0, 10, "#111111"], [10, null, "#222222"]] as Array<[number, number | null, string]>, values: { TN1: 10, TN2: 11 } };
    expect(indicatorFill(indicator)).toEqual(["match", ["get", "code"], "TN1", "#111111", "TN2", "#222222", "transparent"]);
  });
});

describe("network layers", () => {
  const cell = (id: number, sector: string, load: number, congested = false) => ({
    id, geometry: { type: "Point" as const, coordinates: [10, 36] },
    properties: { cell_name: `C${id}`, site_name: "S", site_label: "Site", color: congested ? "red" : "green", congested, load, status: "normal", sector },
  });
  const cells = [cell(0, "S1", 95), cell(1, "S1", 60, true), cell(2, "S2", 20)];
  let layers: typeof import("./networkLayers");
  beforeAll(async () => {
    layers = await import("./networkLayers");
    layers.setNetworkShapes(Object.fromEntries(cells.map((c) => [c.properties.cell_name, { center: [10, 36], azimuth: 0, radius: 500, siteName: "S", antenna: c.properties.sector }])));
  });

  it("draws one dot per site, coloured by the congested cell", () => {
    const sites = layers.siteFeatures(cells);
    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({ id: 1, properties: { color: "red" } });
  });

  it("draws one wedge per sector, only from the sector zoom and in view", () => {
    const view = { west: 9, south: 35, east: 11, north: 37 };
    expect(layers.sectorFeatures(cells, view, 11)).toEqual([]);
    expect(layers.sectorFeatures(cells, view, 13).map((f) => f.id)).toEqual([1, 2]);
    expect(layers.sectorFeatures(cells, { ...view, west: 10.5 }, 13)).toEqual([]);
  });
});
