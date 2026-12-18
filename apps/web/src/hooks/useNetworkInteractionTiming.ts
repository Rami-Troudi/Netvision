import { useCallback, useEffect, useRef } from "react";
import type { CoverageMode } from "../types/network";
import { markAndMeasureResponsiveness, markResponsiveness, responsivenessMark } from "../responsiveness";
import { recordTelemetry } from "../telemetry";

export interface UseNetworkInteractionTimingOptions {
  coverageMode: CoverageMode;
  setCoverageMode: (mode: CoverageMode) => void;
  networkClusteringEnabled: boolean;
  setNetworkClusteringEnabled: (enabled: boolean) => void;
}

/** Coverage-mode and clustering toggles that measure time to first visual. */
export function useNetworkInteractionTiming({
  coverageMode,
  setCoverageMode,
  networkClusteringEnabled,
  setNetworkClusteringEnabled,
}: UseNetworkInteractionTimingOptions) {
  const coverageModeInteractionRef = useRef<string | null>(null);
  const clusteringInteractionRef = useRef<string | null>(null);

  const handleCoverageModeChange = useCallback((mode: CoverageMode) => {
    if (mode === coverageMode) return;
    const startMark = responsivenessMark(`coverage-mode-${mode}-begin`);
    markResponsiveness(startMark);
    coverageModeInteractionRef.current = startMark;
    setCoverageMode(mode);
  }, [coverageMode, setCoverageMode]);

  const handleNetworkClusteringChange = useCallback((enabled: boolean) => {
    if (enabled === networkClusteringEnabled) return;
    const startMark = responsivenessMark(`clustering-${enabled ? "on" : "off"}-begin`);
    markResponsiveness(startMark);
    clusteringInteractionRef.current = startMark;
    setNetworkClusteringEnabled(enabled);
  }, [networkClusteringEnabled, setNetworkClusteringEnabled]);

  useEffect(() => {
    const startMark = coverageModeInteractionRef.current;
    if (!startMark) return;
    coverageModeInteractionRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      const durationMs = markAndMeasureResponsiveness(
        "coverage_mode_first_visual_ms",
        startMark,
        responsivenessMark(`coverage-mode-${coverageMode}-first-visual`),
      );
      recordTelemetry("network.coverage-mode-first-visual", {
        duration_ms: durationMs,
        coverage_mode: coverageMode,
        outcome: durationMs !== null && durationMs > 200 ? "slow" : "rendered",
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [coverageMode]);

  useEffect(() => {
    const startMark = clusteringInteractionRef.current;
    if (!startMark) return;
    clusteringInteractionRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      const durationMs = markAndMeasureResponsiveness(
        "clustering_toggle_first_visual_ms",
        startMark,
        responsivenessMark(`clustering-${networkClusteringEnabled ? "on" : "off"}-first-visual`),
      );
      recordTelemetry("network.clustering-first-visual", {
        duration_ms: durationMs,
        clustering: networkClusteringEnabled,
        outcome: durationMs !== null && durationMs > 200 ? "slow" : "rendered",
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [networkClusteringEnabled]);

  return { handleCoverageModeChange, handleNetworkClusteringChange };
}
