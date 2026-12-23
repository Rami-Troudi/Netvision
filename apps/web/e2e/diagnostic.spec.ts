import { expect, test } from "@playwright/test";
import { enableAutomaticLaunchEntry, enableRuntimeDiagnostics } from "./launch-helpers";
import { skipWithout } from "./server-data";

test.beforeEach(async ({ page }) => {
  await enableRuntimeDiagnostics(page);
  await enableAutomaticLaunchEntry(page);
});

test("renders and queries both real Stage 1 pipelines", async ({ page }) => {
  await skipWithout(page.request, "tileServices");
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequiredRequests: string[] = [];
  let vectorTileResponses = 0;
  let rasterTileResponses = 0;

  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("requestfailed", (request) => {
    if (/\/(api|tiles\/vector|tiles\/raster)\//.test(request.url())) failedRequiredRequests.push(request.url());
  });
  page.on("response", (response) => {
    if (response.url().includes("/tiles/vector/") && response.url().match(/\/\d+\/\d+\/\d+/)) {
      vectorTileResponses += response.ok() ? 1 : 0;
    }
    if (response.url().includes("/tiles/raster/cog/tiles/")) {
      rasterTileResponses += response.ok() ? 1 : 0;
    }
  });

  await page.goto("/?stage1-diagnostic=1");
  const shell = page.locator(".diagnostic-shell");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await expect(shell).toHaveAttribute("data-map-ready", "true");
  await expect(shell).toHaveAttribute("data-vector-ready", "true", { timeout: 20_000 });
  await expect(shell).toHaveAttribute("data-raster-ready", "true", { timeout: 20_000 });

  expect(vectorTileResponses).toBeGreaterThan(0);
  expect(rasterTileResponses).toBeGreaterThan(0);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(failedRequiredRequests).toEqual([]);
});

test("worker failure injection cannot produce a false pass", async ({ page }) => {
  await page.goto("/?stage1-diagnostic=1&break-worker=1");
  const shell = page.locator(".diagnostic-shell");
  await expect(shell).toHaveAttribute("data-map-ready", "false");
  await expect(page.getByText("MapLibre worker failure injection detected")).toBeVisible();
  await expect(page.locator("canvas.maplibregl-canvas")).toHaveCount(0);
});

test("raster unavailable while vector works reports an accurate degraded state", async ({ page }) => {
  test.skip(process.env.EXPECTED_DEGRADED_SERVICE !== "raster", "requires raster outage");
  await page.goto("/?stage1-diagnostic=1");
  const shell = page.locator(".diagnostic-shell");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await expect(shell).toHaveAttribute("data-map-ready", "true");
  await expect(shell).toHaveAttribute("data-vector-state", "ready", { timeout: 20_000 });
  await expect(shell).toHaveAttribute("data-raster-state", "failed", { timeout: 20_000 });
  await expect(page.getByText("Vector path ready; raster path unavailable")).toBeVisible();
  await expect(page.getByText("Diagnostic vector and raster paths loaded")).toHaveCount(0);
});

test("Martin unavailable while raster works reports an accurate degraded state", async ({ page }) => {
  test.skip(process.env.EXPECTED_DEGRADED_SERVICE !== "vector", "requires Martin outage");
  await page.goto("/?stage1-diagnostic=1");
  const shell = page.locator(".diagnostic-shell");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await expect(shell).toHaveAttribute("data-map-ready", "true");
  await expect(shell).toHaveAttribute("data-vector-state", "failed", { timeout: 20_000 });
  await expect(shell).toHaveAttribute("data-raster-state", "ready", { timeout: 20_000 });
  await expect(page.getByText("Vector path unavailable; raster path ready")).toBeVisible();
  await expect(page.getByText("Diagnostic vector and raster paths loaded")).toHaveCount(0);
});
