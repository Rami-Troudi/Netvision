import { expect, test } from "@playwright/test";
import { enableAutomaticLaunchEntry, openExplorerTab, submitMapSearch } from "./launch-helpers";
import { skipWithout } from "./server-data";

test("saved view restores 3D camera, road filter and population overlay", async ({ page }) => {
  await skipWithout(page.request, "roads", "populationDots", "raster:copernicus-elevation");
  test.setTimeout(90_000);
  await enableAutomaticLaunchEntry(page);
  await page.goto("/?lat=36.80650&lon=10.18150&z=12.00&mode3d=1&pitch=50.0&bearing=-8.0");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await expect(page.locator(".startup-loader-overlay")).toBeHidden({ timeout: 20_000 });
  await openExplorerTab(page, "Couches territoriales");
  await page.locator(".overlay-card", { hasText: "Réseau routier national" }).locator('input[type="checkbox"]').check();
  await page.getByRole("checkbox", { name: /Population par points/ }).check();
  await openExplorerTab(page, "Filtres & Comparaison");
  await page.getByLabel("Appliquer le filtre de classes").check();
  await expect.poll(() => page.evaluate(() => window.__SMART_CAPEX_PLAN_MAP__?.getPitch())).toBeCloseTo(50, 0);
  expect(await page.evaluate(() => window.__SMART_CAPEX_PLAN_MAP__?.getMaxPitch())).toBe(70);
  await openExplorerTab(page, "Vues enregistrées");
  await page.getByLabel("Nom de la nouvelle vue").fill("Foundation freeze QA");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await page.getByRole("radio", { name: "2D", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__SMART_CAPEX_PLAN_MAP__?.getPitch())).toBe(0);
  await openExplorerTab(page, "Filtres & Comparaison");
  await page.getByLabel("Appliquer le filtre de classes").uncheck();
  await page.evaluate(() => window.__SMART_CAPEX_PLAN_MAP__?.jumpTo({ center: [9, 34], zoom: 7 }));
  await openExplorerTab(page, "Vues enregistrées");
  await page.getByRole("button", { name: "Foundation freeze QA", exact: true }).click();
  await expect(page.getByRole("radio", { name: "3D", exact: true })).toHaveAttribute("aria-checked", "true");
  await openExplorerTab(page, "Filtres & Comparaison");
  await expect(page.getByLabel("Appliquer le filtre de classes")).toBeChecked();
  await expect.poll(() => page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    return map && Math.abs(map.getCenter().lng - 10.1815) < 0.01 && Math.abs(map.getPitch() - 50) < 1
      && Math.abs(map.getBearing() + 8) < 1 && map.getTerrain()?.source === "terrain-dem-source";
  })).toBe(true);
  await openExplorerTab(page, "Couches territoriales");
  await expect(page.getByRole("checkbox", { name: /Population par points/ })).toBeChecked();
});

test("administrative search works during degraded bootstrap", async ({ page }) => {
  await skipWithout(page.request, "boundaries");
  await page.route("**/api/v1/bootstrap/status", (route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ state: "FAILED", ready: false, overall_progress: 1,
      current_stage: "rasters", stage_progress: 1, completed: 1, total: 1,
      message: "Controlled freeze QA failure", stages: [] }),
  }));
  await page.goto("/");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await submitMapSearch(page, "Sfax");
  const results = page.getByRole("list", { name: "Résultats de recherche" });
  await expect(results.getByRole("button").first()).toBeVisible();
  await results.getByRole("button").first().click();
  await expect(page.locator(".plan-shell")).not.toHaveAttribute("data-selected-code", "");
  await expect(page.getByRole("button", { name: "Ouvrir la carte Smart CapEx" })).toHaveCount(0);
});
