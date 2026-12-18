export interface RuntimeConfig {
  apiUrl: string;
  martinUrl: string;
  rasterUrl: string;
  satelliteUrl: string;
  /** MapLibre style for the Plan basemap: a same-origin path (self-hosted) or an https URL. */
  basemapStyleUrl: string;
  diagnosticEnabled: boolean;
}

export const DEFAULT_BASEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

function basemapStyleUrl(value: string | undefined): string {
  // nginx leaves unset template variables as literal `${NAME}`; treat as unset.
  const candidate = value?.trim();
  if (!candidate || candidate.startsWith("${")) return DEFAULT_BASEMAP_STYLE_URL;
  if (candidate.startsWith("/") && !candidate.startsWith("//")) return candidate;
  if (candidate.startsWith("https://")) return candidate;
  throw new Error("basemapStyleUrl must be a same-origin absolute path or an https URL");
}

/** True when the Plan basemap is served by this Smart CapEx host (no third-party requests). */
export function isSelfHostedBasemap(styleUrl: string): boolean {
  return styleUrl.startsWith("/") && !styleUrl.startsWith("//");
}

function sameOriginPath(value: string, name: string): string {
  if (!value.startsWith("/") || value.startsWith("//")) {
    throw new Error(`${name} must be a same-origin absolute path`);
  }
  return value.replace(/\/$/, "");
}

export function getRuntimeConfig(): RuntimeConfig {
  const config = window.__SMART_CAPEX_CONFIG__ ?? {};
  return {
    apiUrl: sameOriginPath(config.apiUrl ?? import.meta.env.VITE_API_URL ?? "/api", "apiUrl"),
    martinUrl: sameOriginPath(
      config.martinUrl ?? import.meta.env.VITE_MARTIN_URL ?? "/tiles/vector",
      "martinUrl",
    ),
    rasterUrl: sameOriginPath(
      config.rasterUrl ?? import.meta.env.VITE_RASTER_URL ?? "/tiles/raster",
      "rasterUrl",
    ),
    satelliteUrl: sameOriginPath(
      config.satelliteUrl ?? import.meta.env.VITE_SATELLITE_URL ?? "/tiles/satellite",
      "satelliteUrl",
    ),
    basemapStyleUrl: basemapStyleUrl(config.basemapStyleUrl ?? import.meta.env.VITE_BASEMAP_STYLE_URL),
    diagnosticEnabled: config.diagnosticEnabled ?? import.meta.env.DEV,
  };
}
