import { describe, expect, it } from "vitest";
import type { NetworkSiteFeature } from "../types/network";
import { buildCategoricalColorExpression, buildObservedCapacityColorExpression } from "./networkThemes";

function numericValues(value: unknown): number[] {
  if (Array.isArray(value)) return value.flatMap(numericValues);
  return typeof value === "number" ? [value] : [];
}

function site(transmissionType: string, vendor: string, capacity: number): NetworkSiteFeature {
  return {
    type: "Feature",
    id: `${transmissionType}-${vendor}-${capacity}`,
    geometry: { type: "Point", coordinates: [10, 36] },
    properties: {
      site_id: "SYN_A001",
      site_name: "Synthetic site",
      urban_class: "Test",
      is_mock: true,
      technology_profile: "4G",
      transmission_type: transmissionType,
      transmission_capacity_mbps: capacity,
      infrastructure_attributes: { fabricant_ran: vendor },
    },
  };
}

describe("network thematic expressions", () => {
  it("maps every returned categorical value deterministically", () => {
    const sites = [site("VSAT", "Nokia", 20), site("FO", "Huawei", 40), site("FH", "Ericsson", 80)];
    const first = buildCategoricalColorExpression(sites, ["get", "transmission_type"], (item) => item.properties.transmission_type);
    const reordered = buildCategoricalColorExpression([...sites].reverse(), ["get", "transmission_type"], (item) => item.properties.transmission_type);
    expect(first).toEqual(reordered);
    expect(first).toEqual(expect.arrayContaining(["FH", "FO", "VSAT"]));
  });

  it("uses observed capacity values rather than fixed quality thresholds", () => {
    const expression = buildObservedCapacityColorExpression([site("FO", "Nokia", 20), site("FO", "Nokia", 40), site("FO", "Nokia", 80)]);
    const stops = numericValues(expression);
    expect(stops).toEqual(expect.arrayContaining([20, 40, 80]));
    expect(stops).not.toEqual(expect.arrayContaining([100, 1000, 10000]));
  });
});
