import { expect, test } from "@playwright/test";
import { enableAutomaticLaunchEntry } from "./launch-helpers";

test.beforeEach(async ({ page }) => enableAutomaticLaunchEntry(page));

const disabledConfig = `window.__SMART_CAPEX_CONFIG__ = {
  apiUrl: "/api",
  martinUrl: "/tiles/vector",
  rasterUrl: "/tiles/raster",
  diagnosticEnabled: false
};`;

test.beforeEach(async ({ page }) => {
  await page.route("**/config.js", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: disabledConfig }),
  );
});

test("disabled diagnostics never disable the Stage 2 Plan root", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Smart CapEx Tunisie" })).toBeVisible();
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await expect(page.getByText("Stage 2 Plan prototype is disabled.")).toHaveCount(0);
});


test("disabled diagnostics reject only the requested Stage 1 route", async ({ page }) => {
  await page.goto("/?stage1-diagnostic=1");
  await expect(page.getByText("La page de diagnostic Stage 1 est désactivée.")).toBeVisible();
  await expect(page.locator("canvas.maplibregl-canvas")).toHaveCount(0);
});
