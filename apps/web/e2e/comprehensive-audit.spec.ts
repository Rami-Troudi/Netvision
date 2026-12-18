import { test, expect } from "@playwright/test";
import { enableAutomaticLaunchEntry, openExplorerTab, selectBasemap, submitMapSearch } from "./launch-helpers";
import * as fs from "fs";

interface AuditIssue {
  category: string;
  severity: string;
  feature: string;
  description: string;
  detail?: unknown;
}

interface NetworkEvent {
  url: string;
  status: number;
  method: string;
  timing?: number;
}

interface ConsoleEntry {
  type: string;
  text: string;
  location?: unknown;
}

test.describe("Comprehensive Feature Audit & Interactive Debugging", () => {
  const issues: AuditIssue[] = [];
  const networkEvents: NetworkEvent[] = [];
  const consoleMessages: ConsoleEntry[] = [];

  test("explore every feature, debug UI/UX, record flaws and performance", async ({ page }) => {
    test.setTimeout(120000);

    await enableAutomaticLaunchEntry(page);

    page.on("console", (msg) => {
      const type = msg.type();
      const text = msg.text();
      consoleMessages.push({ type, text, location: msg.location() });
      if (type === "error") {
        issues.push({
          category: "Console Error",
          severity: "High",
          feature: "Runtime Console",
          description: text,
          detail: msg.location(),
        });
      } else if (type === "warning" && (text.includes("deprecated") || text.includes("failed") || text.includes("WebGL"))) {
        issues.push({
          category: "Console Warning",
          severity: "Medium",
          feature: "Runtime Console",
          description: text,
        });
      }
    });

    page.on("pageerror", (err) => {
      issues.push({
        category: "Uncaught Exception",
        severity: "Critical",
        feature: "Page Runtime",
        description: err.message,
        detail: err.stack,
      });
    });

    page.on("response", (response) => {
      const status = response.status();
      const url = response.url();
      if (status >= 400 && !url.includes("/api/v1/telemetry")) {
        networkEvents.push({ url, status, method: response.request().method() });
        if (status >= 500) {
          issues.push({
            category: "Server Error (5xx)",
            severity: "High",
            feature: "Network Request",
            description: "HTTP " + status + " on " + url,
          });
        } else if (status === 404 && !url.includes("favicon.ico")) {
          issues.push({
            category: "Missing Resource (404)",
            severity: "Medium",
            feature: "Network Request",
            description: "HTTP 404 on " + url,
          });
        }
      }
    });

    await page.goto("http://localhost:43173/", { waitUntil: "networkidle" });
    await page.waitForTimeout(1000);

    const mapContainer = page.locator(".maplibregl-map, .map-container, #map");
    await expect(mapContainer).toBeVisible({ timeout: 10000 });
    const canvas = page.locator("canvas.maplibregl-canvas");
    await expect(canvas).toBeVisible({ timeout: 10000 });

    await openExplorerTab(page, "Couches territoriales");
    await page.waitForTimeout(500);

    const roadsToggle = page.locator('input#layer-toggle-roads, label:has-text("Réseau routier"), [data-layer-id="roads"] input');
    if (await roadsToggle.isVisible()) {
      await roadsToggle.click();
      await page.waitForTimeout(1200);
    }

    const popDotsToggle = page.locator('input#layer-toggle-population-dots, label:has-text("Points de population"), [data-layer-id="population-dots"] input');
    if (await popDotsToggle.isVisible()) {
      await popDotsToggle.click();
      await page.waitForTimeout(1000);
    }

    await openExplorerTab(page, "Vues enregistrées");
    await page.waitForTimeout(800);

    await openExplorerTab(page, "Filtres & Comparaison");
    await page.waitForTimeout(800);

    await submitMapSearch(page, "Tunis");
    await page.waitForTimeout(1500);

    try {
      await selectBasemap(page, "Plan");
      await page.waitForTimeout(500);
    } catch (e: unknown) {
      console.log("Basemap selector note:", e instanceof Error ? e.message : String(e));
    }

    await page.evaluate(() => {
      if (window.__SMART_CAPEX_PLAN_MAP__) {
        window.__SMART_CAPEX_PLAN_MAP__.setZoom(8);
      }
    });
    await page.waitForTimeout(1000);

    await page.evaluate(() => {
      if (window.__SMART_CAPEX_PLAN_MAP__) {
        window.__SMART_CAPEX_PLAN_MAP__.setZoom(12);
      }
    });
    await page.waitForTimeout(1000);

    const gpuRes = await page.evaluate(async () => {
      if (typeof window.__SMART_CAPEX_GPU_BENCHMARK__ === "function") {
        try {
          return { supported: true, data: await window.__SMART_CAPEX_GPU_BENCHMARK__(8) };
        } catch (e: unknown) {
          return { supported: true, error: e instanceof Error ? e.message : String(e) };
        }
      }
      return { supported: false };
    });
    console.log("GPU Benchmark:", JSON.stringify(gpuRes));

    const report = {
      timestamp: new Date().toISOString(),
      issues,
      networkEvents,
      consoleErrors: consoleMessages.filter((m) => m.type === "error"),
      consoleWarnings: consoleMessages.filter((m) => m.type === "warning"),
      gpuBenchmark: gpuRes,
    };

    fs.writeFileSync("/tmp/smart-capex-feature-audit.json", JSON.stringify(report, null, 2));
  });
});
