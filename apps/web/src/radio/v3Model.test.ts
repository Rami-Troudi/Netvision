import { describe, expect, it } from "vitest";

import { cellShortLabel, recommendationPoints, recommendationsQuery, siteOfCell, V3_DEFAULT_FILTERS } from "./v3Model";
import { focusFeatures } from "./useV3MapLayers";

describe("v3Model", () => {
  it("builds the recommendations query from filters", () => {
    expect(recommendationsQuery(V3_DEFAULT_FILTERS, 50)).toBe("limit=50");
    expect(recommendationsQuery({ technology: "5G", priority: "P0", family: "OPEX" }, 10)).toBe(
      "limit=10&technology=5G&priority=P0&family=OPEX",
    );
  });

  it("reads sector and band from the cell key", () => {
    expect(cellShortLabel("TN-MOCK-000326-S3-L2100")).toBe("S3 · L2100");
    expect(siteOfCell("TN-MOCK-000326-S3-L2100")).toBe("TN-MOCK-000326");
    expect(cellShortLabel("odd")).toBe("odd");
  });

  it("turns recommendations into map points", () => {
    const fc = recommendationPoints([
      { cell_key: "A-S1-L1800", longitude: 10, latitude: 36, priority: "P0", family: "OPEX", recovered_users_month: 3 } as never,
    ]);
    expect(fc.features[0].geometry.coordinates).toEqual([10, 36]);
    expect(fc.features[0].properties).toMatchObject({ priority: "P0", family: "OPEX", users: 3 });
  });

  it("draws the selected cell, its helpers and links to other sites", () => {
    const detail = {
      config: { site_id: "A", longitude: 10, latitude: 36, azimuth_deg: 0 },
      helpers: [
        { site_id: "A", longitude: 10, latitude: 36, azimuth_deg: 120 },
        { site_id: "B", longitude: 10, latitude: 36.01, azimuth_deg: 180 },
      ],
    } as never;
    const roles = focusFeatures(detail).features.map((f) => (f.properties as { role: string }).role);
    expect(roles).toEqual(["cell", "helper", "helper", "link"]);
    expect(focusFeatures(null).features).toHaveLength(0);
  });
});
