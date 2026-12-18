import { useCallback, useEffect, useRef } from "react";
import type { Map } from "maplibre-gl";
import type { LoadState, RenderingQualityProfile } from "../types/overlay";
import { isFrameBudgetViolation, measureFrames, TARGET_MIN_FPS } from "../mapPerformance";
import { recordTelemetry } from "../telemetry";

export interface UseRenderingPerformanceOptions {
  mapRef: React.RefObject<Map | null>;
  mapState: LoadState;
  renderingProfile: RenderingQualityProfile;
  setRenderingProfile: (profile: RenderingQualityProfile) => void;
  operationalSitesVisible: boolean;
  setMessage: (message: string) => void;
}

/**
 * WebGL context-loss recovery, automatic fallback to the Performance profile
 * when the frame budget is repeatedly missed, and the GPU benchmark.
 * Returns the on-demand benchmark runner.
 */
export function useRenderingPerformance({
  mapRef,
  mapState,
  renderingProfile,
  setRenderingProfile,
  operationalSitesVisible,
  setMessage,
}: UseRenderingPerformanceOptions): () => Promise<void> {
  const frameBudgetViolations = useRef(0);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    const onLost = (event: Event) => { event.preventDefault(); setRenderingProfile("performance"); recordTelemetry("map.webgl-context-lost", { profile: renderingProfile, webgl_context_losses: 1 }); };
    const onRestored = () => { map.triggerRepaint(); recordTelemetry("map.webgl-context-restored", { profile: renderingProfile }); };
    const canvas = map.getCanvas(); canvas.addEventListener("webglcontextlost", onLost); canvas.addEventListener("webglcontextrestored", onRestored);
    return () => { canvas.removeEventListener("webglcontextlost", onLost); canvas.removeEventListener("webglcontextrestored", onRestored); };
  }, [mapRef, mapState, renderingProfile, setRenderingProfile]);


  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready" || renderingProfile === "performance" || !operationalSitesVisible) return;
    let cancelled = false;
    const assess = () => {
      void measureFrames(map, renderingProfile, 700).then((sample) => {
        if (cancelled) return;
        const belowTarget = isFrameBudgetViolation(sample.fps);
        frameBudgetViolations.current = belowTarget ? frameBudgetViolations.current + 1 : 0;
        recordTelemetry("map.frame-budget", { profile: renderingProfile, fps: Math.round(sample.fps), target_fps: TARGET_MIN_FPS, frame_time_ms: Math.round(sample.frameTimeMs * 10) / 10, outcome: belowTarget ? "failed" : "rendered" });
        if (frameBudgetViolations.current >= 2) {
          setRenderingProfile("performance");
          setMessage("Profil Performance activé automatiquement pour préserver la fluidité");
        }
      });
    };
    map.on("moveend", assess);
    return () => { cancelled = true; map.off("moveend", assess); };
  }, [mapRef, mapState, operationalSitesVisible, renderingProfile, setMessage, setRenderingProfile]);

  const runGpuBenchmark = useCallback(async () => {
    const map = mapRef.current; if (!map) return;
    setMessage("Mesure GPU en cours…");
    const sample = await measureFrames(map, renderingProfile, 1200);
    recordTelemetry("map.gpu-benchmark", { profile: sample.profile, fps: Math.round(sample.fps), target_fps: TARGET_MIN_FPS, frame_time_ms: Math.round(sample.frameTimeMs * 10) / 10, gpu_renderer: sample.gpuRenderer ?? "unknown" });
    if (isFrameBudgetViolation(sample.fps) && renderingProfile !== "performance") setRenderingProfile("performance");
    setMessage(`GPU : ${sample.fps.toFixed(0)} i/s · cible ${TARGET_MIN_FPS} i/s · ${sample.frameTimeMs.toFixed(1)} ms/image`);
  }, [mapRef, renderingProfile, setMessage, setRenderingProfile]);

  useEffect(() => {
    window.__SMART_CAPEX_GPU_BENCHMARK__ = async (zoom) => {
      const map = mapRef.current;
      if (!map) throw new Error("Carte indisponible");
      if (typeof zoom === "number") map.jumpTo({ zoom });
      return measureFrames(map, renderingProfile, 1200);
    };
    return () => { delete window.__SMART_CAPEX_GPU_BENCHMARK__; };
  }, [mapRef, renderingProfile]);

  return runGpuBenchmark;
}
