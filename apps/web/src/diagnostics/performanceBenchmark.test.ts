import { describe, expect, it, vi } from "vitest";
import {
  benchmarkProbeUrls,
  measureBenchmarkProbe,
  readLoadingMetrics,
  serializeBenchmarkReport,
  summarizeProbeLatencies,
  summarizeRenderSamples,
} from "./performanceBenchmark";

describe("diagnostics performance benchmark", () => {
  it("builds stable same-origin probe targets", () => {
    const probes = benchmarkProbeUrls({
      apiUrl: "/api/",
      martinUrl: "/tiles/vector/",
      rasterUrl: "/tiles/raster/",
      satelliteUrl: "/tiles/satellite/",
    });

    expect(probes.map((probe) => probe.url)).toEqual([
      "/api/v1/bootstrap/status",
      "/tiles/vector/stage1-synthetic/6/25/33",
      "/tiles/raster/cog/tiles/WebMercatorQuad/6/33/24.png?artifact=stage1-quadrants-cog-v1",
      "/tiles/satellite/6/25/33",
    ]);
  });

  it("records latency, status, and payload bytes for a successful probe", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("ok", { status: 200 }));
    const now = vi.fn().mockReturnValueOnce(100).mockReturnValueOnce(137);

    const result = await measureBenchmarkProbe(
      { id: "api", label: "API", url: "/api/health" },
      { fetchImpl, now },
    );

    expect(result).toMatchObject({ id: "api", latencyMs: 37, status: 200, ok: true, bytes: 2 });
    expect(fetchImpl).toHaveBeenCalledWith("/api/health", expect.objectContaining({ cache: "no-store" }));
  });

  it("keeps failed probes visible instead of failing the whole report", async () => {
    const result = await measureBenchmarkProbe(
      { id: "satellite", label: "Satellite", url: "/tiles/satellite/6/25/33" },
      { fetchImpl: vi.fn<typeof fetch>().mockRejectedValue(new Error("HTTP 502")), now: vi.fn().mockReturnValue(10) },
    );

    expect(result).toMatchObject({ id: "satellite", latencyMs: 0, status: 0, ok: false, bytes: 0, error: "HTTP 502" });
  });

  it("reads navigation and map readiness milestones when available", () => {
    const navigation = { name: "", entryType: "navigation", startTime: 0, responseStart: 42, domContentLoadedEventEnd: 180, loadEventEnd: 260 } as PerformanceNavigationTiming;
    const marks = [{ name: "smart-capex-map-first-usable-frame", entryType: "mark", startTime: 910, duration: 0 } as PerformanceMark];
    const paints = [{ name: "first-paint", entryType: "paint", startTime: 120, duration: 0 } as PerformancePaintTiming];

    expect(readLoadingMetrics([navigation], marks, paints)).toEqual({
      navigationMs: 260,
      responseMs: 42,
      domContentLoadedMs: 180,
      loadEventMs: 260,
      firstPaintMs: 120,
      mapReadyMs: 910,
    });
  });

  it("serializes a report for export without losing metrics", () => {
    const report = { startedAt: "2026-08-31T12:00:00.000Z", durationMs: 50, loading: { navigationMs: null, responseMs: null, domContentLoadedMs: null, loadEventMs: null, firstPaintMs: null, mapReadyMs: null }, probes: [], render: null, stress: { rounds: 3, durationMs: 30, latency: { averageMs: null, p95Ms: null, minMs: null, maxMs: null, samples: 0, successful: 0, failed: 0 }, render: { averageFps: null, minFps: null, maxFps: null, averageFrameTimeMs: null, samples: 0 } } };
    expect(JSON.parse(serializeBenchmarkReport(report))).toEqual(report);
  });

  it("calculates average and P95 service latency across stress rounds", () => {
    expect(summarizeProbeLatencies([
      { id: "a", label: "A", url: "a", latencyMs: 10, status: 200, ok: true, bytes: 1 },
      { id: "b", label: "B", url: "b", latencyMs: 20, status: 200, ok: true, bytes: 1 },
      { id: "c", label: "C", url: "c", latencyMs: 30, status: 502, ok: false, bytes: 0 },
    ])).toEqual({ averageMs: 15, p95Ms: 20, minMs: 10, maxMs: 20, samples: 3, successful: 2, failed: 1 });
  });

  it("calculates average, minimum, and maximum FPS across stress samples", () => {
    expect(summarizeRenderSamples([
      { zoom: 6, profile: "balanced", durationMs: 900, frameTimeMs: 16, fps: 62.5, longTasks: 0 },
      { zoom: 6, profile: "balanced", durationMs: 900, frameTimeMs: 20, fps: 50, longTasks: 1 },
    ])).toEqual({ averageFps: 56.3, minFps: 50, maxFps: 62.5, averageFrameTimeMs: 18, samples: 2 });
  });
});
