// The main paths of the page. Needs only the web server:
// console-fixtures.ts answers the API and gives the map files.
import { readFile } from "node:fs/promises";
import { test as base, expect, type Download, type Page } from "@playwright/test";
import { cellDetail, BALANCED, CELL_5G, DAYS, mockApi, NEW_BAND, SYNTHETIC, type MockApi } from "./console-fixtures";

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
  await page.goto("/");
  await expect(page.locator("#loading-overlay")).toBeHidden();
  await expect(stat(page, "stat-total")).toHaveText("8");
}

/** Opens a section of a side panel, if it is closed. */
async function unfold(page: Page, panel: string) {
  const button = page.locator(`#${panel} .panel-fold`);
  if (await button.getAttribute("aria-expanded") === "false") await button.click();
}

async function pick(page: Page, cell: string) {
  await unfold(page, "search-panel");
  await page.locator("#cell-search").fill(cell);
  await page.locator("#search-results").getByRole("button", { name: cell }).click();
  await expect(page.locator("#cell-select")).toHaveValue(cell);
  await expect(page.locator("#cell-history .history-note")).not.toContainText("…");
  await unfold(page, "recommendation-panel");
}

async function csv(download: Download): Promise<string[]> {
  const text = await readFile(await download.path(), "utf8");
  expect(text.charCodeAt(0)).toBe(0xfeff); // Excel needs it to read accents.
  return text.slice(1).split(/\r?\n/);
}

test("shows the network, and the totals follow the day", async ({ page }) => {
  await open(page);
  await expect(page.locator("#network-name")).toHaveText("Synthetic network");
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
  await page.route(`**/api/network/days/${DAYS[1]}`, (route) => {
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
  await unfold(page, "search-panel");
  const input = page.locator("#cell-search");
  const results = page.locator("#search-results");
  await input.fill("medina"); // The site is written with an accent.
  await expect(results.getByRole("button")).toHaveCount(1);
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
  await unfold(page, "alerts-panel");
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
  await expect(page.locator("#cell-select")).toHaveValue(NEW_BAND);
  await expect(page.locator("#reco-list")).toContainText("New carrier L800 (10 MHz) on the sector");
});

test("a recommendation is simulated and its result shown", async ({ page }) => {
  await open(page);
  await pick(page, BALANCED);
  await expect(page.locator("#reco-list")).toContainText("Move 32% of the users to the other bands of this sector");
  await page.getByRole("button", { name: "Simulate this action" }).click();
  const result = page.locator("#action-result");
  await expect(result).toContainText("Busy-hour load falls by 20.0 points.");
  await expect(result).toContainText("Load: 90.0%");
  await expect(result).toContainText("Load: 70.0%");
  await expect(result).toContainText("DEMO-A-S1-L2100");
  await expect(result).toContainText("Estimate from a trained model, not checked on this network.");
});

test("an action that real data did not confirm shows a physical estimate, marked as such", async ({ page }) => {
  await open(page);
  await pick(page, CELL_5G);
  await expect(page.locator("#cell-suggestion")).toContainText("Estimate, effect not confirmed");
  await expect(page.locator("#reco-list")).toContainText("Estimate, effect not confirmed");
  await expect(page.locator("#reco-list")).toContainText("1 → 0 (0 to 1)");
  const sent = page.waitForRequest(/\/simulate$/);
  await page.getByRole("button", { name: "Simulate this action" }).click();
  expect((await sent).postDataJSON()).toEqual({ action_id: "tilt_power", power_delta_db: -4 }); // The setting that the engine kept.
  const result = page.locator("#action-result");
  await expect(result).toContainText("Physical estimate, not validated.");
  await expect(result).toContainText("Load: 74.0% to 92.0%");
  await expect(result).toContainText("Busy-hour load may fall by up to 18.0 points.");
  await expect(result).toContainText("In 5G, the radio model assumes one fixed beam.");
  await expect(result).toContainText("Simulated: power -4 dB.");
  await expect(result).toContainText(/DEMO-C-S1-L800\s*\+?0(\.0)? to \+4/);
  await expect(result).toContainText("Nothing proves this effect on a real antenna");
});

test("two actions recommended together are simulated together", async ({ page }) => {
  const detail = cellDetail(BALANCED) as { recommendation: object };
  const also = { action_id: "neighbour_offload", share: 0.2 };
  // A copy: the other tests use the same recommendation.
  detail.recommendation = { ...detail.recommendation, setting: { share: 0.3, also }, reason: "30 % des utilisateurs vers 1 bande(s) du secteur ; décalage de 2 dB : environ 20 % des utilisateurs" };
  await page.route(`**/api/cells/${BALANCED}`, (route) => route.fulfill({ json: detail }));
  await open(page);
  await pick(page, BALANCED);
  await expect(page.locator("#cell-suggestion")).toContainText("Load Rebalancing + Neighbor Offload");
  let sent = page.waitForRequest(/\/simulate$/);
  await page.getByRole("button", { name: "Simulate this action" }).click();
  expect((await sent).postDataJSON()).toEqual({ action_id: "interband_balancing", share: 0.3, also });
  await expect(page.locator(".action-also")).toContainText("Together with: Neighbor Offload (20.0%)");
  await page.locator("[data-drop-also]").click();
  sent = page.waitForRequest(/\/simulate$/);
  await page.locator("#action-run").click();
  expect((await sent).postDataJSON()).toEqual({ action_id: "interband_balancing", share: 0.3 });
});

test("a refused prediction is an answer, not a failure", async ({ page, api }) => {
  api.expectedErrors.push(/status of 422/);
  await open(page);
  await pick(page, BALANCED);
  await unfold(page, "action-panel");
  await page.locator("#action-select").selectOption("downtilt");
  await page.locator("#action-run").click();
  await expect(page.locator("#action-result")).toHaveText("No prediction: too few neighbor sites on this band.");
});

test("a downtilt shows the users that must leave and the area it acts on", async ({ page }) => {
  await open(page);
  await pick(page, BALANCED);
  await unfold(page, "action-panel");
  await page.locator("#action-select").selectOption("downtilt");
  await expect(page.locator("[data-share-needed]")).toContainText("about 32% of the users must leave");
  await expect(page.locator("[data-tilt-area]")).toContainText("about 290 m from the antenna, instead of 430 m");
  await page.locator("#param-value").fill("4");
  await expect(page.locator("[data-tilt-area]")).toContainText("With 4° more tilt, the center of the beam would reach the ground about 210 m");
});

test("the simulator never sends a value out of range, nor an action that cannot apply", async ({ page }) => {
  await open(page);
  await pick(page, BALANCED);
  await unfold(page, "action-panel");
  const action = page.locator("#action-select");
  const value = page.locator("#param-value");
  const run = page.locator("#action-run");
  await expect(action.locator("option[value=neighbour_offload]")).toContainText("not possible here");
  await action.selectOption("neighbour_offload");
  await expect(page.locator("#action-params")).toContainText("No helper cell is available.");
  await expect(run).toBeDisabled();

  await action.selectOption("interband_balancing");
  await expect(value).toHaveValue("32"); // The share needed to go below 80% PRB.
  await expect(page.locator("[data-share-needed]")).toContainText("about 32% of the users");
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
  await unfold(page, "action-panel");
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
  await page.route(/\/actions$/, async (route) => { await late; await route.fallback(); });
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

  test("at the start, the reason is shown and a second try works", async ({ page, api }) => {
    api.failNext("network/cells");
    await page.goto("/");
    const overlay = page.locator("#loading-overlay");
    await expect(overlay).toContainText("The network data could not be loaded.");
    await expect(overlay).toContainText("Out of service");
    await page.locator("#btn-refresh").click();
    await expect(overlay).toBeHidden();
    await expect(stat(page, "stat-total")).toHaveText("8");
  });

  test("on a day, the day shown stays and the same step tries again", async ({ page, api }) => {
    await open(page);
    api.failNext(`network/days/${DAYS[1]}`);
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
  await page.locator("#btn-network").click();
  await page.locator("#btn-export").click();
  const saved = page.waitForEvent("download");
  await page.locator("#export-csv").click();
  const lines = await csv(await saved);
  expect(lines[0]).toBe("day,cell_name,site,place,technology,band,prb_load_pct,throughput_kbps,active_users,cqi,congested,days_congested,days_observed,lost_users_month,lost_gb_month,recommended_action,family,recovered_users_month,recovered_gb_month,simulated_days_after,reason");
  expect(lines).toHaveLength(9);
  expect(lines[1]).toContain(`${DAYS[2]},${BALANCED},Médina Demo,"Demo Center, Demo North",4G,L1800,90,1500,5,10,1,3,3,30,120,Load Rebalancing,OPEX`);
});

test("the card shows the worst cell of a site and leads to the simulator", async ({ page }) => {
  await open(page);
  await unfold(page, "search-panel");
  await page.locator("#cell-search").fill("medina");
  await page.locator("#search-results").getByRole("button").click();
  await expect(page.locator("#cell-info-place")).toHaveText("Demo Center, Demo North · 3 cells, 1 congested");
  await expect(page.locator("#cell-select")).toHaveValue(BALANCED);
  await expect(page.locator("#cell-select option").first()).toHaveText("S1 · L1800 (4G), congested");
  await expect(page.locator("#cell-suggestion")).toContainText("Load Rebalancing");
  await page.getByRole("button", { name: "Open the simulator" }).click();
  await expect(page.locator("#action-select")).toHaveValue("interband_balancing");
  await expect(page.locator("#action-select")).toBeFocused();
  await expect(page.locator("#action-result")).not.toContainText("Before"); // Nothing runs by itself.

  await page.locator("#cell-select").selectOption("DEMO-A-S2-L800");
  await expect(page.locator("#cell-suggestion")).toContainText("No action needed");
  await expect(page.locator("#cell-actions")).toBeHidden();
});

test("the page speaks French and remembers it", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Français" }).click();
  await expect(page.locator("#network-name")).toHaveText("Réseau synthétique");
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await expect(page.locator("#stat-healthy")).toContainText("Saines");
  await page.reload();
  await expect(page.locator("#btn-import")).toHaveText("Importer des données");
  await pick(page, BALANCED);
  await expect(page.locator("#cell-history")).toContainText("3 sur 3 jours congestionnés");
  await expect(page.locator("#reco-list")).toContainText("32 % des utilisateurs vers");
});

test("files are checked, a question is answered and the network opens", async ({ page }) => {
  const sites = { id: "a", name: "sites.csv", section: "sites", size: 9, state: "ready", error: null, kind: "lists", reports: [{ kind: "cells", index: 0, counts: { read: 8 }, cells: 8 }] };
  const kpi = { id: "b", name: "kpi.csv", section: "kpi", size: 9, state: "asking", error: null, kind: "kpi", reports: [{ kind: "kpi", index: 0, rows: { read: 9, bad_time: 0, no_cell: 0, kept: 9 }, cells: 8, days: 3, questions: [{ kind: "column", field: "prb", options: [{ column: 2, header: "Load A", sample: "41" }, { column: 3, header: "Load B", sample: "38" }] }] }] };
  const state = { files: [] as unknown[], ready: false, publish: null as unknown, bands: ["L800"] };
  const sent: unknown[] = [];
  await page.route("**/api/import/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/import/", "");
    if (request.method() === "GET") return path === "state" ? route.fulfill({ json: state }) : route.fulfill({ json: [SYNTHETIC] });
    expect(request.headers()["x-netvision"]).toBeTruthy();
    if (request.method() === "PUT") {
      state.files.push(new URL(request.url()).searchParams.get("section") === "sites" ? sites : kpi);
      return route.fulfill({ status: 201, json: {} });
    }
    sent.push(request.postDataJSON());
    if (path.endsWith("/answers")) {
      state.files = [sites, { ...kpi, state: "ready", reports: [{ ...kpi.reports[0], questions: [] }] }];
      state.ready = true;
    } else state.publish = { state: "done", name: "Test", cells: 8, sites: 3, days_used: 3, first: DAYS[0], last: DAYS[2], checks: [{ code: "days_missing", status: "pass", count: 0, of: 3 }] };
    return route.fulfill({ status: 202, json: {} });
  });
  await open(page);
  await page.locator("#btn-import").click();
  const root = page.locator("#import-page");
  await expect(root.getByRole("heading", { name: "Import data" })).toBeFocused();
  await expect(page.locator("#import-prepare")).toBeDisabled();
  for (const section of ["sites", "kpi"]) {
    await page.locator(`input[data-section=${section}]`).setInputFiles({ name: `${section}.csv`, mimeType: "text/csv", buffer: Buffer.from("a,b\n1,2\n") });
  }
  await expect(root).toContainText("sites.csv");
  await root.getByLabel("Which column is the PRB load (%)?").selectOption({ label: "Load B (38)" });
  await root.getByRole("button", { name: "Confirm" }).click();
  await page.getByLabel("Name of this network").fill("Test");
  await page.locator("#import-prepare").click();
  await expect(root).toContainText("Test is ready.");
  expect(sent).toEqual([{ table: 0, columns: { prb: 3 }, units: {} }, { name: "Test" }]);
  await page.locator("#import-open").click();
  await expect(root).toBeHidden();
  await expect(stat(page, "stat-total")).toHaveText("8");
  expect(new URL(page.url()).hash).toBe("");
});

test("the back button leaves the import page", async ({ page }) => {
  await open(page);
  await page.locator("#btn-import").click();
  await expect(page.locator("#import-page")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#import-page")).toBeHidden();
});

test("a first start waits for the synthetic network and says so", async ({ page, api }) => {
  api.expectedErrors.push(/status of 404/);
  api.failNext("summary", "preparing", 404);
  await page.goto("/");
  await expect(page.locator("#loading-first")).toBeVisible();
  await expect(page.locator("#loading-overlay")).toBeHidden();
  await expect(stat(page, "stat-total")).toHaveText("8");
});

test("an area opens from the search and one level deeper from the map", async ({ page }) => {
  await open(page);
  await unfold(page, "search-panel");
  await page.locator("#cell-search").fill("test gov");
  await page.locator("#search-results").getByRole("button").click();
  const path = page.locator("#scope-path");
  await expect(path).toContainText("Test governorate");
  await expect(stat(page, "stat-total")).toHaveText("3");
  // The map has moved to the area; a click beside the site opens the delegation.
  await page.waitForTimeout(500);
  const box = (await page.locator("#map").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2 - 90, box.y + box.height / 2 + 60);
  await expect(path).toContainText("Test delegation");
  // Escape leaves the area, and so does a click outside it.
  await page.keyboard.press("Escape");
  await expect(stat(page, "stat-total")).toHaveText("8");
  await page.locator("#scope-children").selectOption({ label: "Test governorate" });
  await expect(stat(page, "stat-total")).toHaveText("3");
  await page.waitForTimeout(500);
  await page.mouse.click(box.x + 12, box.y + box.height / 2);
  await expect(stat(page, "stat-total")).toHaveText("8");
  await page.locator("#scope-children").selectOption({ label: "Test governorate" });
  await path.getByRole("button", { name: "Tunisia" }).click();
  await expect(stat(page, "stat-total")).toHaveText("8");
});

test("every layer and base map can be shown", async ({ page }) => {
  await open(page);
  await page.locator("#layers-panel .panel-fold").click();
  for (const box of ["population", "roads", "relief"]) await page.locator(`label:has(#context-${box})`).click();
  const surface = page.locator("#context-surface");
  const legend = page.locator("#context-legend");
  for (const name of await surface.locator("option").allTextContents()) {
    await surface.selectOption({ label: name });
    if (name === "Census indicator (INS)") await expect(legend).toContainText("Total population");
    else if (name !== "Nothing") await expect(legend).toContainText(name === "Congested cells by area" ? "Congested cells per" : name);
  }
  const shown = (id: string) => page.evaluate((layer) => {
    const map = (window as unknown as { __NETVISION_MAP__: import("maplibre-gl").Map }).__NETVISION_MAP__;
    return map.getLayer(layer)?.getLayoutProperty("visibility") !== "none" && Boolean(map.getLayer(layer));
  }, id);
  for (const base of ["satellite", "territory", "streets"]) {
    await page.locator("#basemap-select").selectOption(base);
    await expect.poll(() => shown("shading")).toBe(true);
    await expect.poll(() => shown("elevation")).toBe(true);
    await expect.poll(() => shown("roads-names")).toBe(true);
  }
});

test("without boundaries the network still opens, and no area does", async ({ page, api }) => {
  api.expectedErrors.push(/status of 404/);
  await page.route("**/map/areas.geojson", (route) => route.fulfill({ status: 404, body: "" }));
  await open(page);
  await page.locator("#layers-panel .panel-fold").click();
  await expect(page.locator("#boundary-field")).toBeHidden();
  await expect(page.locator("#scope-bar")).toBeHidden();
  // The place of a site then finds the site.
  await unfold(page, "search-panel");
  await page.locator("#cell-search").fill("demo coast");
  await expect(page.locator("#search-results").getByRole("button")).toHaveText([/Harbour Demo/]);
  await unfold(page, "alerts-panel");
  await page.locator("#btn-worklist").click();
  await expect(page.locator("#worklist-area option")).toHaveText(["All Tunisia"]);
});

test("Escape closes every dialog and gives the focus back", async ({ page }) => {
  await open(page);
  await unfold(page, "charts-panel");
  await unfold(page, "alerts-panel");
  for (const [button, dialog] of [["btn-analytics", "analytics-modal"], ["btn-explore", "explore-modal"], ["btn-worklist", "worklist-modal"]]) {
    await page.locator(`#${button}`).click();
    await expect(page.locator(`#${dialog}`).getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(`#${dialog}`)).toBeHidden();
    await expect(page.locator(`#${button}`)).toBeFocused();
  }
});
