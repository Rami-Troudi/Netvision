import { describe, expect, it } from "vitest";
import { RASTER_STACK_CONFIG, resolveRasterTileRequest } from "./rasterLayers";

const stack = RASTER_STACK_CONFIG["ghsl-pop-2025"];

describe("resolveRasterTileRequest", () => {
  it("uses the static fixture artifact for unpublished rasters", () => {
    const request = resolveRasterTileRequest("technical-raster-fixture", { name: "Fixture" }, RASTER_STACK_CONFIG["technical-raster-fixture"], undefined, false);
    expect(request).toEqual({ ok: true, artifactId: "stage1-quadrants-cog-v1", queryParams: "", preparedMaxZoom: 18 });
  });

  it("refuses published rasters without an artifact", () => {
    expect(resolveRasterTileRequest("ghsl-pop-2025", { name: "Pop" }, stack, { artifact_id: "" }, true))
      .toEqual({ ok: false, message: "Identifiant d’artefact invalide pour Pop" });
  });

  it("builds a rescaled continuous request capped at the prepared zoom", () => {
    const request = resolveRasterTileRequest("ghsl-pop-2025", { name: "Pop" }, stack, {
      artifact_id: "a1", prepared_zoom_range: [0, 12], render_metadata: { rescale: [0, 500], nodata: -200 },
    }, true);
    expect(request).toEqual({ ok: true, artifactId: "a1", preparedMaxZoom: 12, queryParams: "&rescale=0,500&colormap_name=blues&resampling=bilinear&nodata=-200" });
  });

  it("encodes categorical palettes with nearest resampling and rejects empty ones", () => {
    const ok = resolveRasterTileRequest("esa-worldcover-2021", { name: "WC", legend: { kind: "categorical" } }, stack, {
      artifact_id: "wc", render_metadata: { colormap: { "10": "#006400" } },
    }, true);
    expect(ok.ok && ok.queryParams.startsWith("&resampling=nearest&colormap=")).toBe(true);
    expect(resolveRasterTileRequest("esa-worldcover-2021", { name: "WC", legend: { kind: "categorical" } }, stack, { artifact_id: "wc", render_metadata: { colormap: {} } }, true).ok).toBe(false);
  });

  it("reports missing continuous rendering metadata instead of throwing", () => {
    expect(resolveRasterTileRequest("ghsl-pop-2025", { name: "Pop" }, stack, { artifact_id: "a1", render_metadata: null }, true))
      .toEqual({ ok: false, message: "Plage de valeurs invalide pour Pop" });
  });
});
