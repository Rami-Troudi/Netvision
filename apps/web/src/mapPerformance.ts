import type { Map as MapLibreMap } from "maplibre-gl";
import type { MapPerformanceSample, RenderingQualityProfile } from "./types/overlay";
import { benchmarkLayerId } from "./overlay/useDeckOverlay";

export const TARGET_MIN_FPS = 40;

export function isFrameBudgetViolation(fps: number): boolean {
  return fps < TARGET_MIN_FPS;
}

export function gpuRenderer(map: MapLibreMap): string | undefined {
  const gl = map.getCanvas().getContext("webgl2"); const ext = gl?.getExtension("WEBGL_debug_renderer_info");
  return gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : undefined;
}

export function measureFrames(map: MapLibreMap, profile: RenderingQualityProfile, durationMs = 1000): Promise<MapPerformanceSample> {
  return new Promise((resolve) => {
    const started = performance.now(); let previous = started; let frames = 0; let total = 0; let longTasks = 0;
    const observer = typeof PerformanceObserver !== "undefined" ? new PerformanceObserver((list) => { longTasks += list.getEntries().length; }) : null;
    try { observer?.observe({ type: "longtask", buffered: true }); } catch { /* unsupported */ }
    const tick = (now: number) => { frames += 1; total += now - previous; previous = now;
      if (now - started < durationMs) { requestAnimationFrame(tick); return; }
      observer?.disconnect(); const duration = now - started;
      const zoom = map.getZoom();
      const diagnostics = typeof window !== "undefined" ? window.__SMART_CAPEX_DECK_DIAGNOSTICS__ : undefined;
      const candidateLayer = benchmarkLayerId(zoom);
      const benchmarkLayer = diagnostics?.benchmarkLayerIds.includes(candidateLayer) ? candidateLayer : undefined;
      const activeBenchmarkFeatures = benchmarkLayer ? diagnostics?.benchmarkFeatureCount : undefined;

      resolve({ zoom, profile, durationMs: duration, frameTimeMs: total / Math.max(frames, 1), fps: frames * 1000 / duration, longTasks, gpuRenderer: gpuRenderer(map), activeBenchmarkLayer: benchmarkLayer, activeBenchmarkFeatures });
    }; requestAnimationFrame(tick);
  });
}
