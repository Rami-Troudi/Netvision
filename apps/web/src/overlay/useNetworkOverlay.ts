import { useEffect, useMemo, useRef, useState } from "react";
import type { Map as MapLibreMap, GeoJSONSource, MapMouseEvent } from "maplibre-gl";
import type { CoverageMode, NetworkFilterState, NetworkSiteCollection, NetworkSiteContext, NetworkSiteFeature } from "../types/network";
import type { ReadinessStatus } from "../launch/readiness";
import { markAndMeasureResponsiveness, markResponsiveness, responsivenessMark } from "../responsiveness";
import { isCurrentNetworkContextResponse, isNetworkContextCacheFresh, NetworkContextCache } from "./networkContextCache";
import { buildCategoricalColorExpression, buildObservedCapacityColorExpression } from "./networkThemes";
import { fetchNetworkSites, NetworkUnpublishedError } from "./networkSitesRequest";

export interface UseNetworkOverlayOptions {
  mapRef: React.RefObject<MapLibreMap | null>;
  mapReady: boolean;
  apiUrl: string;
  rasterUrl: string;
  sitesVisible: boolean;
  clusteringEnabled?: boolean;
  coverageVisible: boolean;
  coverageMode: CoverageMode;
  coverageOpacity: number;
  networkFilters: NetworkFilterState;
  currentZoom: number;
  selectedSiteId: string | null;
  onSelectSite: (siteId: string | null) => void;
  onInspectLocalSite: (site: NetworkSiteFeature) => void;
  snapshotMonth?: string | null;
  onInspectSite: (context: NetworkSiteContext) => void;
}

export const COVERAGE_SOURCE_ID = "network-coverage-source";
export const COVERAGE_LAYER_ID = "network-coverage-layer";
export const SITES_SOURCE_ID = "network-sites-source";
export const SITES_RAW_SOURCE_ID = "network-sites-raw-source";
export const CLUSTERS_LAYER_ID = "network-site-clusters";
export const CLUSTER_COUNT_LAYER_ID = "network-site-cluster-count";
export const POINTS_LAYER_ID = "network-site-points";
export const SELECTED_RING_LAYER_ID = "network-site-selected-ring";
export const LABELS_LAYER_ID = "network-site-labels";
export const SINGLETON_LAYER_ID = "network-site-singletons";
export const SELECTED_POINT_LAYER_ID = "network-site-selected-point";
export const SINGLETON_COUNT_LAYER_ID = "network-site-singleton-count";
export const RAW_POINTS_LAYER_ID = "network-site-raw-points";
export const RAW_SELECTED_POINT_LAYER_ID = "network-site-raw-selected-point";
export const RAW_SELECTED_RING_LAYER_ID = "network-site-raw-selected-ring";
export const RAW_LABELS_LAYER_ID = "network-site-raw-labels";

export interface NetworkReadinessTask {
  status: ReadinessStatus;
  detail?: string;
}

export interface NetworkOverlayReadiness {
  data: NetworkReadinessTask;
  clusterSource: NetworkReadinessTask;
  rawSource: NetworkReadinessTask;
  initialCoverage: NetworkReadinessTask;
}

function publishNetworkDiagnostics(value: Record<string, unknown>): void {
  if (typeof window !== "undefined") {
    window.__SMART_CAPEX_NETWORK_DIAGNOSTICS__ = {
      ...(window.__SMART_CAPEX_NETWORK_DIAGNOSTICS__ ?? {}),
      ...value,
    };
  }
}

export function useNetworkOverlay({
  mapRef,
  mapReady,
  apiUrl,
  rasterUrl,
  sitesVisible,
  clusteringEnabled = true,
  coverageVisible,
  coverageMode,
  coverageOpacity,
  networkFilters,
  currentZoom,
  selectedSiteId,
  onSelectSite,
  onInspectLocalSite,
  snapshotMonth,
  onInspectSite,
}: UseNetworkOverlayOptions): { sitesData: NetworkSiteCollection | null; selectedSite: NetworkSiteFeature | null; readiness: NetworkOverlayReadiness; networkUnavailable: boolean } {
  const [sitesData, setSitesData] = useState<NetworkSiteCollection | null>(null);
  const [themeSites, setThemeSites] = useState<NetworkSiteFeature[]>([]);
  const [networkUnavailable, setNetworkUnavailable] = useState(false);
  const [readiness, setReadiness] = useState<NetworkOverlayReadiness>({
    data: { status: "PENDING" },
    clusterSource: { status: "PENDING" },
    rawSource: { status: "PENDING" },
    initialCoverage: { status: "PENDING" },
  });
  const siteIndex = useMemo(
    () => {
      const startedAt = performance.now();
      const index = new Map((sitesData?.features ?? []).map((site) => [site.properties.site_id, site]));
      publishNetworkDiagnostics({
        siteIndexBuildDurationMs: Math.round(performance.now() - startedAt),
        siteIndexSize: index.size,
      });
      return index;
    },
    [sitesData],
  );
  const selectedSite = selectedSiteId ? siteIndex.get(selectedSiteId) ?? null : null;

  const onSelectSiteRef = useRef(onSelectSite);
  const onInspectLocalSiteRef = useRef(onInspectLocalSite);
  const onInspectSiteRef = useRef(onInspectSite);
  const apiUrlRef = useRef(apiUrl);
  const coverageModeRef = useRef(coverageMode);
  const selectedSiteIdRef = useRef(selectedSiteId);
  const coverageVisibleRef = useRef(coverageVisible);
  const coverageOpacityRef = useRef(coverageOpacity);
  const currentZoomRef = useRef(currentZoom);
  const sitesVisibleRef = useRef(sitesVisible);
  const clusteringEnabledRef = useRef(clusteringEnabled);
  const contextRequestRef = useRef<AbortController | null>(null);
  const contextGenerationRef = useRef(0);
  const contextCacheRef = useRef(new NetworkContextCache(64));
  const sourceInstallStartedAtRef = useRef<number | null>(null);

  useEffect(() => {
    onSelectSiteRef.current = onSelectSite;
  }, [onSelectSite]);

  useEffect(() => {
    onInspectLocalSiteRef.current = onInspectLocalSite;
  }, [onInspectLocalSite]);

  useEffect(() => {
    onInspectSiteRef.current = onInspectSite;
  }, [onInspectSite]);

  useEffect(() => {
    apiUrlRef.current = apiUrl;
  }, [apiUrl]);

  useEffect(() => {
    coverageModeRef.current = coverageMode;
  }, [coverageMode]);

  useEffect(() => {
    selectedSiteIdRef.current = selectedSiteId;
  }, [selectedSiteId]);

  useEffect(() => {
    coverageVisibleRef.current = coverageVisible;
  }, [coverageVisible]);

  useEffect(() => {
    coverageOpacityRef.current = coverageOpacity;
  }, [coverageOpacity]);

  useEffect(() => {
    currentZoomRef.current = currentZoom;
  }, [currentZoom]);

  useEffect(() => {
    sitesVisibleRef.current = sitesVisible;
  }, [sitesVisible]);

  useEffect(() => {
    clusteringEnabledRef.current = clusteringEnabled;
  }, [clusteringEnabled]);

  // 1. Fetch sites once
  useEffect(() => {
    if (!apiUrl) return;
    let cancelled = false;
    setReadiness((current) => ({
      ...current,
      data: { status: "LOADING", detail: "Téléchargement de l’inventaire national immuable" },
    }));
    const fetchSites = async () => {
      const requestStartedAt = performance.now();
      try {
        const { data, revalidated, responseReceivedAt } = await fetchNetworkSites(apiUrl, snapshotMonth);
        const parsedAt = performance.now();
        if (!cancelled) {
          setThemeSites(data.features);
          setSitesData({ ...data, features: data.features });
          publishNetworkDiagnostics({
            networkFetchDurationMs: Math.round(responseReceivedAt - requestStartedAt),
            networkParseDurationMs: Math.round(parsedAt - responseReceivedAt),
            networkFetchParseDurationMs: Math.round(parsedAt - requestStartedAt),
            networkDatasetRevision: data.dataset_revision ?? null,
            networkSitesRevalidated: revalidated,
          });
          setReadiness((current) => ({
            ...current,
            data: { status: "READY", detail: `${data.features.length.toLocaleString("fr-FR")} sites indexés` },
          }));
        }
      } catch (err) {
        if (err instanceof NetworkUnpublishedError) {
          // No network is published on this server: the map stays usable and
          // the sites layer is hidden rather than blocking startup.
          if (!cancelled) {
            setNetworkUnavailable(true);
            const unpublished = { status: "FAILED_OPTIONAL" as const, detail: "Aucun réseau publié" };
            setReadiness({ data: unpublished, clusterSource: unpublished, rawSource: unpublished, initialCoverage: unpublished });
          }
          return;
        }
        if (!cancelled) setReadiness((current) => ({
          ...current,
          data: { status: "FAILED_BLOCKING", detail: err instanceof Error ? err.message : "Inventaire indisponible" },
          clusterSource: { status: "FAILED_BLOCKING", detail: "Inventaire national indisponible" },
          rawSource: { status: "FAILED_BLOCKING", detail: "Inventaire national indisponible" },
          initialCoverage: { status: "FAILED_BLOCKING", detail: "Inventaire national indisponible" },
        }));
        console.warn("Failed to load network sites", err);
      }
    };
    void fetchSites();
    return () => {
      cancelled = true;
    };
  }, [apiUrl, snapshotMonth]);

  // 2. Install sources and layers when map and sites are ready
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !sitesData) return;
    sourceInstallStartedAtRef.current = performance.now();
    setReadiness((current) => ({
      ...current,
      clusterSource: { status: "LOADING", detail: "Indexation de la source agrégée" },
      rawSource: { status: "LOADING", detail: "Indexation de la source détaillée" },
      initialCoverage: coverageVisibleRef.current && coverageModeRef.current === "network"
        ? sitesData.coverage_artifact_id
          ? { status: "LOADING", detail: "Chargement des tuiles de couverture visibles" }
          : { status: "READY", detail: "Aucune couverture RF autorisée publiée" }
        : { status: "READY", detail: "Couverture initiale non requise dans cette vue" },
    }));

    // A. Immutable precomputed coverage, read through the governed raster service.
    // minzoom: 0 enables all-zoom coverage from national overview to street detail.
    const expectedTileUrl = sitesData.coverage_artifact_id
      ? `${rasterUrl}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?artifact=${encodeURIComponent(sitesData.coverage_artifact_id)}&resampling=bilinear`
      : null;

    if (expectedTileUrl) {
      const existingSource = map.getSource(COVERAGE_SOURCE_ID) as { tiles?: string[] } | undefined;
      if (existingSource && existingSource.tiles?.[0] !== expectedTileUrl) {
        if (map.getLayer(COVERAGE_LAYER_ID)) map.removeLayer(COVERAGE_LAYER_ID);
        map.removeSource(COVERAGE_SOURCE_ID);
      }
    }

    if (sitesData.coverage_artifact_id && !map.getSource(COVERAGE_SOURCE_ID)) {
      map.addSource(COVERAGE_SOURCE_ID, {
        type: "raster",
        tiles: [expectedTileUrl!],
        tileSize: 256,
        minzoom: 0,
        maxzoom: 14,
        bounds: [7.4, 30.1, 11.7, 37.6],
      });

      const beforeLayer = map.getLayer("anchor-deck-points")
        ? "anchor-deck-points"
        : undefined;

      const isRasterActive =
        coverageVisibleRef.current && coverageModeRef.current === "network";

      map.addLayer(
        {
          id: COVERAGE_LAYER_ID,
          type: "raster",
          source: COVERAGE_SOURCE_ID,
          minzoom: 0,
          paint: {
            "raster-opacity": isRasterActive
              ? coverageOpacityRef.current
              : 0,
            "raster-fade-duration": 0,
          },
        },
        beforeLayer
      );
    }

    const beforePoints = map.getLayer("anchor-selection")
      ? "anchor-selection"
      : undefined;

    // B. Sites GeoJSON Source with Clustering
    const clusteredSource = map.getSource(SITES_SOURCE_ID) as GeoJSONSource | undefined;
    if (clusteredSource) clusteredSource.setData(sitesData as never);
    if (!map.getSource(SITES_SOURCE_ID)) {
      const clusterIndexStartedAt = performance.now();
      map.addSource(SITES_SOURCE_ID, {
        type: "geojson",
        data: sitesData,
        cluster: true,
        clusterMaxZoom: 10, // At zoom 10+ clusters dissolve into individual sites
        clusterRadius: 50,
      });
      publishNetworkDiagnostics({ clusterSourceIndexDurationMs: Math.round(performance.now() - clusterIndexStartedAt) });

      const isClusteredActive = sitesVisibleRef.current && clusteringEnabledRef.current;

      // Cluster circles
      map.addLayer(
        {
          id: CLUSTERS_LAYER_ID,
          type: "circle",
          source: SITES_SOURCE_ID,
          filter: ["has", "point_count"],
          layout: {
            visibility: isClusteredActive ? "visible" : "none",
          },
          paint: {
            "circle-color": "#000000", // ODS core black
            "circle-radius": [
              "step",
              ["get", "point_count"],
              12,
              10,
              15,
              25,
              18,
              50,
              21,
            ],
            "circle-stroke-width": 2.5,
            "circle-stroke-color": "#ffffff",
            "circle-opacity": 0.92,
          },
        },
        beforePoints
      );

      // Cluster count label
      map.addLayer(
        {
          id: CLUSTER_COUNT_LAYER_ID,
          type: "symbol",
          source: SITES_SOURCE_ID,
          filter: ["has", "point_count"],
          layout: {
            visibility: isClusteredActive ? "visible" : "none",
            "text-field": "{point_count_abbreviated}",
            "text-font": ["Noto Sans Regular"],
            "text-size": 13,
            "text-allow-overlap": true,
            "text-ignore-placement": true,
          },
          paint: {
            "text-color": "#ffffff",
          },
        },
        beforePoints
      );

      // Individual site points within clustered source
      map.addLayer({
        id: SINGLETON_LAYER_ID, type: "circle", source: SITES_SOURCE_ID,
        maxzoom: 9, filter: ["!", ["has", "point_count"]],
        layout: { visibility: isClusteredActive ? "visible" : "none" },
        paint: {
          "circle-radius": 12,
          "circle-color": "#000000",
          "circle-opacity": 0.92,
        },
      }, beforePoints);
      map.addLayer({
        id: SINGLETON_COUNT_LAYER_ID, type: "symbol", source: SITES_SOURCE_ID,
        maxzoom: 9, filter: ["!", ["has", "point_count"]],
        layout: { visibility: isClusteredActive ? "visible" : "none",
          "text-field": "1", "text-font": ["Noto Sans Regular"], "text-size": 11 },
        paint: { "text-color": "#ffffff" },
      }, beforePoints);
      map.addLayer(
        {
          id: POINTS_LAYER_ID,
          type: "circle",
          minzoom: 9,
          source: SITES_SOURCE_ID,
          filter: ["!", ["has", "point_count"]],
          layout: {
            visibility: isClusteredActive ? "visible" : "none",
          },
          paint: {
            "circle-color": "#000000",
            "circle-radius": 5.5,
            "circle-stroke-width": 1.5,
            "circle-stroke-color": "#ffffff",
            "circle-opacity": 0.95,
          },
        },
        beforePoints
      );
      map.addLayer({
        id: SELECTED_POINT_LAYER_ID, type: "circle", source: SITES_SOURCE_ID,
        filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "site_id"], selectedSiteIdRef.current ?? "__none__"]],
        layout: { visibility: isClusteredActive && selectedSiteIdRef.current ? "visible" : "none" },
        paint: {
          "circle-color": "#FF7900",
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 0, 12, 9, 8],
          "circle-stroke-width": 2.5,
          "circle-stroke-color": "#ffffff",
          "circle-opacity": 0.98,
        },
      }, beforePoints);

      // Selected site highlight ring
      map.addLayer(
        {
          id: SELECTED_RING_LAYER_ID,
          type: "circle",
          source: SITES_SOURCE_ID,
          filter: [
            "all",
            ["!", ["has", "point_count"]],
            ["==", ["get", "site_id"], selectedSiteIdRef.current ?? "__none__"],
          ],
          layout: {
            visibility:
              isClusteredActive && selectedSiteIdRef.current
                ? "visible"
                : "none",
          },
          paint: {
            "circle-color": "transparent",
            "circle-radius": 14,
            "circle-stroke-width": 2.5,
            "circle-stroke-color": "#FF7900",
            "circle-stroke-opacity": 0.9,
          },
        },
        beforePoints
      );

      // Site labels belong to detail zoom, not the dense city overview.
      map.addLayer(
        {
          id: LABELS_LAYER_ID,
          type: "symbol",
          source: SITES_SOURCE_ID,
          minzoom: 14,
          filter: ["!", ["has", "point_count"]],
          layout: {
            visibility: isClusteredActive ? "visible" : "none",
            "text-field": ["get", "site_id"],
            "text-font": ["Noto Sans Regular"],
            "text-size": 11,
            "text-offset": [0, 1.4],
            "text-anchor": "top",
            "text-optional": true,
          },
          paint: {
            "text-color": "#000000",
            "text-halo-color": "#ffffff",
            "text-halo-width": 2,
          },
        },
        beforePoints
      );
    }

    // C. Sites GeoJSON Source without Clustering (Raw Individual Sites)
    const rawSource = map.getSource(SITES_RAW_SOURCE_ID) as GeoJSONSource | undefined;
    if (rawSource) rawSource.setData(sitesData as never);
    if (!map.getSource(SITES_RAW_SOURCE_ID)) {
      const rawIndexStartedAt = performance.now();
      map.addSource(SITES_RAW_SOURCE_ID, {
        type: "geojson",
        data: sitesData,
        cluster: false,
      });
      publishNetworkDiagnostics({ rawSourceIndexDurationMs: Math.round(performance.now() - rawIndexStartedAt) });

      const isRawActive = sitesVisibleRef.current && !clusteringEnabledRef.current;

      // Raw unclustered site dots
      map.addLayer(
        {
          id: RAW_POINTS_LAYER_ID,
          type: "circle",
          source: SITES_RAW_SOURCE_ID,
          layout: {
            visibility: isRawActive ? "visible" : "none",
          },
          paint: {
            "circle-color": "#000000",
            "circle-radius": [
              "interpolate",
              ["linear"],
              ["zoom"],
              4,
              2.5,
              8,
              4.0,
              12,
              6.0,
            ],
            "circle-stroke-width": 1.0,
            "circle-stroke-color": "#ffffff",
            "circle-opacity": 0.95,
          },
        },
        beforePoints
      );
      map.addLayer({
        id: RAW_SELECTED_POINT_LAYER_ID, type: "circle", source: SITES_RAW_SOURCE_ID,
        filter: ["==", ["get", "site_id"], selectedSiteIdRef.current ?? "__none__"],
        layout: { visibility: isRawActive && selectedSiteIdRef.current ? "visible" : "none" },
        paint: {
          "circle-color": "#FF7900",
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 6, 8, 8, 12, 10],
          "circle-stroke-width": 2.5,
          "circle-stroke-color": "#ffffff",
          "circle-opacity": 0.98,
        },
      }, beforePoints);

      // Selected site highlight ring for raw unclustered layer
      map.addLayer(
        {
          id: RAW_SELECTED_RING_LAYER_ID,
          type: "circle",
          source: SITES_RAW_SOURCE_ID,
          filter: ["==", ["get", "site_id"], selectedSiteIdRef.current ?? "__none__"],
          layout: {
            visibility:
              isRawActive && selectedSiteIdRef.current ? "visible" : "none",
          },
          paint: {
            "circle-color": "transparent",
            "circle-radius": [
              "interpolate",
              ["linear"],
              ["zoom"],
              4,
              8,
              8,
              12,
              12,
              16,
            ],
            "circle-stroke-width": 2.5,
            "circle-stroke-color": "#FF7900",
            "circle-stroke-opacity": 0.9,
          },
        },
        beforePoints
      );

      // Site labels for raw layer - only visible at detail zoom (z14+), never at national overview
      map.addLayer(
        {
          id: RAW_LABELS_LAYER_ID,
          type: "symbol",
          source: SITES_RAW_SOURCE_ID,
          minzoom: 14,
          layout: {
            visibility: isRawActive ? "visible" : "none",
            "text-field": ["get", "site_id"],
            "text-font": ["Noto Sans Regular"],
            "text-size": 11,
            "text-offset": [0, 1.4],
            "text-anchor": "top",
            "text-optional": true,
          },
          paint: {
            "text-color": "#000000",
            "text-halo-color": "#ffffff",
            "text-halo-width": 2,
          },
        },
        beforePoints
      );
    }

    // Handlers
    const onClusterClick = (e: MapMouseEvent & { features?: GeoJSON.Feature[] }) => {
      const features = map.queryRenderedFeatures(e.point, {
        layers: [CLUSTERS_LAYER_ID],
      });
      if (!features.length) return;
      const clusterId = features[0].properties?.cluster_id;
      const source = map.getSource(SITES_SOURCE_ID) as GeoJSONSource | undefined;
      if (clusterId !== undefined && source?.getClusterExpansionZoom) {
        void source
          .getClusterExpansionZoom(clusterId)
          .then((zoom) => {
            const geom = features[0].geometry as GeoJSON.Point;
            map.easeTo({
              center: geom.coordinates as [number, number],
              zoom: Math.max(zoom, 10.2),
              duration: 500,
            });
          })
          .catch((err) => {
            console.warn("Failed to get cluster expansion zoom", err);
          });
      }
    };

    const handleSiteClick = (siteId: string) => {
      const clickSequence = ++contextGenerationRef.current;
      const clickStartMark = responsivenessMark(`network-site-click-${clickSequence}-begin`);
      markResponsiveness(clickStartMark);
      const localSite = siteIndex.get(siteId);
      selectedSiteIdRef.current = siteId;
      onSelectSiteRef.current(siteId);
      if (localSite) {
        onInspectLocalSiteRef.current(localSite);
        const firstVisualDuration = markAndMeasureResponsiveness(
          "network_site_click_first_visual_ms",
          clickStartMark,
          responsivenessMark(`network-site-click-${clickSequence}-first-visual`),
        );
        publishNetworkDiagnostics({ lastSiteClickFirstVisualMs: firstVisualDuration });
      }

      const cached = contextCacheRef.current.get(siteId);
      if (cached) {
        // LRU promotion keeps repeated inspection local and bounded. The
        // frozen Stage 5 context is immutable, so no revalidation is needed.
        onInspectSiteRef.current(cached.context);
        const contextDuration = markAndMeasureResponsiveness(
          "network_site_click_context_complete_ms",
          clickStartMark,
          responsivenessMark(`network-site-click-${clickSequence}-context-complete`),
        );
        publishNetworkDiagnostics({ lastSiteContextCacheHit: true, lastSiteClickContextCompleteMs: contextDuration, contextCacheSize: contextCacheRef.current.size });
        if (isNetworkContextCacheFresh(cached.cachedAt, performance.now())) return;
      }

      contextRequestRef.current?.abort();
      const controller = new AbortController();
      contextRequestRef.current = controller;
      const resolvedMonth = sitesData?.snapshot_month;
      const monthQuery = resolvedMonth ? `?month=${encodeURIComponent(resolvedMonth.slice(0, 7))}` : "";
      void fetch(`${apiUrlRef.current}/v1/network/sites/${siteId}/context${monthQuery}`, { signal: controller.signal })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((ctx: NetworkSiteContext) => {
          if (!isCurrentNetworkContextResponse({
            aborted: controller.signal.aborted,
            selectedSiteId: selectedSiteIdRef.current,
            requestedSiteId: siteId,
            currentGeneration: contextGenerationRef.current,
            requestGeneration: clickSequence,
          })) return;
          contextCacheRef.current.set(siteId, { context: ctx, cachedAt: performance.now() });
          onInspectSiteRef.current(ctx);
          const contextDuration = markAndMeasureResponsiveness(
            "network_site_click_context_complete_ms",
            clickStartMark,
            responsivenessMark(`network-site-click-${clickSequence}-context-complete`),
          );
          publishNetworkDiagnostics({ lastSiteContextCacheHit: false, lastSiteClickContextCompleteMs: contextDuration, contextCacheSize: contextCacheRef.current.size });
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          console.warn("Failed to fetch site context", err);
        });
    };

    const onPointClick = (e: MapMouseEvent & { features?: GeoJSON.Feature[] }) => {
      const features = map.queryRenderedFeatures(e.point, {
        layers: [POINTS_LAYER_ID],
      });
      if (!features.length) return;
      const siteId = features[0].properties?.site_id as string | undefined;
      if (!siteId) return;
      handleSiteClick(siteId);
    };

    const onRawPointClick = (e: MapMouseEvent & { features?: GeoJSON.Feature[] }) => {
      const features = map.queryRenderedFeatures(e.point, {
        layers: [RAW_POINTS_LAYER_ID],
      });
      if (!features.length) return;
      const siteId = features[0].properties?.site_id as string | undefined;
      if (!siteId) return;
      handleSiteClick(siteId);
    };

    const onMouseEnter = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const onMouseLeave = () => {
      map.getCanvas().style.cursor = "";
    };

    map.on("click", CLUSTERS_LAYER_ID, onClusterClick);
    map.on("click", POINTS_LAYER_ID, onPointClick);
    map.on("click", RAW_POINTS_LAYER_ID, onRawPointClick);
    map.on("mouseenter", CLUSTERS_LAYER_ID, onMouseEnter);
    map.on("mouseleave", CLUSTERS_LAYER_ID, onMouseLeave);
    map.on("mouseenter", POINTS_LAYER_ID, onMouseEnter);
    map.on("mouseleave", POINTS_LAYER_ID, onMouseLeave);
    map.on("mouseenter", RAW_POINTS_LAYER_ID, onMouseEnter);
    map.on("mouseleave", RAW_POINTS_LAYER_ID, onMouseLeave);

    const markReady = () => {
      const clusteredLoaded = Boolean(map.getSource(SITES_SOURCE_ID)) && map.isSourceLoaded(SITES_SOURCE_ID);
      const rawLoaded = Boolean(map.getSource(SITES_RAW_SOURCE_ID)) && map.isSourceLoaded(SITES_RAW_SOURCE_ID);
      const coverageRequired = Boolean(sitesData.coverage_artifact_id) && coverageVisibleRef.current && coverageModeRef.current === "network";
      const coverageLoaded = !coverageRequired || (
        Boolean(map.getSource(COVERAGE_SOURCE_ID)) && map.isSourceLoaded(COVERAGE_SOURCE_ID)
      );
      setReadiness((current) => ({
        ...current,
        clusterSource: clusteredLoaded
          ? { status: "READY", detail: "Source GeoJSON clusterisée chargée" }
          : current.clusterSource,
        rawSource: rawLoaded
          ? { status: "READY", detail: "Source GeoJSON détaillée chargée" }
          : current.rawSource,
        initialCoverage: coverageLoaded
          ? { status: "READY", detail: coverageRequired ? "Tuiles visibles chargées" : "Couverture initiale non requise" }
          : current.initialCoverage,
      }));
      if (clusteredLoaded && rawLoaded && coverageLoaded) {
        publishNetworkDiagnostics({
          sourceInstallationDurationMs: sourceInstallStartedAtRef.current === null
            ? null
            : Math.round(performance.now() - sourceInstallStartedAtRef.current),
          sourceFeatureCount: sitesData.features.length,
          clusterSourceInstalled: true,
          rawSourceInstalled: true,
          coverageSourceInstalled: Boolean(map.getSource(COVERAGE_SOURCE_ID)),
        });
      }
    };
    map.on("sourcedata", markReady);
    map.on("idle", markReady);
    markReady();
    const readinessTimeout = window.setTimeout(() => {
      setReadiness((current) => {
        const next = { ...current };
        if (next.clusterSource.status !== "READY") next.clusterSource = { status: "FAILED_BLOCKING", detail: "Source clusterisée non chargée dans le délai imparti" };
        if (next.rawSource.status !== "READY") next.rawSource = { status: "FAILED_BLOCKING", detail: "Source détaillée non chargée dans le délai imparti" };
        if (sitesData.coverage_artifact_id && coverageVisibleRef.current && coverageModeRef.current === "network" && next.initialCoverage.status !== "READY") next.initialCoverage = { status: "FAILED_BLOCKING", detail: "Tuiles de couverture initiales non chargées dans le délai imparti" };
        return next;
      });
    }, 12_000);

    return () => {
      map.off("sourcedata", markReady);
      map.off("idle", markReady);
      window.clearTimeout(readinessTimeout);
      map.off("click", CLUSTERS_LAYER_ID, onClusterClick);
      map.off("click", POINTS_LAYER_ID, onPointClick);
      map.off("click", RAW_POINTS_LAYER_ID, onRawPointClick);
      map.off("mouseenter", CLUSTERS_LAYER_ID, onMouseEnter);
      map.off("mouseleave", CLUSTERS_LAYER_ID, onMouseLeave);
      map.off("mouseenter", POINTS_LAYER_ID, onMouseEnter);
      map.off("mouseleave", POINTS_LAYER_ID, onMouseLeave);
      map.off("mouseenter", RAW_POINTS_LAYER_ID, onMouseEnter);
      map.off("mouseleave", RAW_POINTS_LAYER_ID, onMouseLeave);
    };
  }, [mapRef, mapReady, sitesData, rasterUrl, siteIndex]);

  useEffect(() => () => {
    contextRequestRef.current?.abort();
    contextGenerationRef.current += 1;
    contextCacheRef.current.clear();
  }, []);

  // Keep the initial-coverage task truthful when a persisted workspace changes
  // the default representation after source installation.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !sitesData) return;
    const required = coverageVisible && coverageMode === "network";
    if (!required) {
      setReadiness((current) => ({
        ...current,
        initialCoverage: { status: "READY", detail: "Couverture initiale non requise dans cette vue" },
      }));
      return;
    }
    if (!sitesData.coverage_artifact_id) {
      // An operator inventory has no simulated coverage: there is nothing to wait for.
      setReadiness((current) => ({ ...current, initialCoverage: { status: "READY", detail: "Aucune couverture RF autorisée publiée" } }));
      return;
    }
    const check = () => {
      const ready = Boolean(map.getSource(COVERAGE_SOURCE_ID)) && map.isSourceLoaded(COVERAGE_SOURCE_ID);
      if (ready) setReadiness((current) => ({ ...current, initialCoverage: { status: "READY", detail: "Tuiles visibles chargées" } }));
    };
    setReadiness((current) => ({ ...current, initialCoverage: { status: "LOADING", detail: "Chargement des tuiles de couverture visibles" } }));
    map.on("sourcedata", check);
    map.on("idle", check);
    check();
    return () => {
      map.off("sourcedata", check);
      map.off("idle", check);
    };
  }, [coverageMode, coverageVisible, mapReady, mapRef, sitesData]);

  // 4. Sync coverage visibility & opacity
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (!map.getLayer(COVERAGE_LAYER_ID)) return;

    const isRasterActive = coverageVisible && coverageMode === "network";
    map.setPaintProperty(
      COVERAGE_LAYER_ID,
      "raster-opacity",
      isRasterActive ? coverageOpacity : 0
    );
  }, [mapRef, mapReady, coverageVisible, coverageOpacity, coverageMode]);

  // 5. Sync sites layers visibility, clustering toggle & selection highlight
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const showClustered = sitesVisible && clusteringEnabled;
    const showRaw = sitesVisible && !clusteringEnabled;

    const clusteredVis = showClustered ? "visible" : "none";
    for (const lid of [
      CLUSTERS_LAYER_ID,
      CLUSTER_COUNT_LAYER_ID,
      SINGLETON_LAYER_ID,
      SINGLETON_COUNT_LAYER_ID,
      POINTS_LAYER_ID,
      SELECTED_POINT_LAYER_ID,
      LABELS_LAYER_ID,
    ]) {
      if (map.getLayer(lid)) {
        map.setLayoutProperty(lid, "visibility", clusteredVis);
      }
    }

    const rawVis = showRaw ? "visible" : "none";
    for (const lid of [RAW_POINTS_LAYER_ID, RAW_SELECTED_POINT_LAYER_ID, RAW_LABELS_LAYER_ID]) {
      if (map.getLayer(lid)) {
        map.setLayoutProperty(lid, "visibility", rawVis);
      }
    }

    if (map.getLayer(SELECTED_RING_LAYER_ID)) {
      map.setLayoutProperty(
        SELECTED_RING_LAYER_ID,
        "visibility",
        showClustered && selectedSiteId ? "visible" : "none"
      );
      map.setFilter(SELECTED_RING_LAYER_ID, [
        "all",
        ["!", ["has", "point_count"]],
        ["==", ["get", "site_id"], selectedSiteId ?? "__none__"],
      ]);
    }

    if (map.getLayer(SELECTED_POINT_LAYER_ID)) {
      map.setLayoutProperty(SELECTED_POINT_LAYER_ID, "visibility", showClustered && selectedSiteId ? "visible" : "none");
      map.setFilter(SELECTED_POINT_LAYER_ID, [
        "all",
        ["!", ["has", "point_count"]],
        ["==", ["get", "site_id"], selectedSiteId ?? "__none__"],
      ]);
    }

    if (map.getLayer(RAW_SELECTED_RING_LAYER_ID)) {
      map.setLayoutProperty(
        RAW_SELECTED_RING_LAYER_ID,
        "visibility",
        showRaw && selectedSiteId ? "visible" : "none"
      );
      map.setFilter(RAW_SELECTED_RING_LAYER_ID, [
        "==",
        ["get", "site_id"],
        selectedSiteId ?? "__none__",
      ]);
    }

    if (map.getLayer(RAW_SELECTED_POINT_LAYER_ID)) {
      map.setLayoutProperty(RAW_SELECTED_POINT_LAYER_ID, "visibility", showRaw && selectedSiteId ? "visible" : "none");
      map.setFilter(RAW_SELECTED_POINT_LAYER_ID, ["==", ["get", "site_id"], selectedSiteId ?? "__none__"]);
    }

  }, [mapRef, mapReady, sitesVisible, clusteringEnabled, selectedSiteId]);

  // Thematic styling is intentionally limited to physical-site inventory
  // attributes. Radio-performance rendering is deferred to a future workspace.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const colorExpression = networkFilters.theme === "technology"
      ? ["match", ["get", "technology_group"], "5G", "#5b2f98", "4G", "#007abd", "3G", "#3ba06e", "2G", "#a38200", "#666666"]
      : networkFilters.theme === "status"
        ? ["match", ["get", "normalized_status"], "operational", "#228722", "under_construction", "#ffcc00", "planned", "#4170d8", "#666666"]
        : networkFilters.theme === "transmission_type"
          ? buildCategoricalColorExpression(themeSites, ["get", "transmission_type"], (site) => site.properties.transmission_type)
          : networkFilters.theme === "vendor"
            ? buildCategoricalColorExpression(themeSites, ["get", "fabricant_ran", ["get", "infrastructure_attributes"]], (site) => site.properties.infrastructure_attributes?.fabricant_ran)
            : networkFilters.theme === "transmission_capacity"
              ? buildObservedCapacityColorExpression(themeSites)
              : networkFilters.theme === "completeness"
                ? ["interpolate", ["linear"], ["coalesce", ["get", "completeness_pct"], 0], 0, "#cd3c14", 50, "#ffcc00", 80, "#50be87", 100, "#228722"]
                : networkFilters.theme === "band"
                  ? ["case", [">", ["coalesce", ["get", networkFilters.themeBand, ["get", "band_counts"]], 0], 0], "#f16e00", "#cccccc"]
                  : "#666666";
    for (const layerId of [SINGLETON_LAYER_ID, POINTS_LAYER_ID, RAW_POINTS_LAYER_ID]) {
      if (map.getLayer(layerId)) map.setPaintProperty(layerId, "circle-color", colorExpression as never);
    }
  }, [mapRef, mapReady, networkFilters.theme, networkFilters.themeBand, themeSites]);

  return { sitesData, selectedSite, readiness, networkUnavailable };
}
