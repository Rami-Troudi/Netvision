import { test, expect, type Page } from "@playwright/test";
import type { Map, GeoJSONSource } from "maplibre-gl";
import path from "node:path";
import fs from "node:fs";
import { enableAutomaticLaunchEntry, selectBasemap } from "./launch-helpers";

const captures = path.resolve(process.cwd(), "../../analysis/phase5/screenshots/national_network");
const regions: [string, [number, number], number][] = [
  ["national", [9.6, 34.2], 6.4],
  ["tunis", [10.18, 36.81], 11.3],
  ["sahel", [10.65, 35.79], 10.6],
  ["sfax", [10.73, 34.75], 11.1],
  ["cap-bon", [10.73, 36.48], 10.2],
  ["kairouan", [10.1, 35.68], 11],
  ["south", [10.99, 33.81], 10.2],
  ["sparse-south", [10.4, 32.8], 10],
];

async function ready(page: Page) {
  await enableAutomaticLaunchEntry(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 45000 });
  await expect(page.locator(".startup-loader-overlay")).toBeHidden({ timeout: 20000 });
  await expect.poll(() => page.evaluate(() => Boolean(
    (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__?.getSource("network-sites-source")
  )), { timeout: 20000 }).toBe(true);
}

async function skipUnlessSyntheticPublication(page: Page) {
  const response = await page.request.get("/api/v1/network/sites");
  const inventory = await response.json();
  test.skip(!inventory.coverage_artifact_id, "Synthetic-only Stage 5 coverage gate is not applicable while confidential Orange publication is active");
}

test("national inventory, rendered regions, controls, sites mode and inspector", async ({ page }) => {
  test.setTimeout(240000);
  const errors: string[] = [];
  const consoleErrors: string[] = [];
  const coverageResponses: number[] = [];
  let nationalRepresentedSites = 0;
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("response", response => {
    if (response.url().includes("artifact=stage5-network-")) coverageResponses.push(response.status());
  });
  await ready(page);

  // 1. Verify API inventory
  const response = await page.request.get("/api/v1/network/sites");
  expect(response.ok()).toBe(true);
  const inventory = await response.json();
  const isSynthetic = Boolean(inventory.coverage_artifact_id);
  if (!isSynthetic) {
    // A local confidential publication is the expected Stage 6.2 runtime when
    // one is active. Validate its physical-site-only contract without logging
    // identifiers, coordinates, or inventory values.
    expect(inventory.features.length).toBeGreaterThan(0);
    expect(inventory.coverage_artifact_id ?? null).toBeNull();
    expect(inventory.snapshot_month).toBeTruthy();
    expect(inventory.features.every((feature: { properties: { snapshot_month: string } }) => feature.properties.snapshot_month === inventory.snapshot_month)).toBe(true);
    expect(inventory.features[0].properties.frequency_layers).toBeUndefined();
    expect(inventory.features[0].properties.transmission).toBeUndefined();

    await page.getByRole("button", { name: /Filtres et affichage/i }).click();
    await expect(page.getByLabel("Mois de l’inventaire réseau")).toBeVisible();
    await expect(page.getByLabel("Thème du réseau")).toBeVisible();
    await expect(page.locator("#network-filter-controls .network-chip").first()).toBeVisible();

    const firstCoordinate = inventory.features[0].geometry.coordinates;
    await page.evaluate(({ center }) => {
      (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.jumpTo({ center, zoom: 12 });
    }, { center: firstCoordinate });
    await expect.poll(() => page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
      return map.queryRenderedFeatures({ layers: ["network-site-points"] }).length;
    }), { timeout: 15000 }).toBeGreaterThan(0);
    const point = await page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
      for (const feature of map.queryRenderedFeatures({ layers: ["network-site-points"] })) {
        if (feature.geometry.type !== "Point") continue;
        const projected = map.project(feature.geometry.coordinates as [number, number]);
        if (projected.x > 430 && projected.x < 1450 && projected.y > 180 && projected.y < 880) {
          return { x: projected.x, y: projected.y };
        }
      }
      return null;
    });
    expect(point).not.toBeNull();
    await page.mouse.click(point!.x, point!.y);
    await expect(page.getByRole("heading", { name: /^Site Orange/ })).toBeVisible();
    await expect(page.getByText("Portée simulée", { exact: true })).toBeHidden();
    expect(await page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
      return Boolean(map.getLayer("network-coverage-layer"));
    })).toBe(false);
    expect(errors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    return;
  }
  expect(inventory.features).toHaveLength(2884);
  expect(inventory.coverage_artifact_id).toMatch(/^stage5-network-/);

  await page.getByLabel("Sites synthétiques", { exact: false }).check();
  await page.getByLabel("Couverture simulée", { exact: false }).check();

  // 2. Iterate through 8 regions and capture screenshots
  for (const [name, center, zoom] of regions) {
    await page.evaluate(({ center, zoom }) => {
      (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.jumpTo({ center, zoom });
    }, { center, zoom });
    await expect.poll(() => page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
      return map.queryRenderedFeatures({ layers: ["network-site-clusters", "network-site-points", "network-site-singletons"] }).length;
    }), { timeout: 15000 }).toBeGreaterThan(0);
    if (name === "national") {
      expect(await page.evaluate(() => {
        const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
        return map.queryRenderedFeatures({ layers: ["network-site-points"] }).length;
      })).toBe(0);
      const cluster = await page.evaluate(async () => {
        const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
        const feature = map.queryRenderedFeatures({ layers: ["network-site-clusters"] })[0];
        const leaves = await (map.getSource("network-sites-source") as GeoJSONSource).getClusterLeaves(Number(feature.properties.cluster_id), Number(feature.properties.point_count), 0);
        return { count: feature.properties.point_count, physicalSites: new Set(leaves.map(leaf => leaf.properties?.site_id)).size, minzoom: map.getLayer("network-coverage-layer")?.minzoom ?? 0, zoom: map.getZoom() };
      });
      expect(cluster.physicalSites).toBe(cluster.count);
      nationalRepresentedSites = await page.evaluate(async () => {
        const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
        const source = map.getSource("network-sites-source") as GeoJSONSource;
        const features = map.queryRenderedFeatures({ layers: ["network-site-clusters", "network-site-singletons"] });
        const siteIds = new Set<string>();
        const visitedClusters = new Set<number>();
        for (const feature of features) {
          const clusterId = Number(feature.properties?.cluster_id);
          if (Number.isFinite(clusterId) && !visitedClusters.has(clusterId)) {
            visitedClusters.add(clusterId);
            const leaves = await source.getClusterLeaves(clusterId, Number(feature.properties?.point_count), 0);
            for (const leaf of leaves) siteIds.add(String(leaf.properties?.site_id));
          } else if (feature.properties?.site_id) {
            siteIds.add(String(feature.properties.site_id));
          }
        }
        return siteIds.size;
      });
      expect(nationalRepresentedSites).toBe(2884);
      // All-zoom coverage: minzoom is 0 so coverage raster is visible at national zoom
      expect(cluster.minzoom).toBe(0);
    }
    await expect.poll(() => page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
      return map.areTilesLoaded() && map.isSourceLoaded("network-coverage-source");
    }), { timeout: 30000 }).toBe(true);
    await page.screenshot({ path: path.join(captures, name + ".png") });
  }

  // 3. Satellite basemap check
  await page.evaluate(() => (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.jumpTo({ center: [10.18, 36.81], zoom: 12 }));
  await selectBasemap(page, "Satellite");
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.queryRenderedFeatures({ layers: ["network-site-labels"] }).length)).toBe(0);
  await page.screenshot({ path: path.join(captures, "satellite.png") });
  await selectBasemap(page, "Plan");

  // 4. Capture Réseau mode
  await page.screenshot({ path: path.join(captures, "reseau-mode.png") });

  // 5. Select a site and test Inspector
  const pos = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
    for (const feature of map.queryRenderedFeatures({ layers: ["network-site-points"] })) {
      if (feature.geometry.type !== "Point") continue;
      const p = map.project(feature.geometry.coordinates as [number, number]);
      if (p.x > 500 && p.x < 1100 && p.y > 220 && p.y < 750) return { x: p.x, y: p.y };
    }
    return null;
  });
  expect(pos).not.toBeNull();
  await page.mouse.click(pos!.x, pos!.y);
  await expect(page.getByText("Population estimée dans l'emprise", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Site synthétique TN-MOCK-\d{6}$/ })).toBeVisible();
  await expect(page.locator(".telecom-metric-val").first()).toHaveCSS("color", "rgb(15, 23, 42)");

  // Assert inspector remediation: 2G 3G 4G all active, correct footnote, no "Site Orange existant"
  const activeTechPills = page.locator(".telecom-tech-pill.active");
  await expect(activeTechPills).toHaveCount(3);
  await expect(page.locator(".telecom-card-footnote")).toContainText("Estimation issue de GHS-POP et de l’emprise simulée");
  await expect(page.getByText("Site Orange existant")).toBeHidden();
  await page.screenshot({ path: path.join(captures, "inspector.png") });

  // 6. Test Sites mode (deck.gl multi-ring concentric footprints)
  await page.locator("button.mode-btn").filter({ hasText: /^Sites$/ }).click();
  await page.waitForTimeout(1000);

  const deckLayerIds = await page.evaluate(() => {
    const overlay = (window as unknown as { __SMART_CAPEX_DECK_OVERLAY__?: { _deck?: { props?: { layers?: Array<{ id: string }> } } } }).__SMART_CAPEX_DECK_OVERLAY__;
    return overlay?._deck?.props?.layers?.map(l => l.id) ?? [];
  });
  expect(deckLayerIds).toContain("deck-network-site-footprints");
  expect(deckLayerIds).toContain("deck-network-footprint-ring-3");
  expect(deckLayerIds).toContain("deck-network-footprint-ring-2");
  expect(deckLayerIds).toContain("deck-network-footprint-ring-1");
  expect(deckLayerIds).toContain("deck-network-footprint-selection-ring");
  await page.screenshot({ path: path.join(captures, "sites-mode.png") });

  // 6b. Test All-Zoom Coverage in Sites Mode at low zoom (adaptive 1 outer ring)
  await page.evaluate(() => {
    (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.jumpTo({ center: [9.6, 34.2], zoom: 6.4 });
  });
  await page.waitForTimeout(1000);
  const lowZoomDeckLayerIds = await page.evaluate(() => {
    const overlay = (window as unknown as { __SMART_CAPEX_DECK_OVERLAY__?: { _deck?: { props?: { layers?: Array<{ id: string }> } } } }).__SMART_CAPEX_DECK_OVERLAY__;
    return overlay?._deck?.props?.layers?.map(l => l.id) ?? [];
  });
  expect(lowZoomDeckLayerIds).toContain("deck-network-site-footprints");
  expect(lowZoomDeckLayerIds).not.toContain("deck-network-footprint-ring-3");
  expect(lowZoomDeckLayerIds).not.toContain("deck-network-footprint-ring-2");
  expect(lowZoomDeckLayerIds).not.toContain("deck-network-footprint-ring-1");

  // 6c. Switch back to Réseau mode for clustering toggle validation
  await page.locator("button.mode-btn").filter({ hasText: /^Réseau$/ }).click();
  await page.waitForTimeout(500);

  // 6d. Test User-Controlled Site Clustering Toggle (Requirement B)
  const clusteringToggle = page.locator("#network-clustering-toggle");
  await expect(clusteringToggle).toBeVisible();
  await expect(clusteringToggle).toBeChecked();

  // Verify clustered layer active and raw layer inactive at national zoom
  expect(await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
    const clusterVis = map.getLayoutProperty("network-site-clusters", "visibility");
    const rawVis = map.getLayoutProperty("network-site-raw-points", "visibility");
    return { clusterVis, rawVis };
  })).toEqual({ clusterVis: "visible", rawVis: "none" });

  // Uncheck clustering toggle -> Raw unclustered site dots
  await clusteringToggle.uncheck();
  await page.waitForTimeout(1000);

  // Verify raw points layer active and cluster layer inactive
  expect(await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
    const clusterVis = map.getLayoutProperty("network-site-clusters", "visibility");
    const rawVis = map.getLayoutProperty("network-site-raw-points", "visibility");
    const renderedRawPoints = map.queryRenderedFeatures({ layers: ["network-site-raw-points"] }).length;
    const renderedLabels = map.queryRenderedFeatures({ layers: ["network-site-raw-labels"] }).length;
    return { clusterVis, rawVis, hasRawPoints: renderedRawPoints > 0, renderedLabels };
  })).toMatchObject({
    clusterVis: "none",
    rawVis: "visible",
    hasRawPoints: true,
    renderedLabels: 0, // Labels suppressed at national zoom (minzoom 14)
  });

  // Capture screenshot 13: clustering-off.png
  await page.screenshot({ path: path.join(captures, "clustering-off.png") });

  // Test Selection Persistence across Clustering Toggle
  await page.evaluate(() => {
    (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.jumpTo({ center: [10.18, 36.81], zoom: 11.3 });
  });
  await page.waitForTimeout(1000);

  // Click an unclustered site point in raw mode
  const rawPos = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
    for (const feature of map.queryRenderedFeatures({ layers: ["network-site-raw-points"] })) {
      if (feature.geometry.type !== "Point") continue;
      const p = map.project(feature.geometry.coordinates as [number, number]);
      if (p.x > 500 && p.x < 1100 && p.y > 220 && p.y < 750) return { x: p.x, y: p.y };
    }
    return null;
  });
  expect(rawPos).not.toBeNull();
  await page.mouse.click(rawPos!.x, rawPos!.y);
  await expect(page.getByText("Population estimée dans l'emprise", { exact: true })).toBeVisible();

  // Toggle clustering back ON: selection persists
  await clusteringToggle.check();
  await page.waitForTimeout(500);
  await expect(page.getByText("Population estimée dans l'emprise", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
    return map.getLayoutProperty("network-site-selected-ring", "visibility");
  })).toBe("visible");

  // Toggle clustering OFF again: selection persists
  await clusteringToggle.uncheck();
  await page.waitForTimeout(500);
  await expect(page.getByText("Population estimée dans l'emprise", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
    return map.getLayoutProperty("network-site-raw-selected-ring", "visibility");
  })).toBe("visible");

  // Restore clustering ON as default
  await clusteringToggle.check();
  await page.waitForTimeout(500);

  // 7. Test Legend text
  await expect(page.getByText("Intensité relative simulée")).toBeVisible();
  await expect(page.getByText("Distance et recouvrement des emprises simulées. Interférences et propagation non modélisées.")).toBeVisible();

  // 8. Test repeated toggling
  const listenerCountBefore = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__ as unknown as {
      _delegatedListeners?: Record<string, unknown[]>;
    };
    return Object.values(map._delegatedListeners ?? {}).reduce((sum, listeners) => sum + listeners.length, 0);
  });
  for (let i = 0; i < 3; i++) {
    await page.getByLabel("Couverture simulée", { exact: false }).uncheck();
    await page.getByLabel("Couverture simulée", { exact: false }).check();
    await page.locator("button.mode-btn").filter({ hasText: /^Sites$/ }).click();
    await page.locator("button.mode-btn").filter({ hasText: /^Réseau$/ }).click();
  }

  const accumulationState = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
    const sourceIds = Object.keys(map.getStyle().sources);
    const layerIds = map.getStyle().layers.map(layer => layer.id);
    const deck = (window as unknown as { __SMART_CAPEX_DECK_OVERLAY__?: { _deck?: { props?: { layers?: Array<{ id: string }> } } } }).__SMART_CAPEX_DECK_OVERLAY__;
    const deckIds = deck?._deck?.props?.layers?.map(layer => layer.id) ?? [];
    const internal = map as unknown as { _delegatedListeners?: Record<string, unknown[]> };
    return {
      coverageLayers: layerIds.filter(id => id === "network-coverage-layer").length,
      uniqueSources: new Set(sourceIds).size === sourceIds.length,
      uniqueLayers: new Set(layerIds).size === layerIds.length,
      uniqueDeckLayers: new Set(deckIds).size === deckIds.length,
      listenerCount: Object.values(internal._delegatedListeners ?? {}).reduce((sum, listeners) => sum + listeners.length, 0),
    };
  });
  expect(accumulationState).toEqual({
    coverageLayers: 1,
    uniqueSources: true,
    uniqueLayers: true,
    uniqueDeckLayers: true,
    listenerCount: listenerCountBefore,
  });

  expect(errors).toEqual([]);
  expect(consoleErrors).toEqual([]);
  console.log("COVERAGE RESPONSES SET:", Array.from(new Set(coverageResponses)));
  expect(coverageResponses.length).toBeGreaterThan(0);
  expect(coverageResponses.filter(s => s !== 0).every(status => status === 200 || status === 304 || status === 206)).toBe(true);

  // 9. 2D / 3D camera toggle
  await page.getByRole("radio", { name: "3D", exact: true }).click();
  await expect(page.getByRole("radio", { name: "3D", exact: true })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("radio", { name: "2D", exact: true }).click();
  await expect(page.getByRole("radio", { name: "2D", exact: true })).toHaveAttribute("aria-checked", "true");
  expect(await page.evaluate(() => (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.getSource("network-sites-source") !== undefined)).toBe(true);

  fs.writeFileSync(path.resolve(process.cwd(), "../../analysis/phase5/stage5_browser_selection_receipt.json"), JSON.stringify({
    status: "PASS",
    generated_at: new Date().toISOString(),
    inventory_sites: inventory.features.length,
    clustered_unique_physical_sites: nationalRepresentedSites,
    selection_persistence: true,
    repeated_toggles: true,
    page_errors: errors,
    console_errors: consoleErrors,
    coverage_response_statuses: Array.from(new Set(coverageResponses)),
    accumulation: accumulationState,
  }, null, 2) + "\n");
});

test("performance profiling over 10 seconds per scene for current renderer", async ({ page }) => {
  test.setTimeout(180000);
  await ready(page);
  await skipUnlessSyntheticPublication(page);
  await page.getByLabel("Sites synthétiques", { exact: false }).check();
  await page.getByLabel("Couverture simulée", { exact: false }).check();

  const webglRenderer = await page.evaluate(() => {
    const canvas = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.getCanvas();
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return ext && gl ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "unknown";
  });

  const isSoftwareGPU = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(webglRenderer);
  const rendererType = webglRenderer === "unknown" ? "UNKNOWN" : isSoftwareGPU ? "SOFTWARE_RENDERER" : "PHYSICAL_GPU";

  const profileScene = async (sceneName: string, durationMs = 10000) => {
    return await page.evaluate(async ({ sceneName, durationMs }) => {
      return new Promise<{
        scene: string;
        durationMs: number;
        frames: number;
        fps: number;
        frameTimeMs: { mean: number; median: number; p95: number; p99: number; max: number };
        dropsOver50ms: number;
        dropsOver100ms: number;
        dropsOver250ms: number;
      }>((resolve) => {
        const intervals: number[] = [];
        const start = performance.now();
        let prev = start;
        const step = (now: number) => {
          intervals.push(now - prev);
          prev = now;
          if (now - start < durationMs) {
            requestAnimationFrame(step);
          } else {
            intervals.sort((a, b) => a - b);
            const total = now - start;
            const count = intervals.length;
            const fps = (count * 1000) / total;
            const mean = total / count;
            const median = intervals[Math.floor(count * 0.5)] || 0;
            const p95 = intervals[Math.floor(count * 0.95)] || 0;
            const p99 = intervals[Math.floor(count * 0.99)] || 0;
            const max = intervals[count - 1] || 0;
            const dropsOver50ms = intervals.filter(d => d > 50).length;
            const dropsOver100ms = intervals.filter(d => d > 100).length;
            const dropsOver250ms = intervals.filter(d => d > 250).length;
            resolve({
              scene: sceneName,
              durationMs: Math.round(total),
              frames: count,
              fps: Math.round(fps * 10) / 10,
              frameTimeMs: {
                mean: Math.round(mean * 10) / 10,
                median: Math.round(median * 10) / 10,
                p95: Math.round(p95 * 10) / 10,
                p99: Math.round(p99 * 10) / 10,
                max: Math.round(max * 10) / 10,
              },
              dropsOver50ms,
              dropsOver100ms,
              dropsOver250ms,
            });
          }
        };
        requestAnimationFrame(step);
      });
    }, { sceneName, durationMs });
  };

  const results = [];
  const clusteringToggle = page.locator("#network-clustering-toggle");

  // Scene 1: national-reseau-clustered
  await page.evaluate(() => (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.jumpTo({ center: [9.6, 34.2], zoom: 6.4 }));
  await page.locator("button.mode-btn").filter({ hasText: /^Réseau$/ }).click();
  await clusteringToggle.check();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(captures, "national-reseau-clustered.png") });
  const r1 = await profileScene("national-reseau-clustered", 10000);
  results.push(r1);

  // Scene 2: national-reseau-unclustered
  await clusteringToggle.uncheck();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(captures, "national-reseau-unclustered.png") });
  const r2 = await profileScene("national-reseau-unclustered", 10000);
  results.push(r2);

  // Scene 3: national-sites-clustered
  await page.locator("button.mode-btn").filter({ hasText: /^Sites$/ }).click();
  await clusteringToggle.check();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(captures, "national-sites-clustered.png") });
  const r3 = await profileScene("national-sites-clustered", 10000);
  results.push(r3);

  // Scene 4: national-sites-unclustered
  await clusteringToggle.uncheck();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(captures, "national-sites-unclustered.png") });
  const r4 = await profileScene("national-sites-unclustered", 10000);
  results.push(r4);

  // Scene 5: tunis-sites
  await page.evaluate(() => (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.jumpTo({ center: [10.18, 36.81], zoom: 11.5 }));
  await clusteringToggle.check();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(captures, "tunis-sites.png") });
  const r5 = await profileScene("tunis-sites", 10000);
  results.push(r5);

  // Scene 6: tunis-reseau
  await page.locator("button.mode-btn").filter({ hasText: /^Réseau$/ }).click();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(captures, "tunis-reseau.png") });
  const r6 = await profileScene("tunis-reseau", 10000);
  results.push(r6);

  // Scene 7: satellite-network
  await selectBasemap(page, "Satellite");
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(captures, "satellite-network.png") });
  const r7 = await profileScene("satellite-network", 10000);
  results.push(r7);
  await selectBasemap(page, "Plan");

  // Scene 8: selected-site
  await page.waitForTimeout(500);
  const pos = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
    for (const feature of map.queryRenderedFeatures({ layers: ["network-site-points"] })) {
      if (feature.geometry.type !== "Point") continue;
      const p = map.project(feature.geometry.coordinates as [number, number]);
      if (p.x > 500 && p.x < 1100 && p.y > 220 && p.y < 750) return { x: p.x, y: p.y };
    }
    return null;
  });
  if (pos) {
    await page.mouse.click(pos.x, pos.y);
    await page.waitForTimeout(500);
  }
  await page.screenshot({ path: path.join(captures, "selected-site.png") });
  const r8 = await profileScene("selected-site", 10000);
  results.push(r8);

  const profileOutput = {
    profile_kind: "CURRENT_RUNTIME_PROFILE",
    profile_date: new Date().toISOString(),
    browser_user_agent: await page.evaluate(() => navigator.userAgent),
    renderer_type: rendererType,
    webgl_renderer: webglRenderer,
    sample_duration_per_scene_ms: 10000,
    scenes: results,
  };

  const outDir = path.resolve(process.cwd(), "../../analysis/phase5");
  fs.writeFileSync(path.join(outDir, "national_network_current_runtime_profile.json"), JSON.stringify(profileOutput, null, 2));

  for (const r of results) {
    expect(r.fps).toBeGreaterThan(rendererType === "PHYSICAL_GPU" ? 25 : 2);
    expect(r.frames).toBeGreaterThan(rendererType === "PHYSICAL_GPU" ? 250 : 20);
  }
});

test("explicit all-zoom coverage matrix and clustering independence", async ({ page }) => {
  test.setTimeout(180000);
  await ready(page);
  await skipUnlessSyntheticPublication(page);

  await page.getByLabel("Sites synthétiques", { exact: false }).check();
  await page.getByLabel("Couverture simulée", { exact: false }).check();

  const testZooms = [5, 7, 9, 10, 12, 15];
  const center: [number, number] = [10.18, 36.81];

  // C1. Réseau Mode across all zooms
  await page.locator("button.mode-btn").filter({ hasText: /^Réseau$/ }).click();
  for (const zoom of testZooms) {
    await page.evaluate(({ center, zoom }) => {
      (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.jumpTo({ center, zoom });
    }, { center, zoom });

    await expect.poll(() => page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
      const source = map.getSource("network-coverage-source");
      const layer = map.getLayer("network-coverage-layer");
      const opacity = map.getPaintProperty("network-coverage-layer", "raster-opacity");
      const visibility = map.getLayoutProperty("network-coverage-layer", "visibility");
      return {
        hasSource: Boolean(source),
        hasLayer: Boolean(layer),
        opacity: typeof opacity === "number" ? opacity : 0.8,
        visible: visibility !== "none",
      };
    }), { timeout: 15000 }).toMatchObject({
      hasSource: true,
      hasLayer: true,
      visible: true,
    });

    const layerProps = await page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
      return {
        opacity: map.getPaintProperty("network-coverage-layer", "raster-opacity"),
        minzoom: map.getLayer("network-coverage-layer")?.minzoom ?? 0,
      };
    });
    expect(Number(layerProps.opacity)).toBeGreaterThan(0);
    expect(layerProps.minzoom).toBe(0);
  }

  // C2. Sites Mode across all zooms
  await page.locator("button.mode-btn").filter({ hasText: /^Sites$/ }).click();
  for (const zoom of testZooms) {
    await page.evaluate(({ center, zoom }) => {
      (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.jumpTo({ center, zoom });
    }, { center, zoom });

    await page.waitForTimeout(500);

    const deckLayers = await page.evaluate(() => {
      const overlay = (window as unknown as { __SMART_CAPEX_DECK_OVERLAY__?: { _deck?: { props?: { layers?: Array<{ id: string }> } } } }).__SMART_CAPEX_DECK_OVERLAY__;
      return overlay?._deck?.props?.layers?.map(l => l.id) ?? [];
    });

    expect(deckLayers).toContain("deck-network-site-footprints");

    if (zoom < 9.5) {
      expect(deckLayers).not.toContain("deck-network-footprint-ring-3");
      expect(deckLayers).not.toContain("deck-network-footprint-ring-2");
      expect(deckLayers).not.toContain("deck-network-footprint-ring-1");
    } else {
      expect(deckLayers).toContain("deck-network-footprint-ring-3");
      expect(deckLayers).toContain("deck-network-footprint-ring-2");
      expect(deckLayers).toContain("deck-network-footprint-ring-1");
    }
  }

  // C3. Coverage / Clustering Independence at national and city zoom
  const clusteringToggle = page.locator("#network-clustering-toggle");
  const testLocations = [
    { name: "national", center: [9.6, 34.2] as [number, number], zoom: 6.4 },
    { name: "city", center: [10.18, 36.81] as [number, number], zoom: 11.5 },
  ];

  for (const loc of testLocations) {
    await page.evaluate(({ center, zoom }) => {
      (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.jumpTo({ center, zoom });
    }, loc);

    // 1. Réseau + clustering ON
    await page.locator("button.mode-btn").filter({ hasText: /^Réseau$/ }).click();
    await clusteringToggle.check();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
      return Number(map.getPaintProperty("network-coverage-layer", "raster-opacity"));
    })).toBeGreaterThan(0);

    // 2. Réseau + clustering OFF
    await clusteringToggle.uncheck();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
      return Number(map.getPaintProperty("network-coverage-layer", "raster-opacity"));
    })).toBeGreaterThan(0);

    // 3. Sites + clustering ON
    await page.locator("button.mode-btn").filter({ hasText: /^Sites$/ }).click();
    await clusteringToggle.check();
    await page.waitForTimeout(300);
    const layersSitesClustered = await page.evaluate(() => {
      const overlay = (window as unknown as { __SMART_CAPEX_DECK_OVERLAY__?: { _deck?: { props?: { layers?: Array<{ id: string }> } } } }).__SMART_CAPEX_DECK_OVERLAY__;
      return overlay?._deck?.props?.layers?.map(l => l.id) ?? [];
    });
    expect(layersSitesClustered).toContain("deck-network-site-footprints");

    // 4. Sites + clustering OFF
    await clusteringToggle.uncheck();
    await page.waitForTimeout(300);
    const layersSitesUnclustered = await page.evaluate(() => {
      const overlay = (window as unknown as { __SMART_CAPEX_DECK_OVERLAY__?: { _deck?: { props?: { layers?: Array<{ id: string }> } } } }).__SMART_CAPEX_DECK_OVERLAY__;
      return overlay?._deck?.props?.layers?.map(l => l.id) ?? [];
    });
    expect(layersSitesUnclustered).toContain("deck-network-site-footprints");
  }

  // Restore defaults
  await clusteringToggle.check();
  await page.locator("button.mode-btn").filter({ hasText: /^Réseau$/ }).click();
});

test("24-case Stage 5 mode and clustering acceptance matrix", async ({ page }) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  const consoleErrors: string[] = [];
  const tileStatuses: number[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("response", (response) => {
    if (response.url().includes("artifact=stage5-network-")) tileStatuses.push(response.status());
  });
  await ready(page);
  await skipUnlessSyntheticPublication(page);
  await page.getByLabel("Sites synthétiques", { exact: false }).check();
  await page.getByLabel("Couverture simulée", { exact: false }).check();

  const toggle = page.locator("#network-clustering-toggle");
  const results: Array<Record<string, unknown>> = [];
  for (const mode of ["Réseau", "Sites"] as const) {
    await page.locator("button.mode-btn").filter({ hasText: new RegExp(`^${mode}$`) }).click();
    for (const clustered of [true, false]) {
      await toggle.setChecked(clustered);
      for (const zoom of [5, 7, 9, 10, 12, 15]) {
        await page.evaluate(({ zoom }) => {
          (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__
            .jumpTo({ center: zoom < 9 ? [9.6, 34.2] : [10.18, 36.81], zoom });
        }, { zoom });
        let sourceLoaded = false;
        await expect.poll(async () => {
          sourceLoaded = await page.evaluate(() => {
          const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
          return map.areTilesLoaded() && map.isSourceLoaded("network-coverage-source");
          });
          return sourceLoaded;
        }, { timeout: 15000 }).toBe(true);
        const result = await page.evaluate(({ mode, clustered, zoom, sourceLoaded }) => {
          const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__;
          const raw = map.getLayoutProperty("network-site-raw-points", "visibility");
          const clusters = map.getLayoutProperty("network-site-clusters", "visibility");
          const source = map.getSource("network-sites-raw-source") as GeoJSONSource;
          const rawData = source._data;
          const rawRecords = typeof rawData === "string" || !rawData || rawData.type !== "FeatureCollection"
            ? 0
            : rawData.features.length;
          const deck = (window as unknown as { __SMART_CAPEX_DECK_OVERLAY__?: { _deck?: { props?: { layers?: Array<{ id: string; props: { data?: unknown[] } }> } } } }).__SMART_CAPEX_DECK_OVERLAY__;
          const footprints = deck?._deck?.props?.layers?.find((layer) => layer.id === "deck-network-site-footprints");
          const networkVisible = Number(map.getPaintProperty("network-coverage-layer", "raster-opacity")) > 0;
          return {
            mode, clustered, zoom,
            mapReady: Boolean(map.getLayer("network-coverage-layer")),
            coverageRepresentation: mode === "Réseau" ? networkVisible : Boolean(footprints),
            siteRepresentation: clustered ? clusters === "visible" : raw === "visible",
            rawRecords,
            deckRecords: Array.isArray(footprints?.props.data) ? footprints.props.data.length : 0,
            sourceLoaded,
          };
        }, { mode, clustered, zoom, sourceLoaded });
        // Source readiness is asserted atomically in the poll above. Reading it
        // again here races the next raster tile request after MapLibre's idle edge.
        expect(result).toMatchObject({ mapReady: true, coverageRepresentation: true, siteRepresentation: true, rawRecords: 2884, sourceLoaded: true });
        if (mode === "Sites") expect(result.deckRecords).toBe(2884);
        results.push(result);
      }
    }
  }
  expect(results).toHaveLength(24);
  expect(errors).toEqual([]);
  expect(consoleErrors).toEqual([]);
  expect(tileStatuses.length).toBeGreaterThan(0);
  expect(tileStatuses.every((status) => status === 200 || status === 304 || status === 206)).toBe(true);
  fs.writeFileSync(path.resolve(process.cwd(), "../../analysis/phase5/stage5_runtime_matrix.json"), JSON.stringify({
    status: "PASS",
    generated_at: new Date().toISOString(),
    case_count: results.length,
    cases: results,
    page_errors: errors,
    console_errors: consoleErrors,
    coverage_response_statuses: Array.from(new Set(tileStatuses)),
  }, null, 2) + "\n");
});

test("3000-site fixture remains interactive across coverage toggles", async ({ page }) => {
  test.setTimeout(90000);
  await page.route("**/api/v1/network/sites", async route => {
    const response = await route.fetch();
    const json = await response.json();
    const extra = json.features.slice(0, 116).map((feature: { geometry: { coordinates: number[] }; properties: object }, i: number) => ({
      ...feature, id: `BENCH-${i}`,
      geometry: { type: "Point", coordinates: [feature.geometry.coordinates[0] + 0.002, feature.geometry.coordinates[1]] },
      properties: { ...feature.properties, site_id: `BENCH-${i}` },
    }));
    json.features.push(...extra);
    expect(json.features).toHaveLength(3000);
    await route.fulfill({ response, json });
  });
  await ready(page);
  await skipUnlessSyntheticPublication(page);
  await page.getByLabel("Sites synthétiques", { exact: false }).check();
  await page.getByLabel("Couverture simulée", { exact: false }).check();
  await page.evaluate(() => (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.jumpTo({ center: [10.18, 36.81], zoom: 11.3 }));
  await expect.poll(() => page.evaluate(() => (window as unknown as { __SMART_CAPEX_PLAN_MAP__: Map }).__SMART_CAPEX_PLAN_MAP__.queryRenderedFeatures({ layers: ["network-site-points"] }).length)).toBeGreaterThan(100);
  for (let i = 0; i < 5; i++) {
    await page.locator("button.mode-btn").filter({ hasText: /^Sites$/ }).click();
    await page.getByLabel("Couverture simulée", { exact: false }).uncheck();
    await page.getByLabel("Couverture simulée", { exact: false }).check();
    await page.locator("button.mode-btn").filter({ hasText: /^Réseau$/ }).click();
  }
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready");
});
