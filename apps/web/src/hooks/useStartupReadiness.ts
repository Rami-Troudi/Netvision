import { useEffect, useMemo, useState } from "react";
import type { Map } from "maplibre-gl";
import type { LoadState, EvidenceMetadataState } from "../types/overlay";
import type { CoverageMode } from "../types/network";
import type { NetworkOverlayReadiness } from "../overlay/useNetworkOverlay";
import {
  createInitialReadiness,
  readinessStatusFromLoadState,
  updateReadinessTask,
  type ClientReadiness,
  type ReadinessStatus,
} from "../launch/readiness";
import { basemapSourceId } from "../map/basemap";
import { markAndMeasureResponsiveness, markResponsiveness, responsivenessMark } from "../responsiveness";
import { recordTelemetry } from "../telemetry";

export interface UseStartupReadinessOptions {
  mapRef: React.RefObject<Map | null>;
  mapState: LoadState;
  engineState: LoadState;
  contextState: LoadState;
  maskState: LoadState;
  satelliteState: LoadState;
  rasterEvidenceState: EvidenceMetadataState;
  deckReady: boolean;
  deckFirstRenderReady: boolean;
  initialBasemapViewportReady: boolean;
  networkReadiness: NetworkOverlayReadiness;
  networkSitesVisible: boolean;
  networkCoverageVisible: boolean;
  coverageMode: CoverageMode;
  basemapLabel: string;
}

/**
 * Aggregates the launch readiness tasks shown by the startup loader,
 * including the first-usable-frame and main-thread-settled gates.
 */
export function useStartupReadiness({
  mapRef,
  mapState,
  engineState,
  contextState,
  maskState,
  satelliteState,
  rasterEvidenceState,
  deckReady,
  deckFirstRenderReady,
  initialBasemapViewportReady,
  networkReadiness,
  networkSitesVisible,
  networkCoverageVisible,
  coverageMode,
  basemapLabel,
}: UseStartupReadinessOptions): ClientReadiness {
  const [firstUsableFrameReady, setFirstUsableFrameReady] = useState(false);
  const [mainThreadSettled, setMainThreadSettled] = useState(false);
  const [mainThreadSettledDetail, setMainThreadSettledDetail] = useState<string | undefined>();

  const clientReadiness = useMemo<ClientReadiness>(() => {
    let next = createInitialReadiness();
    const setTask = (task: Parameters<typeof updateReadinessTask>[1], status: ReadinessStatus, detail?: string) => {
      next = updateReadinessTask(next, task, status, detail);
    };
    setTask("MAP_ENGINE", readinessStatusFromLoadState(engineState), `MapLibre: ${engineState}`);
    setTask("BASEMAP_STYLE", readinessStatusFromLoadState(contextState), basemapLabel);
    setTask("INITIAL_BASEMAP_VIEWPORT", initialBasemapViewportReady ? "READY" : mapState === "ready" ? "LOADING" : "PENDING", initialBasemapViewportReady ? "Vue initiale stabilisée" : "Vue initiale en cours de stabilisation");
    setTask("TUNISIA_MASK", maskState === "unavailable" ? "FAILED_OPTIONAL" : readinessStatusFromLoadState(maskState), "Masque national");
    setTask("DECK_RUNTIME", deckReady ? "READY" : mapState === "ready" ? "LOADING" : "PENDING", deckFirstRenderReady ? "Runtime deck.gl et premier rendu prêts" : "Runtime deck.gl");
    setTask("NETWORK_DATA", networkReadiness.data.status, networkReadiness.data.detail);
    setTask("NETWORK_CLUSTER_SOURCE", networkReadiness.clusterSource.status, networkReadiness.clusterSource.detail);
    setTask("NETWORK_RAW_SOURCE", networkReadiness.rawSource.status, networkReadiness.rawSource.detail);
    setTask("INITIAL_NETWORK_COVERAGE", networkReadiness.initialCoverage.status, networkReadiness.initialCoverage.detail);
    // contextState is the actual OpenFreeMap style/source context. mapState is
    // an aggregate shell state and may be ready even when contextState failed.
    setTask("CRITICAL_CONTEXT", readinessStatusFromLoadState(contextState), "Contexte cartographique critique");
    setTask("FIRST_USABLE_FRAME", firstUsableFrameReady ? "READY" : mapState === "ready" ? "LOADING" : "PENDING", "Premier frame visible");
    setTask("MAIN_THREAD_SETTLED", mainThreadSettled ? "READY" : firstUsableFrameReady ? "LOADING" : "PENDING", mainThreadSettledDetail);
    setTask("OPTIONAL_LAYER_METADATA", rasterEvidenceState === "ready" ? "READY" : rasterEvidenceState === "failed" ? "FAILED_OPTIONAL" : "LOADING", "Métadonnées analytiques on-demand");
    setTask("OPTIONAL_SATELLITE", satelliteState === "failed" ? "FAILED_OPTIONAL" : "READY", satelliteState === "failed" ? "Imagerie satellite indisponible" : "Chargement à la demande");
    return next;
  }, [basemapLabel, contextState, deckFirstRenderReady, deckReady, engineState, firstUsableFrameReady, initialBasemapViewportReady, mainThreadSettled, mainThreadSettledDetail, mapState, maskState, networkReadiness, rasterEvidenceState, satelliteState]);

  useEffect(() => {
    window.__SMART_CAPEX_READINESS__ = clientReadiness;
  }, [clientReadiness]);

  // FIRST_USABLE_FRAME is intentionally narrower than MapLibre's global idle:
  // it waits for the sources and layers that make the initial working set
  // visible, while ignoring hidden analytical layers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready" || firstUsableFrameReady || !initialBasemapViewportReady || !deckFirstRenderReady) return;
    const check = () => {
      const basemapSourceIdValue = basemapSourceId(map);
      const networkLayerIds = ["network-site-clusters", "network-site-points", "network-site-singletons", "network-site-raw-points"]
        .filter((id) => Boolean(map.getLayer(id)));
      const visibleNetworkReady = !networkSitesVisible
        || (networkLayerIds.length > 0 && map.queryRenderedFeatures({ layers: networkLayerIds }).length > 0);
      const requiredSourcesReady = Boolean(
        basemapSourceIdValue
        && map.isSourceLoaded(basemapSourceIdValue)
        && map.getSource("tunisia-mask")
        && map.isSourceLoaded("tunisia-mask")
        && map.getSource("network-sites-source")
        && map.isSourceLoaded("network-sites-source")
        && map.getSource("network-sites-raw-source")
        && map.isSourceLoaded("network-sites-raw-source")
        && visibleNetworkReady
        && (!networkCoverageVisible || coverageMode !== "network" || (map.getSource("network-coverage-source") && map.isSourceLoaded("network-coverage-source")))
      );
      if (!requiredSourcesReady || map.isMoving()) return;
      markAndMeasureResponsiveness("map_first_usable_frame_ms", "smart-capex-startup-begin", "smart-capex-map-first-usable-frame");
      setFirstUsableFrameReady(true);
      recordTelemetry("map.first-usable-frame", {
        zoom_band: `z${Math.floor(map.getZoom())}`,
        render_state: "rendered",
        critical_source_count: 5,
      });
      map.off("idle", check);
      map.off("render", check);
      map.off("moveend", check);
    };
    map.on("idle", check);
    map.on("render", check);
    map.on("moveend", check);
    check();

    const frameFallbackTimer = window.setTimeout(() => {
      setFirstUsableFrameReady(true);
    }, 1800);

    return () => {
      window.clearTimeout(frameFallbackTimer);
      map.off("idle", check);
      map.off("render", check);
      map.off("moveend", check);
    };
  }, [coverageMode, deckFirstRenderReady, firstUsableFrameReady, initialBasemapViewportReady, mapRef, mapState, networkCoverageVisible, networkSitesVisible]);

  // A bounded two-frame scheduling check prevents the gate from disappearing
  // while initialization is still monopolizing the browser's main thread.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !firstUsableFrameReady || mainThreadSettled) return;
    let cancelled = false;
    let watchdog = 0;
    let observer: PerformanceObserver | null = null;
    let longTaskCount = 0;
    const startedAt = performance.now();
    const deadline = startedAt + 1_800;
    const settleMark = responsivenessMark("main-thread-settled");
    const finish = (timedOut: boolean, schedulingDelayMs: number) => {
      if (cancelled) return;
      cancelled = true;
      window.clearTimeout(watchdog);
      observer?.disconnect();
      map.triggerRepaint();
      const durationMs = markAndMeasureResponsiveness("main_thread_settled_ms", responsivenessMark("main-thread-settle-begin"), settleMark);
      setMainThreadSettled(true);
      setMainThreadSettledDetail(timedOut ? "Fenêtre bornée terminée; pic transitoire enregistré" : "Deux frames et la file de tâches sont stabilisées");
      recordTelemetry("map.main-thread-settled", {
        duration_ms: durationMs,
        scheduling_delay_ms: Math.round(schedulingDelayMs),
        long_tasks: longTaskCount,
        bounded_timeout: timedOut,
      });
    };
    markResponsiveness(responsivenessMark("main-thread-settle-begin"));
    try {
      observer = new PerformanceObserver((list) => { longTaskCount += list.getEntries().length; });
      observer.observe({ entryTypes: ["longtask"] });
    } catch {
      observer = null;
    }
    const inspectScheduling = () => {
      if (cancelled) return;
      const scheduledAt = performance.now();
      if (typeof MessageChannel === "undefined") {
        finish(false, 0);
        return;
      }
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        const delay = performance.now() - scheduledAt;
        if (delay <= 120 || performance.now() >= deadline) finish(performance.now() >= deadline, delay);
        else window.requestAnimationFrame(() => window.requestAnimationFrame(inspectScheduling));
      };
      channel.port2.postMessage("settle");
    };
    map.triggerRepaint();
    window.requestAnimationFrame(() => window.requestAnimationFrame(inspectScheduling));
    watchdog = window.setTimeout(() => finish(true, performance.now() - deadline), 1_900);
    return () => {
      cancelled = true;
      window.clearTimeout(watchdog);
      observer?.disconnect();
    };
  }, [firstUsableFrameReady, mainThreadSettled, mapRef]);

  return clientReadiness;
}
