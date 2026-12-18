import { describe, expect, it } from "vitest";
import {
  congestionBand,
  congestionColor,
  FORECAST_CONGESTION_COLORS,
  toSitePinsGeoJSON,
} from "./forecastCongestion";

describe("congestionBand", () => {
  it("uses the lab thresholds (green < 70, amber 70–85, red ≥ 85)", () => {
    expect(congestionBand(0)).toBe("low");
    expect(congestionBand(69.9)).toBe("low");
    expect(congestionBand(70)).toBe("watch");
    expect(congestionBand(85)).toBe("critical");
    expect(congestionBand(120)).toBe("critical");
  });

  it("maps missing values to unknown", () => {
    expect(congestionBand(null)).toBe("unknown");
    expect(congestionBand(undefined)).toBe("unknown");
    expect(congestionBand(NaN)).toBe("unknown");
  });
});

describe("congestionColor", () => {
  it("resolves every band to its color", () => {
    expect(congestionColor(10)).toBe(FORECAST_CONGESTION_COLORS.low);
    expect(congestionColor(80)).toBe(FORECAST_CONGESTION_COLORS.watch);
    expect(congestionColor(95)).toBe(FORECAST_CONGESTION_COLORS.critical);
    expect(congestionColor(null)).toBe(FORECAST_CONGESTION_COLORS.unknown);
  });
});

describe("toSitePinsGeoJSON", () => {
  it("emits one pin per site colored by worst forecast tier", () => {
    const fc = toSitePinsGeoJSON([
      { site_id: "DEMO_0000", lat: 36.894, lon: 10.1664, worst_tier_forecast: "P0", cells: 3 },
      { site_id: "BAD", lat: NaN, lon: 10 },
    ]);
    expect(fc.features).toHaveLength(1);
    const [feature] = fc.features;
    expect(feature.id).toBe("DEMO_0000");
    expect(feature.properties).toMatchObject({
      site_id: "DEMO_0000",
      worst_tier_forecast: "P0",
      cells: 3,
      color: FORECAST_CONGESTION_COLORS.critical,
    });
  });
});
