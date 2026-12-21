/// <reference types="vite/client" />

declare module "maplibre-gl/dist/maplibre-gl-csp-worker.js?url" {
  const workerUrl: string;
  export default workerUrl;
}


interface Window {
  __SMART_CAPEX_BUILD__?: string;
  __SMART_CAPEX_DIAGNOSTIC_MAP__?: import("maplibre-gl").Map;
  __SMART_CAPEX_PLAN_MAP__?: import("maplibre-gl").Map;
  __NETVISION_MAP__?: import("maplibre-gl").Map;
  __SMART_CAPEX_DECK_OVERLAY__?: import("@deck.gl/mapbox").MapboxOverlay;
  __SMART_CAPEX_DECK_DIAGNOSTICS__?: import("./types/overlay").DeckDiagnosticsState;
  __SMART_CAPEX_NETWORK_DIAGNOSTICS__?: Record<string, unknown> & {
    networkFetchDurationMs?: number;
    networkParseDurationMs?: number;
    networkFetchParseDurationMs?: number;
    siteIndexBuildDurationMs?: number;
    siteIndexSize?: number;
    clusterSourceIndexDurationMs?: number;
    rawSourceIndexDurationMs?: number;
    sourceInstallationDurationMs?: number | null;
    networkDatasetRevision?: string | null;
  };
  __SMART_CAPEX_READINESS__?: Record<string, { status: string; detail?: string }>;
  __SMART_CAPEX_TILE_DIAGNOSTICS__?: {
    observed: number;
    heavy: number;
    last?: { path: string; compressedBytes: number; status: "OK" | "HEAVY" };
  };
  __SMART_CAPEX_GPU_BENCHMARK__?: (zoom?: number) => Promise<import("./types/overlay").MapPerformanceSample>;
  __SMART_CAPEX_CONFIG__?: {
    apiUrl?: string;
    martinUrl?: string;
    rasterUrl?: string;
    satelliteUrl?: string;
    basemapStyleUrl?: string;
    diagnosticEnabled?: boolean;
  };
}
