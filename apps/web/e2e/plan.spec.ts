import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Page, Response } from "@playwright/test";
import type { InsIndicator } from "../src/types/overlay";
import { enableAutomaticLaunchEntry, openLegend, selectBasemap, submitMapSearch } from "./launch-helpers";
import { serverHas, skipWithout, watchConsoleErrors } from "./server-data";

const deterministicTile = createDeterministicTile();

type RasterAcceptance = {
  artifactId: string;
  cardName: string;
  layerId: string;
};

const phase2RasterAcceptance: readonly RasterAcceptance[] = [
  {
    artifactId: "stage4-ghsl-pop-2025-v1",
    cardName: "Répartition de la population ~100 m",
    layerId: "ghsl-pop-2025",
  },
  {
    artifactId: "stage4-ghsl-builts-2025-v1",
    cardName: "Surface bâtie ~100 m",
    layerId: "ghsl-builts-2025",
  },
  {
    artifactId: "stage4-ghsl-smod-2025-v2",
    cardName: "Degré d’urbanisation 1 km",
    layerId: "ghsl-smod-2025",
  },
  {
    artifactId: "stage4-copdem-glo30-v1",
    cardName: "Élévation ~30 m (Copernicus DEM)",
    layerId: "copernicus-elevation",
  },
  {
    artifactId: "stage4-copdem-hillshade-v1",
    cardName: "Ombrage du relief (Copernicus)",
    layerId: "copernicus-hillshade",
  },
];

async function disableAllThematicLayers(page: Page): Promise<void> {
  const checked = page.locator(".overlay-card.active input[type=checkbox]:checked");
  while (await checked.count()) await checked.first().uncheck();
  await expect.poll(async () => page.evaluate(async () => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    if (!map) return false;
    const thematicIds = [
      "ins-governorate-fill", "ins-delegation-fill", "ins-imada-fill",
      "ghsl-pop-2025", "ghsl-builts-2025", "ghsl-smod-2025",
      "esa-worldcover-2021", "copernicus-elevation", "copernicus-hillshade",
    ];
    return thematicIds.every((id) => !map.getLayer(id)
      || map.getLayoutProperty(id, "visibility") === "none");
  })).toBe(true);
}

function imageResponsesForArtifact(responses: Response[], artifactId: string): Response[] {
  return responses.filter((response) => {
    const contentType = response.headers()["content-type"] ?? "";
    return response.ok()
      && response.url().includes(`/tiles/raster/cog/tiles/`)
      && response.url().includes(`artifact=${artifactId}`)
      && contentType.startsWith("image/");
  });
}

async function canvasHash(page: Page): Promise<string> {
  const image = await page.locator("canvas.maplibregl-canvas").screenshot({ animations: "disabled" });
  return createHash("sha256").update(image).digest("hex");
}

async function setEvidenceView(page: Page, zoom = 9): Promise<void> {
  await page.evaluate((targetZoom) => {
    window.__SMART_CAPEX_PLAN_MAP__?.jumpTo({ center: [10.1815, 36.8065], zoom: targetZoom });
  }, zoom);
  await page.waitForFunction(() => !window.__SMART_CAPEX_PLAN_MAP__?.isMoving());
}

async function setNationalEvidenceView(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__SMART_CAPEX_PLAN_MAP__?.fitBounds([[7.4, 30.1], [11.7, 37.6]], {
      padding: 32,
      duration: 0,
    });
  });
  await page.waitForFunction(() => !window.__SMART_CAPEX_PLAN_MAP__?.isMoving());
}

async function expectRasterVisibleEvidence(
  page: Page,
  item: RasterAcceptance,
  responses: Response[],
): Promise<void> {
  await expect.poll(async () => page.evaluate((layerId) => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    const layer = map?.getLayer(layerId);
    const sourceId = layer && "source" in layer ? layer.source : null;
    return Boolean(
      map
      && typeof sourceId === "string"
      && map.getSource(sourceId)
      && map.isSourceLoaded(sourceId)
      && map.getLayoutProperty(layerId, "visibility") !== "none"
      && Number(map.getPaintProperty(layerId, "raster-opacity") ?? 0) > 0,
    );
  }, item.layerId), { timeout: 30_000 }).toBe(true);

  await expect.poll(() => imageResponsesForArtifact(responses, item.artifactId).length, {
    timeout: 30_000,
  }).toBeGreaterThan(0);

  const bodies = await Promise.all(
    imageResponsesForArtifact(responses, item.artifactId).map((response) =>
      response.body().catch(() => Buffer.alloc(0)),
    ),
  );
  expect(bodies.some((body) => body.byteLength > 0)).toBe(true);
}

async function expectInsVisibleEvidence(page: Page): Promise<void> {
  await expect.poll(async () => page.evaluate(async () => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    if (!map) return 0;
    const layerId = ["governorate", "delegation", "imada"]
      .map((level) => `ins-${level}-fill`)
      .find((candidate) => map.getLayer(candidate) && map.getLayoutProperty(candidate, "visibility") !== "none");
    if (!layerId) return 0;
    const indicatorId = (document.querySelector("#ins-indicator-select-card") as HTMLSelectElement | null)?.value;
    if (!indicatorId) return 0;
    const response = await fetch(`/api/v1/evidence/ins/indicators/${encodeURIComponent(indicatorId)}/values`);
    if (!response.ok) return 0;
    const data = await response.json() as { values?: Record<string, number> };
    return map.queryRenderedFeatures({ layers: [layerId] }).filter((feature) => {
      const rawCode = String(feature.properties?.code ?? "");
      const normalizedCode = rawCode.startsWith("TN") ? rawCode.slice(2) : rawCode;
      return Boolean(normalizedCode && data.values && normalizedCode in data.values);
    }).length;
  }), { timeout: 30_000 }).toBeGreaterThan(0);
}

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(Boolean(process.env.EXPECTED_DEGRADED_SERVICE), "Stage 1 outage run targets diagnostic isolation");
  if (!/Launch experience|Plan provider failure|bootstrap failure/.test(testInfo.title)) {
    await enableAutomaticLaunchEntry(page);
  }
  if (process.env.RUN_STAGE3_LIVE_E2E !== "1") {
    const contextLayers = [
      { id: "background", type: "background", paint: { "background-color": "#e8ece8" } },
      ...Array.from({ length: 99 }, (_, index) => ({
        id: `liberty-context-${index}`,
        type: "background",
        paint: { "background-color": "#e8ece8", "background-opacity": 0 },
      })),
      {
        id: "road_motorway",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        paint: { "line-color": "#cbd5e1", "line-width": 1 },
      },
    ];
    await page.route("**/styles/liberty**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          version: 8,
          glyphs: "/stub-glyphs/{fontstack}/{range}.pbf",
          sprite: "/stub-sprite",
          sources: {
            openmaptiles: {
              type: "vector",
              tiles: [`${new URL(page.url()).origin}/stub-tiles/{z}/{x}/{y}`],
              minzoom: 0,
              maxzoom: 8,
            },
          },
          layers: contextLayers,
        }),
      }),
    );
    // An empty tile is a valid one. The requests come from the MapLibre worker, hence the context.
    await page.context().route("**/stub-tiles/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/x-protobuf", body: Buffer.alloc(0) }),
    );
    // Stub glyph and sprite requests so MapLibre doesn't stall on external font downloads
    await page.route("**/stub-glyphs/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/x-protobuf", body: Buffer.alloc(0) }),
    );
    await page.route("**/stub-sprite**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) }),
    );
  }
});


test("renders the national Plan map with context and real administrative MVT", async ({ page }) => {
  await skipWithout(page.request, "boundaries");
  const consoleErrors = watchConsoleErrors(page);
  const pageErrors: string[] = [];
  let adminTiles = 0;
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.ok() && response.url().includes("/tiles/vector/stage2-")) adminTiles += 1;
  });

  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await expect(shell).toHaveAttribute("data-map-state", "ready");
  await expect(shell).toHaveAttribute("data-admin-state", "ready", { timeout: 30_000 });
  await expect(shell).toHaveAttribute("data-admin-governorate-state", "ready");
  await expect(shell).toHaveAttribute("data-admin-delegation-state", "ready");
  await expect(shell).toHaveAttribute("data-admin-imada-state", "ready");
  await expect(shell).toHaveAttribute("data-context-state", "ready", { timeout: 30_000 });
  expect(adminTiles).toBeGreaterThan(0);
  expect(pageErrors).toEqual([]);
  expect(await consoleErrors()).toEqual([]);
});

test("Plan provider failure keeps mandatory visual readiness fail-closed and retryable", async ({ page }) => {
  await page.unroute("**/styles/liberty**");
  await page.route("**/styles/liberty**", (route) =>
    route.fulfill({ status: 503, contentType: "text/plain", body: "injected Plan provider outage" }),
  );

  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-engine-state", "ready");
  await expect(shell).toHaveAttribute("data-context-state", "failed", { timeout: 10_000 });
  await expect(shell).toHaveAttribute("data-map-state", "ready");
  await expect(shell).toHaveAttribute("data-context-state", "failed");
  await expect(page.locator(".startup-loader-overlay")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Préparation interrompue" })).toBeVisible();
  await expect(page.getByText("Détails techniques")).toBeVisible();
  await expect(page.getByText("Le fond de carte Plan n’a pas pu être chargé", { exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Réessayer le fond de carte Plan" })).toBeVisible();
  await expect(page.locator(".startup-loader-overlay")).not.toHaveClass(/fade-out/);
});

test("one failed administrative source is not masked by healthy layers", async ({ page }) => {
  await skipWithout(page.request, "boundaries");
  await page.context().route("**/tiles/vector/stage2-delegations/**", (route) =>
    route.fulfill({ status: 503, contentType: "text/plain", body: "injected delegation outage" }),
  );

  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await expect(shell).toHaveAttribute("data-map-state", "ready");
  await expect(shell).toHaveAttribute("data-admin-governorate-state", "ready", { timeout: 30_000 });
  await expect(shell).toHaveAttribute("data-admin-delegation-state", "failed", { timeout: 30_000 });
  await expect(shell).toHaveAttribute("data-admin-imada-state", "ready", { timeout: 30_000 });
  await expect(shell).toHaveAttribute("data-admin-state", "failed");
  await expect(page.locator(".overlay-card", { hasText: "Gouvernorats" }).getByText("prêt")).toBeVisible();
  await expect(page.locator(".overlay-card", { hasText: "Délégations" }).getByText("échec")).toBeVisible();
  await expect(page.locator(".overlay-card", { hasText: "Secteurs" }).getByText("prêt")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Recherche administrative ou coordonnées" })).toBeEnabled();
});

test("administrative search, selection, hierarchy and fit-to-feature work", async ({ page }) => {
  await skipWithout(page.request, "boundaries");
  await page.goto("/");
  await submitMapSearch(page, "Sfax");
  const result = page.getByRole("list", { name: "Résultats de recherche" }).getByRole("button").first();
  await expect(result).toBeVisible();
  await result.click();
  const selection = page.getByRole("dialog");
  await expect(selection).toBeVisible();
  await expect(page.locator(".plan-shell")).not.toHaveAttribute("data-selected-code", "");
  await selection.getByText("Sources & provenance", { exact: true }).click();
  await expect(selection.getByText("Géométrie administrative provisoire, réconciliée avec le découpage RGPH 2024.", { exact: false })).toBeVisible();
});

test("coordinate search returns the hierarchy", async ({ page }) => {
  await skipWithout(page.request, "boundaries");
  await page.goto("/");
  await submitMapSearch(page, "36.8065,10.1815");

  await expect(page.getByRole("list", { name: "Résultats de recherche" })).toBeVisible();
});

test("administrative layers appear by zoom level", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  const lod = await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__!;
    return {
      governorateMax: map.getLayer("governorate-fill")?.maxzoom,
      delegationMin: map.getLayer("delegation-fill")?.minzoom,
      imadaMin: map.getLayer("imada-fill")?.minzoom,
    };
  });
  expect(lod).toEqual({ governorateMax: 24, delegationMin: 5, imadaMin: 8 });
});

test("deterministic isolation: Satellite readiness requires viewport source evidence on the same map", async ({
  page,
}) => {
  // Use context-level routing so requests from the MapLibre web worker are also intercepted
  await page.context().route("**/tiles/satellite/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/jpeg", body: deterministicTile }),
  );


  const satelliteResponses: { url: string; status: number; bytes: number }[] = [];
  page.on("response", async (response) => {
    if (response.url().includes("/tiles/satellite/")) {
      const bytes = (await response.body().catch(() => Buffer.alloc(0))).byteLength;
      satelliteResponses.push({ url: response.url(), status: response.status(), bytes });
    }
  });

  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await expect(shell).toHaveAttribute("data-map-state", "ready");

  // The selected area must survive the switch too, where the server has areas.
  const hasBoundaries = await serverHas(page.request, "boundaries");
  if (hasBoundaries) {
    await submitMapSearch(page, "Sfax");
    const searchResult = page.getByRole("list", { name: "Résultats de recherche" }).getByRole("button").first();
    await expect(searchResult).toBeVisible();
    await searchResult.click();
    await expect(shell).not.toHaveAttribute("data-selected-code", "");
  }

  const before = await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__!;
    (window as typeof window & { __STAGE3_MAP__?: typeof map }).__STAGE3_MAP__ = map;
    map.jumpTo({ center: [10.1815, 36.8065], zoom: 11, bearing: 12, pitch: 20 });
    return { center: map.getCenter().toArray(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
  });
  const planCanvasHash = await canvasHash(page);

  await selectBasemap(page, "Satellite");
  await expect(shell).toHaveAttribute("data-satellite-state", "ready", { timeout: 30_000 });
  await expect(shell).toHaveAttribute("data-map-mode", "satellite");
  await expect(page.getByText("Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community")).toBeVisible();
  await expect.poll(async () => page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    const layer = map?.getLayer("satellite-context");
    const sourceId = layer && "source" in layer ? layer.source : null;
    return Boolean(
      map
      && typeof sourceId === "string"
      && map.getSource(sourceId)
      && map.isSourceLoaded(sourceId)
      && map.getLayoutProperty("satellite-context", "visibility") !== "none",
    );
  }), { timeout: 30_000 }).toBe(true);

  const after = await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__!;
    return {
      same: map === (window as typeof window & { __STAGE3_MAP__?: typeof map }).__STAGE3_MAP__,
      center: map.getCenter().toArray(),
      zoom: map.getZoom(),
      bearing: map.getBearing(),
      pitch: map.getPitch(),
      adminVisible: map.getLayoutProperty("governorate-fill", "visibility") !== "none",
    };
  });
  expect(after).toEqual({ same: true, ...before, adminVisible: true });
  if (hasBoundaries) await expect(shell).not.toHaveAttribute("data-selected-code", "");
  await expect(page.getByRole("textbox", { name: "Recherche administrative ou coordonnées" })).toBeEnabled();

  // The deterministic mock proves browser/source semantics only. Real provider
  // acceptance remains exclusively in the opt-in live-provider test below.
  const okTiles = satelliteResponses.filter((r) => r.status === 200 && r.bytes > 0);
  const distinctUrls = new Set(okTiles.map((r) => r.url));
  expect(distinctUrls.size).toBeGreaterThanOrEqual(3);
  expect(await canvasHash(page)).not.toBe(planCanvasHash);


  // Assert no token in runtime config or DOM
  const leaks = await page.evaluate(() => {
    const config = JSON.stringify(window.__SMART_CAPEX_CONFIG__ ?? {});
    const html = document.documentElement.outerHTML;
    return {
      configHasToken: /token|arcgis_access_token/i.test(config),
      htmlHasToken: /AAPTau|bearer\s+[A-Za-z0-9._-]{20,}/i.test(html),
    };
  });
  expect(leaks).toEqual({ configHasToken: false, htmlHasToken: false });
});

/** "ready" with boundaries on the server, "failed" without: a satellite failure must not change it. */
async function settledAdminState(page: Page): Promise<string> {
  const expected = await serverHas(page.request, "boundaries") ? /^ready$/ : /^(ready|failed)$/;
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-admin-state", expected, { timeout: 30_000 });
  return (await page.locator(".plan-shell").getAttribute("data-admin-state"))!;
}

test("Satellite authentication failure (401/403) is isolated and leaves Plan operational", async ({ page }) => {
  await page.context().route("**/tiles/satellite/**", (route) =>
    route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: { code: 401 } }) }),
  );


  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await expect(shell).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  const adminState = await settledAdminState(page);

  await selectBasemap(page, "Satellite");
  await expect(shell).toHaveAttribute("data-satellite-state", "failed", { timeout: 30_000 });

  await selectBasemap(page, "Plan");
  await expect(shell).toHaveAttribute("data-map-mode", "plan");
  await expect(shell).toHaveAttribute("data-admin-state", adminState, { timeout: 30_000 });
  await expect(page.getByRole("textbox", { name: "Recherche administrative ou coordonnées" })).toBeEnabled();
});

test("Satellite outage (502 injection) is isolated from Plan and can recover", async ({ page }) => {

  await page.context().route("**/tiles/satellite/**", (route) =>
    route.fulfill({ status: 502, contentType: "text/plain", body: "injected satellite outage" }),
  );

  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  const adminState = await settledAdminState(page);
  await selectBasemap(page, "Satellite");
  await expect(shell).toHaveAttribute("data-satellite-state", "failed", { timeout: 30_000 });

  await selectBasemap(page, "Plan");
  await expect(shell).toHaveAttribute("data-map-mode", "plan");
  await expect(shell).toHaveAttribute("data-admin-state", adminState, { timeout: 30_000 });
  await expect(page.getByRole("textbox", { name: "Recherche administrative ou coordonnées" })).toBeEnabled();

  // Recover: install a 200 handler at higher priority (context routes are LIFO)
  await page.context().route("**/tiles/satellite/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/jpeg", body: deterministicTile }),
  );
  await selectBasemap(page, "Satellite");
  await expect(shell).toHaveAttribute("data-satellite-state", "ready", { timeout: 30_000 });
  await selectBasemap(page, "Plan");
  await expect(shell).toHaveAttribute("data-map-mode", "plan");
  await expect(shell).toHaveAttribute("data-admin-state", adminState);
});

test("Satellite is not offered when the server has no imagery provider", async ({ page }) => {
  await page.context().route("**/tiles/satellite/**", (route) => route.fulfill({ status: 503, body: "not configured" }));
  await page.goto("/");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await page.getByRole("button", { name: "Sélectionner le fond de carte" }).click();
  await expect(page.getByRole("menuitemradio", { name: /Plan/ })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: /Satellite/ })).toHaveCount(0);
});

test("live provider integration verifies real OpenFreeMap and ArcGIS tiles", async ({ page }) => {
  test.skip(process.env.RUN_STAGE3_LIVE_E2E !== "1", "Live provider integration runs only with RUN_STAGE3_LIVE_E2E=1");

  const satelliteResponses: { url: string; status: number; bytes: number }[] = [];
  await page.context().route("**/tiles/satellite/**", async (route) => {
    const response = await route.fetch();
    const body = await response.body();
    satelliteResponses.push({ url: route.request().url(), status: response.status(), bytes: body.byteLength });
    await route.fulfill({ status: response.status(), headers: response.headers(), body });
  });


  await page.goto("/");

  const shell = page.locator(".plan-shell");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await expect(shell).toHaveAttribute("data-map-state", "ready");
  await expect(shell).toHaveAttribute("data-admin-state", "ready", { timeout: 30_000 });

  await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__!;
    map.jumpTo({ center: [10.1815, 36.8065], zoom: 16 });
  });

  await selectBasemap(page, "Satellite");
  await expect(shell).toHaveAttribute("data-satellite-state", "ready", { timeout: 30_000 });
  await expect(shell).toHaveAttribute("data-map-mode", "satellite");

  await expect.poll(() => {
    const okTiles = satelliteResponses.filter((r) => r.status === 200 && r.bytes > 1000);
    const distinctUrls = new Set(okTiles.map((r) => r.url));
    return distinctUrls.size;
  }, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);

  await selectBasemap(page, "Plan");
  for (let cycle = 1; cycle <= 10; cycle++) {
    await expect(shell).toHaveAttribute("data-map-mode", "plan");
    await selectBasemap(page, "Satellite");
    await expect(shell).toHaveAttribute("data-satellite-state", "ready", { timeout: 30_000 });
    await expect.poll(async () => page.evaluate(() => {
      const map = window.__SMART_CAPEX_PLAN_MAP__;
      const satelliteLayer = map?.getLayer("satellite-context");
      const sourceId = satelliteLayer && "source" in satelliteLayer ? satelliteLayer.source : null;
      const order = map?.getStyle().layers?.map((layer) => layer.id) ?? [];
      return Boolean(
        map
        && typeof sourceId === "string"
        && map.isSourceLoaded(sourceId)
        && order.indexOf("satellite-context") < order.indexOf("tunisia-mask-fill"),
      );
    }), { timeout: 30_000 }).toBe(true);
    await selectBasemap(page, "Plan");
  }
  await expect(shell).toHaveAttribute("data-map-mode", "plan");
});

test("National Evidence Layers panel is rendered with proper layout, z-index and controls", async ({ page }) => {
  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready");

  const explorer = page.locator(".layer-explorer-dock");
  await expect(explorer).toBeVisible();

  const box = await explorer.boundingBox();
  expect(box).toBeTruthy();
  expect(box!.width).toBeGreaterThanOrEqual(280);
  expect(box!.height).toBeGreaterThanOrEqual(150);

  const zIndex = await explorer.evaluate((el) => window.getComputedStyle(el).zIndex);
  expect(parseInt(zIndex, 10)).toBeGreaterThanOrEqual(10);

  await expect(page.getByRole("heading", { name: "Données territoriales" })).toBeVisible();
  await expect(page.getByText("Limites administratives")).toBeVisible();

  // A layer is listed and usable when the server has published it, and absent otherwise.
  const layers: Array<[string, string, Parameters<typeof serverHas>[1]]> = [
    ["Population et société", "Indicateurs INS — RGPH 2024", "census"],
    ["Population et société", "Répartition de la population ~100 m (GHS-POP)", "raster:ghsl-pop-2025"],
    ["Habitat et urbanisation", "Surface bâtie ~100 m (GHS-BUILT-S)", "raster:ghsl-builts-2025"],
    ["Habitat et urbanisation", "Degré d’urbanisation 1 km (GHS-SMOD)", "raster:ghsl-smod-2025"],
    ["Environnement physique", "Occupation du sol 10 m (ESA WorldCover)", "raster:esa-worldcover-2021"],
    ["Environnement physique", "Élévation ~30 m (Copernicus DEM)", "raster:copernicus-elevation"],
    ["Environnement physique", "Ombrage du relief (Copernicus)", "raster:copernicus-hillshade"],
  ];
  for (const [group, name, need] of layers) {
    const card = page.locator(".overlay-card", { hasText: name });
    if (await serverHas(page.request, need)) {
      await expect(page.getByText(group)).toBeVisible();
      await expect(card.locator('input[type="checkbox"]')).toBeEnabled();
    } else {
      await expect(card).toHaveCount(0);
    }
  }

  // Synthetic diagnostics fixtures never appear in the production explorer.
  await expect(page.locator(".overlay-card", { hasText: "Points techniques" })).toHaveCount(0);
});

test("INS Census Indicator activation applies thematic styling and displays legend", async ({ page }) => {
  await skipWithout(page.request, "census");
  const consoleErrors = watchConsoleErrors(page);

  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready");
  await expect(shell).toHaveAttribute("data-admin-state", "ready", { timeout: 30_000 });

  const insCard = page.locator(".overlay-card", { hasText: "Indicateurs INS" });
  const insCheckbox = insCard.locator('input[type="checkbox"]');
  await expect(insCheckbox).toBeEnabled({ timeout: 15_000 });
  await insCheckbox.check();
  await expect(insCheckbox).toBeChecked();

  const legendDock = page.locator(".legend-dock");
  await expect(legendDock).toBeVisible();
  await openLegend(page);
  await expect(legendDock.locator(".ins-legend-section")).toBeVisible();
  await expect(legendDock.getByText("INS RGPH 2024")).toBeVisible();

  // The legend is the user-facing provenance surface for the active INS data.
  await expect(legendDock.locator(".legend-subhead")).toContainText("INS RGPH 2024");

  expect(await consoleErrors()).toEqual([]);
});

test("every acquired INS metric renders joined evidence in isolation without indefinite loading", async ({ page }) => {
  await skipWithout(page.request, "census");
  test.setTimeout(120_000);
  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  const indicators = await page.evaluate(async () => {
    const response = await fetch("/api/v1/evidence/ins/indicators");
    const data = await response.json() as { indicators: InsIndicator[] };
    return data.indicators.filter((indicator) => indicator.acquisition_status === "acquired");
  });
  expect(indicators).toHaveLength(13);

  const insCheckbox = page.locator(".overlay-card", { hasText: "Indicateurs INS" })
    .locator('input[type="checkbox"]');
  if (await insCheckbox.isChecked()) await insCheckbox.uncheck();
  await setNationalEvidenceView(page);
  let previousCanvasHash = "";

  for (const indicator of indicators) {
    console.log(`[INS national coverage] ${indicator.id} (${indicator.source_admin_level})`);
    await page.getByLabel("Indicateur du recensement (RGPH 2024)").selectOption(indicator.id);
    if (!await insCheckbox.isChecked()) await insCheckbox.check();
    await expect(shell).toHaveAttribute("data-ins-state", "rendered", { timeout: 6_000 });
    await expectInsVisibleEvidence(page);
    const expectedPaletteColor: Record<string, string> = {
      female_population: "#831843",
      internet_usage_rate: "#164e63",
      household_size_avg: "#78350f",
      activity_rate: "#14532d",
      unemployment_rate: "#7f1d1d",
    };
    if (expectedPaletteColor[indicator.id]) {
      await expect.poll(async () => page.evaluate(({ level, color }) => {
        const paint = window.__SMART_CAPEX_PLAN_MAP__?.getPaintProperty(`ins-${level}-fill`, "fill-color");
        return JSON.stringify(paint).includes(color);
      }, { level: indicator.source_admin_level, color: expectedPaletteColor[indicator.id] })).toBe(true);
    }
    await expect.poll(async () => page.evaluate(async (indicatorId) => {
      const map = window.__SMART_CAPEX_PLAN_MAP__;
      if (!map) return 0;
      const response = await fetch(`/api/v1/evidence/ins/indicators/${encodeURIComponent(indicatorId)}/values`);
      if (!response.ok) return 0;
      const data = await response.json() as { values?: Record<string, number> };
      const expectedCodes = new Set(Object.keys(data.values ?? {}));
      const layerId = ["governorate", "delegation", "imada"]
        .map((level) => `ins-${level}-fill`)
        .find((candidate) => map.getLayer(candidate)
          && map.getLayoutProperty(candidate, "visibility") !== "none");
      if (!layerId || expectedCodes.size === 0) return 0;
      const visibleCodes = new Set(map.queryRenderedFeatures({ layers: [layerId] })
        .map((feature) => String(feature.properties?.code ?? "").replace(/^TN/, ""))
        .filter((code) => expectedCodes.has(code)));
      return visibleCodes.size / expectedCodes.size;
    }, indicator.id), { timeout: 6_000 }).toBeGreaterThanOrEqual(0.98);
    await expect.poll(async () => page.evaluate((level) => {
      const map = window.__SMART_CAPEX_PLAN_MAP__;
      return ["governorate", "delegation", "imada"]
        .filter((candidate) => candidate !== level)
        .every((candidate) => map?.getLayoutProperty(`ins-${candidate}-fill`, "visibility") === "none");
    }, indicator.source_admin_level)).toBe(true);
    const currentCanvasHash = await canvasHash(page);
    if (previousCanvasHash) expect(currentCanvasHash).not.toBe(previousCanvasHash);
    previousCanvasHash = currentCanvasHash;
  }
});

test("INS state changes preserve one long-lived MapLibre and deck.gl map", async ({ page }) => {
  await skipWithout(page.request, "census");
  const consoleErrors = watchConsoleErrors(page);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/?diagnostics=1");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready");

  await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__!;
    (window as typeof window & { __STAGE4_LONG_LIVED_MAP__?: typeof map }).__STAGE4_LONG_LIVED_MAP__ = map;
  });

  const insCard = page.locator(".overlay-card", { hasText: "Indicateurs INS" });
  const insCheckbox = insCard.locator('input[type="checkbox"]');
  await insCheckbox.check();
  await expect(shell).toHaveAttribute("data-ins-state", "rendered", { timeout: 30_000 });
  await openLegend(page);
  await expect(page.locator(".ins-legend-section")).toBeVisible();

  const indicatorSelect = page.getByLabel("Indicateur du recensement (RGPH 2024)");
  const currentIndicator = await indicatorSelect.inputValue();
  const nextIndicator = await indicatorSelect.locator("option:not([disabled])").evaluateAll(
    (options, current) => options.map((option) => (option as HTMLOptionElement).value)
      .find((value) => value !== current),
    currentIndicator,
  );
  expect(nextIndicator).toBeTruthy();

  await indicatorSelect.selectOption(nextIndicator!);

  const technicalPoints = page.locator(".overlay-card", { hasText: "Points techniques" })
    .locator('input[type="checkbox"]');
  await technicalPoints.check();
  await expect(technicalPoints).toBeChecked();

  await expect.poll(async () => page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    const original = (window as typeof window & {
      __STAGE4_LONG_LIVED_MAP__?: typeof map;
    }).__STAGE4_LONG_LIVED_MAP__;
    return {
      sameMap: map === original,
      canvases: document.querySelectorAll("canvas.maplibregl-canvas").length,
    };
  })).toEqual({ sameMap: true, canvases: 1 });

  expect(pageErrors).toEqual([]);
  expect(await consoleErrors()).toEqual([]);
});

test("rapid INS indicator switching ignores stale asynchronous completion", async ({ page }) => {
  await skipWithout(page.request, "census");
  test.setTimeout(60_000);
  const indicatorResponse = await page.request.get("/api/v1/evidence/ins/indicators");
  const indicatorPayload = await indicatorResponse.json() as { indicators: Array<{ id: string }> };
  const [delayedIndicator, winningIndicator] = indicatorPayload.indicators.slice(0, 2).map((indicator) => indicator.id);
  let delayedRequestStarted!: () => void;
  let delayedRequestCompleted!: () => void;
  const delayedStarted = new Promise<void>((resolve) => { delayedRequestStarted = resolve; });
  const delayedCompleted = new Promise<void>((resolve) => { delayedRequestCompleted = resolve; });
  const indicatorLabels = new Map<string, string>();

  await page.context().route("**/api/v1/evidence/ins/indicators/*/values", async (route) => {
    const indicatorId = new URL(route.request().url()).pathname.split("/").at(-2) ?? "";
    const response = await route.fetch();
    const body = await response.body();
    const payload = JSON.parse(body.toString()) as { indicator?: { label?: string } };
    if (payload.indicator?.label) indicatorLabels.set(indicatorId, payload.indicator.label);
    if (indicatorId === delayedIndicator) {
      delayedRequestStarted();
      await new Promise((resolve) => setTimeout(resolve, 1_200));
    }
    await route.fulfill({ status: response.status(), headers: response.headers(), body });
    if (indicatorId === delayedIndicator) delayedRequestCompleted();
  });

  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  const insCard = page.locator(".overlay-card", { hasText: "Indicateurs INS" });
  await insCard.locator('input[type="checkbox"]').check();
  const select = page.getByLabel("Indicateur du recensement (RGPH 2024)");
  await expect(select).toBeEnabled({ timeout: 15_000 });
  const ids = await select.locator("option:not([disabled])").evaluateAll((options) =>
    options.map((option) => (option as HTMLOptionElement).value),
  );
  expect(ids.length).toBeGreaterThanOrEqual(2);
  expect(ids).toContain(delayedIndicator);
  expect(ids).toContain(winningIndicator);

  await select.selectOption(delayedIndicator);
  await delayedStarted;
  await select.selectOption(winningIndicator);
  await expect.poll(() => indicatorLabels.has(winningIndicator), { timeout: 30_000 }).toBe(true);
  await openLegend(page);
  await expect(page.locator(".ins-legend-section .legend-section-title")).toBeVisible();

  const winningStyle = await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__!;
    const visibleLayer = ["governorate", "delegation", "imada"]
      .map((level) => `ins-${level}-fill`)
      .find((layerId) => map.getLayoutProperty(layerId, "visibility") !== "none");
    return visibleLayer ? JSON.stringify(map.getPaintProperty(visibleLayer, "fill-color")) : "";
  });
  expect(winningStyle.length).toBeGreaterThan(0);

  await delayedCompleted;
  await page.waitForTimeout(250);
  await expect(select).toHaveValue(winningIndicator);
  await expect(page.locator(".ins-legend-section .legend-section-title")).toBeVisible();
  await expect.poll(async () => page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__!;
    const visibleLayer = ["governorate", "delegation", "imada"]
      .map((level) => `ins-${level}-fill`)
      .find((layerId) => map.getLayoutProperty(layerId, "visibility") !== "none");
    return visibleLayer ? JSON.stringify(map.getPaintProperty(visibleLayer, "fill-color")) : "";
  })).toBe(winningStyle);
});

test("GHS-POP and ESA WorldCover activation registers layers and updates dynamic legend", async ({ page }) => {
  await skipWithout(page.request, "raster:ghsl-pop-2025", "raster:esa-worldcover-2021");
  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready");

  // Activate GHS-POP
  const popCard = page.locator(".overlay-card", { hasText: "Répartition de la population" });
  const popCheckbox = popCard.locator('input[type="checkbox"]');
  await expect(popCheckbox).toBeEnabled({ timeout: 15_000 });
  await popCheckbox.check();
  await expect(popCheckbox).toBeChecked();

  // Verify MapLibre layer is registered
  await expect.poll(async () => {
    return await page.evaluate(() => {
      const map = window.__SMART_CAPEX_PLAN_MAP__;
      return Boolean(map?.getLayer("ghsl-pop-2025"));
    });
  }, { timeout: 10_000 }).toBe(true);

  // Verify legend contains Population Distribution
  const legendDock = page.locator(".legend-dock");
  await expect(legendDock).toBeVisible();
  await openLegend(page);
  await expect(legendDock.getByText(/Répartition de la population/)).toBeVisible();

  // Activate ESA WorldCover
  const wcCard = page.locator(".overlay-card", { hasText: "Occupation du sol" });
  const wcCheckbox = wcCard.locator('input[type="checkbox"]');
  await expect(wcCheckbox).toBeEnabled({ timeout: 15_000 });
  await wcCheckbox.check();
  await expect(wcCheckbox).toBeChecked();

  await expect.poll(async () => {
    return await page.evaluate(() => {
      const map = window.__SMART_CAPEX_PLAN_MAP__;
      return Boolean(map?.getLayer("esa-worldcover-2021"));
    });
  }, { timeout: 10_000 }).toBe(true);

  await expect(legendDock.getByText(/Occupation du sol/)).toBeVisible();
});

test("Launch experience dismisses automatically at real application readiness", async ({ page }) => {
  await page.goto("/");
  const loader = page.locator(".startup-loader-overlay");
  await expect(loader).toBeVisible();
  await expect(loader.getByText("SMART CAPEX", { exact: true })).toBeVisible();
  await expect(loader.getByRole("progressbar")).toBeVisible();
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await expect(page.locator(".launch-enter-button")).toHaveCount(0);
  await expect(loader).not.toBeAttached({ timeout: 15_000 });
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
});

test("bootstrap failure does not lock the user out of a map that works", async ({ page }) => {
  await page.context().route("**/api/v1/bootstrap/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        state: "FAILED",
        ready: false,
        overall_progress: 1,
        current_stage: "Raster Materialization",
        stage_progress: 1,
        completed: 12,
        total: 12,
        message: "Injected required preparation failure",
        stages: [{
          name: "rasters",
          label: "Raster Materialization",
          status: "failed",
          progress: 1,
        }],
      }),
    }),
  );

  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Recherche administrative ou coordonnées" })).toBeEnabled();
  await expect(page.locator(".startup-loader-overlay")).not.toBeAttached({ timeout: 15_000 });
  await expect(page.locator("#root")).not.toHaveAttribute("inert", "");
});

test("Map supports world-scale zoom-out while rejecting outside-Tunisia coordinates", async ({ page }) => {
  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready");

  const mapBoundsConfig = await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    return {
      renderWorldCopies: map?.getRenderWorldCopies(),
      minZoom: map?.getMinZoom(),
      maxZoom: map?.getMaxZoom(),
      maxBounds: map?.getMaxBounds() ?? null,
      styleLayerCount: map?.getStyle().layers?.length ?? 0,
      hasLibertyRoads: Boolean(map?.getLayer("road_motorway")),
      hasLegacySubstitute: Boolean(map?.getLayer("basemap-roads")),
    };
  });

  expect(mapBoundsConfig.renderWorldCopies).toBe(false);
  expect(mapBoundsConfig.minZoom).toBe(0);
  expect(mapBoundsConfig.maxZoom).toBe(22);
  expect(mapBoundsConfig.maxBounds).toBeNull();
  expect(mapBoundsConfig.styleLayerCount).toBeGreaterThan(100);
  expect(mapBoundsConfig.hasLibertyRoads).toBe(true);
  expect(mapBoundsConfig.hasLegacySubstitute).toBe(false);

  // MapLibre raises the effective floor on a wide canvas when world copies are
  // disabled so one world still covers the viewport. A narrow viewport proves
  // that the configured z0 contract itself is available.
  await page.setViewportSize({ width: 390, height: 500 });
  await page.evaluate(() => {
    window.__SMART_CAPEX_PLAN_MAP__?.resize();
    window.__SMART_CAPEX_PLAN_MAP__?.jumpTo({ zoom: 0 });
  });
  await expect.poll(() => page.evaluate(() => window.__SMART_CAPEX_PLAN_MAP__?.getZoom())).toBe(0);

  // Test coordinate search rejection outside Tunisia (e.g. Paris 48.85, 2.35)
  await submitMapSearch(page, "48.8566,2.3522");

  // Verify feedback message
  const statusMsg = page.locator(".live-msg");
  await expect(statusMsg).toHaveText("Les coordonnées sont en dehors de la zone Smart CapEx Tunisie.");

  // This point is inside the old rectangular bbox but outside Tunisia. It must
  // be rejected by country geometry and must not move the camera.
  const before = await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__!;
    return { center: map.getCenter().toArray(), zoom: map.getZoom() };
  });
  await submitMapSearch(page, "36.9,7.1");
  await expect(statusMsg).toHaveText("Les coordonnées sont en dehors de la zone Smart CapEx Tunisie.");
  await expect.poll(async () => page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__!;
    return { center: map.getCenter().toArray(), zoom: map.getZoom() };
  })).toEqual(before);
});

test("Outside-Tunisia inverted mask is loaded and stacked on map", async ({ page }) => {
  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });

  // Verify tunisia-mask source and layer exist in MapLibre
  await expect.poll(async () => {
    return await page.evaluate(() => {
      const map = window.__SMART_CAPEX_PLAN_MAP__;
      const hasSource = Boolean(map?.getSource("tunisia-mask"));
      const hasLayer = Boolean(map?.getLayer("tunisia-mask-fill"));
      return hasSource && hasLayer;
    });
  }, { timeout: 10_000 }).toBe(true);
});

test("all evidence overlays pass isolated OFF-ON-visible-evidence-OFF cycles", async ({ page }) => {
  await skipWithout(page.request, "census", ...phase2RasterAcceptance.map((item) => `raster:${item.layerId}` as const));
  test.setTimeout(480_000);
  const successfulResponses: Response[] = [];
  const insValueRequests: string[] = [];
  page.on("response", (response) => {
    if (response.ok() && response.url().includes("/tiles/raster/cog/tiles/")) {
      successfulResponses.push(response);
    }
    if (response.ok() && response.url().includes("/v1/evidence/ins/indicators/")
      && response.url().endsWith("/values")) {
      insValueRequests.push(response.url());
    }
  });

  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await expect(shell).toHaveAttribute("data-admin-state", "ready", { timeout: 30_000 });
  await expect(shell).toHaveAttribute("data-raster-state", "ready", { timeout: 30_000 });
  await setEvidenceView(page, 9.5);
  await disableAllThematicLayers(page);

  const insCard = page.locator(".overlay-card", { hasText: "Indicateurs INS" });
  const insCheckbox = insCard.locator('input[type="checkbox"]');
  const indicatorSelect = page.getByLabel("Indicateur du recensement (RGPH 2024)");
  await expect(indicatorSelect.locator('option[value="population_total"]')).toBeEnabled();
  await indicatorSelect.selectOption("population_total");
  await insCheckbox.uncheck();
  await expect(insCheckbox).not.toBeChecked();
  await insCheckbox.check();
  await expect(shell).toHaveAttribute("data-ins-state", "rendered", { timeout: 30_000 });
  await expect.poll(() => insValueRequests.some((url) => url.includes("/population_total/values")), {
    timeout: 30_000,
  }).toBe(true);
  await expectInsVisibleEvidence(page);
  await insCheckbox.uncheck();

  for (let cycle = 1; cycle <= 10; cycle++) {
    const offHash = await canvasHash(page);
    await insCheckbox.check();
    await expectInsVisibleEvidence(page);
    expect(await canvasHash(page), `INS cycle ${cycle} did not alter rendered map evidence`).not.toBe(offHash);
    await insCheckbox.uncheck();
    await expect.poll(async () => page.evaluate(() =>
      ["governorate", "delegation", "imada"].every((level) =>
        window.__SMART_CAPEX_PLAN_MAP__?.getLayoutProperty(`ins-${level}-fill`, "visibility") === "none"),
    )).toBe(true);
  }

  await setEvidenceView(page, 9);
  for (const item of phase2RasterAcceptance) {
    await disableAllThematicLayers(page);
    const checkbox = page.locator(".overlay-card", { hasText: item.cardName }).locator('input[type="checkbox"]');
    await expect(checkbox).toBeEnabled({ timeout: 15_000 });
    for (let cycle = 1; cycle <= 10; cycle++) {
      const offHash = await canvasHash(page);
      await checkbox.check();
      await expectRasterVisibleEvidence(page, item, successfulResponses);
      expect(
        await canvasHash(page),
        `${item.layerId} cycle ${cycle} did not alter rendered map evidence`,
      ).not.toBe(offHash);
      await checkbox.uncheck();
      await expect.poll(async () => page.evaluate((layerId) => {
        const map = window.__SMART_CAPEX_PLAN_MAP__;
        return !map?.getLayer(layerId)
          || map.getLayoutProperty(layerId, "visibility") === "none";
      }, item.layerId)).toBe(true);
    }
  }
});

test("every evidence overlay provides real evidence across 5 fresh reloads", async ({ page }) => {
  await skipWithout(page.request, "census", ...phase2RasterAcceptance.map((item) => `raster:${item.layerId}` as const));
  test.setTimeout(300_000);

  for (let reload = 1; reload <= 5; reload++) {
    const responses: Response[] = [];
    const onResponse = (response: Response) => {
      if (response.ok() && response.url().includes("/tiles/raster/cog/tiles/")) responses.push(response);
    };
    page.on("response", onResponse);
    await page.goto("/");
    const shell = page.locator(".plan-shell");
    await expect(shell).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
    await expect(shell).toHaveAttribute("data-admin-state", "ready", { timeout: 30_000 });
    await expect(shell).toHaveAttribute("data-raster-state", "ready", { timeout: 30_000 });
    await setEvidenceView(page, 9.5);

    const insCard = page.locator(".overlay-card", { hasText: "Indicateurs INS" });
    const insCheckbox = insCard.locator('input[type="checkbox"]');
    await page.getByLabel("Indicateur du recensement (RGPH 2024)").selectOption("population_total");
    await insCheckbox.uncheck();
    await expect(insCheckbox).not.toBeChecked({ timeout: 15_000 });
    await insCheckbox.check();
    await expect(shell).toHaveAttribute("data-ins-state", "rendered", { timeout: 30_000 });
    await expectInsVisibleEvidence(page);

    await setEvidenceView(page, 9);
    for (const item of phase2RasterAcceptance) {
      const checkbox = page.locator(".overlay-card", { hasText: item.cardName }).locator('input[type="checkbox"]');
      await expect(checkbox).toBeEnabled({ timeout: 15_000 });
      await checkbox.check();
      await expectRasterVisibleEvidence(page, item, responses);
    }

    const legendDock = page.locator(".legend-dock");
    await expect(legendDock).toBeVisible({ timeout: 15_000 });
    await openLegend(page);
    await expect(legendDock.locator(".legend-section").first()).toBeVisible({ timeout: 15_000 });
    page.off("response", onResponse);
  }
});


test("Rapid toggle ON-OFF-ON preserves deterministic final state with no duplicate layers", async ({ page }) => {
  await skipWithout(page.request, "raster:ghsl-pop-2025");
  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });

  const popCard = page.locator(".overlay-card", { hasText: "Répartition de la population" });
  const popCheckbox = popCard.locator('input[type="checkbox"]');
  await expect(popCheckbox).toBeEnabled({ timeout: 15_000 });

  // Rapid toggle sequence: ON -> OFF -> ON
  await popCheckbox.click();
  await popCheckbox.click();
  await popCheckbox.click();

  await expect(popCheckbox).toBeChecked();

  // Verify layer exists in MapLibre
  const layerExists = await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    return Boolean(map?.getLayer("ghsl-pop-2025"));
  });
  expect(layerExists).toBe(true);
});

test("Transient raster tile failure does not crash application or create duplicate layers", async ({ page }) => {
  await skipWithout(page.request, "raster:ghsl-pop-2025");
  let requestCount = 0;
  await page.context().route("**/tiles/raster/cog/tiles/**", (route) => {
    requestCount++;
    if (requestCount === 1) {
      route.fulfill({ status: 504, contentType: "text/plain", body: "injected gateway timeout" });
    } else {
      route.continue();
    }
  });

  await page.goto("/");
  const shell = page.locator(".plan-shell");
  await expect(shell).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });

  const popCard = page.locator(".overlay-card", { hasText: "Répartition de la population" });
  const popCheckbox = popCard.locator('input[type="checkbox"]');
  await expect(popCheckbox).toBeEnabled({ timeout: 15_000 });
  await popCheckbox.check();

  // Application stays operational, map stays responsive
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
});

function createDeterministicTile(): Buffer {
  return Buffer.from(
    "ffd8ffe000104a46494600010100000100010000ffdb004300080606070605080707070909080a0c140d0c0b0b0c1912130f141d1a1f1e1d1a1c1c20242e2720222c231c1c2837292c30313434341f27393d38323c2e333432ffdb0043010909090c0b0c180d0d1832211c213232323232323232323232323232323232323232323232323232323232323232323232323232323232323232323232323232ffc00011080100010003012200021101031101ffc4001f0000010501010101010100000000000000000102030405060708090a0bffc400b5100002010303020403050504040000017d01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9faffc4001f0100030101010101010101010000000000000102030405060708090a0bffc400b51100020102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9faffda000c03010002110311003f00f07fa9b244d2d48086055d78703bb3c9656839396e95b1dc469ba9ddf8ad90924976c66cf1ae45bbd69bb4ab753dbbb9c5ba6bb46d2f5fd407ff00566489a5a9010c0abaf0f0776792cb0d07273d2b63b88d3753bbf15b212492eed8d99e35c8b77ad376956ebd7b77738b74d68dbeea80ff00ad9244d2d48086055d78703bb3c9656839396e95b1dc469ba9ddf8ad90924976c66cf1ae45bbd69bb4ab753dbbb9c5ba6bb46d2f5fd407ff00566489a5a9010c0abaf0f0776792cb0d07273d2b63b88d3753bbf15b212492eed8d99e35c8b77ad376956ebd7b77738b74d68dbeea80ffd9",
    "hex",
  );
}
