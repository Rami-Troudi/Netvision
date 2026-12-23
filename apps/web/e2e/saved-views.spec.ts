import { expect, test, type Page } from "@playwright/test";
import { enableAutomaticLaunchEntry, openExplorerTab, selectBasemap } from "./launch-helpers";
import { skipWithout, watchConsoleErrors } from "./server-data";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("saved-views-test-reset")) {
      localStorage.clear();
      sessionStorage.setItem("saved-views-test-reset", "1");
    }
  });
  await enableAutomaticLaunchEntry(page);
});

async function ready(page: Page) {
  await page.goto("/");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await page.locator(".startup-loader-overlay").waitFor({ state: "detached", timeout: 30_000 }).catch(() => undefined);
}

async function setCamera(page: Page, longitude: number, latitude: number, zoom: number) {
  await page.evaluate(({ longitude: lon, latitude: lat, zoom: z }) => {
    window.__SMART_CAPEX_PLAN_MAP__?.jumpTo({ center: [lon, lat], zoom: z, bearing: 12, pitch: 0 });
  }, { longitude, latitude, zoom });
  await page.waitForTimeout(100);
}

async function setCoverageOpacity(page: Page, value: number) {
  const opacity = page.locator(".network-control-box input[type='range']");
  await opacity.evaluate((element, nextValue) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(element, String(nextValue));
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

async function networkConfiguration(page: Page) {
  return page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    return {
      center: map?.getCenter().toArray(),
      zoom: map?.getZoom(),
      clustering: (document.querySelector("#network-clustering-toggle") as HTMLInputElement | null)?.checked,
      coverageMode: document.querySelector(".network-control-box .network-mode-button.is-active")?.textContent?.trim(),
      coverageOpacity: (document.querySelector(".network-control-box input[type='range']") as HTMLInputElement | null)?.value,
      sources: map ? Object.keys(map.getStyle().sources).filter((id) => id.startsWith("network-")) : [],
      layers: map ? map.getStyle().layers?.filter((layer) => layer.id.startsWith("network-")).map((layer) => layer.id) : [],
    };
  });
}

async function saveView(page: Page, name: string) {
  await openExplorerTab(page, "Vues enregistrées");
  await page.getByRole("textbox", { name: "Nom de la nouvelle vue" }).fill(name);
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.locator(".view-name-btn", { hasText: name })).toBeVisible();
}

async function applyView(page: Page, name: string) {
  await openExplorerTab(page, "Vues enregistrées");
  await page.locator(".view-name-btn", { hasText: name }).click();
  await page.waitForTimeout(120);
  await openExplorerTab(page, "Couches territoriales");
}

test("saved views restore complete stable configuration through rapid switching and reload", async ({ page }) => {
  test.setTimeout(150_000);
  await skipWithout(page.request, "simulatedCoverage", "satellite");
  const pageErrors: string[] = [];
  const consoleErrors = watchConsoleErrors(page);
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await ready(page);
  await openExplorerTab(page, "Couches territoriales");
  await expect(page.getByText(/2884 sites/)).toBeVisible({ timeout: 30_000 });
  const clustering = page.locator("#network-clustering-toggle");
  if (!(await clustering.isChecked())) await clustering.check();
  await setCoverageOpacity(page, 0.55);
  await setCamera(page, 10.18, 36.8065, 9.5);
  await saveView(page, "Vue A");

  await selectBasemap(page, "Satellite");
  await setCamera(page, 9.55, 34.1, 5.8);
  await openExplorerTab(page, "Couches territoriales");
  await clustering.uncheck();
  await page.getByRole("button", { name: "Sites", exact: true }).click();
  await setCoverageOpacity(page, 0.35);
  await saveView(page, "Vue B");

  const expectedA = { zoom: 9.5, clustering: true, coverageMode: "Réseau", coverageOpacity: "0.55" };
  const expectedB = { zoom: 5.8, clustering: false, coverageMode: "Sites", coverageOpacity: "0.35" };
  for (const expected of [expectedA, expectedB, expectedA, expectedB, expectedA]) {
    await applyView(page, expected === expectedA ? "Vue A" : "Vue B");
    await expect.poll(async () => (await networkConfiguration(page)).clustering).toBe(expected.clustering);
    const state = await networkConfiguration(page);
    expect(state.zoom).toBeCloseTo(expected.zoom, 1);
    expect(state.coverageMode).toBe(expected.coverageMode);
    expect(state.coverageOpacity).toBe(expected.coverageOpacity);
    expect(state.sources.filter((id) => id === "network-sites-source")).toHaveLength(1);
    expect(new Set(state.layers).size).toBe(state.layers.length);
  }

  await page.reload();
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await openExplorerTab(page, "Vues enregistrées");
  await expect(page.locator(".view-name-btn", { hasText: "Vue A" })).toBeVisible();
  await expect(page.locator(".view-name-btn", { hasText: "Vue B" })).toBeVisible();
  await applyView(page, "Vue B");
  await expect.poll(async () => (await networkConfiguration(page)).clustering).toBe(false);

  expect(pageErrors).toEqual([]);
  expect(await consoleErrors()).toEqual([]);
});

test("saved views restore the camera and the layers, also after a reload", async ({ page }) => {
  test.setTimeout(60_000);
  await ready(page);
  const delegations = page.locator(".overlay-card", { hasText: "Délégations" }).locator('input[type="checkbox"]');
  const view = () => page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__!;
    return [...map.getCenter().toArray(), map.getZoom()].map((value) => Number(value.toFixed(2)));
  });
  await openExplorerTab(page, "Couches territoriales");
  await setCamera(page, 10.18, 36.81, 9.5);
  await delegations.check();
  await saveView(page, "Vue A");

  await openExplorerTab(page, "Couches territoriales");
  await setCamera(page, 9.55, 34.1, 7);
  await delegations.uncheck();
  await saveView(page, "Vue B");

  await applyView(page, "Vue A");
  await expect.poll(view).toEqual([10.18, 36.81, 9.5]);
  await expect(delegations).toBeChecked();

  await ready(page);
  await applyView(page, "Vue B");
  await expect.poll(view).toEqual([9.55, 34.1, 7]);
  await expect(delegations).not.toBeChecked();
});
