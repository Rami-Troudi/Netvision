import { describe, expect, it } from "vitest";
import type { NetworkFilterState, NetworkSiteFeature } from "../types/network";
import { DEFAULT_NETWORK_FILTERS, matchesNetworkFilters } from "./networkFilters";

function site(overrides: Partial<NetworkSiteFeature["properties"]> = {}): NetworkSiteFeature {
  return {
    type: "Feature",
    id: "SYN_A001",
    geometry: { type: "Point", coordinates: [10, 36] },
    properties: {
      site_id: "SYN_A001",
      site_name: "Synthetic site",
      urban_class: "Test",
      is_mock: false,
      technology_profile: "4G/5G",
      technology_flags: { has_2g: false, has_3g: false, has_4g: true, has_4g_tdd: false, has_5g: true },
      band_counts: { l800: 2, nr3500: 1 },
      transmission_type: "Fibre",
      transmission_capacity_mbps: 500,
      infrastructure_attributes: {
        fabricant_ran: "Nokia",
        has_5g_rru: true,
        has_aau: false,
        type_site_topo: "Rooftop",
        type_gc: "Tower",
        sharing: "No",
        cohabitation: "Yes",
      },
      completeness_pct: 92,
      normalized_status: "operational",
      ...overrides,
    },
  };
}

function filters(patch: Partial<NetworkFilterState>): NetworkFilterState {
  return { ...DEFAULT_NETWORK_FILTERS, ...patch };
}

describe("structured physical-site filters", () => {
  it("uses OR semantics for included technologies and supports 4G TDD explicitly", () => {
    expect(matchesNetworkFilters(site(), filters({ technologies: ["3G", "5G"] }))).toBe(true);
    expect(matchesNetworkFilters(site(), filters({ technologies: ["4G TDD"] }))).toBe(false);
    expect(matchesNetworkFilters(site({ technology_flags: { has_4g: true, has_4g_tdd: true } }), filters({ technologies: ["4G TDD"] }))).toBe(true);
    expect(matchesNetworkFilters(site({ technology_flags: { has_4g: true, has_4g_tdd: null } }), filters({ technologies: ["4G TDD"] }))).toBe(false);
  });

  it("requires every selected radio band and supports exclusions", () => {
    expect(matchesNetworkFilters(site(), filters({ bandPresence: ["l800", "nr3500"] }))).toBe(true);
    expect(matchesNetworkFilters(site(), filters({ bandPresence: ["l800", "nr700"] }))).toBe(false);
    expect(matchesNetworkFilters(site(), filters({ excludedTechnologies: ["5G"] }))).toBe(false);
  });

  it("excludes only explicit technology presence and preserves unknown", () => {
    expect(matchesNetworkFilters(site({ technology_flags: { has_5g: true } }), filters({ excludedTechnologies: ["5G"] }))).toBe(false);
    expect(matchesNetworkFilters(site({ technology_flags: { has_5g: false } }), filters({ excludedTechnologies: ["5G"] }))).toBe(true);
    expect(matchesNetworkFilters(site({ technology_flags: { has_5g: null } }), filters({ excludedTechnologies: ["5G"] }))).toBe(true);
    expect(matchesNetworkFilters(site({ technology_flags: { has_4g: true, has_4g_tdd: null } }), filters({ excludedTechnologies: ["4G TDD"] }))).toBe(true);
  });

  it("keeps the exclusion tri-state contract for every technology", () => {
    const cases = [
      ["2G", "has_2g"],
      ["3G", "has_3g"],
      ["4G", "has_4g"],
      ["5G", "has_5g"],
    ] as const;
    for (const [label, key] of cases) {
      expect(matchesNetworkFilters(site({ technology_flags: { [key]: true } }), filters({ excludedTechnologies: [label] }))).toBe(false);
      expect(matchesNetworkFilters(site({ technology_flags: { [key]: false } }), filters({ excludedTechnologies: [label] }))).toBe(true);
      expect(matchesNetworkFilters(site({ technology_flags: { [key]: null } }), filters({ excludedTechnologies: [label] }))).toBe(true);
    }
    for (const value of [false, null]) {
      expect(matchesNetworkFilters(site({ technology_flags: { has_4g_tdd: value } }), filters({ excludedTechnologies: ["4G TDD"] }))).toBe(true);
    }
  });

  it("filters transmission, infrastructure and completeness without text blobs", () => {
    const selected = filters({
      transmissionType: "fibre",
      transmissionMinMbps: "400",
      transmissionMaxMbps: "600",
      manufacturer: "nokia",
      has5gRru: "yes",
      hasAau: "no",
      siteTopology: "rooftop",
      siteTypeGc: "tower",
      sharing: "no",
      cohabitation: "yes",
      completenessMin: "90",
      completenessMax: "95",
    });
    expect(matchesNetworkFilters(site(), selected)).toBe(true);
    expect(matchesNetworkFilters(site({ transmission_capacity_mbps: 100 }), selected)).toBe(false);
  });

  it("keeps unknown infrastructure values out of the No filter", () => {
    expect(matchesNetworkFilters(site({ infrastructure_attributes: { has_5g_rru: null, has_aau: null } }), filters({ has5gRru: "no" }))).toBe(false);
    expect(matchesNetworkFilters(site({ infrastructure_attributes: { has_5g_rru: false, has_aau: false } }), filters({ has5gRru: "no", hasAau: "no" }))).toBe(true);
    expect(matchesNetworkFilters(site({ infrastructure_attributes: { has_5g_rru: true, has_aau: true } }), filters({ has5gRru: "yes", hasAau: "yes" }))).toBe(true);
  });

  it("matches normalized status without treating unknown as a value", () => {
    expect(matchesNetworkFilters(site(), filters({ status: "operational" }))).toBe(true);
    expect(matchesNetworkFilters(site({ normalized_status: "unknown" }), filters({ status: "operational" }))).toBe(false);
    expect(matchesNetworkFilters(site({ normalized_status: undefined }), filters({ status: "unknown" }))).toBe(false);
  });

  it("does not let a local site name establish any filter identity", () => {
    expect(matchesNetworkFilters(site({ site_name: "Site 5G fibre Nokia" }), filters({ technologies: ["5G"] }))).toBe(true);
    expect(matchesNetworkFilters(site({ site_name: "Site 5G fibre Nokia", technology_flags: {} }), filters({ technologies: ["5G"] }))).toBe(false);
  });
});
