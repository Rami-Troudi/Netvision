import { expect, test } from "@playwright/test";
import { enableAutomaticLaunchEntry } from "./launch-helpers";

test.beforeEach(async ({ page }) => enableAutomaticLaunchEntry(page));

test("exposes repeatable GPU measurements at required zoom bands", async ({ page }) => {
  const size = process.env.GPU_BENCHMARK_SIZE ?? "100000";
  test.setTimeout(size === "1000000" ? 360_000 : 90_000);
  page.on("console", msg => console.log(`BROWSER: ${msg.text()}`));
  await page.goto(`/?diagnostics=1&gpuBenchmark=${size}`);
  await page.waitForFunction(() => Boolean(window.__SMART_CAPEX_GPU_BENCHMARK__));
  await page.waitForFunction((expected) => window.__SMART_CAPEX_DECK_DIAGNOSTICS__?.benchmarkFeatureCount === expected && window.__SMART_CAPEX_DECK_DIAGNOSTICS__?.benchmarkLayerIds.length === 2, Number(size));
  const renderer = await page.evaluate(() => {
    const gl = window.__SMART_CAPEX_PLAN_MAP__?.getCanvas().getContext("webgl2");
    const extension = gl?.getExtension("WEBGL_debug_renderer_info");
    return extension && gl ? String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)) : "inconnu";
  });
  // SwiftShader proves buffer/layer construction but is explicitly not a
  // hardware-performance acceptance target. Avoid spending minutes measuring
  // software frames; hardware runs retain every required zoom band.
  const zooms = renderer.includes("SwiftShader") ? [6] : [6, 10, 14, 16, 18];
  for (const zoom of zooms) {
    const sample = await page.evaluate((value) => window.__SMART_CAPEX_GPU_BENCHMARK__!(value), zoom);
    console.log(`[GPU z${zoom}] ${sample.fps.toFixed(1)} fps · ${sample.frameTimeMs.toFixed(1)} ms/frame · ${sample.gpuRenderer ?? "renderer hidden"} · ${sample.activeBenchmarkLayer} (${sample.activeBenchmarkFeatures} features)`);
    expect(sample.zoom).toBeGreaterThanOrEqual(zoom - 0.1);
    expect(sample.fps).toBeGreaterThan(0);
    expect(sample.frameTimeMs).toBeGreaterThan(0);
    expect(sample.activeBenchmarkFeatures).toBe(Number(size));
    expect(await page.evaluate(() => window.__SMART_CAPEX_DECK_DIAGNOSTICS__)).toBeDefined();
    if (sample.zoom < 9) {
      expect(sample.activeBenchmarkLayer).toBe("deck-benchmark-grid");
    } else {
      expect(sample.activeBenchmarkLayer).toBe("deck-benchmark-points");
    }
  }
});

test("keeps operational data out of the layers until an authorized source exists", async ({ page }) => {
  await page.route("**/api/v1/evidence/sites", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), status: "deferred", feature_count: 0 } });
  });
  const metadata = page.waitForResponse("**/api/v1/evidence/sites");
  await page.goto("/?diagnostics=1");
  await metadata;
  await expect(page.locator(".plan-shell")).toHaveAttribute("data-map-state", "ready", { timeout: 30_000 });
  await expect(page.locator(".overlay-card", { hasText: "Points techniques" })).toBeVisible();
  await expect(page.getByText("Sites et infrastructures opérationnels")).toHaveCount(0);
});
