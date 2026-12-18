import type maplibregl from "maplibre-gl";

export const TERRAIN_SOURCE_ID = "terrain-dem-source";
export const DEFAULT_TERRAIN_ARTIFACT_ID = "stage4-copdem-terrain-rgb-v1";
export const TERRAIN_BOUNDS: [number, number, number, number] = [7.4, 30.1, 11.7, 37.6];

export function getTerrainTileUrl(rasterBaseUrl?: string, artifactId = DEFAULT_TERRAIN_ARTIFACT_ID): string {
  const baseUrl = rasterBaseUrl && rasterBaseUrl.trim().length > 0 ? rasterBaseUrl : "/tiles/raster";
  return `${baseUrl}/cog/tiles/WebMercatorQuad/{z}/{x}/{y}.png?artifact=${artifactId}&resampling=nearest`;
}

export function installTerrainSource(map: maplibregl.Map, rasterBaseUrl?: string): void {
  if (map.getSource(TERRAIN_SOURCE_ID)) return;
  const tileUrl = getTerrainTileUrl(rasterBaseUrl);
  map.addSource(TERRAIN_SOURCE_ID, {
    type: "raster-dem",
    tiles: [tileUrl],
    tileSize: 256,
    bounds: TERRAIN_BOUNDS,
    maxzoom: 14,
    encoding: "mapbox",
  });
}

export function enableTerrain(map: maplibregl.Map, rasterBaseUrl?: string, exaggeration = 1.0): boolean {
  try {
    installTerrainSource(map, rasterBaseUrl);
    map.setTerrain({
      source: TERRAIN_SOURCE_ID,
      exaggeration: Math.max(0.1, Math.min(3.0, exaggeration)),
    });
    return true;
  } catch (err) {
    console.warn("Failed to enable 3D terrain on map:", err);
    return false;
  }
}

export function disableTerrain(map: maplibregl.Map): void {
  try {
    map.setTerrain(null);
  } catch (err) {
    console.warn("Failed to disable 3D terrain on map:", err);
  }
}

export function isTerrainActive(map: maplibregl.Map): boolean {
  try {
    const terrain = map.getTerrain();
    return Boolean(terrain && terrain.source === TERRAIN_SOURCE_ID);
  } catch {
    return false;
  }
}
