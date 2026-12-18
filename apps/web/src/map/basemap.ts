import type { StyleSpecification } from "maplibre-gl";
import { isSelfHostedBasemap } from "../config";
import { recordTelemetry } from "../telemetry";

// Plan/Satellite basemap providers and the startup placeholder style.

export const satelliteProvider = {
  id: "esri-world-imagery",
  name: "Esri World Imagery",
  attribution: "Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community",
  minzoom: 0,
  maxzoom: 23,
} as const;

export const STARTUP_BASEMAP_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    { id: "background", type: "background", paint: { "background-color": "#f8fafc" } },
  ],
};
export function basemapProviderLabel(styleUrl: string): string {
  return isSelfHostedBasemap(styleUrl) ? "Fond Plan local (OpenMapTiles)" : "OpenFreeMap Liberty";
}

export async function loadBasemapStyle(styleUrl: string): Promise<StyleSpecification> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 4_000);
  try {
    const response = await fetch(styleUrl, { signal: controller.signal });
    if (!response.ok) throw new Error(`Fond de carte indisponible (${response.status})`);
    return await response.json() as StyleSpecification;
  } catch (error) {
    recordTelemetry("map.basemap-failed", {
      reason: error instanceof Error ? error.message : "style request failed",
      provider: basemapProviderLabel(styleUrl),
    });
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

/** Source id of the loaded OpenMapTiles-schema basemap, if any. */
export function basemapSourceId(map: { getSource: (id: string) => unknown }): "openmaptiles" | "openfreemap" | null {
  return map.getSource("openmaptiles") ? "openmaptiles" : map.getSource("openfreemap") ? "openfreemap" : null;
}

export function isBasemapSource(sourceId: string | undefined): boolean {
  return sourceId === "openmaptiles" || sourceId === "openfreemap";
}
