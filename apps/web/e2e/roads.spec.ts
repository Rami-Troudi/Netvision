import { expect, test } from "@playwright/test";
import { enableAutomaticLaunchEntry } from "./launch-helpers";
import { skipWithout } from "./server-data";

test.beforeEach(async ({ page }) => enableAutomaticLaunchEntry(page));

test("national road rendering and label preservation across lifecycle", async ({ page }) => {
  await skipWithout(page.request, "roads");
  test.setTimeout(90_000);

  await page.goto("/");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await page.locator(".startup-loader-overlay").waitFor({ state: "hidden", timeout: 15_000 }).catch(() => {});

  // Ensure the Layers panel is open
  const layersTabBtn = page.locator('button.rail-tab-btn[aria-label="Données territoriales"]');
  if (await layersTabBtn.isVisible()) {
    await layersTabBtn.click();
  }

  // Find the roads overlay toggle card
  const roadsCard = page.locator(".overlay-card", { hasText: "Réseau routier national" });
  await expect(roadsCard).toBeVisible({ timeout: 10_000 });
  const toggle = roadsCard.locator('input[type="checkbox"]');
  await expect(toggle).toBeEnabled();

  // Verify default canvas cursor is not crosshair
  const canvasCursor = await page.evaluate(() => {
    const canvas = document.querySelector(".plan-map .maplibregl-canvas") as HTMLElement | null;
    return canvas ? window.getComputedStyle(canvas).cursor : "";
  });
  expect(canvasCursor).not.toBe("crosshair");

  // Toggle roads ON
  await toggle.check();
  await expect(toggle).toBeChecked();

  // 1. Zoom 6 (National / Major LOD)
  await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (map) {
      map.jumpTo({ center: [9.5375, 33.8869], zoom: 6 });
    }
  });

  // Wait for map to settle and render tiles
  await page.waitForFunction(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    if (!map || !map.isStyleLoaded()) return false;
    const features = map.queryRenderedFeatures(undefined, { layers: ["roads-major-line"] });
    return features.length > 0;
  }, undefined, { timeout: 25_000 });

  const majorCount = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    return map ? map.queryRenderedFeatures(undefined, { layers: ["roads-major-line"] }).length : 0;
  });
  expect(majorCount).toBeGreaterThan(0);

  // Assert label expression is canonical coalesce, NOT ["get", "road_name"]
  const labelFieldBefore = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    return map ? map.getLayoutProperty("roads-major-label", "text-field") : null;
  });
  expect(labelFieldBefore).toEqual([
    "coalesce",
    ["get", "route_ref"],
    ["get", "route_key"],
    ["get", "display_name"],
    ["get", "name_fr"],
    ["get", "name_ar"],
  ]);

  // 2. Toggle OFF and ON again -> verify label expression does NOT revert to ["get", "road_name"]
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();

  await toggle.check();
  await expect(toggle).toBeChecked();

  // Wait for style
  await page.waitForFunction(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    return Boolean(map?.isStyleLoaded());
  });

  const labelFieldAfter = await page.evaluate(() => {
    const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
    return map ? map.getLayoutProperty("roads-major-label", "text-field") : null;
  });
  expect(labelFieldAfter).toEqual([
    "coalesce",
    ["get", "route_ref"],
    ["get", "route_key"],
    ["get", "display_name"],
    ["get", "name_fr"],
    ["get", "name_ar"],
  ]);
  expect(labelFieldAfter).not.toEqual(["get", "road_name"]);
});
