export interface RuntimeConfig {
  apiUrl: string;
  martinUrl: string;
  rasterUrl: string;
  satelliteUrl: string;
  diagnosticEnabled: boolean;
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
    diagnosticEnabled: config.diagnosticEnabled ?? import.meta.env.DEV,
  };
}
