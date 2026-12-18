import type { AdminLevel } from "./types/admin";
import type { LoadState, OverlayState } from "./types/overlay";

export type TerritorialCameraPolicy = "fit" | "preserve";

export const TERRITORIAL_CAMERA_POLICY: Record<
  "search" | "navigation" | "mapClick" | "territoryDoubleClick",
  TerritorialCameraPolicy
> = {
  search: "fit",
  navigation: "fit",
  mapClick: "preserve",
  territoryDoubleClick: "preserve",
};

export const ADMIN_SELECTION_PRIORITY: readonly AdminLevel[] = ["imada", "delegation", "governorate"];

export const ADMIN_SELECTION_OVERLAYS: readonly {
  id: string;
  level: AdminLevel;
  min: number;
  max: number;
  fillLayerId: string;
  lineLayerId: string;
}[] = [
  { id: "admin-imadas", level: "imada", min: 8, max: 24, fillLayerId: "imada-fill", lineLayerId: "imada-line" },
  { id: "admin-delegations", level: "delegation", min: 5, max: 24, fillLayerId: "delegation-fill", lineLayerId: "delegation-line" },
  { id: "admin-governorates", level: "governorate", min: 0, max: 24, fillLayerId: "governorate-fill", lineLayerId: "governorate-line" },
];

export interface AdminSelectionState {
  overlay: OverlayState;
  adminLoadState: LoadState;
  layerVisible: boolean;
}

export function resolveActiveAdminSelectionLevel(
  states: Record<string, AdminSelectionState>,
  zoom: number,
): AdminLevel | null {
  return ADMIN_SELECTION_PRIORITY.find((level) => {
    const candidate = ADMIN_SELECTION_OVERLAYS.find((item) => item.level === level);
    if (!candidate) return false;
    const state = states[candidate.id];
    return Boolean(
      state?.overlay.visible
      && state.layerVisible
      && (state.adminLoadState === "ready" || state.adminLoadState === "rendered")
      && zoom >= candidate.min
      && zoom < candidate.max,
    );
  }) ?? null;
}

export function selectionLevelAtZoom(zoom: number): AdminLevel {
  return zoom < 6 ? "governorate" : zoom < 9 ? "delegation" : "imada";
}
