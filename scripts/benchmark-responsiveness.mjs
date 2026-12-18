import { writeFile } from "node:fs/promises";
import playwright from "../apps/web/node_modules/@playwright/test/index.js";

const { chromium } = playwright;
const baseURL = (process.env.RESPONSIVENESS_BASE_URL ?? "http://localhost:43173").replace(/\/$/, "");
const outputPath = process.env.RESPONSIVENESS_OUTPUT ?? "analysis/phase5/local_responsiveness_reference.json";

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

function summary(values) {
  return {
    samples: values.length,
    median: percentile(values, 0.5),
    p90: percentile(values, 0.9),
    max: values.length ? Math.max(...values) : null,
    values,
  };
}

async function measureEntry(page, name, action) {
  const before = await page.evaluate((entryName) => performance.getEntriesByName(entryName).length, name);
  await action();
  await page.waitForFunction(
    ({ entryName, previousCount }) => performance.getEntriesByName(entryName).length > previousCount,
    { entryName: name, previousCount: before },
    { timeout: 15_000 },
  );
  return page.evaluate((entryName) => {
    const entries = performance.getEntriesByName(entryName);
    return entries[entries.length - 1]?.duration ?? null;
  }, name);
}

async function readinessSnapshot(page) {
  return page.evaluate(() => ({
    readiness: window.__SMART_CAPEX_READINESS__,
    network: window.__SMART_CAPEX_NETWORK_DIAGNOSTICS__,
    startup: performance.getEntriesByName("startup_total_ms").at(-1)?.duration ?? null,
    mapFirstFrame: performance.getEntriesByName("map_first_usable_frame_ms").at(-1)?.duration ?? null,
    deckFirstRender: performance.getEntriesByName("deck_first_render_ms").at(-1)?.duration ?? null,
    heap: performance.memory?.usedJSHeapSize ?? null,
  }));
}

function contextFor(site, revision) {
  return {
    site_id: site.id,
    site_name: site.properties.site_name,
    longitude: site.geometry.coordinates[0],
    latitude: site.geometry.coordinates[1],
    coverage_range_m: site.properties.coverage_range_m,
    urban_class: site.properties.urban_class,
    is_mock: true,
    technology_profile: site.properties.technology_profile,
    population_in_mock_footprint: 100,
    mock_footprint_area_km2: 1,
    population_density_per_km2: 100,
    built_up_area_km2: null,
    built_up_share: null,
    road_length_km: 1,
    governorate_code: null,
    governorate_name: null,
    delegation_code: null,
    delegation_name: null,
    context_revision: revision,
  };
}

async function dispatchSiteClick(page, item) {
  // Keep the MapLibre Point instance inside the page. Passing a serialized
  // {x, y} object to map.fire makes MapLibre treat it as an unbounded query
  // and can select a different nearby feature.
  await page.evaluate((coordinates) => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    if (!map) return;
    const point = map.project(coordinates);
    map.fire("click", { point, lngLat: map.unproject(point) });
  }, item.site.geometry.coordinates);
}

const browser = await chromium.launch({
  headless: true,
  args: ["--enable-precise-memory-info"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const contextRequests = [];
page.on("request", (request) => {
  if (/\/api\/v1\/network\/sites\/[^/]+\/context$/.test(new URL(request.url()).pathname)) contextRequests.push(request.url());
});

try {
  await page.goto(`${baseURL}/`, { waitUntil: "domcontentloaded" });
  await page.locator('.plan-shell[data-map-state="ready"]').waitFor({ timeout: 45_000 });
  await page.locator(".startup-loader-overlay").waitFor({ state: "hidden", timeout: 20_000 });
  await page.waitForFunction(() => Boolean(window.__SMART_CAPEX_NETWORK_DIAGNOSTICS__?.sourceFeatureCount));

  const startup = await readinessSnapshot(page);
  const inventoryResponse = await page.request.get(`${baseURL}/api/v1/network/sites`);
  const inventory = await inventoryResponse.json();
  const renderer = await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    const canvas = map?.getCanvas();
    const gl = canvas?.getContext("webgl2") ?? canvas?.getContext("webgl");
    const extension = gl?.getExtension("WEBGL_debug_renderer_info");
    const value = extension && gl ? String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)) : "unknown";
    return { renderer: value, software: /swiftshader|llvmpipe|softpipe|software|basic render/i.test(value) };
  });

  const sitesToggle = page.getByLabel("Sites synthétiques", { exact: false });
  const coverageToggle = page.getByLabel("Couverture simulée", { exact: false });
  if (!(await sitesToggle.isChecked())) await sitesToggle.check();
  if (!(await coverageToggle.isChecked())) await coverageToggle.check();

  await page.evaluate(() => window.__SMART_CAPEX_PLAN_MAP__?.jumpTo({ center: [10.18, 36.81], zoom: 10.3 }));
  await page.locator("#network-clustering-toggle").uncheck();
  // Let the instant camera move finish before sampling screen coordinates. A
  // rendered feature list can briefly describe the previous viewport.
  await page.waitForTimeout(750);
  await page.waitForFunction(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    return Boolean(map?.queryRenderedFeatures({ layers: ["network-site-raw-points"] }).length);
  }, { timeout: 20_000 });

  const clickPoints = await page.evaluate(() => {
    const map = window.__SMART_CAPEX_PLAN_MAP__;
    if (!map) return [];
    const candidates = map.queryRenderedFeatures({ layers: ["network-site-raw-points"] })
      .filter((feature) => feature.geometry.type === "Point")
      .map((feature) => {
        const coordinates = feature.geometry.coordinates;
        const point = map.project(coordinates);
        return {
          id: String(feature.properties?.site_id ?? feature.id),
          point: { x: point.x, y: point.y },
          site: {
            id: String(feature.properties?.site_id ?? feature.id),
            geometry: { coordinates },
            properties: feature.properties,
          },
        };
      })
      .filter(({ point }) => point.x > 500 && point.x < 900 && point.y > 240 && point.y < 700);
    const selected = [];
    for (const candidate of candidates) {
      if (selected.every((other) => Math.hypot(other.point.x - candidate.point.x, other.point.y - candidate.point.y) > 18)) {
        selected.push(candidate);
      }
      if (selected.length >= 20) break;
    }
    return selected;
  });
  if (clickPoints.length < 13) throw new Error("Fewer than thirteen visible sites were available for the local benchmark");

  const firstVisual = [];
  const contextComplete = [];
  for (const item of clickPoints.slice(0, 10)) {
    const contextEntriesBeforeClick = await page.evaluate(() => performance.getEntriesByName("network_site_click_context_complete_ms").length);
    try {
      firstVisual.push(await measureEntry(page, "network_site_click_first_visual_ms", async () => {
        await dispatchSiteClick(page, item);
      }));
    } catch (error) {
      const debug = await page.evaluate(() => ({
        point: window.__SMART_CAPEX_PLAN_MAP__?.getCenter(),
        rendered: window.__SMART_CAPEX_PLAN_MAP__?.queryRenderedFeatures({ layers: ["network-site-raw-points"] }).length,
        heading: document.querySelector(".inspector-title")?.textContent ?? null,
        diagnostics: window.__SMART_CAPEX_NETWORK_DIAGNOSTICS__,
      }));
      console.error(JSON.stringify({ failed_site: item.id, point: item.point, debug }));
      throw error;
    }
    await page.waitForFunction(
      (previousCount) => performance.getEntriesByName("network_site_click_context_complete_ms").length > previousCount,
      contextEntriesBeforeClick,
      { timeout: 15_000 },
    );
    contextComplete.push(await page.evaluate(() => {
      const entries = performance.getEntriesByName("network_site_click_context_complete_ms");
      return entries[entries.length - 1]?.duration ?? null;
    }));
  }

  const cacheRequestsBefore = contextRequests.length;
  const cacheHit = await measureEntry(page, "network_site_click_context_complete_ms", async () => {
    await dispatchSiteClick(page, clickPoints[0]);
  });
  const cacheRequestsAfter = contextRequests.length;

  const rapidItems = clickPoints.slice(10, 13);
  const delayBySite = new Map([[rapidItems[0].id, 260], [rapidItems[1].id, 140], [rapidItems[2].id, 10]]);
  await page.route("**/api/v1/network/sites/*/context", async (route) => {
    const siteId = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-2));
    const site = rapidItems.find((item) => item.id === siteId)?.site ?? rapidItems[2].site;
    await new Promise((resolve) => setTimeout(resolve, delayBySite.get(siteId) ?? 10));
    try {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(contextFor(site, `benchmark-${siteId}`)),
      });
    } catch {
      // Aborted A/B requests are expected in this test.
    }
  });
  for (const item of rapidItems) await dispatchSiteClick(page, item);
  await page.waitForFunction(() => document.querySelector(".version-label")?.textContent?.includes("benchmark-") === true, { timeout: 15_000 });
  const rapidClick = await page.evaluate(() => ({
    selectedHeading: document.querySelector(".inspector-title")?.textContent ?? null,
    reference: document.querySelector(".version-label")?.textContent ?? null,
  }));
  await page.unroute("**/api/v1/network/sites/*/context");

  const modeToSites = [];
  const modeToReseau = [];
  const sitesMode = page.locator("button.mode-btn").filter({ hasText: /^Sites$/ });
  const reseauMode = page.locator("button.mode-btn").filter({ hasText: /^Réseau$/ });
  await reseauMode.click();
  for (let index = 0; index < 10; index += 1) {
    modeToSites.push(await measureEntry(page, "coverage_mode_first_visual_ms", () => sitesMode.click()));
    modeToReseau.push(await measureEntry(page, "coverage_mode_first_visual_ms", () => reseauMode.click()));
  }

  const clusteringOff = [];
  const clusteringOn = [];
  const clusteringToggle = page.locator("#network-clustering-toggle");
  await clusteringToggle.check();
  for (let index = 0; index < 10; index += 1) {
    clusteringOff.push(await measureEntry(page, "clustering_toggle_first_visual_ms", () => clusteringToggle.uncheck()));
    clusteringOn.push(await measureEntry(page, "clustering_toggle_first_visual_ms", () => clusteringToggle.check()));
  }

  const after = await readinessSnapshot(page);
  const result = {
    generated_at: new Date().toISOString(),
    base_url: baseURL,
    browser: "Playwright bundled Chromium",
    headless: true,
    renderer,
    dataset_revision: inventory.dataset_revision ?? startup.network?.networkDatasetRevision ?? null,
    inventory_sites: inventory.features?.length ?? null,
    readiness: startup.readiness,
    startup: {
      startup_total_ms: startup.startup,
      map_first_usable_frame_ms: startup.mapFirstFrame,
      deck_first_render_ms: startup.deckFirstRender,
    },
    measurement_notes: {
      site_click_first_visual_ms: "Local inspector handoff mark; compositor paint is not directly observable from this harness.",
      mode_and_clustering_first_visual_ms: "First requestAnimationFrame after state change; compositor paint is not directly observable from this harness.",
    },
    network_preparation: {
      fetch_ms: startup.network?.networkFetchDurationMs ?? null,
      parse_ms: startup.network?.networkParseDurationMs ?? null,
      fetch_parse_ms: startup.network?.networkFetchParseDurationMs ?? null,
      site_index_ms: startup.network?.siteIndexBuildDurationMs ?? null,
      site_index_size: startup.network?.siteIndexSize ?? null,
      cluster_source_index_ms: startup.network?.clusterSourceIndexDurationMs ?? null,
      raw_source_index_ms: startup.network?.rawSourceIndexDurationMs ?? null,
      source_installation_ms: startup.network?.sourceInstallationDurationMs ?? null,
    },
    site_click_first_visual: summary(firstVisual),
    site_context_complete: summary(contextComplete),
    site_context_cache: {
      cache_hit_duration_ms: cacheHit,
      requests_before: cacheRequestsBefore,
      requests_after: cacheRequestsAfter,
      no_new_request: cacheRequestsBefore === cacheRequestsAfter,
      rapid_click: rapidClick,
    },
    reseau_to_sites: summary(modeToSites),
    sites_to_reseau: summary(modeToReseau),
    clustering_off: summary(clusteringOff),
    clustering_on: summary(clusteringOn),
    memory: {
      heap_after_startup_bytes: startup.heap,
      heap_after_interactions_bytes: after.heap,
      heap_delta_bytes: startup.heap !== null && after.heap !== null ? after.heap - startup.heap : null,
    },
  };
  await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
