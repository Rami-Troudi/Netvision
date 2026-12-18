import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NetworkSiteCollection } from "../types/network";
import { clearNetworkSitesCache, fetchNetworkSites, networkSitesUrl } from "./networkSitesRequest";

const collection = { type: "FeatureCollection", features: [], dataset_revision: "rev-1" } as unknown as NetworkSiteCollection;

function jsonResponse(body: unknown, etag?: string): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: etag ? { "Content-Type": "application/json", ETag: etag } : { "Content-Type": "application/json" },
  });
}

describe("fetchNetworkSites", () => {
  beforeEach(() => clearNetworkSitesCache());

  it("builds a stable URL without cache-busting parameters", () => {
    expect(networkSitesUrl("/api")).toBe("/api/v1/network/sites");
    expect(networkSitesUrl("/api", "2026-08")).toBe("/api/v1/network/sites?month=2026-08");
  });

  it("never asks the browser HTTP cache to store the inventory", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(collection, '"abc"'));
    await fetchNetworkSites("/api", null, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith("/api/v1/network/sites", { cache: "no-store", headers: {} });
  });

  it("revalidates with the ETag and reuses the in-memory copy on 304", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse(collection, '"abc"'))
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    const first = await fetchNetworkSites("/api", null, fetchImpl);
    const second = await fetchNetworkSites("/api", null, fetchImpl);
    expect(fetchImpl.mock.calls[1][1]).toEqual({ cache: "no-store", headers: { "If-None-Match": '"abc"' } });
    expect(first.revalidated).toBe(false);
    expect(second.revalidated).toBe(true);
    expect(second.data).toBe(first.data);
  });

  it("does not send a validator for responses without an ETag", async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => jsonResponse(collection));
    await fetchNetworkSites("/api", null, fetchImpl);
    await fetchNetworkSites("/api", null, fetchImpl);
    expect(fetchImpl.mock.calls[1][1]).toEqual({ cache: "no-store", headers: {} });
  });

  it("keeps month snapshots separate and surfaces HTTP failures", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse(collection, '"a"'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    await fetchNetworkSites("/api", "2026-07", fetchImpl);
    await expect(fetchNetworkSites("/api", "2026-08", fetchImpl)).rejects.toThrow("HTTP 503");
    expect(fetchImpl.mock.calls[1][1]).toEqual({ cache: "no-store", headers: {} });
  });
});
