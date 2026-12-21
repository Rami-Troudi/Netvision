import { describe, expect, it } from "vitest";

import { basemapStyle, basemapSurface, confidenceText, fmt, neutralStyleUrl, signed, simVerdict, siteTitle } from "./netvisionModel";

describe("netvision model", () => {
  it("picks the grey OpenFreeMap style for the plain view and keeps a self-hosted style", () => {
    const ofm = "https://tiles.openfreemap.org/styles/liberty";
    expect(neutralStyleUrl(ofm, "light")).toBe("https://tiles.openfreemap.org/styles/positron");
    expect(neutralStyleUrl(ofm, "dark")).toBe("https://tiles.openfreemap.org/styles/dark");
    expect(neutralStyleUrl("/basemap/style.json", "dark")).toBe("/basemap/style.json");
    const sat = basemapStyle("satellite", "light", ofm, "/tiles/satellite");
    expect(typeof sat === "object" && JSON.stringify(sat)).toContain("/tiles/satellite/{z}/{y}/{x}");
    expect(basemapSurface("plan", "dark")).toBe("light");
    expect(basemapSurface("neutral", "dark")).toBe("dark");
  });

  it("classifies a simulated action in one word", () => {
    expect(simVerdict({ target_congested_before: 20, target_congested_after: 0, helpers_newly_congested: [] })).toBe("solved");
    expect(simVerdict({ target_congested_before: 20, target_congested_after: 6, helpers_newly_congested: [] })).toBe("improved");
    expect(simVerdict({ target_congested_before: 20, target_congested_after: 20, helpers_newly_congested: [] })).toBe("unchanged");
    expect(simVerdict({ target_congested_before: 20, target_congested_after: 20, helpers_newly_congested: ["x"] })).toBe("worse");
    expect(simVerdict({ target_congested_before: 20, target_congested_after: 0, helpers_newly_congested: ["x"] })).toBe("shifted");
  });

  it("formats numbers and names in French", () => {
    expect(fmt(1234.56)).toBe("1 234,6".replace(" ", "\u202f"));
    expect(signed(3.25)).toBe("+3,3");
    expect(signed(null)).toBe("—");
    expect(siteTitle({ site_id: "TN-MOCK-000139", site_name: null })).toBe("Site 000139");
    expect(confidenceText(0.56)).toBe("moyenne");
  });
});
