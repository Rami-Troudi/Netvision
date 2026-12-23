import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { Map, MapMouseEvent } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-csp-worker.js?url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./styles.css";

import { getRuntimeConfig, isSelfHostedBasemap } from "./config";
import { isOverlayUnavailable } from "./overlay/availability";
import type { AdminLevel, AdminUnit } from "./types/admin";
import { normalizePopulationDotUnit, type PopulationDotUnit } from "./types/overlay";
import { TUNISIA_BOUNDS, adminLayers, adminLevels } from "./types/admin";
import type { InspectedFeature, GpuFilterState, LoadState, MapMode, OverlayState, RenderingQualityProfile } from "./types/overlay";
import type { TerritorialMetric } from "./types/territory";

import { STAGE4_OVERLAYS, isOverlayAvailable, applyOverlayOpacity, applyOverlayVisibility } from "./overlay/registry";
import { useDeckOverlay, type UseDeckOverlayOptions } from "./overlay/useDeckOverlay";
import { useNetworkOverlay } from "./overlay/useNetworkOverlay";
import { useForecastOverlay, type ForecastSiteSummary } from "./overlay/useForecastOverlay";
import { useEvidenceMetadata } from "./hooks/useEvidenceMetadata";
import { useLayoutCollisionDiagnostics } from "./hooks/useLayoutCollisionDiagnostics";
import { useRasterPointInspection } from "./hooks/useRasterPointInspection";
import { useInsEvidence } from "./hooks/useInsEvidence";
import { useInsChoropleth } from "./hooks/useInsChoropleth";
import { useAdminFocus } from "./hooks/useAdminFocus";
import { useStartupReadiness } from "./hooks/useStartupReadiness";
import { useRenderingPerformance } from "./hooks/useRenderingPerformance";
import { useNetworkInteractionTiming } from "./hooks/useNetworkInteractionTiming";
import { useGlobalShortcuts, type TransientPanel } from "./hooks/useGlobalShortcuts";
import { useSavedViews } from "./hooks/useSavedViews";
import { showSatelliteLayer, verifySatellitePreflight } from "./map/satellite";
import { installBaseLayers } from "./map/baseLayers";
import { registerFeatureInteractions } from "./map/featureInteractions";
import { collectSelectionResults } from "./map/workspaceSelection";
import { deriveEffectiveOverlayStates } from "./overlay/effectiveStates";
import { MASK_UNAVAILABLE_MESSAGE, registerSourceLifecycle } from "./map/sourceLifecycle";
import { applyMapFilters } from "./map/applyMapFilters";
import type { CoverageMode, NetworkFilterState, NetworkSiteFeature } from "./types/network";
import { DEFAULT_NETWORK_FILTERS } from "./overlay/networkFilters";

import { VisualizationModeControl } from "./components/BasemapControl";
import { AdminSearch } from "./components/AdminSearch";
import { LayerExplorer } from "./components/LayerExplorer";
import { Inspector } from "./components/Inspector";
import { TerritorySheet } from "./components/TerritorySheet";
import { LegendPanel } from "./components/LegendPanel";
import {
  installRoadLayers,
  setRoadVisibility,
  renderedRoadLineLayers,
  applyRoadSelectionStyles,
} from "./map/roads";
import {
  type ViewMode2D3D,
  enableTerrain,
  disableTerrain,
  transitionTo3D,
  transitionTo2D,
  installBuildingLayers,
  syncBuildingLayersForMode,
} from "./map/threeD";
import { ViewModeSwitch } from "./components/ViewModeSwitch";
import { StartupLoader } from "./components/StartupLoader";
import { CommandPalette } from "./components/CommandPalette";
import { MapTooltipController } from "./components/MapTooltip";
import { adminLevelFr } from "./i18n";
import { SpatialToolRail, type InteractionMode, type WorkspaceGeometry } from "./components/SpatialToolRail";
import { SelectionResultsDrawer, type MapSelectionResult } from "./components/SelectionResultsDrawer";
import { MapContextMenu } from "./components/MapContextMenu";
import { AoiAnalysisDrawer } from "./components/AoiAnalysisDrawer";
import { installPerformanceTelemetry, recordMapInteraction, recordTelemetry } from "./telemetry";
import { ADMIN_SELECTION_OVERLAYS, resolveActiveAdminSelectionLevel, TERRITORIAL_CAMERA_POLICY } from "./territorialSelection";
import { clearSatellitePreflight } from "./satellitePreflight";
import { markAndMeasureResponsiveness } from "./responsiveness";

const DiagnosticsDrawer = lazy(() => import("./components/DiagnosticsDrawer").then((module) => ({ default: module.DiagnosticsDrawer })));
const LivePerformanceHud = lazy(() => import("./components/LivePerformanceHud").then((module) => ({ default: module.LivePerformanceHud })));
import { inspectableRaster } from "./map/rasterInspection";
import { DEFAULT_MAP_FILTERS, clearActiveFilters, disableAllFilters, resetFilterConfiguration, type MapFilterDescriptor } from "./workspace/filters";
import {
  DEFAULT_CAMERA,
  DEFAULT_GPU_FILTERS,
  MapNavigationHistory,
  decodeMapLink,
  type MapCameraState,
  type SavedMapView,
  type SavedMapViewSnapshot,
} from "./workspace/persistence";
import { MapOverflowMenu } from "./components/MapOverflowMenu";
import { captureMapPng, downloadBlob, exportFilename, hasConfidentialOrangeSites } from "./workspace/mapExport";
import { localSiteInspection, siteContextInspection } from "./map/featureInspection";
import { STARTUP_BASEMAP_STYLE, basemapProviderLabel, basemapSourceId, loadBasemapStyle, satelliteProvider } from "./map/basemap";
import { extractTunisiaRings, isInsideTunisia, type MaskFeatureCollection, type Position } from "./map/tunisiaGeometry";
import { insIndicatorZoom } from "./map/insStyle";
import { RASTER_STACK_CONFIG, addRasterOverlay, resolveRasterTileRequest, rasterSourceId } from "./map/rasterLayers";
import { ANALYTICAL_OVERLAY_IDS, readPreferences, writePreferences } from "./workspace/preferences";
import { deriveAdminState, probeAdminSource } from "./map/adminLayers";
import type { ExplorerTab } from "./components/LayerExplorer";
import { RadioPanel } from "./radio/RadioPanel";
import { RadioCellPanel } from "./radio/RadioCellPanel";
import { RadioAnalyticsModal } from "./radio/RadioAnalyticsModal";
import { useRadioWorkspace } from "./radio/useRadioWorkspace";
import { useV3Recommendations } from "./radio/useV3Recommendations";
import { useV3MapLayers } from "./radio/useV3MapLayers";
import { V3RecommendationsCard } from "./radio/V3RecommendationsCard";
import { V3CellPanel } from "./radio/V3CellPanel";
import { useRadioMapLayers, type RadioMapMode } from "./radio/useRadioMapLayers";
import type { CellState } from "./radio/radioModel";
import { ThemeToggle } from "./components/ThemeToggle";
import { currentTheme } from "./theme";
import { useAppTheme } from "./useAppTheme";
import { applyOrangeMapPalette } from "./map/orangeMapPalette";












function forecastDeepLinkSite(): string | null {
  try {
    return new URLSearchParams(window.location.search).get("site") || null;
  } catch {
    return null;
  }
}

export function PlanMap() {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Map | null>(null);
  // Render-safe mirror of mapRef for child components that need the instance.
  const [mapInstance, setMapInstance] = useState<Map | null>(null);
  const preferences = useMemo(() => readPreferences(), []);
  const restoredPreferences = useRef(false);
  const diagnosticsEnabled = useMemo(
    () => new URLSearchParams(window.location.search).get("diagnostics") === "1",
    [],
  );

  // Map & context state
  const [engineState, setEngineState] = useState<LoadState>("pending");
  const [mapState, setMapState] = useState<LoadState>("pending");
  const [deckReady, setDeckReady] = useState(false);
  const [deckFirstRenderReady, setDeckFirstRenderReady] = useState(false);
  const [initialBasemapViewportReady, setInitialBasemapViewportReady] = useState(false);
  const [contextState, setContextState] = useState<LoadState>("pending");
  const [satelliteState, setSatelliteState] = useState<LoadState>("idle");
  const [satelliteAvailable, setSatelliteAvailable] = useState(true);
  const [maskState, setMaskState] = useState<LoadState>("loading");
  const [mapMode, setMapMode] = useState<MapMode>(preferences.mapMode ?? "plan");
  const mapModeRef = useRef<MapMode>(preferences.mapMode ?? "plan");
  const [compareMode, setCompareMode] = useState(preferences.compareMode ?? false);
  const [currentZoom, setCurrentZoom] = useState<number>(6.0);
  const [message, setMessageState] = useState("Chargement de la plateforme géospatiale nationale");
  const messageTimerRef = useRef<number | null>(null);
  const setMessage = useCallback((next: string) => {
    if (messageTimerRef.current !== null) window.clearTimeout(messageTimerRef.current);
    setMessageState(next);
    if (next) {
      messageTimerRef.current = window.setTimeout(() => setMessageState(""), 6_000);
    }
  }, []);
  const [activeTransientPanel, setActiveTransientPanel] = useState<TransientPanel>("none");

  // Admin layer states
  const [adminStates, setAdminStates] = useState<Record<AdminLevel, LoadState>>({
    governorate: "pending",
    delegation: "pending",
    imada: "pending",
  });
  const adminState = deriveAdminState(adminStates);
  const adminStatesRef = useRef(adminStates);

  useEffect(() => {
    adminStatesRef.current = adminStates;
  }, [adminStates]);

  // Overlay states (visibility, opacity, loadState) initialized to truthful idle/pending state
  const [overlayStates, setOverlayStates] = useState<Record<string, OverlayState>>(() => {
    const initial: Record<string, OverlayState> = {};
    for (const overlay of STAGE4_OVERLAYS) {
      const stored = preferences.overlays?.[overlay.id];
      const initialVisible = isOverlayAvailable(overlay, diagnosticsEnabled)
        && (stored?.visible ?? overlay.defaultVisible);
      // Phase 2 raster availability is owned by the live API catalog. Static
      // registry notes must never keep a newly published dataset unavailable.
      const hasRuntimeRasterAuthority = overlay.id.startsWith("ghsl-")
        || overlay.id.startsWith("esa-")
        || overlay.id.startsWith("copernicus-");
      initial[overlay.id] = {
        visible: initialVisible,
        opacity: stored?.opacity ?? overlay.defaultOpacity,
        loadState: !hasRuntimeRasterAuthority && overlay.deferredReason
          ? "unavailable"
          : initialVisible ? "pending" : "idle",
      };
    }
    return initial;
  });

  const overlayStatesRef = useRef(overlayStates);
  const rasterSourceIds = useRef<Record<string, string>>({});
  const satelliteSourceId = useRef<string | null>(null);
  const satellitePreflightOk = useRef(false);
  const tunisiaRingsRef = useRef<Position[][]>([]);

  useEffect(() => {
    overlayStatesRef.current = overlayStates;
  }, [overlayStates]);


  // INS Evidence state & client-side cache
  const config = useMemo(() => getRuntimeConfig(), []);
  const {
    insMetadataState,
    insIndicators,
    selectedIndicatorId,
    setSelectedIndicatorId,
    insValuesCache,
    setInsValuesCache,
    activeInsData,
    insRequestGenerationRef,
  } = useInsEvidence(config.apiUrl, preferences.selectedIndicatorId);
  const featureInteractionAt = useRef(0);


  // Selected inspected feature
  const [inspectedFeature, setInspectedFeature] = useState<InspectedFeature | null>(null);
  const [selectedRouteKey, setSelectedRouteKey] = useState<string | null>(null);
  const [selectedRoadId, setSelectedRoadId] = useState<string | null>(null);
  const selectedRouteKeyRef = useRef<string | null>(null);
  const selectedRoadIdRef = useRef<string | null>(null);
  useEffect(() => { selectedRouteKeyRef.current = selectedRouteKey; }, [selectedRouteKey]);
  useEffect(() => { selectedRoadIdRef.current = selectedRoadId; }, [selectedRoadId]);
  const clearInspectedFeature = useCallback(() => setInspectedFeature(null), []);
  const {
    selectedAdminUnit,
    territorialSummary,
    territoryPanelOpen,
    setTerritoryPanelOpen,
    territorySummaryLoading,
    focusAdminUnit,
    selectAdminUnit,
    clearTerritorialFocus,
    adminSelectionGenerationRef,
    adminRequestControllerRef,
  } = useAdminFocus({ apiUrl: config.apiUrl, mapRef, setMessage, onFocused: clearInspectedFeature });
  const [commandPaletteOpen, setCommandPaletteOpen] = useState<boolean>(false);
  const [explorerCollapsed, setExplorerCollapsed] = useState(false);
  const [interactionMode, setInteractionMode] = useState<InteractionMode>("navigate");
  const [mapFilters, setMapFilters] = useState<MapFilterDescriptor[]>(() => disableAllFilters(DEFAULT_MAP_FILTERS.map((filter) => ({ ...filter }))));
  const [taskMode, setTaskMode] = useState<"visualiser" | "inspecter">("visualiser");
  const [presentationMode, setPresentationMode] = useState(false);
  const [selectionResults, setSelectionResults] = useState<MapSelectionResult[]>([]);
  const [selectionDrawerOpen, setSelectionDrawerOpen] = useState(false);
  const [workspaceGeometries, setWorkspaceGeometries] = useState<WorkspaceGeometry[]>([]);
  const [redoGeometries, setRedoGeometries] = useState<WorkspaceGeometry[]>([]);
  const [activeAoi, setActiveAoi] = useState<WorkspaceGeometry | null>(null);
  const interactionModeRef = useRef<InteractionMode>("navigate");
  const navigationHistory = useRef(new MapNavigationHistory());
  const applyingHistory = useRef(false);
  const deepLinkApplied = useRef(false);

  useEffect(() => { interactionModeRef.current = interactionMode; }, [interactionMode]);


  useEffect(() => { mapModeRef.current = mapMode; }, [mapMode]);
  const appTheme = useAppTheme();
  // Orange Design System map colours follow the basemap (Plan, Satellite) or,
  // on the plain Territoire view, the app theme.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    applyOrangeMapPalette(map, mapMode, appTheme);
    const reapply = () => applyOrangeMapPalette(map, mapModeRef.current, appTheme);
    map.once("idle", reapply);
    return () => { map.off("idle", reapply); };
  }, [mapMode, appTheme, mapState]);

  // Radio workspace (NetVision console features): active while the Radio tab is open.
  // Probe the satellite proxy once: a 503 means no imagery provider is
  // configured on this server, so the Satellite option is hidden.
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${config.satelliteUrl}/6/25/33`, { method: "HEAD", signal: controller.signal })
      .then((response) => { if (response.status === 503 || response.status === 404) setSatelliteAvailable(false); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [config.satelliteUrl]);

  const [explorerTab, setExplorerTab] = useState<ExplorerTab>("layers");
  const radioActive = explorerTab === "radio";
  const radio = useRadioWorkspace(config.apiUrl, radioActive);
  const [radioMapMode, setRadioMapMode] = useState<RadioMapMode>("sectors");
  const [radioStateFilter, setRadioStateFilter] = useState<Set<CellState>>(
    () => new Set<CellState>(["congested", "high_load", "watch", "healthy", "no_data"]),
  );
  const [radioSelectedCellId, setRadioSelectedCellId] = useState<string | null>(null);
  const [radioAnalyticsOpen, setRadioAnalyticsOpen] = useState(false);
  const [v3SelectedKey, setV3SelectedKey] = useState<string | null>(null);
  const v3 = useV3Recommendations(config.apiUrl, radioActive, v3SelectedKey);
  const radioVisibleCells = useMemo(
    () => radio.cells.filter((cell) => radioStateFilter.has(cell.state)),
    [radio.cells, radioStateFilter],
  );
  const radioSelectedCell = useMemo(
    () => radio.cells.find((cell) => cell.id === radioSelectedCellId) ?? null,
    [radio.cells, radioSelectedCellId],
  );

  const {
    infrastructure,
    buildings,
    buildingsRef,
    roads,
    populationDots,
    rasterEvidenceState,
    rasterEvidenceList,
  } = useEvidenceMetadata(config.apiUrl);
  const [populationDotUnit, setPopulationDotUnit] = useState<PopulationDotUnit>(1_000);
  const [renderingProfile, setRenderingProfile] = useState<RenderingQualityProfile>("balanced");
  const [relief3d, setRelief3d] = useState(false);
  const [viewMode3D, setViewMode3D] = useState<ViewMode2D3D>(() => {
    if (typeof window === "undefined") return "2d";
    const initialLink = decodeMapLink(window.location.search);
    return initialLink?.viewMode3D === "3d" || (initialLink?.camera.pitch ?? 0) > 15 ? "3d" : "2d";
  });
  const viewMode3DRef = useRef<ViewMode2D3D>("2d");
  useEffect(() => { viewMode3DRef.current = viewMode3D; }, [viewMode3D]);

  const handleViewModeChange = useCallback((nextMode: ViewMode2D3D, instant = false) => {
    setViewMode3D(nextMode);
    setRelief3d(nextMode === "3d");
    const map = mapRef.current;
    if (!map) return;

    if (nextMode === "3d") {
      enableTerrain(map, config.rasterUrl, 1.0);
      transitionTo3D(map, { pitch: 50, duration: instant ? 0 : 800 });
      if (buildingsRef.current?.status === "available") {
        installBuildingLayers(map, config.martinUrl);
        syncBuildingLayersForMode(
          map,
          true,
          Boolean(overlayStates["overture-buildings"]?.visible),
          overlayStates["overture-buildings"]?.opacity
        );
      }
      setMessage("Exploration territoriale 3D activée");
    } else {
      disableTerrain(map);
      transitionTo2D(map, { duration: instant ? 0 : 600 });
      syncBuildingLayersForMode(
        map,
        false,
        Boolean(overlayStates["overture-buildings"]?.visible),
        overlayStates["overture-buildings"]?.opacity
      );
      setMessage("Vue plane 2D orthogonale restaurée");
    }
  }, [buildingsRef, config.rasterUrl, config.martinUrl, overlayStates, setMessage]);

  const [networkSitesVisible, setNetworkSitesVisible] = useState(true);
  // Deep link: ?site=<id> opens the forecast overlay with that site selected.
  const [forecastVisible, setForecastVisible] = useState(() => forecastDeepLinkSite() !== null);
  const [selectedForecastSiteId, setSelectedForecastSiteId] = useState<string | null>(forecastDeepLinkSite);
  const [networkCoverageVisible, setNetworkCoverageVisible] = useState(true);
  const [coverageMode, setCoverageMode] = useState<CoverageMode>("network");
  const [coverageOpacity, setCoverageOpacity] = useState(0.65);
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  const [networkClusteringEnabled, setNetworkClusteringEnabled] = useState(true);
  const [networkFilters, setNetworkFilters] = useState<NetworkFilterState>({ ...DEFAULT_NETWORK_FILTERS });
  const [selectedSnapshotMonth, setSelectedSnapshotMonth] = useState<string | null>(null);

  const [gpuFilters, setGpuFilters] = useState<GpuFilterState>(DEFAULT_GPU_FILTERS);
  const [mapCamera, setMapCamera] = useState<MapCameraState>(DEFAULT_CAMERA);
  const restoringViewRef = useRef(false);


  // Pure snapshot of the stable configuration for a given camera. Render-time
  // consumers pass the committed camera state; handlers use the live camera.
  const captureViewSnapshot = useCallback((camera: MapCameraState): SavedMapViewSnapshot => {
    return {
      camera,
      basemap: mapMode === "satellite" ? "satellite" : "plan",
      mapMode,
      viewMode3D,
      selectedIndicatorId,
      compareMode,
      taskMode,
      selectedTerritoryCode: selectedAdminUnit?.code,
      filters: mapFilters.map(({ id, enabled, configuredValue }) => ({ id, enabled, configuredValue })),
      visibleLayers: Object.entries(overlayStates).filter(([, state]) => state.visible).map(([id]) => id),
      opacities: Object.fromEntries(Object.entries(overlayStates).map(([id, state]) => [id, state.opacity])),
      enabledFilterIds: mapFilters.filter((filter) => filter.enabled).map((filter) => filter.id),
      populationDotUnit,
      networkSitesVisible,
      networkClusteringEnabled,
      networkCoverageVisible,
      coverageMode,
      coverageOpacity,
      networkFilters,
      renderingProfile,
      relief3d,
      gpuFilters,
      selectedSiteId: selectedSiteId ?? undefined,
      networkSnapshotMonth: selectedSnapshotMonth,
    };
  }, [compareMode, coverageMode, coverageOpacity, gpuFilters, mapFilters, mapMode, networkClusteringEnabled, networkCoverageVisible, networkFilters, networkSitesVisible, overlayStates, populationDotUnit, relief3d, renderingProfile, selectedAdminUnit?.code, selectedIndicatorId, selectedSiteId, selectedSnapshotMonth, taskMode, viewMode3D]);

  const captureCurrentView = useCallback((): SavedMapViewSnapshot => {
    const map = mapRef.current;
    const center = map?.getCenter();
    const camera = map && center
      ? {
        longitude: center.lng,
        latitude: center.lat,
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      }
      : mapCamera;
    return captureViewSnapshot(camera);
  }, [captureViewSnapshot, mapCamera]);

  const {
    workspace,
    updateWorkspace,
    activeViewDirty,
    handleSaveView,
    handleRenameView,
    handleToggleViewFavorite,
    handleUpdateView,
    handleDeleteView,
  } = useSavedViews({ captureCurrentView, captureViewSnapshot, mapCamera, setMessage });

  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    applyMapFilters(map, { mapFilters, overlayStates, rasterEvidenceList, rasterUrl: config.rasterUrl, activeInsData });
  }, [activeInsData, config.rasterUrl, mapFilters, mapState, overlayStates, rasterEvidenceList, roads]);

  useEffect(() => installPerformanceTelemetry(), []);

  useLayoutCollisionDiagnostics(diagnosticsEnabled);

  useEffect(() => {
    if (!restoredPreferences.current) return;
    const overlays = Object.fromEntries(
      Object.entries(overlayStates).map(([id, state]) => [id, { visible: state.visible, opacity: state.opacity }]),
    );
    writePreferences({ selectedIndicatorId, mapMode, compareMode, overlays });
  }, [compareMode, mapMode, overlayStates, selectedIndicatorId]);

  useRasterPointInspection({
    mapRef,
    mapState,
    rasterUrl: config.rasterUrl,
    rasterEvidenceList,
    interactionModeRef,
    overlayStatesRef,
    onInspect: setInspectedFeature,
    setMessage,
  });




  const insOverlayVisible = overlayStates["ins-rgph2024"]?.visible ?? false;
  const insOverlayOpacity = overlayStates["ins-rgph2024"]?.opacity ?? 0.8;
  const hasActiveAnalyticalOverlay = Object.entries(overlayStates).some(
    ([id, state]) => ANALYTICAL_OVERLAY_IDS.has(id) && state.visible,
  );

  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    const factor = hasActiveAnalyticalOverlay ? 0.78 : 1;
    for (const overlayId of ["admin-governorates", "admin-delegations", "admin-imadas"]) {
      const definition = STAGE4_OVERLAYS.find((overlay) => overlay.id === overlayId);
      if (!definition) continue;
      for (const binding of definition.bindings ?? []) {
        if (!binding.opacityProperty || !map.getLayer(binding.layerId)) continue;
        map.setPaintProperty(binding.layerId, binding.opacityProperty, (binding.baseOpacity ?? 1) * factor);
      }
    }
  }, [hasActiveAnalyticalOverlay, mapState]);

  useInsChoropleth({
    mapRef,
    mapState,
    maskState,
    currentZoom,
    apiUrl: config.apiUrl,
    selectedIndicatorId,
    insValuesCache,
    setInsValuesCache,
    activeInsData,
    insOverlayVisible,
    insOverlayOpacity,
    insRequestGenerationRef,
    overlayStatesRef,
    setOverlayStates,
  });







  const resolveRuntimeAdminSelection = useCallback((map: Map | null, zoom: number): AdminLevel | null => {
    const states = Object.fromEntries(ADMIN_SELECTION_OVERLAYS.map((candidate) => {
      const fill = map?.getLayer(candidate.fillLayerId);
      const line = map?.getLayer(candidate.lineLayerId);
      const layerVisible = Boolean(fill && line)
        && map?.getLayoutProperty(candidate.fillLayerId, "visibility") !== "none"
        && map?.getLayoutProperty(candidate.lineLayerId, "visibility") !== "none";
      return [candidate.id, {
        overlay: overlayStatesRef.current[candidate.id] ?? { visible: false, opacity: 1, loadState: "idle" as LoadState },
        adminLoadState: adminStatesRef.current[candidate.level],
        layerVisible,
      }];
    }));
    return resolveActiveAdminSelectionLevel(states, zoom);
  }, []);

  const displayedInspectedFeature = inspectedFeature;

  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    const width = window.innerWidth;
    const rightPanelVisible = Boolean(displayedInspectedFeature) || territoryPanelOpen;
    map.setPadding(width <= 1024
      ? { top: 88, right: 12, bottom: rightPanelVisible ? 320 : 56, left: 12 }
      : {
          top: 76,
          right: rightPanelVisible ? 380 : 24,
          bottom: 40,
          left: explorerCollapsed ? 72 : 360,
        });
  }, [displayedInspectedFeature, explorerCollapsed, mapState, territoryPanelOpen]);

  const handleInspectFeature = useCallback((feature: InspectedFeature) => {
    featureInteractionAt.current = performance.now();
    setInspectedFeature(feature);
    setTerritoryPanelOpen(false);
    setMessage(`Inspection de ${feature.featureType} : ${feature.title}`);
  }, [setMessage, setTerritoryPanelOpen]);

  const handleWorkspaceGeometry = useCallback((geometry: WorkspaceGeometry) => {
    const map = mapRef.current;
    if (!map) return;
    setWorkspaceGeometries((current) => [...current, geometry]);
    setRedoGeometries([]);
    if (interactionModeRef.current === "distance") { setMessage("Mesure linéaire terminée"); return; }
    if (interactionModeRef.current === "draw") { setMessage("Annotation ajoutée à l’espace de travail"); return; }
    if (interactionModeRef.current === "area" || interactionModeRef.current === "buffer") {
      setActiveAoi(geometry); setSelectionDrawerOpen(false); setMessage("Analyse de zone lancée"); return;
    }
    const unique = collectSelectionResults(map, geometry);
    setSelectionResults([...unique.values()]);
    setActiveAoi(null);
    setSelectionDrawerOpen(true);
    setMessage(`${unique.size.toLocaleString("fr-FR")} élément(s) visible(s) dans la sélection`);
  }, [setMessage]);

  const handleDeckReady = useCallback(() => {
    setDeckReady(true);
    setOverlayStates((prev) => ({
      ...prev,
      "technical-point-fixture": {
        ...(prev["technical-point-fixture"] ?? { visible: false, opacity: 0.9 }),
        loadState: "ready",
      },
    }));
  }, []);

  const handleDeckFirstRender = useCallback(() => {
    setDeckFirstRenderReady(true);
    markAndMeasureResponsiveness("deck_first_render_ms", "smart-capex-startup-begin", "smart-capex-deck-first-render");
  }, []);

  const handleOperationalTileLoad = useCallback((tileCount: number) => {
    setOverlayStates((prev) => {
      const current = prev["operational-sites"] ?? { visible: true, opacity: 0.95 };
      if (current.loadState === "rendered" && current.error === undefined) return prev;
      return { ...prev, "operational-sites": { ...current, loadState: "rendered", error: undefined } };
    });
    recordTelemetry("deck.operational-visible", {
      tile_count: tileCount,
      feature_count: infrastructure?.feature_count ?? 0,
      profile: renderingProfile,
    });
  }, [infrastructure?.feature_count, renderingProfile]);

  const handleOperationalError = useCallback((error: string) => {
    setOverlayStates((prev) => {
      const current = prev["operational-sites"] ?? { visible: true, opacity: 0.95 };
      if (current.loadState === "failed" && current.error === error) return prev;
      return { ...prev, "operational-sites": { ...current, loadState: "failed", error } };
    });
  }, []);

  const handlePopulationState = useCallback((error?: string) => {
    setOverlayStates((prev) => {
      const current = prev["ghsl-pop-dots-2025"];
      if (!current?.visible) return prev;
      const loadState = error ? "failed" : "rendered";
      if (current.loadState === loadState && current.error === error) return prev;
      return { ...prev, "ghsl-pop-dots-2025": { ...current, loadState, error } };
    });
  }, []);

  const diagnosticsDeckVisible = diagnosticsEnabled
    && (overlayStates["technical-point-fixture"]?.visible ?? false);
  const diagnosticsDeckOpacity = overlayStates["technical-point-fixture"]?.opacity ?? 0.9;
  const operationalDeckVisible = overlayStates["operational-sites"]?.visible ?? false;
  const operationalDeckOpacity = overlayStates["operational-sites"]?.opacity ?? 0.95;
  const populationDotsVisible = overlayStates["ghsl-pop-dots-2025"]?.visible ?? false;
  const populationDotsOpacity = overlayStates["ghsl-pop-dots-2025"]?.opacity ?? 0.82;

  const { sitesData, selectedSite, readiness: networkReadiness, networkUnavailable } = useNetworkOverlay({
    mapRef,
    mapReady: mapState === "ready" || mapState === "degraded",
    apiUrl: config.apiUrl,
    rasterUrl: config.rasterUrl,
    // The Radio workspace draws its own cell layer; physical sites step aside.
    sitesVisible: networkSitesVisible && !radioActive,
    clusteringEnabled: networkClusteringEnabled,
    coverageVisible: networkCoverageVisible && !radioActive,
    coverageMode,
    coverageOpacity,
    networkFilters,
    currentZoom,
    selectedSiteId,
    snapshotMonth: selectedSnapshotMonth,
    onSelectSite: (siteId) => {
      setSelectedSiteId(siteId);
    },
    onInspectLocalSite: (site: NetworkSiteFeature) => {
      setTerritoryPanelOpen(false);
      setInspectedFeature(localSiteInspection(site, sitesData?.dataset_revision));
    },
    onInspectSite: (ctx) => {
      setTerritoryPanelOpen(false);
      setInspectedFeature(siteContextInspection(ctx));
    },
  });

  const { status: forecastStatus, count: forecastCount, retry: retryForecast } = useForecastOverlay({
    mapRef,
    mapReady: mapState === "ready" || mapState === "degraded",
    apiUrl: config.apiUrl,
    visible: forecastVisible,
    selectedSiteId: selectedForecastSiteId,
    onSelectSite: (siteId) => {
      setSelectedForecastSiteId(siteId);
    },
    onInspectForecast: (site: ForecastSiteSummary) => {
      setTerritoryPanelOpen(false);
      const worst = site.worst_tier_forecast ?? site.worst_tier_now ?? null;
      setInspectedFeature({
        id: site.site_id,
        title: `Site 5G ${site.site_id}`,
        featureType: "Site prévisionnel 5G",
        dataset: "Seuils de sévérité P0/P1 par cellule",
        source: "Smart CapEx Forecasting",
        versionDate: "horizon +5 h",
        authority: "Smart CapEx (seuils)",
        geometryStatus: "modelled",
        coordinates: [site.lon, site.lat],
        properties: {
          "Identifiant site": site.site_id,
          "Longitude": site.lon.toFixed(4) + "° E",
          "Latitude": site.lat.toFixed(4) + "° N",
          "Sévérité (pire cellule)": worst ?? "Inconnue",
          "Cellules suivies": site.cells ?? "Inconnu",
          "Données": site.placeholder ? "Position approximative" : "Position du modèle",
        },
      });
    },
  });

  const clientReadiness = useStartupReadiness({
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
    basemapLabel: basemapProviderLabel(config.basemapStyleUrl),
  });


  const deckOverlayOptions = useMemo<UseDeckOverlayOptions>(() => ({
    mapRef,
    mapReady: mapState === "ready",
    enabled: diagnosticsEnabled,
    diagnosticsVisible: diagnosticsDeckVisible,
    diagnosticsOpacity: diagnosticsDeckOpacity,
    operationalVisible: operationalDeckVisible,
    operationalOpacity: operationalDeckOpacity,
    infrastructure,
    populationDots,
    populationDotsVisible,
    populationDotsOpacity,
    populationDotUnit,
    martinUrl: config.martinUrl,
    filters: gpuFilters,
    profile: renderingProfile,
    networkFootprints: (networkCoverageVisible && coverageMode === "sites") ? {
      sites: sitesData?.features ?? [],
      visible: true,
      opacity: coverageOpacity,
      selectedSite,
      zoom: currentZoom,
    } : null,
    onInspect: handleInspectFeature,
    onReady: handleDeckReady,
    onFirstRender: handleDeckFirstRender,
    onOperationalTileLoad: handleOperationalTileLoad,
    onOperationalError: handleOperationalError,
    onPopulationLoad: handlePopulationState,
    onPopulationError: handlePopulationState,
  }), [
    config.martinUrl,
    coverageMode,
    coverageOpacity,
    currentZoom,
    diagnosticsDeckOpacity,
    diagnosticsDeckVisible,
    diagnosticsEnabled,
    gpuFilters,
    handleDeckReady,
    handleDeckFirstRender,
    handleInspectFeature,
    handleOperationalError,
    handleOperationalTileLoad,
    handlePopulationState,
    infrastructure,
    mapState,
    networkCoverageVisible,
    operationalDeckOpacity,
    operationalDeckVisible,
    populationDots,
    populationDotsOpacity,
    populationDotsVisible,
    populationDotUnit,
    renderingProfile,
    selectedSite,
    sitesData,
  ]);

  // Initialize deck.gl overlay hook
  useDeckOverlay(deckOverlayOptions);

  const runGpuBenchmark = useRenderingPerformance({
    mapRef,
    mapState,
    renderingProfile,
    setRenderingProfile,
    operationalSitesVisible: overlayStates["operational-sites"]?.visible ?? false,
    setMessage,
  });




  // Main MapLibre Initialization (runs once)
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    let cancelled = false;
    let map!: Map;
    let resizeObserver: ResizeObserver | null = null;

    let initialViewportFallbackTimer: number | undefined;
    const initializeMap = async () => {
      maplibregl.setWorkerUrl(workerUrl);
      if (cancelled || !containerRef.current) return;

      map = new maplibregl.Map({
        container: containerRef.current,
        style: STARTUP_BASEMAP_STYLE,
        bounds: TUNISIA_BOUNDS,
        fitBoundsOptions: { padding: 24 },
        renderWorldCopies: false,
        minZoom: 0,
        maxZoom: 22,
        locale: {
          "NavigationControl.ZoomIn": "Zoom avant",
          "NavigationControl.ZoomOut": "Zoom arrière",
          "NavigationControl.ResetBearing": "Réinitialiser l’orientation vers le nord",
          "AttributionControl.ToggleAttribution": "Afficher ou masquer les attributions",
          "Map.Title": "Carte Smart CapEx de la Tunisie",
        },
        maxTileCacheZoomLevels: 8,
        cancelPendingTileRequestsWhileZooming: true,
        refreshExpiredTiles: false,
        attributionControl: false,
      });

      mapRef.current = map;
      setMapInstance(map);
      window.__SMART_CAPEX_PLAN_MAP__ = map;
      const mapStartedAt = performance.now();
      let initialViewportRecorded = false;
      let mapLoadHandled = false;
      resizeObserver = new ResizeObserver(() => map?.resize());
      resizeObserver.observe(containerRef.current);

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), "top-right");
    map.addControl(
      new maplibregl.AttributionControl({
        compact: true,
        customAttribution: [
          ...(isSelfHostedBasemap(config.basemapStyleUrl) ? [] : ['<a href="https://openfreemap.org/" target="_blank">OpenFreeMap</a>']),
          '<a href="https://openmaptiles.org/" target="_blank">OpenMapTiles</a>',
          '<a href="https://www.openstreetmap.org/copyright" target="_blank">© contributeurs OpenStreetMap</a>',
          "Découpage administratif RGPH 2024 réconcilié (géométries provisoires)",
        ],
      }),
    );

    let movementStartedAt = 0;
    map.on("moveend", () => {
      setCurrentZoom(map.getZoom());
      const center = map.getCenter();
      setMapCamera({ longitude: center.lng, latitude: center.lat, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
      recordMapInteraction({
        interaction: "pan",
        zoomBand: `z${Math.floor(map.getZoom())}`,
        durationMs: movementStartedAt ? Math.round(performance.now() - movementStartedAt) : undefined,
        outcome: "rendered",
      });
    });
    map.on("zoomend", () => {
      setCurrentZoom(map.getZoom());
      const center = map.getCenter();
      setMapCamera({ longitude: center.lng, latitude: center.lat, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
    });
    map.on("movestart", () => {
      movementStartedAt = performance.now();
      if (satelliteSourceId.current && map.getLayer("satellite-context")) {
        setSatelliteState("loading");
      }
    });
    const checkInitialViewport = () => {
      const basemapSourceIdValue = basemapSourceId(map);
      if (
        !initialViewportRecorded
        && (map.isStyleLoaded() || mapLoadHandled)
        && !map.isMoving()
        && map.getCanvas().width > 0
        && map.getCanvas().height > 0
      ) {
        initialViewportRecorded = true;
        setInitialBasemapViewportReady(true);
        recordTelemetry("map.initial-viewport-ready", {
          duration_ms: Math.round(performance.now() - mapStartedAt),
          zoom_band: `z${Math.floor(map.getZoom())}`,
          source_id: basemapSourceIdValue ?? "custom",
        });
      }
    };
    map.on("moveend", checkInitialViewport);
    map.on("idle", () => {
      checkInitialViewport();
      const sourceId = satelliteSourceId.current;
      if (
        sourceId
        && map.getSource(sourceId)
        && map.getLayer("satellite-context")
        && map.getLayoutProperty("satellite-context", "visibility") !== "none"
        && map.isSourceLoaded(sourceId)
        && satellitePreflightOk.current
      ) {
        setSatelliteState("rendered");
        setMessage(`${satelliteProvider.name} satellite context ready`);
      }
    });


    const installSmartCapExLayers = () => {
      if (mapLoadHandled) return;
      mapLoadHandled = true;
      recordTelemetry("map.initialized", {
        duration_ms: Math.round(performance.now() - mapStartedAt),
        zoom_band: `z${Math.floor(map.getZoom())}`,
        render_state: "loading",
      });
      // MapLibre is usable, but the visual map is not ready until the actual
      // Plan context and the national mask have both produced evidence.
      setMapState("loading");
      setCurrentZoom(map.getZoom());

      setMaskState("loading");
      installBaseLayers(map, {
        apiUrl: config.apiUrl,
        martinUrl: config.martinUrl,
        rasterUrl: config.rasterUrl,
        diagnosticsEnabled,
        territoryMode: mapModeRef.current === "territory",
        buildingsAvailable: buildingsRef.current?.status === "available",
        overlayStates: overlayStatesRef.current,
      });
      void fetch(`${config.apiUrl}/v1/evidence/tunisia-mask`)
        .then((response) => {
          if (!response.ok) throw new Error(`Le masque tunisien a retourné ${response.status}`);
          return response.json() as Promise<MaskFeatureCollection>;
        })
        .then((mask) => {
          const rings = extractTunisiaRings(mask);
          if (rings.length === 0) throw new Error("Le masque tunisien ne contient aucun contour national");
          tunisiaRingsRef.current = rings;
        })
        .catch(() => {
          // The outline is decoration computed from the administrative data. A
          // server without that data still has a map that works.
          setMaskState("unavailable");
          setMessage(MASK_UNAVAILABLE_MESSAGE);
        });

      // Initial probes
      for (const level of adminLevels) {
        void probeAdminSource(config.martinUrl, level).then((state) => {
          setAdminStates((curr) => ({ ...curr, [level]: state }));
        });
      }

      setMessage("Carte prête — état des services disponible en temps réel");
    };
    const handleEngineLoad = () => {
      setEngineState("ready");
      setContextState("loading");
      setMessage(`Chargement du fond de carte Plan — ${basemapProviderLabel(config.basemapStyleUrl)}…`);
      void loadBasemapStyle(config.basemapStyleUrl).then((style) => {
        if (cancelled) return;
        map.once("style.load", installSmartCapExLayers);
        map.setStyle(style, { diff: false });
      }).catch((error) => {
        if (cancelled) return;
        setContextState("failed");
        installSmartCapExLayers();
        setMessage(error instanceof Error
          ? `Plan indisponible : ${error.message}. Réessayez le fond de carte.`
          : "Plan indisponible. Réessayez le fond de carte.");
      });
    };
    map.once("load", handleEngineLoad);
    initialViewportFallbackTimer = window.setTimeout(() => {
      if (!initialViewportRecorded) {
        initialViewportRecorded = true;
        setInitialBasemapViewportReady(true);
      }
    }, 2000);


    registerSourceLifecycle(map, {
      rasterSourceIds,
      satelliteSourceId,
      satellitePreflightOk,
      setContextState,
      setOverlayStates,
      setMessage,
      setSatelliteState,
      setMaskState,
      setMapState,
      setAdminStates,
    });

    // Map click interactions
    const insAndAdminLayers = [
      "ins-governorate-fill",
      "ins-delegation-fill",
      "ins-imada-fill",
      ...adminLayers,
    ];

    const resolveAdminAtPoint = async (event: MapMouseEvent, forceAdministrativeSelection = false) => {
      if (!forceAdministrativeSelection && performance.now() - featureInteractionAt.current < 350) return;
      // The coordinate endpoint is an administrative lookup, not a national
      // boundary test: sea clicks can still resolve to a nearby unit. Use the
      // authoritative Tunisia mask first so any click outside the country
      // exits an active focus immediately and deterministically.
      if (
        tunisiaRingsRef.current.length > 0
        && !isInsideTunisia([event.lngLat.lng, event.lngLat.lat], tunisiaRingsRef.current)
      ) {
        clearTerritorialFocus();
        setMessage("Focus territorial supprimé");
        return;
      }
      const level = resolveRuntimeAdminSelection(map, map.getZoom());
      if (!level) return;
      const controller = new AbortController();
      adminRequestControllerRef.current?.abort();
      adminRequestControllerRef.current = controller;
      const generation = ++adminSelectionGenerationRef.current;
      try {
        const response = await fetch(`${config.apiUrl}/v1/admin/coordinate?lon=${event.lngLat.lng}&lat=${event.lngLat.lat}`, { signal: controller.signal });
        if (generation !== adminSelectionGenerationRef.current || !response.ok) return;
        const payload = await response.json() as { results: AdminUnit[] };
        if (generation !== adminSelectionGenerationRef.current) return;
        if (payload.results.length === 0) {
          clearTerritorialFocus();
          setMessage("Focus territorial supprimé");
          return;
        }
        const unit = payload.results.find((candidate) => candidate.admin_level === level);
        if (unit) void focusAdminUnit(unit, { camera: TERRITORIAL_CAMERA_POLICY.mapClick, generation, signal: controller.signal });
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError") && generation === adminSelectionGenerationRef.current) {
          setMessage("Sélection administrative temporairement indisponible");
        }
      }
    };
    let territoryClickTimer = 0;
    map.on("click", (event) => {
      if (interactionModeRef.current !== "navigate" && interactionModeRef.current !== "inspect") return;
      window.clearTimeout(territoryClickTimer);
      // Give MapLibre/deck.gl inspectable layers first refusal. The delayed
      // administrative fallback is only for an otherwise empty map point.
      const roadLayers = renderedRoadLineLayers(map);
      const inspectableLayers = ["overture-buildings-fill", "network-site-points", "network-site-clusters", "network-site-raw-points", ...roadLayers].filter((layerId) => map.getLayer(layerId));
      const inspectable = (diagnosticsEnabled && map.queryRenderedFeatures(event.point, { layers: ["technical-vector-fill"] }).length > 0)
        || (inspectableLayers.length > 0 && map.queryRenderedFeatures(event.point, { layers: inspectableLayers }).length > 0);
      if (inspectable) return;
      territoryClickTimer = window.setTimeout(() => { void resolveAdminAtPoint(event); }, 220);
    });
    map.on("dblclick", (event) => {
      window.clearTimeout(territoryClickTimer);
      if (mapModeRef.current !== "territory") return;
      event.preventDefault();
      void resolveAdminAtPoint(event, true);
    });

    registerFeatureInteractions(map, {
      diagnosticsEnabled,
      insAndAdminLayers,
      isInteractive: () => interactionModeRef.current === "navigate" || interactionModeRef.current === "inspect",
      markFeatureInteraction: () => { featureInteractionAt.current = performance.now(); },
      onInspect: setInspectedFeature,
      getRoadSelection: () => ({ routeKey: selectedRouteKeyRef.current, roadId: selectedRoadIdRef.current }),
      setRoadSelection: (routeKey, roadId) => {
        selectedRouteKeyRef.current = routeKey;
        selectedRoadIdRef.current = roadId;
        setSelectedRouteKey(routeKey);
        setSelectedRoadId(roadId);
      },
      setMessage,
    });

    // A cached style can finish between Map construction and listener setup.
    // Replay the idempotent load path so startup never remains pending.
    if (map.loaded()) handleEngineLoad();


    };

    void initializeMap().catch((error) => {
      if (cancelled) return;
      setMapState("failed");
      setMaskState("failed");
      setMessage(error instanceof Error ? error.message : "Impossible d’initialiser la carte");
      recordTelemetry("map.initialization-error", { error: error instanceof Error ? error.message : "unknown" });
    });

    return () => {
      cancelled = true;
      if (initialViewportFallbackTimer !== undefined) window.clearTimeout(initialViewportFallbackTimer);
      resizeObserver?.disconnect();
      map?.remove();
      mapRef.current = null;
      setMapInstance(null);
      delete window.__SMART_CAPEX_PLAN_MAP__;
    };
  }, [adminRequestControllerRef, adminSelectionGenerationRef, buildingsRef, clearTerritorialFocus, config.apiUrl, config.basemapStyleUrl, config.martinUrl, config.rasterUrl, config.satelliteUrl, diagnosticsEnabled, focusAdminUnit, resolveRuntimeAdminSelection, setMessage]);



  useEffect(() => {
    // The engine is usable once the national mask is settled. Basemap failure is
    // tracked independently so startup remains fail-closed without leaving the
    // engine state stuck at "loading" forever.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- aggregate shell state follows two independently failing sources
    if ((maskState === "ready" || maskState === "unavailable") && (contextState === "ready" || contextState === "failed")) setMapState("ready");
  }, [contextState, maskState]);

  useEffect(() => {
    const map = mapRef.current;
    if (mapState !== "ready" || !map || !map.getLayer("anchor-admin") || roads?.status !== "available" || !roads.tile_url) return;
    if (!overlayStatesRef.current.roads?.visible) return;
    installRoadLayers(map, roads, config.martinUrl);
    setRoadVisibility(map, true);
  }, [config.martinUrl, mapState, roads, overlayStates.roads?.visible]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    const opacity = overlayStates.roads?.opacity ?? 0.95;
    applyRoadSelectionStyles(
      map,
      selectedRouteKey,
      selectedRoadId,
      opacity,
      config.martinUrl,
      roads?.dataset_revision ?? "unknown",
    );
  }, [config.martinUrl, mapState, roads, selectedRouteKey, selectedRoadId, overlayStates.roads?.visible, overlayStates.roads?.opacity]);


  const effectiveOverlayStates = useMemo(
    () => deriveEffectiveOverlayStates({ overlayStates, adminStates, rasterEvidenceState, rasterEvidenceList, infrastructure, buildings, roads, populationDots }),
    [overlayStates, adminStates, rasterEvidenceState, rasterEvidenceList, infrastructure, buildings, roads, populationDots],
  );

  const handleZoomToAdminLevel = useCallback((level: "governorate" | "delegation" | "imada") => {
    const map = mapRef.current;
    if (!map) return;
    const curCenter = map.getCenter();
    const targetLon = Math.max(7.4, Math.min(11.7, curCenter.lng));
    const targetLat = Math.max(30.1, Math.min(37.6, curCenter.lat));

    if (level === "imada") {
      map.flyTo({ zoom: 9.5, center: [targetLon, targetLat], essential: true });
    } else if (level === "delegation") {
      map.flyTo({ zoom: 7.0, center: [targetLon, targetLat], essential: true });
    } else {
      map.flyTo({ zoom: 6.0, center: [9.5375, 33.8869], essential: true });
    }
  }, []);

  const handleSelectIndicator = useCallback((id: string) => {
    const indicator = insIndicators.find((candidate) => candidate.id === id);
    const map = mapRef.current;
    if (indicator && map) {
      const range = insIndicatorZoom(indicator.source_admin_level);
      const zoom = map.getZoom();
      if (zoom < range.min || zoom >= range.max) {
        const center = map.getCenter();
        map.jumpTo({
          center: [
            Math.max(7.4, Math.min(11.7, center.lng)),
            Math.max(30.1, Math.min(37.6, center.lat)),
          ],
          zoom: range.target,
        });
      }
    }
    setOverlayStates((prev) => ({
      ...prev,
      "ins-rgph2024": {
        ...(prev["ins-rgph2024"] ?? { opacity: 0.8 }),
        visible: true,
      },
    }));
    setSelectedIndicatorId(id);
    recordTelemetry("ins.indicator-change", { indicator_id: id });
  }, [insIndicators, setSelectedIndicatorId]);


  const handleBootstrapComplete = useCallback(() => {
    setMessage("");
  }, [setMessage]);

  const { handleCoverageModeChange, handleNetworkClusteringChange } = useNetworkInteractionTiming({
    coverageMode,
    setCoverageMode,
    networkClusteringEnabled,
    setNetworkClusteringEnabled,
  });




  const disposeRasterSource = useCallback((map: Map, overlayId: string) => {
    if (map.getLayer(overlayId)) map.removeLayer(overlayId);
    const sourceId = rasterSourceIds.current[overlayId];
    if (sourceId && map.getSource(sourceId)) map.removeSource(sourceId);
    delete rasterSourceIds.current[overlayId];
  }, []);

  const changeMode = useCallback(async (mode: MapMode) => {
    const map = mapRef.current;
    if (!map) return;
    const territory = mode === "territory";
    mapModeRef.current = mode;
    if (map.getLayer("territory-canvas-fill")) map.setLayoutProperty("territory-canvas-fill", "visibility", territory ? "visible" : "none");
    applyOrangeMapPalette(map, mode, currentTheme());
    if (territory) {
      if (map.getLayer("satellite-context")) map.setLayoutProperty("satellite-context", "visibility", "none");
      map.doubleClickZoom.disable();
      for (const level of adminLevels) {
        const labelLayer = `${level}-label`;
        const overlayId = ADMIN_SELECTION_OVERLAYS.find((item) => item.level === level)?.id;
        if (map.getLayer(labelLayer)) map.setLayoutProperty(labelLayer, "visibility", overlayId && overlayStatesRef.current[overlayId]?.visible ? "visible" : "none");
      }
      setMapMode("territory");
      setSatelliteState("idle");
      const level = resolveRuntimeAdminSelection(map, map.getZoom());
      setMessage(level ? `Atlas territorial actif · Sélection : ${adminLevelFr(level)}` : "Atlas territorial actif · aucune couche administrative prête");
      return;
    }
    map.doubleClickZoom.enable();
    for (const level of adminLevels) {
      const labelLayer = `${level}-label`;
      if (map.getLayer(labelLayer)) map.setLayoutProperty(labelLayer, "visibility", "none");
    }
    if (mode === "plan") {
      if (map.getLayer("satellite-context")) map.setLayoutProperty("satellite-context", "visibility", "none");
      setMapMode("plan");
      setSatelliteState("idle");
      setMessage(contextState === "failed" ? "Fond de carte Plan indisponible ; les données nationales restent actives" : "Fond de carte vectoriel activé");
      recordMapInteraction({ interaction: "basemap-change", zoomBand: `z${Math.floor(map.getZoom())}`, outcome: "rendered" });
      return;
    }

    setSatelliteState("loading");
    setMessage(`Vérification de la configuration ${satelliteProvider.name}`);
    recordMapInteraction({ interaction: "basemap-change", zoomBand: `z${Math.floor(map.getZoom())}`, outcome: "started" });
    try {
      const { contentType, payloadBytes, cached: cachedPreflight } = await verifySatellitePreflight(config.satelliteUrl);
      satellitePreflightOk.current = true;
      recordTelemetry("satellite.preflight", {
        outcome: "rendered",
        content_type: contentType,
        payload_bytes: payloadBytes,
        cache_result: cachedPreflight ? "session-hit" : "miss",
      });
      satelliteSourceId.current = showSatelliteLayer(map, config.satelliteUrl);
      setMapMode("satellite");
      setMessage(`Chargement de l’imagerie satellite ${satelliteProvider.name}`);
    } catch (error) {
      satellitePreflightOk.current = false;
      clearSatellitePreflight();
      setMapMode("plan");
      setSatelliteState("failed");
      const detail = error instanceof Error ? error.message : "L’imagerie satellite est indisponible";
      setMessage(detail);
      recordTelemetry("satellite.preflight", { outcome: "failed", error: detail });
    }
  }, [config.satelliteUrl, contextState, resolveRuntimeAdminSelection, setMessage]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    if (!deepLinkApplied.current) {
      deepLinkApplied.current = true;
      const link = decodeMapLink(location.search);
      if (link) {
        map.jumpTo({ center: [link.camera.longitude, link.camera.latitude], zoom: link.camera.zoom, bearing: link.camera.bearing, pitch: link.camera.pitch });
        // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot deep-link restore once MapLibre is ready
        setTaskMode(link.taskMode);
        if (link.basemap !== mapMode) void changeMode(link.basemap);
        if (link.viewMode3D === "3d" || link.camera.pitch > 15) {
          handleViewModeChange("3d");
        }
      }
    }
    const remember = () => {
      if (applyingHistory.current) { applyingHistory.current = false; return; }
      const center = map.getCenter();
      navigationHistory.current.push({ longitude: center.lng, latitude: center.lat, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
    };
    remember();
    map.on("moveend", remember);
    return () => { map.off("moveend", remember); };
  }, [changeMode, handleViewModeChange, mapMode, mapState]);


  // Lazy Raster Layer Activation / Toggle with hard-stop on unavailable/deferred layers
  const handleToggleVisibility = useCallback((id: string, desiredVisible?: boolean, analyticalLimitOverride?: 1 | 2) => {
    const map = mapRef.current;
    const overlayDef = STAGE4_OVERLAYS.find((o) => o.id === id);
    if (!overlayDef) return;
    const current = overlayStatesRef.current[id] ?? {
      visible: overlayDef.defaultVisible,
      opacity: overlayDef.defaultOpacity,
      loadState: "idle" as LoadState,
    };
    const nextVisible = desiredVisible ?? !current.visible;
    if (nextVisible === current.visible) return;

    const enforceAnalyticalLimit = () => {
      if (restoringViewRef.current || !nextVisible || !ANALYTICAL_OVERLAY_IDS.has(id)) return;
      const activeOthers = Object.entries(overlayStatesRef.current)
        .filter(([otherId, state]) => otherId !== id && ANALYTICAL_OVERLAY_IDS.has(otherId) && state.visible)
        .map(([otherId]) => otherId);
      const analyticalLimit = analyticalLimitOverride ?? (compareMode ? 2 : 1);
      const toHide = activeOthers.slice(0, Math.max(0, activeOthers.length - (analyticalLimit - 1)));
      if (toHide.length === 0) return;
      for (const otherId of toHide) {
        if (otherId === "ins-rgph2024") {
          for (const level of adminLevels) {
            const layerId = `ins-${level}-fill`;
            if (map?.getLayer(layerId)) map.setLayoutProperty(layerId, "visibility", "none");
          }
        } else if (map?.getLayer(otherId)) {
          map.setLayoutProperty(otherId, "visibility", "none");
        }
      }
      setOverlayStates((prev) => {
        const next = { ...prev };
        for (const otherId of toHide) next[otherId] = { ...next[otherId], visible: false, loadState: "idle" };
        return next;
      });
    };

    if (id === "ghsl-pop-dots-2025") {
      if (nextVisible && populationDots?.status !== "available") {
        setMessage(populationDots?.deferred_reason ?? "Population par points non publiée");
        return;
      }
      enforceAnalyticalLimit();
      setOverlayStates((prev) => ({
        ...prev,
        [id]: { ...(prev[id] ?? current), visible: nextVisible, loadState: nextVisible ? "loading" : "idle", error: undefined },
      }));
      setMessage(nextVisible ? `Population par points activée · 1 point = ${populationDotUnit.toLocaleString("fr-FR")} habitants modélisés` : "Population par points désactivée");
      return;
    }

    if (id === "ins-rgph2024") {
      const hasAcquired = insIndicators.some((i) => i.acquisition_status === "acquired");
      if (insMetadataState !== "ready" || !hasAcquired) {
        const msg =
          insMetadataState === "pending"
            ? "Chargement des métadonnées du recensement…"
            : insMetadataState === "failed"
            ? "Métadonnées du recensement indisponibles"
            : "Aucun indicateur de recensement disponible";
        setMessage(msg);
        return; // Hard stop — no activation, no network requests
      }
      enforceAnalyticalLimit();
      ++insRequestGenerationRef.current;
      setOverlayStates((prev) => ({
        ...prev,
        [id]: {
          ...(prev[id] ?? current),
          visible: nextVisible,
          loadState: nextVisible ? "loading" : "idle",
          error: undefined,
        },
      }));
      if (!nextVisible) {
        for (const level of adminLevels) {
          const layerId = `ins-${level}-fill`;
          if (map?.getLayer(layerId)) map.setLayoutProperty(layerId, "visibility", "none");
        }
      }
      return;
    }

    if (id === "operational-sites") {
      if (nextVisible && infrastructure?.status !== "available") {
        setMessage(infrastructure?.deferred_reason ?? "Aucune donnée de site opérationnelle publiée");
        return;
      }
      setOverlayStates((prev) => ({ ...prev, [id]: { ...(prev[id] ?? current), visible: nextVisible, loadState: nextVisible ? "loading" : "idle" } }));
      recordTelemetry("deck.operational-toggle", { outcome: nextVisible ? "started" : "rendered", feature_count: infrastructure?.feature_count ?? 0, profile: renderingProfile });
      return;
    }

    if (id === "overture-buildings") {
      if (nextVisible && buildings?.status !== "available") {
        setMessage(buildings?.deferred_reason ?? "Les empreintes bâties ne sont pas encore publiées");
        return;
      }
      if (map) {
        syncBuildingLayersForMode(map, viewMode3DRef.current === "3d", nextVisible, current.opacity);
      }
      setOverlayStates((prev) => ({ ...prev, [id]: { ...(prev[id] ?? current), visible: nextVisible, loadState: nextVisible ? "loading" : "idle" } }));
      recordTelemetry("buildings.toggle", { outcome: nextVisible ? "started" : "hidden", feature_count: buildings?.feature_count ?? 0 });
      return;
    }

    if (id === "roads") {
      if (nextVisible && roads?.status !== "available") {
        setMessage(roads?.deferred_reason ?? "Le réseau routier n’est pas encore publié");
        return;
      }
      if (nextVisible && map && roads?.tile_url) {
        installRoadLayers(map, roads, config.martinUrl);
        setRoadVisibility(map, true);
      } else if (map) {
        setRoadVisibility(map, false);
      }
      if (!nextVisible) {
        selectedRouteKeyRef.current = null;
        selectedRoadIdRef.current = null;
        setSelectedRouteKey(null);
        setSelectedRoadId(null);
        setInspectedFeature(null);
      }
      setOverlayStates((prev) => ({
        ...prev,
        roads: { ...(prev.roads ?? current), visible: nextVisible, loadState: nextVisible ? "loading" : "idle", error: undefined },
      }));
      recordTelemetry("roads.toggle", { outcome: nextVisible ? "started" : "hidden", feature_count: roads?.feature_count ?? 0 });
      return;
    }

    const isPhase2Raster = id.startsWith("ghsl-") || id.startsWith("esa-") || id.startsWith("copernicus-");
    const stackConfig = RASTER_STACK_CONFIG[id];

    if (isPhase2Raster) {
      if (rasterEvidenceState !== "ready") {
        setMessage(rasterEvidenceState === "pending" ? "Chargement des métadonnées raster…" : "Métadonnées raster indisponibles");
        return;
      }

      const serverMeta = rasterEvidenceList.find((r) => r.overlay_id === id);
      if (!serverMeta) {
        setMessage(`Métadonnées raster indisponibles pour ${overlayDef.name}`);
        return;
      }

      if (serverMeta.status !== "available") {
        const reason = overlayDef.deferredReason ?? serverMeta.deferred_reason ?? "Couche indisponible ou non publiée";
        setMessage(`La couche « ${overlayDef.name} » ne peut pas être affichée : ${reason}`);
        return; // Hard stop — no state change, no network requests
      }
    }

    if (map && stackConfig) {
      if (!nextVisible) {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
        setOverlayStates((prev) => ({
          ...prev,
          [id]: { ...(prev[id] ?? current), visible: false, loadState: "idle", error: undefined },
        }));
        return;
      }

      try {
        enforceAnalyticalLimit();
        const request = resolveRasterTileRequest(id, overlayDef, stackConfig, isPhase2Raster ? rasterEvidenceList.find((r) => r.overlay_id === id) : undefined, isPhase2Raster);
        if (!request.ok) {
          setMessage(request.message);
          return;
        }
        const { artifactId, queryParams, preparedMaxZoom } = request;
        const sourceId = rasterSourceId(id);
        rasterSourceIds.current[id] = sourceId;
        setOverlayStates((prev) => ({
          ...prev,
          [id]: { ...(prev[id] ?? current), visible: true, loadState: "loading", error: undefined },
        }));
        if (!map.getSource(sourceId)) recordTelemetry("raster.source-create", { overlay_id: id, prepared_maxzoom: preparedMaxZoom });
        addRasterOverlay(map, {
          id,
          sourceId,
          tileUrl: `${config.rasterUrl}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?artifact=${artifactId}${queryParams}`,
          stackConfig,
          preparedMaxZoom,
          opacity: current.opacity,
        });
        recordMapInteraction({ interaction: "layer-toggle", zoomBand: `z${Math.floor(map.getZoom())}`, overlayId: id, outcome: "started" });
        setOverlayStates((prev) => ({
          ...prev,
          [id]: { ...(prev[id] ?? current), visible: true, loadState: "loading", error: undefined },
        }));
      } catch (error) {
        const detail = error instanceof Error ? error.message : "Échec de l’enregistrement de la couche raster";
        disposeRasterSource(map, id);
        setOverlayStates((prev) => ({
          ...prev,
          [id]: {
            ...(prev[id] ?? current),
            visible: true,
            loadState: "failed",
            error: detail,
          },
        }));
        setMessage(`${overlayDef.name} indisponible : ${detail}`);
        recordTelemetry("raster.registration-error", { overlay_id: id, error: detail });
      }
      return;
    }

    applyOverlayVisibility(map, overlayDef, nextVisible);
    const adminSelection = ADMIN_SELECTION_OVERLAYS.find((item) => item.id === id);
    if (adminSelection && map?.getLayer(`${adminSelection.level}-label`)) {
      map.setLayoutProperty(
        `${adminSelection.level}-label`,
        "visibility",
        mapModeRef.current === "territory" && nextVisible ? "visible" : "none",
      );
    }
    setOverlayStates((prev) => ({
        ...prev,
        [id]: { ...(prev[id] ?? current), visible: nextVisible },
    }));
  }, [buildings, compareMode, config.martinUrl, config.rasterUrl, disposeRasterSource, infrastructure, insMetadataState, insIndicators, insRequestGenerationRef, populationDots, populationDotUnit, rasterEvidenceState, rasterEvidenceList, renderingProfile, roads, setMessage]);

  useEffect(() => {
    if (mapState !== "ready" || restoredPreferences.current) return;
    const activeIds = Object.entries(preferences.overlays ?? {})
      .filter(([id, value]) => ANALYTICAL_OVERLAY_IDS.has(id) && value.visible)
      .map(([id]) => id)
      .slice(-(preferences.compareMode ? 2 : 1));
    if (activeIds.some((id) => id === "ins-rgph2024") && insMetadataState !== "ready") return;
    if (activeIds.some((id) => id !== "ins-rgph2024") && rasterEvidenceState !== "ready") return;
    restoredPreferences.current = true;
    // One-shot preference restore once layer metadata is ready.
    /* eslint-disable react-hooks/set-state-in-effect */
    for (const id of activeIds) handleToggleVisibility(id);
    if (preferences.mapMode === "satellite") void changeMode("satellite");
    if (preferences.mapMode === "territory") void changeMode("territory");
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [changeMode, handleToggleVisibility, insMetadataState, mapState, preferences, rasterEvidenceState]);



  const handleChangeOpacity = useCallback((id: string, opacity: number) => {
    const map = mapRef.current;
    const overlayDef = STAGE4_OVERLAYS.find((o) => o.id === id);
    if (!overlayDef) return;

    applyOverlayOpacity(map, overlayDef, opacity);
    setOverlayStates((prev) => {
      const current = prev[id] ?? { visible: overlayDef.defaultVisible, opacity: overlayDef.defaultOpacity, loadState: "ready" };
      return {
        ...prev,
        [id]: { ...current, opacity },
      };
    });
  }, []);



  const handleApplySavedView = useCallback(async (view: SavedMapView) => {
    const targetMode = view.mapMode ?? view.basemap;
    updateWorkspace((current) => ({ ...current, activeViewId: view.id }));
    setCompareMode(view.compareMode);
    setSelectedIndicatorId(view.selectedIndicatorId ?? selectedIndicatorId);
    setPopulationDotUnit(normalizePopulationDotUnit(view.populationDotUnit));
    setNetworkSitesVisible(view.networkSitesVisible);
    setNetworkClusteringEnabled(view.networkClusteringEnabled);
    setNetworkCoverageVisible(view.networkCoverageVisible);
    setCoverageMode(view.coverageMode);
    setCoverageOpacity(view.coverageOpacity);
    setNetworkFilters(view.networkFilters ?? { ...DEFAULT_NETWORK_FILTERS });
    setRenderingProfile(view.renderingProfile);
    setGpuFilters(view.gpuFilters ?? DEFAULT_GPU_FILTERS);
    setSelectedSiteId(view.selectedSiteId ?? null);
    setSelectedSnapshotMonth(view.networkSnapshotMonth ?? null);
    setMapFilters((current) => current.map((filter) => {
      const saved = view.filters.find((candidate) => candidate.id === filter.id);
      return saved
        ? { ...filter, enabled: saved.enabled, configuredValue: saved.configuredValue }
        : { ...filter, enabled: view.enabledFilterIds.includes(filter.id) };
    }));
    setTaskMode(view.taskMode);
    setInteractionMode(view.taskMode === "inspecter" ? "inspect" : "navigate");

    if (view.selectedTerritoryCode) selectAdminUnit({ code: view.selectedTerritoryCode });
    else clearTerritorialFocus();

    await changeMode(targetMode);
    if (view.viewMode3D !== viewMode3DRef.current) handleViewModeChange(view.viewMode3D, true);
    setRelief3d(view.relief3d);

    restoringViewRef.current = true;
    try {
      for (const overlay of STAGE4_OVERLAYS) {
        const shouldBeVisible = isOverlayAvailable(overlay, diagnosticsEnabled) && view.visibleLayers.includes(overlay.id);
        const isVisible = overlayStatesRef.current[overlay.id]?.visible ?? false;
        if (isVisible !== shouldBeVisible) {
          handleToggleVisibility(overlay.id, shouldBeVisible);
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
      }
    } finally {
      restoringViewRef.current = false;
    }
    for (const [id, opacity] of Object.entries(view.opacities)) handleChangeOpacity(id, opacity);

    const map = mapRef.current;
    if (map) {
      map.jumpTo({
        center: [view.camera.longitude, view.camera.latitude],
        zoom: view.camera.zoom,
        bearing: view.camera.bearing,
        pitch: view.camera.pitch,
      });
    }
    setMapCamera(view.camera);
    setMessage(`Vue « ${view.name} » restaurée`);
  }, [changeMode, clearTerritorialFocus, diagnosticsEnabled, handleChangeOpacity, handleToggleVisibility, handleViewModeChange, selectAdminUnit, selectedIndicatorId, setMessage, setSelectedIndicatorId, updateWorkspace]);





  const handleCoordinateFly = useCallback((lon: number, lat: number) => {
    mapRef.current?.flyTo({ center: [lon, lat], zoom: 10 });
  }, []);

  const handleCompareModeChange = useCallback((enabled: boolean) => {
    setCompareMode(enabled);
    const active = Object.entries(overlayStatesRef.current)
      .filter(([id, state]) => ANALYTICAL_OVERLAY_IDS.has(id) && state.visible)
      .map(([id]) => id);
    const toHide = active.slice(0, -(enabled ? 2 : 1));
    const map = mapRef.current;
    for (const id of toHide) {
      if (id === "ins-rgph2024") {
        for (const level of adminLevels) {
          const layerId = `ins-${level}-fill`;
          if (map?.getLayer(layerId)) map.setLayoutProperty(layerId, "visibility", "none");
        }
      } else if (map?.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
    }
    setOverlayStates((prev) => {
      const next = { ...prev };
      for (const id of toHide) next[id] = { ...next[id], visible: false, loadState: "idle" };
      if (enabled) {
        for (const id of active.slice(-2)) {
          const definition = STAGE4_OVERLAYS.find((overlay) => overlay.id === id);
          const opacity = Math.min(next[id]?.opacity ?? definition?.defaultOpacity ?? 0.7, 0.7);
          if (definition) applyOverlayOpacity(map, definition, opacity);
          next[id] = { ...next[id], opacity };
        }
      }
      return next;
    });
    recordTelemetry("compare-mode.change", { enabled, active_count: Math.min(active.length, enabled ? 2 : 1) });
  }, []);

  useGlobalShortcuts({ activeTransientPanel, setActiveTransientPanel, setCommandPaletteOpen, changeMode });

  const handleCloseInspector = useCallback(() => {
    setInspectedFeature(null);
    setSelectedSiteId(null);
    setTerritoryPanelOpen(false);
  }, [setTerritoryPanelOpen]);

  const handleExportPng = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    if (mapMode === "satellite") {
      setMessage("Export PNG désactivé pour l’imagerie satellite externe ; repassez en mode Plan");
      return;
    }
    const activeLayers = STAGE4_OVERLAYS.filter((overlay) => effectiveOverlayStates[overlay.id]?.visible).map((overlay) => overlay.name);
    const confidential = networkSitesVisible && hasConfidentialOrangeSites(sitesData?.features);
    setMessage("Préparation de l’export PNG…");
    void captureMapPng(map, {
      title: selectedAdminUnit ? `Smart CapEx — ${selectedAdminUnit.name_fr}` : "Smart CapEx — Tunisie",
      activeLayers,
      filters: mapFilters.filter((filter) => filter.enabled).map((filter) => filter.label),
      provenance: `${isSelfHostedBasemap(config.basemapStyleUrl) ? "OpenMapTiles (local)" : "OpenFreeMap / OpenMapTiles"} · données Smart CapEx · géométrie administrative provisoire 2022`,
      confidential,
    }).then((blob) => {
      downloadBlob(blob, exportFilename(confidential));
      setMessage(confidential ? "Export PNG généré — marqué ORANGE CONFIDENTIEL" : "Export PNG généré");
    }).catch((error) => setMessage(error instanceof Error ? error.message : "Export PNG indisponible"));
  }, [config.basemapStyleUrl, effectiveOverlayStates, mapFilters, mapMode, networkSitesVisible, selectedAdminUnit, setMessage, sitesData]);

  useRadioMapLayers(
    mapState === "ready" ? mapInstance : null,
    radioActive,
    radioVisibleCells,
    radioMapMode,
    radioSelectedCellId,
    setRadioSelectedCellId,
    mapMode,
    appTheme,
  );

  const v3Items = v3.items;
  const focusV3Cell = useCallback((cellKey: string) => {
    setV3SelectedKey(cellKey);
    setRadioSelectedCellId(null);
    const item = v3Items.find((candidate) => candidate.cell_key === cellKey);
    const map = mapRef.current;
    if (item && map) map.flyTo({ center: [item.longitude, item.latitude], zoom: Math.max(map.getZoom(), 13), duration: 900 });
  }, [v3Items]);

  useV3MapLayers(
    mapState === "ready" ? mapInstance : null,
    radioActive && v3.state === "ready",
    v3Items,
    v3.detail,
    focusV3Cell,
    mapMode,
    appTheme,
  );

  const focusRadioCell = useCallback((cellId: string) => {
    setRadioSelectedCellId(cellId);
    setV3SelectedKey(null);
    const cell = radio.cells.find((candidate) => candidate.id === cellId);
    const map = mapRef.current;
    if (cell && map) map.flyTo({ center: cell.coordinates, zoom: Math.max(map.getZoom(), 13.5), duration: 900 });
  }, [radio.cells]);

  const handleShowTerritorialMetric = useCallback((metric: TerritorialMetric) => {
    if (metric.map_indicator_id) handleSelectIndicator(metric.map_indicator_id);
    else if (metric.map_overlay_id) handleToggleVisibility(metric.map_overlay_id, true);
  }, [handleSelectIndicator, handleToggleVisibility]);

  // Reads live MapLibre layer visibility and admin source states; it is
  // re-evaluated on every zoom/state render, as before the refactor.
  // eslint-disable-next-line react-hooks/refs
  const territoryLevel = mapMode === "territory" ? resolveRuntimeAdminSelection(mapInstance, currentZoom) : null;
  const territoryLodLabel = territoryLevel ? `Sélection : ${adminLevelFr(territoryLevel)}` : "Aucune sélection administrative prête";

  const unavailableLayerIds = useMemo(() => new Set(STAGE4_OVERLAYS.map((overlay) => overlay.id).filter((id) => isOverlayUnavailable(id, {
    rasterEvidenceState, rasterEvidenceList, insMetadataState, insIndicators, infrastructure, buildings, roads, populationDots,
  }))), [buildings, infrastructure, insIndicators, insMetadataState, populationDots, rasterEvidenceList, rasterEvidenceState, roads]);

  return (
    <main
      className={`plan-shell stage4-shell ${presentationMode ? "presentation-mode" : ""}`}
      data-map-state={mapState}
      data-map-engine-state={engineState}
      data-context-state={contextState}
      data-satellite-state={satelliteState === "rendered" ? "ready" : satelliteState}
      data-mask-state={maskState}
      data-map-mode={mapMode}
      data-admin-state={adminState}
      data-admin-governorate-state={adminStates.governorate}
      data-admin-delegation-state={adminStates.delegation}
      data-admin-imada-state={adminStates.imada}
      data-ins-state={overlayStates["ins-rgph2024"]?.loadState ?? "idle"}
      data-raster-state={rasterEvidenceState}
      data-selected-code={selectedAdminUnit?.code ?? ""}
    >

      {/* Premium National Workspace Startup Loader */}
      <StartupLoader
        apiUrl={config.apiUrl}
        readiness={clientReadiness}
        visualError={
          contextState === "failed" && mapMode !== "territory"
            ? "Le fond de carte Plan n’a pas pu être chargé"
            : networkReadiness.data.status === "FAILED_BLOCKING"
              ? "L’inventaire national des sites n’a pas pu être chargé"
              : null
        }
        onRetryVisual={() => window.location.reload()}
        onBootstrapComplete={handleBootstrapComplete}
      />

      {/* Map controls: search, basemap, theme and menu float top-right (no top bar). */}
      <header className="app-floating-header app-control-cluster" aria-label="Contrôles de la carte">
        <AdminSearch
          apiUrl={config.apiUrl}
          onSelectUnit={selectAdminUnit}
          onCoordinateFly={handleCoordinateFly}
          onMessage={setMessage}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        />

        <VisualizationModeControl
          mode={mapMode}
          contextState={contextState}
          satelliteState={satelliteState}
          satelliteAvailable={satelliteAvailable}
          onModeChange={changeMode}
          isOpen={activeTransientPanel === "basemap"}
          onToggle={() => setActiveTransientPanel((prev) => prev === "basemap" ? "none" : "basemap")}
          onClose={() => setActiveTransientPanel("none")}
        />

        <ThemeToggle />

        <MapOverflowMenu
          onMessage={setMessage}
          onExportPng={handleExportPng}
          onOpenDiagnostics={diagnosticsEnabled ? () => setActiveTransientPanel("diagnostics") : undefined}
          isOpen={activeTransientPanel === "overflow"}
          onToggle={() => setActiveTransientPanel((prev) => prev === "overflow" ? "none" : "overflow")}
          onClose={() => setActiveTransientPanel("none")}
        />
      </header>
      {mapMode === "territory" && (
        <div className="territory-lod-chip" aria-live="polite">
          {territoryLodLabel}
        </div>
      )}

      {/* Layer Explorer Floating Sidebar */}
      <LayerExplorer
        onActiveTabChange={setExplorerTab}
        radioContent={(
          <RadioPanel
            workspace={radio}
            mapMode={radioMapMode}
            onMapModeChange={setRadioMapMode}
            stateFilter={radioStateFilter}
            onStateFilterChange={setRadioStateFilter}
            selectedCellId={radioSelectedCellId}
            onSelectCell={focusRadioCell}
            onOpenAnalytics={() => setRadioAnalyticsOpen(true)}
            v3Card={<V3RecommendationsCard v3={v3} selectedKey={v3SelectedKey} onSelect={focusV3Cell} />}
          />
        )}
        currentZoom={currentZoom}
        forecastVisible={forecastVisible}
        forecastCount={forecastCount}
        forecastStatus={forecastStatus}
        onToggleForecast={() => {
          setForecastVisible((prev) => {
            if (!prev) retryForecast();
            return !prev;
          });
        }}
        networkAvailable={!networkUnavailable}
        networkSitesVisible={networkSitesVisible}
        networkSitesCount={sitesData?.features?.length}
        networkIsSynthetic={Boolean(sitesData?.coverage_artifact_id) || Boolean(sitesData?.features?.[0]?.properties?.is_synthetic)}
        networkFilters={networkFilters}
        onNetworkFiltersChange={setNetworkFilters}
        onToggleNetworkSites={() => setNetworkSitesVisible((prev) => !prev)}
        networkClusteringEnabled={networkClusteringEnabled}
        onToggleNetworkClustering={handleNetworkClusteringChange}
        networkCoverageVisible={networkCoverageVisible}
        networkCoverageAvailable={Boolean(sitesData?.coverage_artifact_id)}
        onToggleNetworkCoverage={() => setNetworkCoverageVisible((prev) => !prev)}
        coverageMode={coverageMode}
        onChangeCoverageMode={handleCoverageModeChange}
        coverageOpacity={coverageOpacity}
        onChangeCoverageOpacity={setCoverageOpacity}
        availableSnapshotMonths={sitesData?.available_snapshot_months}
        selectedSnapshotMonth={selectedSnapshotMonth}
        onSelectSnapshotMonth={setSelectedSnapshotMonth}
        overlayStates={effectiveOverlayStates}
        onToggleVisibility={handleToggleVisibility}
        onChangeOpacity={handleChangeOpacity}
        insIndicators={insIndicators}
        selectedIndicatorId={selectedIndicatorId}
        onSelectIndicator={handleSelectIndicator}
        onZoomToAdminLevel={handleZoomToAdminLevel}
        rasterEvidenceState={rasterEvidenceState}
        rasterEvidenceList={rasterEvidenceList}
        insMetadataState={insMetadataState}
        diagnosticsEnabled={diagnosticsEnabled}
        compareMode={compareMode}
        onCompareModeChange={handleCompareModeChange}
        savedViews={workspace.views}
        activeViewId={workspace.activeViewId}
        activeViewDirty={activeViewDirty}
        onSaveView={handleSaveView}
        onApplyView={(view) => void handleApplySavedView(view)}
        onRenameView={handleRenameView}
        onToggleViewFavorite={handleToggleViewFavorite}
        onUpdateView={handleUpdateView}
        onDeleteView={handleDeleteView}
        onCollapsedChange={setExplorerCollapsed}
        infrastructure={infrastructure}
        buildings={buildings}
        roads={roads}
        populationDots={populationDots}
        populationDotUnit={populationDotUnit}
        onPopulationDotUnitChange={(unit) => {
          const normalizedUnit = normalizePopulationDotUnit(unit);
          setPopulationDotUnit(normalizedUnit);
          setMessage(`1 point = ${normalizedUnit.toLocaleString("fr-FR")} habitants modélisés`);
        }}
        renderingProfile={renderingProfile}
        onRenderingProfileChange={setRenderingProfile}
        relief3d={relief3d}
        onRelief3dChange={(enabled) => {
          const map = mapRef.current;
          if (!map) {
            setRelief3d(enabled);
            return;
          }
          if (enabled) {
            if (!enableTerrain(map, config.rasterUrl, 1.0)) {
              setRelief3d(false);
              setMessage("Le dérivé Terrain RGB Copernicus n’est pas encore publié");
              return;
            }
            setRelief3d(true);
            transitionTo3D(map, { pitch: 50, duration: 800 });
            setMessage("Relief 3D Copernicus activé");
            return;
          }
          setRelief3d(false);
          disableTerrain(map);
          transitionTo2D(map, { duration: 600 });
          setMessage("Vue plane restaurée");
        }}
        gpuFilters={gpuFilters}
        onGpuFiltersChange={setGpuFilters}
        onRunGpuBenchmark={() => void runGpuBenchmark()}
        mapFilters={mapFilters}
        onMapFiltersChange={setMapFilters}
        onDisableAllFilters={() => setMapFilters((filters) => disableAllFilters(filters))}
        onClearActiveFilters={() => setMapFilters((filters) => clearActiveFilters(filters))}
        onResetFilters={() => setMapFilters((filters) => resetFilterConfiguration(filters))}
      />

      {/* Instant Hover HUD Tooltip */}
      <ViewModeSwitch mode={viewMode3D} onChange={handleViewModeChange} />
      <MapTooltipController map={mapState === "ready" ? mapInstance : null} activeInsData={activeInsData} />

      <SpatialToolRail
        map={mapState === "ready" ? mapInstance : null}
        mode={interactionMode}
        onModeChange={(nextMode) => {
          setInteractionMode(nextMode);
          if (nextMode !== "navigate") {
            setActiveTransientPanel("none");
          }
        }}
        onGeometryCommitted={handleWorkspaceGeometry}
        geometries={workspaceGeometries}
        canUndo={workspaceGeometries.length > 0}
        canRedo={redoGeometries.length > 0}
        onUndo={() => setWorkspaceGeometries((current) => { const removed = current.at(-1); if (removed) setRedoGeometries((redo) => [...redo, removed]); return current.slice(0, -1); })}
        onRedo={() => setRedoGeometries((redo) => { const restored = redo.at(-1); if (restored) setWorkspaceGeometries((current) => [...current, restored]); return redo.slice(0, -1); })}
        onClearGeometries={() => { setRedoGeometries([...workspaceGeometries].reverse()); setWorkspaceGeometries([]); setMessage("Géométries de travail effacées"); }}
        isOpen={activeTransientPanel === "tools"}
        onToggle={() => setActiveTransientPanel((prev) => prev === "tools" ? "none" : "tools")}
        onClose={() => setActiveTransientPanel("none")}
      />
      <MapContextMenu
        map={mapState === "ready" ? mapInstance : null}
        onModeChange={setInteractionMode}
        onGeometryCommitted={(geometry) => { setWorkspaceGeometries((current) => [...current, geometry]); setRedoGeometries([]); setMessage("Point d’annotation ajouté"); }}
        onMessage={setMessage}
      />

      {selectionDrawerOpen && <SelectionResultsDrawer
        results={selectionResults}
        onClose={() => setSelectionDrawerOpen(false)}
        onZoom={(result) => {
          if (result.longitude !== undefined && result.latitude !== undefined) mapRef.current?.easeTo({ center: [result.longitude, result.latitude], zoom: Math.max(16, mapRef.current.getZoom()) });
          setMessage(`Résultat sélectionné : ${result.name}`);
        }}
        onRemove={(id) => setSelectionResults((results) => results.filter((result) => result.id !== id))}
        onClear={() => { setSelectionResults([]); setSelectionDrawerOpen(false); }}
      />}
      {activeAoi && <AoiAnalysisDrawer
        key={JSON.stringify(activeAoi)}
        geometry={activeAoi}
        apiUrl={config.apiUrl}
        rasterUrl={config.rasterUrl}
        rasters={rasterEvidenceList.filter((metadata) => inspectableRaster(metadata) && overlayStates[metadata.overlay_id]?.visible)}
        roadsAvailable={!unavailableLayerIds.has("roads")}
        buildingsAvailable={!unavailableLayerIds.has("overture-buildings")}
        onClose={() => setActiveAoi(null)}
      />}

      {/* Unified Spotlight Command Palette */}
      {commandPaletteOpen ? (
        <CommandPalette
          apiUrl={config.apiUrl}
          isOpen
          onClose={() => setCommandPaletteOpen(false)}
          onSelectUnit={selectAdminUnit}
          onCoordinateFly={handleCoordinateFly}
          onMessage={setMessage}
          onToggleLayer={handleToggleVisibility}
          onMapModeChange={changeMode}
          onToolModeChange={setInteractionMode}
          unavailableLayerIds={unavailableLayerIds}
          satelliteAvailable={satelliteAvailable}
          onResetWorkspace={() => {
            setInteractionMode("navigate"); setTaskMode("visualiser"); setPresentationMode(false);
            setWorkspaceGeometries([]); setSelectionResults([]); setSelectionDrawerOpen(false); setActiveAoi(null);
            setMapFilters((filters) => resetFilterConfiguration(filters));
            setOverlayStates(Object.fromEntries(STAGE4_OVERLAYS.map((overlay) => [overlay.id, { visible: overlay.defaultVisible, opacity: overlay.defaultOpacity, loadState: "idle" as LoadState }])));
            mapRef.current?.fitBounds(TUNISIA_BOUNDS, { padding: 40 });
            void changeMode("plan"); setMessage("Espace cartographique réinitialisé");
          }}
        />
      ) : null}

      {/* Unified Feature Inspector Drawer / Card */}
      {selectedAdminUnit && territoryPanelOpen && !displayedInspectedFeature && (
        <TerritorySheet
          apiUrl={config.apiUrl}
          territory={selectedAdminUnit}
          summary={territorialSummary}
          loading={territorySummaryLoading}
          onClose={handleCloseInspector}
          onClearFocus={clearTerritorialFocus}
          onSelectAdminUnit={selectAdminUnit}
          onShowMetric={handleShowTerritorialMetric}
        />
      )}
      {radioActive && v3SelectedKey && !radioSelectedCell && (
        <V3CellPanel
          key={v3SelectedKey}
          apiUrl={config.apiUrl}
          cellKey={v3SelectedKey}
          detail={v3.detail}
          loading={v3.detailState === "loading"}
          onClose={() => setV3SelectedKey(null)}
          onSelect={focusV3Cell}
        />
      )}
      {radioActive && radioSelectedCell && (
        <RadioCellPanel
          key={radioSelectedCell.id}
          cell={radioSelectedCell}
          period={radio.period}
          technology={radio.technology}
          onClose={() => setRadioSelectedCellId(null)}
        />
      )}
      {radioActive && radioAnalyticsOpen && (
        <RadioAnalyticsModal cells={radio.cells} summary={radio.summary} onClose={() => setRadioAnalyticsOpen(false)} />
      )}
      {!radioActive && displayedInspectedFeature && (
        <Inspector
          feature={displayedInspectedFeature}
          onClose={handleCloseInspector}
          onSelectAdminUnit={selectAdminUnit}
          apiUrl={config.apiUrl}
        />
      )}
      {selectedAdminUnit && !territoryPanelOpen && !displayedInspectedFeature && (
        <button type="button" className="territory-reopen-chip" onClick={() => setTerritoryPanelOpen(true)}>
          Afficher la fiche · {selectedAdminUnit.name_fr}
        </button>
      )}

      {/* Compact Legend Dock */}
      <LegendPanel
        overlayStates={effectiveOverlayStates}
        insData={activeInsData}
        rasterEvidenceList={rasterEvidenceList}
        populationDotUnit={populationDotUnit}
      />


      {/* Discreet Live Message / Status Toast */}
      {message ? (
        <footer className="map-statusbar" role="status" aria-live="polite">
          <span className="status-item live-msg">{message}</span>
        </footer>
      ) : null}

      {diagnosticsEnabled && (
        <Suspense fallback={null}>
          <LivePerformanceHud apiUrl={config.apiUrl} mapReady={mapState === "ready"} />
        </Suspense>
      )}

      {activeTransientPanel === "diagnostics" && (
        <Suspense fallback={null}>
          <DiagnosticsDrawer
            apiUrl={config.apiUrl}
            martinUrl={config.martinUrl}
            rasterUrl={config.rasterUrl}
            satelliteUrl={config.satelliteUrl}
            overlayStates={effectiveOverlayStates}
            isOpen
            onClose={() => setActiveTransientPanel("none")}
          />
        </Suspense>
      )}

      {/* MapLibre Canvas Viewport */}
      <div ref={containerRef} className="plan-map" data-testid="plan-map" />
    </main>
  );
}
