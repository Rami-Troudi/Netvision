import { describe, expect, it } from "vitest";
import { STAGE4_OVERLAYS, isOverlayAvailable, isZoomInRange, getZoomBandLabel } from "./registry";
import { TECHNICAL_POINT_FIXTURE, TECHNICAL_VECTOR_FIXTURE } from "./fixtures";

describe("Stage 4 Overlay Registry", () => {
  it("defines all Phase 1 & Phase 2 overlay layers with valid metadata", () => {
    expect(STAGE4_OVERLAYS.length).toBeGreaterThanOrEqual(10);

    const ids = STAGE4_OVERLAYS.map((o) => o.id);
    expect(ids).toContain("admin-governorates");
    expect(ids).toContain("admin-delegations");
    expect(ids).toContain("admin-imadas");
    expect(ids).toContain("technical-vector-fixture");
    expect(ids).toContain("technical-raster-fixture");
    expect(ids).toContain("technical-point-fixture");

    // Phase 2 layers
    expect(ids).toContain("ins-rgph2024");
    expect(ids).toContain("ghsl-pop-2025");
    expect(ids).toContain("ghsl-builts-2025");
    expect(ids).toContain("ghsl-smod-2025");
    expect(ids).toContain("esa-worldcover-2021");
    expect(ids).toContain("copernicus-elevation");
    expect(ids).toContain("copernicus-hillshade");

    for (const overlay of STAGE4_OVERLAYS) {
      expect(overlay.id).toBeTruthy();
      expect(overlay.name).toBeTruthy();
      expect(overlay.group).toBeTruthy();
      expect(overlay.renderer).toMatch(/deck-point|deck-mvt|maplibre-vector|maplibre-raster/);
      expect(overlay.orderGroup).toBeTruthy();
      expect(overlay.provenance.authority).toBeTruthy();
    }
  });

  it("verifies Phase 2 dataset contracts and authority classifications", () => {
    const ins = STAGE4_OVERLAYS.find((o) => o.id === "ins-rgph2024")!;
    expect(ins.provenance.authority).toBe("official_tunisia");

    const pop = STAGE4_OVERLAYS.find((o) => o.id === "ghsl-pop-2025")!;
    expect(pop.provenance.authority).toBe("modelled_global");

    const smod = STAGE4_OVERLAYS.find((o) => o.id === "ghsl-smod-2025")!;
    expect(smod.provenance.authority).toBe("modelled_global");
    expect(smod.legend?.kind).toBe("categorical");

    const wc = STAGE4_OVERLAYS.find((o) => o.id === "esa-worldcover-2021")!;
    expect(wc.provenance.authority).toBe("remote_sensing");
    expect(wc.legend?.kind).toBe("categorical");

    const copDem = STAGE4_OVERLAYS.find((o) => o.id === "copernicus-elevation")!;
    expect(copDem.provenance.authority).toBe("remote_sensing");
    expect(copDem.deferredReason).toBeUndefined();
    expect(copDem.provenance.acquisitionStatus).toBe("acquired");

    const hillshade = STAGE4_OVERLAYS.find((o) => o.id === "copernicus-hillshade")!;
    expect(hillshade.deferredReason).toBeUndefined();
    expect(hillshade.provenance.acquisitionStatus).toBe("acquired");
  });

  it("evaluates scale-aware zoom ranges correctly", () => {
    const gov = STAGE4_OVERLAYS.find((o) => o.id === "admin-governorates")!;
    expect(isZoomInRange(4, gov)).toBe(true);
    expect(isZoomInRange(8, gov)).toBe(true);
    expect(isZoomInRange(23, gov)).toBe(true);

    const deleg = STAGE4_OVERLAYS.find((o) => o.id === "admin-delegations")!;
    expect(isZoomInRange(4, deleg)).toBe(false);
    expect(isZoomInRange(5, deleg)).toBe(true);
    expect(isZoomInRange(7, deleg)).toBe(true);
    expect(isZoomInRange(11, deleg)).toBe(true);

    const imada = STAGE4_OVERLAYS.find((o) => o.id === "admin-imadas")!;
    expect(isZoomInRange(7, imada)).toBe(false);
    expect(isZoomInRange(8, imada)).toBe(true);
    expect(isZoomInRange(10, imada)).toBe(true);

    expect(getZoomBandLabel(0, 7)).toBe("National (z0-7)");
    expect(getZoomBandLabel(6, 10)).toBe("Régional (z6-10)");
    expect(getZoomBandLabel(9, 24)).toBe("Local (z9+)");
  });

  it("keeps only the national administrative context visible by default", () => {
    const governorates = STAGE4_OVERLAYS.find((o) => o.id === "admin-governorates")!;
    const delegations = STAGE4_OVERLAYS.find((o) => o.id === "admin-delegations")!;
    const imadas = STAGE4_OVERLAYS.find((o) => o.id === "admin-imadas")!;

    expect(governorates.defaultVisible).toBe(true);
    expect(delegations.defaultVisible).toBe(false);
    expect(imadas.defaultVisible).toBe(false);
  });

  it("verifies raster render configuration and colormap contracts", () => {
    const pop = STAGE4_OVERLAYS.find((o) => o.id === "ghsl-pop-2025")!;
    expect(pop.rasterRender?.colormap_name).toBeUndefined();
    expect(pop.rasterRender?.legend_range).toEqual([0, 60]);
    expect(pop.rasterRender?.nodata).toBe(-200);
    expect(Array.isArray(pop.rasterRender?.colormap)).toBe(true);
    expect(Array.isArray(pop.rasterRender?.colormap) && pop.rasterRender.colormap[0]).toEqual([
      [0, 0.000000001],
      [0, 0, 0, 0],
    ]);

    const builts = STAGE4_OVERLAYS.find((o) => o.id === "ghsl-builts-2025")!;
    expect(builts.rasterRender?.colormap_name).toBe("oranges");
    expect(builts.rasterRender?.rescale).toEqual([0, 1100]);

    const smod = STAGE4_OVERLAYS.find((o) => o.id === "ghsl-smod-2025")!;
    expect(smod.rasterRender?.resampling).toBe("nearest");
    const smodColormap = smod.rasterRender?.colormap;
    expect(smodColormap && !Array.isArray(smodColormap) ? smodColormap["30"] : undefined).toBe("#d90429");
    expect(smodColormap && !Array.isArray(smodColormap) ? smodColormap["10"] : undefined).toBe("#0077b6");

    const wc = STAGE4_OVERLAYS.find((o) => o.id === "esa-worldcover-2021")!;
    expect(wc.rasterRender?.resampling).toBe("nearest");
    const worldCoverColormap = wc.rasterRender?.colormap;
    expect(worldCoverColormap && !Array.isArray(worldCoverColormap) ? worldCoverColormap["10"] : undefined).toBe("#006400");
    expect(wc.legend?.items?.length).toBe(11);
  });

  it("contains neutral technical point and vector fixtures", () => {
    expect(TECHNICAL_POINT_FIXTURE.length).toBeGreaterThanOrEqual(40);
    const pt1 = TECHNICAL_POINT_FIXTURE.find((s) => s.id === "FIX-PT-001");
    expect(pt1).toBeDefined();
    expect(pt1?.nodeClass).toBe("Class A");
    expect(pt1?.coordinates).toEqual([10.1815, 36.8005]);

    expect(TECHNICAL_VECTOR_FIXTURE.features.length).toBeGreaterThanOrEqual(4);
    const areaA = TECHNICAL_VECTOR_FIXTURE.features[0];
    expect(areaA.properties.name).toContain("Technical Fixture Area A");
  });

  it("verifies GHS-POP terminology and unit specifications", () => {
    const pop = STAGE4_OVERLAYS.find((o) => o.id === "ghsl-pop-2025")!;
    expect(pop.name).toContain("Répartition de la population");
    expect(pop.name).not.toContain("Densité");
    expect(pop.legend?.title).toContain("Répartition de la population");
    expect(pop.legend?.title).not.toContain("Densité");
    expect(pop.legend?.unit).toBe("habitants/cellule");

    const builts = STAGE4_OVERLAYS.find((o) => o.id === "ghsl-builts-2025")!;
    expect(builts.name).toContain("Surface bâtie");
    expect(builts.legend?.unit).toBe("m²/cell");
  });

  it("synchronizes continuous legend gradients with TiTiler named colormaps", async () => {
    const { TITILER_COLORMAP_GRADIENTS } = await import("./registry");
    expect(TITILER_COLORMAP_GRADIENTS.blues).toBeDefined();

    expect(TITILER_COLORMAP_GRADIENTS.blues[0]).toBe("#f7fbff");
    expect(TITILER_COLORMAP_GRADIENTS.blues[TITILER_COLORMAP_GRADIENTS.blues.length - 1]).toBe("#08306b");

    expect(TITILER_COLORMAP_GRADIENTS.oranges).toBeDefined();
    expect(TITILER_COLORMAP_GRADIENTS.oranges[0]).toBe("#fff5eb");
    expect(TITILER_COLORMAP_GRADIENTS.oranges[TITILER_COLORMAP_GRADIENTS.oranges.length - 1]).toBe("#7f2704");

    expect(TITILER_COLORMAP_GRADIENTS.gray).toEqual(["#000000", "#ffffff"]);
    expect(TITILER_COLORMAP_GRADIENTS.terrain).toBeDefined();
  });

  it("ensures synthetic point fixture and scientific evidence are default OFF", () => {
    const pt = STAGE4_OVERLAYS.find((o) => o.id === "technical-point-fixture")!;
    expect(pt.defaultVisible).toBe(false);

    const pop = STAGE4_OVERLAYS.find((o) => o.id === "ghsl-pop-2025")!;
    expect(pop.defaultVisible).toBe(false);

    const builts = STAGE4_OVERLAYS.find((o) => o.id === "ghsl-builts-2025")!;
    expect(builts.defaultVisible).toBe(false);

    const smod = STAGE4_OVERLAYS.find((o) => o.id === "ghsl-smod-2025")!;
    expect(smod.defaultVisible).toBe(false);

    const wc = STAGE4_OVERLAYS.find((o) => o.id === "esa-worldcover-2021")!;
    expect(wc.defaultVisible).toBe(false);
  });
});

describe("isOverlayAvailable", () => {
  it("hides synthetic validation fixtures outside diagnostics", () => {
    const fixtures = STAGE4_OVERLAYS.filter((overlay) => overlay.provenance.status === "synthetic");
    expect(fixtures.length).toBeGreaterThan(0);
    for (const overlay of fixtures) {
      expect(isOverlayAvailable(overlay, false)).toBe(false);
      expect(isOverlayAvailable(overlay, true)).toBe(true);
    }
  });

  it("keeps governed evidence available in the normal workspace", () => {
    const evidence = STAGE4_OVERLAYS.filter((overlay) => overlay.provenance.status !== "synthetic");
    expect(evidence.every((overlay) => isOverlayAvailable(overlay, false))).toBe(true);
  });
});
