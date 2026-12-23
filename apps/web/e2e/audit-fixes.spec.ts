import { expect, test, type Page } from "@playwright/test";
import { enableAutomaticLaunchEntry } from "./launch-helpers";
import { skipWithout } from "./server-data";

// Regression coverage for the map audit fixes: site inventory caching,
// confidential PNG export marking, CSP scope and basemap readiness wording.

async function ready(page: Page) {
  await enableAutomaticLaunchEntry(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 45_000 });
  await expect(page.locator(".startup-loader-overlay")).toBeHidden({ timeout: 20_000 });
}

async function exportPng(page: Page): Promise<string> {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Actions cartographiques supplémentaires" }).click();
  await page.getByRole("menuitem", { name: "Exporter la carte en PNG" }).click();
  return (await download).suggestedFilename();
}

async function waitForSites(page: Page) {
  await expect.poll(() => page.evaluate(() => Boolean(
    (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: { getSource: (id: string) => unknown } })
      .__SMART_CAPEX_PLAN_MAP__?.getSource("network-sites-source"),
  )), { timeout: 20_000 }).toBe(true);
}

test("site inventory is requested without cache-busting and never stored by the browser", async ({ page }) => {
  await skipWithout(page.request, "siteInventory");
  const requests: string[] = [];
  const cacheControl: string[] = [];
  page.on("response", (response) => {
    if (!response.url().includes("/api/v1/network/sites")) return;
    if (/\/network\/sites\/[^?]/.test(new URL(response.url()).pathname)) return;
    requests.push(response.url());
    cacheControl.push(response.headers()["cache-control"] ?? "");
  });
  await ready(page);
  await waitForSites(page);
  expect(requests.length).toBeGreaterThan(0);
  for (const url of requests) expect(new URL(url).searchParams.has("_t")).toBe(false);
  for (const header of cacheControl.filter(Boolean)) expect(header).toContain("no-store");
});

test("PNG export of the synthetic baseline is not marked confidential", async ({ page }) => {
  test.setTimeout(90_000);
  await skipWithout(page.request, "simulatedCoverage");
  await ready(page);
  await waitForSites(page);
  expect(await exportPng(page)).toBe("smart-capex-carte.png");
});

test("PNG export with Orange inventory visible is marked confidential", async ({ page }) => {
  // Rendering the full inventory can keep a software-GL main thread busy for a few seconds.
  test.setTimeout(90_000);
  // One made-up site with the marks of an operator inventory, so that this runs on any server.
  await page.route("**/api/v1/network/sites", (route) => route.fulfill({
    json: {
      type: "FeatureCollection",
      dataset_revision: "e2e-made-up",
      features: [{
        type: "Feature",
        id: "DEMO-1",
        geometry: { type: "Point", coordinates: [10.18, 36.8] },
        properties: {
          site_id: "DEMO-1", site_name: "Demo", urban_class: "urban", technology_profile: "4G",
          is_mock: false, is_synthetic: false, source_type: "ORANGE_INVENTORY",
        },
      }],
    },
  }));
  await ready(page);
  await waitForSites(page);
  const filename = await exportPng(page);
  expect(filename).toContain("CONFIDENTIEL");
  await expect(page.locator(".map-statusbar")).toContainText("ORANGE CONFIDENTIEL");
});

test("CSP only allows the configured basemap origin and no font CDN", async ({ page }) => {
  const response = await page.goto("/");
  test.skip(!response?.headers()["server"]?.startsWith("nginx"), "The policy is set by the nginx of the web container");
  const csp = response?.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("default-src 'self'");
  expect(csp).not.toContain("fonts.googleapis.com");
  expect(csp).not.toContain("fonts.gstatic.com");
  expect(csp).not.toContain("${");
});

test("basemap readiness names the configured provider", async ({ page }) => {
  await ready(page);
  const detail = await page.evaluate(() =>
    (window as unknown as { __SMART_CAPEX_READINESS__?: Record<string, { detail?: string }> })
      .__SMART_CAPEX_READINESS__?.BASEMAP_STYLE?.detail);
  const config = await page.evaluate(() =>
    (window as unknown as { __SMART_CAPEX_CONFIG__?: { basemapStyleUrl?: string } }).__SMART_CAPEX_CONFIG__?.basemapStyleUrl ?? "");
  expect(detail).toBe(config.startsWith("/") ? "Fond Plan local (OpenMapTiles)" : "OpenFreeMap Liberty");
});
