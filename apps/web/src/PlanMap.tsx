/* eslint-disable react-refresh/only-export-components -- pure lifecycle helpers are exported for focused unit tests */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { ErrorEvent, ExpressionSpecification, Map, MapGeoJSONFeature, MapMouseEvent, MapSourceDataEvent, StyleSpecification } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-csp-worker.js?url";
import "maplibre-gl/dist/maplibre-gl.css";

import { getRuntimeConfig } from "./config";
import { isOverlayUnavailable } from "./overlay/availability";
import type { AdminDetail, AdminLevel, AdminUnit } from "./types/admin";
import { normalizePopulationDotUnit, type PopulationDotUnit } from "./types/overlay";
import { TUNISIA_BOUNDS, adminLayers, adminLevels, adminProbeTiles, levelLabel } from "./types/admin";
import type {
  EvidenceMetadataState,
  InsIndicator,
  InsValuesData,
  InspectedFeature,
  InfrastructureTileMetadata,
  BuildingEvidenceMetadata,
  RoadEvidenceMetadata,
  PopulationDotMetadata,
  GpuFilterState,
  LoadState,
  MapMode,
  OverlayState,
  RasterEvidenceSummary,
  RenderingQualityProfile,
} from "./types/overlay";
import type { AdminFocusData, TerritorialMetric, TerritorialSummary } from "./types/territory";

import {
  STAGE4_OVERLAYS,
  applyOverlayOpacity,
  applyOverlayVisibility,
} from "./overlay/registry";
import { TECHNICAL_VECTOR_FIXTURE } from "./overlay/fixtures";
import { useDeckOverlay, type UseDeckOverlayOptions } from "./overlay/useDeckOverlay";
import { useNetworkOverlay } from "./overlay/useNetworkOverlay";
import type {
  CoverageMode,
  NetworkFilterState,
  NetworkSiteFeature,
} from "./types/network";
import { DEFAULT_NETWORK_FILTERS } from "./overlay/networkFilters";

import { VisualizationModeControl } from "./components/BasemapControl";
import { AdminSearch } from "./components/AdminSearch";
import { LayerExplorer } from "./components/LayerExplorer";
import { Inspector } from "./components/Inspector";
import { TerritorySheet } from "./components/TerritorySheet";
import { LegendPanel } from "./components/LegendPanel";
import {
  ROAD_SOURCE_IDS,
  ROAD_LINE_LAYER_IDS,
  ROAD_CASING_LAYER_IDS,
  ROAD_LABEL_LAYER_IDS,
  roadRouteKey,
  formatRoadTitle,
  canonicalRoadName,
  installRoadLayers,
  setRoadVisibility,
  renderedRoadLineLayers,
  applyRoadSelectionStyles,
} from "./map/roads";
export { canonicalRoadName, roadRouteKey, formatRoadTitle } from "./map/roads";
import {
  type ViewMode2D3D,
  enableTerrain,
  disableTerrain,

  transitionTo3D,
  transitionTo2D,
  installBuildingLayers,
  syncBuildingLayersForMode,
  installTerrainSource,
} from "./map/threeD";
import { ViewModeSwitch } from "./components/ViewModeSwitch";
import { StartupLoader } from "./components/StartupLoader";
import { CommandPalette } from "./components/CommandPalette";
import { MapTooltipController } from "./components/MapTooltip";
import { adminLevelFr, formatInsValue, insLabelFr, INS_PALETTES } from "./i18n";
import { SpatialToolRail, type InteractionMode, type WorkspaceGeometry } from "./components/SpatialToolRail";
import { SelectionResultsDrawer, type MapSelectionResult, type SelectionGeometry } from "./components/SelectionResultsDrawer";
import { MapContextMenu } from "./components/MapContextMenu";
import { AoiAnalysisDrawer } from "./components/AoiAnalysisDrawer";
import { installPerformanceTelemetry, recordMapInteraction, recordTelemetry } from "./telemetry";
import { isFrameBudgetViolation, measureFrames, TARGET_MIN_FPS } from "./mapPerformance";
import {
  ADMIN_SELECTION_OVERLAYS,
  resolveActiveAdminSelectionLevel,
  selectionLevelAtZoom,
  TERRITORIAL_CAMERA_POLICY,
} from "./territorialSelection";
import { clearSatellitePreflight, readSatellitePreflight, writeSatellitePreflight } from "./satellitePreflight";
import {
  createInitialReadiness,
  readinessStatusFromLoadState,
  updateReadinessTask,
  type ClientReadiness,
  type ReadinessStatus,
} from "./launch/readiness";
import { markAndMeasureResponsiveness, markResponsiveness, responsivenessMark } from "./responsiveness";

const DiagnosticsDrawer = lazy(() => import("./components/DiagnosticsDrawer").then((module) => ({ default: module.DiagnosticsDrawer })));
const LivePerformanceHud = lazy(() => import("./components/LivePerformanceHud").then((module) => ({ default: module.LivePerformanceHud })));
import { inspectableRaster, interpretRasterPoint, type RasterPointResponse } from "./map/rasterInspection";
import { DEFAULT_MAP_FILTERS, clearActiveFilters, disableAllFilters, resetFilterConfiguration, type MapFilterDescriptor } from "./workspace/filters";
import {
  DEFAULT_CAMERA,
  DEFAULT_GPU_FILTERS,
  MapNavigationHistory,
  decodeMapLink,
  readWorkspace,
  viewSnapshot,
  viewSnapshotsEqual,
  writeWorkspace,
  type MapCameraState,
  type PersistedMapWorkspace,
  type SavedMapView,
  type SavedMapViewSnapshot,
} from "./workspace/persistence";
import { MapOverflowMenu } from "./components/MapOverflowMenu";
import { captureMapPng, downloadBlob } from "./workspace/mapExport";
import type { ExplorerTab } from "./components/LayerExplorer";
import { RadioPanel } from "./radio/RadioPanel";
import { RadioCellPanel } from "./radio/RadioCellPanel";
import { RadioAnalyticsModal } from "./radio/RadioAnalyticsModal";
import { useRadioWorkspace } from "./radio/useRadioWorkspace";
import { useRadioMapLayers, type RadioMapMode } from "./radio/useRadioMapLayers";
import type { CellState } from "./radio/radioModel";
import { ThemeToggle } from "./components/ThemeToggle";
import { currentTheme } from "./theme";
import { useAppTheme } from "./useAppTheme";
import { applyOrangeMapPalette } from "./map/orangeMapPalette";


const satelliteProvider = {
  id: "esri-world-imagery",
  name: "Esri World Imagery",
  attribution: "Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community",
  minzoom: 0,
  maxzoom: 23,
} as const;

const OPENFREEMAP_LIBERTY_STYLE = "https://tiles.openfreemap.org/styles/liberty";
const STARTUP_BASEMAP_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    { id: "background", type: "background", paint: { "background-color": "#f8fafc" } },
  ],
};
async function loadBasemapStyle(): Promise<StyleSpecification> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 4_000);
  try {
    const response = await fetch(OPENFREEMAP_LIBERTY_STYLE, { signal: controller.signal });
    if (!response.ok) throw new Error(`Fond de carte indisponible (${response.status})`);
    return await response.json() as StyleSpecification;
  } catch (error) {
    recordTelemetry("map.basemap-failed", {
      reason: error instanceof Error ? error.message : "style request failed",
      provider: "OpenFreeMap Liberty",
    });
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

type Position = [number, number];
type MaskGeometry = { type: "Polygon"; coordinates: Position[][] } | { type: "MultiPolygon"; coordinates: Position[][][] };
type MaskFeatureCollection = { features?: Array<{ geometry?: MaskGeometry }> };
function geometryBounds(geometry: MapGeoJSONFeature["geometry"]): [number, number, number, number] | undefined {
  const points: Array<[number, number]> = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number") { points.push([value[0], value[1]]); return; }
    if (Array.isArray(value)) value.forEach(visit);
  };
  visit("coordinates" in geometry ? geometry.coordinates : undefined);
  if (!points.length) return undefined;
  return [Math.min(...points.map(([longitude]) => longitude)), Math.min(...points.map(([, latitude]) => latitude)), Math.max(...points.map(([longitude]) => longitude)), Math.max(...points.map(([, latitude]) => latitude))];
}

export function pointInRing(point: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const crosses = yi > point[1] !== yj > point[1]
      && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

export function extractTunisiaRings(mask: MaskFeatureCollection): Position[][] {
  const geometry = mask.features?.[0]?.geometry;
  if (!geometry) return [];
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polygons.flatMap((polygon) => polygon.slice(1));
}

export function isInsideTunisia(point: Position, rings: Position[][]): boolean {
  return rings.some((ring) => pointInRing(point, ring));
}

export function buildInsFillExpression(data: InsValuesData): ExpressionSpecification | null {
  const palette = INS_PALETTES[data.indicator.id];
  if (data.legend_breaks.length === 0) return null;
  const matchCases: (string | number)[] = [];
  for (const [rawCode, value] of Object.entries(data.values)) {
    let color = data.legend_breaks[0].color;
    for (const [index, legendBreak] of data.legend_breaks.entries()) {
      if (value >= legendBreak.min && (legendBreak.max === null || value <= legendBreak.max)) {
        color = palette?.[index] ?? legendBreak.color;
        break;
      }
    }
    const sourceCode = rawCode.startsWith("TN") ? rawCode : `TN${rawCode}`;
    matchCases.push(rawCode, color);
    if (sourceCode !== rawCode) matchCases.push(sourceCode, color);
  }
  if (matchCases.length === 0) return null;
  return ["match", ["get", "code"], ...matchCases, "transparent"] as unknown as ExpressionSpecification;
}

/** INS values may be keyed with or without the "TN" prefix of the map's admin codes. */
export function hasInsValue(values: Record<string, number> | undefined, code: unknown): boolean {
  if (!values) return false;
  const raw = String(code ?? "");
  const bare = raw.startsWith("TN") ? raw.slice(2) : raw;
  return bare in values || `TN${bare}` in values;
}

export function insIndicatorZoom(level: AdminLevel): { min: number; max: number; target: number } {
  if (level === "imada") return { min: 5, max: 24, target: 5.5 };
  if (level === "delegation") return { min: 5, max: 12, target: 5.5 };
  return { min: 0, max: 8, target: 5.5 };
}

export const activeAdminLevelAtZoom = selectionLevelAtZoom;

/** Compatibility helper for callers that only have persisted overlay state. */
export function activeAdminLevelFromVisibility(states: Record<string, OverlayState>, zoom: number): AdminLevel | null {
  const resolved = Object.fromEntries(ADMIN_SELECTION_OVERLAYS.map((candidate) => [candidate.id, {
    overlay: states[candidate.id] ?? { visible: false, opacity: 1, loadState: "idle" as LoadState },
    adminLoadState: states[candidate.id]?.loadState ?? "idle",
    layerVisible: true,
  }]));
  return resolveActiveAdminSelectionLevel(resolved, zoom);
}

export function rasterSourceId(overlayId: string): string {
  return `${overlayId}--source`;
}

function rasterOverlayId(sourceId: string): string | null {
  const marker = "--source";
  return sourceId.endsWith(marker) ? sourceId.slice(0, -marker.length) : null;
}


const MAP_PREFERENCES_STORAGE_KEY = "smart-capex.map-preferences.v2";
const LEGACY_MAP_PREFERENCES_STORAGE_KEY = "smart-capex.map-preferences.v1";
const ANALYTICAL_OVERLAY_IDS = new Set([
  "ins-rgph2024", "ghsl-pop-2025", "ghsl-pop-dots-2025", "ghsl-builts-2025", "ghsl-smod-2025",
  "esa-worldcover-2021", "copernicus-elevation", "copernicus-hillshade", "overture-buildings",
]);

type StoredPreferences = {
  selectedIndicatorId?: string;
  mapMode?: MapMode;
  compareMode?: boolean;
  overlays?: Record<string, { visible: boolean; opacity: number }>;
};

function readPreferences(): StoredPreferences {
  try {
    const raw = localStorage.getItem(MAP_PREFERENCES_STORAGE_KEY)
      ?? localStorage.getItem(LEGACY_MAP_PREFERENCES_STORAGE_KEY)
      ?? "{}";
    return JSON.parse(raw) as StoredPreferences;
  } catch {
    return {};
  }
}

function toRgba(color: string | number[]): number[] | null {
  if (Array.isArray(color)) {
    return color.length === 3 ? [...color, 255] : color;
  }
  if (color.startsWith("#") && color.length === 7) {
    const hex = color.slice(1);
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      255,
    ];
  }
  return null;
}

export function toTitilerColormapJson(
  cmap:
    | Record<string, string | number[]>
    | Array<[[number, number], string | number[]]>
    | undefined,
): string {
  if (!cmap) return "{}";

  if (Array.isArray(cmap)) {
    return JSON.stringify(
      cmap.flatMap(([interval, color]) => {
        const rgba = toRgba(color);
        return rgba ? [[interval, rgba]] : [];
      }),
    );
  }

  const formatted: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(cmap)) {
    const rgba = toRgba(v);
    if (rgba) formatted[k] = rgba;
  }
  return JSON.stringify(formatted);
}

export function filteredCategoricalColormapJson(
  cmap: Record<string, string | number[]>,
  selectedValues: string[],
  enabled: boolean,
): string {
  const selected = new Set(selectedValues);
  const formatted: Record<string, number[]> = {};
  for (const [value, color] of Object.entries(cmap)) {
    const rgba = toRgba(color);
    if (!rgba) continue;
    formatted[value] = enabled && !selected.has(value)
      ? [rgba[0], rgba[1], rgba[2], 0]
      : rgba;
  }
  return JSON.stringify(formatted);
}

// Raster presentation/stack configuration (stack order and zoom bounds only)
const RASTER_STACK_CONFIG: Record<
  string,
  { staticArtifact?: string; minzoom: number; maxzoom: number; defaultOpacity: number; beforeId: string }
> = {
  "ghsl-pop-2025": { minzoom: 0, maxzoom: 14, defaultOpacity: 0.7, beforeId: "anchor-mask" },
  "ghsl-builts-2025": { minzoom: 4, maxzoom: 16, defaultOpacity: 0.75, beforeId: "anchor-mask" },
  "ghsl-smod-2025": { minzoom: 0, maxzoom: 12, defaultOpacity: 0.75, beforeId: "anchor-mask" },
  "esa-worldcover-2021": { minzoom: 6, maxzoom: 18, defaultOpacity: 0.8, beforeId: "anchor-mask" },
  "copernicus-elevation": { minzoom: 5, maxzoom: 16, defaultOpacity: 0.65, beforeId: "anchor-mask" },
  "copernicus-hillshade": { minzoom: 5, maxzoom: 16, defaultOpacity: 0.5, beforeId: "anchor-mask" },
  "technical-raster-fixture": {
    staticArtifact: "stage1-quadrants-cog-v1",
    minzoom: 0,
    maxzoom: 18,
    defaultOpacity: 0.65,
    beforeId: "anchor-mask",
  },
};



export function PlanMap() {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Map | null>(null);
  const preferences = useMemo(readPreferences, []);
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
  const [firstUsableFrameReady, setFirstUsableFrameReady] = useState(false);
  const [initialBasemapViewportReady, setInitialBasemapViewportReady] = useState(false);
  const [mainThreadSettled, setMainThreadSettled] = useState(false);
  const [mainThreadSettledDetail, setMainThreadSettledDetail] = useState<string | undefined>();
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
  const [activeTransientPanel, setActiveTransientPanel] = useState<"none" | "basemap" | "tools" | "overflow" | "diagnostics">("none");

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
      const initialVisible = stored?.visible ?? overlay.defaultVisible;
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
  const [insMetadataState, setInsMetadataState] = useState<EvidenceMetadataState>("pending");
  const [insIndicators, setInsIndicators] = useState<InsIndicator[]>([]);
  const [selectedIndicatorId, setSelectedIndicatorId] = useState<string>(preferences.selectedIndicatorId ?? "population_total");
  const [insValuesCache, setInsValuesCache] = useState<Record<string, InsValuesData>>({});
  const activeInsData = insValuesCache[selectedIndicatorId] ?? null;
  const insRequestGeneration = useRef(0);
  const adminSelectionGeneration = useRef(0);
  const adminRequestController = useRef<AbortController | null>(null);
  const featureInteractionAt = useRef(0);
  const rasterInspectionController = useRef<AbortController | null>(null);


  // Selected inspected feature
  const [inspectedFeature, setInspectedFeature] = useState<InspectedFeature | null>(null);
  const [selectedRouteKey, setSelectedRouteKey] = useState<string | null>(null);
  const [selectedRoadId, setSelectedRoadId] = useState<string | null>(null);
  const selectedRouteKeyRef = useRef<string | null>(null);
  const selectedRoadIdRef = useRef<string | null>(null);
  useEffect(() => { selectedRouteKeyRef.current = selectedRouteKey; }, [selectedRouteKey]);
  useEffect(() => { selectedRoadIdRef.current = selectedRoadId; }, [selectedRoadId]);
  const [selectedAdminUnit, setSelectedAdminUnit] = useState<AdminDetail | null>(null);
  const [territorialSummary, setTerritorialSummary] = useState<TerritorialSummary | null>(null);
  const [territoryPanelOpen, setTerritoryPanelOpen] = useState(false);
  const [territorySummaryLoading, setTerritorySummaryLoading] = useState(false);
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

  const config = useMemo(() => getRuntimeConfig(), []);

  // Probe the satellite proxy once: a 503 means no imagery provider is
  // configured on this server, so the Satellite option is hidden.
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${config.satelliteUrl}/6/25/33`, { method: "HEAD", signal: controller.signal })
      .then((response) => { if (response.status === 503 || response.status === 404) setSatelliteAvailable(false); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [config.satelliteUrl]);

  // Radio workspace (NetVision console features): active while the Radio tab is open.
  const [explorerTab, setExplorerTab] = useState<ExplorerTab>("layers");
  const radioActive = explorerTab === "radio";
  const radio = useRadioWorkspace(config.apiUrl, radioActive);
  const [radioMapMode, setRadioMapMode] = useState<RadioMapMode>("sectors");
  const [radioStateFilter, setRadioStateFilter] = useState<Set<CellState>>(
    () => new Set<CellState>(["congested", "high_load", "watch", "healthy", "no_data"]),
  );
  const [radioSelectedCellId, setRadioSelectedCellId] = useState<string | null>(null);
  const [radioAnalyticsOpen, setRadioAnalyticsOpen] = useState(false);
  const radioVisibleCells = useMemo(
    () => radio.cells.filter((cell) => radioStateFilter.has(cell.state)),
    [radio.cells, radioStateFilter],
  );
  const radioSelectedCell = useMemo(
    () => radio.cells.find((cell) => cell.id === radioSelectedCellId) ?? null,
    [radio.cells, radioSelectedCellId],
  );

  const [rasterEvidenceState, setRasterEvidenceState] = useState<EvidenceMetadataState>("pending");
  const [rasterEvidenceList, setRasterEvidenceList] = useState<RasterEvidenceSummary[]>([]);
  const [infrastructure, setInfrastructure] = useState<InfrastructureTileMetadata | null>(null);
  const [buildings, setBuildings] = useState<BuildingEvidenceMetadata | null>(null);
  const [roads, setRoads] = useState<RoadEvidenceMetadata | null>(null);
  const [populationDots, setPopulationDots] = useState<PopulationDotMetadata | null>(null);
  const [populationDotUnit, setPopulationDotUnit] = useState<PopulationDotUnit>(1_000);
  const buildingsRef = useRef<BuildingEvidenceMetadata | null>(null);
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
  }, [config.rasterUrl, config.martinUrl, overlayStates, setMessage]);

  const [networkSitesVisible, setNetworkSitesVisible] = useState(true);
  const [networkCoverageVisible, setNetworkCoverageVisible] = useState(true);
  const [coverageMode, setCoverageMode] = useState<CoverageMode>("network");
  const [coverageOpacity, setCoverageOpacity] = useState(0.65);
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  const [networkClusteringEnabled, setNetworkClusteringEnabled] = useState(true);
  const [networkFilters, setNetworkFilters] = useState<NetworkFilterState>({ ...DEFAULT_NETWORK_FILTERS });
  const [selectedSnapshotMonth, setSelectedSnapshotMonth] = useState<string | null>(null);
  const coverageModeInteractionRef = useRef<string | null>(null);
  const clusteringInteractionRef = useRef<string | null>(null);

  const [gpuFilters, setGpuFilters] = useState<GpuFilterState>(DEFAULT_GPU_FILTERS);
  const [mapCamera, setMapCamera] = useState<MapCameraState>(DEFAULT_CAMERA);
  const [workspace, setWorkspace] = useState<PersistedMapWorkspace>(() => readWorkspace());
  const frameBudgetViolations = useRef(0);
  const restoringViewRef = useRef(false);

  useEffect(() => {
    writeWorkspace(workspace);
  }, [workspace]);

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
  }, [compareMode, coverageMode, coverageOpacity, gpuFilters, mapCamera, mapFilters, mapMode, networkClusteringEnabled, networkCoverageVisible, networkFilters, networkSitesVisible, overlayStates, populationDotUnit, relief3d, renderingProfile, selectedAdminUnit?.code, selectedIndicatorId, selectedSiteId, selectedSnapshotMonth, taskMode, viewMode3D]);

  const activeSavedView = workspace.views.find((view) => view.id === workspace.activeViewId);
  const activeViewDirty = Boolean(activeSavedView && !viewSnapshotsEqual(captureCurrentView(), viewSnapshot(activeSavedView)));

  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    const roadFilter = mapFilters.find((filter) => filter.id === "roads-class");
    const roadExpression = roadFilter?.enabled
      ? ["in", ["get", "road_class"], ["literal", roadFilter.configuredValue]] as unknown as ExpressionSpecification
      : null;
    for (const layerId of [...ROAD_LINE_LAYER_IDS, ...ROAD_CASING_LAYER_IDS, ...ROAD_LABEL_LAYER_IDS]) {
      if (map.getLayer(layerId)) map.setFilter(layerId, roadExpression);
    }
    const insFilter = mapFilters.find((filter) => filter.id === "ins-range");
    for (const filter of mapFilters.filter((candidate) => candidate.id === "worldcover-class" || candidate.id === "smod-class")) {
      const layerId = filter.layerId;
      if (!map.getLayer(layerId)) continue;
      map.setPaintProperty(layerId, "raster-opacity", overlayStates[layerId]?.opacity ?? 0.8);
      const metadata = rasterEvidenceList.find((item) => item.overlay_id === layerId);
      const colormap = metadata?.render_metadata?.colormap;
      if (!metadata?.artifact_id || !colormap || Array.isArray(colormap)) continue;
      const selectedValues = Array.isArray(filter.configuredValue)
        ? filter.configuredValue.map(String)
        : [];
      const colormapJson = filteredCategoricalColormapJson(colormap, selectedValues, filter.enabled);
      const source = map.getSource(rasterSourceId(layerId)) as { setTiles?: (tiles: string[]) => void } | undefined;
      source?.setTiles?.([
        `${config.rasterUrl}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?artifact=${metadata.artifact_id}&resampling=nearest&colormap=${encodeURIComponent(colormapJson)}`,
      ]);
    }
    const insLayer = activeInsData ? `ins-${activeInsData.source_admin_level}-fill` : null;
    if (insLayer && map.getLayer(insLayer)) {
      if (insFilter?.enabled) {
        const [minimum, maximum] = insFilter.configuredValue as [number, number];
        const codes = Object.entries(activeInsData.values).filter(([, value]) => value >= minimum && value <= maximum).flatMap(([code]) => code.startsWith("TN") ? [code, code.slice(2)] : [code, `TN${code}`]);
        map.setFilter(insLayer, ["in", ["get", "code"], ["literal", codes]] as unknown as ExpressionSpecification);
      } else map.setFilter(insLayer, null);
    }
  }, [activeInsData, config.rasterUrl, mapFilters, mapState, overlayStates, rasterEvidenceList, roads]);

  useEffect(() => installPerformanceTelemetry(), []);

  useEffect(() => {
    let cancelled = false;
    void fetch(`${config.apiUrl}/v1/evidence/sites`).then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const metadata = await response.json() as InfrastructureTileMetadata;
      if (!cancelled) setInfrastructure(metadata);
    }).catch((error) => {
      if (!cancelled) {
        setInfrastructure({ status: "unavailable", dataset_id: "stage4.operational.infrastructure", tile_schema_version: "v1", feature_count: 0, raw_zoom_range: [9, 22], aggregate_zoom_range: [4, 13], tile_url: "", supported_filters: [], deferred_reason: error instanceof Error ? error.message : "Métadonnées indisponibles" });
      }
    });
    return () => { cancelled = true; };
  }, [config.apiUrl]);

  useEffect(() => {
    let cancelled = false;
    void fetch(`${config.apiUrl}/v1/evidence/population-dots`).then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const metadata = await response.json() as PopulationDotMetadata;
      if (!cancelled) setPopulationDots(metadata);
    }).catch((error) => {
      if (!cancelled) setPopulationDots({ status: "unavailable", dataset_id: "stage4.ghsl.population-dots", source_dataset: "JRC GHS-POP R2023A epoch 2025", tile_schema_version: "v1", tile_url: "", min_zoom: 6, max_zoom: 22, base_unit: 100, supported_units: Array.from({ length: 100 }, (_, index) => (index + 1) * 100), base_dot_count: 0, method_version: "ghs-pop-systematic-v1", deferred_reason: error instanceof Error ? error.message : "Métadonnées indisponibles" });
    });
    return () => { cancelled = true; };
  }, [config.apiUrl]);

  useEffect(() => {
    let cancelled = false;
    void fetch(`${config.apiUrl}/v1/evidence/roads`).then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const metadata = await response.json() as RoadEvidenceMetadata;
      if (!cancelled) setRoads(metadata);
    }).catch((error) => {
      if (!cancelled) setRoads({
        status: "unavailable",
        dataset_id: "stage4.roads.overture",
        source_provider: "Overture Maps Foundation",
        source_release: "2026-08-19.0",
        tile_schema_version: "v1",
        feature_count: 0,
        min_zoom: 4,
        max_zoom: 22,
        tile_url: "",
        lods: [],
        provenance: "",
        limitations: [],
        deferred_reason: error instanceof Error ? error.message : "Métadonnées routières indisponibles",
      });
    });
    return () => { cancelled = true; };
  }, [config.apiUrl]);

  useEffect(() => {
    let cancelled = false;
    void fetch(`${config.apiUrl}/v1/evidence/buildings`).then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const metadata = await response.json() as BuildingEvidenceMetadata;
      if (!cancelled) { buildingsRef.current = metadata; setBuildings(metadata); }
    }).catch((error) => {
      if (!cancelled) setBuildings({
        status: "unavailable", dataset_id: "stage4.buildings.overture", source_provider: "Overture Maps Foundation",
        source_release: "2026-08-19.0", tile_schema_version: "v1", feature_count: 0, min_zoom: 15, max_zoom: 22,
        tile_url: "", provenance: "", limitations: [], deferred_reason: error instanceof Error ? error.message : "Métadonnées indisponibles",
      });
    });
    return () => { cancelled = true; };
  }, [config.apiUrl]);

  useEffect(() => {
    if (!diagnosticsEnabled) return;
    let frame = 0;
    const reportCollisions = () => {
      frame = 0;
      const selectors = [
        ".brand-section", ".search-widget", ".basemap-control-pill", ".diagnostics-toggle",
        ".layer-explorer-dock", ".legend-dock", ".unified-inspector", ".map-statusbar",
      ];
      const rectangles = selectors.flatMap((selector) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element || getComputedStyle(element).display === "none") return [];
        return [{ selector, rect: element.getBoundingClientRect() }];
      });
      const collisions: string[] = [];
      for (let index = 0; index < rectangles.length; index += 1) {
        for (let other = index + 1; other < rectangles.length; other += 1) {
          const a = rectangles[index];
          const b = rectangles[other];
          if (Math.max(a.rect.left, b.rect.left) < Math.min(a.rect.right, b.rect.right)
            && Math.max(a.rect.top, b.rect.top) < Math.min(a.rect.bottom, b.rect.bottom)) {
            collisions.push(`${a.selector}:${b.selector}`);
          }
        }
      }
      recordTelemetry("ui.layout-diagnostics", {
        viewport_class: window.innerWidth <= 640 ? "mobile" : window.innerWidth <= 1024 ? "tablet" : "desktop",
        collision_count: collisions.length,
        collisions: collisions.slice(0, 8).join(","),
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(reportCollisions);
    };
    schedule();
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [diagnosticsEnabled]);

  useEffect(() => {
    if (!restoredPreferences.current) return;
    const overlays = Object.fromEntries(
      Object.entries(overlayStates).map(([id, state]) => [id, { visible: state.visible, opacity: state.opacity }]),
    );
    localStorage.setItem(MAP_PREFERENCES_STORAGE_KEY, JSON.stringify({ selectedIndicatorId, mapMode, compareMode, overlays }));
  }, [compareMode, mapMode, overlayStates, selectedIndicatorId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    const inspect = (event: MapMouseEvent) => {
      if (interactionModeRef.current !== "inspect") return;
      const active = rasterEvidenceList.filter((metadata) => inspectableRaster(metadata) && overlayStatesRef.current[metadata.overlay_id]?.visible);
      if (active.length === 0) return;
      rasterInspectionController.current?.abort();
      const controller = new AbortController();
      rasterInspectionController.current = controller;
      const longitude = event.lngLat.lng;
      const latitude = event.lngLat.lat;
      void Promise.all(active.map(async (metadata) => {
        const response = await fetch(`${config.rasterUrl}/cog/point/${longitude},${latitude}?artifact=${encodeURIComponent(metadata.artifact_id)}`, { signal: controller.signal });
        if (!response.ok) throw new Error(`${metadata.name}: HTTP ${response.status}`);
        return interpretRasterPoint(metadata, await response.json() as RasterPointResponse);
      })).then((values) => {
        if (controller.signal.aborted) return;
        setInspectedFeature({
          id: `raster:${longitude.toFixed(6)},${latitude.toFixed(6)}`,
          title: "Évidence raster à cet endroit",
          featureType: "Échantillonnage scientifique",
          dataset: values.map((value) => value.source).join(" · "),
          source: "COG gouvernés via TiTiler",
          versionDate: values.map((value) => value.revision).join(" · "),
          authority: "remote_sensing",
          geometryStatus: "indicative",
          properties: {
            "Coordonnées": `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
            ...Object.fromEntries(values.flatMap((value) => [
              [value.label, value.displayValue],
              [`${value.label} · résolution`, value.resolution],
              [`${value.label} · révision`, value.revision],
            ])),
          },
        });
      }).catch((error) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) setMessage("Échantillonnage raster temporairement indisponible");
      });
    };
    map.on("click", inspect);
    return () => { map.off("click", inspect); rasterInspectionController.current?.abort(); };
  }, [config.rasterUrl, mapState, rasterEvidenceList, setMessage]);

  // Fetch raster evidence availability from server on startup
  useEffect(() => {
    async function fetchRasterEvidence() {
      setRasterEvidenceState("pending");
      try {
        const res = await fetch(`${config.apiUrl}/v1/evidence/rasters`);
        if (!res.ok) {
          setRasterEvidenceState("failed");
          return;
        }
        const data = await res.json();
        if (data.rasters && Array.isArray(data.rasters)) {
          setRasterEvidenceList(data.rasters);
          setRasterEvidenceState("ready");
        } else {
          setRasterEvidenceState("failed");
        }
      } catch {
        setRasterEvidenceState("failed");
      }
    }
    void fetchRasterEvidence();
  }, [config.apiUrl]);

  // Fetch available INS indicators on startup
  useEffect(() => {
    async function fetchIndicators() {
      setInsMetadataState("pending");
      try {
        const res = await fetch(`${config.apiUrl}/v1/evidence/ins/indicators`);
        if (!res.ok) {
          setInsMetadataState("failed");
          return;
        }
        const data = await res.json();
        if (data.indicators && Array.isArray(data.indicators) && data.indicators.length > 0) {
          setInsIndicators(data.indicators);
          const acquired = data.indicators.filter((i: InsIndicator) => i.acquisition_status === "acquired");
          const preferred =
            acquired.find((i: InsIndicator) => i.id === preferences.selectedIndicatorId)
            ?? acquired.find((i: InsIndicator) => i.id === "population_total")
            ?? acquired[0]
            ?? data.indicators[0];
          setSelectedIndicatorId(preferred.id);
          setInsMetadataState("ready");
        } else {
          setInsMetadataState("failed");
        }
      } catch {
        setInsMetadataState("failed");
      }
    }
    void fetchIndicators();
  }, [config.apiUrl, preferences.selectedIndicatorId]);

  // INS payloads are compact and immutable for one dataset revision. Warming
  // them removes a network round-trip from every subsequent indicator change.
  useEffect(() => {
    if (insMetadataState !== "ready") return;
    const controller = new AbortController();
    const acquired = insIndicators.filter((indicator) => indicator.acquisition_status === "acquired");
    void Promise.allSettled(acquired.map(async (indicator) => {
      const response = await fetch(`${config.apiUrl}/v1/evidence/ins/indicators/${indicator.id}/values`, {
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Les valeurs INS ont retourné ${response.status}`);
      return [indicator.id, await response.json() as InsValuesData] as const;
    })).then((results) => {
      if (controller.signal.aborted) return;
      setInsValuesCache((previous) => {
        const next = { ...previous };
        for (const result of results) {
          if (result.status === "fulfilled") next[result.value[0]] = result.value[1];
        }
        return next;
      });
    });
    return () => controller.abort();
  }, [config.apiUrl, insIndicators, insMetadataState]);

  const insOverlayVisible = overlayStates["ins-rgph2024"]?.visible ?? false;
  const insOverlayOpacity = overlayStates["ins-rgph2024"]?.opacity ?? 0.8;
  const activeIndicatorCached = Boolean(insValuesCache[selectedIndicatorId]);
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

  // Fetch and cache indicator values with abort and generation guards.
  useEffect(() => {
    if (!insOverlayVisible || !selectedIndicatorId) return;

    const generation = ++insRequestGeneration.current;
    const controller = new AbortController();
    setOverlayStates((prev) => ({
      ...prev,
      "ins-rgph2024": {
        ...(prev["ins-rgph2024"] ?? { visible: true, opacity: 0.8 }),
        loadState: "loading",
        error: undefined,
      },
    }));

    async function fetchValues() {
      try {
        if (activeIndicatorCached) return;
        const res = await fetch(`${config.apiUrl}/v1/evidence/ins/indicators/${selectedIndicatorId}/values`, {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Les valeurs du recensement ont retourné ${res.status}`);
        const data = (await res.json()) as InsValuesData;
        if (generation !== insRequestGeneration.current) return;
        setInsValuesCache((prev) => ({ ...prev, [selectedIndicatorId]: data }));
      } catch (error) {
        if (controller.signal.aborted || generation !== insRequestGeneration.current) return;
        setOverlayStates((prev) => ({
          ...prev,
          "ins-rgph2024": {
            ...(prev["ins-rgph2024"] ?? { visible: true, opacity: 0.8 }),
            loadState: "failed",
            error: error instanceof Error ? error.message : "Impossible de charger les données du recensement",
          },
        }));
      }
    }
    void fetchValues();
    return () => controller.abort();
  }, [activeIndicatorCached, config.apiUrl, insOverlayVisible, selectedIndicatorId]);

  const activeInsStyle = useMemo(() => {
    if (!activeInsData) return null;
    const fillColor = buildInsFillExpression(activeInsData);
    if (!fillColor) return null;
    return {
      level: activeInsData.source_admin_level,
      fillColor,
    };
  }, [activeInsData]);

  // Apply INS choropleth styling to dedicated thematic layers
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    const generation = insRequestGeneration.current;

    let activeLevel: AdminLevel | null = null;
    const zoomRange = activeInsStyle ? insIndicatorZoom(activeInsStyle.level) : null;
    for (const level of adminLevels) {
      const thematicLayerId = `ins-${level}-fill`;
      if (!map.getLayer(thematicLayerId)) continue;

      if (insOverlayVisible && activeInsStyle?.level === level) {
        activeLevel = level;
        map.setPaintProperty(thematicLayerId, "fill-color", activeInsStyle.fillColor);
        map.setPaintProperty(thematicLayerId, "fill-opacity", insOverlayOpacity);
        map.setLayoutProperty(thematicLayerId, "visibility", "visible");
      } else {
        map.setLayoutProperty(thematicLayerId, "visibility", "none");
      }
    }

    if (!insOverlayVisible || !activeInsStyle || !activeLevel || maskState !== "ready") return;

    if (zoomRange && (currentZoom < zoomRange.min || currentZoom >= zoomRange.max)) {
      setOverlayStates((prev) => ({
        ...prev,
        "ins-rgph2024": {
          ...(prev["ins-rgph2024"] ?? { visible: true, opacity: insOverlayOpacity }),
          loadState: "scale-blocked",
          error: `Passez à l’échelle z${zoomRange.min}–${zoomRange.max - 0.1} pour afficher les statistiques ${adminLevelFr(activeLevel)}`,
        },
      }));
      recordMapInteraction({ interaction: "indicator-change", zoomBand: `z${Math.floor(currentZoom)}`, overlayId: "ins-rgph2024", outcome: "blocked" });
      return;
    }

    const sourceId = `stage2-${activeLevel}`;
    const thematicLayerId = `ins-${activeLevel}-fill`;
    let finalized = false;
    let renderTimeout = 0;
    const detachReadinessListeners = () => {
      map.off("sourcedata", handleSourceData);
      map.off("idle", handleIdle);
      map.off("render", finalizeReady);
    };
    const finalizeReady = () => {
      const layerExists = Boolean(map.getLayer(thematicLayerId));
      const layerVisible = layerExists
        && map.getLayoutProperty(thematicLayerId, "visibility") !== "none";
      const renderedFeatures = layerVisible
        ? map.queryRenderedFeatures({ layers: [thematicLayerId] })
        : [];
      const hasJoinedFeature = renderedFeatures.some((feature) => hasInsValue(activeInsData?.values, feature.properties?.code));
      if (
        finalized
        || generation !== insRequestGeneration.current
        || !overlayStatesRef.current["ins-rgph2024"]?.visible
        || !map.isSourceLoaded(sourceId)
        || !layerVisible
        || !hasJoinedFeature
      ) return;
      finalized = true;
      window.clearTimeout(renderTimeout);
      detachReadinessListeners();
      setOverlayStates((prev) => ({
        ...prev,
        "ins-rgph2024": {
          ...(prev["ins-rgph2024"] ?? { visible: true, opacity: insOverlayOpacity }),
          loadState: "rendered",
          error: undefined,
        },
      }));
      recordMapInteraction({ interaction: "indicator-change", zoomBand: `z${Math.floor(map.getZoom())}`, overlayId: "ins-rgph2024", outcome: "rendered" });
    };
    const handleSourceData = (event: MapSourceDataEvent) => {
      if (event.sourceId === sourceId && event.isSourceLoaded) finalizeReady();
    };
    const handleIdle = () => finalizeReady();

    finalizeReady();
    if (!finalized) {
      map.on("sourcedata", handleSourceData);
      map.on("idle", handleIdle);
      map.once("render", finalizeReady);
      renderTimeout = window.setTimeout(() => {
        if (finalized || generation !== insRequestGeneration.current || !overlayStatesRef.current["ins-rgph2024"]?.visible) return;
        finalized = true;
        detachReadinessListeners();
        // A slow GPU can miss the rendered-feature check while the choropleth is
        // drawn. Fall back to the loaded tiles before reporting a failure.
        const sourceLayer = `stage2-${activeLevel === "governorate" ? "governorates" : activeLevel === "delegation" ? "delegations" : "imadas"}`;
        const values = activeInsData?.values ?? {};
        const joined = Boolean(map.getLayer(thematicLayerId))
          && map.getLayoutProperty(thematicLayerId, "visibility") !== "none"
          && map.querySourceFeatures(sourceId, { sourceLayer }).some((feature) => hasInsValue(values, feature.properties?.code));
        setOverlayStates((prev) => ({
          ...prev,
          "ins-rgph2024": {
            ...(prev["ins-rgph2024"] ?? { visible: true, opacity: insOverlayOpacity }),
            loadState: joined ? "rendered" : "failed",
            error: joined ? undefined : `Aucune zone ${adminLevelFr(activeLevel)} correspondante affichée en moins de 4 secondes`,
          },
        }));
      }, 4_000);
    }
    return () => {
      window.clearTimeout(renderTimeout);
      detachReadinessListeners();
    };
  }, [activeInsData?.values, activeInsStyle, currentZoom, insOverlayOpacity, insOverlayVisible, mapState, maskState]);


  // Admin unit selection logic
  const focusAdminUnit = useCallback(
    async (unit: AdminUnit | { code: string }, options: { camera?: "fit" | "preserve"; generation?: number; signal?: AbortSignal } = {}) => {
      if (options.generation === undefined) adminRequestController.current?.abort();
      const controller = options.signal ? null : new AbortController();
      if (controller) adminRequestController.current = controller;
      const signal = options.signal ?? controller?.signal;
      const generation = options.generation ?? ++adminSelectionGeneration.current;
      setTerritorySummaryLoading(true);
      try {
        const code = encodeURIComponent(unit.code);
        const [detailResponse, focusResponse] = await Promise.all([
          fetch(`${config.apiUrl}/v1/admin/${code}`, { signal }),
          fetch(`${config.apiUrl}/v1/admin/${code}/focus`, { signal }),
        ]);
        if (!detailResponse.ok || !focusResponse.ok) throw new Error("Le territoire ou sa géométrie est indisponible");
        const detail = (await detailResponse.json()) as AdminDetail;
        const focus = (await focusResponse.json()) as AdminFocusData;
        if (generation !== adminSelectionGeneration.current) return;
        setSelectedAdminUnit(detail);
        setTerritorialSummary(null);
        setTerritoryPanelOpen(true);
        setInspectedFeature(null);
        setMessage(`${levelLabel(detail.admin_level)} sélectionné : ${detail.name_fr}`);

        const map = mapRef.current;
        if (map) {
          const source = map.getSource("territory-focus") as maplibregl.GeoJSONSource | undefined;
          source?.setData({ type: "FeatureCollection", features: [
            { type: "Feature", properties: { role: "context" }, geometry: focus.context_geometry },
            { type: "Feature", properties: { role: "focus" }, geometry: focus.geometry },
          ] });
          if (options.camera !== "preserve") {
            // Opening the territory sheet changes MapLibre padding. Fit only
            // after React has committed that layout so setPadding cannot cancel
            // the camera transition that frames the selected geometry.
            window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
              if (generation !== adminSelectionGeneration.current || mapRef.current !== map) return;
              map.fitBounds(detail.bbox, {
                // Map-level padding already reserves the explorer and territory
                // sheet. This is only the inner breathing room around geometry.
                padding: 24,
                maxZoom: detail.admin_level === "imada" ? 14 : detail.admin_level === "delegation" ? 9.5 : 7,
              });
            }));
          }
        }
        // Summary is optional and must not block focus presentation.
        void fetch(`${config.apiUrl}/v1/admin/${code}/summary`, { signal })
          .then((response) => response.ok ? response.json() as Promise<TerritorialSummary> : null)
          .then((summary) => {
            if (generation === adminSelectionGeneration.current && summary) setTerritorialSummary(summary);
          })
          .catch((error: unknown) => {
            if (!(error instanceof DOMException && error.name === "AbortError") && generation === adminSelectionGeneration.current) {
              setMessage("Territoire sélectionné · résumé statistique indisponible");
            }
          })
          .finally(() => {
            if (generation === adminSelectionGeneration.current) setTerritorySummaryLoading(false);
          });
      } catch (error) {
        if (generation !== adminSelectionGeneration.current) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        setMessage(error instanceof Error ? error.message : "Recherche administrative impossible");
        setTerritorySummaryLoading(false);
      }
    },
    [config.apiUrl, setMessage],
  );

  const selectAdminUnit = useCallback((unit: AdminUnit | { code: string }) => {
    void focusAdminUnit(unit, { camera: "fit" });
  }, [focusAdminUnit]);

  const clearTerritorialFocus = useCallback(() => {
    adminRequestController.current?.abort();
    adminSelectionGeneration.current += 1;
    setSelectedAdminUnit(null);
    setTerritorialSummary(null);
    setTerritoryPanelOpen(false);
    const map = mapRef.current;
    const source = map?.getSource("territory-focus") as maplibregl.GeoJSONSource | undefined;
    source?.setData({ type: "FeatureCollection", features: [] });
  }, []);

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
  }, [setMessage]);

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
    const coordinates = geometry.type === "Point" ? [geometry.coordinates as Position]
      : geometry.type === "LineString" ? geometry.coordinates as Position[]
        : (geometry.coordinates as Position[][])[0];
    const pixels = coordinates.map((coordinate) => map.project(coordinate));
    const west = Math.min(...pixels.map((point) => point.x));
    const east = Math.max(...pixels.map((point) => point.x));
    const north = Math.min(...pixels.map((point) => point.y));
    const south = Math.max(...pixels.map((point) => point.y));
    const candidateLayers = [
      "overture-buildings-fill", ...renderedRoadLineLayers(map),
      "governorate-fill", "delegation-fill", "imada-fill",
    ].filter((layerId) => map.getLayer(layerId));
    const features = candidateLayers.length ? map.queryRenderedFeatures([[west, north], [east, south]], { layers: candidateLayers }) : [];
    const unique = new globalThis.Map<string, MapSelectionResult>();
    for (const feature of features) {
      const properties = feature.properties ?? {};
      const id = String(properties.source_feature_id ?? properties.code ?? feature.id ?? `${feature.layer.id}:${unique.size}`);
      const type = feature.layer.id.includes("road") ? "Route" : feature.layer.id.includes("building") ? "Bâtiment approximatif" : "Territoire";
      const key = `${type}:${id}`;
      const pointCoordinates = feature.geometry.type === "Point" ? feature.geometry.coordinates : null;
      if (!unique.has(key)) unique.set(key, {
        id, type,
        name: type === "Route" ? canonicalRoadName(properties) : String(properties.name_fr ?? type),
        source: String(properties.source_dataset ?? (type === "Territoire" ? "Découpage provisoire 2022" : "Overture Maps")),
        properties,
        geometry: feature.geometry as unknown as SelectionGeometry,
        bbox: geometryBounds(feature.geometry),
        longitude: pointCoordinates?.[0],
        latitude: pointCoordinates?.[1],
      });
    }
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
      const [longitude, latitude] = site.geometry.coordinates;
      const p = site.properties;
      const isReal = p.source_type === "ORANGE_INVENTORY" || !p.is_synthetic;
      setTerritoryPanelOpen(false);
      setInspectedFeature({
        id: p.site_id,
        title: isReal ? `Site Orange ${p.site_id}` : `Site synthétique ${p.site_id}`,
        featureType: isReal ? "Site Orange (Confidentiel)" : "Site synthétique",
        dataset: isReal ? "Réseau Orange Tunisie" : "Réseau mobile (synthétique)",
        source: isReal ? "Inventaire Orange local" : "Génération synthétique",
        versionDate: sitesData?.dataset_revision ?? "chargement",
        authority: isReal ? "Orange — confidentiel" : "Smart CapEx (synthétique)",
        geometryStatus: isReal ? "authoritative" : "synthetic",
        coordinates: [longitude, latitude],
        properties: {
          "Identifiant site": p.site_id,
          "Nom du site": p.site_name,
          "Réseau": p.technology_profile,
          "Longitude": longitude.toFixed(4) + "° E",
          "Latitude": latitude.toFixed(4) + "° N",
          ...(!isReal && p.coverage_range_m !== undefined
            ? { "Portée simulée": (p.coverage_range_m / 1000).toFixed(2) + " km" }
            : {}),
          ...(isReal
            ? {
                "Statut source": p.source_status ?? "Inconnu",
                "Statut normalisé": p.normalized_status ?? "unknown",
                "Technologies": Object.entries(p.technology_flags ?? {}).filter(([, enabled]) => enabled).map(([key]) => key.replace("has_", "")).join(", ") || "Inconnu",
                "Couches radio": Object.entries(p.band_counts ?? {}).filter(([, count]) => Number(count) > 0).map(([key, count]) => `${key.toUpperCase()}: ${count}`).join(" · ") || "Aucune déclarée",
                "Transmission": p.transmission_type ?? "Inconnu",
                "Capacité transmission (Mbps)": p.transmission_capacity_mbps ?? "Inconnue",
                "Complétude (%)": p.completeness_pct ?? "Inconnue",
              }
            : {}),
          "Gouvernorat": p.urban_class,
          "Contexte enrichi": "Chargement…",
          "Type de source": isReal ? "ORANGE_INVENTORY (CONFIDENTIEL)" : "SYNTHÉTIQUE",
        },
      });
    },
    onInspectSite: (ctx) => {
      const isReal = !ctx.is_mock;
      setTerritoryPanelOpen(false);
      setInspectedFeature({
        id: ctx.site_id,
        title: isReal ? `Site Orange ${ctx.site_id}` : `Site synthétique ${ctx.site_id}`,
        featureType: isReal ? "Site Orange (Confidentiel)" : "Site synthétique",
        dataset: isReal ? "Réseau Orange Tunisie" : "Réseau mobile (synthétique)",
        source: isReal ? "Inventaire Orange local" : "Génération synthétique",
        versionDate: ctx.context_revision,
        authority: isReal ? "Orange — confidentiel" : "Smart CapEx (synthétique)",
        geometryStatus: isReal ? "authoritative" : "synthetic",
        coordinates: [ctx.longitude, ctx.latitude],
        properties: {
          "Identifiant site": ctx.site_id,
          "Nom du site": ctx.site_name,
          "Réseau": ctx.technology_profile,
          "Longitude": ctx.longitude.toFixed(4) + "° E",
          "Latitude": ctx.latitude.toFixed(4) + "° N",
          ...(!isReal && ctx.coverage_range_m !== undefined
            ? { "Portée simulée": (ctx.coverage_range_m / 1000).toFixed(2) + " km" }
            : {}),
          ...(isReal
            ? {
                "Statut": ctx.status ?? "Inconnu",
                "Mois de l’inventaire": ctx.snapshot_month ?? "Inconnu",
                "Statut source": ctx.source_status ?? "Inconnu",
                "Statut normalisé": ctx.normalized_status ?? "unknown",
                "Technologies": Object.entries(ctx.technology_flags ?? {}).filter(([, enabled]) => enabled).map(([key]) => key.replace("has_", "")).join(", ") || "Inconnu",
                "Couches radio": Object.entries(ctx.band_counts ?? {}).filter(([, count]) => Number(count) > 0).map(([key, count]) => `${key.toUpperCase()}: ${count}`).join(" · ") || "Aucune déclarée",
                "Configuration": Object.entries(ctx.configuration ?? {}).filter(([, count]) => count !== null && count !== undefined).map(([key, count]) => `${key}: ${count}`).join(" · ") || "Inconnue",
                "Transmission": ctx.transmission_type ?? "Inconnue",
                "Capacité transmission (Mbps)": ctx.transmission_capacity_mbps ?? "Inconnue",
                "Infrastructure": Object.entries(ctx.infrastructure_attributes ?? {}).filter(([, value]) => value !== null && value !== undefined && value !== "").map(([key, value]) => `${key}: ${String(value)}`).join(" · ") || "Inconnue",
                "Complétude (%)": ctx.completeness_pct ?? "Inconnue",
              }
            : {}),
          "Gouvernorat": ctx.governorate_name || ctx.urban_class,
          "Délégation": ctx.delegation_name || "N/A",
          ...(isReal
            ? { "Type de source": "ORANGE_INVENTORY (CONFIDENTIEL)" }
            : {
                "Population estimée dans l'emprise":
                  ctx.population_in_mock_footprint !== null
                    ? Math.round(ctx.population_in_mock_footprint).toLocaleString("fr-FR") + " hab."
                    : "Indisponible",
                "Surface de l'emprise":
                  ctx.mock_footprint_area_km2 !== null
                    ? ctx.mock_footprint_area_km2.toFixed(1) + " km²"
                    : "Indisponible",
                "Densité de population":
                  ctx.population_density_per_km2 !== null
                    ? Math.round(ctx.population_density_per_km2).toLocaleString("fr-FR") + " hab./km²"
                    : "Indisponible",
                "Part bâtie":
                  ctx.built_up_share !== null ? ctx.built_up_share + "%" : "Indisponible",
                "Routes dans l'emprise":
                  ctx.road_length_km !== null ? ctx.road_length_km.toFixed(1) + " km" : "Indisponible",
                "Classe urbaine": ctx.urban_class,
                "Type de source": "SYNTHÉTIQUE",
              }),
        },
      });
    },
  });

  const unavailableLayerIds = useMemo(() => new Set(STAGE4_OVERLAYS.map((overlay) => overlay.id).filter((id) => isOverlayUnavailable(id, {
    rasterEvidenceState, rasterEvidenceList, insMetadataState, insIndicators, infrastructure, buildings, roads, populationDots,
  }))), [buildings, infrastructure, insIndicators, insMetadataState, populationDots, rasterEvidenceList, rasterEvidenceState, roads]);

  const clientReadiness = useMemo<ClientReadiness>(() => {
    let next = createInitialReadiness();
    const setTask = (task: Parameters<typeof updateReadinessTask>[1], status: ReadinessStatus, detail?: string) => {
      next = updateReadinessTask(next, task, status, detail);
    };
    setTask("MAP_ENGINE", readinessStatusFromLoadState(engineState), `MapLibre: ${engineState}`);
    setTask("BASEMAP_STYLE", readinessStatusFromLoadState(contextState), "OpenFreeMap Liberty");
    setTask("INITIAL_BASEMAP_VIEWPORT", initialBasemapViewportReady ? "READY" : mapState === "ready" ? "LOADING" : "PENDING", initialBasemapViewportReady ? "Vue initiale stabilisée" : "Vue initiale en cours de stabilisation");
    setTask("TUNISIA_MASK", readinessStatusFromLoadState(maskState), "Masque national");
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
  }, [contextState, deckFirstRenderReady, deckReady, engineState, firstUsableFrameReady, initialBasemapViewportReady, mainThreadSettled, mainThreadSettledDetail, mapState, maskState, networkReadiness, rasterEvidenceState, satelliteState]);

  useEffect(() => {
    window.__SMART_CAPEX_READINESS__ = clientReadiness;
  }, [clientReadiness]);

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

  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready") return;
    const onLost = (event: Event) => { event.preventDefault(); setRenderingProfile("performance"); recordTelemetry("map.webgl-context-lost", { profile: renderingProfile, webgl_context_losses: 1 }); };
    const onRestored = () => { map.triggerRepaint(); recordTelemetry("map.webgl-context-restored", { profile: renderingProfile }); };
    const canvas = map.getCanvas(); canvas.addEventListener("webglcontextlost", onLost); canvas.addEventListener("webglcontextrestored", onRestored);
    return () => { canvas.removeEventListener("webglcontextlost", onLost); canvas.removeEventListener("webglcontextrestored", onRestored); };
  }, [mapState, renderingProfile]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready" || renderingProfile === "performance" || !overlayStates["operational-sites"]?.visible) return;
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
  }, [mapState, overlayStates, renderingProfile, setMessage]);

  const runGpuBenchmark = useCallback(async () => {
    const map = mapRef.current; if (!map) return;
    setMessage("Mesure GPU en cours…");
    const sample = await measureFrames(map, renderingProfile, 1200);
    recordTelemetry("map.gpu-benchmark", { profile: sample.profile, fps: Math.round(sample.fps), target_fps: TARGET_MIN_FPS, frame_time_ms: Math.round(sample.frameTimeMs * 10) / 10, gpu_renderer: sample.gpuRenderer ?? "unknown" });
    if (isFrameBudgetViolation(sample.fps) && renderingProfile !== "performance") setRenderingProfile("performance");
    setMessage(`GPU : ${sample.fps.toFixed(0)} i/s · cible ${TARGET_MIN_FPS} i/s · ${sample.frameTimeMs.toFixed(1)} ms/image`);
  }, [renderingProfile, setMessage]);

  useEffect(() => {
    window.__SMART_CAPEX_GPU_BENCHMARK__ = async (zoom) => {
      const map = mapRef.current;
      if (!map) throw new Error("Carte indisponible");
      if (typeof zoom === "number") map.jumpTo({ zoom });
      return measureFrames(map, renderingProfile, 1200);
    };
    return () => { delete window.__SMART_CAPEX_GPU_BENCHMARK__; };
  }, [renderingProfile]);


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
          '<a href="https://openfreemap.org/" target="_blank">OpenFreeMap</a>',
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
      const basemapSourceId = map.getSource("openmaptiles") ? "openmaptiles" : map.getSource("openfreemap") ? "openfreemap" : null;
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
          source_id: basemapSourceId ?? "custom",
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

    // Error event listener (isolated per source)
    map.on("error", (event: ErrorEvent) => {
      // Panning, zooming and switching layers cancel obsolete requests. They
      // must not invalidate healthy basemaps, roads or administrative layers.
      if ((event.error as { name?: string } | undefined)?.name === "AbortError" || /\b(?:aborterror|aborted)\b/i.test(event.error?.message ?? "")) return;
      const sourceId = (event as ErrorEvent & { sourceId?: string }).sourceId ?? "";
      if (sourceId === "openmaptiles" || sourceId === "openfreemap") {
        setContextState("failed");
      }
      const rasterId = rasterOverlayId(sourceId);
      if (rasterId && rasterSourceIds.current[rasterId] === sourceId) {
        const rasterError = event.error?.message ?? "Échec du chargement d’une tuile raster";
        const requestWasCancelled = (event.error as { name?: string } | undefined)?.name === "AbortError" || /\b(?:aborterror|aborted)\b/i.test(rasterError);
        if (!requestWasCancelled) {
          setOverlayStates((prev) => ({
            ...prev,
            [rasterId]: {
              ...(prev[rasterId] ?? { visible: true, opacity: 0.7 }),
              loadState: "failed",
              error: rasterError,
            },
          }));
          setMessage(`Couche raster indisponible : ${rasterError}`);
          recordTelemetry("layer.error", { overlay_id: rasterId, error: rasterError });
        }
      }
      if (sourceId === satelliteSourceId.current) {
        setSatelliteState("failed");
        satellitePreflightOk.current = false;
        clearSatellitePreflight();
        recordTelemetry("satellite.error", { error: event.error?.message ?? "tile failure" });
        setMessage("L’imagerie satellite n’a pas pu être chargée ; la carte reste disponible");
      }
      if (ROAD_SOURCE_IDS.includes(sourceId as (typeof ROAD_SOURCE_IDS)[number])) {
        setOverlayStates((prev) => ({
          ...prev,
          roads: {
            ...(prev.roads ?? { visible: true, opacity: 0.86 }),
            loadState: "failed",
            error: event.error?.message ?? "Échec du chargement du réseau routier",
          },
        }));
        recordTelemetry("roads.error", { error: event.error?.message ?? "tile failure" });
      }
      if (sourceId === "tunisia-mask") {
        setMaskState("failed");
        setMapState("failed");
        setMessage("Le masque national tunisien n’a pas pu être chargé");
      }
      const level = sourceId.replace("stage2-", "") as AdminLevel;
      if (adminLevels.includes(level)) {
        setAdminStates((curr) => ({ ...curr, [level]: "failed" }));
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

      // Deterministic Z-Ordering: Smart-CapEx Anchor System
      // 1. Basemap -> 2. Satellite -> 3. Rasters -> 4. Mask -> 5. INS Thematic -> 6. Admin -> 7. Points -> 8. Selection
      // Neutral geographic context keeps Tunisia legible without erasing its neighbours.
      for (const layer of map.getStyle().layers ?? []) {
        if (layer.type === "background") {
          map.setPaintProperty(layer.id, "background-color", "#f8fafc");
          map.setPaintProperty(layer.id, "background-opacity", 1);
        }
      }

      map.addSource("smart-capex-anchors", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({ id: "anchor-satellite", type: "line", source: "smart-capex-anchors" });
      map.addLayer({ id: "anchor-rasters", type: "line", source: "smart-capex-anchors" });
      map.addLayer({ id: "anchor-mask", type: "line", source: "smart-capex-anchors" });
      map.addLayer({ id: "anchor-ins-thematic", type: "line", source: "smart-capex-anchors" });
      map.addLayer({ id: "anchor-admin", type: "line", source: "smart-capex-anchors" });
      map.addLayer({ id: "anchor-deck-points", type: "line", source: "smart-capex-anchors" });
      map.addLayer({ id: "anchor-selection", type: "line", source: "smart-capex-anchors" });

      if (buildingsRef.current?.status === "available") {
        installBuildingLayers(map, config.martinUrl);
      }

      map.addSource("territory-canvas", {
        type: "geojson",
        data: { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]]] } },
      });
      map.addLayer({
        id: "territory-canvas-fill", type: "fill", source: "territory-canvas",
        layout: { visibility: mapModeRef.current === "territory" ? "visible" : "none" },
        paint: { "fill-color": "#ffffff", "fill-opacity": 1 },
      }, "anchor-satellite");

      installTerrainSource(map, config.rasterUrl);
      // Outside-Tunisia Inverted Mask (above rasters/satellite, below admin/INS).
      setMaskState("loading");
      map.addSource("tunisia-mask", {
        type: "geojson",
        data: `${config.apiUrl}/v1/evidence/tunisia-mask`,
      });
      map.addLayer(
        {
          id: "tunisia-mask-fill",
          type: "fill",
          source: "tunisia-mask",
          paint: {
            "fill-color": "#f8fafc",
            "fill-opacity": 0.58,
          },
        },
        "anchor-ins-thematic",
      );
      map.addSource("tunisia-boundary", {
        type: "geojson",
        data: `${config.apiUrl}/v1/evidence/tunisia-boundary`,
      });
      map.addLayer(
        {
          id: "tunisia-national-outline",
          type: "line",
          source: "tunisia-boundary",
          paint: {
            "line-color": "#7c2d12",
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 1.8, 9, 3],
            "line-opacity": 0.9,
          },
        },
        "anchor-deck-points",
      );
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
        .catch((error) => {
          setMaskState("failed");
          setMapState("failed");
          setMessage(error instanceof Error ? error.message : "Impossible de charger le masque tunisien");
        });

      // 3. Technical Vector Area Fixture Layers
      if (diagnosticsEnabled) {
        map.addSource("technical-vector-fixture", {
        type: "geojson",
        data: TECHNICAL_VECTOR_FIXTURE,
        });
        map.addLayer(
        {
          id: "technical-vector-fill",
          type: "fill",
          source: "technical-vector-fixture",
          minzoom: 5,
          maxzoom: 16,
          layout: { visibility: "none" },
          paint: {
            "fill-color": [
              "match",
              ["get", "category"],
              "Category A", "#c2410c",
              "#fb923c",
            ],
            "fill-opacity": 0.15,
          },
        },
        "anchor-admin",
      );
        map.addLayer(
        {
          id: "technical-vector-line",
          type: "line",
          source: "technical-vector-fixture",
          minzoom: 5,
          maxzoom: 16,
          layout: { visibility: "none" },
          paint: {
            "line-color": [
              "match",
              ["get", "category"],
              "Category A", "#c2410c",
              "#fb923c",
            ],
            "line-width": 2,
            "line-dasharray": [3, 2],
            "line-opacity": 0.85,
          },
        },
        "anchor-admin",
        );
      }

      // 4. Dedicated INS Thematic Fill Layers (independent from base admin lines)
      addNormalAdminLevel(map, config.martinUrl, "governorate", 0, 24, "#8f3b1f", ["interpolate", ["linear"], ["zoom"], 3, 1.8, 7, 2.2, 12, 2.6, 24, 3.2], 0.95, "anchor-deck-points", overlayStatesRef.current["admin-governorates"]?.visible ?? true, 8);
      addNormalAdminLevel(map, config.martinUrl, "delegation", 5, 24, "#a44a4a", ["interpolate", ["linear"], ["zoom"], 5, 0.8, 9, 1.0, 14, 1.3, 24, 1.6], 0.92, "anchor-deck-points", overlayStatesRef.current["admin-delegations"]?.visible ?? true, 11);
      addNormalAdminLevel(map, config.martinUrl, "imada", 8, 24, "#b27a1a", ["interpolate", ["linear"], ["zoom"], 8, 0.6, 12, 0.7, 16, 0.85, 24, 1.0], 0.88, "anchor-deck-points", overlayStatesRef.current["admin-imadas"]?.visible ?? true, 14, [1, 1.5]);
      addAdminLabelLevel(map, config.apiUrl, "governorate", 0, 6, "anchor-deck-points");
      addAdminLabelLevel(map, config.apiUrl, "delegation", 6, 9, "anchor-deck-points");
      addAdminLabelLevel(map, config.apiUrl, "imada", 9, 24, "anchor-deck-points");
      if (mapModeRef.current === "territory") {
        for (const { id, level } of ADMIN_SELECTION_OVERLAYS) {
          map.setLayoutProperty(`${level}-label`, "visibility", overlayStatesRef.current[id]?.visible ? "visible" : "none");
        }
        map.doubleClickZoom.disable();
      }

      addInsThematicAdminLevel(map, "governorate", 0, 8, "anchor-admin");
      addInsThematicAdminLevel(map, "delegation", 5, 12, "anchor-admin");
      addInsThematicAdminLevel(map, "imada", 5, 24, "anchor-admin");



      // 5. Selection / Highlight Layers
      addSelectionAdminLevel(map, "governorate");
      addSelectionAdminLevel(map, "delegation");
      addSelectionAdminLevel(map, "imada");
      map.addSource("territory-focus", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: "territory-focus-scrim", type: "fill", source: "territory-focus",
        filter: ["==", ["get", "role"], "context"],
        paint: { "fill-color": mapModeRef.current === "territory" ? "#eef0f2" : "#ffffff", "fill-opacity": mapModeRef.current === "territory" ? 0.86 : 0.42 },
      }, "anchor-selection");
      map.addLayer({
        id: "territory-focus-halo", type: "line", source: "territory-focus",
        filter: ["==", ["get", "role"], "focus"],
        paint: { "line-color": "#ffffff", "line-width": 7, "line-opacity": 0.95 },
      });
      map.addLayer({
        id: "territory-focus-outline", type: "line", source: "territory-focus",
        filter: ["==", ["get", "role"], "focus"],
        paint: { "line-color": "#f16e00", "line-width": 3, "line-opacity": 1 },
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
      setMessage("Chargement du fond de carte Plan OpenFreeMap…");
      void loadBasemapStyle().then((style) => {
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


    // Event-driven data loading check
    map.on("sourcedata", (event: MapSourceDataEvent) => {
      if ((event.sourceId === "openmaptiles" || event.sourceId === "openfreemap") && event.isSourceLoaded) {
        setContextState("ready");
      }
      const rasterId = rasterOverlayId(event.sourceId);
      if (rasterId && rasterSourceIds.current[rasterId] === event.sourceId && event.isSourceLoaded) {
        setOverlayStates((prev) => {
          if (
            !prev[rasterId]?.visible
            || prev[rasterId]?.loadState === "ready"
            || prev[rasterId]?.loadState === "rendered"
            || prev[rasterId]?.loadState === "failed"
          ) return prev;
          return {
            ...prev,
            [rasterId]: {
              ...(prev[rasterId] ?? { visible: true, opacity: 0.7 }),
              loadState: "rendered",
              error: undefined,
            },
          };
        });
      }
      if (event.sourceId === "overture-buildings" && event.isSourceLoaded) {
        setOverlayStates((prev) => {
          if (!prev["overture-buildings"]?.visible || prev["overture-buildings"]?.loadState === "failed") return prev;
          return { ...prev, "overture-buildings": { ...prev["overture-buildings"], loadState: "rendered", error: undefined } };
        });
      }
      if (ROAD_SOURCE_IDS.includes(event.sourceId as (typeof ROAD_SOURCE_IDS)[number]) && event.isSourceLoaded) {
        setOverlayStates((prev) => {
          if (!prev.roads?.visible || prev.roads.loadState === "failed") return prev;
          return { ...prev, roads: { ...prev.roads, loadState: "rendered", error: undefined } };
        });
      }
      // Satellite readiness is finalized on MapLibre `idle`, after all tiles
      // required by the current viewport have settled. A transient sourcedata
      // event alone is not sufficient visible-evidence proof.
      if (event.sourceId === "tunisia-mask" && event.isSourceLoaded) {
        const order = map.getStyle().layers?.map((layer) => layer.id) ?? [];
        const maskIndex = order.indexOf("tunisia-mask-fill");
        const satelliteIndex = order.indexOf("satellite-context");
        const insIndex = order.indexOf("anchor-ins-thematic");
        const correctlyOrdered = maskIndex >= 0 && insIndex > maskIndex && (satelliteIndex < 0 || satelliteIndex < maskIndex);
        if (correctlyOrdered) {
          setMaskState("ready");
        } else {
          setMaskState("failed");
          setMapState("failed");
          setMessage("L’ordre des couches du masque tunisien est invalide");
        }
      }

      if (event.sourceId?.startsWith("stage2-") && event.isSourceLoaded) {
        const level = event.sourceId.replace("stage2-", "") as AdminLevel;
        if (adminLevels.includes(level)) {
          setAdminStates((curr) => {
            if (curr[level] === "failed") return curr;
            return { ...curr, [level]: "ready" };
          });
        }
      }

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
      adminRequestController.current?.abort();
      adminRequestController.current = controller;
      const generation = ++adminSelectionGeneration.current;
      try {
        const response = await fetch(`${config.apiUrl}/v1/admin/coordinate?lon=${event.lngLat.lng}&lat=${event.lngLat.lat}`, { signal: controller.signal });
        if (generation !== adminSelectionGeneration.current || !response.ok) return;
        const payload = await response.json() as { results: AdminUnit[] };
        if (generation !== adminSelectionGeneration.current) return;
        if (payload.results.length === 0) {
          clearTerritorialFocus();
          setMessage("Focus territorial supprimé");
          return;
        }
        const unit = payload.results.find((candidate) => candidate.admin_level === level);
        if (unit) void focusAdminUnit(unit, { camera: TERRITORIAL_CAMERA_POLICY.mapClick, generation, signal: controller.signal });
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError") && generation === adminSelectionGeneration.current) {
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

    if (diagnosticsEnabled) map.on("click", ["technical-vector-fill"], (event: MapMouseEvent) => {
      if (interactionModeRef.current !== "navigate" && interactionModeRef.current !== "inspect") return;
      const feature = (event as MapMouseEvent & { features?: MapGeoJSONFeature[] }).features?.[0];
      if (!feature) return;
      featureInteractionAt.current = performance.now();
      const props = feature.properties ?? {};
      setInspectedFeature({
        id: (props.id as string) ?? "AREA",
        title: (props.name as string) ?? "Technical Area",
        featureType: "Technical Area",
        dataset: "Stage 4 Technical Vector Fixture",
        source: "MapLibre GeoJSON Vector Layer",
        versionDate: "2026-08",
        authority: "synthetic",
        geometryStatus: "synthetic",
        properties: {
          "Area ID": props.id,
          "Name": props.name,
          "Category": props.category,
          "Surface Area": `${props.areaKm2} km²`,
          "Synthetic": "true",
        },
      });
    });

    if (map.getLayer("overture-buildings-fill")) map.on("click", ["overture-buildings-fill"], (event: MapMouseEvent) => {
      if (interactionModeRef.current !== "navigate" && interactionModeRef.current !== "inspect") return;
      const feature = (event as MapMouseEvent & { features?: MapGeoJSONFeature[] }).features?.[0];
      if (!feature) return;
      const props = feature.properties ?? {};
      setInspectedFeature({
        id: String(props.source_feature_id ?? feature.id ?? "building"),
        title: "Empreinte bâtie",
        featureType: "Empreinte bâtie",
        dataset: "Overture Buildings — contexte indicatif",
        source: `Overture Buildings — ${props.source_release ?? "2026-08-19.0"}`,
        versionDate: String(props.source_release ?? "2026-08-19.0"),
        authority: "modelled_global",
        geometryStatus: "indicative",
        properties: {
          "Identifiant source": props.source_feature_id,
          "Surface au sol": props.footprint_area_m2 ? `${Number(props.footprint_area_m2).toLocaleString("fr-FR")} m²` : "Non disponible",
          "Fournisseur canonique": props.source_provider || "Overture Maps Foundation",
          "Jeu de données": props.source_dataset || "Overture Buildings",
          "Source contributive": props.upstream_dataset || props.source_provider || "Non documentée",
          "Révision": props.dataset_revision,
          "Rôle": "Contexte bâti modélisé — couverture et précision variables",
          "Limite": "Non utilisable comme preuve cadastrale ou de faisabilité rooftop",
        },
      });
    });

    map.on("click", (event: MapMouseEvent) => {
      if (interactionModeRef.current !== "navigate" && interactionModeRef.current !== "inspect") return;
      const roadLayers = renderedRoadLineLayers(map);
      const roadFeatures = map.queryRenderedFeatures(event.point, { layers: roadLayers });
      // Overture can expose coincident physical features at an interchange.
      // Prefer explicit governed route evidence over an unassigned coincident
      // feature so a precise click still selects the route the user can see.
      const feature = roadFeatures.find((candidate) => roadRouteKey(candidate.properties ?? {}) !== null)
        ?? roadFeatures[0];
      if (!feature) {
        const otherInteractiveLayers = [
          "overture-buildings-fill",
          "network-site-points",
          "network-site-clusters",
          "network-site-raw-points",
          ...insAndAdminLayers,
          ...(diagnosticsEnabled ? ["technical-vector-fill"] : []),
        ].filter((layerId) => map.getLayer(layerId));
        const clickedOtherFeature = otherInteractiveLayers.length > 0
          && map.queryRenderedFeatures(event.point, { layers: otherInteractiveLayers }).length > 0;
        if (!clickedOtherFeature) {
          selectedRouteKeyRef.current = null;
          selectedRoadIdRef.current = null;
          setSelectedRouteKey(null);
          setSelectedRoadId(null);
          setInspectedFeature(null);
          setMessage("Sélection routière réinitialisée");
        }
        return;
      }
      const props = feature.properties ?? {};
      const roadId = String(props.id ?? props.source_feature_id ?? feature.id ?? "road");
      const rKey = roadRouteKey(props);
      const roadTitle = formatRoadTitle(props);

      let nextRouteKey: string | null = null;
      let nextRoadId: string | null = null;

      if (rKey) {
        nextRouteKey = selectedRouteKeyRef.current === rKey ? null : rKey;
      } else {
        nextRoadId = selectedRoadIdRef.current === roadId ? null : roadId;
      }

      selectedRouteKeyRef.current = nextRouteKey;
      selectedRoadIdRef.current = nextRoadId;
      setSelectedRouteKey(nextRouteKey);
      setSelectedRoadId(nextRoadId);

      const hasSelection = Boolean(nextRouteKey || nextRoadId);
      setMessage(hasSelection ? `Route sélectionnée : ${roadTitle}` : "Sélection routière réinitialisée");

      if (!hasSelection) {
        setInspectedFeature(null);
        return;
      }

      setInspectedFeature({
        id: roadId,
        title: roadTitle,
        featureType: "Réseau routier",
        dataset: String(props.source_dataset || "Overture Transportation"),
        source: `Overture Transportation — ${props.source_release ?? "2026-08-19.0"}`,
        versionDate: String(props.source_release ?? "2026-08-19.0"),
        authority: "modelled_global",
        geometryStatus: "indicative",
        properties: {
          "Référence d'axe": props.route_key || props.route_ref || "Non assignée",
          "Nom d'usage (FR)": props.name_fr || props.display_name || "Non disponible",
          "Nom en arabe": props.name_ar || "Non disponible",
          "Classe routière": props.road_class || "Non classée",
          "Surface": props.surface || "Non disponible",
          "Accès": props.access || "Non disponible",
          "Pont": props.is_bridge === true ? "Oui" : "Non",
          "Tunnel": props.is_tunnel === true ? "Oui" : "Non",
          "Rôle": "Contexte de transport — pas une preuve d’accès légal ou de coût",
          "Révision": props.dataset_revision,
        },
      });
    });

    const clickableLayers = diagnosticsEnabled ? [...insAndAdminLayers, "technical-vector-fill"] : insAndAdminLayers;
    if (map.getLayer("overture-buildings-fill")) clickableLayers.push("overture-buildings-fill");
    clickableLayers.push(...renderedRoadLineLayers(map));
    map.on("mouseenter", clickableLayers, () => {
      if (interactionModeRef.current === "navigate" || interactionModeRef.current === "inspect") {
        map.getCanvas().style.cursor = "pointer";
      }
    });

    map.on("mouseleave", clickableLayers, () => {
      if (interactionModeRef.current === "navigate" || interactionModeRef.current === "inspect") {
        map.getCanvas().style.cursor = "";
      }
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
      delete window.__SMART_CAPEX_PLAN_MAP__;
    };
  }, [clearTerritorialFocus, config.apiUrl, config.martinUrl, config.rasterUrl, config.satelliteUrl, diagnosticsEnabled, focusAdminUnit, resolveRuntimeAdminSelection, setMessage]);

  // FIRST_USABLE_FRAME is intentionally narrower than MapLibre's global idle:
  // it waits for the sources and layers that make the initial working set
  // visible, while ignoring hidden analytical layers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mapState !== "ready" || firstUsableFrameReady || !initialBasemapViewportReady || !deckFirstRenderReady) return;
    const check = () => {
      const basemapSourceId = map.getSource("openmaptiles") ? "openmaptiles" : map.getSource("openfreemap") ? "openfreemap" : null;
      const networkLayerIds = ["network-site-clusters", "network-site-points", "network-site-singletons", "network-site-raw-points"]
        .filter((id) => Boolean(map.getLayer(id)));
      const visibleNetworkReady = !networkSitesVisible
        || (networkLayerIds.length > 0 && map.queryRenderedFeatures({ layers: networkLayerIds }).length > 0);
      const requiredSourcesReady = Boolean(
        basemapSourceId
        && map.isSourceLoaded(basemapSourceId)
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

  useEffect(() => {
    // The engine is usable once the national mask is ready. Basemap failure is
    // tracked independently so startup remains fail-closed without leaving the
    // engine state stuck at "loading" forever.
    if (maskState === "ready" && (contextState === "ready" || contextState === "failed")) setMapState("ready");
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


  // Compute effective overlay states derived from user settings, live source states, and server raster availability
  const effectiveOverlayStates = useMemo(() => {
    const states: Record<string, OverlayState> = {
      ...overlayStates,
      "admin-governorates": {
        ...(overlayStates["admin-governorates"] ?? { visible: true, opacity: 1, loadState: "pending" }),
        loadState: adminStates.governorate,
      },
      "admin-delegations": {
        ...(overlayStates["admin-delegations"] ?? { visible: false, opacity: 1, loadState: "pending" }),
        loadState: adminStates.delegation,
      },
      "admin-imadas": {
        ...(overlayStates["admin-imadas"] ?? { visible: false, opacity: 1, loadState: "pending" }),
        loadState: adminStates.imada,
      },
    };

    // Phase 2 real scientific rasters lifecycle derivation
    for (const overlay of STAGE4_OVERLAYS) {
      if (overlay.renderer === "maplibre-raster" && (overlay.id.startsWith("ghsl-") || overlay.id.startsWith("esa-") || overlay.id.startsWith("copernicus-"))) {
        const cur = overlayStates[overlay.id] ?? {
          visible: overlay.defaultVisible,
          opacity: overlay.defaultOpacity,
          loadState: "idle",
        };

        if (rasterEvidenceState === "pending") {
          states[overlay.id] = { ...cur, loadState: "pending" };
        } else if (rasterEvidenceState === "failed") {
          states[overlay.id] = { ...cur, loadState: "failed" };
        } else {
          const serverMeta = rasterEvidenceList.find((r) => r.overlay_id === overlay.id);
          if (!serverMeta || serverMeta.status !== "available") {
            states[overlay.id] = { ...cur, loadState: "unavailable" };
          } else {
            // Available raster: preserve actual runtime overlayStates[overlay.id].loadState ("idle" | "loading" | "ready" | "failed")
            states[overlay.id] = { ...cur, loadState: cur.loadState ?? "idle" };
          }
        }
      }
    }
    const siteCurrent = overlayStates["operational-sites"] ?? { visible: false, opacity: 0.95, loadState: "idle" as LoadState };
    const populationCurrent = overlayStates["ghsl-pop-dots-2025"] ?? { visible: false, opacity: 0.82, loadState: "idle" as LoadState };
    states["ghsl-pop-dots-2025"] = populationDots?.status === "available"
      ? populationCurrent
      : { ...populationCurrent, visible: false, loadState: populationDots ? "unavailable" : "pending" };
    states["operational-sites"] = infrastructure?.status === "available"
      ? siteCurrent
      : { ...siteCurrent, visible: false, loadState: infrastructure ? "unavailable" : "pending" };
    const buildingCurrent = overlayStates["overture-buildings"] ?? { visible: false, opacity: 0.72, loadState: "idle" as LoadState };
    states["overture-buildings"] = buildings?.status === "available"
      ? buildingCurrent
      : { ...buildingCurrent, visible: false, loadState: buildings ? "unavailable" : "pending" };
    const roadCurrent = overlayStates.roads ?? { visible: false, opacity: 0.86, loadState: "idle" as LoadState };
    states.roads = roads?.status === "available"
      ? roadCurrent
      : { ...roadCurrent, visible: false, loadState: roads ? "unavailable" : "pending" };

    return states;
  }, [overlayStates, adminStates, rasterEvidenceState, rasterEvidenceList, infrastructure, buildings, roads, populationDots]);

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
  }, [insIndicators]);


  const handleBootstrapComplete = useCallback(() => {
    setMessage("");
  }, [setMessage]);

  const handleCoverageModeChange = useCallback((mode: CoverageMode) => {
    if (mode === coverageMode) return;
    const startMark = responsivenessMark(`coverage-mode-${mode}-begin`);
    markResponsiveness(startMark);
    coverageModeInteractionRef.current = startMark;
    setCoverageMode(mode);
  }, [coverageMode]);

  const handleNetworkClusteringChange = useCallback((enabled: boolean) => {
    if (enabled === networkClusteringEnabled) return;
    const startMark = responsivenessMark(`clustering-${enabled ? "on" : "off"}-begin`);
    markResponsiveness(startMark);
    clusteringInteractionRef.current = startMark;
    setNetworkClusteringEnabled(enabled);
  }, [networkClusteringEnabled]);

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
      const cachedPreflight = readSatellitePreflight(config.satelliteUrl);
      let contentType = cachedPreflight?.contentType ?? "";
      let payloadBytes = cachedPreflight?.payloadBytes ?? 0;
      if (!cachedPreflight) {
        const preflight = await fetch(`${config.satelliteUrl}/6/25/33`, { cache: "no-store" });
        contentType = preflight.headers.get("content-type") ?? "";
        const blob = preflight.ok ? await preflight.blob() : null;
        let credibleImage = false;
        if (blob && contentType.startsWith("image/") && blob.size > 100) {
          try {
            const bitmap = await createImageBitmap(blob);
            credibleImage = bitmap.width >= 128 && bitmap.height >= 128;
            bitmap.close();
          } catch { credibleImage = false; }
        }
        if (!preflight.ok || !credibleImage) {
          const detail = contentType.includes("json") || contentType.startsWith("text/")
            ? "La réponse ArcGIS n’est pas une image valide"
            : `La vérification de l’imagerie a retourné ${preflight.status}`;
          throw new Error(preflight.status === 503 ? "Le jeton d’accès ArcGIS n’est pas configuré" : detail);
        }
        payloadBytes = blob?.size ?? 0;
        writeSatellitePreflight({
          url: config.satelliteUrl,
          verifiedAt: Date.now(),
          contentType,
          payloadBytes,
        });
      }
      satellitePreflightOk.current = true;
      recordTelemetry("satellite.preflight", {
        outcome: "rendered",
        content_type: contentType,
        payload_bytes: payloadBytes,
        cache_result: cachedPreflight ? "session-hit" : "miss",
      });
      const sourceId = "satellite-context--source";
      satelliteSourceId.current = sourceId;
      if (!map.getSource(sourceId)) {
        map.addSource(sourceId, {
          type: "raster",
          tiles: [`${config.satelliteUrl}/{z}/{y}/{x}`],
          tileSize: 256,
          minzoom: satelliteProvider.minzoom,
          maxzoom: satelliteProvider.maxzoom,
          attribution: satelliteProvider.attribution,
        });
      }
      if (!map.getLayer("satellite-context")) {
        map.addLayer({ id: "satellite-context", type: "raster", source: sourceId, paint: { "raster-fade-duration": 0 } }, "anchor-rasters");
      } else {
        map.setLayoutProperty("satellite-context", "visibility", "visible");
      }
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
      ++insRequestGeneration.current;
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
        let artifactId = stackConfig.staticArtifact;
        let queryParams = "";
        let preparedMaxZoom = stackConfig.maxzoom;

        if (isPhase2Raster) {
          const serverMeta = rasterEvidenceList.find((r) => r.overlay_id === id);
          if (!serverMeta || !serverMeta.artifact_id) {
            setMessage(`Identifiant d’artefact invalide pour ${overlayDef.name}`);
            return;
          }
          artifactId = serverMeta.artifact_id;
          preparedMaxZoom = serverMeta.prepared_zoom_range?.[1] ?? stackConfig.maxzoom;

          const rm = serverMeta.render_metadata;
          if (overlayDef.legend?.kind === "categorical") {
            if (!rm?.colormap || Array.isArray(rm.colormap) || Object.keys(rm.colormap).length === 0) {
              setMessage(`Palette catégorielle invalide pour ${overlayDef.name}`);
              return;
            }
            const cmapJson = toTitilerColormapJson(rm.colormap);
            queryParams = `&resampling=nearest&colormap=${encodeURIComponent(cmapJson)}`;
          } else {
            // Continuous
            const resampling = rm.resampling ?? "bilinear";
            const nodataParam = rm.nodata !== null && rm.nodata !== undefined ? `&nodata=${rm.nodata}` : "";
            if (rm?.colormap && Array.isArray(rm.colormap) && rm.colormap.length > 0) {
              const cmapJson = toTitilerColormapJson(rm.colormap);
              queryParams = `&colormap=${encodeURIComponent(cmapJson)}&resampling=${resampling}${nodataParam}`;
            } else if (!rm?.rescale || rm.rescale.length !== 2) {
              setMessage(`Plage de valeurs invalide pour ${overlayDef.name}`);
              return;
            } else {
              const [rMin, rMax] = rm.rescale;
              const cmName = rm.colormap_name ?? (id === "ghsl-builts-2025" ? "oranges" : "blues");
              queryParams = `&rescale=${rMin},${rMax}&colormap_name=${cmName}&resampling=${resampling}${nodataParam}`;
            }
          }
        }
        const sourceId = rasterSourceId(id);
        rasterSourceIds.current[id] = sourceId;
        setOverlayStates((prev) => ({
          ...prev,
          [id]: { ...(prev[id] ?? current), visible: true, loadState: "loading", error: undefined },
        }));
        if (!map.getSource(sourceId)) {
          recordTelemetry("raster.source-create", { overlay_id: id, prepared_maxzoom: preparedMaxZoom });
          map.addSource(sourceId, {
            type: "raster",
            tiles: [`${config.rasterUrl}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?artifact=${artifactId}${queryParams}`],
            tileSize: 256,
            bounds: [7.4, 30.1, 11.7, 37.6],
            minzoom: stackConfig.minzoom,
            maxzoom: preparedMaxZoom,
          });
        }
        if (!map.getLayer(id)) {
          map.addLayer(
            {
              id,
              type: "raster",
              source: sourceId,
              minzoom: stackConfig.minzoom,
              maxzoom: stackConfig.maxzoom,
              paint: { "raster-opacity": current.opacity, "raster-fade-duration": 0 },
            },
            stackConfig.beforeId,
          );
        } else {
          map.setLayoutProperty(id, "visibility", "visible");
        }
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
  }, [buildings, compareMode, config.martinUrl, config.rasterUrl, disposeRasterSource, infrastructure, insMetadataState, insIndicators, populationDots, populationDotUnit, rasterEvidenceState, rasterEvidenceList, renderingProfile, roads, setMessage]);

  useEffect(() => {
    if (mapState !== "ready" || restoredPreferences.current) return;
    const activeIds = Object.entries(preferences.overlays ?? {})
      .filter(([id, value]) => ANALYTICAL_OVERLAY_IDS.has(id) && value.visible)
      .map(([id]) => id)
      .slice(-(preferences.compareMode ? 2 : 1));
    if (activeIds.some((id) => id === "ins-rgph2024") && insMetadataState !== "ready") return;
    if (activeIds.some((id) => id !== "ins-rgph2024") && rasterEvidenceState !== "ready") return;
    restoredPreferences.current = true;
    for (const id of activeIds) handleToggleVisibility(id);
    if (preferences.mapMode === "satellite") void changeMode("satellite");
    if (preferences.mapMode === "territory") void changeMode("territory");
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

  const updateWorkspace = useCallback((updater: (current: PersistedMapWorkspace) => PersistedMapWorkspace) => {
    setWorkspace((current) => updater(current));
  }, []);

  const handleSaveView = useCallback((name: string) => {
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) return;
    const now = new Date().toISOString();
    const view: SavedMapView = {
      ...captureCurrentView(),
      id: crypto.randomUUID(),
      name: trimmed,
      favorite: false,
      createdAt: now,
      updatedAt: now,
    };
    updateWorkspace((current) => ({ ...current, views: [...current.views, view], activeViewId: view.id }));
    setMessage(`Vue « ${view.name} » enregistrée`);
  }, [captureCurrentView, setMessage, updateWorkspace]);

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
        const shouldBeVisible = view.visibleLayers.includes(overlay.id);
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
  }, [changeMode, clearTerritorialFocus, handleChangeOpacity, handleToggleVisibility, handleViewModeChange, selectAdminUnit, selectedIndicatorId, setMessage, updateWorkspace]);

  const handleRenameView = useCallback((viewId: string, name: string) => {
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) return;
    updateWorkspace((current) => ({
      ...current,
      views: current.views.map((view) => view.id === viewId ? { ...view, name: trimmed, updatedAt: new Date().toISOString() } : view),
    }));
  }, [updateWorkspace]);

  const handleToggleViewFavorite = useCallback((viewId: string) => {
    updateWorkspace((current) => ({
      ...current,
      views: current.views.map((view) => view.id === viewId ? { ...view, favorite: !view.favorite, updatedAt: new Date().toISOString() } : view),
    }));
  }, [updateWorkspace]);

  const handleUpdateView = useCallback((viewId: string) => {
    updateWorkspace((current) => ({
      ...current,
      views: current.views.map((view) => view.id === viewId
        ? { ...view, ...captureCurrentView(), id: view.id, name: view.name, favorite: view.favorite, createdAt: view.createdAt, updatedAt: new Date().toISOString() }
        : view),
      activeViewId: viewId,
    }));
    setMessage("Vue enregistrée mise à jour");
  }, [captureCurrentView, setMessage, updateWorkspace]);

  const handleDeleteView = useCallback((viewId: string) => {
    updateWorkspace((current) => ({
      ...current,
      views: current.views.filter((view) => view.id !== viewId),
      activeViewId: current.activeViewId === viewId ? undefined : current.activeViewId,
    }));
  }, [updateWorkspace]);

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

  useEffect(() => {
    function handleGlobalKeyDown(e: globalThis.KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }
      const isInput =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement;
      if (e.key === "Escape") {
        if (activeTransientPanel !== "none") {
          setActiveTransientPanel("none");
          return;
        }
      }
      if (!isInput && !e.metaKey && !e.ctrlKey) {
        if (e.key === "1") changeMode("plan");
        if (e.key === "2") changeMode("satellite");
        if (e.key === "3") changeMode("territory");
      }
    }
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [activeTransientPanel, changeMode]);

  const handleCloseInspector = useCallback(() => {
    setInspectedFeature(null);
    setSelectedSiteId(null);
    setTerritoryPanelOpen(false);
  }, []);

  const handleExportPng = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    if (mapMode === "satellite") {
      setMessage("Export PNG désactivé pour l’imagerie satellite externe ; repassez en mode Plan");
      return;
    }
    const activeLayers = STAGE4_OVERLAYS.filter((overlay) => effectiveOverlayStates[overlay.id]?.visible).map((overlay) => overlay.name);
    setMessage("Préparation de l’export PNG…");
    void captureMapPng(map, {
      title: selectedAdminUnit ? `Smart CapEx — ${selectedAdminUnit.name_fr}` : "Smart CapEx — Tunisie",
      activeLayers,
      filters: mapFilters.filter((filter) => filter.enabled).map((filter) => filter.label),
      provenance: "OpenFreeMap / OpenMapTiles · données Smart CapEx · géométrie administrative provisoire 2022",
    }).then((blob) => {
      downloadBlob(blob, "smart-capex-carte.png");
      setMessage("Export PNG généré");
    }).catch((error) => setMessage(error instanceof Error ? error.message : "Export PNG indisponible"));
  }, [effectiveOverlayStates, mapFilters, mapMode, selectedAdminUnit, setMessage]);

  useRadioMapLayers(
    mapState === "ready" ? mapRef.current : null,
    radioActive,
    radioVisibleCells,
    radioMapMode,
    radioSelectedCellId,
    setRadioSelectedCellId,
    mapMode,
    appTheme,
  );

  const focusRadioCell = useCallback((cellId: string) => {
    setRadioSelectedCellId(cellId);
    const cell = radio.cells.find((candidate) => candidate.id === cellId);
    const map = mapRef.current;
    if (cell && map) map.flyTo({ center: cell.coordinates, zoom: Math.max(map.getZoom(), 13.5), duration: 900 });
  }, [radio.cells]);

  const handleShowTerritorialMetric = useCallback((metric: TerritorialMetric) => {
    if (metric.map_indicator_id) handleSelectIndicator(metric.map_indicator_id);
    else if (metric.map_overlay_id) handleToggleVisibility(metric.map_overlay_id, true);
  }, [handleSelectIndicator, handleToggleVisibility]);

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

      {/* Primary Floating Application Header & Search Bar */}
      <header className="app-floating-header">
        <div className="brand-section">
          <div className="brand-logo">SC</div>
          <div className="brand-titles">
            <h1>Smart CapEx Tunisie</h1>
            <span className="app-subtitle">Plateforme nationale · Orange</span>
          </div>
        </div>

        {/* Dynamic Breadcrumb Bar */}
        <div className="breadcrumb-container" role="navigation" aria-label="Fil d'Ariane territorial">
          <button
            type="button"
            className={`breadcrumb-crumb-btn ${!selectedAdminUnit ? "active" : ""}`}
            onClick={() => {
              const map = mapRef.current;
              if (map) map.fitBounds(TUNISIA_BOUNDS, { padding: 40 });
              clearTerritorialFocus();
            }}
          >
            Tunisie
          </button>
          {(selectedAdminUnit?.ancestors ?? []).map((ancestor) => (
            <span key={ancestor.code}>
              <span className="breadcrumb-sep">›</span>
              <button
                type="button"
                className="breadcrumb-crumb-btn"
                onClick={() => selectAdminUnit({ code: ancestor.code })}
              >
                {ancestor.name_fr}
              </button>
            </span>
          ))}
          {selectedAdminUnit && (
            <>
              <span className="breadcrumb-sep">›</span>
              <span className="breadcrumb-crumb-btn active">{selectedAdminUnit.name_fr}</span>
            </>
          )}
        </div>

        <div className="header-spacer" />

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
          {(() => {
            const level = resolveRuntimeAdminSelection(mapRef.current, currentZoom);
            return level ? `Sélection : ${adminLevelFr(level)}` : "Aucune sélection administrative prête";
          })()}
        </div>
      )}

      {/* Layer Explorer Floating Sidebar */}
      <LayerExplorer
        onActiveTabChange={setExplorerTab}
        radioContent={radio.metadataState !== "ready" ? undefined : (
          <RadioPanel
            apiUrl={config.apiUrl}
            workspace={radio}
            mapMode={radioMapMode}
            onMapModeChange={setRadioMapMode}
            stateFilter={radioStateFilter}
            onStateFilterChange={setRadioStateFilter}
            selectedCellId={radioSelectedCellId}
            onSelectCell={focusRadioCell}
            onOpenAnalytics={() => setRadioAnalyticsOpen(true)}
          />
        )}
        currentZoom={currentZoom}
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
      <MapTooltipController map={mapState === "ready" ? mapRef.current : null} activeInsData={activeInsData} />

      <SpatialToolRail
        map={mapState === "ready" ? mapRef.current : null}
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
        map={mapState === "ready" ? mapRef.current : null}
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
      {radioActive && radioSelectedCell && (
        <RadioCellPanel
          apiUrl={config.apiUrl}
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

function addNormalAdminLevel(
  map: Map,
  martinUrl: string,
  level: AdminLevel,
  minzoom: number,
  maxzoom: number,
  color: string,
  width: number | ExpressionSpecification,
  opacity: number,
  beforeId: string,
  visible: boolean,
  sourceMaxzoom: number = 14,
  dasharray?: number[],
) {
  const source = `stage2-${level}`;
  const sourceLayer = `stage2-${level === "governorate" ? "governorates" : level === "delegation" ? "delegations" : "imadas"}`;

  map.addSource(source, {
    type: "vector",
    tiles: [`${martinUrl}/${sourceLayer}/{z}/{x}/{y}`],
    promoteId: "code",
    minzoom: level === "imada" || level === "delegation" ? 5 : minzoom,
    maxzoom: sourceMaxzoom,
  });


  map.addLayer(
    {
      id: `${level}-fill`,
      type: "fill",
      source,
      "source-layer": sourceLayer,
      minzoom,
      maxzoom,
      layout: { visibility: visible ? "visible" : "none" },
      paint: {
        "fill-color": color,
        "fill-opacity": level === "governorate" ? 0.06 : level === "delegation" ? 0.05 : 0.04,
      },
    },
    beforeId,
  );

  map.addLayer(
    {
      id: `${level}-line`,
      type: "line",
      source,
      "source-layer": sourceLayer,
      minzoom,
      maxzoom,
      layout: { visibility: visible ? "visible" : "none" },
      paint: {
        "line-color": color,
        "line-width": width,
        "line-opacity": opacity,
        ...(dasharray ? { "line-dasharray": dasharray } : {}),
      },
    },
    beforeId,
  );

}

function addAdminLabelLevel(map: Map, apiUrl: string, level: AdminLevel, minzoom: number, maxzoom: number, beforeId: string) {
  const source = `stage2-${level}-labels`;
  map.addSource(source, { type: "geojson", data: `${apiUrl}/v1/evidence/admin-labels?level=${level}` });
  map.addLayer({
    id: `${level}-label`,
    type: "symbol",
    source,
    minzoom,
    maxzoom,
    layout: {
      visibility: "none",
      "text-field": ["get", "name_fr"],
      "text-size": ["interpolate", ["linear"], ["zoom"], minzoom, 10, maxzoom, 13],
      "text-font": ["Noto Sans Regular"],
      "text-max-width": 9,
      "symbol-placement": "point",
    },
    paint: {
      "text-color": "#263238",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
      "text-halo-blur": 0.4,
    },
  }, beforeId);
}

function addInsThematicAdminLevel(
  map: Map,
  level: AdminLevel,
  minzoom: number,
  maxzoom: number,
  beforeId: string,
) {
  const source = `stage2-${level}`;
  const sourceLayer = `stage2-${level === "governorate" ? "governorates" : level === "delegation" ? "delegations" : "imadas"}`;

  map.addLayer(
    {
      id: `ins-${level}-fill`,
      type: "fill",
      source,
      "source-layer": sourceLayer,
      minzoom,
      maxzoom,
      layout: { visibility: "none" },
      paint: {
        "fill-color": "transparent",
        "fill-opacity": 0.8,
        "fill-outline-color": "rgba(30, 64, 175, 0.5)",
      },
    },
    beforeId,
  );
}

function addSelectionAdminLevel(map: Map, level: AdminLevel) {

  const source = `stage2-${level}`;
  const sourceLayer = `stage2-${level === "governorate" ? "governorates" : level === "delegation" ? "delegations" : "imadas"}`;

  map.addLayer({
    id: `${level}-selected`,
    type: "line",
    source,
    "source-layer": sourceLayer,
    paint: {
      "line-color": "#9a3412",
      "line-width": 4,
    },
    filter: ["==", ["get", "code"], ""],
  });
}

function deriveAdminState(states: Record<AdminLevel, LoadState>): LoadState {
  const values = Object.values(states);
  if (values.includes("failed")) return "failed";
  if (values.every((state) => state === "ready")) return "ready";
  return "pending";
}

export function buildAdminInspection(detail: AdminDetail, insData: InsValuesData | null): InspectedFeature {
  const compatibleEvidence = insData?.source_admin_level === detail.admin_level ? insData : null;
  const statistic = compatibleEvidence?.values[detail.code];
  const hasStatistic = compatibleEvidence !== null && statistic !== undefined;
  const properties: InspectedFeature["properties"] = {
    "Code administratif": detail.code,
    "Niveau": adminLevelFr(detail.admin_level),
    "Nom français": detail.name_fr,
    "Nom arabe": detail.name_ar ?? "—",
    "Unité parente": detail.parent?.name_fr ?? "Aucune (niveau national)",
    "Sous-unités directes": `${detail.children.length}`,
    "État de la géométrie": detail.geometry_status,
    "Source géométrique": "Jeu de données 2022 fourni",
    "Autorité géométrique": "Dérivée provisoire",
  };

  if (hasStatistic) {
    properties[insLabelFr(compatibleEvidence.indicator.id, compatibleEvidence.indicator.label)] = formatInsValue(statistic, compatibleEvidence.unit);
    properties["Source statistique"] = "INS RGPH 2024";
    properties["Autorité statistique"] = "Officielle — Tunisie";
    properties["Année de référence"] = compatibleEvidence.reference_year;
    properties["Granularité statistique"] = adminLevelFr(compatibleEvidence.source_admin_level);
  } else if (insData) {
    properties["Donnée active"] = `Non disponible au niveau ${adminLevelFr(detail.admin_level)}`;
    properties["Granularité disponible"] = adminLevelFr(insData.source_admin_level);
  }

  return {
    id: detail.code,
    title: detail.name_fr,
    featureType: levelLabel(detail.admin_level),
    dataset: hasStatistic ? `${insLabelFr(compatibleEvidence.indicator.id, compatibleEvidence.indicator.label)} (INS RGPH 2024)` : "Limites administratives provisoires",
    source: hasStatistic ? "INS RGPH 2024" : "Jeu de données 2022 fourni",
    versionDate: hasStatistic ? `${compatibleEvidence.reference_year}` : "2022",
    authority: hasStatistic ? "official_tunisia" : "provisional_derived",
    geometryStatus: detail.geometry_status,
    parentCode: detail.parent?.code ?? null,
    children: detail.children.map((child) => ({
      code: child.code,
      name: child.name_fr,
      level: levelLabel(child.admin_level),
    })),
    properties,
  };
}

async function probeAdminSource(martinUrl: string, level: AdminLevel): Promise<LoadState> {
  try {
    const response = await fetch(`${martinUrl}/${adminProbeTiles[level]}`);
    if (!response.ok) return "failed";
    return (await response.arrayBuffer()).byteLength > 20 ? "ready" : "failed";
  } catch {
    return "failed";
  }
}
