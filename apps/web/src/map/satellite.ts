import type { Map } from "maplibre-gl";
import { readSatellitePreflight, writeSatellitePreflight } from "../satellitePreflight";
import { satelliteProvider } from "./basemap";

export const SATELLITE_SOURCE_ID = "satellite-context--source";

export interface SatellitePreflightResult {
  contentType: string;
  payloadBytes: number;
  /** True when a verification from this browser session was reused. */
  cached: boolean;
}

/**
 * Verify the same-origin satellite proxy returns a credible image tile before
 * any satellite layer is added. Throws a user-facing French message on failure.
 */
export async function verifySatellitePreflight(satelliteUrl: string): Promise<SatellitePreflightResult> {
  const cachedPreflight = readSatellitePreflight(satelliteUrl);
  let contentType = cachedPreflight?.contentType ?? "";
  let payloadBytes = cachedPreflight?.payloadBytes ?? 0;
  if (!cachedPreflight) {
    const preflight = await fetch(`${satelliteUrl}/6/25/33`, { cache: "no-store" });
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
      url: satelliteUrl,
      verifiedAt: Date.now(),
      contentType,
      payloadBytes,
    });
  }
  return { contentType, payloadBytes, cached: Boolean(cachedPreflight) };
}

/** Add (or re-show) the satellite raster below the analytical rasters. Returns its source id. */
export function showSatelliteLayer(map: Map, satelliteUrl: string): string {
  const sourceId = SATELLITE_SOURCE_ID;
  if (!map.getSource(sourceId)) {
    map.addSource(sourceId, {
      type: "raster",
      tiles: [`${satelliteUrl}/{z}/{y}/{x}`],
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
  return sourceId;
}
