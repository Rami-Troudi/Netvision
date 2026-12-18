// Forecast congestion helpers (pure, unit-tested).
// Thresholds mirror the forecast lab: green < 70, amber 70–85, red ≥ 85.

export type CongestionBand = "low" | "watch" | "critical" | "unknown";

export const FORECAST_CONGESTION_COLORS: Record<CongestionBand, string> = {
  low: "#16a34a",
  watch: "#f59e0b",
  critical: "#dc2626",
  unknown: "#9ca3af",
};

export function congestionBand(peakPct: number | null | undefined): CongestionBand {
  if (peakPct === null || peakPct === undefined || Number.isNaN(peakPct)) return "unknown";
  if (peakPct >= 85) return "critical";
  if (peakPct >= 70) return "watch";
  return "low";
}

export function congestionColor(peakPct: number | null | undefined): string {
  return FORECAST_CONGESTION_COLORS[congestionBand(peakPct)];
}

// Deterministic tiers (no probabilities anywhere in the stack).
// Pin color rule (worst-cell-wins): P0 red > P1 amber > OK green > unknown gray.
export function tierColor(tier: string | null | undefined): string {
  if (tier === "P0") return FORECAST_CONGESTION_COLORS.critical;
  if (tier === "P1") return FORECAST_CONGESTION_COLORS.watch;
  if (tier === "OK" || tier === "ok") return FORECAST_CONGESTION_COLORS.low;
  return FORECAST_CONGESTION_COLORS.unknown;
}

export interface ForecastSitePin {
  site_id: string;
  lat: number;
  lon: number;
  worst_tier_forecast?: string | null;
  worst_tier_now?: string | null;
  cells?: number;
  placeholder?: boolean;
}

export function toSitePinsGeoJSON(pins: ForecastSitePin[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: pins
      .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))
      .map((s) => ({
        type: "Feature" as const,
        id: s.site_id,
        geometry: { type: "Point" as const, coordinates: [s.lon, s.lat] },
        properties: {
          site_id: s.site_id,
          worst_tier_forecast: s.worst_tier_forecast ?? null,
          worst_tier_now: s.worst_tier_now ?? null,
          cells: s.cells ?? null,
          placeholder: s.placeholder ?? false,
          color: tierColor(s.worst_tier_forecast ?? s.worst_tier_now),
        },
      })),
  };
}
