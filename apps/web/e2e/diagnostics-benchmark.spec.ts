import { expect, test } from "@playwright/test";
import { enableAutomaticLaunchEntry } from "./launch-helpers";
import { serverHas } from "./server-data";

test.beforeEach(async ({ page }) => enableAutomaticLaunchEntry(page));

test("runs loading, service latency, and FPS benchmark from diagnostics", async ({ page }) => {
  test.setTimeout(45_000);
  await page.goto("/?diagnostics=1");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({ timeout: 20_000 });
  await page.waitForFunction(() => Boolean(window.__SMART_CAPEX_PLAN_MAP__));
  await expect(page.getByTestId("live-performance-hud")).toContainText("FPS");

  await page.getByRole("button", { name: "Actions cartographiques supplémentaires" }).click();
  await page.getByRole("menuitem", { name: "Diagnostic d’exécution" }).click();
  await expect(page.getByRole("region", { name: "Diagnostic d’exécution" })).toBeVisible();

  const benchmark = page.getByTestId("diagnostics-benchmark");
  await benchmark.getByRole("button", { name: "Lancer le benchmark" }).click();
  await expect(benchmark.getByRole("button", { name: "Télécharger le rapport JSON" })).toBeVisible({ timeout: 15_000 });

  await expect(page.getByTestId("benchmark-probe-api")).toContainText("ms");
  // A service that does not answer is reported as such, not timed.
  const tiles = await serverHas(page.request, "tileServices") ? /\d ms$/ : /HTTP \d+$|\d ms$/;
  await expect(page.getByTestId("benchmark-probe-vector")).toContainText(tiles);
  await expect(page.getByTestId("benchmark-probe-raster")).toContainText(tiles);
  await expect(page.getByTestId("benchmark-render")).toContainText("FPS");
  await expect(page.getByTestId("benchmark-render")).toContainText("Renderer");
  await expect(page.getByTestId("benchmark-stress")).toContainText("Latence moyenne");
  await expect(page.getByTestId("benchmark-stress")).toContainText("FPS moyen");

  const download = page.waitForEvent("download");
  await benchmark.getByRole("button", { name: "Télécharger le rapport JSON" }).click();
  await download;
});
