import { expect, test } from "@playwright/test";
import { enableAutomaticLaunchEntry } from "./launch-helpers";
import { skipWithout } from "./server-data";

test.beforeEach(async ({ page }) => enableAutomaticLaunchEntry(page));

test("end-to-end continuous route selection, multi-route support, and LOD transitions", async ({ page }) => {
  await skipWithout(page.request, "roads");
  test.setTimeout(120_000);

  await page.goto("/");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await page.locator(".startup-loader-overlay").waitFor({ state: "hidden", timeout: 15_000 }).catch(() => {});

  // 1. Open Layers panel and enable roads overlay
  const layersTabBtn = page.locator('button.rail-tab-btn[aria-label="Données territoriales"]');
  if (await layersTabBtn.isVisible()) {
    await layersTabBtn.click();
  }

  const roadsCard = page.locator(".overlay-card", { hasText: "Réseau routier national" });
  await expect(roadsCard).toBeVisible({ timeout: 10_000 });
  const toggle = roadsCard.locator('input[type="checkbox"]');
  await toggle.check();
  await expect(toggle).toBeChecked();

  // 2. Navigate to A1 corridor near Tunis (z9)
  await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (map) {
      map.jumpTo({ center: [10.25, 36.70], zoom: 9 });
    }
  });

  // Wait for tiles to load
  await page.waitForFunction(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map || !map.isStyleLoaded() || !map.areTilesLoaded()) return false;
    const features = map.queryRenderedFeatures(undefined, { layers: ["roads-regional-line"] });
    return features.some((f) => f.properties?.route_key === "A1" || f.properties?.route_ref === "A1");
  }, undefined, { timeout: 20_000 });

  // 3. Click an A1 segment
  const selectedA1 = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map) return false;
    const features = map.queryRenderedFeatures(undefined, { layers: ["roads-regional-line"] });
    const a1Feat = features.find((f) => f.properties?.route_key === "A1" || f.properties?.route_ref === "A1");
    if (!a1Feat) return false;
    const geom = a1Feat.geometry as GeoJSON.LineString;
    const coords = geom.coordinates[0] as [number, number];
    const point = map.project(coords);
    map.fire("click", { point, lngLat: { lng: coords[0], lat: coords[1] } });
    return true;
  });
  expect(selectedA1).toBe(true);

  // Inspector must display A1 metadata
  await expect(page.locator(".unified-inspector, .selection-card")).toBeVisible({ timeout: 5_000 });
  await expect(page.locator(".unified-inspector, .selection-card")).toContainText("A1");

  // Verify dedicated selection layer is VISIBLE and filtered by route_key == 'A1'
  const selectionVisible = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map) return false;
    const vis = map.getLayoutProperty("roads-selection-line", "visibility");
    const filter = map.getFilter("roads-selection-line");
    return vis === "visible" && JSON.stringify(filter) === JSON.stringify(["==", ["get", "route_key"], "A1"]);
  });
  expect(selectionVisible).toBe(true);

  // 4a. Pan south towards Sousse while maintaining selection
  await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (map) {
      map.jumpTo({ center: [10.45, 35.80], zoom: 9 });
    }
  });

  await page.waitForFunction(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    return map && map.isStyleLoaded() && map.areTilesLoaded();
  }, undefined, { timeout: 20_000 });

  await page.waitForFunction(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map) return false;
    return map.queryRenderedFeatures(undefined, { layers: ["roads-selection-line"] })
      .some((feature) => feature.properties?.route_key === "A1");
  }, undefined, { timeout: 20_000 });

  // 4b. Pan further south towards Sfax while maintaining selection
  await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (map) {
      map.jumpTo({ center: [10.30, 34.80], zoom: 9 });
    }
  });

  await page.waitForFunction(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    return map && map.isStyleLoaded() && map.areTilesLoaded();
  }, undefined, { timeout: 20_000 });

  await page.waitForFunction(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map) return false;
    return map.queryRenderedFeatures(undefined, { layers: ["roads-selection-line"] })
      .some((feature) => feature.properties?.route_key === "A1");
  }, undefined, { timeout: 20_000 });

  // 5. Prove selected geometry renders across both LOD boundaries, not just
  // that a filter value survives the transition.
  for (const zoom of [7, 8, 12, 13]) {
    await page.evaluate((nextZoom) => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
      map?.jumpTo({ center: [10.25, 36.70], zoom: nextZoom });
    }, zoom);
    await page.waitForFunction(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
      return Boolean(map?.queryRenderedFeatures(undefined, { layers: ["roads-selection-line"] })
        .some((feature) => feature.properties?.route_key === "A1"));
    }, undefined, { timeout: 20_000 });
  }

  // 6. Empty-map click clears selection.
  const emptyClicked = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map) return false;
    const lngLat = { lng: 11.30, lat: 35.80 };
    map.fire("click", { point: map.project([lngLat.lng, lngLat.lat]), lngLat });
    return true;
  });
  expect(emptyClicked).toBe(true);

  await page.waitForFunction(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map) return false;
    const vis = map.getLayoutProperty("roads-selection-line", "visibility");
    return vis === "none" || !vis;
  }, undefined, { timeout: 10_000 });

  const selectionCleared = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map) return false;
    const vis = map.getLayoutProperty("roads-selection-line", "visibility");
    return vis === "none" || !vis;
  });
  expect(selectionCleared).toBe(true);

  // 7. Click unassigned local segment (route_key === null) -> verify segment-only selection fallback
  await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (map) {
      map.jumpTo({ center: [10.1974, 36.8314], zoom: 14 });
    }
  });

  await page.waitForFunction(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map || !map.isStyleLoaded()) return false;
    const features = map.queryRenderedFeatures(undefined, { layers: ["roads-line"] });
    return features.length > 0 && features.some((f) => !f.properties?.route_key);
  }, undefined, { timeout: 30_000 });

  const selectedLocal = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map) return false;
    const features = map.queryRenderedFeatures(undefined, { layers: ["roads-line"] });
    const localFeat = features.find((f) => !f.properties?.route_key);
    if (!localFeat) return false;
    const geom = localFeat.geometry as GeoJSON.LineString;
    const coords = geom.coordinates[0] as [number, number];
    const point = map.project(coords);
    map.fire("click", { point, lngLat: { lng: coords[0], lat: coords[1] } });
    return true;
  });
  expect(selectedLocal).toBe(true);

  // Dedicated route selection layer must remain hidden for single-segment selection
  const routeSelectionHidden = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map) return false;
    const vis = map.getLayoutProperty("roads-selection-line", "visibility");
    return vis === "none" || !vis;
  });
  expect(routeSelectionHidden).toBe(true);
});
