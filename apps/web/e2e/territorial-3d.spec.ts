import { test, expect } from "@playwright/test";
import { enableAutomaticLaunchEntry } from "./launch-helpers";

test.beforeEach(async ({ page }) => {
  await enableAutomaticLaunchEntry(page);
});

test.describe("National 2D / 3D Territorial Exploration", () => {
  test("renders 2D | 3D switch at bottom center with 2D active by default", async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto("/");
    await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
    await expect(page.locator(".startup-loader-overlay")).toBeHidden({ timeout: 15_000 });

    const switchEl = page.locator(".view-mode-switch");
    await expect(switchEl).toBeVisible({ timeout: 10_000 });

    const btn2D = switchEl.locator("button", { hasText: "2D" });
    const btn3D = switchEl.locator("button", { hasText: "3D" });

    await expect(btn2D).toBeVisible();
    await expect(btn3D).toBeVisible();
    await expect(btn2D).toHaveClass(/active/);
    await expect(btn3D).not.toHaveClass(/active/);
  });

  test("smoothly switches to 3D mode and activates terrain and pitch", async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto("/");
    await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
    await expect(page.locator(".startup-loader-overlay")).toBeHidden({ timeout: 15_000 });

    const switchEl = page.locator(".view-mode-switch");
    const btn2D = switchEl.locator("button", { hasText: "2D" });
    const btn3D = switchEl.locator("button", { hasText: "3D" });

    // Click 3D button directly
    await btn3D.click();
    await expect(btn3D).toHaveClass(/active/, { timeout: 5_000 });
    await expect(btn2D).not.toHaveClass(/active/);

    await expect.poll(async () => page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
      if (!map) return false;
      const terrain = map.getTerrain();
      const source = map.getSource("terrain-dem-source") as { serialize: () => { tiles?: string[] } } | undefined;
      const tiles: string[] = source?.serialize().tiles ?? [];
      return map.getPitch() >= 35
        && terrain?.source === "terrain-dem-source"
        && tiles.some((url) => url.includes("resampling=nearest"));
    }), { timeout: 10_000 }).toBe(true);

    // Click 2D to restore flat view
    await btn2D.click();
    await expect(btn2D).toHaveClass(/active/, { timeout: 5_000 });
    await expect(btn3D).not.toHaveClass(/active/);

    await expect.poll(async () => page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
      return Boolean(map && map.getPitch() <= 5 && !map.getTerrain());
    }), { timeout: 10_000 }).toBe(true);
  });

  test("restores 3D mode from URL query parameters", async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto("/?lat=36.80650&lon=10.18150&z=12.00&mode3d=1&pitch=50.0&bearing=-8.0");
    await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
    await expect(page.locator(".startup-loader-overlay")).toBeHidden({ timeout: 15_000 });

    const btn3D = page.locator(".view-mode-switch button", { hasText: "3D" });
    await expect(btn3D).toHaveClass(/active/, { timeout: 10_000 });

  });
  test("survives 20 mode toggles without replacing the map canvas", async ({ page }) => {
    test.setTimeout(60_000);
    const consoleErrors: string[] = [];
    const failedUrls: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("response", (response) => {
      if (response.status() >= 400) failedUrls.push(`${response.status()} ${response.url()}`);
    });
    await page.goto("/");
    await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
    await expect(page.locator(".startup-loader-overlay")).toBeHidden({ timeout: 15_000 });
    const btn2D = page.getByRole("radio", { name: "2D" });
    const btn3D = page.getByRole("radio", { name: "3D" });
    await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(".maplibregl-canvas");
      if (!canvas) throw new Error("MapLibre canvas unavailable");
      canvas.dataset.terrainToggleSentinel = "persistent";
    });
    for (let index = 0; index < 10; index += 1) {
      await btn3D.click();
      await expect(btn3D).toHaveAttribute("aria-checked", "true");
      await btn2D.click();
      await expect(btn2D).toHaveAttribute("aria-checked", "true");
    }
    await expect.poll(async () => page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
      const canvas = document.querySelector<HTMLCanvasElement>(".maplibregl-canvas");
      return Boolean(map && !map.getTerrain() && map.getPitch() <= 5 && canvas?.dataset.terrainToggleSentinel === "persistent");
    }), { timeout: 10_000 }).toBe(true);
    expect({ consoleErrors, failedUrls }).toEqual({ consoleErrors: [], failedUrls: [] });
  });
});
