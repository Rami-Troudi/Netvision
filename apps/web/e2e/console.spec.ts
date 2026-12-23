// The main paths of the console at /netvision. Needs only the web server:
// console-fixtures.ts answers the API and the map tiles.
import { readFile } from "node:fs/promises";
import { test as base, expect, type Download, type Page } from "@playwright/test";
import { BALANCED, CELL_5G, DAYS, mockApi, NEW_BAND, type MockApi } from "./console-fixtures";

/** Every test also fails on a console error, a page error or an unknown request. */
const test = base.extend<{ api: MockApi }>({
  api: [async ({ page }, provide) => {
    const errors: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(e.message));
    const api = await mockApi(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    // The map then jumps to a cell instead of flying there.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await provide(api);
    expect(errors.filter((text) => !api.expectedErrors.some((known) => known.test(text)))).toEqual([]);
    expect(api.unexpected).toEqual([]);
  }, { auto: true }],
});

const stat = (page: Page, id: string) => page.locator(`#${id} .stat-value`);

async function open(page: Page) {
  await page.goto("/netvision");
  await expect(page.locator("#loading-overlay")).toBeHidden();
  await expect(stat(page, "stat-total")).toHaveText("8");
}

async function pick(page: Page, cell: string) {
  await page.locator("#cell-search").fill(cell);
  await page.locator("#search-results").getByRole("button", { name: cell }).click();
  await expect(page.locator("#cell-history")).toContainText(cell);
}

async function csv(download: Download): Promise<string[]> {
  const text = await readFile(await download.path(), "utf8");
  expect(text.charCodeAt(0)).toBe(0xfeff); // Excel needs it to read accents.
  return text.slice(1).split(/\r?\n/);
}

test("shows the network, and the totals follow the day", async ({ page }) => {
  await open(page);
  await expect(page.locator("#data-badge")).toBeVisible();
  await expect(page.locator("#time-current-label")).toHaveText("07-01-2026");
  await expect(stat(page, "stat-congested")).toHaveText("3");
  await expect(stat(page, "stat-high-load")).toHaveText("1");
  await expect(stat(page, "stat-healthy")).toHaveText("4");
  await expect(page.locator("#alerts-list .alert-item")).toHaveCount(3);
  // The map really draws the sites.
  await expect.poll(() => page.evaluate(() => {
    const map = (window as unknown as { __NETVISION_MAP__: import("maplibre-gl").Map }).__NETVISION_MAP__;
    return map.queryRenderedFeatures({ layers: ["sites-points"] }).length;
  })).toBeGreaterThanOrEqual(3);

  await page.locator("#time-prev").click();
  await expect(page.locator("#time-current-label")).toHaveText("06-01-2026");
  await expect(stat(page, "stat-congested")).toHaveText("2");

  await page.locator("#time-slider").fill("0");
  await expect(page.locator("#time-current-label")).toHaveText("05-01-2026");
  await expect(stat(page, "stat-congested")).toHaveText("1");
  await expect(stat(page, "stat-high-load")).toHaveText("0");
  await expect(page.locator("#alert-count")).toHaveText("1");
  await expect(page.locator("#time-prev")).toBeDisabled();
});

test("a day without a measurement of a cell leaves the monthly figures alone", async ({ page }) => {
  await page.route(`**/api/v1/v3/console/days/${DAYS[1]}`, (route) => {
    const quiet = Array.from({ length: 8 }, () => 30);
    return route.fulfill({ json: { day: DAYS[1], prb: [null, ...quiet.slice(1)], throughput_kbps: quiet, users: quiet, traffic_gb: quiet, cqi: quiet, ta_p90_m: quiet, congested: quiet.map(() => false) } });
  });
  await open(page);
  await expect(page.locator("#summary-lost-ue")).toHaveText("60");
  await page.locator("#time-prev").click();
  await expect(page.locator("#time-current-label")).toHaveText("06-01-2026");
  await expect(stat(page, "stat-healthy")).toHaveText("7");
  await expect(page.locator("#summary-lost-ue")).toHaveText("60");
  await expect(page.locator("#summary-to-treat")).toHaveText("3");
});

test("the cell panel and the map controls never cover each other", async ({ page }) => {
  await open(page);
  await pick(page, BALANCED);
  await page.getByRole("button", { name: "Simulate this action" }).click();
  await expect(page.locator("#action-result")).toContainText("Busy-hour load falls");
  for (const [width, height] of [[1440, 900], [1100, 768], [1024, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    const panel = (await page.locator("#cell-info-panel").boundingBox())!;
    for (const box of await page.locator("#map-wrapper :is(.control-group, .map-status-line):visible").all()) {
      const b = (await box.boundingBox())!;
      const apart = b.x + b.width <= panel.x || b.y + b.height <= panel.y;
      expect(apart, `${await box.innerText()} at ${width} px`).toBe(true);
    }
  }
});

test("search finds a cell and selects it", async ({ page }) => {
  await open(page);
  const input = page.locator("#cell-search");
  const results = page.locator("#search-results");
  await input.fill("medina"); // The site is written with an accent.
  await expect(results.getByRole("button")).toHaveCount(1);
  await input.fill("demo coast"); // Without boundaries, a place finds its sites.
  await expect(results.getByRole("button")).toHaveText([/Harbour Demo/]);
  await input.fill("no such cell");
  await expect(results).toContainText("Nothing found");

  await input.fill("b-s1-n3500");
  await expect(results.getByRole("button")).toHaveText([/DEMO-B-S1-N3500/]);
  await input.press("Enter");
  await expect(page.locator("#cell-info-panel")).toBeVisible();
  await expect(page.locator("#cell-info-name")).toContainText("Harbour Demo");
  await expect(page.locator("#cell-history")).toContainText("1 of 3 days congested");
  await expect(page.locator("#site-planning-selected-cell")).toContainText(CELL_5G);
  await expect(results.getByRole("button")).toHaveCount(0);
});

test("the worklist ranks, filters, exports and opens a cell", async ({ page }) => {
  await open(page);
  await page.locator("#btn-worklist").click();
  const cells = page.locator("#worklist-rows .link-btn");
  await expect(cells).toHaveText([BALANCED, NEW_BAND, CELL_5G]);

  const saved = page.waitForEvent("download");
  await page.locator("#worklist-export").click();
  const lines = await csv(await saved);
  expect(lines[0]).toBe("rank,scope,day,cell_name,site,place,technology,band,latitude,longitude,prb_load_pct,throughput_kbps,active_users,cqi,congested,days_congested,days_observed,lost_users_month,lost_gb_month,recommended_action,family,recovered_users_month,recovered_gb_month,reason");
  expect(lines.slice(1).map((l) => l.split(",")[3])).toEqual([BALANCED, NEW_BAND, CELL_5G]);

  await page.locator("#worklist-show").selectOption("all");
  await expect(cells).toHaveCount(8);
  await page.locator("#worklist-family").selectOption("CAPEX");
  await expect(cells).toHaveText([NEW_BAND]);
  await cells.click();
  await expect(page.locator("#worklist-modal")).toBeHidden();
  await expect(page.locator("#cell-history")).toContainText(NEW_BAND);
  await expect(page.locator("#reco-list")).toContainText("Band missing on the site: L800");
});

test("a recommendation is simulated and its result shown", async ({ page }) => {
  await open(page);
  await pick(page, BALANCED);
  await expect(page.locator("#reco-list")).toContainText("1 other band of this sector below 70% PRB");
  await page.getByRole("button", { name: "Simulate this action" }).click();
  const result = page.locator("#action-result");
  await expect(result).toContainText("Busy-hour load falls by 20.0 points.");
  await expect(result).toContainText("Load: 90.0%");
  await expect(result).toContainText("Load: 70.0%");
  await expect(result).toContainText("DEMO-A-S1-L2100");
  await expect(result).toContainText("9 test cases in 10 would end between 60% and 80% load.");
});

test("an action without a validated effect answers No prediction, not a failure", async ({ page, api }) => {
  api.expectedErrors.push(/status of 422/);
  await open(page);
  await pick(page, CELL_5G);
  await page.getByRole("button", { name: "Simulate this action" }).click();
  await expect(page.locator("#action-result")).toHaveText("No prediction: the effect of this action is not validated.");
});

test("the simulator never sends a value out of range, nor an action that cannot apply", async ({ page }) => {
  await open(page);
  await pick(page, BALANCED);
  await page.locator("#action-panel .panel-fold").click();
  const action = page.locator("#action-select");
  const value = page.locator("#param-value");
  const run = page.locator("#action-run");
  await expect(action.locator("option[value=neighbour_offload]")).toContainText("not possible here");
  await action.selectOption("neighbour_offload");
  await expect(page.locator("#action-params")).toContainText("No helper cell is available.");
  await expect(run).toBeDisabled();

  await action.selectOption("interband_balancing");
  await expect(value).toHaveValue("32"); // The share needed to go below 80% PRB.
  await expect(page.locator("[data-share-needed]")).toContainText("Safer: 41%.");
  for (const [typed, used] of [["500", "50"], ["-5", "10"]]) {
    await value.fill(typed);
    const sent = page.waitForRequest(/\/simulate$/);
    await run.click();
    expect((await sent).postDataJSON().share).toBe(Number(used) / 100);
    await expect(value).toHaveValue(used); // The value really simulated is shown.
    await expect(run).toBeEnabled();
  }
});

test("a share typed for one cell is not kept for the next one", async ({ page }) => {
  await open(page);
  await pick(page, BALANCED);
  await page.locator("#action-panel .panel-fold").click();
  await page.locator("#action-select").selectOption("interband_balancing");
  const value = page.locator("#param-value");
  await expect(value).toHaveValue("32");
  await value.fill("50");
  await pick(page, NEW_BAND);
  await expect(value).toHaveValue("32");
});

test("the share simulated stays in the box when the list of actions arrives late", async ({ page }) => {
  let release = () => {};
  const late = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/actions\?/, async (route) => { await late; await route.fallback(); });
  await open(page);
  await pick(page, BALANCED);
  await page.getByRole("button", { name: "Simulate this action" }).click();
  await expect(page.locator("#action-result")).toContainText("Busy-hour load falls by 20.0 points.");
  await expect(page.locator("#param-value")).toHaveValue("40");
  release();
  await expect(page.locator("[data-share-needed]")).toBeVisible();
  await expect(page.locator("#param-value")).toHaveValue("40");
});

test.describe("when the API fails", () => {
  test.beforeEach(({ api }) => { api.expectedErrors.push(/status of 503/, /Failed to load historical slice/, /Initialization failed/); });

  test("at the start, the reason is shown and Refresh recovers", async ({ page, api }) => {
    api.failNext("console/cells", "Aucun jeu de données NetVision V3 n'est chargé.");
    await page.goto("/netvision");
    const overlay = page.locator("#loading-overlay");
    await expect(overlay).toContainText("The network data could not be loaded.");
    await expect(overlay).toContainText("No NetVision dataset is loaded.");
    await page.locator("#btn-refresh").click();
    await expect(overlay).toBeHidden();
    await expect(stat(page, "stat-total")).toHaveText("8");
  });

  test("on a day, the day shown stays and the same step tries again", async ({ page, api }) => {
    await open(page);
    api.failNext(`console/days/${DAYS[1]}`);
    await page.locator("#time-prev").click();
    await expect(page.getByRole("alert")).toContainText("Could not load 06-01-2026: Out of service");
    await expect(page.locator("#time-current-label")).toHaveText("07-01-2026");
    await expect(page.locator("#time-slider")).toHaveValue("2");
    await expect(stat(page, "stat-congested")).toHaveText("3");
    await page.locator("#time-prev").click();
    await expect(page.locator("#time-current-label")).toHaveText("06-01-2026");
    await expect(stat(page, "stat-congested")).toHaveText("2");
  });

  test("on a cell or a simulation, a second try works", async ({ page, api }) => {
    await open(page);
    api.failNext(`cells/${BALANCED}`);
    await pick(page, BALANCED);
    await expect(page.locator("#reco-list")).toContainText("Recommendations unavailable: Out of service");
    await pick(page, NEW_BAND);
    await pick(page, BALANCED);
    api.failNext(`cells/${BALANCED}/simulate`);
    await page.getByRole("button", { name: "Simulate this action" }).click();
    const result = page.locator("#action-result");
    await expect(result).toHaveText("Simulation failed: Out of service");
    await page.locator("#action-run").click();
    await expect(result).toContainText("Busy-hour load falls");
  });
});

test("the data export is a CSV with one row per cell", async ({ page }) => {
  await open(page);
  await page.locator("#btn-export").click();
  const saved = page.waitForEvent("download");
  await page.locator("#export-csv").click();
  const lines = await csv(await saved);
  expect(lines[0]).toBe("day,cell_name,site,place,technology,band,prb_load_pct,throughput_kbps,active_users,cqi,congested,days_congested,days_observed,lost_users_month,lost_gb_month,recommended_action,family,recovered_users_month,recovered_gb_month,simulated_days_after,reason");
  expect(lines).toHaveLength(9);
  expect(lines[1]).toContain(`${DAYS[2]},${BALANCED},Médina Demo,"Demo Center, Demo North",4G,L1800,90,1500,5,10,1,3,3,30,120,Load Rebalancing,OPEX`);
});

test("a small CSV is imported, then left", async ({ page }) => {
  await open(page);
  await pick(page, BALANCED);
  await page.locator("#btn-import").click();
  await page.locator("#import-csv-file").setInputFiles({
    name: "my-cells.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("cell_name,longitude,latitude,site,azimuth,band\nMY_SITE_a1,10.2,36.8,My site,0,L1800\nMY_SITE_b1,10.2,36.8,My site,120,L1800\n"),
  });
  await expect(page.locator("#import-file-info")).toContainText("my-cells.csv");
  await expect(page.locator("#import-type-select")).toHaveValue("reference");
  await page.locator("#btn-apply-import").click();
  await page.locator("#btn-import-confirm").click();
  await expect(page.locator("#import-modal")).toBeHidden();
  await expect(stat(page, "stat-total")).toHaveText("2");
  await expect(page.locator("#reco-list")).not.toContainText("Simulate this action");

  await page.locator("#btn-import").click();
  await page.locator("#btn-import-exit-session").click();
  await expect(stat(page, "stat-total")).toHaveText("8");
  await expect(stat(page, "stat-congested")).toHaveText("3");
  await expect(page.locator("#time-current-label")).toHaveText("07-01-2026");
  await page.keyboard.press("Escape");
  await pick(page, BALANCED);
  await expect(page.getByRole("button", { name: "Simulate this action" })).toBeVisible();
});

test("without boundaries no area can be opened", async ({ page }) => {
  await open(page);
  await page.locator("#layers-panel .panel-fold").click();
  await expect(page.locator("#context-missing")).toContainText("boundaries");
  await expect(page.locator("#boundary-field")).toBeHidden();
  await expect(page.locator("#scope-bar")).toBeHidden();
  // A click beside the network asks for no area: the request would be unexpected.
  await page.locator("#map canvas.maplibregl-canvas").click({ position: { x: 30, y: 400 } });
  await expect(page.locator("#cell-info-panel")).toBeHidden();
  await page.locator("#btn-worklist").click();
  await expect(page.locator("#worklist-area option")).toHaveText(["Whole country"]);
});

test("Escape closes every dialog and gives the focus back", async ({ page }) => {
  await open(page);
  for (const [button, dialog] of [["btn-analytics", "analytics-modal"], ["btn-explore", "explore-modal"], ["btn-import", "import-modal"], ["btn-export", "export-modal"], ["btn-worklist", "worklist-modal"]]) {
    await page.locator(`#${button}`).click();
    await expect(page.locator(`#${dialog}`).getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(`#${dialog}`)).toBeHidden();
    await expect(page.locator(`#${button}`)).toBeFocused();
  }
});
