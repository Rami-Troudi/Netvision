import { describe, expect, it } from "vitest";
import { isCurrentNetworkContextResponse, isNetworkContextCacheFresh, NetworkContextCache, NETWORK_CONTEXT_CACHE_TTL_MS } from "./networkContextCache";
import type { NetworkSiteContext } from "../types/network";

function context(siteId: string): NetworkSiteContext {
  return {
    site_id: siteId,
    site_name: `Site ${siteId}`,
    longitude: 10,
    latitude: 36,
    is_mock: true,
    technology_profile: "2G/3G/4G",
    coverage_range_m: 1_000,
    population_in_mock_footprint: null,
    mock_footprint_area_km2: null,
    population_density_per_km2: null,
    built_up_area_km2: null,
    built_up_share: null,
    road_length_km: null,
    governorate_code: null,
    governorate_name: null,
    delegation_code: null,
    delegation_name: null,
    urban_class: "URBAN",
    context_revision: "test-revision",
  };
}

describe("NetworkContextCache", () => {
  it("returns repeated context synchronously and promotes hits in LRU order", () => {
    const cache = new NetworkContextCache(2);
    cache.set("A", { context: context("A"), cachedAt: 1 });
    cache.set("B", { context: context("B"), cachedAt: 2 });

    expect(cache.get("A")?.context.site_id).toBe("A");
    cache.set("C", { context: context("C"), cachedAt: 3 });

    expect(cache.get("A")?.context.site_id).toBe("A");
    expect(cache.get("B")).toBeUndefined();
    expect(cache.size).toBe(2);
  });

  it("keeps the cache bounded when many sites are inspected", () => {
    const cache = new NetworkContextCache(64);
    for (let index = 0; index < 2_884; index += 1) {
      const siteId = `TN-MOCK-${String(index).padStart(6, "0")}`;
      cache.set(siteId, { context: context(siteId), cachedAt: index });
    }
    expect(cache.size).toBe(64);
  });

  it("treats entries inside the TTL as fresh and older entries as revalidation candidates", () => {
    expect(isNetworkContextCacheFresh(1_000, 1_000 + NETWORK_CONTEXT_CACHE_TTL_MS - 1)).toBe(true);
    expect(isNetworkContextCacheFresh(1_000, 1_000 + NETWORK_CONTEXT_CACHE_TTL_MS)).toBe(false);
  });

  it("rejects late responses from an obsolete or cancelled request", () => {
    expect(isCurrentNetworkContextResponse({
      aborted: false,
      selectedSiteId: "C",
      requestedSiteId: "A",
      currentGeneration: 3,
      requestGeneration: 1,
    })).toBe(false);
    expect(isCurrentNetworkContextResponse({
      aborted: true,
      selectedSiteId: "C",
      requestedSiteId: "C",
      currentGeneration: 3,
      requestGeneration: 3,
    })).toBe(false);
    expect(isCurrentNetworkContextResponse({
      aborted: false,
      selectedSiteId: "C",
      requestedSiteId: "C",
      currentGeneration: 3,
      requestGeneration: 3,
    })).toBe(true);
  });
});
