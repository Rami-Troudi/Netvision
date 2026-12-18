import type { Map as MapLibreMap } from "maplibre-gl";
import { measureFrames } from "../mapPerformance";
import type { MapPerformanceSample, RenderingQualityProfile } from "../types/overlay";

export interface BenchmarkProbeResult {
  id: string;
  label: string;
  url: string;
  latencyMs: number;
  status: number;
  ok: boolean;
  bytes: number;
  error?: string;
}

export interface LoadingMetrics {
  navigationMs: number | null;
  responseMs: number | null;
  domContentLoadedMs: number | null;
  loadEventMs: number | null;
  firstPaintMs: number | null;
  mapReadyMs: number | null;
}

export interface BenchmarkLatencySummary {
  averageMs: number | null;
  p95Ms: number | null;
  minMs: number | null;
  maxMs: number | null;
  samples: number;
  successful: number;
  failed: number;
}

export interface BenchmarkRenderSummary {
  averageFps: number | null;
  minFps: number | null;
  maxFps: number | null;
  averageFrameTimeMs: number | null;
  samples: number;
}

export interface PerformanceBenchmarkStressReport {
  rounds: number;
  durationMs: number;
  latency: BenchmarkLatencySummary;
  render: BenchmarkRenderSummary;
}

export interface PerformanceBenchmarkReport {
  startedAt: string;
  durationMs: number;
  loading: LoadingMetrics;
  probes: BenchmarkProbeResult[];
  render: MapPerformanceSample | null;
  stress: PerformanceBenchmarkStressReport;
}

export interface BenchmarkUrls {
  apiUrl: string;
  martinUrl: string;
  rasterUrl: string;
  satelliteUrl: string;
}

type FetchLike = typeof fetch;
type NowLike = () => number;

const MAP_READY_MARK = "smart-capex-map-first-usable-frame";
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_STRESS_ROUNDS = 3;
const DEFAULT_STRESS_RENDER_DURATION_MS = 900;

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
}

function nullableMetric(value: number): number | null {
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

export function benchmarkProbeUrls(urls: BenchmarkUrls): Array<{ id: string; label: string; url: string }> {
  return [
    { id: "api", label: "API · bootstrap", url: joinUrl(urls.apiUrl, "v1/bootstrap/status") },
    { id: "vector", label: "Martin · tuile vecteur", url: joinUrl(urls.martinUrl, "stage1-synthetic/6/25/33") },
    {
      id: "raster",
      label: "TiTiler · tuile raster",
      url: `${joinUrl(urls.rasterUrl, "cog/tiles/WebMercatorQuad/6/33/24.png")}?artifact=stage1-quadrants-cog-v1`,
    },
    { id: "satellite", label: "Satellite · tuile contexte", url: joinUrl(urls.satelliteUrl, "6/25/33") },
  ];
}

export async function measureBenchmarkProbe(
  probe: { id: string; label: string; url: string },
  options: { fetchImpl?: FetchLike; now?: NowLike; timeoutMs?: number } = {},
): Promise<BenchmarkProbeResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => performance.now());
  const started = now();
  const controller = typeof AbortController !== "undefined" ? new AbortController() : undefined;
  const timeout = typeof window !== "undefined"
    ? window.setTimeout(() => controller?.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    : undefined;

  try {
    const response = await fetchImpl(probe.url, {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller?.signal,
    });
    const payload = await response.arrayBuffer();
    return {
      ...probe,
      latencyMs: Math.round(now() - started),
      status: response.status,
      ok: response.ok,
      bytes: payload.byteLength,
      ...(response.ok ? {} : { error: `HTTP ${response.status}` }),
    };
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : "Échec de la requête";
    return {
      ...probe,
      latencyMs: Math.round(now() - started),
      status: 0,
      ok: false,
      bytes: 0,
      error: message,
    };
  } finally {
    if (timeout !== undefined) window.clearTimeout(timeout);
  }
}

export function readLoadingMetrics(
  entries: PerformanceEntry[] = typeof performance !== "undefined" ? performance.getEntriesByType("navigation") : [],
  marks: PerformanceEntry[] = typeof performance !== "undefined" ? performance.getEntriesByType("mark") : [],
  paints: PerformanceEntry[] = typeof performance !== "undefined" ? performance.getEntriesByType("paint") : [],
): LoadingMetrics {
  const navigation = entries[0] as PerformanceNavigationTiming | undefined;
  const readyMark = marks.find((entry) => entry.name === MAP_READY_MARK);
  const firstPaint = paints.find((entry) => entry.name === "first-paint");
  return {
    navigationMs: navigation ? nullableMetric(navigation.loadEventEnd - navigation.startTime) : null,
    responseMs: navigation ? nullableMetric(navigation.responseStart - navigation.startTime) : null,
    domContentLoadedMs: navigation ? nullableMetric(navigation.domContentLoadedEventEnd - navigation.startTime) : null,
    loadEventMs: navigation ? nullableMetric(navigation.loadEventEnd - navigation.startTime) : null,
    firstPaintMs: firstPaint ? nullableMetric(firstPaint.startTime) : null,
    mapReadyMs: readyMark ? nullableMetric(readyMark.startTime) : null,
  };
}

function roundedMetric(value: number): number {
  return Math.round(value * 10) / 10;
}

function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

export function summarizeProbeLatencies(results: BenchmarkProbeResult[]): BenchmarkLatencySummary {
  const successful = results.filter((result) => result.ok).map((result) => result.latencyMs);
  return {
    averageMs: successful.length ? roundedMetric(successful.reduce((sum, value) => sum + value, 0) / successful.length) : null,
    p95Ms: percentile(successful, 0.95),
    minMs: successful.length ? Math.min(...successful) : null,
    maxMs: successful.length ? Math.max(...successful) : null,
    samples: results.length,
    successful: successful.length,
    failed: results.length - successful.length,
  };
}

export function summarizeRenderSamples(samples: MapPerformanceSample[]): BenchmarkRenderSummary {
  const fps = samples.map((sample) => sample.fps);
  const frameTimes = samples.map((sample) => sample.frameTimeMs);
  return {
    averageFps: fps.length ? roundedMetric(fps.reduce((sum, value) => sum + value, 0) / fps.length) : null,
    minFps: fps.length ? roundedMetric(Math.min(...fps)) : null,
    maxFps: fps.length ? roundedMetric(Math.max(...fps)) : null,
    averageFrameTimeMs: frameTimes.length ? roundedMetric(frameTimes.reduce((sum, value) => sum + value, 0) / frameTimes.length) : null,
    samples: samples.length,
  };
}

async function measureStressedFrames(
  map: MapLibreMap,
  profile: RenderingQualityProfile,
  durationMs: number,
): Promise<MapPerformanceSample> {
  const center = map.getCenter();
  const camera = {
    center: [center.lng, center.lat] as [number, number],
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    pitch: map.getPitch(),
  };
  const started = performance.now();
  let cancelled = false;
  const driver = new Promise<void>((resolve) => {
    const tick = (timestamp: number) => {
      if (cancelled || timestamp - started >= durationMs) {
        resolve();
        return;
      }
      const progress = (timestamp - started) / durationMs;
      const phase = progress * Math.PI * 6;
      try {
        map.jumpTo({
          center: [camera.center[0] + Math.sin(phase) * 0.035, camera.center[1] + Math.cos(phase) * 0.02],
          zoom: camera.zoom + Math.sin(phase * 0.7) * 0.7,
          bearing: camera.bearing + Math.sin(phase * 0.5) * 8,
          pitch: camera.pitch,
        });
        map.triggerRepaint();
      } catch {
        // The map may be torn down while diagnostics is closing; the caller still gets probe results.
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  try {
    const [sample] = await Promise.all([
      measureFrames(map, profile, durationMs),
      driver,
    ]);
    return sample;
  } finally {
    cancelled = true;
    try {
      map.jumpTo(camera);
      map.triggerRepaint();
    } catch {
      // Best effort restoration if the map was closed during the stress run.
    }
  }
}

export async function runPerformanceBenchmark(
  urls: BenchmarkUrls,
  map: MapLibreMap | null,
  options: {
    fetchImpl?: FetchLike;
    now?: NowLike;
    profile?: RenderingQualityProfile;
    stressRounds?: number;
    stressRenderDurationMs?: number;
  } = {},
): Promise<PerformanceBenchmarkReport> {
  const now = options.now ?? (() => performance.now());
  const started = now();
  const stressStarted = now();
  const rounds = Math.max(1, Math.floor(options.stressRounds ?? DEFAULT_STRESS_ROUNDS));
  const renderDurationMs = options.stressRenderDurationMs ?? DEFAULT_STRESS_RENDER_DURATION_MS;
  const probeTargets = benchmarkProbeUrls(urls);
  const stressProbes: BenchmarkProbeResult[] = [];
  const renderSamples: MapPerformanceSample[] = [];

  for (let round = 0; round < rounds; round += 1) {
    const [roundProbes, renderSample] = await Promise.all([
      Promise.all(probeTargets.map((probe) => measureBenchmarkProbe(probe, options))),
      map ? measureStressedFrames(map, options.profile ?? "balanced", renderDurationMs) : Promise.resolve(null),
    ]);
    stressProbes.push(...roundProbes);
    if (renderSample) renderSamples.push(renderSample);
  }

  const stress: PerformanceBenchmarkStressReport = {
    rounds,
    durationMs: Math.round(now() - stressStarted),
    latency: summarizeProbeLatencies(stressProbes),
    render: summarizeRenderSamples(renderSamples),
  };
  return {
    startedAt: new Date().toISOString(),
    durationMs: Math.round(now() - started),
    loading: readLoadingMetrics(),
    probes: stressProbes.slice(0, probeTargets.length),
    render: renderSamples.at(-1) ?? null,
    stress,
  };
}

export function serializeBenchmarkReport(report: PerformanceBenchmarkReport): string {
  return JSON.stringify(report, null, 2);
}
