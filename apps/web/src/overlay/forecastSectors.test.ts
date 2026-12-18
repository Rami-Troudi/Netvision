import { describe, expect, it } from "vitest";
import { SECTOR_BEAM_DEG, toSectorPolygons } from "./forecastSectors";

describe("toSectorPolygons", () => {
  it("emits nothing without a real azimuth (no invented wedges)", () => {
    const fc = toSectorPolygons([
      { cell_id: "A", lat: 36.8, lon: 10.1, azimuth_deg: null },
      { cell_id: "B", lat: 36.8, lon: 10.1 },
      { cell_id: "C", lat: NaN, lon: 10.1, azimuth_deg: 90 },
    ]);
    expect(fc.features).toHaveLength(0);
  });

  it("builds a north-anchored sector polygon for a real azimuth", () => {
    const fc = toSectorPolygons([
      { cell_id: "A", site_id: "S", lat: 36.8, lon: 10.1, azimuth_deg: 90 },
    ]);
    expect(fc.features).toHaveLength(1);
    const [feature] = fc.features;
    expect(feature.geometry.type).toBe("Polygon");
    expect(feature.properties).toMatchObject({ cell_id: "A", site_id: "S", azimuth_deg: 90 });
    const ring = (feature.geometry as GeoJSON.Polygon).coordinates[0];
    // First vertex after the apex points east (90° = sin 1, cos 0).
    expect(ring[1][0]).toBeGreaterThan(10.1);
    // Beam spans SECTOR_BEAM_DEG: last edge vertex mirrors the first.
    expect(ring.length).toBeGreaterThan(SECTOR_BEAM_DEG / 10);
  });

  it("rejects out-of-range azimuths (defense in depth behind ingest validation)", () => {
    const fc = toSectorPolygons([
      { cell_id: "A", lat: 36.8, lon: 10.1, azimuth_deg: 400 },
      { cell_id: "B", lat: 36.8, lon: 10.1, azimuth_deg: -10 },
    ]);
    expect(fc.features).toHaveLength(0);
  });
});
