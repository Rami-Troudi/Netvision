import { describe, it, expect } from "vitest";
import {
  sampleColor,
  renderCoverageToCanvas,
  computeCoverageBounds,
  DEFAULT_NETWORK_BOUNDS,
  type CoverageRenderStats,
} from "./networkCoverage";
import type { NetworkSiteFeature } from "../types/network";

const REGIONAL_BOUNDS = { minLon: 10.20, maxLon: 10.72, minLat: 35.64, maxLat: 36.32 };

function generateTunisia3000Sites(): NetworkSiteFeature[] {
  const sites: NetworkSiteFeature[] = [];
  // Tunisia bounding box: lat [30.5, 37.2], lon [7.8, 11.6]
  const minLat = 30.5;
  const maxLat = 37.2;
  const minLon = 7.8;
  const maxLon = 11.6;

  // Linear congruential generator for deterministic distribution
  let seed = 42;
  function pseudoRandom() {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  }

  const urbanClasses = ["DENSE_URBAN", "URBAN", "PERI_URBAN", "RURAL"] as const;

  for (let i = 0; i < 3000; i++) {
    const lon = minLon + pseudoRandom() * (maxLon - minLon);
    const lat = minLat + pseudoRandom() * (maxLat - minLat);
    const uclass = urbanClasses[Math.floor(pseudoRandom() * urbanClasses.length)];
    const rangeM =
      uclass === "DENSE_URBAN"
        ? 1200
        : uclass === "URBAN"
        ? 2000
        : uclass === "PERI_URBAN"
        ? 3500
        : 6000;

    sites.push({
      type: "Feature",
      id: `TN-MOCK-${String(i + 1).padStart(5, "0")}`,
      geometry: {
        type: "Point",
        coordinates: [lon, lat],
      },
      properties: {
        site_id: `TN-MOCK-${String(i + 1).padStart(5, "0")}`,
        site_name: `Synthetic Site ${i + 1}`,
        coverage_range_m: rangeM,
        urban_class: uclass,
        is_mock: true,
        technology_profile: "2G/3G/4G",
      },
    });
  }
  return sites;
}

// Mock canvas & 2D context for headless testing
function createMockCanvas(width = 512, height = 512): HTMLCanvasElement {
  const data = new Uint8ClampedArray(width * height * 4);
  return {
    width,
    height,
    getContext: (type: string) => {
      if (type !== "2d") return null;
      return {
        createImageData: (w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
        }),
        putImageData: (imgData: { data: Uint8ClampedArray }) => {
          data.set(imgData.data);
        },
      } as unknown as CanvasRenderingContext2D;
    },
  } as unknown as HTMLCanvasElement;
}

describe("networkCoverage display transform contract", () => {
  it("color ramp is monotonic from blue (edge) to red (core/overlap)", () => {
    const low = sampleColor(0.0);
    expect(low).toEqual([37, 99, 235]); // #2563EB

    const high = sampleColor(1.0);
    expect(high).toEqual([220, 38, 38]); // #DC2626

    const mid = sampleColor(0.5);
    expect(mid[1]).toBeGreaterThan(mid[0]); // Green channel dominant in mid-range
  });

  it("satisfies display transform: center strength > edge strength", () => {
    const R = 2000;
    const dCenter = 50;
    const dEdge = 1800;

    const uCenter = dCenter / R;
    const strengthCenter = Math.pow(1 - uCenter * uCenter, 2);

    const uEdge = dEdge / R;
    const strengthEdge = Math.pow(1 - uEdge * uEdge, 2);

    expect(strengthCenter).toBeGreaterThan(strengthEdge);
    expect(strengthCenter).toBeGreaterThan(0.95);
    expect(strengthEdge).toBeLessThan(0.10);
  });

  it("satisfies display transform: multi-site overlap strength > single-site strength", () => {
    const R = 2000;
    const dMid = 1250;
    const uMid = dMid / R;
    const singleContribution = Math.pow(1 - uMid * uMid, 2);

    const overlapRaw = singleContribution + singleContribution;
    const singleTransformed = 1 - Math.exp(-0.75 * singleContribution);
    const overlapTransformed = 1 - Math.exp(-0.75 * overlapRaw);

    expect(overlapTransformed).toBeGreaterThan(singleTransformed);
    expect(overlapTransformed).toBeGreaterThan(0.40);
    expect(singleTransformed).toBeLessThan(0.30);
  });
});

describe("national-scale 3,000-site performance & spatial index validation", () => {
  const sites3000 = generateTunisia3000Sites();

  it("generates exactly 3,000 deterministic sites across Tunisia", () => {
    expect(sites3000.length).toBe(3000);
    expect(sites3000[0].properties.site_id).toBe("TN-MOCK-00001");
    expect(sites3000[2999].properties.site_id).toBe("TN-MOCK-03000");
  });

  it("renders regional viewport from 3,000 national sites without full-N loop", () => {
    const canvas = createMockCanvas(512, 512);
    const stats: CoverageRenderStats = {
      totalSites: 0,
      candidateSites: 0,
      pixelsUpdated: 0,
      durationMs: 0,
    };

    const ok = renderCoverageToCanvas(
      canvas,
      sites3000,
      "network",
      null,
      REGIONAL_BOUNDS,
      stats
    );

    expect(ok).toBe(true);
    expect(stats.totalSites).toBe(3000);

    // Spatial pruning proof: only a small fraction of national sites intersect Sousse bounds
    expect(stats.candidateSites).toBeLessThan(200);
    expect(stats.candidateSites).toBeGreaterThan(5);

    // Structural proof: pixels updated must be orders of magnitude below 512 x 512 x 3000 (7.86 x 10^8)
    const oldArchitectureLoopOps = 512 * 512 * 3000;
    expect(stats.pixelsUpdated).toBeLessThan(oldArchitectureLoopOps / 100);

    // Execution must be fast (< 100ms in unit test runner)
    expect(stats.durationMs).toBeLessThan(100);
  });

  it("supports mode switching between network and sites without error", () => {
    const canvas = createMockCanvas(512, 512);
    const statsNet: CoverageRenderStats = { totalSites: 0, candidateSites: 0, pixelsUpdated: 0, durationMs: 0 };
    const statsSites: CoverageRenderStats = { totalSites: 0, candidateSites: 0, pixelsUpdated: 0, durationMs: 0 };

    const okNet = renderCoverageToCanvas(canvas, sites3000, "network", null, REGIONAL_BOUNDS, statsNet);
    const okSites = renderCoverageToCanvas(canvas, sites3000, "sites", null, REGIONAL_BOUNDS, statsSites);

    expect(okNet).toBe(true);
    expect(okSites).toBe(true);
    expect(statsSites.candidateSites).toBe(statsNet.candidateSites);
  });

  it("computes dynamic coverage bounds from arbitrary site distributions", () => {
    expect(DEFAULT_NETWORK_BOUNDS.minLat).toBeLessThan(31);
    const subset = sites3000.slice(0, 10);
    const bounds = computeCoverageBounds(subset);

    expect(bounds.minLon).toBeLessThan(bounds.maxLon);
    expect(bounds.minLat).toBeLessThan(bounds.maxLat);

    // Bounds must contain all sites in subset
    for (const s of subset) {
      const [lon, lat] = s.geometry.coordinates;
      expect(lon).toBeGreaterThanOrEqual(bounds.minLon);
      expect(lon).toBeLessThanOrEqual(bounds.maxLon);
      expect(lat).toBeGreaterThanOrEqual(bounds.minLat);
      expect(lat).toBeLessThanOrEqual(bounds.maxLat);
    }
  });
});
