import type { MapMode } from "../types/overlay";

// Legacy per-browser map preferences (distinct from named saved views).

export const MAP_PREFERENCES_STORAGE_KEY = "smart-capex.map-preferences.v2";
const LEGACY_MAP_PREFERENCES_STORAGE_KEY = "smart-capex.map-preferences.v1";
export const ANALYTICAL_OVERLAY_IDS = new Set([
  "ins-rgph2024", "ghsl-pop-2025", "ghsl-pop-dots-2025", "ghsl-builts-2025", "ghsl-smod-2025",
  "esa-worldcover-2021", "copernicus-elevation", "copernicus-hillshade", "overture-buildings",
]);

export type StoredPreferences = {
  selectedIndicatorId?: string;
  mapMode?: MapMode;
  compareMode?: boolean;
  overlays?: Record<string, { visible: boolean; opacity: number }>;
};

export function readPreferences(): StoredPreferences {
  try {
    const raw = localStorage.getItem(MAP_PREFERENCES_STORAGE_KEY)
      ?? localStorage.getItem(LEGACY_MAP_PREFERENCES_STORAGE_KEY)
      ?? "{}";
    return JSON.parse(raw) as StoredPreferences;
  } catch {
    return {};
  }
}

export function writePreferences(preferences: StoredPreferences): void {
  localStorage.setItem(MAP_PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
}
