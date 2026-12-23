import { expect, test, type Page } from "@playwright/test";
import { enableAutomaticLaunchEntry, openExplorerTab, selectBasemap, submitMapSearch } from "./launch-helpers";
import { skipWithout } from "./server-data";

test.beforeEach(async ({ page }) => enableAutomaticLaunchEntry(page));

const thematicLayerIds = [
  "ins-governorate-fill",
  "ins-delegation-fill",
  "ins-imada-fill",
  "ghsl-pop-2025",
  "ghsl-builts-2025",
  "ghsl-smod-2025",
  "esa-worldcover-2021",
  "copernicus-elevation",
  "copernicus-hillshade",
];

async function ready(page: Page) {
  await page.goto("/");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
}

async function visibleThematicLayers(page: Page): Promise<string[]> {
  return page.evaluate((ids) => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    return ids.filter((id) => map?.getLayer(id) && map.getLayoutProperty(id, "visibility") !== "none");
  }, thematicLayerIds);
}

test("normal mode keeps one thematic layer and compare mode keeps exactly two", async ({ page }) => {
  await skipWithout(page.request, "raster:ghsl-pop-2025", "raster:ghsl-builts-2025", "raster:ghsl-smod-2025", "raster:esa-worldcover-2021");
  await ready(page);
  const overlayCard = (name: string) => page.locator(".overlay-card", { hasText: name });
  const card = (name: string) => overlayCard(name).locator('input[type="checkbox"]');
  await card("Répartition de la population").check();
  await card("Surface bâtie").check();
  await expect(card("Répartition de la population")).not.toBeChecked();
  await expect(card("Surface bâtie")).toBeChecked();

  await openExplorerTab(page, "Filtres & Comparaison");
  await page.getByRole("checkbox", { name: "Activer le mode comparaison" }).check();
  await openExplorerTab(page, "Couches territoriales");
  await card("Degré d’urbanisation").check();
  await expect(overlayCard("Degré d’urbanisation")).toContainText("affiché", { timeout: 15_000 });
  await card("Occupation du sol").check();
  await expect.poll(() => visibleThematicLayers(page)).toEqual(["ghsl-smod-2025", "esa-worldcover-2021"]);
  await expect(card("Surface bâtie")).not.toBeChecked();
});

test("synthetic fixtures remain isolated to diagnostics mode", async ({ page }) => {
  await ready(page);
  await expect(page.getByText("Points techniques")).toHaveCount(0);
  await page.goto("/?diagnostics=1");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await expect(page.locator(".overlay-card", { hasText: "Points techniques" })).toBeVisible();
});

test("satellite preflight receives a real image and returns to Plan", async ({ page }) => {
  await skipWithout(page.request, "satellite");
  await ready(page);
  const response = await page.request.get("/tiles/satellite/6/25/33");
  expect(response.ok()).toBe(true);
  expect(response.headers()["content-type"]).toContain("image/");
  expect((await response.body()).byteLength).toBeGreaterThan(1000);
  await selectBasemap(page, "Satellite");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-mode", "satellite", { timeout: 15_000 });
  await selectBasemap(page, "Plan");
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-mode", "plan");
});

test("command palette traps focus and restores the invoking control", async ({ page }) => {
  await ready(page);
  const trigger = page.getByRole("button", { name: "Palette de commandes" });
  await trigger.focus();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Recherche et commandes" });
  await expect(dialog.getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

for (const [width, height] of [[1920, 1080], [1440, 900], [1366, 768], [834, 1112], [768, 1024], [390, 844], [360, 800]]) {
  test(`viewport ${width}x${height} has no horizontal overflow`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".plan-shell")).toBeVisible();
    const geometry = await page.evaluate(() => ({ width: innerWidth, body: document.body.scrollWidth, root: document.documentElement.scrollWidth }));
    expect(geometry.body, `${width}x${height} body overflow`).toBeLessThanOrEqual(geometry.width);
    expect(geometry.root, `${width}x${height} root overflow`).toBeLessThanOrEqual(geometry.width);
    const selectors = [".brand-section", ".search-widget", ".basemap-control-pill", ".diagnostics-toggle", ".layer-explorer-dock", ".legend-dock", ".map-statusbar"];
    const boxes = await page.evaluate((items) => Object.fromEntries(items.flatMap((selector) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element || getComputedStyle(element).display === "none") return [];
      const rect = element.getBoundingClientRect();
      return [[selector, { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }]];
    })), selectors);
    const entries = Object.entries(boxes) as Array<[string, { left: number; right: number; top: number; bottom: number }]>;
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        const [aName, a] = entries[i];
        const [bName, b] = entries[j];
        const overlaps = Math.max(a.left, b.left) < Math.min(a.right, b.right)
          && Math.max(a.top, b.top) < Math.min(a.bottom, b.bottom);
        expect(overlaps, `${width}x${height}: ${aName} overlaps ${bName}`).toBe(false);
      }
    }
  });
}

test("desktop inspector repositions secondary controls without collisions", async ({ page }) => {
  await skipWithout(page.request, "boundaries");
  await page.setViewportSize({ width: 1440, height: 900 });
  await ready(page);
  await submitMapSearch(page, "Tunis");
  const result = page.getByRole("list", { name: "Résultats de recherche" }).getByRole("button").first();
  await expect(result).toBeVisible();
  await result.evaluate((element) => (element as HTMLButtonElement).click());
  await expect(page.locator(".unified-inspector")).toBeVisible();
  const inspector = await page.locator(".unified-inspector").boundingBox();
  const legend = await page.locator(".legend-dock").boundingBox();
  const spatialTools = await page.locator(".spatial-tool-container").boundingBox();
  for (const secondary of [legend, spatialTools]) {
    expect(inspector && secondary
      && Math.max(inspector.x, secondary.x) < Math.min(inspector.x + inspector.width, secondary.x + secondary.width)
      && Math.max(inspector.y, secondary.y) < Math.min(inspector.y + inspector.height, secondary.y + secondary.height)).toBe(false);
  }
});
