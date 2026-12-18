import type maplibregl from "maplibre-gl";
import type { Camera3DTransitionOptions, ViewMode2D3D } from "./types";

export const DEFAULT_3D_PITCH = 50;
export const DEFAULT_3D_BEARING = -8;
export const MAX_ALLOWED_PITCH = 70;

export function configureCameraForMode(map: maplibregl.Map, mode: ViewMode2D3D = "3d"): void {
  try {
    map.setMaxPitch(mode === "3d" ? MAX_ALLOWED_PITCH : 0);
    if (mode === "3d") {
      map.dragRotate?.enable();
      map.touchPitch?.enable();
    } else {
      map.dragRotate?.disable();
      map.touchPitch?.disable();
    }
    if (map.keyboard) map.keyboard.enable();
  } catch (err) {
    console.warn("Failed to configure camera constraints:", err);
  }
}

export function transitionTo3D(map: maplibregl.Map, options?: Camera3DTransitionOptions): void {
  configureCameraForMode(map, "3d");
  const targetPitch = options?.pitch ?? DEFAULT_3D_PITCH;
  const currentBearing = map.getBearing();
  const targetBearing = options?.bearing ?? currentBearing;
  const duration = options?.duration ?? 800;

  map.easeTo({
    pitch: targetPitch,
    bearing: targetBearing,
    duration,
    essential: true,
  });
}

export function transitionTo2D(map: maplibregl.Map, options?: { duration?: number }): void {
  const duration = options?.duration ?? 600;

  map.easeTo({
    pitch: 0,
    bearing: map.getBearing(),
    duration,
    essential: true,
  });

  let finalized = false;
  const finalize = () => {
    if (finalized) return;
    finalized = true;
    map.off?.("moveend", finalize);
    configureCameraForMode(map, "2d");
  };
  map.on?.("moveend", finalize);
  setTimeout(finalize, duration + 100);
}
