import type { FilterValue } from "./filters";
import type { GpuFilterState, MapMode, PopulationDotUnit, RenderingQualityProfile } from "../types/overlay";
import type { NetworkFilterState } from "../types/network";
import { normalizePopulationDotUnit } from "../types/overlay";
import { DEFAULT_NETWORK_FILTERS } from "../overlay/networkFilters";

export const WORKSPACE_SCHEMA_VERSION = 9;
export const SAVED_VIEWS_STORAGE_KEY = "smart-capex.saved-map-views.v9";
export const LEGACY_SAVED_VIEWS_STORAGE_KEYS = [
  "smart-capex.saved-map-views.v8",
  "smart-capex.saved-map-views.v7",
  "smart-capex.saved-map-views.v6",
  "smart-capex.saved-map-views.v5",
  "smart-capex.saved-map-views.v4",
  "smart-capex.named-map-views.v2",
] as const;

export interface MapCameraState {
  longitude: number;
  latitude: number;
  zoom: number;
  bearing: number;
  pitch: number;
}
export interface PersistedFilterState {
  id: string;
  enabled: boolean;
  configuredValue: FilterValue;
}


export interface SavedMapViewSnapshot {
  camera: MapCameraState;
  basemap: "plan" | "satellite";
  mapMode: MapMode;
  viewMode3D: "2d" | "3d";
  selectedIndicatorId?: string;
  compareMode: boolean;
  taskMode: "visualiser" | "inspecter";
  selectedTerritoryCode?: string;
  filters: PersistedFilterState[];
  visibleLayers: string[];
  opacities: Record<string, number>;
  enabledFilterIds: string[];
  populationDotUnit: PopulationDotUnit;
  networkSitesVisible: boolean;
  networkClusteringEnabled: boolean;
  networkCoverageVisible: boolean;
  coverageMode: "network" | "sites";
  coverageOpacity: number;
  networkFilters?: NetworkFilterState;
  networkSnapshotMonth?: string | null;
  renderingProfile: RenderingQualityProfile;
  relief3d: boolean;
  gpuFilters?: GpuFilterState;
  selectedSiteId?: string;
}

export interface SavedMapView extends SavedMapViewSnapshot {
  id: string;
  name: string;
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedMapWorkspace {
  version: typeof WORKSPACE_SCHEMA_VERSION;
  views: SavedMapView[];
  activeViewId?: string;
}

export const DEFAULT_CAMERA: MapCameraState = {
  longitude: 9.55, latitude: 34.1, zoom: 5.2, bearing: 0, pitch: 0,
};

export const DEFAULT_GPU_FILTERS: GpuFilterState = {
  technologyRange: [0, 31],
  statusRange: [0, 15],
  utilizationRange: [0, 100],
  capacityRange: [0, 1_000_000],
  priorityRange: [0, 5],
};

function validCamera(candidate: unknown): MapCameraState {
  if (!candidate || typeof candidate !== "object") return DEFAULT_CAMERA;
  const value = candidate as Partial<MapCameraState>;
  const longitude = Number(value.longitude);
  const latitude = Number(value.latitude);
  const zoom = Number(value.zoom);
  return {
    longitude: Number.isFinite(longitude) && longitude >= -180 && longitude <= 180 ? longitude : DEFAULT_CAMERA.longitude,
    latitude: Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 ? latitude : DEFAULT_CAMERA.latitude,
    zoom: Number.isFinite(zoom) && zoom >= 0 && zoom <= 22 ? zoom : DEFAULT_CAMERA.zoom,
    bearing: Number.isFinite(Number(value.bearing)) ? Number(value.bearing) : 0,
    pitch: Number.isFinite(Number(value.pitch)) && Number(value.pitch) >= 0 && Number(value.pitch) <= 85 ? Number(value.pitch) : 0,
  };
}

function validFilterValue(candidate: unknown): FilterValue | null {
  if (typeof candidate === "boolean" || typeof candidate === "string") return candidate;
  if (Array.isArray(candidate) && candidate.every((item) => typeof item === "string")) return candidate as string[];
  if (Array.isArray(candidate) && candidate.length === 2 && candidate.every((item) => typeof item === "number" && Number.isFinite(item))) {
    return [candidate[0] as number, candidate[1] as number];
  }
  return null;
}

function recoverNetworkFilters(candidate: unknown): NetworkFilterState {
  if (!candidate || typeof candidate !== "object") return { ...DEFAULT_NETWORK_FILTERS };
  const value = candidate as Partial<NetworkFilterState>;
  const themes = ["none", "technology", "status", "transmission_type", "vendor"];
  const theme = themes.includes(String(value.theme)) ? value.theme as NetworkFilterState["theme"] : DEFAULT_NETWORK_FILTERS.theme;
  // Workspace v8 intentionally keeps only the cartographic theme. Deprecated
  // snapshot dates, free-text queries, and detailed inventory filters are
  // reset rather than silently continuing to affect the map.
  return { ...DEFAULT_NETWORK_FILTERS, theme };
}

function recoverView(candidate: unknown, overlayIds?: ReadonlySet<string>): SavedMapView | null {
  if (!candidate || typeof candidate !== "object") return null;
  const value = candidate as Partial<SavedMapView>;
  if (typeof value.id !== "string" || typeof value.name !== "string" || !value.name.trim()) return null;
  const now = new Date(0).toISOString();
  const cam = validCamera(value.camera);
  const is3D = value.viewMode3D === "3d" || cam.pitch > 15;
  const visibleLayers = Array.isArray(value.visibleLayers)
    ? value.visibleLayers.filter((item): item is string => typeof item === "string" && (!overlayIds || overlayIds.has(item)))
    : [];
  const opacities = value.opacities && typeof value.opacities === "object"
    ? Object.fromEntries(Object.entries(value.opacities).filter(([id, opacity]) => (!overlayIds || overlayIds.has(id)) && typeof opacity === "number" && opacity >= 0 && opacity <= 1))
    : {};
  const recoveredBasemap = value.basemap === "satellite" ? "satellite" : "plan";
  const recoveredMapMode = value.mapMode === "territory" || value.mapMode === "satellite" || value.mapMode === "plan"
    ? value.mapMode
    : recoveredBasemap;
  const filters = Array.isArray(value.filters)
    ? value.filters.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const filter = item as Partial<PersistedFilterState>;
      const configuredValue = validFilterValue(filter.configuredValue);
      return typeof filter.id === "string" && typeof filter.enabled === "boolean" && configuredValue !== null
        ? [{ id: filter.id, enabled: filter.enabled, configuredValue }]
        : [];
    })
    : [];
  const gpuFilters = value.gpuFilters && typeof value.gpuFilters === "object" ? value.gpuFilters as GpuFilterState : undefined;
  return {
    id: value.id,
    name: value.name.trim().slice(0, 80),
    favorite: value.favorite === true,
    createdAt: typeof value.createdAt === "string" ? value.createdAt : now,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : now,
    camera: cam,
    basemap: recoveredBasemap,
    mapMode: recoveredMapMode,
    viewMode3D: is3D ? "3d" : "2d",
    taskMode: value.taskMode === "inspecter" ? "inspecter" : "visualiser",
    selectedIndicatorId: typeof value.selectedIndicatorId === "string" ? value.selectedIndicatorId : undefined,
    compareMode: value.compareMode === true,
    selectedTerritoryCode: typeof value.selectedTerritoryCode === "string" ? value.selectedTerritoryCode : undefined,
    visibleLayers,
    opacities,
    filters,
    enabledFilterIds: Array.isArray(value.enabledFilterIds) ? value.enabledFilterIds.filter((item): item is string => typeof item === "string") : filters.filter((filter) => filter.enabled).map((filter) => filter.id),
    populationDotUnit: normalizePopulationDotUnit(Number(value.populationDotUnit)),
    networkSitesVisible: value.networkSitesVisible !== false,
    networkClusteringEnabled: value.networkClusteringEnabled !== false,
    networkCoverageVisible: value.networkCoverageVisible !== false,
    coverageMode: value.coverageMode === "sites" ? "sites" : "network",
    coverageOpacity: typeof value.coverageOpacity === "number" && value.coverageOpacity >= 0 && value.coverageOpacity <= 1 ? value.coverageOpacity : 0.65,
    networkFilters: value.networkFilters && typeof value.networkFilters === "object" ? recoverNetworkFilters(value.networkFilters) : undefined,
    networkSnapshotMonth: typeof value.networkSnapshotMonth === "string" && /^\d{4}-\d{2}$/.test(value.networkSnapshotMonth) ? value.networkSnapshotMonth : null,
    renderingProfile: value.renderingProfile === "performance" || value.renderingProfile === "quality" ? value.renderingProfile : "balanced",
    relief3d: value.relief3d === true,
    gpuFilters,
    selectedSiteId: typeof value.selectedSiteId === "string" ? value.selectedSiteId : undefined,
  };
}

export function recoverWorkspace(raw: string | null, options?: { overlayIds?: ReadonlySet<string> }): PersistedMapWorkspace {
  if (!raw) return { version: WORKSPACE_SCHEMA_VERSION, views: [] };
  try {
    const candidate = JSON.parse(raw) as { views?: unknown[]; activeViewId?: unknown };
    const views = Array.isArray(candidate.views)
      ? candidate.views.map((view) => recoverView(view, options?.overlayIds)).filter((view): view is SavedMapView => view !== null)
      : [];
    const activeViewId = typeof candidate.activeViewId === "string" && views.some((view) => view.id === candidate.activeViewId)
      ? candidate.activeViewId
      : undefined;
    return { version: WORKSPACE_SCHEMA_VERSION, views, activeViewId };
  } catch {
    return { version: WORKSPACE_SCHEMA_VERSION, views: [] };
  }
}

export function readWorkspace(storage?: Storage): PersistedMapWorkspace {
  let target: Storage | undefined = storage;
  if (!target && typeof window !== "undefined") {
    try {
      target = window.localStorage;
    } catch {
      return { version: WORKSPACE_SCHEMA_VERSION, views: [] };
    }
  }
  if (!target) return { version: WORKSPACE_SCHEMA_VERSION, views: [] };
  for (const key of [SAVED_VIEWS_STORAGE_KEY, ...LEGACY_SAVED_VIEWS_STORAGE_KEYS]) {
    try {
      const raw = target.getItem(key);
      if (raw !== null) return recoverWorkspace(raw);
    } catch {
      // A storage error must not prevent the map from loading.
    }
  }
  return { version: WORKSPACE_SCHEMA_VERSION, views: [] };
}

export function writeWorkspace(workspace: PersistedMapWorkspace, storage?: Storage): void {
  const target = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!target) return;
  try {
    target.setItem(SAVED_VIEWS_STORAGE_KEY, JSON.stringify({ ...workspace, version: WORKSPACE_SCHEMA_VERSION }));
  } catch {
    // Saved views are an enhancement; storage quota/private-mode errors are non-fatal.
  }
}

export function viewSnapshot(view: SavedMapView): SavedMapViewSnapshot {
  return {
    camera: view.camera,
    basemap: view.basemap,
    mapMode: view.mapMode,
    viewMode3D: view.viewMode3D,
    selectedIndicatorId: view.selectedIndicatorId,
    compareMode: view.compareMode,
    taskMode: view.taskMode,
    selectedTerritoryCode: view.selectedTerritoryCode,
    filters: view.filters,
    visibleLayers: view.visibleLayers,
    opacities: view.opacities,
    enabledFilterIds: view.enabledFilterIds,
    populationDotUnit: view.populationDotUnit,
    networkSitesVisible: view.networkSitesVisible,
    networkClusteringEnabled: view.networkClusteringEnabled,
    networkCoverageVisible: view.networkCoverageVisible,
    coverageMode: view.coverageMode,
    coverageOpacity: view.coverageOpacity,
    networkFilters: view.networkFilters,
    networkSnapshotMonth: view.networkSnapshotMonth ?? null,
    renderingProfile: view.renderingProfile,
    relief3d: view.relief3d,
    gpuFilters: view.gpuFilters,
    selectedSiteId: view.selectedSiteId,
  };
}

export function viewSnapshotsEqual(left: SavedMapViewSnapshot | SavedMapView, right: SavedMapViewSnapshot | SavedMapView): boolean {
  const normalize = (candidate: SavedMapViewSnapshot | SavedMapView): SavedMapViewSnapshot =>
    "id" in candidate ? viewSnapshot(candidate) : candidate;
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

export function encodeMapLink(camera: MapCameraState, options: { basemap: SavedMapView["basemap"]; taskMode: SavedMapView["taskMode"]; viewMode3D?: "2d" | "3d"; territory?: string }): string {
  const query = new URLSearchParams({
    lat: camera.latitude.toFixed(5), lon: camera.longitude.toFixed(5), z: camera.zoom.toFixed(2),
    fond: options.basemap, mode: options.taskMode,
  });
  if (options.viewMode3D === "3d" || camera.pitch > 15) query.set("mode3d", "1");
  if (camera.bearing !== 0) query.set("bearing", camera.bearing.toFixed(1));
  if (camera.pitch !== 0) query.set("pitch", camera.pitch.toFixed(1));
  if (options.territory) query.set("territoire", options.territory);
  return `?${query.toString()}`;
}

export function decodeMapLink(search: string): { camera: MapCameraState; basemap: SavedMapView["basemap"]; taskMode: SavedMapView["taskMode"]; viewMode3D?: "2d" | "3d"; territory?: string } | null {
  const query = new URLSearchParams(search);
  if (!query.has("lat") || !query.has("lon") || !query.has("z")) return null;
  const bearing = Number(query.get("bearing") ?? 0);
  const pitch = Number(query.get("pitch") ?? 0);
  const camera = validCamera({
    latitude: query.get("lat"),
    longitude: query.get("lon"),
    zoom: query.get("z"),
    bearing: Number.isFinite(bearing) ? bearing : 0,
    pitch: Number.isFinite(pitch) ? pitch : 0,
  });
  if (camera.latitude !== Number(query.get("lat")) || camera.longitude !== Number(query.get("lon")) || camera.zoom !== Number(query.get("z"))) return null;
  const fond = query.get("fond");
  const is3D = query.get("mode3d") === "1" || camera.pitch > 15;
  return {
    camera,
    basemap: fond === "satellite" ? "satellite" : "plan",
    viewMode3D: is3D ? "3d" : "2d",
    taskMode: query.get("mode") === "inspecter" ? "inspecter" : "visualiser",
    territory: query.get("territoire") || undefined,
  };
}

export class MapNavigationHistory {
  private entries: MapCameraState[] = [];
  private index = -1;

  push(camera: MapCameraState): void {
    const previous = this.entries[this.index];
    if (previous && Math.abs(previous.longitude - camera.longitude) < 0.0005
      && Math.abs(previous.latitude - camera.latitude) < 0.0005
      && Math.abs(previous.zoom - camera.zoom) < 0.1
      && Math.abs(previous.pitch - camera.pitch) < 1.0) return;
    this.entries = this.entries.slice(0, this.index + 1);
    this.entries.push(camera);
    this.index = this.entries.length - 1;
  }

  back(): MapCameraState | null {
    if (this.index <= 0) return null;
    this.index -= 1;
    return this.entries[this.index];
  }

  forward(): MapCameraState | null {
    if (this.index >= this.entries.length - 1) return null;
    this.index += 1;
    return this.entries[this.index];
  }
}
