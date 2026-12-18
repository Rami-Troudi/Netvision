import { describe, expect, it } from "vitest";
import type { NetworkSiteFeature } from "../types/network";
import { exportFilename, hasConfidentialOrangeSites } from "./mapExport";

function site(properties: Partial<NetworkSiteFeature["properties"]>): NetworkSiteFeature {
  return { type: "Feature", geometry: { type: "Point", coordinates: [10, 36] }, properties } as unknown as NetworkSiteFeature;
}

describe("PNG export confidentiality", () => {
  it("flags Orange inventory and sites of unknown provenance", () => {
    expect(hasConfidentialOrangeSites([site({ source_type: "ORANGE_INVENTORY", is_synthetic: false })])).toBe(true);
    expect(hasConfidentialOrangeSites([site({})])).toBe(true);
  });

  it("does not flag an explicitly synthetic baseline or an empty map", () => {
    expect(hasConfidentialOrangeSites([site({ is_synthetic: true })])).toBe(false);
    expect(hasConfidentialOrangeSites([])).toBe(false);
    expect(hasConfidentialOrangeSites(undefined)).toBe(false);
  });

  it("names confidential exports explicitly", () => {
    expect(exportFilename(true)).toContain("CONFIDENTIEL");
    expect(exportFilename(false)).toBe("smart-capex-carte.png");
  });
});
