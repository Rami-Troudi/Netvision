import type { Map } from "maplibre-gl";

import type { AppTheme } from "../theme";
import type { MapMode } from "../types/overlay";

/**
 * Map colours from the Orange Design System web guidelines: core black and
 * white dominate, functional greys draw secondary structure, and orange is
 * kept for the selection highlight (#F16E00 on light, #FF7900 on dark).
 */
export interface OrangeMapPalette {
  surface: "light" | "dark";
  background: string;
  canvas: string;
  mask: string;
  maskOpacity: number;
  national: string;
  governorate: string;
  delegation: string;
  imada: string;
  selection: string;
  label: string;
  labelHalo: string;
  focusScrim: string;
  focusScrimOpacity: number;
  focusHalo: string;
}

/**
 * Plan always shows the light OpenFreeMap basemap and Satellite is dark
 * imagery, so their boundaries follow the basemap. The plain Territoire view
 * follows the app theme.
 */
export function mapSurface(mode: MapMode, theme: AppTheme): "light" | "dark" {
  if (mode === "satellite") return "dark";
  if (mode === "plan") return "light";
  return theme;
}

export function orangeMapPalette(mode: MapMode, theme: AppTheme): OrangeMapPalette {
  const surface = mapSurface(mode, theme);
  if (surface === "light") {
    return {
      surface,
      background: "#ffffff",
      canvas: "#ffffff",
      mask: mode === "territory" ? "#eeeeee" : "#ffffff",
      maskOpacity: mode === "territory" ? 1 : 0.55,
      national: "#000000",
      governorate: "#000000",
      delegation: "#666666",
      imada: "#999999",
      selection: "#f16e00",
      label: "#000000",
      labelHalo: "#ffffff",
      focusScrim: mode === "territory" ? "#eeeeee" : "#ffffff",
      focusScrimOpacity: mode === "territory" ? 0.86 : 0.42,
      focusHalo: "#ffffff",
    };
  }
  return {
    surface,
    background: "#141414",
    canvas: "#141414",
    mask: "#000000",
    maskOpacity: mode === "territory" ? 1 : 0.5,
    national: "#ffffff",
    governorate: "#ffffff",
    delegation: "#999999",
    imada: "#666666",
    selection: "#ff7900",
    label: "#ffffff",
    labelHalo: "#000000",
    focusScrim: mode === "territory" ? "#141414" : "#000000",
    focusScrimOpacity: mode === "territory" ? 0.86 : 0.5,
    focusHalo: "#000000",
  };
}

/** Ground colour of the Plan basemap, under its own layers. */
export const PLAN_GROUND = "#f8fafc";

const ADMIN_LEVELS = ["governorate", "delegation", "imada"] as const;

/** Repaints the base map layers that exist; missing layers are skipped. */
export function applyOrangeMapPalette(map: Map, mode: MapMode, theme: AppTheme): OrangeMapPalette {
  const palette = orangeMapPalette(mode, theme);
  const paint = (layer: string, property: string, value: unknown) => {
    if (map.getLayer(layer)) map.setPaintProperty(layer, property, value);
  };
  // The view that was left may have painted the ground in its own colour.
  const ground = mode === "territory" ? palette.background : PLAN_GROUND;
  for (const layer of map.getStyle().layers ?? []) {
    if (layer.type === "background") paint(layer.id, "background-color", ground);
  }
  paint("territory-canvas-fill", "fill-color", palette.canvas);
  paint("tunisia-mask-fill", "fill-color", palette.mask);
  paint("tunisia-mask-fill", "fill-opacity", palette.maskOpacity);
  paint("tunisia-national-outline", "line-color", palette.national);
  for (const level of ADMIN_LEVELS) {
    paint(`${level}-line`, "line-color", palette[level]);
    paint(`${level}-fill`, "fill-color", palette[level]);
    paint(`${level}-selected`, "line-color", palette.selection);
    paint(`${level}-label`, "text-color", palette.label);
    paint(`${level}-label`, "text-halo-color", palette.labelHalo);
  }
  paint("territory-focus-scrim", "fill-color", palette.focusScrim);
  paint("territory-focus-scrim", "fill-opacity", palette.focusScrimOpacity);
  paint("territory-focus-halo", "line-color", palette.focusHalo);
  paint("territory-focus-outline", "line-color", palette.selection);
  return palette;
}
