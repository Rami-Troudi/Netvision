import { test, expect } from "@playwright/test";
import path from "node:path";
import { enableAutomaticLaunchEntry, selectBasemap } from "./launch-helpers";

test.beforeEach(async ({ page }) => {
  page.on("console", (msg) => {
    console.log("BROWSER_LOG:", msg.type(), msg.text());
  });
  page.on("pageerror", (err) => {
    console.log("BROWSER_PAGE_ERROR:", err.message);
  });
  await enableAutomaticLaunchEntry(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
});

import { fileURLToPath } from "node:url";
const __dirname = fileURLToPath(new URL(".", import.meta.url));
const SCREENSHOT_DIR = path.resolve(
  __dirname,
  "../../../analysis/phase5/screenshots/current_network"
);

test.describe("Sousse Current Network Visualization Pilot", () => {
  test("generates the 5 required 1920x1080 screenshots and validates network UI", async ({
    page,
  }) => {
    test.setTimeout(90_000);

    // Navigate to local application
    await page.goto("/");
    await expect(page.locator(".plan-shell")).toHaveAttribute(
      "data-map-state",
      "ready",
      { timeout: 35_000 }
    );
    await expect(page.locator(".startup-loader-overlay")).toBeHidden({
      timeout: 15_000,
    });

    // Wait for network sites source to load
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const map = (
              window as unknown as {
                __SMART_CAPEX_PLAN_MAP__?: {
                  getSource: (id: string) => unknown;
                };
              }
            ).__SMART_CAPEX_PLAN_MAP__;
            return Boolean(map && (map.getSource("network-sites-source") || map.getSource("sousse-sites-source")));
          }),
        { timeout: 15_000 }
      )
      .toBe(true);

    const diag = await page.evaluate(() => {
      const map = (window as unknown as { __SMART_CAPEX_PLAN_MAP__?: maplibregl.Map }).__SMART_CAPEX_PLAN_MAP__;
      if (!map) return "No map";
      return {
        hasCoverageSource: Boolean(map.getSource("network-coverage-source") || map.getSource("sousse-coverage-source")),
        hasCoverageLayer: Boolean(map.getLayer("network-coverage-layer") || map.getLayer("sousse-coverage-layer")),
        allLayers: map.getStyle().layers.map(l => l.id).filter(id => id.includes("network") || id.includes("anchor"))
      };
    });
    console.log("MAP_DIAGNOSTICS:", JSON.stringify(diag));

    // ─── 1. Screenshot 1: Clusters Overview (Zoom 8.8) ────────────────────────
    await page.evaluate(() => {
      const map = (
        window as unknown as {
          __SMART_CAPEX_PLAN_MAP__?: {
            jumpTo: (opt: { center: [number, number]; zoom: number }) => void;
          };
        }
      ).__SMART_CAPEX_PLAN_MAP__;
      map?.jumpTo({ center: [10.55, 35.85], zoom: 8.8 });
    });

    await page.waitForTimeout(2000);
    const screenshot1Path = path.join(
      SCREENSHOT_DIR,
      "sousse-clusters-plan-1920x1080.png"
    );
    await page.screenshot({ path: screenshot1Path });

    // ─── 2. Screenshot 2: Individual Site Footprints Mode (Zoom 11.5) ──────────
    await page.evaluate(() => {
      const map = (
        window as unknown as {
          __SMART_CAPEX_PLAN_MAP__?: {
            jumpTo: (opt: { center: [number, number]; zoom: number }) => void;
          };
        }
      ).__SMART_CAPEX_PLAN_MAP__;
      map?.jumpTo({ center: [10.60, 35.83], zoom: 11.5 });
    });

    // Click "Sites" mode button
    const sitesModeBtn = page.locator("button.mode-btn", { hasText: "Sites" });
    await expect(sitesModeBtn).toBeVisible({ timeout: 5000 });
    await sitesModeBtn.click();
    await expect(sitesModeBtn).toHaveClass(/active/);

    await page.waitForTimeout(2000);
    const screenshot2Path = path.join(
      SCREENSHOT_DIR,
      "sousse-site-footprints-plan-1920x1080.png"
    );
    await page.screenshot({ path: screenshot2Path });

    // ─── 3. Screenshot 3: Continuous Network Strength Mode (Plan) ─────────────
    const networkModeBtn = page.locator("button.mode-btn", {
      hasText: "Réseau",
    });
    await networkModeBtn.click();
    await expect(networkModeBtn).toHaveClass(/active/);

    await page.evaluate(() => {
      const map = (
        window as unknown as {
          __SMART_CAPEX_PLAN_MAP__?: {
            jumpTo: (opt: { center: [number, number]; zoom: number }) => void;
          };
        }
      ).__SMART_CAPEX_PLAN_MAP__;
      map?.jumpTo({ center: [10.61, 35.84], zoom: 11.8 });
    });

    await page.waitForTimeout(2000);
    const screenshot3Path = path.join(
      SCREENSHOT_DIR,
      "sousse-network-strength-plan-1920x1080.png"
    );
    await page.screenshot({ path: screenshot3Path });

    // ─── 4. Screenshot 4: Network Strength on Satellite ───────────────────────
    await selectBasemap(page, "Satellite");
    await page.waitForTimeout(3000);

    const screenshot4Path = path.join(
      SCREENSHOT_DIR,
      "sousse-network-strength-satellite-1920x1080.png"
    );
    await page.screenshot({ path: screenshot4Path });

    // ─── 5. Screenshot 5: Selected Site + Inspector ───────────────────────────
    await selectBasemap(page, "Plan");
    await page.waitForTimeout(1000);

    // Select a site near center of screen
    const bestPoint = await page.evaluate(() => {
      const map = (window as unknown as {
        __SMART_CAPEX_PLAN_MAP__?: {
          queryRenderedFeatures: (pt?: unknown, opt?: { layers: string[] }) => Array<{
            geometry: { coordinates: [number, number] };
            properties: { site_id: string };
          }>;
          project: (coords: [number, number]) => { x: number; y: number };
          getLayer?: (id: string) => unknown;
        };
      }).__SMART_CAPEX_PLAN_MAP__;
      if (!map) return null;
      const features = map.queryRenderedFeatures(undefined, {
        layers: ["network-site-points"].filter((l) => (map.getLayer ? Boolean(map.getLayer(l)) : true)),
      });
      if (!features.length) return null;
      let best = null;
      let bestDist = Infinity;
      for (const f of features) {
        const pt = map.project(f.geometry.coordinates);
        const dist = Math.hypot(pt.x - 960, pt.y - 540);
        if (dist < bestDist) {
          bestDist = dist;
          best = { pt, site_id: f.properties.site_id };
        }
      }
      return best;
    });

    expect(bestPoint).not.toBeNull();
    if (bestPoint) {
      await page.mouse.click(bestPoint.pt.x, bestPoint.pt.y);
    }

    // Wait for Inspector drawer with telecom content
    const inspectorEl = page.locator(".telecom-site-inspector");
    await expect(inspectorEl).toBeVisible({ timeout: 10_000 });

    // Assert key content in Inspector
    const inspectorText = await page.locator(".inspector-content").textContent();
    expect(inspectorText).toContain("RÉSEAU");
    expect(inspectorText).toContain("4G LTE");
    expect(inspectorText).toContain("Portée simulée");
    expect(inspectorText).toContain("Population estimée dans l'emprise");
    expect(inspectorText).toContain("Routes");
    expect(inspectorText).toContain("Sousse");

    // Assert NO forbidden KPIs
    const forbidden = ["RSRP", "RSRQ", "SINR", "PRB", "Throughput", "Trafic", "Congestion"];
    for (const term of forbidden) {
      expect(inspectorText).not.toContain(term);
    }

    await page.waitForTimeout(1500);
    const screenshot5Path = path.join(
      SCREENSHOT_DIR,
      "sousse-selected-site-inspector-1920x1080.png"
    );
    await page.screenshot({ path: screenshot5Path });
  });
});
