import { describe, expect, it } from "vitest";
import type { RasterEvidenceSummary } from "../types/overlay";
import { inspectableRaster, interpretRasterPoint } from "./rasterInspection";

function metadata(overlay_id: string, nodata?: number): RasterEvidenceSummary {
  return {
    overlay_id, artifact_id: "artifact", dataset_id: "dataset", name: overlay_id, group: "test",
    status: "available", published: true, authority_category: "remote_sensing", version_epoch: "2025",
    resolution: "100 m", render_metadata: { nodata },
  };
}

describe("scientific raster inspection", () => {
  it("keeps a valid zero distinct from nodata", () => {
    const population = interpretRasterPoint(metadata("ghsl-pop-2025", -200), { coordinates: [10, 36], values: [0] });
    expect(population.nodata).toBe(false);
    expect(population.displayValue).toContain("0 habitant");
    const missing = interpretRasterPoint(metadata("ghsl-pop-2025", -200), { coordinates: [10, 36], values: [-200] });
    expect(missing.nodata).toBe(true);
    expect(missing.displayValue).toBe("Pas de donnée");
  });

  it("labels categorical rasters and excludes hillshade measurements", () => {
    expect(interpretRasterPoint(metadata("ghsl-smod-2025"), { coordinates: [10, 36], values: [30] }).displayValue).toBe("Centre urbain");
    expect(interpretRasterPoint(metadata("esa-worldcover-2021"), { coordinates: [10, 36], values: [50] }).displayValue).toBe("Bâti");
    expect(inspectableRaster(metadata("copernicus-hillshade"))).toBe(false);
  });
});
