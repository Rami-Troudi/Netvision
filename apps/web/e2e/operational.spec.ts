import { expect, test } from "@playwright/test";
import { enableAutomaticLaunchEntry } from "./launch-helpers";

test.beforeEach(async ({ page }) => enableAutomaticLaunchEntry(page));

test("operational integration correctly uses metadata-driven LOD and isolates MVT layers", async ({ page }) => {
  test.setTimeout(60000);
  await page.route("**/v1/bootstrap/status", async (route) => {
    await route.fulfill({ json: { state: "READY", ready: true, capabilities: [] } });
  });
  await page.route(/\/v1\/evidence\/sites/, async (route) => {
    console.log("INTERCEPTED EVIDENCE SITES");
    const json = {
      status: "available",
      dataset_revision: "test-rev-1",
      aggregate_zoom_range: [5, 11],
      raw_zoom_range: [11, 18],
      dataset_id: "test",
      tile_schema_version: "v1",
      feature_count: 100,
      tile_url: "",
      supported_filters: []
    };
    await route.fulfill({ json, status: 200, contentType: "application/json" });
  });

  await page.goto("/");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  
  // Now it should be active
  const card = page.locator(".overlay-card", { hasText: "Sites et infrastructures opérationnels" });
  await expect(card.locator('input[type="checkbox"]')).toBeEnabled();
  await card.locator('input[type="checkbox"]').check();

  // Verify that the layer activates successfully by observing network requests
  const fetchedUrls: string[] = [];
  page.on("request", (req) => {
    const url = req.url();
    if (url.includes("operational-site")) {
      fetchedUrls.push(url);
    }
  });
  
  await page.waitForFunction(() => window.__SMART_CAPEX_DECK_OVERLAY__ !== undefined);

  await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    if (map) map.jumpTo({ zoom: 8 });
  });
  
  await page.waitForTimeout(2000);
  // Verify it fetches aggregates with correct revision
  const hasAggregates = fetchedUrls.some(u => u.includes("operational-site-aggregates-v1") && u.includes("rev=test-rev-1"));
  const hasRaw = fetchedUrls.some(u => u.includes("operational-sites-v1"));
  expect(hasAggregates).toBe(true);
  expect(hasRaw).toBe(false);

  fetchedUrls.length = 0; // clear
  await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    if (map) map.jumpTo({ zoom: 14 });
  });
  
  await page.waitForTimeout(2000);
  console.log("URLS AT ZOOM 14:", fetchedUrls);
  const hasRawHighZoom = fetchedUrls.some(u => u.includes("operational-sites-v1") && u.includes("rev=test-rev-1"));
  expect(hasRawHighZoom).toBe(true);
});
