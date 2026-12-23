import { describe, expect, it } from "vitest";
import type { NetworkSiteContext, NetworkSiteFeature } from "../types/network";
import { buildingInspection, localSiteInspection, roadInspection, siteContextInspection, technicalAreaInspection } from "./featureInspection";

function site(properties: Record<string, unknown>): NetworkSiteFeature {
  return { type: "Feature", id: "S1", geometry: { type: "Point", coordinates: [10.1234567, 36.7654321] }, properties: { site_id: "S1", site_name: "Site 1", technology_profile: "4G", ...properties } } as unknown as NetworkSiteFeature;
}

describe("feature inspection builders", () => {
  it("labels Orange inventory sites as confidential and hides simulated range", () => {
    const result = localSiteInspection(site({ source_type: "ORANGE_INVENTORY", is_synthetic: false, coverage_range_m: 1200, transmission_type: "FO" }), "rev-1");
    expect(result.featureType).toBe("Site Orange (Confidentiel)");
    expect(result.versionDate).toBe("rev-1");
    expect(result.properties["Transmission"]).toBe("FO");
    expect(result.properties["Portée simulée"]).toBeUndefined();
    expect(result.properties["Type de source"]).toBe("ORANGE_INVENTORY (CONFIDENTIEL)");
  });

  it("describes synthetic sites with their simulated range", () => {
    const result = localSiteInspection(site({ is_synthetic: true, coverage_range_m: 1500 }), undefined);
    expect(result.featureType).toBe("Site synthétique");
    expect(result.versionDate).toBe("chargement");
    expect(result.properties["Portée simulée"]).toBe("1.50 km");
    expect(result.properties["Gouvernorat"]).toBe("Chargement…");
    expect(result.coordinates).toEqual([10.1234567, 36.7654321]);
  });

  it("keeps unavailable synthetic context values explicit", () => {
    const ctx = {
      site_id: "S2", site_name: "Site 2", longitude: 10, latitude: 36, urban_class: "URBAN", is_mock: true,
      technology_profile: "4G", context_revision: "ctx-1", population_in_mock_footprint: null,
      mock_footprint_area_km2: 2.345, population_density_per_km2: null, built_up_share: null, road_length_km: null,
    } as unknown as NetworkSiteContext;
    const result = siteContextInspection(ctx);
    expect(result.properties["Population estimée dans l'emprise"]).toBe("Indisponible");
    expect(result.properties["Surface de l'emprise"]).toBe("2.3 km²");
    expect(result.properties["Type de source"]).toBe("SYNTHÉTIQUE");
    expect(result.properties["Gouvernorat"]).toBeNull();
    expect(siteContextInspection({ ...ctx, governorate_name: "Sousse" }).properties["Gouvernorat"]).toBe("Sousse");
  });

  it("describes buildings, roads and technical areas without asserting authority", () => {
    expect(buildingInspection({ footprint_area_m2: 1200 }, 42).id).toBe("42");
    expect(buildingInspection({}, undefined).properties["Surface au sol"]).toBe("Non disponible");
    const road = roadInspection({ road_class: "primary", is_bridge: true }, "r1", "RN1");
    expect(road.title).toBe("RN1");
    expect(road.properties["Pont"]).toBe("Oui");
    expect(road.properties["Référence d'axe"]).toBe("Non assignée");
    expect(technicalAreaInspection({ id: "A", name: "Zone", category: "Category A", areaKm2: 3 }).geometryStatus).toBe("synthetic");
  });
});
